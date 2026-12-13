// All game rules live here. No networking, so the rules can be tested alone.
// There are no time limits: each step ends when everyone needed has finished.
import { randomInt } from 'node:crypto';
import { ITEMS, SLIDERS, ADULT_ITEMS, ADULT_SLIDERS } from './content.js';

export const MIN_PLAYERS = 4;
export const MAX_PLAYERS = 8;
export const ROUNDS = 3;
export const CARDS_EACH = 4;
const HOST_GRACE = 5000;
export const HINTS_EACH_ROUND = 2;
const ABSENT_AFTER = 20_000; // a dropped player can return within this time before the game carries on
const BOT_DELAY = 1200;
const BOT_HUNCH = 50; // % chance that a practice bot passenger votes correctly
const BOT_NAMES = ['Pixel', 'Fuse', 'Rivet', 'Cog', 'Diode', 'Widget', 'Sprocket'];

const shuffle = (list) => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

/** Deals items without repeats until every item has been used, then reshuffles. */
class Deck {
  constructor(items) { this.items = items; this.left = []; }
  deal(count) {
    const dealt = this.left.splice(0, count);
    if (dealt.length < count) {
      this.left = shuffle(this.items.filter((item) => !dealt.includes(item)));
      dealt.push(...this.left.splice(0, count - dealt.length));
    }
    return dealt;
  }
}

const anyOf = (list) => list[randomInt(list.length)];

/** A message that is safe and useful to show to the player. */
export class RuleError extends Error {}
const need = (ok, message) => { if (!ok) throw new RuleError(message); };

export class Game {
  constructor() {
    this.objects = new Deck(ITEMS);
    this.hints = new Deck(SLIDERS);
    this.adult = false;
    this.adultObjects = new Deck(ADULT_ITEMS);
    this.adultHints = new Deck(ADULT_SLIDERS);
    this.players = [];
    this.hostId = null;
    this.chat = [];
    this.reset();
    this.phase = 'lobby';
  }

  reset() {
    this.round = 0;
    this.cards = [];
    this.secretCard = null;
    this.sliders = [];
    this.signals = [];
    this.draft = null;
    this.votes = new Map();
    this.history = [];
    this.ready = new Set();
    this.winner = null;
  }

  player(id) { return this.players.find((p) => p.id === id); }
  isAbsent(p, now) { return !p.connected && now - p.goneAt > ABSENT_AFTER; }
  seats() { return this.players.filter((p) => p.role !== 'scanner'); }

  addPlayer(id, name, bot = false) {
    need(this.phase === 'lobby', 'That game has already started.');
    need(this.players.length < MAX_PLAYERS, 'That room is full.');
    const clean = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 16);
    need(clean, 'Enter a nickname first.');
    need(!this.players.some((p) => p.name.toLowerCase() === clean.toLowerCase()),
      'Someone in that room already has this nickname.');
    this.players.push({ id, name: clean, connected: true, goneAt: null, role: null, timesScanner: 0, bot });
    if (!bot) this.hostId ??= id;
  }

  addBot(id) {
    need(id === this.hostId, 'Only the host can add bots.');
    const name = BOT_NAMES.find((n) => !this.players.some((p) => p.name.toLowerCase() === n.toLowerCase()));
    this.addPlayer(`bot-${name}`, name, true);
  }

  setAdult(id, on) {
    need(this.phase === 'lobby', 'You can only change this in the lobby.');
    need(id === this.hostId, 'Only the host can change this.');
    this.adult = on;
  }

  /** All the suitcases for one flight. With 18+ items on, each one gets exactly one. */
  packSuitcases(count) {
    const adultItems = this.adult ? this.adultObjects.deal(count) : [];
    const items = this.objects.deal(count * CARDS_EACH - adultItems.length);
    return Array.from({ length: count }, () => {
      const adult = adultItems.splice(0, 1);
      return shuffle([...items.splice(0, CARDS_EACH - adult.length), ...adult]);
    }).flat();
  }

  dealHints() {
    if (!this.adult) return this.hints.deal(HINTS_EACH_ROUND);
    return shuffle([...this.hints.deal(HINTS_EACH_ROUND - 1), ...this.adultHints.deal(1)]);
  }

  removeBot(id, botId) {
    need(this.phase === 'lobby', 'The game has already started.');
    need(id === this.hostId, 'Only the host can remove bots.');
    this.players = this.players.filter((p) => !(p.bot && p.id === botId));
  }

  setConnected(id, connected, now) {
    const p = this.player(id);
    if (!p) return;
    p.connected = connected;
    p.goneAt = connected ? null : now;
  }

  /** Hand the host role to someone present. Returns true if it moved. */
  fixHost() {
    const host = this.player(this.hostId);
    if (host?.connected) return false;
    const before = this.hostId;
    this.hostId = (this.players.find((p) => p.connected && !p.bot) ?? host)?.id ?? null;
    return this.hostId !== before;
  }

  /** Leaving mid-game keeps the seat, so the cards on the table don't change. */
  leave(id, now) {
    if (this.phase === 'lobby') {
      this.players = this.players.filter((p) => p.id !== id);
      this.fixHost();
    } else {
      this.setConnected(id, false, now);
      const p = this.player(id);
      if (p) p.goneAt = -Infinity; // left on purpose, so don't wait for them
      this.fixHost();
      this.advanceIfDone(now);
    }
  }

  enter(phase, now) {
    this.phase = phase;
    this.ready.clear();
    this.since = now;
  }

  start(id, now) {
    need(this.phase === 'lobby', 'The game has already started.');
    need(id === this.hostId, 'Only the host can start the game.');
    this.players = this.players.filter((p) => p.connected);
    need(this.players.length >= MIN_PLAYERS, `You need at least ${MIN_PLAYERS} players.`);

    this.reset();
    this.chat = [];
    // Share the Scanner job out fairly between games.
    const fewest = Math.min(...this.players.map((p) => p.timesScanner));
    const scanner = shuffle(this.players.filter((p) => p.timesScanner === fewest))[0];
    const others = shuffle(this.players.filter((p) => p !== scanner));
    scanner.role = 'scanner';
    scanner.timesScanner++;
    others.forEach((p, i) => { p.role = i === 0 ? 'smuggler' : 'passenger'; });

    this.startRound(now);
  }

  /** Every round is a new flight, with new items and new hints. */
  startRound(now) {
    this.round++;
    this.secretCard = null;
    this.signals = [];
    this.draft = null;
    this.votes.clear();
    const seats = this.seats();
    this.cards = this.packSuitcases(seats.length).map(({ icon, name }, i) => ({
      id: i,
      icon,
      name,
      ownerId: seats[Math.floor(i / CARDS_EACH)].id,
    }));
    this.sliders = this.dealHints();
    this.enter('pick', now);
  }

  pick(id, cardId, now) {
    need(this.phase === 'pick', 'It is too late to pick.');
    need(this.player(id)?.role === 'smuggler', 'Only the Smuggler can do that.');
    need(this.cards[cardId]?.ownerId === id, 'Pick an item from your own suitcase.');
    this.secretCard = cardId;
    this.enter('signal', now);
  }

  pickAnything(now) {
    const smuggler = this.players.find((p) => p.role === 'smuggler');
    this.pick(smuggler.id, anyOf(this.cards.filter((c) => c.ownerId === smuggler.id)).id, now);
  }

  signal(id, values, final, now) {
    need(this.phase === 'signal', 'The hints have already been sent.');
    need(this.player(id)?.role === 'scanner', 'Only the Scanner can do that.');
    need(Array.isArray(values) && values.length === HINTS_EACH_ROUND
      && values.every((v) => Number.isInteger(v) && v >= 0 && v <= 100), 'Those hints are not valid.');
    this.draft = [...values];
    if (final) this.sendSignal(now);
  }

  sendSignal(now) {
    this.signals = this.sliders.map(([left, right], i) =>
      ({ left, right, value: this.draft?.[i] ?? null }));
    this.enter('talk', now);
  }

  setReady(id, now) {
    need(this.phase === 'talk', 'Voting has already started.');
    need(this.player(id) && this.player(id).role !== 'scanner', 'The Scanner does not vote.');
    this.ready.add(id);
    this.advanceIfDone(now);
  }

  vote(id, cardId, locked, now) {
    need(this.phase === 'vote', 'Voting is closed.');
    need(this.player(id) && this.player(id).role !== 'scanner', 'The Scanner does not vote.');
    need(!this.votes.get(id)?.locked, 'You have already flagged an item.');
    need(Number.isInteger(cardId) && this.cards[cardId], 'Choose an item first.');
    need(this.cards[cardId].ownerId !== id, "You can't accuse yourself.");
    this.votes.set(id, { cardId, locked: Boolean(locked) });
    this.advanceIfDone(now);
  }

  /** Move on once everyone still here has finished. */
  advanceIfDone(now) {
    const gone = (role) => this.isAbsent(this.players.find((p) => p.role === role), now);
    if (this.phase === 'pick' && gone('smuggler')) return this.moveOn(now);
    if (this.phase === 'signal' && gone('scanner')) return this.moveOn(now);
    const here = this.seats().filter((p) => !this.isAbsent(p, now));
    if (!here.length) return false;
    if (this.phase === 'talk' && here.every((p) => this.ready.has(p.id))) return this.moveOn(now);
    if (this.phase === 'vote' && here.every((p) => this.votes.get(p.id)?.locked)) return this.moveOn(now);
    return false;
  }

  /** End the current step, filling in for anyone who hasn't finished. */
  moveOn(now) {
    if (this.phase === 'pick') this.pickAnything(now);
    else if (this.phase === 'signal') this.sendSignal(now);
    else if (this.phase === 'talk') this.enter('vote', now);
    else if (this.phase === 'vote') this.countVotes(now);
    else if (this.phase === 'verdict') this.startRound(now);
    else return false;
    return true;
  }

  hostMoveOn(id, phase, now) {
    need(id === this.hostId, 'Only the host can do that.');
    if (phase === this.phase) this.moveOn(now); // ignore a late click from an earlier step
  }

  countVotes(now) {
    // Passengers who left without voting don't count against the others.
    const passengers = this.players.filter((p) =>
      p.role === 'passenger' && (!this.isAbsent(p, now) || this.votes.has(p.id)));
    const correct = passengers.filter((p) => this.votes.get(p.id)?.cardId === this.secretCard).length;
    const { icon, name } = this.cards[this.secretCard];
    this.history.push({
      contraband: { icon, name },
      signals: this.signals,
      votes: this.seats().map((p) => {
        const card = this.cards[this.votes.get(p.id)?.cardId];
        return {
          playerId: p.id,
          choice: card ? { icon: card.icon, name: card.name } : null,
          right: card?.id === this.secretCard,
        };
      }),
    });
    if (passengers.length && correct > passengers.length / 2) this.finish('passengers', now);
    else if (this.round >= ROUNDS) this.finish('smuggler', now);
    else this.enter('verdict', now);
  }

  finish(winner, now) {
    this.winner = winner;
    this.enter('over', now);
  }

  /** Called regularly by the server. Returns true if anything changed. */
  tick(now) {
    // A host who is only refreshing the page gets a moment to come back.
    const host = this.player(this.hostId);
    const hostMoved = Boolean(host && !host.connected && now - host.goneAt > HOST_GRACE) && this.fixHost();
    const moved = this.advanceIfDone(now);
    return this.botsAct(now) || moved || hostMoved;
  }

  /** Practice bots make simple choices after a short pause. */
  botsAct(now) {
    if (now - this.since < BOT_DELAY) return false;
    let acted = false;
    for (const bot of this.players.filter((p) => p.bot)) {
      const { id, role } = bot;
      if (this.phase === 'pick' && role === 'smuggler') this.pickAnything(now);
      else if (this.phase === 'signal' && role === 'scanner') {
        this.signal(id, this.sliders.map(() => randomInt(101)), true, now);
      } else if (this.phase === 'talk' && role !== 'scanner' && !this.ready.has(id)) this.setReady(id, now);
      else if (this.phase === 'vote' && role !== 'scanner' && !this.votes.has(id)) {
        const hunch = role === 'passenger' && randomInt(100) < BOT_HUNCH;
        const card = hunch ? this.secretCard : anyOf(this.cards.filter((c) => c.ownerId !== id)).id;
        this.vote(id, card, true, now);
      } else continue;
      acted = true;
      if (this.since === now) break; // a new step began, so pause again
    }
    return acted;
  }

  backToLobby(id) {
    need(this.phase === 'over', 'The game is still going.');
    need(id === this.hostId, 'Only the host can do that.');
    this.reset();
    this.phase = 'lobby';
    this.players = this.players.filter((p) => p.connected);
    for (const p of this.players) p.role = null;
  }

  say(id, text) {
    const p = this.player(id);
    need(p, 'You are not in this room.');
    const playing = this.phase !== 'lobby' && this.phase !== 'over';
    need(!(playing && p.role === 'scanner'), 'The Scanner can only speak through the sliders.');
    const clean = String(text ?? '').trim().slice(0, 200);
    if (!clean) return;
    this.chat.push({ name: p.name, text: clean });
    if (this.chat.length > 80) this.chat.shift();
  }

  /**
   * The ONLY thing sent to a player. Anything secret must be filtered here,
   * because players can read everything their browser receives.
   */
  viewFor(id, now) {
    const me = this.player(id);
    const over = this.phase === 'over';
    const isScanner = me.role === 'scanner';
    const knowsSecret = over || isScanner || me.role === 'smuggler';
    const sliders = this.phase === 'signal' && isScanner ? this.sliders : null;
    return {
      phase: this.phase,
      round: this.round,
      rounds: ROUNDS,
      minPlayers: MIN_PLAYERS,
      maxPlayers: MAX_PLAYERS,
      adult: this.adult,
      you: { id, name: me.name, role: me.role, isHost: id === this.hostId },
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        connected: p.connected,
        isHost: p.id === this.hostId,
        isScanner: p.role === 'scanner',
        bot: p.bot,
        ...(over ? { role: p.role } : {}),
      })),
      cards: this.cards,
      secretCard: knowsSecret ? this.secretCard : null,
      sliders,
      draft: sliders ? this.draft : null,
      signals: this.signals,
      myVote: this.votes.get(id) ?? null,
      iAmReady: this.ready.has(id),
      doneCount: this.phase === 'talk' ? this.ready.size
        : [...this.votes.values()].filter((v) => v.locked).length,
      seatCount: this.seats().filter((p) => !this.isAbsent(p, now)).length,
      winner: this.winner,
      history: over ? this.history : [],
      chat: this.chat,
    };
  }
}

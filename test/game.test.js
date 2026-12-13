import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../game.js';
import { ITEMS, SLIDERS, ADULT_ITEMS, ADULT_SLIDERS } from '../content.js';

function started(n = 5) {
  const g = new Game();
  for (let i = 0; i < n; i++) g.addPlayer(`p${i}`, `Player ${i}`);
  g.start('p0', 0);
  const role = (r) => g.players.filter((p) => p.role === r).map((p) => p.id);
  return { g, scanner: role('scanner')[0], smuggler: role('smuggler')[0], passengers: role('passenger') };
}
const smuggle = ({ g, smuggler }) => {
  const loot = g.cards.find((c) => c.ownerId === smuggler).id;
  g.pick(smuggler, loot, 0);
  return loot;
};
const toVote = ({ g, scanner, smuggler, passengers }) => {
  g.signal(scanner, [70, 20], true, 0);
  for (const id of [smuggler, ...passengers]) g.setReady(id, 0);
  assert.equal(g.phase, 'vote');
};
const wrongFor = (g, id, loot) => g.cards.find((c) => c.ownerId !== id && c.id !== loot).id;

test('the collection is large, unique and fits on the cards', () => {
  assert.ok(ITEMS.length >= 200 && SLIDERS.length >= 120);
  const unique = (list) => assert.equal(new Set(list).size, list.length);
  unique(ITEMS.map((e) => e.name));
  unique(ITEMS.map((e) => e.icon));
  unique(SLIDERS.map(String));
  assert.ok(SLIDERS.every((s) => s.length === 2 && s[0] && s[1]));
  for (const text of [...ITEMS.map((e) => e.name), ...ADULT_ITEMS.map((e) => e.name)]) {
    assert.ok(text.split(/[ \u00AD-]/).every((w) => w.length <= 9), `${text} is too long`);
  }
});

test('every table size gets the right roles and cards', () => {
  for (let n = 4; n <= 8; n++) {
    const { g, passengers } = started(n);
    assert.equal(passengers.length, n - 2);
    assert.equal(g.cards.length, (n - 1) * 4);
  }
});

test('objects and hints are all new every round', () => {
  const t = started(8);
  const objects = [];
  const hints = [];
  for (let round = 1; round <= 3; round++) {
    assert.equal(t.g.round, round);
    objects.push(...t.g.cards.map((c) => c.icon));
    hints.push(...t.g.sliders.map(String));
    const loot = smuggle(t);
    toVote(t);
    for (const id of [t.smuggler, ...t.passengers]) t.g.vote(id, wrongFor(t.g, id, loot), true, 0);
    if (round < 3) t.g.hostMoveOn('p0', 'verdict', 0);
  }
  assert.equal(t.g.winner, 'smuggler');
  assert.equal(new Set(objects).size, 84);
  assert.equal(new Set(hints).size, 6);
});

test('no flight ever repeats an item, even after many games', () => {
  for (const adult of [false, true]) {
    const { g } = started(8);
    g.adult = adult;
    for (let i = 0; i < 200; i++) {
      g.startRound(0);
      assert.equal(new Set(g.cards.map((c) => c.name)).size, 28);
    }
  }
});

test('passengers win only with MORE than half', () => {
  const t = started(6); // 4 passengers
  const { g, smuggler, passengers } = t;
  for (const [right, phase] of [[2, 'verdict'], [3, 'over']]) {
    const loot = smuggle(t);
    toVote(t);
    g.vote(smuggler, wrongFor(g, smuggler, loot), true, 0);
    passengers.forEach((id, i) => g.vote(id, i < right ? loot : wrongFor(g, id, loot), true, 0));
    assert.equal(g.phase, phase);
    if (phase === 'verdict') g.hostMoveOn('p0', 'verdict', 0);
  }
  assert.equal(g.winner, 'passengers');
});

test('there are no time limits', () => {
  const t = started(4);
  const day = 86_400_000;
  const waits = (phase) => { assert.equal(t.g.tick(day), false); assert.equal(t.g.phase, phase); };
  waits('pick');
  smuggle(t); waits('signal');
  t.g.signal(t.scanner, [1, 2], true, 0); waits('talk');
  for (const id of [t.smuggler, ...t.passengers]) t.g.setReady(id, 0);
  waits('vote');
});

test('a dropped player gets time to return, then the game carries on', () => {
  const t = started(4);
  t.g.setConnected(t.smuggler, false, 0);
  t.g.tick(10_000);
  assert.equal(t.g.phase, 'pick');
  t.g.tick(21_000);
  assert.equal(t.g.phase, 'signal');
  t.g.leave(t.scanner, 21_000); // leaving on purpose is immediate
  assert.equal(t.g.phase, 'talk');
  assert.equal(t.g.signals[0].value, null);
});

test('only the host can skip waiting, and late clicks are ignored', () => {
  const { g } = started(4);
  assert.throws(() => g.hostMoveOn('p1', 'pick', 0), /Only the host/);
  g.hostMoveOn('p0', 'pick', 0);
  g.hostMoveOn('p0', 'pick', 0);
  assert.equal(g.phase, 'signal');
});

test('one person can play whole games with bots', () => {
  for (let n = 0; n < 30; n++) {
    const g = new Game();
    g.addPlayer('me', 'Me');
    assert.throws(() => g.addBot('someone'), /Only the host/);
    for (let i = 0; i < 3; i++) g.addBot('me');
    g.start('me', 0);
    const { role } = g.player('me');
    let now = 0;
    for (let i = 0; i < 200 && g.phase !== 'over'; i++) {
      now += 2000;
      g.tick(now);
      if (g.phase === 'pick' && role === 'smuggler') g.pickAnything(now);
      if (g.phase === 'signal' && role === 'scanner') g.signal('me', [5, 5], true, now);
      if (g.phase === 'talk' && role !== 'scanner') g.setReady('me', now);
      if (g.phase === 'vote' && role !== 'scanner' && !g.votes.has('me')) g.vote('me', g.cards.find((c) => c.ownerId !== 'me').id, true, now);
      if (g.phase === 'verdict') g.hostMoveOn('me', 'verdict', now);
    }
    assert.equal(g.phase, 'over');
    assert.equal(g.hostId, 'me');
  }
});

test('secrets never reach a passenger before the end', () => {
  const t = started(5);
  const { g, scanner, smuggler, passengers } = t;
  const check = () => {
    for (const id of passengers) {
      const v = g.viewFor(id, 0);
      assert.equal(v.secretCard, null);
      assert.equal(v.sliders, null);
      assert.equal(v.draft, null);
      assert.deepEqual(v.history, []);
      assert.ok(!JSON.stringify(v).includes('smuggler'));
    }
  };
  check();
  const loot = smuggle(t); check();
  assert.equal(g.viewFor(scanner, 0).secretCard, loot);
  g.signal(scanner, [10, 10], false, 0); check();
  toVote(t); check();
  for (const id of [smuggler, ...passengers]) g.vote(id, wrongFor(g, id, loot), true, 0);
  assert.equal(g.phase, 'verdict'); check();
});

test('illegal moves are refused', () => {
  const t = started(5);
  const { g, scanner, smuggler, passengers } = t;
  assert.throws(() => g.pick(passengers[0], 0, 0), /Only the Smuggler/);
  assert.throws(() => g.pick(smuggler, wrongFor(g, smuggler, -1), 0), /your own/);
  assert.throws(() => g.say(scanner, 'it is the violin'), /sliders/);
  const loot = smuggle(t);
  assert.throws(() => g.signal(passengers[0], [5, 5], true, 0), /Only the Scanner/);
  for (const bad of [[500, 1], [5], 5, null, ['5', 5]]) assert.throws(() => g.signal(scanner, bad, true, 0), /not valid/);
  toVote(t);
  assert.throws(() => g.vote(scanner, loot, true, 0), /does not vote/);
  assert.throws(() => g.vote(smuggler, loot, true, 0), /accuse yourself/);
  assert.throws(() => g.vote(passengers[0], '__proto__', true, 0), /Choose/);
});

test('the Scanner job rotates and replay works', () => {
  const g = new Game();
  for (let i = 0; i < 4; i++) g.addPlayer(`p${i}`, `P${i}`);
  const seen = new Set();
  for (let game = 0; game < 4; game++) {
    g.start('p0', 0);
    seen.add(g.players.find((p) => p.role === 'scanner').id);
    g.finish('smuggler', 0);
    g.backToLobby('p0');
  }
  assert.equal(seen.size, 4);
});

test('a refreshing host keeps the role, a missing host is replaced', () => {
  const g = new Game();
  for (let i = 0; i < 4; i++) g.addPlayer(`p${i}`, `P${i}`);
  g.setConnected('p0', false, 0);
  g.tick(2000);
  g.setConnected('p0', true, 2000);
  g.tick(9000);
  assert.equal(g.hostId, 'p0');
  for (let i = 0; i < 4; i++) g.setConnected(`p${i}`, false, 10_000);
  g.tick(16_000);
  g.setConnected('p2', true, 17_000);
  assert.equal(g.tick(17_200), true);
  assert.equal(g.hostId, 'p2');
});

test('18+ items appear only when the host switches them on', () => {
  const all = [...ITEMS, ...ADULT_ITEMS].map((i) => i.name);
  assert.equal(new Set(all).size, all.length);
  assert.ok(ADULT_SLIDERS.every((s) => s.length === 2 && s[0] && s[1]));
  const isAdult = (c) => ADULT_ITEMS.some((i) => i.icon === c.icon && c.name === i.name);
  for (const on of [false, true]) {
    const g = new Game();
    for (let i = 0; i < 8; i++) g.addPlayer(`p${i}`, `P${i}`);
    assert.throws(() => g.setAdult('p1', true), /Only the host/);
    if (on) g.setAdult('p0', true);
    g.start('p0', 0);
    assert.throws(() => g.setAdult('p0', true), /lobby/);
    for (let round = 0; round < 3; round++) {
      for (const p of g.seats()) {
        assert.equal(g.cards.filter((c) => c.ownerId === p.id && isAdult(c)).length, on ? 1 : 0);
      }
      assert.equal(g.sliders.filter((s) => ADULT_SLIDERS.includes(s)).length, on ? 1 : 0);
      g.startRound(0);
    }
  }
});

test('every icon is a single symbol the outline font can draw', () => {
  for (const { icon, name } of [...ITEMS, ...ADULT_ITEMS]) assert.equal([...icon].length, 1, name);
});

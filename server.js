import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomInt, randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { Game, RuleError } from './game.js';

const PORT = Number(process.env.PORT ?? 4321);
const HOST = process.env.HOST ?? '127.0.0.1'; // use 0.0.0.0 to let other devices join
const MAX_ROOMS = 500;
const LOBBY_GRACE = 20_000; // time to reconnect before losing a lobby seat
const EMPTY_ROOM_LIFE = 10 * 60_000;

const FILES = {
  '/': ['index.html', 'text/html'],
  '/client.js': ['client.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
  '/icons/icons.css': ['icons/icons.css', 'text/css'],
  '/icons/LICENSE.txt': ['icons/LICENSE.txt', 'text/plain'],
};
for (let i = 0; i <= 10; i++) {
  const font = `icons/noto-emoji-${i}-wght-normal.woff2`;
  FILES[`/${font}`] = [font, 'font/woff2'];
}

const server = http.createServer(async (req, res) => {
  const file = FILES[req.url.split('?')[0]];
  if (!file) return res.writeHead(404).end('Not found');
  try {
    const body = await readFile(new URL(`./public/${file[0]}`, import.meta.url));
    res.writeHead(200, {
      'Content-Type': file[1].startsWith('text/') ? `${file[1]}; charset=utf-8` : file[1],
      'Cache-Control': file[1] === 'font/woff2' ? 'public, max-age=604800' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    }).end(body);
  } catch {
    res.writeHead(500).end('Could not load the page');
  }
});

/** code -> { code, game, seats: Map(token -> { id, socket, goneAt }), emptyAt } */
const rooms = new Map();

function newRoom() {
  if (rooms.size >= MAX_ROOMS) throw new RuleError('The airport is full. Try again later.');
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O, which look like numbers
  let code;
  do code = Array.from({ length: 4 }, () => letters[randomInt(letters.length)]).join('');
  while (rooms.has(code));
  const room = { code, game: new Game(), seats: new Map(), emptyAt: null };
  rooms.set(code, room);
  return room;
}

const send = (socket, message) => {
  if (socket?.readyState === 1) socket.send(JSON.stringify(message));
};

function broadcast(room) {
  const now = Date.now();
  for (const seat of room.seats.values()) {
    if (seat.socket && room.game.player(seat.id)) {
      send(seat.socket, { type: 'state', code: room.code, state: room.game.viewFor(seat.id, now) });
    }
  }
}

function sit(socket, room, token, seat) {
  if (seat.socket && seat.socket !== socket) {
    seat.socket.session = null;
    send(seat.socket, { type: 'left', reason: 'You opened this game in another tab.' });
    seat.socket.close();
  }
  seat.socket = socket;
  seat.goneAt = null;
  room.emptyAt = null;
  socket.session = { room, token, seat };
  send(socket, { type: 'joined', code: room.code, token });
  room.game.setConnected(seat.id, true, Date.now());
  broadcast(room);
}

function unseat(socket) {
  const session = socket.session;
  if (!session) return null;
  socket.session = null;
  session.seat.socket = null;
  session.seat.goneAt = Date.now();
  return session;
}

function handle(socket, msg) {
  const now = Date.now();

  if (msg.type === 'create' || msg.type === 'join' || msg.type === 'resume') {
    if (socket.session) return;
    const room = msg.type === 'create' ? null : rooms.get(String(msg.code ?? '').trim().toUpperCase());

    if (msg.type === 'resume') {
      const seat = room?.seats.get(msg.token);
      if (!seat || !room.game.player(seat.id)) return send(socket, { type: 'left', reason: 'That game has ended.' });
      return sit(socket, room, msg.token, seat);
    }
    if (msg.type === 'join' && !room) throw new RuleError('No room has that code.');

    const target = room ?? newRoom();
    const seat = { id: randomUUID().slice(0, 8), socket: null, goneAt: null };
    const token = randomUUID(); // private: proves who you are when you refresh
    try {
      target.game.addPlayer(seat.id, msg.name);
    } catch (error) {
      if (!room) rooms.delete(target.code);
      throw error;
    }
    target.seats.set(token, seat);
    return sit(socket, target, token, seat);
  }

  if (!socket.session) return;
  const { room, token, seat } = socket.session;
  const { game } = room;

  switch (msg.type) {
    case 'start': game.start(seat.id, now); break;
    case 'pick': game.pick(seat.id, msg.card, now); break;
    case 'signal': game.signal(seat.id, msg.values, msg.final === true, now); break;
    case 'ready': game.setReady(seat.id, now); break;
    case 'vote': game.vote(seat.id, msg.card, msg.locked === true, now); break;
    case 'moveon': game.hostMoveOn(seat.id, msg.phase, now); break;
    case 'adult': game.setAdult(seat.id, msg.on === true); break;
    case 'addbot': game.addBot(seat.id); break;
    case 'removebot': game.removeBot(seat.id, msg.bot); break;
    case 'lobby': game.backToLobby(seat.id); break;
    case 'chat':
      if (now - (seat.lastChat ?? 0) < 400) throw new RuleError('Slow down a little.');
      seat.lastChat = now;
      game.say(seat.id, msg.text);
      break;
    case 'leave':
      unseat(socket);
      room.seats.delete(token);
      game.leave(seat.id, now);
      send(socket, { type: 'left' });
      break;
    default: return;
  }
  broadcast(room);
}

const wss = new WebSocketServer({
  server,
  maxPayload: 2048,
  // Only accept pages served by this server, not other websites.
  verifyClient: ({ origin, req }) => {
    if (!origin) return true;
    try { return new URL(origin).host === req.headers.host; } catch { return false; }
  },
});

wss.on('connection', (socket) => {
  socket.alive = true;
  socket.on('pong', () => { socket.alive = true; });
  socket.on('error', () => {});
  socket.on('message', (data) => {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    try {
      handle(socket, msg);
    } catch (error) {
      if (!(error instanceof RuleError)) console.error(error);
      send(socket, {
        type: 'error',
        message: error instanceof RuleError ? error.message : 'Something went wrong. Try again.',
      });
    }
  });
  socket.on('close', () => {
    const session = unseat(socket);
    if (!session) return;
    session.room.game.setConnected(session.seat.id, false, Date.now());
    broadcast(session.room);
  });
});

setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    let changed = room.game.tick(now);
    for (const [token, seat] of room.seats) {
      const gone = !room.game.player(seat.id);
      const expired = room.game.phase === 'lobby' && seat.goneAt && now - seat.goneAt > LOBBY_GRACE;
      if (!gone && !expired) continue;
      if (!gone) room.game.leave(seat.id, now);
      room.seats.delete(token);
      changed = true;
    }
    if ([...room.seats.values()].some((s) => s.socket)) room.emptyAt = null;
    else room.emptyAt ??= now;
    if (room.emptyAt && now - room.emptyAt > EMPTY_ROOM_LIFE) rooms.delete(room.code);
    else if (changed) broadcast(room);
  }
}, 200);

setInterval(() => {
  for (const socket of wss.clients) {
    if (!socket.alive) { socket.terminate(); continue; }
    socket.alive = false;
    socket.ping();
  }
}, 15_000);

server.listen(PORT, HOST, () => {
  console.log(`Unattended Baggage is open at http://localhost:${PORT}`);
});

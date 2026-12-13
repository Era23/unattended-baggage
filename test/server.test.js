// Plays a full game over real connections.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import WebSocket from 'ws';

const PORT = 4399;
const open = async (hello) => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
  const c = { ws, send: (type, data) => ws.send(JSON.stringify({ type, ...data })) };
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    if (m.type === 'joined') c.seat = m;
    if (m.type === 'state') c.state = m.state;
    if (m.type === 'error') c.error = m.message;
    if (m.type === 'left') c.left = true;
  });
  await once(ws, 'open');
  c.send(hello.type, hello);
  return c;
};
const until = async (check, label) => {
  for (let i = 0; i < 200; i++) { if (check()) return; await new Promise((r) => setTimeout(r, 20)); }
  assert.fail(`timed out: ${label}`);
};

test('full game, refresh and bad input over the network', async (t) => {
  const server = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT, HOST: '127.0.0.1' } });
  t.after(() => server.kill());
  await once(server.stdout, 'data');

  const host = await open({ type: 'create', name: 'Ana' });
  await until(() => host.seat, 'create');
  const code = host.seat.code;
  const dupe = await open({ type: 'join', name: 'ana', code });
  await until(() => dupe.error, 'duplicate name refused');
  dupe.ws.close();
  const all = [host];
  for (const name of ['Ben', 'Cy', 'Dee']) all.push(await open({ type: 'join', name, code: code.toLowerCase() }));
  await until(() => host.state?.players.length === 4, 'all joined');

  host.ws.send('not json'); host.ws.send('null');
  host.send('start');
  await until(() => all.every((c) => c.state?.phase === 'pick'), 'pick');
  const by = (r) => all.filter((c) => c.state.you.role === r);
  const [smuggler] = by('smuggler');
  const loot = smuggler.state.cards.find((c) => c.ownerId === smuggler.state.you.id).id;
  smuggler.send('pick', { card: loot });
  await until(() => by('scanner')[0].state.sliders, 'signal');

  // Refreshing a passenger's page must give them the same seat back.
  const i = all.findIndex((c) => c.state.you.role === 'passenger');
  const before = all[i];
  before.ws.close();
  all[i] = await open({ type: 'resume', code, token: before.seat.token });
  await until(() => all[i].state, 'resume');
  assert.equal(all[i].state.you.id, before.state.you.id);

  by('scanner')[0].send('signal', { values: [80, 20], final: true });
  await until(() => all.every((c) => c.state.phase === 'talk'), 'talk');
  [...by('passenger'), smuggler].forEach((c) => c.send('ready'));
  await until(() => all.every((c) => c.state.phase === 'vote'), 'vote');
  by('passenger').forEach((c) => c.send('vote', { card: loot, locked: true }));
  smuggler.send('vote', { card: smuggler.state.cards.find((c) => c.ownerId !== smuggler.state.you.id).id, locked: true });
  await until(() => all.every((c) => c.state.phase === 'over'), 'over');
  assert.equal(host.state.winner ?? all[0].state.winner, 'passengers');

  const stranger = await open({ type: 'resume', code, token: 'guess' });
  await until(() => stranger.left, 'bad token refused');
  all.concat(stranger).forEach((c) => c.ws.close());
});

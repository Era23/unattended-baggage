const $ = (id) => document.getElementById(id);

/** Build an element. Text is always inserted as text, never as HTML. */
function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'class') node.className = value;
    else if (key === 'value') node.value = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
  return node;
}

// sessionStorage is separate for each tab, so each tab can be a different player.
const saved = {
  get: () => JSON.parse(sessionStorage.getItem('seat') ?? 'null'),
  set: (seat) => sessionStorage.setItem('seat', JSON.stringify(seat)),
  clear: () => sessionStorage.removeItem('seat'),
};

let socket;
let state = null;
let code = null;
let lastDrawn = '';
let choice = null; // item highlighted but not yet sent
let dials = [];
let stage = '';

function send(type, data = {}) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type, ...data }));
  else toast('Still connecting. Try again in a moment.');
}

function connect() {
  socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`);
  socket.addEventListener('open', () => {
    $('offline').hidden = true;
    const seat = saved.get();
    if (seat) send('resume', seat);
  });
  socket.addEventListener('close', () => {
    $('offline').hidden = false;
    setTimeout(connect, 1500);
  });
  socket.addEventListener('message', ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.type === 'joined') saved.set({ code: msg.code, token: msg.token });
    if (msg.type === 'error') toast(msg.message);
    if (msg.type === 'left') {
      saved.clear();
      state = null;
      code = null;
      draw();
      if (msg.reason) toast(msg.reason);
    }
    if (msg.type === 'state') {
      state = msg.state;
      code = msg.code;
      draw();
    }
  });
}

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3500);
}

const nameOf = (id) => state.players.find((p) => p.id === id)?.name ?? 'Someone';
const ROLE = { scanner: 'Scanner', smuggler: 'Smuggler', passenger: 'Passenger' };

function draw() {
  const newStage = state ? `${state.phase}${state.round}` : 'home';
  if (newStage !== stage) {
    stage = newStage;
    choice = state?.myVote?.cardId ?? null;
    dials = state?.draft ?? state?.sliders?.map(() => 50) ?? [];
    if (state) scrollTo(0, 0);
  }
  drawBar();
  $('side').hidden = !state;
  if (state) { drawPlayers(); drawChat(); }

  // Skip redrawing when only chat changed, so slider drags aren't interrupted.
  const { chat, draft, ...rest } = state ?? {};
  const key = JSON.stringify([stage, rest]);
  if (key !== lastDrawn) { lastDrawn = key; drawMain(); }
}

function drawMain() {
  const focused = document.activeElement?.id;
  const screens = {
    lobby, pick, signal, talk, vote, verdict, over,
  };
  $('main').replaceChildren(...(state ? screens[state.phase]() : home()).filter(Boolean));
  if (focused && $('main').querySelector(`#${CSS.escape(focused)}`)) $(focused).focus();
}

function drawBar() {
  $('bar').replaceChildren(
    el('span', { class: 'logo' }, 'Unattended Baggage'),
    ...(state ? [
      el('span', { class: 'code' }, 'Room ', el('b', {}, code)),
      state.you.role && el('span', { class: `badge ${state.you.role}` }, ROLE[state.you.role]),
      el('button', {
        class: 'quiet',
        onclick: () => {
          if (['lobby', 'over'].includes(state.phase) || confirm('Leave this game? You will not be able to rejoin it.')) send('leave');
        },
      }, 'Leave'),
    ].filter(Boolean) : []),
  );
}

function drawPlayers() {
  $('players').replaceChildren(...state.players.map((p) => el('li', { class: p.connected ? '' : 'away' },
    el('span', {}, p.name, p.id === state.you.id ? ' (you)' : ''),
    el('small', {}, !p.connected ? 'away' : p.role ? ROLE[p.role] : p.isScanner ? ROLE.scanner : p.isHost ? 'host' : p.bot ? 'bot' : ''),
    state.phase === 'lobby' && state.you.isHost && p.bot && el('button', {
      class: 'quiet', 'aria-label': `Remove ${p.name}`, onclick: () => send('removebot', { bot: p.id }),
    }, 'Remove'),
  )));
}

function drawChat() {
  const log = $('chatlog');
  log.replaceChildren(...(state.chat.length
    ? state.chat.map((c) => el('li', {}, el('b', {}, c.name), ' ', c.text))
    : [el('li', { class: 'empty' }, 'No messages yet.')]));
  log.scrollTop = log.scrollHeight;
  const muted = state.you.role === 'scanner' && !['lobby', 'over'].includes(state.phase);
  $('chattext').disabled = muted;
  $('chatform').querySelector('button').disabled = muted;
  $('chattext').placeholder = muted ? 'Scanners can’t talk' : 'Say something';
}

/* ---------- shared pieces ---------- */

/** An item's outline icon, drawn by the icon font. */
const picture = (item, size = '') => el('span', { class: `icon ${size}`, 'aria-hidden': 'true' }, item.icon);
const labelled = (item) => [picture(item), ` ${item.name}`];

const heading = (title, text) => el('div', { class: 'heading' },
  el('h1', {}, title), text && el('p', {}, text));

/** There are no timers, so the host can carry on if someone has wandered off. */
const moveOn = () => state.you.isHost && el('button', {
  id: 'moveon',
  class: 'quiet',
  onclick: () => {
    const { phase } = state;
    if (confirm('Carry on without waiting? Anyone who has not finished will be skipped.')) send('moveon', { phase });
  },
}, 'Skip waiting');

function signals(list = state.signals) {
  if (!list.length) return null;
  return el('section', { class: 'signals', 'aria-label': 'Hints from the Scanner' },
    list.map((s, i) => el('div', { class: 'signal' },
      el('span', { class: 'when' }, `Hint ${i + 1}`),
      el('span', {}, s.left),
      s.value === null
        ? el('span', { class: 'lost' }, 'no reading')
        : el('span', { class: 'track', role: 'img', 'aria-label': `${s.value}% of the way from ${s.left} to ${s.right}` },
          el('i', { style: `left:${s.value}%` })),
      el('span', {}, s.right))));
}

/** All suitcases, grouped by owner. `onpick` makes them clickable. */
function suitcases({ onpick, canPick = () => true, onlyMine = false } = {}) {
  const owners = state.players.filter((p) => state.cards.some((c) => c.ownerId === p.id))
    .filter((p) => !onlyMine || p.id === state.you.id);
  return el('div', { class: `walls ${onlyMine ? 'single' : ''}` }, owners.map((p) => el('section', { class: 'wall' },
    el('h2', {}, p.id === state.you.id ? 'Your suitcase' : p.name),
    el('div', { class: 'frames' }, state.cards.filter((c) => c.ownerId === p.id).map((c) => {
      const clickable = onpick && canPick(c);
      const contraband = c.id === state.secretCard;
      return el(clickable ? 'button' : 'div', {
        id: `card${c.id}`,
        class: `frame ${choice === c.id && onpick ? 'chosen' : ''} ${contraband ? 'contraband' : ''}`,
        'aria-pressed': clickable ? String(choice === c.id) : null,
        onclick: clickable ? () => { choice = c.id; onpick(c); drawMain(); } : null,
      },
      picture(c, 'art'),
      el('span', { class: 'plaque' }, c.name),
      contraband && el('span', { class: 'tag' }, 'Contraband'));
    })))));
}

/* ---------- screens ---------- */

function home() {
  const go = (type) => {
    const name = $('name').value;
    if (!name.trim()) { toast('Enter a nickname first.'); $('name').focus(); return; }
    send(type, { name, code: $('code').value });
  };
  return [el('div', { class: 'home' },
    el('div', { class: 'pitch' },
      el('h1', {}, 'Someone packed something they shouldn’t have.'),
      el('p', {}, 'Nobody boards until it’s found. The baggage scanner saw everything, but it’s broken and can only give two hints. One of the passengers is the smuggler. Find the contraband on any of three flights to win.'),
      el('p', { class: 'facts' }, '4 to 8 players, no time limits')),
    el('form', { class: 'door', onsubmit: (e) => { e.preventDefault(); go($('code').value.trim() ? 'join' : 'create'); } },
      el('label', { for: 'name' }, 'Nickname'),
      el('input', { id: 'name', maxlength: 16, autocomplete: 'nickname' }),
      el('label', { for: 'code' }, 'Room code'),
      el('div', { class: 'row' },
        el('input', { id: 'code', maxlength: 4, autocomplete: 'off', autocapitalize: 'characters', class: 'codebox' }),
        el('button', { type: 'button', onclick: () => ($('code').value.trim() ? go('join') : toast('Enter the 4-letter room code.')) }, 'Join room')),
      el('p', { class: 'or' }, 'No code?'),
      el('button', { type: 'button', class: 'main', onclick: () => go('create') }, 'Create a new room')))];
}

function lobby() {
  const here = state.players.filter((p) => p.connected).length;
  const missing = state.minPlayers - here;
  const host = state.players.find((p) => p.isHost);
  return [
    heading('Now boarding', 'Friends can join with this code.'),
    el('div', { class: 'bigcode' }, code),
    el('div', { class: 'startbox' },
      el('button', { id: 'start', class: 'main', disabled: missing > 0 || !state.you.isHost, onclick: () => send('start') }, 'Start the game'),
      el('p', { class: 'wait' },
        missing > 0 ? `${here} of ${state.minPlayers} players here. ${missing} more needed to start.`
          : state.you.isHost ? 'Everyone is here. Start when you are ready.'
            : `Ready. Only the host, ${host?.name ?? 'the room creator'}, can press start.`),
      state.you.isHost && state.players.length < state.maxPlayers
        && el('button', { id: 'addbot', onclick: () => send('addbot') }, 'Add practice bot')),
    state.you.isHost
      ? el('label', { class: 'switch' },
        el('input', { id: 'adult', type: 'checkbox', checked: state.adult, onchange: (e) => send('adult', { on: e.target.checked }) }),
        el('span', {}, '18+ items', el('small', {}, 'Adds one adult item to every suitcase')))
      : state.adult && el('p', {}, 'This room has 18+ items switched on.'),
    el('section', { class: 'rules' },
      el('h2', {}, 'How to play'),
      el('ul', {},
        el('li', {}, el('b', {}, 'The Smuggler'), ' looks like any other passenger, but secretly picks one item in their suitcase as the contraband.'),
        el('li', {}, el('b', {}, 'The Scanner'), ' knows which item it is, but can only set two hint sliders.'),
        el('li', {}, el('b', {}, 'The Passengers'), ' discuss the hints, then each flag an item. They win if more than half of them flag the contraband.'),
        el('li', {}, 'If they miss it, everyone repacks for the next flight with new items and new hints. The Smuggler stays the same, and wins after three flights.'))),
  ];
}

const flightName = () => `Flight ${state.round} of ${state.rounds}`;

function pick() {
  if (state.you.role === 'smuggler') {
    return [
      heading('You are the Smuggler', `${flightName()}. Choose which item in your suitcase is contraband. Only the Scanner will know.`),
      suitcases({ onlyMine: true, onpick: () => {} }),
      el('div', { class: 'actions' },
        el('button', { id: 'confirm', class: 'main', disabled: choice === null, onclick: () => send('pick', { card: choice }) }, 'Smuggle it')),
    ];
  }
  return [
    state.you.role === 'scanner'
      ? heading('You are the Scanner', `${flightName()}. The Smuggler is packing. Soon you will see the contraband and send your hints.`)
      : heading('You are a Passenger', `${flightName()}. Someone here is packing contraband. Look over the suitcases while you wait.`),
    suitcases(),
    moveOn(),
  ];
}

function signal() {
  if (state.you.role !== 'scanner') return [heading(flightName(), 'The Scanner is warming up.'), suitcases(), moveOn()];
  const contraband = state.cards[state.secretCard];
  return [
    heading(flightName(), ['Describe the contraband: ', ...labelled(contraband)]),
    el('div', { class: 'dial' },
      state.sliders.map(([left, right], i) => el('div', { class: 'hint' },
        el('div', { class: 'ends' }, el('b', {}, left), el('b', {}, right)),
        el('input', {
          id: `dial${i}`, type: 'range', min: 0, max: 100, value: dials[i],
          'aria-label': `From ${left} to ${right}`,
          oninput: (e) => { dials[i] = Number(e.target.value); },
          onchange: () => send('signal', { values: dials }),
        }))),
      el('button', { id: 'sendsignal', class: 'main', onclick: () => send('signal', { values: dials, final: true }) }, 'Send hints')),
    suitcases(),
  ];
}

function talk() {
  const isScanner = state.you.role === 'scanner';
  return [
    heading('Talk it over', isScanner ? 'Listen in. You cannot reply.' : 'What fits the hints? Who seems nervous? Take as long as you like.'),
    signals(),
    suitcases(),
    el('div', { class: 'actions' },
      !isScanner && el('button', { id: 'ready', class: 'main', disabled: state.iAmReady, onclick: () => send('ready') },
        state.iAmReady ? 'Waiting for the others' : 'Ready to vote'),
      el('span', {}, `${state.doneCount} of ${state.seatCount} ready`),
      moveOn()),
  ];
}

function vote() {
  const isScanner = state.you.role === 'scanner';
  const locked = Boolean(state.myVote?.locked);
  return [
    heading('Which item is contraband?', isScanner ? 'The passengers are deciding.' : locked ? 'You have flagged an item.' : 'Choose one item, then flag it.'),
    signals(),
    suitcases(isScanner ? {} : {
      onpick: (c) => send('vote', { card: c.id }),
      canPick: (c) => !locked && c.ownerId !== state.you.id,
    }),
    el('div', { class: 'actions' },
      !isScanner && el('button', { id: 'lock', class: 'main', disabled: locked || choice === null, onclick: () => send('vote', { card: choice, locked: true }) },
        locked ? 'Flagged' : choice === null ? 'Choose an item' : `Flag ${state.cards[choice].name}`),
      el('span', {}, `${state.doneCount} of ${state.seatCount} have flagged`),
      moveOn()),
  ];
}

function verdict() {
  const left = state.rounds - state.round;
  return [
    heading('Wrong item', `The contraband got through, and the Smuggler is still among you. ${left} ${left === 1 ? 'flight' : 'flights'} left.`),
    state.you.isHost
      ? el('button', { id: 'next', class: 'main', onclick: () => send('moveon', { phase: 'verdict' }) }, 'Next flight')
      : el('p', { class: 'wait' }, 'Waiting for the host to start the next flight.'),
    signals(),
    suitcases(),
  ];
}

function over() {
  const passengersWon = state.winner === 'passengers';
  const smuggler = state.players.find((p) => p.role === 'smuggler');
  const contraband = state.cards[state.secretCard];
  const youWon = (state.you.role === 'smuggler') !== passengersWon;
  return [
    heading(passengersWon ? 'Cleared for take-off' : 'The Smuggler slipped through', youWon ? 'You won.' : 'You lost this one.'),
    el('div', { class: 'reveal' },
      picture(contraband, 'art'),
      el('p', {}, el('b', {}, smuggler?.name ?? 'The Smuggler'), ' packed the ', el('b', {}, contraband.name), '.')),
    state.you.isHost
      ? el('button', { id: 'again', class: 'main', onclick: () => send('lobby') }, 'Play again')
      : el('p', { class: 'wait' }, 'Waiting for the host to start another game.'),
    state.history.map((round, i) => el('section', { class: 'votes' },
      el('h2', {}, `Flight ${i + 1}: `, labelled(round.contraband)),
      signals(round.signals),
      el('ul', {}, round.votes.map((v) => el('li', { class: v.right ? 'right' : '' },
        el('b', {}, nameOf(v.playerId)),
        el('span', {}, v.choice ? [labelled(v.choice), v.right && ' ✓'].flat() : 'No vote')))))),
  ].flat();
}

$('chatform').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('chattext').value.trim();
  if (!text) return;
  send('chat', { text });
  $('chattext').value = '';
});

draw();
connect();

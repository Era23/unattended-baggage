# Unattended Baggage

An original online party game for 4 to 8 players.

Run `npm install` once, then `npm start`, and open http://localhost:4321.
To test alone, create a room and click **Add practice bot** three times.

- `HOST=0.0.0.0 npm start` lets other devices on your Wi-Fi join.
- `npm test` checks the rules, the secrecy and a full networked game.

| File | What it does |
|---|---|
| `data/` | The items and hints, one per line. Edit these to customise the game. |
| `content.js` | Loads the files in `data/` |
| `game.js` | All the rules, plus the practice bots |
| `server.js` | Rooms and connections |
| `public/` | What players see |

Rooms live in memory, so restarting the server ends all games.

## Changing items and hints

Open a file in `data/`, add or delete a line, then restart the server.

- `items.txt` and `items-18plus.txt`: a picture, a space, then a short name, like `🎻 Violin`.
  If a word is longer than 9 letters, put `|` where it may split, like `Skate|board`.
- `hints.txt` and `hints-18plus.txt`: two opposites, like `Quiet / Loud`.

Run `npm test` afterwards to catch duplicates and names that are too long.

The outlined icons are drawn by Noto Emoji (SIL Open Font License, see `public/icons/LICENSE.txt`).
Each one uses a single emoji. Combined emoji, such as people with jobs, may not display properly.

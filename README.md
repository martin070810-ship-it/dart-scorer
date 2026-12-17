# 🎯 Dart Scorer

A darts scoring **PWA** (installable web app) for X01 games — 501 / 301 / 701 —
with checkout suggestions, multiple players, legs, and saved stats. No
framework, no build step, works offline. Built to install on an iPhone from
Windows without a Mac or the App Store.

## Features

- **X01 games**: 501 / 301 / 701, configurable legs (first to N).
- **Player registry**: add / rename / delete players on the **Players** tab;
  pick them for each game. Stats follow a stable id, so renaming keeps history.
- **Double-out** play with live **checkout suggestions** (e.g. `T20 T20 Bull`).
- **Multiple players** with turn rotation and a legs scoreboard.
- **Stats per player**: 3-dart average, first-9 average, doubles %, best leg,
  highest visit, legs & wins — saved on the device (`localStorage`).
- **Play a friend online** (optional): host a match, share a 6-character code,
  and both devices stay in sync live. See [Play online](#play-online).
- **Offline**: service worker caches the app; installable to your home screen.

### How the stats are collected

- **3-dart average** = total points ÷ darts thrown × 3.
- **First-9 average** = points over each leg's first 9 darts (first 3 visits),
  averaged.
- **Doubles %** = finishing doubles hit ÷ darts thrown at a double. Games are
  double-out, so you're asked *"darts thrown at a double?"* whenever a visit
  **leaves you on 50 or below** (including a visit that drops you into it) or
  **checks out** — the finishing dart is always a double, so every checkout
  counts as a hit.

## Play online

Two people on separate devices can play the **same live match** — each enters
their own throws and both scoreboards stay in sync. This is **optional**: until
you set up Firebase (below), the online buttons just show a hint and everything
else works exactly as before.

### How it works

The scoring engine is deterministic, so a match is stored as a **config plus an
ordered log of visits**, in a free [Firebase Realtime
Database](https://firebase.google.com/). Each device rebuilds the board by
replaying that log — a throw is one appended visit, undo removes the last one.
No account or login for players; a room is reached only by its unguessable code.

### One-time setup (free)

1. Go to the [Firebase console](https://console.firebase.google.com) → create a
   project.
2. **Build → Realtime Database → Create database** (start in *locked* mode).
3. Open the **Rules** tab and paste this, then **Publish** (capability model —
   a room/pool is reachable only with its code; the lists aren't enumerable):
   ```json
   {
     "rules": {
       "rooms": { "$room": { ".read": true, ".write": true } },
       "pool":  { "$pool": { ".read": true, ".write": true } }
     }
   }
   ```
4. **Project settings (⚙) → Your apps → Web app (`</>`)**; copy the config values
   into [`js/firebase-config.js`](js/firebase-config.js) (the `databaseURL` is the
   key one for Realtime Database).

Deploy the app over HTTPS (GitHub Pages works — see below) so both phones can
reach it.

### Playing a match

1. Both players open the app. One sets up the match (two players, start score,
   legs) and taps **🌐 Play online** → a 6-character **code** appears.
2. The other taps **↳ Join game**, enters the code, and attaches as player 2.
3. Each device controls its own player: your numpad is live on your turn and
   dimmed (with a "waiting" banner) otherwise. Either player can undo the last
   visit. The finished game is saved to each device's local history.

> v1 is exactly two players, and anyone with a room code can read/write that
> room — it's meant for you and friends, not a public listing.

## Shared stats across devices

By default your players and game history live in the browser's `localStorage` —
per-device, not shared. To **pool players and stats** with a friend (or across
your own devices), use a **shared pool** (also backed by the Firebase above):

1. On the **Players** tab, under **Shared pool**, tap **Create pool** → a code
   appears. Your existing players and games seed the pool.
2. Your friend taps **Join pool**, enters that code, and from then on you both
   see the same player list and a **combined** game history / stats.

Both devices sync live: a new player or finished game on one shows up on the
other. It also works offline — changes queue in `localStorage` and re-sync next
time you're online. Leaving a pool keeps your local copy.

> The pool is reached only by its code (not listable), same as online rooms.
> Games are stored append-only so two devices never overwrite each other, and an
> online match is recorded once across both pools.

## Run locally (Windows)

**Recommended — with saved stats.** Run the bundled dev server (Node, no
dependencies). It serves the app and persists your games and players to
`data/darts-data.json` so they survive between sessions:

```bash
node tools/server.mjs          # http://localhost:8000
# PORT=5000 node tools/server.mjs   # custom port
```

**Quick / stats in the browser only.** Any static server works, but data lives
only in that browser's `localStorage` (no file is written):

```bash
python -m http.server 8000     # or:  npx serve -l 8000
```

Then open <http://localhost:8000>. Play a game; finished games appear under
**Stats**.

### Where stats are stored

The app's runtime store is always `localStorage`. When the dev server is running
it also mirrors every change to `data/darts-data.json`, and loads from that file
on startup (the file is the source of truth). Published to GitHub Pages or opened
without the server, it simply uses `localStorage`. To seed sample data, open
<http://localhost:8000/tools/seed.html>.

## Install on your iPhone

iOS only installs PWAs served over **HTTPS**. Easiest free option:

1. Create a GitHub repo and push this folder.
2. Repo → **Settings → Pages** → deploy from the `main` branch, root.
3. Open the published `https://…github.io/…` URL in **Safari** on your iPhone.
4. Tap **Share → Add to Home Screen**. It launches full-screen and works offline.

(For quick phone testing without publishing, run a tunnel to `localhost:8000`,
e.g. `npx localtunnel --port 8000`, and open that HTTPS URL in Safari.)

## Project layout

```
index.html              app shell (setup / game / stats screens)
css/styles.css          mobile-first dark theme
js/app.js               controller: screens, registry, numpad, overlays, PWA
js/game.js              X01 engine: scoring, bust, double-out, legs, stats
js/checkout.js          checkout suggestion solver
js/storage.js           persistence: localStorage + optional file sync
js/stats.js             lifetime per-player aggregates
js/cloud.js             online play: Firebase Realtime DB room + visit log
js/firebase-config.js   your Firebase project config (online play; optional)
manifest.webmanifest    PWA metadata
service-worker.js       offline cache
tools/server.mjs        dev server: serves app + saves data/darts-data.json
tools/seed.html         load sample games/players for testing
data/darts-data.json    saved games + players (created by the dev server)
icons/                  app icons (generated by tools/make_icons.py)
```

Regenerate icons with `python -I tools/make_icons.py`.

## Notes / v1 choices

- Score entry is **per visit** (enter your 3-dart total on the numpad).
- Games are **double-out** (all finishes on a double); there's no single-out
  option. When a visit finishes a leg, you're asked how many darts it took —
  this keeps the 3-dart average and "best leg" accurate.
- Not yet included: Cricket & other modes, dart-by-dart entry, cloud-synced
  stats, charts. (Online **live play** is supported — see [Play
  online](#play-online).)

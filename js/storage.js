// Persistence: a FIXED player roster + game history.
//
// Players are hardcoded (no add/rename/delete). Game history is stored in
// localStorage (synchronous — stats.js and the UI read it directly). On top of
// that, two optional mirrors:
//
//  1. Dev server (tools/server.mjs): mirrors history to data/darts-data.json.
//  2. A built-in shared Firebase location (js/cloud.js): both deployments use the
//     SAME node, so game history merges automatically across devices — no codes,
//     no UI. localStorage stays the source of truth; the cloud merges INTO it in
//     the background and fires a 'darts:data' event so the UI re-renders.
//
// Without either mirror it's plain localStorage.

import {
  isEnabled as cloudEnabled,
  poolGet, poolPutGame, poolClearGames, onPool,
} from './cloud.js';

const GAMES_KEY = 'darts.games.v1';
const DATA_URL = '/api/data';
const MAX_GAMES = 200;

// Built-in shared-stats location. Both computers run the same deployed app, so
// they share this node and their histories merge automatically. Capability
// model: reachable only via this constant, which isn't enumerable (same
// low-stakes model as the online rooms).
const SHARED_POOL = 'mb-darts-7f3a9c';

// The app's only players. Stable ids so both devices agree and stats key cleanly.
const PLAYERS = [
  { id: 'martin', name: 'Martin' },
  { id: 'balazs', name: 'Balázs' },
];

let diskAvailable = false;
let poolUnsub = null;

// The dev-server mirror (tools/server.mjs) only exists on localhost. On a static
// host (GitHub Pages) there's no /api/data, so don't probe it — it just 404s.
function isLocalDev() {
  try {
    return /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/.test(location.hostname);
  } catch {
    return false;
  }
}

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function rawWrite(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or unavailable; ignore */
  }
}

function write(key, value) {
  rawWrite(key, value);
  syncToDisk();
}

function snapshot() {
  return { games: loadGames(), registry: getPlayers() };
}

// Fire-and-forget push of the whole dataset to the dev server.
function syncToDisk() {
  if (!diskAvailable) return;
  fetch(DATA_URL, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(snapshot()),
  }).catch(() => { /* server went away; keep running on localStorage */ });
}

/**
 * Hydrate from the dev-server file (if running), then start the background
 * shared-stats sync (if Firebase is configured). Call once at startup. The cloud
 * sync never blocks first paint — updates arrive via the 'darts:data' event.
 */
export async function initStorage() {
  if (isLocalDev()) {
    try {
      const res = await fetch(DATA_URL, { cache: 'no-store' });
      if (res.ok) {
        diskAvailable = true;
        const disk = await res.json();
        if (disk.games && disk.games.length) {
          rawWrite(GAMES_KEY, Array.isArray(disk.games) ? disk.games : []);
        } else {
          syncToDisk(); // migrate existing localStorage into the fresh file
        }
      }
    } catch {
      /* dev server not running — localStorage only */
    }
  }

  if (cloudEnabled()) syncSharedStats();
}

function uid() {
  if (globalThis.crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'p' + Date.now().toString(36) + Math.random().toString(16).slice(2, 8);
}

// ───────── Players (fixed roster) ─────────
export function getPlayers() {
  return PLAYERS.map((p) => ({ ...p }));
}

// ───────── Game history ─────────
export function loadGames() {
  const games = read(GAMES_KEY, []);
  return Array.isArray(games) ? games : [];
}

/**
 * Hard reset: wipe local game history AND the shared cloud pool. Because both
 * are cleared before the app re-seeds, this breaks the re-seed loop (a device
 * holding old games would otherwise re-upload them on the next load). Call this
 * BEFORE initStorage() so the fresh boot has nothing to merge back in.
 */
export async function resetAll() {
  rawWrite(GAMES_KEY, []);
  if (cloudEnabled()) {
    try { await poolClearGames(SHARED_POOL); } catch { /* offline — pool clears on next online reset */ }
  }
}

/**
 * Save a finished game. A stable `gameId` is assigned (or taken from opts.id,
 * used for online matches so both devices write the same record once). When
 * Firebase is configured the record is pushed to the shared location.
 */
export function saveGame(record, opts = {}) {
  const id = opts.id || record.gameId || uid();
  record.gameId = id;
  const games = loadGames().filter((g) => g.gameId !== id); // replace any same-id
  games.unshift(record); // newest first
  write(GAMES_KEY, games.slice(0, MAX_GAMES));
  if (cloudEnabled()) poolPutGame(SHARED_POOL, id, record).catch(() => {});
}

// ───────── Shared-stats sync (automatic, no UI) ─────────
function syncSharedStats() {
  (async () => {
    try {
      const snap = await poolGet(SHARED_POOL);
      if (snap) mergeGames(snap.games);
      await seedGames();      // push any local-only games up
      await subscribe();      // live updates from the other device
    } catch {
      /* offline — localStorage only; will re-sync on next load */
    }
  })();
}

async function subscribe() {
  if (poolUnsub) { try { poolUnsub(); } catch { /* ignore */ } poolUnsub = null; }
  poolUnsub = await onPool(SHARED_POOL, (pool) => { if (pool) mergeGames(pool.games); });
}

// Ensure every local game has a stable id, then push them all up (idempotent).
async function seedGames() {
  const games = loadGames();
  let changed = false;
  for (const g of games) { if (!g.gameId) { g.gameId = uid(); changed = true; } }
  if (changed) rawWrite(GAMES_KEY, games);
  await Promise.all(games.map((g) => poolPutGame(SHARED_POOL, g.gameId, g).catch(() => {})));
}

// Union the cloud's games into localStorage by id, then notify the UI. Uses
// rawWrite so it never triggers an outbound sync (no feedback loop).
function mergeGames(poolGames) {
  const localGames = loadGames();
  const byId = new Map();
  for (const g of localGames) if (g.gameId) byId.set(g.gameId, g);
  const pg = poolGames || {};
  for (const id of Object.keys(pg)) {
    const g = pg[id];
    if (g && !byId.has(id)) byId.set(id, { ...g, gameId: id });
  }
  const legacy = localGames.filter((g) => !g.gameId);
  const merged = [...legacy, ...byId.values()]
    .sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0))
    .slice(0, MAX_GAMES);
  rawWrite(GAMES_KEY, merged);
  try { window.dispatchEvent(new CustomEvent('darts:data')); } catch { /* no window */ }
}

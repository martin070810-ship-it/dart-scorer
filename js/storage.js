// Persistence: a FIXED player roster + CLOUD-ONLY game history.
//
// Firebase Realtime Database (js/cloud.js) is the SINGLE source of truth for
// game history. There is NO localStorage copy. A device keeps only an in-memory
// mirror of the live DB subscription, so reads stay synchronous (stats.js and
// the UI call loadGames() directly) while the data itself lives only in the
// cloud. This is deliberate: because nothing is stored per-device, clearing the
// pool clears history everywhere — there is no local copy to re-seed it from.
//
// Players are hardcoded. Online two-player rooms live separately (rooms/<code>).
//
// Trade-off: history needs the network. Offline, Stats/Games are empty until
// the DB connects, and a game finished while offline can't be saved.

import {
  isEnabled as cloudEnabled,
  poolGet, poolPutGame, poolClearGames, onPool,
} from './cloud.js';

const MAX_GAMES = 200;

// Built-in shared location. Both computers run the same deployed app and share
// this node. Capability model: reachable only via this constant (not enumerable).
const SHARED_POOL = 'mb-darts-7f3a9c';

// The app's only players. Stable ids so both devices agree and stats key cleanly.
const PLAYERS = [
  { id: 'martin', name: 'Martin' },
  { id: 'balazs', name: 'Balázs' },
];

// Runtime-only mirror of the pool's games (newest first). Populated by the live
// subscription; NEVER persisted to disk or localStorage.
let gamesCache = [];
let poolUnsub = null;

function uid() {
  if (globalThis.crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'p' + Date.now().toString(36) + Math.random().toString(16).slice(2, 8);
}

function sortGames(list) {
  return list
    .slice()
    .sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0))
    .slice(0, MAX_GAMES);
}

// Turn the pool's { id: record } map into a sorted array (id stamped on each).
function mapToList(gamesMap) {
  const out = [];
  const m = gamesMap || {};
  for (const id of Object.keys(m)) {
    const g = m[id];
    if (g) out.push({ ...g, gameId: id });
  }
  return sortGames(out);
}

function emitChange() {
  try { window.dispatchEvent(new CustomEvent('darts:data')); } catch { /* no window */ }
}

// ───────── Players (fixed roster) ─────────
export function getPlayers() {
  return PLAYERS.map((p) => ({ ...p }));
}

// ───────── Game history (cloud-only; read from the in-memory mirror) ─────────
export function loadGames() {
  return gamesCache.map((g) => ({ ...g }));
}

/**
 * Save a finished game to the cloud pool. A stable `gameId` is assigned (or
 * taken from opts.id for online matches, so both devices write the same record
 * once). The in-memory mirror is updated optimistically for an instant UI
 * refresh; the live subscription then delivers the authoritative copy.
 */
export async function saveGame(record, opts = {}) {
  const id = opts.id || record.gameId || uid();
  record.gameId = id;
  gamesCache = sortGames([record, ...gamesCache.filter((g) => g.gameId !== id)]);
  emitChange();
  if (cloudEnabled()) {
    try { await poolPutGame(SHARED_POOL, id, record); } catch { /* offline — not saved */ }
  }
}

/**
 * Hard reset: wipe the cloud pool. With no local copy anywhere there is nothing
 * to re-seed from, so the clear is permanent across every device.
 */
export async function resetAll() {
  gamesCache = [];
  emitChange();
  if (cloudEnabled()) {
    try { await poolClearGames(SHARED_POOL); } catch { /* offline — retry a reset when online */ }
  }
}

/**
 * Load the initial snapshot from the pool, then subscribe for live updates.
 * Call once at startup. Does not block first paint — the UI renders empty and
 * re-renders via the 'darts:data' event once the snapshot arrives. Without
 * Firebase configured, history stays empty (session-only, nothing persisted).
 */
export async function initStorage() {
  // Drop any stale history left by older localStorage-based builds.
  try {
    localStorage.removeItem('darts.games.v1');
    localStorage.removeItem('darts.pool.v1');
  } catch { /* no localStorage */ }

  if (!cloudEnabled()) return;
  try {
    const snap = await poolGet(SHARED_POOL);
    gamesCache = mapToList(snap && snap.games);
    emitChange();
  } catch { /* offline — the subscription will populate it when it connects */ }
  await subscribe();
}

async function subscribe() {
  if (poolUnsub) { try { poolUnsub(); } catch { /* ignore */ } poolUnsub = null; }
  poolUnsub = await onPool(SHARED_POOL, (pool) => {
    gamesCache = mapToList(pool && pool.games);
    emitChange();
  });
}

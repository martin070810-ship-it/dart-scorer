// Persistence: game history + a registry of players.
//
// The runtime store is always localStorage (synchronous — stats.js and the UI
// read from it directly). There are two optional mirrors on top:
//
//  1. Dev server (tools/server.mjs): mirrors every change to data/darts-data.json
//     and loads from it on startup. Used only when running locally.
//
//  2. Shared Firebase "pool" (js/cloud.js): syncs a shared player registry and
//     game history across devices by a pool code. localStorage stays the source
//     of truth; the pool merges INTO it in the background and fires a
//     'darts:data' event so the UI can re-render. Games are keyed by a stable id
//     (append-only, idempotent); the registry is last-write-wins with tombstones.
//
// Without either mirror (e.g. GitHub Pages, no pool), it's plain localStorage.

import {
  isEnabled as cloudEnabled, randomCode,
  poolGet, poolPutGame, poolPutPlayer, poolClearGames, onPool,
} from './cloud.js';

const GAMES_KEY = 'darts.games.v1';
const REG_KEY = 'darts.registry.v1';
const POOL_KEY = 'darts.pool.v1';
const DATA_URL = '/api/data';
const MAX_GAMES = 200;

let diskAvailable = false;
let poolUnsub = null;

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
 * Hydrate from the dev-server file (if running), then from the shared pool (if a
 * pool code is saved and Firebase is configured). Call once at startup before
 * rendering. Pool sync runs in the background so it never blocks first paint.
 */
export async function initStorage() {
  // 1. Dev-server mirror (data/darts-data.json), if the server is running.
  try {
    const res = await fetch(DATA_URL, { cache: 'no-store' });
    if (res.ok) {
      diskAvailable = true;
      const disk = await res.json();
      const hasDisk =
        (disk.games && disk.games.length) || (disk.registry && disk.registry.length);
      if (hasDisk) {
        rawWrite(GAMES_KEY, Array.isArray(disk.games) ? disk.games : []);
        rawWrite(REG_KEY, Array.isArray(disk.registry) ? disk.registry : []);
      } else {
        syncToDisk(); // migrate existing localStorage into the fresh file
      }
    }
  } catch {
    /* dev server not running — localStorage only */
  }

  // 2. Shared pool — kick off in the background (updates arrive via 'darts:data').
  const pool = getPool();
  if (pool && cloudEnabled()) syncPoolInBackground(pool.code);
}

function uid() {
  if (globalThis.crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'p' + Date.now().toString(36) + Math.random().toString(16).slice(2, 8);
}

// ───────── Game history ─────────
export function loadGames() {
  const games = read(GAMES_KEY, []);
  return Array.isArray(games) ? games : [];
}

/**
 * Save a finished game. A stable `gameId` is assigned (or taken from opts.id,
 * used for online matches so both devices write the same record once). When a
 * pool is active the record is pushed to it, keyed by that id.
 */
export function saveGame(record, opts = {}) {
  const id = opts.id || record.gameId || uid();
  record.gameId = id;
  const games = loadGames().filter((g) => g.gameId !== id); // replace any same-id
  games.unshift(record); // newest first
  write(GAMES_KEY, games.slice(0, MAX_GAMES));

  const pool = getPool();
  if (pool && cloudEnabled()) poolPutGame(pool.code, id, record).catch(() => {});
}

export function clearGames() {
  write(GAMES_KEY, []);
  const pool = getPool();
  // In a pool this history is shared, so clear the pool's copy too.
  if (pool && cloudEnabled()) poolClearGames(pool.code).catch(() => {});
}

// ───────── Player registry ─────────
// Raw list may contain {deleted:true} tombstones (kept so deletes propagate in a
// pool); getPlayers() hides them.
function getPlayersRaw() {
  const players = read(REG_KEY, []);
  return Array.isArray(players) ? players : [];
}

export function getPlayers() {
  return getPlayersRaw().filter((p) => !p.deleted);
}

export function addPlayer(name) {
  const trimmed = String(name || '').trim();
  if (!trimmed) return null;
  const players = getPlayersRaw();
  const existing = players.find(
    (p) => !p.deleted && p.name.toLowerCase() === trimmed.toLowerCase()
  );
  if (existing) return existing;
  const player = { id: uid(), name: trimmed, createdAt: Date.now(), updatedAt: Date.now() };
  players.push(player);
  write(REG_KEY, players);
  pushPlayer(player);
  return player;
}

export function renamePlayer(id, name) {
  const trimmed = String(name || '').trim();
  if (!trimmed) return false;
  const players = getPlayersRaw();
  const p = players.find((x) => x.id === id);
  if (!p) return false;
  p.name = trimmed;
  p.updatedAt = Date.now();
  write(REG_KEY, players);
  pushPlayer(p);
  return true;
}

export function deletePlayer(id) {
  const pool = getPool();
  if (pool && cloudEnabled()) {
    // Tombstone so the deletion syncs to peers (and survives the next merge).
    const players = getPlayersRaw();
    const p = players.find((x) => x.id === id);
    const tomb = { id, deleted: true, updatedAt: Date.now() };
    if (p) { p.deleted = true; p.updatedAt = tomb.updatedAt; }
    else players.push(tomb);
    write(REG_KEY, players);
    poolPutPlayer(pool.code, id, tomb).catch(() => {});
  } else {
    write(REG_KEY, getPlayersRaw().filter((p) => p.id !== id));
  }
}

function pushPlayer(player) {
  const pool = getPool();
  if (pool && cloudEnabled()) poolPutPlayer(pool.code, player.id, player).catch(() => {});
}

// ───────── Shared pool ─────────
export function getPool() {
  const p = read(POOL_KEY, null);
  return p && p.code ? p : null;
}

/** Create a brand-new pool from the local data and start syncing. Returns the code. */
export async function createPool() {
  if (!cloudEnabled()) return null;
  const code = randomCode();
  rawWrite(POOL_KEY, { code });
  await seedPool(code);        // push local players/games up to the new pool
  await subscribePool(code);
  return code;
}

/** Join an existing pool by code: merge its data in, push local-only up, then sync. */
export async function joinPool(code) {
  if (!cloudEnabled()) return false;
  code = String(code || '').trim().toUpperCase();
  if (!code) return false;
  rawWrite(POOL_KEY, { code });
  const snap = await poolGet(code);
  if (snap) mergePoolSnapshot(snap);
  await seedPool(code);
  await subscribePool(code);
  return true;
}

/** Stop syncing. The local cache (players/games) is kept. */
export function leavePool() {
  if (poolUnsub) { try { poolUnsub(); } catch { /* ignore */ } poolUnsub = null; }
  try { localStorage.removeItem(POOL_KEY); } catch { /* ignore */ }
}

function syncPoolInBackground(code) {
  (async () => {
    try {
      const snap = await poolGet(code);
      if (snap) mergePoolSnapshot(snap);
      await seedPool(code);
      await subscribePool(code);
    } catch {
      /* offline — localStorage only; will re-sync on next load */
    }
  })();
}

async function subscribePool(code) {
  if (poolUnsub) { try { poolUnsub(); } catch { /* ignore */ } poolUnsub = null; }
  poolUnsub = await onPool(code, (pool) => { if (pool) mergePoolSnapshot(pool); });
}

// Push every local game (ensuring each has a stable id) and registry entry up.
// Idempotent: same ids overwrite. Called after merging, so it never clobbers
// newer peer data with older local data.
async function seedPool(code) {
  const games = loadGames();
  let changed = false;
  for (const g of games) { if (!g.gameId) { g.gameId = uid(); changed = true; } }
  if (changed) rawWrite(GAMES_KEY, games);

  const tasks = [];
  for (const g of games) tasks.push(poolPutGame(code, g.gameId, g).catch(() => {}));
  for (const p of getPlayersRaw()) {
    if (p.id) tasks.push(poolPutPlayer(code, p.id, p).catch(() => {}));
  }
  await Promise.all(tasks);
}

// Merge a pool snapshot INTO localStorage: union games by id, last-write-wins
// registry (by updatedAt) with tombstones, then notify the UI. Uses rawWrite so
// it never triggers an outbound sync (no feedback loop).
function mergePoolSnapshot(snap) {
  if (!snap) return;

  // Games — union by gameId; keep any legacy local games that lack an id.
  const localGames = loadGames();
  const byId = new Map();
  for (const g of localGames) if (g.gameId) byId.set(g.gameId, g);
  const poolGames = snap.games || {};
  for (const id of Object.keys(poolGames)) {
    const g = poolGames[id];
    if (g && !byId.has(id)) byId.set(id, { ...g, gameId: id });
  }
  const legacy = localGames.filter((g) => !g.gameId);
  const mergedGames = [...legacy, ...byId.values()]
    .sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0))
    .slice(0, MAX_GAMES);
  rawWrite(GAMES_KEY, mergedGames);

  // Registry — last-write-wins per id by updatedAt (tombstones included).
  const regById = new Map();
  for (const p of getPlayersRaw()) if (p.id) regById.set(p.id, p);
  const poolReg = snap.registry || {};
  for (const id of Object.keys(poolReg)) {
    const pp = poolReg[id];
    if (!pp) continue;
    const cur = regById.get(id);
    if (!cur || (pp.updatedAt || 0) > (cur.updatedAt || 0)) regById.set(id, { id, ...pp });
  }
  rawWrite(REG_KEY, [...regById.values()]);

  try { window.dispatchEvent(new CustomEvent('darts:data')); } catch { /* no window */ }
}

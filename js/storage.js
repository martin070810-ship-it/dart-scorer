// Persistence: game history + a registry of players.
// Primary store is localStorage. When the local dev server (tools/server.mjs) is
// running, every change is also mirrored to data/darts-data.json so stats survive
// between test sessions — and that file is the source of truth on load. Without
// the server (e.g. GitHub Pages / offline) it silently falls back to localStorage.

const GAMES_KEY = 'darts.games.v1';
const REG_KEY = 'darts.registry.v1';
const DATA_URL = '/api/data';

let diskAvailable = false;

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
 * Hydrate from data/darts-data.json via the dev server, if it's running. The
 * file wins when it has data; if it's empty, seed it from whatever is already in
 * localStorage. Call once at startup before rendering. Safe no-op with no server.
 */
export async function initStorage() {
  try {
    const res = await fetch(DATA_URL, { cache: 'no-store' });
    if (!res.ok) return;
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
  } catch {
    /* dev server not running — localStorage only */
  }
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

export function saveGame(record) {
  const games = loadGames();
  games.unshift(record); // newest first
  write(GAMES_KEY, games.slice(0, 200));
}

export function clearGames() {
  write(GAMES_KEY, []);
}

// ───────── Player registry ─────────
export function getPlayers() {
  const players = read(REG_KEY, []);
  return Array.isArray(players) ? players : [];
}

export function addPlayer(name) {
  const trimmed = String(name || '').trim();
  if (!trimmed) return null;
  const players = getPlayers();
  const existing = players.find((p) => p.name.toLowerCase() === trimmed.toLowerCase());
  if (existing) return existing;
  const player = { id: uid(), name: trimmed, createdAt: Date.now() };
  players.push(player);
  write(REG_KEY, players);
  return player;
}

export function renamePlayer(id, name) {
  const trimmed = String(name || '').trim();
  if (!trimmed) return false;
  const players = getPlayers();
  const p = players.find((x) => x.id === id);
  if (!p) return false;
  p.name = trimmed;
  write(REG_KEY, players);
  return true;
}

export function deletePlayer(id) {
  write(REG_KEY, getPlayers().filter((p) => p.id !== id));
}

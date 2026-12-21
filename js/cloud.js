// Lazy Firebase Realtime Database layer for online two-player play.
//
// Firebase is loaded on demand from the gstatic ESM CDN the first time an online
// action is taken, so the app has zero online cost (and no network dependency)
// until someone actually hosts or joins a game. If the config is missing or the
// CDN can't be reached, every function here fails gracefully and the caller
// falls back to local play.
//
// Data model — a room lives at `rooms/<CODE>`:
//   { config: {...}, log: { <pushKey>: {seat, points, opts} }, status, seats }
// Devices render by replaying `log` (ordered by push key) through a fresh
// DartsGame. See js/app.js.

import { firebaseConfig, isConfigured } from './firebase-config.js';

const CDN = 'https://www.gstatic.com/firebasejs/10.12.2';

let _fb = null; // memoised { db, fns } once loaded

// Characters chosen to avoid ambiguous glyphs (no 0/O, 1/I/L).
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function isEnabled() {
  return isConfigured();
}

export function randomCode(len = 6) {
  let out = '';
  const rnd = globalThis.crypto && crypto.getRandomValues
    ? () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32
    : Math.random;
  for (let i = 0; i < len; i++) {
    out += CODE_ALPHABET[Math.floor(rnd() * CODE_ALPHABET.length)];
  }
  return out;
}

// Load + init Firebase once. Throws if config missing or the CDN import fails;
// callers catch and fall back to local play.
async function fb() {
  if (_fb) return _fb;
  if (!isConfigured()) throw new Error('Firebase is not configured');
  const [{ initializeApp }, dbMod] = await Promise.all([
    import(`${CDN}/firebase-app.js`),
    import(`${CDN}/firebase-database.js`),
  ]);
  const app = initializeApp(firebaseConfig);
  const db = dbMod.getDatabase(app);
  _fb = { db, fns: dbMod };
  return _fb;
}

/** Create a room from a match config. Returns the room code. */
export async function createRoom(config) {
  const { db, fns } = await fb();
  const code = randomCode();
  await fns.set(fns.ref(db, `rooms/${code}`), {
    config,
    status: 'waiting',
    seats: { 0: true },
    createdAt: fns.serverTimestamp(),
  });
  return code;
}

/**
 * Join an existing room by code: claim seat 1 and return its config.
 * Returns null if the room doesn't exist. Throws on network/config failure.
 */
export async function joinRoom(code) {
  const { db, fns } = await fb();
  const roomRef = fns.ref(db, `rooms/${code}`);
  const snap = await fns.get(roomRef);
  if (!snap.exists()) return null;
  const room = snap.val();
  await fns.update(roomRef, { 'seats/1': true, status: 'playing' });
  return room.config;
}

/**
 * Subscribe to live room updates. `cb(room)` fires on every change (room may be
 * null if it was deleted). Returns an unsubscribe function.
 */
export async function onRoom(code, cb) {
  const { db, fns } = await fb();
  const roomRef = fns.ref(db, `rooms/${code}`);
  const off = fns.onValue(roomRef, (snap) => cb(snap.exists() ? snap.val() : null));
  return () => fns.off(roomRef, 'value', off);
}

/** Append a visit {seat, points, opts} to the room's ordered log. */
export async function appendVisit(code, visit) {
  const { db, fns } = await fb();
  await fns.push(fns.ref(db, `rooms/${code}/log`), visit);
}

/** Remove the most recent visit from the log (used by Undo). */
export async function popLastVisit(code) {
  const { db, fns } = await fb();
  const logRef = fns.ref(db, `rooms/${code}/log`);
  const lastQ = fns.query(logRef, fns.limitToLast(1));
  const snap = await fns.get(lastQ);
  if (!snap.exists()) return;
  let lastKey = null;
  snap.forEach((child) => { lastKey = child.key; });
  if (lastKey) await fns.remove(fns.ref(db, `rooms/${code}/log/${lastKey}`));
}

/** Set the room status: "waiting" | "playing" | "finished". */
export async function setStatus(code, status) {
  const { db, fns } = await fb();
  await fns.update(fns.ref(db, `rooms/${code}`), { status });
}

/**
 * Mark this device present at `rooms/<code>/presence/<seat>` and auto-clear it
 * when the connection drops (tab closed, network lost) via Firebase's
 * onDisconnect. Peers notice the change through their onRoom subscription.
 * Returns an unsubscribe that stops watching and clears our presence now.
 */
export async function markPresence(code, seat) {
  const { db, fns } = await fb();
  const presRef = fns.ref(db, `rooms/${code}/presence/${seat}`);
  const connRef = fns.ref(db, '.info/connected');
  const off = fns.onValue(connRef, (snap) => {
    if (snap.val() !== true) return;
    // Register the auto-remove BEFORE claiming presence, so a drop in between is covered.
    fns.onDisconnect(presRef).remove().catch(() => {});
    fns.set(presRef, fns.serverTimestamp()).catch(() => {});
  });
  return () => {
    try { fns.off(connRef, 'value', off); } catch { /* ignore */ }
    try { fns.onDisconnect(presRef).cancel(); } catch { /* ignore */ }
    fns.remove(presRef).catch(() => {});
  };
}

/**
 * Ordered list of visits from a room's `log` map. Firebase push keys sort
 * lexicographically by creation time, so sorting the keys gives chronological
 * order — independent of the object's enumeration order.
 */
export function orderedLog(logMap) {
  if (!logMap) return [];
  return Object.keys(logMap)
    .sort()
    .map((k) => logMap[k]);
}

// ───────── Shared stats pool (players + game history across devices) ─────────
// A pool lives at `pool/<CODE>` = { games: {<gameId>:record}, registry:
// {<playerId>:{...}} }. Games are keyed by a stable id so writes are idempotent
// and never clobber each other. See js/storage.js for the merge logic.

/** One-shot read of a pool's full snapshot (or null if it doesn't exist yet). */
export async function poolGet(code) {
  const { db, fns } = await fb();
  const snap = await fns.get(fns.ref(db, `pool/${code}`));
  return snap.exists() ? snap.val() : null;
}

/** Write a game record at a known id (idempotent — same id overwrites). */
export async function poolPutGame(code, id, game) {
  const { db, fns } = await fb();
  await fns.set(fns.ref(db, `pool/${code}/games/${id}`), game);
}

/** Remove the whole games node of a pool (used by "clear history"). */
export async function poolClearGames(code) {
  const { db, fns } = await fb();
  await fns.remove(fns.ref(db, `pool/${code}/games`));
}

/** Subscribe to live pool updates. `cb(pool|null)` on every change. Returns unsubscribe. */
export async function onPool(code, cb) {
  const { db, fns } = await fb();
  const r = fns.ref(db, `pool/${code}`);
  const off = fns.onValue(r, (snap) => cb(snap.exists() ? snap.val() : null));
  return () => fns.off(r, 'value', off);
}

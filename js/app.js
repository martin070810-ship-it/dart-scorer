// App controller: screen routing, registry, setup, game loop, stats, PWA.
import { DartsGame, threeDartAvg } from './game.js';
import { getCheckout } from './checkout.js';
import {
  saveGame, loadGames, clearGames,
  getPlayers, addPlayer, renamePlayer, deletePlayer,
  initStorage,
  getPool, createPool, joinPool, leavePool,
} from './storage.js';
import { aggregateByPlayer } from './stats.js';
import {
  isEnabled as cloudEnabled, createRoom, joinRoom, onRoom,
  appendVisit, popLastVisit, setStatus, orderedLog,
} from './cloud.js';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

// ───────── State ─────────
let game = null;
let entryValue = '';
let selected = [];          // ordered players chosen for the next game
let handicaps = {};         // playerId -> custom start score (overrides default)
let pending = null;         // { points, needFinish, needDouble }
let detailVals = { finish: 3, double: 1 };
let handicapTarget = null;  // playerId whose handicap the overlay is editing
// Online play: null for a local game, else { code, seat, status, unsub,
// opponentJoined, saved, finishedShown }. When set, the Firebase room's visit
// log is authoritative — `game` is rebuilt from it on every room update.
let online = null;

// ───────── Screen routing ─────────
function showScreen(name) {
  // The "Game" tab maps to "setup", but if a game is in progress it should
  // return to the live game rather than open a fresh setup form.
  if (name === 'setup' && game && !game.finished) name = 'game';

  $$('.screen').forEach((s) => s.classList.remove('active'));
  $(`#screen-${name}`).classList.add('active');
  // The game screen has no tab of its own; keep the "Game" tab highlighted.
  const activeTab = name === 'game' ? 'setup' : name;
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.screen === activeTab));
  if (name === 'setup') renderSetup();
  if (name === 'game') renderGame();
  if (name === 'players') renderRegistry();
  if (name === 'stats') renderStats();
  if (name === 'games') renderGames();
}
$$('.tab').forEach((t) => t.addEventListener('click', () => showScreen(t.dataset.screen)));

// ───────── Setup screen ─────────
const startScoreSeg = $('#start-score');
startScoreSeg.addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  startScoreSeg.querySelectorAll('button').forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
  renderSetup(); // propagate the new default to players without a handicap
});

function defaultStart() {
  return Number(startScoreSeg.querySelector('button.active').dataset.val);
}

function renderSetup() {
  const players = getPlayers();
  const chips = $('#registry-chips');
  $('#no-players-hint').style.display = players.length ? 'none' : 'block';

  // Drop any selected players that no longer exist.
  selected = selected.filter((id) => players.some((p) => p.id === id));

  chips.innerHTML = players
    .map((p) => {
      const idx = selected.indexOf(p.id);
      const on = idx >= 0;
      return `<button class="chip${on ? ' on' : ''}" data-id="${p.id}">
        ${on ? `<span class="chip-order">${idx + 1}</span>` : ''}${escapeHtml(p.name)}
      </button>`;
    })
    .join('');

  const def = defaultStart();
  const sel = $('#selected-players');
  sel.innerHTML = selected.length
    ? `<p class="sel-head">Tap a player's score to set a handicap (defaults to ${def})</p>` +
      selected
        .map((id, i) => {
          const custom = id in handicaps;
          const val = custom ? handicaps[id] : def;
          return `
          <div class="sel-row" data-id="${id}">
            <span class="sel-order">${i + 1}</span>
            <span class="sel-name">${escapeHtml(nameOf(players, id))}</span>
            <button class="sel-handicap${custom ? ' custom' : ''}" data-id="${id}">${val} ⚙</button>
            <button class="sel-remove" title="Remove">×</button>
          </div>`;
        })
        .join('')
    : '';
  if (selected.length > 1) enableDragSort();
}

// ───────── Drag-to-reorder selected players ─────────
function enableDragSort() {
  $$('#selected-players .sel-row').forEach((row) => {
    row.addEventListener('pointerdown', onRowPointerDown);
  });
}

function onRowPointerDown(e) {
  if (e.target.closest('button')) return; // let handicap / remove buttons work
  e.preventDefault();

  const row = e.currentTarget;
  const selEl = $('#selected-players');
  const liveRows = () => [...selEl.querySelectorAll('.sel-row')];
  const fromIndex = liveRows().indexOf(row);

  // Floating ghost that follows the pointer
  const rect = row.getBoundingClientRect();
  const ghost = row.cloneNode(true);
  Object.assign(ghost.style, {
    position: 'fixed',
    left: rect.left + 'px',
    top: rect.top + 'px',
    width: rect.width + 'px',
    pointerEvents: 'none',
    opacity: '0.88',
    zIndex: '100',
    boxShadow: '0 6px 20px rgba(0,0,0,0.5)',
    transition: 'none',
  });
  document.body.appendChild(ghost);
  row.classList.add('dragging');

  let targetIndex = fromIndex;

  const onMove = (ev) => {
    ghost.style.top = (ev.clientY - rect.height / 2) + 'px';
    const all = liveRows();
    let nearest = fromIndex;
    let nearestDist = Infinity;
    all.forEach((r, i) => {
      const rc = r.getBoundingClientRect();
      const dist = Math.abs(ev.clientY - (rc.top + rc.height / 2));
      if (dist < nearestDist) { nearestDist = dist; nearest = i; }
    });
    targetIndex = nearest;
    all.forEach((r, i) => r.classList.toggle('drag-over', i === targetIndex && i !== fromIndex));
  };

  const onUp = () => {
    document.removeEventListener('pointermove', onMove);
    ghost.remove();
    row.classList.remove('dragging');
    liveRows().forEach((r) => r.classList.remove('drag-over'));
    if (targetIndex !== fromIndex) {
      const [item] = selected.splice(fromIndex, 1);
      selected.splice(targetIndex, 0, item);
      renderSetup();
    }
  };

  document.addEventListener('pointermove', onMove);
  document.addEventListener('pointerup', onUp, { once: true });
}

function nameOf(players, id) {
  const p = players.find((x) => x.id === id);
  return p ? p.name : '?';
}

$('#registry-chips').addEventListener('click', (e) => {
  const btn = e.target.closest('.chip');
  if (!btn) return;
  const id = btn.dataset.id;
  const i = selected.indexOf(id);
  if (i >= 0) selected.splice(i, 1);
  else selected.push(id);
  renderSetup();
});

// Per-player handicap: a button on each selected row opens the handicap overlay.
$('#selected-players').addEventListener('click', (e) => {
  const hc = e.target.closest('.sel-handicap');
  if (hc) {
    openHandicapOverlay(hc.dataset.id);
    return;
  }
  const rm = e.target.closest('.sel-remove');
  if (!rm) return;
  const id = rm.closest('.sel-row').dataset.id;
  const i = selected.indexOf(id);
  if (i >= 0) selected.splice(i, 1);
  renderSetup();
});

$('#add-registered').addEventListener('click', () => {
  const input = $('#new-player-name');
  const p = addPlayer(input.value);
  input.value = '';
  if (p && !selected.includes(p.id)) selected.push(p.id);
  renderSetup();
});
$('#new-player-name').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('#add-registered').click();
});

$('#start-game').addEventListener('click', startGame);

function startGame() {
  const players = getPlayers();
  const chosen = selected
    .map((id) => players.find((p) => p.id === id))
    .filter(Boolean)
    .map((p) => ({ id: p.id, name: p.name, startScore: handicaps[p.id] }));
  if (chosen.length < 1) {
    alert('Pick at least one player.');
    return;
  }
  const startScore = Number(startScoreSeg.querySelector('button.active').dataset.val);
  const legsToWin = clampInt($('#legs-to-win').value, 1, 21, 3);

  leaveOnline(); // a local game is never attached to a room
  game = new DartsGame({ startScore, players: chosen, legsToWin, doubleOut: true });
  entryValue = '';
  renderGame();
  showScreen('game');
}

// ───────── Handicap overlay ─────────
const handicapOverlay = $('#overlay-handicap');

function openHandicapOverlay(id) {
  handicapTarget = id;
  const def = defaultStart();
  const val = id in handicaps ? handicaps[id] : def;
  $('#handicap-title').textContent = `Handicap — ${nameOf(getPlayers(), id)}`;
  $('#handicap-custom').value = val;
  syncHandicapPresets(val);
  handicapOverlay.classList.remove('hidden');
}

// Highlight the preset matching the current value (none if it's a custom number).
function syncHandicapPresets(val) {
  $$('#handicap-presets button').forEach((b) =>
    b.classList.toggle('active', Number(b.dataset.val) === Number(val))
  );
}

$('#handicap-presets').addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  $('#handicap-custom').value = btn.dataset.val; // custom field is the source of truth
  syncHandicapPresets(btn.dataset.val);
});

// Keep preset highlighting in sync while typing a custom value.
$('#handicap-custom').addEventListener('input', (e) => syncHandicapPresets(e.target.value));

$('#handicap-done').addEventListener('click', () => {
  const def = defaultStart();
  const v = clampInt($('#handicap-custom').value, 2, 1001, def);
  if (v === def) delete handicaps[handicapTarget]; // the default means "no handicap"
  else handicaps[handicapTarget] = v;
  handicapTarget = null;
  handicapOverlay.classList.add('hidden');
  renderSetup();
});

// ───────── Players (registry) screen ─────────
function renderRegistry() {
  renderPoolCard();
  const players = getPlayers();
  const statsByKey = new Map(aggregateByPlayer().map((s) => [s.id, s]));
  const list = $('#registry-list');
  if (players.length === 0) {
    list.innerHTML = '<p class="empty">No players yet. Add one above.</p>';
    return;
  }
  list.innerHTML = players
    .map((p) => {
      const s = statsByKey.get(p.id);
      const meta = s ? `${s.games} games · avg ${s.average.toFixed(1)}` : 'no games yet';
      return `
        <div class="reg-row" data-id="${p.id}">
          <div class="reg-info">
            <span class="reg-name">${escapeHtml(p.name)}</span>
            <span class="reg-meta">${meta}</span>
          </div>
          <div class="reg-actions">
            <button class="btn ghost reg-rename">Rename</button>
            <button class="btn ghost danger reg-delete">Delete</button>
          </div>
        </div>`;
    })
    .join('');
}

$('#reg-add').addEventListener('click', () => {
  const input = $('#reg-player-name');
  if (addPlayer(input.value)) input.value = '';
  renderRegistry();
});
$('#reg-player-name').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('#reg-add').click();
});

$('#registry-list').addEventListener('click', (e) => {
  const row = e.target.closest('.reg-row');
  if (!row) return;
  const id = row.dataset.id;
  if (e.target.closest('.reg-rename')) {
    const current = getPlayers().find((p) => p.id === id);
    const name = prompt('Rename player:', current ? current.name : '');
    if (name) renamePlayer(id, name);
    renderRegistry();
  } else if (e.target.closest('.reg-delete')) {
    if (confirm('Delete this player? Their past games stay in history.')) {
      deletePlayer(id);
      selected = selected.filter((s) => s !== id);
      renderRegistry();
    }
  }
});

// ───────── Shared pool (sync players + stats across devices) ─────────
function renderPoolCard() {
  const statusEl = $('#pool-status');
  const actionsEl = $('#pool-actions');
  const hintEl = $('#pool-hint');
  if (!statusEl) return;
  hintEl.classList.add('hidden');

  if (!cloudEnabled()) {
    statusEl.innerHTML = '<span class="pool-dot"></span> Not available on this device';
    actionsEl.innerHTML = '';
    showOnlineHint(hintEl, firebaseHintText());
    return;
  }
  const pool = getPool();
  if (pool) {
    statusEl.innerHTML =
      `<span class="pool-dot on"></span> Synced · code <strong>${escapeHtml(pool.code)}</strong>`;
    actionsEl.innerHTML =
      '<button id="pool-copy" class="btn ghost">Copy code</button>' +
      '<button id="pool-leave" class="btn ghost danger">Leave pool</button>';
  } else {
    statusEl.innerHTML = '<span class="pool-dot"></span> Not synced — this device only';
    actionsEl.innerHTML =
      '<button id="pool-create" class="btn ghost">Create pool</button>' +
      '<button id="pool-join" class="btn ghost">Join pool</button>';
  }
}

// Delegated so it survives re-renders of the buttons.
$('#pool-card').addEventListener('click', async (e) => {
  const hint = $('#pool-hint');
  if (e.target.closest('#pool-create')) {
    setPoolBusy(true);
    try {
      const code = await createPool();
      if (code) showOnlineHint(hint, `Pool created. Share code ${code} with your friend.`);
    } catch { showOnlineHint(hint, 'Could not create the pool — check your connection.'); }
    finally { setPoolBusy(false); renderPoolCard(); }
  } else if (e.target.closest('#pool-join')) {
    $('#pool-join-error').classList.add('hidden');
    $('#pool-code-input').value = '';
    $('#overlay-pool').classList.remove('hidden');
    $('#pool-code-input').focus();
  } else if (e.target.closest('#pool-copy')) {
    const pool = getPool();
    if (pool && navigator.clipboard) {
      navigator.clipboard.writeText(pool.code)
        .then(() => showOnlineHint(hint, 'Code copied to clipboard.'))
        .catch(() => {});
    }
  } else if (e.target.closest('#pool-leave')) {
    if (confirm('Leave the shared pool? Your local copy of players and games stays on this device.')) {
      leavePool();
      renderPoolCard();
    }
  }
});

$('#pool-join-confirm').addEventListener('click', doJoinPool);
$('#pool-code-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') doJoinPool(); });
$('#overlay-pool').addEventListener('click', (e) => {
  if (e.target === $('#overlay-pool') || e.target.closest('#pool-close')) {
    $('#overlay-pool').classList.add('hidden');
  }
});

async function doJoinPool() {
  const code = $('#pool-code-input').value.trim().toUpperCase();
  if (code.length < 4) return showOnlineHint($('#pool-join-error'), 'Enter the full code.');
  $('#pool-join-confirm').disabled = true;
  try {
    const ok = await joinPool(code);
    if (!ok) { showOnlineHint($('#pool-join-error'), 'Could not join — check Firebase setup.'); return; }
    $('#overlay-pool').classList.add('hidden');
    renderPoolCard();
    refreshActiveScreen();
  } catch {
    showOnlineHint($('#pool-join-error'), 'Could not join — check the code and your connection.');
  } finally {
    $('#pool-join-confirm').disabled = false;
  }
}

function setPoolBusy(b) {
  const c = $('#pool-create'); if (c) c.disabled = b;
  const j = $('#pool-join'); if (j) j.disabled = b;
}

// Re-render the active data screen when the pool merges new data in.
function refreshActiveScreen() {
  const active = document.querySelector('.screen.active');
  if (!active) return;
  if (active.id === 'screen-stats') renderStats();
  else if (active.id === 'screen-players') renderRegistry();
  else if (active.id === 'screen-games') renderGames();
  else if (active.id === 'screen-setup') renderSetup();
}
window.addEventListener('darts:data', refreshActiveScreen);

// ───────── Game screen ─────────
function renderGame() {
  if (!game) return;
  renderScoreboard();
  renderLegHistory();
  renderCheckoutHint();
  renderEntry();
  renderOnlineBanner();
  updateTurnGating();
  $('#btn-undo').disabled = !game.canUndo();
}

function renderScoreboard() {
  $('#scoreboard').innerHTML = game.players
    .map((p, i) => {
      const active = i === game.currentPlayer ? ' active' : '';
      const first9 = threeDartAvg(p.first9Scored, p.first9Darts).toFixed(1);
      const avg = threeDartAvg(p.matchScored, p.matchDarts).toFixed(1);
      const checkout = `${p.doubleHits}/${p.doubleAttempts}`;
      return `
        <div class="pscore${active}">
          <div class="ps-head">
            <span class="ps-big">${p.legs}</span>
            <div class="ps-rem">
              <span class="ps-name">${escapeHtml(p.name)}</span>
              <span class="ps-big">${game.scores[i]}</span>
            </div>
          </div>
          <div class="ps-stats">
            <div class="ps-stat"><span class="v">${p.matchDarts}</span></div>
            <div class="ps-stat"><span class="v">${first9}</span></div>
            <div class="ps-stat"><span class="v">${checkout}</span></div>
            <div class="ps-stat"><span class="v">${avg}</span></div>
          </div>
        </div>`;
    })
    .join('');
}

// Leg history columns flanking the numpad: left = player 1, right = player 2.
function renderLegHistory() {
  renderHistCol($('#hist-left'), 0);
  renderHistCol($('#hist-right'), 1);
}

function renderHistCol(el, idx) {
  const p = game.players[idx];
  if (!p) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  el.classList.remove('hidden');
  el.classList.toggle('active', idx === game.currentPlayer);
  const rows = game.legHistory[idx]
    .map((h) => `<div class="hist-row${h.bust ? ' bust' : ''}">${h.points}</div>`)
    .join('');
  el.innerHTML =
    `<div class="hist-name">${escapeHtml(p.name)}</div>` +
    `<div class="hist-list">${rows}</div>`;
  const list = el.querySelector('.hist-list');
  if (list) list.scrollTop = list.scrollHeight; // keep the latest visit in view
}

function renderCheckoutHint() {
  const hint = $('#checkout-hint');
  const combo = game.canCheckout() ? getCheckout(game.currentScore()) : null;
  if (!combo) {
    hint.classList.add('hidden');
    return;
  }
  hint.classList.remove('hidden');
  hint.innerHTML =
    `<span class="co-label">Checkout</span> ` +
    combo.map((d) => `<span class="co-dart">${d}</span>`).join('');
}

function renderEntry() {
  $('#entry-display').textContent = entryValue === '' ? '0' : entryValue;
}

$('.numpad').addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  const k = btn.dataset.k;
  if (k === 'clear') entryValue = '';
  else if (k === 'enter') return submitEntry();
  else {
    if (entryValue.length < 3) entryValue += k;
    if (Number(entryValue) > 180) entryValue = '180';
  }
  renderEntry();
});

// Physical-keyboard entry on the game screen (the on-screen numpad still works):
// digits type the score, Enter submits, Backspace deletes, Esc clears. Stays out
// of the way while a text field is focused (e.g. the join-code box).
document.addEventListener('keydown', (e) => {
  if (!game || game.finished) return;
  if (!$('#screen-game').classList.contains('active')) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return; // let browser shortcuts through
  const tag = (e.target.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || e.target.isContentEditable) return;

  // While the checkout/doubles overlay is open, Enter confirms and Esc cancels.
  if (!$('#overlay-detail').classList.contains('hidden')) {
    if (e.key === 'Enter') { e.preventDefault(); $('#detail-confirm').click(); }
    else if (e.key === 'Escape') { e.preventDefault(); cancelDetail(); }
    return;
  }

  if (e.key >= '0' && e.key <= '9') {
    if (isInputLocked()) return;
    e.preventDefault();
    if (entryValue.length < 3) entryValue += e.key;
    if (Number(entryValue) > 180) entryValue = '180';
    renderEntry();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (entryValue !== '') submitEntry(); // avoid an accidental 0-score on a stray Enter
  } else if (e.key === 'Backspace') {
    e.preventDefault();
    entryValue = entryValue.slice(0, -1);
    renderEntry();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    entryValue = '';
    renderEntry();
  }
});

// Quick-score buttons flanking the numpad: one tap submits that visit total.
$$('.quick-col').forEach((col) =>
  col.addEventListener('click', (e) => {
    const q = e.target.closest('.quick');
    if (!q) return;
    entryValue = q.dataset.quick;
    submitEntry();
  })
);

$('#btn-bust').addEventListener('click', () => {
  entryValue = '0';
  submitEntry();
});

$('#btn-undo').addEventListener('click', () => {
  if (online) {
    entryValue = '';
    renderEntry();
    popLastVisit(online.code).catch(onlineError); // listener re-renders on the echo
    return;
  }
  if (game && game.undo()) {
    entryValue = '';
    renderGame();
  }
});

$('#btn-quit').addEventListener('click', () => {
  if (confirm('Quit this game? It will not be saved.')) {
    leaveOnline();
    game = null;
    showScreen('setup');
  }
});

function submitEntry() {
  if (!game || game.finished) return;
  if (isInputLocked()) return; // online: not this device's turn / opponent absent
  const points = entryValue === '' ? 0 : Number(entryValue);
  const needFinish = game.wouldWin(points);
  const needDouble = game.needsDoubleQuestion(points);

  if (needFinish || needDouble) {
    pending = { points, needFinish, needDouble };
    openDetailOverlay(needFinish, needDouble);
    return;
  }
  commitVisit(points, {});
}

// Record a visit either locally or (online) by appending to the shared log.
// Online, the room listener rebuilds `game` and re-renders on the echo.
function commitVisit(points, opts) {
  if (online) {
    entryValue = '';
    renderEntry();
    appendVisit(online.code, { seat: online.seat, points, opts }).catch(onlineError);
    return;
  }
  afterVisit(game.recordVisit(points, opts));
}

function afterVisit(outcome) {
  entryValue = '';
  if (outcome && outcome.wonMatch) return finishMatch();
  renderGame();
}

function finishMatch() {
  saveGame(game.toRecord());
  $('#win-detail').textContent = `${game.winner.name} wins the match!`;
  $('#overlay-win').classList.remove('hidden');
}

// ───────── Detail overlay (finish darts / double darts) ─────────
const detailOverlay = $('#overlay-detail');
detailOverlay.addEventListener('click', (e) => {
  // Click on the backdrop (outside the card) cancels the visit and clears entry.
  if (e.target === detailOverlay) return cancelDetail();
  const btn = e.target.closest('button[data-v]');
  if (!btn) return;
  const group = btn.closest('[data-group]').dataset.group;
  btn.parentElement.querySelectorAll('button').forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
  detailVals[group] = Number(btn.dataset.v);
});

function cancelDetail() {
  detailOverlay.classList.add('hidden');
  pending = null;   // discard the un-recorded visit
  entryValue = '';  // clear the typed score
  renderEntry();
}

function openDetailOverlay(needFinish, needDouble) {
  detailVals = { finish: 3, double: 1 };
  setActive('[data-group="finish"]', '3');
  setActive('[data-group="double"]', '1');
  // Only offer dart counts that are actually possible for this score: a checkout
  // needs at least its shortest-path length (130 → 3 only, 100 → 2-3, 40 → 1-3)...
  const minF = game.minCheckoutDarts() || 1;
  $$('[data-group="finish"] button').forEach((b) =>
    b.classList.toggle('hidden', Number(b.dataset.v) < minF)
  );
  // ...and at most 4-minus-that-many darts could have been thrown at a double.
  // A checkout always finishes on a double, so drop the "0" option in that case.
  const maxD = game.maxDoubleDarts();
  const minD = needFinish ? 1 : 0;
  $$('[data-group="double"] button').forEach((b) => {
    const v = Number(b.dataset.v);
    b.classList.toggle('hidden', v > maxD || v < minD);
  });
  $('#q-finish').classList.toggle('hidden', !needFinish);
  $('#q-double').classList.toggle('hidden', !needDouble);
  $('#detail-title').textContent = needFinish ? `${game.current.name} — checkout!` : 'Doubles';
  detailOverlay.classList.remove('hidden');
}

function setActive(groupSel, val) {
  $$(`${groupSel} button`).forEach((b) => b.classList.toggle('active', b.dataset.v === val));
}

$('#detail-confirm').addEventListener('click', () => {
  detailOverlay.classList.add('hidden');
  const { points, needFinish, needDouble } = pending;
  pending = null;
  const opts = {};
  if (needFinish) opts.dartsOnFinish = detailVals.finish;
  if (needDouble) opts.dartsAtDouble = detailVals.double;
  commitVisit(points, opts);
});

// ───────── Win overlay ─────────
$('#win-newgame').addEventListener('click', () => {
  $('#overlay-win').classList.add('hidden');
  leaveOnline();
  game = null;
  showScreen('setup');
});

// ───────── Stats screen ─────────
function renderStats() {
  const players = aggregateByPlayer();
  const ps = $('#player-stats');
  if (players.length === 0) {
    ps.innerHTML = '<p class="empty">No games played yet.</p>';
  } else {
    ps.innerHTML = players
      .map(
        (p) => `
        <div class="stat-card">
          <div class="sc-head">
            <span class="sc-name">${escapeHtml(p.name)}</span>
            <span class="sc-sub">${p.games} games · ${p.wins} wins</span>
          </div>
          <div class="sc-grid">
            ${tile('3-dart avg', p.average.toFixed(1))}
            ${tile('First 9 avg', p.first9.toFixed(1))}
            ${tile('Doubles %', p.doubleAttempts ? p.doublePct.toFixed(0) + '%' : '—')}
            ${tile('Best leg', p.bestLegDarts ?? '—', 'darts')}
            ${tile('High visit', p.highestVisit || '—')}
            ${tile('Legs won', p.legsWon)}
          </div>
        </div>`
      )
      .join('');
  }
}

// ───────── Games screen (history + detail) ─────────
function renderGames() {
  const games = loadGames();
  const hist = $('#game-history');
  hist.innerHTML = games.length
    ? games
        .slice(0, 50)
        .map((g, idx) => {
          const date = new Date(g.finishedAt).toLocaleString();
          const showSets = g.setsToWin > 1;
          const scoreline = g.players
            .map((p) => `${escapeHtml(p.name)} ${showSets ? p.sets : (p.legsWon ?? p.legs)}`)
            .join(' · ');
          return `
            <div class="hrow" data-index="${idx}">
              <div class="hmain">
                <span class="htitle">${g.startScore}${g.doubleOut ? ' · DO' : ''} — 🏆 ${escapeHtml(g.winner || '—')}</span>
                <span class="hdate">${date}</span>
              </div>
              <div class="hscore">${scoreline}</div>
            </div>`;
        })
        .join('')
    : '<p class="empty">No games yet.</p>';
}

$('#game-history').addEventListener('click', (e) => {
  const row = e.target.closest('.hrow');
  if (!row) return;
  const g = loadGames()[Number(row.dataset.index)];
  if (g) openGameDetail(g);
});

function openGameDetail(g) {
  $('#game-detail-body').innerHTML = renderGameDetail(g);
  $('#overlay-game').classList.remove('hidden');
}

function renderGameDetail(g) {
  const date = new Date(g.finishedAt).toLocaleString();
  const showSets = g.setsToWin > 1;
  const fmt = [
    `${g.startScore}`,
    g.doubleOut ? 'double out' : 'single out',
    showSets ? `first to ${g.setsToWin} sets` : `first to ${g.legsToWin} legs`,
  ].join(' · ');

  const players = g.players
    .map((p) => {
      const isWin = g.winnerId ? g.winnerId === p.id : g.winner === p.name;
      const avg = threeDartAvg(p.scored, p.darts).toFixed(1);
      const first9 = threeDartAvg(p.first9Scored, p.first9Darts).toFixed(1);
      const result = showSets ? `${p.sets}–${p.legsWon ?? p.legs}` : `${p.legsWon ?? p.legs}`;
      const hc = p.startScore && p.startScore !== g.startScore ? ` · start ${p.startScore}` : '';
      return `
        <div class="gd-player${isWin ? ' win' : ''}">
          <div class="gd-phead">
            <span class="gd-pname">${isWin ? '🏆 ' : ''}${escapeHtml(p.name)}</span>
            <span class="gd-presult">${result} ${showSets ? 'sets–legs' : 'legs'}${hc}</span>
          </div>
          <div class="sc-grid">
            ${tile('3-dart avg', avg)}
            ${tile('First 9', first9)}
            ${tile('Checkout', `${p.doubleHits}/${p.doubleAttempts}`)}
            ${tile('Best leg', p.bestLegDarts ?? '—', 'darts')}
            ${tile('High visit', p.highestVisit || '—')}
            ${tile('Darts', p.darts)}
          </div>
        </div>`;
    })
    .join('');

  return `
    <h3 class="gd-title">🏆 ${escapeHtml(g.winner || '—')}</h3>
    <p class="gd-meta">${fmt}<br>${date}</p>
    ${players}`;
}

// Close the game-detail overlay via backdrop or the × button.
$('#overlay-game').addEventListener('click', (e) => {
  if (e.target === $('#overlay-game') || e.target.closest('#game-close')) {
    $('#overlay-game').classList.add('hidden');
  }
});

function tile(label, value, unit = '') {
  return `<div class="tile"><span class="tval">${value}${unit ? `<small> ${unit}</small>` : ''}</span><span class="tlabel">${label}</span></div>`;
}

$('#clear-history').addEventListener('click', () => {
  if (confirm('Delete all saved games and stats?')) {
    clearGames();
    renderGames();
  }
});

// ───────── Online play ─────────
// Host: build a room from the current setup and share its code.
$('#play-online').addEventListener('click', playOnline);
// Joiner: open the code-entry overlay.
$('#join-online').addEventListener('click', () => {
  if (!cloudEnabled()) return showOnlineHint($('#online-hint'), firebaseHintText());
  $('#join-error').classList.add('hidden');
  $('#join-code').value = '';
  $('#overlay-join').classList.remove('hidden');
  $('#join-code').focus();
});

$('#join-confirm').addEventListener('click', doJoin);
$('#join-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') doJoin(); });
$('#overlay-join').addEventListener('click', (e) => {
  if (e.target === $('#overlay-join') || e.target.closest('#join-close')) {
    $('#overlay-join').classList.add('hidden');
  }
});

async function playOnline() {
  if (!cloudEnabled()) return showOnlineHint($('#online-hint'), firebaseHintText());
  const config = buildOnlineConfig();
  if (!config) return;
  setOnlineBusy(true);
  try {
    const code = await createRoom(config);
    online = { code, seat: 0, status: 'waiting', opponentJoined: false };
    game = new DartsGame(config);
    entryValue = '';
    await subscribeRoom(code);
    showScreen('game');
  } catch (e) {
    onlineError(e);
    showOnlineHint($('#online-hint'),
      'Could not reach the online server. Check your connection and Firebase setup.');
  } finally {
    setOnlineBusy(false);
  }
}

async function doJoin() {
  const code = $('#join-code').value.trim().toUpperCase();
  if (code.length < 4) return showOnlineHint($('#join-error'), 'Enter the full code.');
  setJoinBusy(true);
  try {
    const config = await joinRoom(code);
    if (!config) { showOnlineHint($('#join-error'), 'No game found with that code.'); return; }
    online = { code, seat: 1, status: 'playing', opponentJoined: true };
    game = new DartsGame(config);
    entryValue = '';
    await subscribeRoom(code);
    $('#overlay-join').classList.add('hidden');
    showScreen('game');
  } catch (e) {
    onlineError(e);
    showOnlineHint($('#join-error'), 'Could not join. Check the code and your connection.');
  } finally {
    setJoinBusy(false);
  }
}

// Online needs exactly two players; the host picks both (joiner just attaches).
function buildOnlineConfig() {
  const players = getPlayers();
  const chosen = selected.map((id) => players.find((p) => p.id === id)).filter(Boolean);
  if (chosen.length !== 2) {
    showOnlineHint($('#online-hint'), 'Online play needs exactly 2 players — pick two above.');
    return null;
  }
  const startScore = defaultStart();
  const legsToWin = clampInt($('#legs-to-win').value, 1, 21, 3);
  const cfgPlayers = chosen.map((p) => ({
    id: p.id, name: p.name,
    startScore: handicaps[p.id] || startScore, // concrete number (no undefined for Firebase)
  }));
  return { startScore, legsToWin, doubleOut: true, players: cfgPlayers };
}

async function subscribeRoom(code) {
  const unsub = await onRoom(code, handleRoomUpdate);
  if (online && online.code === code) online.unsub = unsub;
  else unsub(); // we left before the subscription resolved
}

// The room changed: rebuild the game from config + the ordered visit log and
// re-render. This is the single source of truth while online.
function handleRoomUpdate(room) {
  if (!online || !room) return;
  online.status = room.status;
  online.opponentJoined = !!(room.seats && room.seats['1']);
  game = rebuildFromRoom(room);

  if (game.finished && !online.saved) {
    online.saved = true;
    // Deterministic id so both devices write the same record once (pool dedup).
    saveGame(game.toRecord(), { id: 'online:' + online.code });
    if (online.seat === 0) setStatus(online.code, 'finished').catch(onlineError);
  }
  renderGame();

  if (game.finished && !online.finishedShown) {
    online.finishedShown = true;
    $('#win-detail').textContent = `${game.winner.name} wins the match!`;
    $('#overlay-win').classList.remove('hidden');
  }
}

// Replay the shared log through a fresh engine to reconstruct the live state.
function rebuildFromRoom(room) {
  const g = new DartsGame(room.config);
  for (const v of orderedLog(room.log)) {
    if (g.finished) break;
    g.recordVisit(Number(v.points) || 0, v.opts || {});
  }
  return g;
}

function isMyTurn() {
  return !online || game.currentPlayer === online.seat;
}

// True when this device must not enter a visit right now (online: not our turn,
// opponent hasn't joined, or match over). Always false for a local game.
function isInputLocked() {
  return !!(online && (!isMyTurn() || !online.opponentJoined || game.finished));
}

function updateTurnGating() {
  $('.entry').classList.toggle('locked', isInputLocked());
}

function renderOnlineBanner() {
  const banner = $('#online-banner');
  if (!online) { banner.classList.add('hidden'); banner.innerHTML = ''; return; }
  banner.classList.remove('hidden');
  const me = game.players[online.seat];
  const youTag = me ? `<span class="ob-you">You: ${escapeHtml(me.name)}</span>` : '';

  if (!online.opponentJoined) {
    banner.innerHTML =
      `<span class="ob-wait">Waiting for opponent…</span>` +
      `<span class="ob-code">Code <strong>${online.code}</strong></span>`;
    return;
  }
  if (game.finished) {
    banner.innerHTML = `<span class="ob-turn">Game over</span>${youTag}`;
    return;
  }
  const label = isMyTurn()
    ? `<span class="ob-turn you">Your throw</span>`
    : `<span class="ob-turn">Waiting for ${escapeHtml(game.current.name)}…</span>`;
  banner.innerHTML = label + youTag;
}

function leaveOnline() {
  if (online && online.unsub) { try { online.unsub(); } catch { /* ignore */ } }
  online = null;
}

function showOnlineHint(el, msg) {
  el.textContent = msg;
  el.classList.remove('hidden');
}
function firebaseHintText() {
  return "Online play isn't set up yet — add your Firebase config in js/firebase-config.js (see the README).";
}
function setOnlineBusy(b) { $('#play-online').disabled = b; $('#join-online').disabled = b; }
function setJoinBusy(b) { $('#join-confirm').disabled = b; }
function onlineError(e) { console.warn('[online]', e); }

// ───────── Helpers ─────────
function clampInt(v, min, max, fallback) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
  );
}

// ───────── PWA ─────────
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('service-worker.js').catch(() => {});
  });
}

// ───────── Init ─────────
// Load any disk-persisted data first (dev server), then show the first screen.
initStorage().finally(() => showScreen('setup'));

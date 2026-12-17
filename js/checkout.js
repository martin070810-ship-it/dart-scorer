// Checkout suggestion solver.
// Finds a 1-3 dart finish for a remaining score, with the final dart a double
// (D1..D20 or Bull 50). Prefers standard, treble-heavy setups.

// Scoring darts (any dart can be used as a non-final dart), preference order.
function buildScorers() {
  const list = [];
  // Trebles first (T20..T1), highest value first.
  for (let n = 20; n >= 1; n--) list.push({ label: `T${n}`, val: n * 3 });
  list.push({ label: 'Bull', val: 50 }); // inner bull
  list.push({ label: '25', val: 25 });   // outer bull
  for (let n = 20; n >= 1; n--) list.push({ label: `${n}`, val: n }); // singles
  return list;
}

// Finishing darts: must be a double. Preference order favours common finishes.
function buildFinishers() {
  const pref = [20, 16, 18, 12, 10, 8, 14, 6, 4, 2, 17, 19, 15, 13, 11, 9, 7, 5, 3, 1];
  const list = pref.map((n) => ({ label: `D${n}`, val: n * 2 }));
  list.splice(1, 0, { label: 'DBull', val: 50 }); // bullseye as a double option
  return list;
}

const SCORERS = buildScorers();
const FINISHERS = buildFinishers();
const FIN_BY_VAL = new Map(FINISHERS.map((f) => [f.val, f]));

// A score is checkoutable (with double-out) if a valid finish exists.
export function getCheckout(remaining) {
  if (remaining < 2 || remaining > 170) return null;

  // 1 dart.
  if (FIN_BY_VAL.has(remaining)) return [FIN_BY_VAL.get(remaining).label];

  // 2 darts: scorer + finisher.
  for (const a of SCORERS) {
    const need = remaining - a.val;
    if (need >= 2 && FIN_BY_VAL.has(need)) {
      return [a.label, FIN_BY_VAL.get(need).label];
    }
  }

  // 3 darts: scorer + scorer + finisher.
  for (const a of SCORERS) {
    for (const b of SCORERS) {
      const need = remaining - a.val - b.val;
      if (need >= 2 && FIN_BY_VAL.has(need)) {
        return [a.label, b.label, FIN_BY_VAL.get(need).label];
      }
    }
  }
  return null;
}

export function isCheckoutable(remaining) {
  return getCheckout(remaining) !== null;
}

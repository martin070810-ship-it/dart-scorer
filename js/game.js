// X01 game engine: scoring, bust detection, double-out, legs, turn rotation,
// and per-player stat collection (3-dart avg, first-9 avg, doubles %).
import { getCheckout, isCheckoutable } from './checkout.js';

// At or below this remaining score a player is throwing at doubles (double-out only).
export const DOUBLE_ZONE = 50;

export class DartsGame {
  /**
   * @param {{startScore:number, players:{id?:string,name:string}[],
   *          legsToWin:number, doubleOut:boolean}} cfg
   */
  constructor(cfg) {
    this.startScore = cfg.startScore;
    this.doubleOut = !!cfg.doubleOut;
    this.legsToWin = Math.max(1, cfg.legsToWin || 1);
    this.startedAt = Date.now();

    this.players = cfg.players.map((p) => ({
      id: p.id || null,
      name: p.name,
      startScore: p.startScore || cfg.startScore, // per-player handicap
      legs: 0,          // legs won (first to legsToWin wins the match)
      legsWon: 0,       // same as legs; kept for the saved-record shape
      matchScored: 0,
      matchDarts: 0,
      first9Scored: 0,  // points in each leg's first 3 visits
      first9Darts: 0,
      highestVisit: 0,
      bestLegDarts: null,
      doubleAttempts: 0, // darts thrown at a double (sub-50 zone)
      doubleHits: 0,     // successful finishing doubles (sub-50 zone)
    }));

    this.finished = false;
    this.winner = null;
    this._undoStack = [];
    this._startLeg(0);
  }

  _startLeg(starter) {
    const n = this.players.length;
    this.scores = this.players.map((p) => p.startScore); // handicap-aware
    this.legDarts = Array(n).fill(0);
    this.legVisits = Array(n).fill(0);
    this.legHistory = this.players.map(() => []); // per-player visit log for this leg
    this.currentPlayer = starter;
    this.legStarter = starter;
  }

  get current() {
    return this.players[this.currentPlayer];
  }
  currentScore() {
    return this.scores[this.currentPlayer];
  }
  canCheckout() {
    return this.doubleOut && isCheckoutable(this.currentScore());
  }
  /**
   * Does the given visit involve throwing at a double? True when the visit ends
   * in the finishing zone (remaining ≤ 50) or is a checkout, and a double is
   * actually reachable from the starting score. Looks at where the visit *lands*,
   * so crossing into the zone (e.g. 141→20) counts.
   */
  needsDoubleQuestion(points) {
    return this._countsDouble(this.currentScore(), points);
  }
  // Shared predicate for the prompt and the doubles-% tally, so they never drift.
  _countsDouble(start, points) {
    return this._inZone(start, points) && this.maxDoubleDarts(start) >= 1;
  }
  _inZone(start, points) {
    if (!this.doubleOut) return false;
    const rem = start - points;
    if (rem === 0) return true;               // checkout — the finishing dart is always a double
    const resulting = rem >= 2 ? rem : start; // bust (rem < 0 or 1): score is unchanged
    return resulting <= DOUBLE_ZONE;
  }
  /**
   * Max darts that could have been thrown at a double this visit, from the given
   * remaining score. A shortest checkout of length L spends L-1 setup darts plus a
   * finishing double, leaving 4-L darts able to target a double (e.g. 130 needs
   * 3 darts → 1; 21 needs 2 → 2; 40 needs 1 → 3). 0 when no 3-dart checkout exists.
   */
  maxDoubleDarts(score = this.currentScore()) {
    if (!this.doubleOut) return 0;
    const co = getCheckout(score);
    return co ? 4 - co.length : 0;
  }
  /**
   * Fewest darts that can check out the given score (length of the shortest
   * checkout), or null if it isn't a 3-dart finish. 130 → 3, 100 → 2, 40 → 1.
   */
  minCheckoutDarts(score = this.currentScore()) {
    const co = getCheckout(score);
    return co ? co.length : null;
  }
  wouldWin(points) {
    return this.currentScore() - points === 0;
  }

  _snapshot() {
    return JSON.stringify({
      players: this.players,
      scores: this.scores,
      legDarts: this.legDarts,
      legVisits: this.legVisits,
      legHistory: this.legHistory,
      currentPlayer: this.currentPlayer,
      legStarter: this.legStarter,
      finished: this.finished,
      winner: this.winner ? this.players.indexOf(this.winner) : -1,
    });
  }

  _restore(snap) {
    const d = JSON.parse(snap);
    this.players = d.players;
    this.scores = d.scores;
    this.legDarts = d.legDarts;
    this.legVisits = d.legVisits;
    this.legHistory = d.legHistory;
    this.currentPlayer = d.currentPlayer;
    this.legStarter = d.legStarter;
    this.finished = d.finished;
    this.winner = d.winner >= 0 ? this.players[d.winner] : null;
  }

  /**
   * Record a visit (3-dart total).
   * @param {number} points 0..180
   * @param {{dartsOnFinish?:number, dartsAtDouble?:number}} [opts]
   */
  recordVisit(points, opts = {}) {
    if (this.finished) return { ignored: true };
    points = Math.max(0, Math.min(180, Math.floor(points || 0)));
    this._undoStack.push(this._snapshot());

    const p = this.currentPlayer;
    const pl = this.players[p];
    const start = this.scores[p];
    const rem = start - points;
    const inZone = this._countsDouble(start, points);

    let bust = false;
    let won = false;
    if (rem < 0) bust = true;
    else if (this.doubleOut && rem === 1) bust = true; // cannot finish on 1
    else if (rem === 0) won = true;

    const darts = won ? Math.max(1, Math.min(3, opts.dartsOnFinish || 3)) : 3;

    // Running totals.
    pl.matchDarts += darts;
    this.legDarts[p] += darts;
    if (!bust) {
      this.scores[p] = rem;
      pl.matchScored += points;
      if (points > pl.highestVisit) pl.highestVisit = points;
    }

    // First-9: the first three visits of each leg.
    if (this.legVisits[p] < 3) {
      pl.first9Darts += darts;
      if (!bust) pl.first9Scored += points;
    }
    this.legVisits[p] += 1;

    // Doubles tracking, only in the ≤50 finishing zone.
    if (inZone) {
      const atDouble = Math.max(0, Math.min(3, opts.dartsAtDouble ?? 1));
      pl.doubleAttempts += atDouble;
      if (won) pl.doubleHits += 1;
    }

    // Record the visit in this leg's history (score thrown + remaining after).
    this.legHistory[p].push({ points, remaining: this.scores[p], bust });

    if (won) return this._winLeg(p);
    this.currentPlayer = (p + 1) % this.players.length;
    return { bust, won: false, player: pl.name, points };
  }

  _winLeg(p) {
    const pl = this.players[p];
    if (pl.bestLegDarts === null || this.legDarts[p] < pl.bestLegDarts) {
      pl.bestLegDarts = this.legDarts[p];
    }
    pl.legs += 1;
    pl.legsWon += 1;

    if (pl.legs >= this.legsToWin) {
      this.finished = true;
      this.winner = pl;
      return { won: true, wonMatch: true, player: pl.name };
    }

    this._startLeg((this.legStarter + 1) % this.players.length);
    return { won: true, wonMatch: false, player: pl.name };
  }

  canUndo() {
    return this._undoStack.length > 0;
  }
  undo() {
    const snap = this._undoStack.pop();
    if (snap) this._restore(snap);
    return !!snap;
  }

  toRecord() {
    return {
      startedAt: this.startedAt,
      finishedAt: Date.now(),
      startScore: this.startScore,
      doubleOut: this.doubleOut,
      legsToWin: this.legsToWin,
      winner: this.winner ? this.winner.name : null,
      winnerId: this.winner ? this.winner.id : null,
      players: this.players.map((pl) => ({
        id: pl.id,
        name: pl.name,
        startScore: pl.startScore,
        legs: pl.legs,
        legsWon: pl.legsWon,
        scored: pl.matchScored,
        darts: pl.matchDarts,
        first9Scored: pl.first9Scored,
        first9Darts: pl.first9Darts,
        highestVisit: pl.highestVisit,
        bestLegDarts: pl.bestLegDarts,
        doubleAttempts: pl.doubleAttempts,
        doubleHits: pl.doubleHits,
      })),
    };
  }
}

/** 3-dart average from total scored and darts thrown. */
export function threeDartAvg(scored, darts) {
  if (!darts) return 0;
  return (scored / darts) * 3;
}

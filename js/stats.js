// Aggregate lifetime stats per registered player from stored game records.
import { loadGames, getPlayers } from './storage.js';
import { threeDartAvg as avg } from './game.js';

export function aggregateByPlayer() {
  const games = loadGames();
  const registry = new Map(getPlayers().map((p) => [p.id, p.name]));
  const map = new Map();

  for (const g of games) {
    for (const p of g.players || []) {
      const key = p.id || 'name:' + p.name;
      if (!map.has(key)) {
        map.set(key, {
          key,
          id: p.id || null,
          name: p.name,
          games: 0,
          wins: 0,
          legsWon: 0,
          scored: 0,
          darts: 0,
          first9Scored: 0,
          first9Darts: 0,
          highestVisit: 0,
          bestLegDarts: null,
          doubleAttempts: 0,
          doubleHits: 0,
        });
      }
      const s = map.get(key);
      s.games += 1;
      const isWinner = p.id ? g.winnerId === p.id : g.winner === p.name;
      if (isWinner) s.wins += 1;
      s.legsWon += p.legsWon || 0;
      s.scored += p.scored || 0;
      s.darts += p.darts || 0;
      s.first9Scored += p.first9Scored || 0;
      s.first9Darts += p.first9Darts || 0;
      s.highestVisit = Math.max(s.highestVisit, p.highestVisit || 0);
      if (p.bestLegDarts != null) {
        s.bestLegDarts =
          s.bestLegDarts == null ? p.bestLegDarts : Math.min(s.bestLegDarts, p.bestLegDarts);
      }
      s.doubleAttempts += p.doubleAttempts || 0;
      s.doubleHits += p.doubleHits || 0;
    }
  }

  return [...map.values()]
    .map((s) => ({
      ...s,
      name: (s.id && registry.get(s.id)) || s.name, // prefer current registry name
      average: avg(s.scored, s.darts),
      first9: avg(s.first9Scored, s.first9Darts),
      doublePct: s.doubleAttempts ? (s.doubleHits / s.doubleAttempts) * 100 : 0,
    }))
    .sort((a, b) => b.average - a.average);
}

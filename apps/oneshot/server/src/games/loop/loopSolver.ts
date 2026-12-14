import { loopCellEdges, loopDotEdges, loopEdgeCount, loopEdgeDots } from "@oneshot/shared";

/* Loop puzzle solver: constraint propagation + branching. Edge state is an
   Int8Array: −1 unknown, 0 no line, 1 line. Used by the generator to keep a
   puzzle uniquely solvable and to grade it. */

export type LoopGeo = {
  n: number;
  E: number;
  cellEdges: number[][];
  dotEdges: number[][];
  edgeDots: Array<[number, number]>;
};

const geoCache = new Map<number, LoopGeo>();
export const loopGeo = (n: number): LoopGeo => {
  let geo = geoCache.get(n);
  if (!geo) {
    const E = loopEdgeCount(n);
    geo = {
      n,
      E,
      cellEdges: Array.from({ length: n * n }, (_, c) => loopCellEdges(n, c)),
      dotEdges: Array.from({ length: (n + 1) * (n + 1) }, (_, d) => loopDotEdges(n, d)),
      edgeDots: Array.from({ length: E }, (_, e) => loopEdgeDots(n, e)),
    };
    geoCache.set(n, geo);
  }
  return geo;
};

const otherDot = (geo: LoopGeo, e: number, dot: number): number => {
  const [a, b] = geo.edgeDots[e]!;
  return a === dot ? b : a;
};

/** Apply every forced move until nothing changes. false = contradiction. */
export const propagate = (geo: LoopGeo, clues: readonly number[], s: Int8Array): boolean => {
  const { cellEdges, dotEdges } = geo;
  for (let guard = 0; guard < 10_000; guard += 1) {
    let changed = false;
    // numbers
    for (let cell = 0; cell < clues.length; cell += 1) {
      const clue = clues[cell]!;
      if (clue < 0) continue;
      let lines = 0;
      let unknown = 0;
      for (const e of cellEdges[cell]!) {
        if (s[e] === 1) lines += 1;
        else if (s[e] === -1) unknown += 1;
      }
      if (lines > clue || lines + unknown < clue) return false;
      if (unknown > 0 && (lines === clue || lines + unknown === clue)) {
        const v = lines === clue ? 0 : 1;
        for (const e of cellEdges[cell]!) if (s[e] === -1) s[e] = v;
        changed = true;
      }
    }
    // dots: degree 0 or 2
    for (const edges of dotEdges) {
      let lines = 0;
      let unknown = 0;
      let lastUnknown = -1;
      for (const e of edges) {
        if (s[e] === 1) lines += 1;
        else if (s[e] === -1) {
          unknown += 1;
          lastUnknown = e;
        }
      }
      if (lines > 2) return false;
      if (lines === 1 && unknown === 0) return false;
      if (unknown === 0) continue;
      if (lines === 2) {
        for (const e of edges) if (s[e] === -1) s[e] = 0;
        changed = true;
      } else if (lines === 1 && unknown === 1) {
        s[lastUnknown] = 1;
        changed = true;
      } else if (lines === 0 && unknown === 1) {
        s[lastUnknown] = 0;
        changed = true;
      }
    }
    if (changed) continue;
    // the loop: no small loop while other lines exist
    const r = loopRule(geo, s);
    if (r === -1) return false;
    if (r === 0) return true;
  }
  return true;
};

/** −1 contradiction · 0 nothing changed · 1 changed */
const loopRule = (geo: LoopGeo, s: Int8Array): number => {
  const { dotEdges, E } = geo;
  let total = 0;
  for (let e = 0; e < E; e += 1) if (s[e] === 1) total += 1;
  if (total === 0) return 0;
  const seen = new Uint8Array(E);
  let changed = 0;
  const degree = (dot: number) => {
    let d = 0;
    for (const e of dotEdges[dot]!) if (s[e] === 1) d += 1;
    return d;
  };
  for (let dot = 0; dot < dotEdges.length; dot += 1) {
    if (degree(dot) !== 1) continue;
    // follow the path from this end
    let cur = dot;
    let prev = -1;
    let length = 0;
    for (;;) {
      let next = -1;
      for (const e of dotEdges[cur]!) {
        if (s[e] === 1 && e !== prev) {
          next = e;
          break;
        }
      }
      if (next === -1) break;
      if (seen[next]) break;
      seen[next] = 1;
      length += 1;
      cur = otherDot(geo, next, cur);
      prev = next;
    }
    if (cur === dot) continue;
    if (length < total) {
      // joining the two ends would close a loop that leaves other lines out
      for (const e of dotEdges[cur]!) {
        if (s[e] === -1 && otherDot(geo, e, cur) === dot) {
          s[e] = 0;
          changed = 1;
        }
      }
    }
  }
  // any line not on a path is on a closed cycle
  for (let e = 0; e < E; e += 1) {
    if (s[e] !== 1 || seen[e]) continue;
    let length = 0;
    let cur = geo.edgeDots[e]![0];
    let prev = -1;
    let at = e;
    do {
      seen[at] = 1;
      length += 1;
      cur = otherDot(geo, at, cur);
      prev = at;
      at = -1;
      for (const x of dotEdges[cur]!) {
        if (s[x] === 1 && x !== prev) {
          at = x;
          break;
        }
      }
    } while (at !== -1 && at !== e && !seen[at]);
    if (length < total) return -1; // a closed loop and lines elsewhere
    // the loop is complete: nothing else may be drawn
    for (let x = 0; x < E; x += 1) {
      if (s[x] === -1) {
        s[x] = 0;
        changed = 1;
      }
    }
  }
  return changed;
};

/** every edge decided, one closed loop, every number met */
export const isSolvedState = (geo: LoopGeo, clues: readonly number[], s: Int8Array): boolean => {
  let total = 0;
  let start = -1;
  for (let e = 0; e < geo.E; e += 1) {
    if (s[e] === -1) return false;
    if (s[e] === 1) {
      total += 1;
      if (start < 0) start = e;
    }
  }
  if (total === 0) return false;
  for (const edges of geo.dotEdges) {
    let d = 0;
    for (const e of edges) if (s[e] === 1) d += 1;
    if (d !== 0 && d !== 2) return false;
  }
  for (let cell = 0; cell < clues.length; cell += 1) {
    const clue = clues[cell]!;
    if (clue < 0) continue;
    let lines = 0;
    for (const e of geo.cellEdges[cell]!) if (s[e] === 1) lines += 1;
    if (lines !== clue) return false;
  }
  // one loop: walk it
  let length = 0;
  let cur = geo.edgeDots[start]![0];
  let at = start;
  let prev = -1;
  do {
    length += 1;
    cur = otherDot(geo, at, cur);
    prev = at;
    at = -1;
    for (const x of geo.dotEdges[cur]!) {
      if (s[x] === 1 && x !== prev) {
        at = x;
        break;
      }
    }
  } while (at !== -1 && at !== start);
  return length === total;
};

const pickEdge = (geo: LoopGeo, s: Int8Array): number => {
  // extend a path end first (fewest choices), else any undecided edge
  let best = -1;
  let bestCount = 9;
  for (const edges of geo.dotEdges) {
    let lines = 0;
    let unknown = 0;
    let first = -1;
    for (const e of edges) {
      if (s[e] === 1) lines += 1;
      else if (s[e] === -1) {
        unknown += 1;
        if (first < 0) first = e;
      }
    }
    if (lines === 1 && unknown > 0 && unknown < bestCount) {
      best = first;
      bestCount = unknown;
      if (unknown === 2) return best;
    }
  }
  if (best >= 0) return best;
  for (let e = 0; e < geo.E; e += 1) if (s[e] === -1) return e;
  return -1;
};

/**
 * Count solutions up to `limit` (propagation + branching). `out` receives the
 * first solution's line edges. `budget` caps the search nodes (−1 = unknown
 * result when exceeded).
 */
export const countLoopSolutions = (
  n: number,
  clues: readonly number[],
  limit = 2,
  out?: { lines: number[] },
  budget = 200_000,
): number => {
  const geo = loopGeo(n);
  let count = 0;
  let nodes = 0;
  let exhausted = false;
  const search = (s: Int8Array): void => {
    if (count >= limit || exhausted) return;
    nodes += 1;
    if (nodes > budget) {
      exhausted = true;
      return;
    }
    if (!propagate(geo, clues, s)) return;
    const e = pickEdge(geo, s);
    if (e < 0) {
      if (isSolvedState(geo, clues, s)) {
        count += 1;
        if (out && count === 1) out.lines = [...s.keys()].filter((i) => s[i] === 1);
      }
      return;
    }
    for (const v of [1, 0]) {
      const next = s.slice();
      next[e] = v;
      search(next);
      if (count >= limit || exhausted) return;
    }
  };
  search(new Int8Array(geo.E).fill(-1));
  return exhausted ? -1 : count;
};

/** solved by forced moves alone (no guessing) */
export const solvesByLogic = (n: number, clues: readonly number[]): boolean => {
  const geo = loopGeo(n);
  const s = new Int8Array(geo.E).fill(-1);
  return propagate(geo, clues, s) && isSolvedState(geo, clues, s);
};

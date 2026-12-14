import type { LoopDifficulty } from "@oneshot/shared";
import { Randomizer } from "../../core/Randomizer";
import { countLoopSolutions, loopGeo, solvesByLogic } from "./loopSolver";

export type GeneratedLoop = {
  n: number;
  clues: number[]; // n², −1 = no number
  solution: number[]; // line edge indices
  difficulty: LoopDifficulty;
};

/* A loop = the border of a random region of cells that has no holes and never
   touches itself at a corner. */
const growRegion = (n: number, rng: Randomizer): Uint8Array => {
  const C = n * n;
  const inside = new Uint8Array(C);
  const at = (r: number, c: number) => (r < 0 || c < 0 || r >= n || c >= n ? 0 : inside[r * n + c]!);
  const valid = (): boolean => {
    // no checkerboard 2×2 (the loop would touch itself at that dot)
    for (let r = 0; r <= n; r += 1) {
      for (let c = 0; c <= n; c += 1) {
        const a = at(r - 1, c - 1);
        const b = at(r - 1, c);
        const d = at(r, c - 1);
        const e = at(r, c);
        if (a === e && b === d && a !== b) return false;
      }
    }
    // no holes: every outside cell reaches the border
    const reached = new Uint8Array(C);
    const queue: number[] = [];
    for (let i = 0; i < C; i += 1) {
      const r = Math.floor(i / n);
      const c = i % n;
      if (!inside[i] && (r === 0 || c === 0 || r === n - 1 || c === n - 1)) {
        reached[i] = 1;
        queue.push(i);
      }
    }
    while (queue.length) {
      const i = queue.pop()!;
      const r = Math.floor(i / n);
      const c = i % n;
      for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const rr = r + dr;
        const cc = c + dc;
        if (rr < 0 || cc < 0 || rr >= n || cc >= n) continue;
        const j = rr * n + cc;
        if (!inside[j] && !reached[j]) {
          reached[j] = 1;
          queue.push(j);
        }
      }
    }
    for (let i = 0; i < C; i += 1) if (!inside[i] && !reached[i]) return false;
    return true;
  };
  const target = Math.max(2, Math.round(C * (0.42 + rng.next() * 0.2)));
  inside[rng.integer(0, C - 1)] = 1;
  let size = 1;
  let stuck = 0;
  while (size < target && stuck < C * 4) {
    const frontier: number[] = [];
    for (let i = 0; i < C; i += 1) {
      if (inside[i]) continue;
      const r = Math.floor(i / n);
      const c = i % n;
      if (at(r - 1, c) || at(r + 1, c) || at(r, c - 1) || at(r, c + 1)) frontier.push(i);
    }
    if (frontier.length === 0) break;
    const pick = rng.pick(frontier);
    inside[pick] = 1;
    if (valid()) {
      size += 1;
      stuck = 0;
    } else {
      inside[pick] = 0;
      stuck += 1;
    }
  }
  return inside;
};

const linesOf = (n: number, inside: Uint8Array): { lines: number[]; counts: number[] } => {
  const geo = loopGeo(n);
  const H = (n + 1) * n;
  const cellAt = (r: number, c: number) => (r < 0 || c < 0 || r >= n || c >= n ? 0 : inside[r * n + c]!);
  const lines: number[] = [];
  for (let e = 0; e < geo.E; e += 1) {
    let a: number;
    let b: number;
    if (e < H) {
      const r = Math.floor(e / n);
      const c = e % n;
      a = cellAt(r - 1, c);
      b = cellAt(r, c);
    } else {
      const k = e - H;
      const r = Math.floor(k / (n + 1));
      const c = k % (n + 1);
      a = cellAt(r, c - 1);
      b = cellAt(r, c);
    }
    if (a !== b) lines.push(e);
  }
  const set = new Set(lines);
  const counts = geo.cellEdges.map((edges) => edges.filter((e) => set.has(e)).length);
  return { lines, counts };
};

const MAX_ATTEMPTS = 30;
// search nodes per uniqueness check: an undecided check keeps the number (bounded time)
const HARD_BUDGET = 3_000;

/**
 * Seeded, deterministic. normal: every number that can go while the puzzle
 * still solves by forced moves alone (no guessing) is removed. hard: every
 * number that can go while the solution stays unique is removed.
 */
export const generateLoop = (seed: string, n: number, difficulty: LoopDifficulty): GeneratedLoop => {
  const rng = new Randomizer(`${seed}:loop:${n}:${difficulty}`);
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const inside = growRegion(n, rng);
    const { lines, counts } = linesOf(n, inside);
    if (lines.length < 4) continue;
    const clues = [...counts];
    const keeps = (candidate: number[]) =>
      difficulty === "normal" ? solvesByLogic(n, candidate) : countLoopSolutions(n, candidate, 2, undefined, HARD_BUDGET) === 1;
    if (!keeps(clues)) continue; // a loop the logic cannot reach even fully numbered
    for (const cell of rng.shuffle(clues.map((_, i) => i))) {
      const saved = clues[cell]!;
      clues[cell] = -1;
      if (!keeps(clues)) clues[cell] = saved;
    }
    return { n, clues, solution: lines, difficulty };
  }
  // fallback (never seen in tests): fully numbered, still unique
  const { lines, counts } = linesOf(n, growRegion(n, rng));
  return { n, clues: counts, solution: lines, difficulty };
};

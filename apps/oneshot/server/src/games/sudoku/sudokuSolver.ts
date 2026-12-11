import type { SudokuDifficulty } from "@oneshot/shared";
import { SUDOKU_PEERS, SUDOKU_UNITS } from "@oneshot/shared";

// Sudoku solving: a brute-force counter (uniqueness) and a human-technique
// solver used to grade difficulty.
//
// Technique levels:
//   1  naked single, hidden single                         -> easy
//   2  + locked candidates (pointing/claiming), pairs       -> medium
//   3  + triples/quads, X-wing, swordfish, XY-wing           -> hard
//   4  not solvable by the above (advanced / guessing)      -> expert

const ALL = 0x1ff;

const POPCOUNT = (() => {
  const table = new Uint8Array(512);
  for (let i = 1; i < 512; i += 1) table[i] = (table[i >> 1] ?? 0) + (i & 1);
  return table;
})();

const pop = (mask: number): number => POPCOUNT[mask] ?? 0;
const digitOf = (bit: number): number => 32 - Math.clz32(bit); // single-bit mask -> 1..9

const candidatesOf = (grid: ArrayLike<number>): Uint16Array => {
  const cand = new Uint16Array(81);
  for (let i = 0; i < 81; i += 1) {
    if (grid[i]) continue;
    let mask = ALL;
    for (const p of SUDOKU_PEERS[i]!) {
      const v = grid[p]!;
      if (v) mask &= ~(1 << (v - 1));
    }
    cand[i] = mask;
  }
  return cand;
};

/** True when no digit repeats inside any row/column/box (zeros ignored). */
export const isConsistent = (grid: ArrayLike<number>): boolean => {
  for (const unit of SUDOKU_UNITS) {
    let seen = 0;
    for (const i of unit) {
      const v = grid[i]!;
      if (!v) continue;
      const bit = 1 << (v - 1);
      if (seen & bit) return false;
      seen |= bit;
    }
  }
  return true;
};

/**
 * Backtracking search (most-constrained cell first). Counts solutions up to
 * `limit`; the first one found is written to `out` when provided.
 * `order` customises the digit order tried (used for seeded generation).
 */
export const countSolutions = (
  puzzle: ArrayLike<number>,
  limit = 2,
  out?: number[],
  order?: (digits: number[]) => number[],
): number => {
  if (!isConsistent(puzzle)) return 0;
  const grid = Array.from(puzzle);
  const cand = candidatesOf(grid);
  let found = 0;

  const search = (): void => {
    let best = -1;
    let bestCount = 10;
    for (let i = 0; i < 81; i += 1) {
      if (grid[i]) continue;
      const count = pop(cand[i]!);
      if (count === 0) return;
      if (count < bestCount) {
        bestCount = count;
        best = i;
        if (count === 1) break;
      }
    }
    if (best < 0) {
      found += 1;
      if (found === 1 && out) for (let i = 0; i < 81; i += 1) out[i] = grid[i]!;
      return;
    }
    let digits: number[] = [];
    for (let d = 1; d <= 9; d += 1) if (cand[best]! & (1 << (d - 1))) digits.push(d);
    if (order) digits = order(digits);
    const peers = SUDOKU_PEERS[best]!;
    for (const d of digits) {
      const bit = 1 << (d - 1);
      const touched: number[] = [];
      const saved = cand[best]!;
      grid[best] = d;
      cand[best] = 0;
      for (const p of peers) {
        if (!grid[p] && cand[p]! & bit) {
          cand[p] = cand[p]! & ~bit;
          touched.push(p);
        }
      }
      search();
      grid[best] = 0;
      cand[best] = saved;
      for (const p of touched) cand[p] = cand[p]! | bit;
      if (found >= limit) return;
    }
  };

  search();
  return found;
};

/** The unique solution of a puzzle, or null when it has none / more than one. */
export const solveUnique = (puzzle: ArrayLike<number>): number[] | null => {
  const out = Array<number>(81).fill(0);
  return countSolutions(puzzle, 2, out) === 1 ? out : null;
};

// ---------------------------------------------------------------------------
// Human-technique solver
// ---------------------------------------------------------------------------

type Work = { grid: number[]; cand: Uint16Array; empty: number };

const assign = (w: Work, index: number, digit: number): void => {
  const bit = 1 << (digit - 1);
  w.grid[index] = digit;
  w.cand[index] = 0;
  w.empty -= 1;
  for (const p of SUDOKU_PEERS[index]!) w.cand[p] = w.cand[p]! & ~bit;
};

/** Naked + hidden singles, one sweep. */
const singles = (w: Work): boolean => {
  let progress = false;
  for (let i = 0; i < 81; i += 1) {
    if (!w.grid[i] && pop(w.cand[i]!) === 1) {
      assign(w, i, digitOf(w.cand[i]!));
      progress = true;
    }
  }
  for (const unit of SUDOKU_UNITS) {
    for (let d = 1; d <= 9; d += 1) {
      const bit = 1 << (d - 1);
      let where = -1;
      let count = 0;
      for (const i of unit) {
        if (w.cand[i]! & bit) {
          count += 1;
          where = i;
        }
      }
      if (count === 1) {
        assign(w, where, d);
        progress = true;
      }
    }
  }
  return progress;
};

const rowOf = (i: number): number => Math.floor(i / 9);
const colOf = (i: number): number => i % 9;
const boxOf = (i: number): number => Math.floor(rowOf(i) / 3) * 3 + Math.floor(colOf(i) / 3);

/** Pointing (box -> line) and claiming (line -> box). */
const lockedCandidates = (w: Work): boolean => {
  let progress = false;
  for (let u = 0; u < 27; u += 1) {
    const unit = SUDOKU_UNITS[u]!;
    for (let d = 1; d <= 9; d += 1) {
      const bit = 1 << (d - 1);
      const cells = unit.filter((i) => w.cand[i]! & bit);
      if (cells.length < 2 || cells.length > 3) continue;
      const first = cells[0]!;
      // Which other unit kinds do all these cells share?
      const targets: number[] = [];
      if (u >= 18) {
        if (cells.every((i) => rowOf(i) === rowOf(first))) targets.push(rowOf(first));
        if (cells.every((i) => colOf(i) === colOf(first))) targets.push(9 + colOf(first));
      } else if (cells.every((i) => boxOf(i) === boxOf(first))) {
        targets.push(18 + boxOf(first));
      }
      for (const t of targets) {
        for (const i of SUDOKU_UNITS[t]!) {
          if (w.cand[i]! & bit && !cells.includes(i)) {
            w.cand[i] = w.cand[i]! & ~bit;
            progress = true;
          }
        }
      }
    }
  }
  return progress;
};

const combos = <T>(items: readonly T[], size: number, visit: (combo: T[]) => void): void => {
  const pick: T[] = [];
  const walk = (start: number): void => {
    if (pick.length === size) {
      visit(pick);
      return;
    }
    for (let i = start; i <= items.length - (size - pick.length); i += 1) {
      pick.push(items[i]!);
      walk(i + 1);
      pick.pop();
    }
  };
  walk(0);
};

/** Naked + hidden subsets of the given size (2 = pairs, 3 = triples, 4 = quads). */
const subsets = (w: Work, size: number): boolean => {
  let progress = false;
  for (const unit of SUDOKU_UNITS) {
    const cells = unit.filter((i) => !w.grid[i]);
    if (cells.length <= size) continue;
    // Naked: `size` cells whose candidates span exactly `size` digits.
    combos(cells, size, (combo) => {
      let union = 0;
      for (const i of combo) union |= w.cand[i]!;
      if (pop(union) !== size) return;
      for (const i of cells) {
        if (!combo.includes(i) && w.cand[i]! & union) {
          w.cand[i] = w.cand[i]! & ~union;
          progress = true;
        }
      }
    });
    // Hidden: `size` digits confined to exactly `size` cells.
    const digits: number[] = [];
    for (let d = 1; d <= 9; d += 1) if (cells.some((i) => w.cand[i]! & (1 << (d - 1)))) digits.push(d);
    if (digits.length <= size) continue;
    combos(digits, size, (combo) => {
      let mask = 0;
      for (const d of combo) mask |= 1 << (d - 1);
      const holders = cells.filter((i) => w.cand[i]! & mask);
      if (holders.length !== size) return;
      for (const i of holders) {
        if (w.cand[i]! & ~mask) {
          w.cand[i] = w.cand[i]! & mask;
          progress = true;
        }
      }
    });
  }
  return progress;
};

/** Basic fish on rows and on columns: size 2 = X-wing, size 3 = swordfish. */
const fish = (w: Work, size: number): boolean => {
  let progress = false;
  for (let d = 1; d <= 9; d += 1) {
    const bit = 1 << (d - 1);
    for (const byRow of [true, false]) {
      const at = (line: number, pos: number): number => (byRow ? line * 9 + pos : pos * 9 + line);
      const lines: Array<{ line: number; mask: number }> = [];
      for (let line = 0; line < 9; line += 1) {
        let mask = 0;
        for (let pos = 0; pos < 9; pos += 1) if (w.cand[at(line, pos)]! & bit) mask |= 1 << pos;
        const count = pop(mask);
        if (count >= 2 && count <= size) lines.push({ line, mask });
      }
      if (lines.length < size) continue;
      combos(lines, size, (combo) => {
        let union = 0;
        for (const entry of combo) union |= entry.mask;
        if (pop(union) !== size) return;
        for (let pos = 0; pos < 9; pos += 1) {
          if (!(union & (1 << pos))) continue;
          for (let line = 0; line < 9; line += 1) {
            if (combo.some((entry) => entry.line === line)) continue;
            const i = at(line, pos);
            if (w.cand[i]! & bit) {
              w.cand[i] = w.cand[i]! & ~bit;
              progress = true;
            }
          }
        }
      });
    }
  }
  return progress;
};

const IS_PEER: readonly boolean[][] = SUDOKU_PEERS.map((peers) => {
  const row = Array<boolean>(81).fill(false);
  for (const p of peers) row[p] = true;
  return row;
});

/** XY-wing: pivot {x,y} + wings {x,z} and {y,z} remove z from cells seeing both wings. */
const xyWing = (w: Work): boolean => {
  let progress = false;
  for (let pivot = 0; pivot < 81; pivot += 1) {
    const pm = w.cand[pivot]!;
    if (pop(pm) !== 2) continue;
    const wings = SUDOKU_PEERS[pivot]!.filter((i) => pop(w.cand[i]!) === 2 && pop(w.cand[i]! & pm) === 1);
    for (let a = 0; a < wings.length; a += 1) {
      for (let b = a + 1; b < wings.length; b += 1) {
        const wa = w.cand[wings[a]!]!;
        const wb = w.cand[wings[b]!]!;
        if ((wa & pm) === (wb & pm)) continue; // both share the same pivot digit
        const z = wa & wb & ~pm;
        if (pop(z) !== 1) continue;
        for (let i = 0; i < 81; i += 1) {
          if (i === pivot || !(w.cand[i]! & z)) continue;
          if (IS_PEER[wings[a]!]![i] && IS_PEER[wings[b]!]![i]) {
            w.cand[i] = w.cand[i]! & ~z;
            progress = true;
          }
        }
      }
    }
  }
  return progress;
};

/** Can the puzzle be finished using only techniques up to `maxLevel` (1..3)? */
export const solvableAtLevel = (puzzle: ArrayLike<number>, maxLevel: number): boolean => {
  const grid = Array.from(puzzle);
  const w: Work = { grid, cand: candidatesOf(grid), empty: grid.filter((v) => !v).length };
  while (w.empty > 0) {
    if (singles(w)) continue;
    if (maxLevel >= 2 && (lockedCandidates(w) || subsets(w, 2))) continue;
    if (maxLevel >= 3 && (subsets(w, 3) || fish(w, 2) || xyWing(w) || subsets(w, 4) || fish(w, 3))) continue;
    return false;
  }
  return true;
};

/** Minimal technique level that solves the puzzle: 1..3, or 4 when none does. */
export const techniqueLevel = (puzzle: ArrayLike<number>): number => {
  for (let level = 1; level <= 3; level += 1) if (solvableAtLevel(puzzle, level)) return level;
  return 4;
};

const LEVEL_NAMES: readonly SudokuDifficulty[] = ["easy", "medium", "hard", "expert"];
export const levelToDifficulty = (level: number): SudokuDifficulty => LEVEL_NAMES[level - 1] ?? "expert";
export const difficultyToLevel = (difficulty: SudokuDifficulty): number => LEVEL_NAMES.indexOf(difficulty) + 1;

export const gradePuzzle = (puzzle: ArrayLike<number>): SudokuDifficulty => levelToDifficulty(techniqueLevel(puzzle));

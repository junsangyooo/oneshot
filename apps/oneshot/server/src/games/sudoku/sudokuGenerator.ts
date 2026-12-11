import type { SudokuDifficulty } from "@oneshot/shared";
import { Randomizer } from "../../core/Randomizer";
import {
  countSolutions,
  difficultyToLevel,
  levelToDifficulty,
  solvableAtLevel,
  techniqueLevel,
} from "./sudokuSolver";

export type GeneratedSudoku = {
  puzzle: number[]; // 81, 0 = empty
  solution: number[]; // 81
  requested: SudokuDifficulty;
  grade: SudokuDifficulty; // actual grade (== requested unless the attempt cap forced a fallback)
  clues: number;
  attempts: number;
};

// Fewest clues we dig down to per difficulty. Easier boards keep more clues so
// they also FEEL easier, not just grade easier.
const CLUE_FLOOR: Record<SudokuDifficulty, number> = { easy: 36, medium: 28, hard: 24, expert: 17 };
// Attempts are capped (never wall-clock: generation must stay deterministic).
const MAX_ATTEMPTS: Record<SudokuDifficulty, number> = { easy: 4, medium: 24, hard: 40, expert: 40 };

/** A full valid grid: backtracking with seed-shuffled candidates. */
const generateSolution = (rng: Randomizer): number[] => {
  const out = Array<number>(81).fill(0);
  countSolutions(Array<number>(81).fill(0), 1, out, (digits) => rng.shuffle(digits));
  return out;
};

/**
 * Dig holes in a seeded random order. A hole is kept only while the puzzle
 * stays uniquely solvable — for easy/medium/hard "solvable by the allowed
 * human techniques" (sound techniques that finish the grid imply uniqueness),
 * for expert a brute-force uniqueness check.
 */
const dig = (solution: readonly number[], level: number, floor: number, rng: Randomizer): number[] => {
  const puzzle = [...solution];
  let clues = 81;
  for (const index of rng.shuffle(Array.from({ length: 81 }, (_, i) => i))) {
    if (clues <= floor) break;
    const kept = puzzle[index]!;
    puzzle[index] = 0;
    const stillFine = level >= 4 ? countSolutions(puzzle, 2) === 1 : solvableAtLevel(puzzle, level);
    if (stillFine) clues -= 1;
    else puzzle[index] = kept;
  }
  return puzzle;
};

export const generateSudoku = (seed: string, requested: SudokuDifficulty): GeneratedSudoku => {
  const rng = new Randomizer(`sudoku:${seed}`);
  const target = difficultyToLevel(requested);
  let best: GeneratedSudoku | null = null;
  let bestGap = Infinity;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS[requested]; attempt += 1) {
    const solution = generateSolution(rng);
    const puzzle = dig(solution, target, CLUE_FLOOR[requested], rng);
    const level = techniqueLevel(puzzle);
    const gap = Math.abs(target - level);
    if (gap < bestGap) {
      bestGap = gap;
      best = {
        puzzle,
        solution,
        requested,
        grade: levelToDifficulty(level),
        clues: puzzle.filter((v) => v !== 0).length,
        attempts: attempt,
      };
    }
    if (gap === 0) break;
  }
  if (!best) throw new Error("Sudoku generation failed");
  return { ...best, attempts: Math.max(best.attempts, 1) };
};

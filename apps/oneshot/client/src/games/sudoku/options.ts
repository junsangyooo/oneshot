import type { SudokuDifficulty, SudokuOptions } from "@oneshot/shared";
import { SUDOKU_DIFFICULTIES, SUDOKU_HINTS_MAX, defaultSudokuOptions, isRaceFinish } from "@oneshot/shared";

/* The host's sudoku options. The server has no in-game setup step: options
   travel with `room:selectGame` and are read once when the game starts, so the
   host edits them in the lobby (SudokuLobbySetup) and this device remembers
   the last choice. */

/** mistake limits offered in the UI (0 = unlimited) */
export const SUDOKU_MISTAKE_CHOICES = [3, 5, 0] as const;

const STORAGE_KEY = "oneshot.sudoku.options";

export const sanitizeSudokuOptions = (raw: unknown): SudokuOptions => {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  return {
    difficulty: SUDOKU_DIFFICULTIES.includes(r.difficulty as SudokuDifficulty)
      ? (r.difficulty as SudokuDifficulty)
      : defaultSudokuOptions.difficulty,
    mistakeLimit: (SUDOKU_MISTAKE_CHOICES as readonly number[]).includes(r.mistakeLimit as number)
      ? (r.mistakeLimit as number)
      : defaultSudokuOptions.mistakeLimit,
    hints:
      typeof r.hints === "number" && Number.isInteger(r.hints)
        ? Math.min(SUDOKU_HINTS_MAX, Math.max(0, r.hints))
        : defaultSudokuOptions.hints,
    showTimer: typeof r.showTimer === "boolean" ? r.showTimer : defaultSudokuOptions.showTimer,
    finish: isRaceFinish(r.finish) ? r.finish : defaultSudokuOptions.finish,
  };
};

export const loadSudokuOptions = (): SudokuOptions => {
  try {
    const saved = globalThis.localStorage?.getItem(STORAGE_KEY);
    return sanitizeSudokuOptions(saved ? JSON.parse(saved) : null);
  } catch {
    return { ...defaultSudokuOptions };
  }
};

export const saveSudokuOptions = (options: SudokuOptions): void => {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(options));
  } catch {
    /* private mode: the choice just is not remembered */
  }
};

/** "12:34" · "1:02:03" */
export const formatElapsed = (ms: number): string => {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  return `${h > 0 ? `${h}:` : ""}${mm}:${String(s).padStart(2, "0")}`;
};

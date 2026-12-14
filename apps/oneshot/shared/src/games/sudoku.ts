// Sudoku(스도쿠) — shared wire types + pure helpers (client-reusable).
//
// Race: 1–8 players get the SAME classic 9×9 puzzle and each solves it on
// their own board. No turns. Whoever completes it first ranks first; a player
// who reaches the mistake limit is out. The game ends when nobody is still
// solving (or by the end vote). The server is authoritative: it generates the
// puzzle from the injected seed, keeps the solution to itself (it is NEVER in
// public/private state while the game is in play), and judges every placement.
// Each board is private (getStateFor); the public state only carries progress.
//
// Board encoding: every board-shaped array has 81 entries in row-major order
// (index = row * 9 + col, rows/cols 0-based). Digits are 1..9, 0 = empty.
// Pencil notes are a 9-bit mask per cell (bit d-1 set = digit d noted).

import type { EndVoteTally } from "../schema/domain";
import type { RaceFinish } from "./race";

export const SUDOKU_SIZE = 9;
export const SUDOKU_CELLS = 81;

export type SudokuDifficulty = "easy" | "medium" | "hard" | "expert";
export const SUDOKU_DIFFICULTIES: readonly SudokuDifficulty[] = ["easy", "medium", "hard", "expert"];

export const SUDOKU_MISTAKE_LIMIT_MAX = 10;
export const SUDOKU_HINTS_MAX = 9;

export type SudokuOptions = {
  difficulty: SudokuDifficulty;
  /** Each player's lives. 0 = unlimited (nobody can be knocked out). */
  mistakeLimit: number;
  /** Each player's hints (0 = hints off). */
  hints: number;
  showTimer: boolean;
  /** when the race ends (race.ts) */
  finish: RaceFinish;
};

export const defaultSudokuOptions: SudokuOptions = {
  difficulty: "medium",
  mistakeLimit: 3,
  hints: 3,
  showTimer: true,
  finish: "all",
};

export type SudokuPhase = "play" | "over";
/** playing → done (completed the board) | out (hit the mistake limit) | gaveUp */
export type SudokuPlayerStatus = "playing" | "done" | "out" | "gaveUp";

export type SudokuPlayerPublic = {
  playerId: string;
  /** cells this player has filled on their own board (correct digits + hints; givens excluded) */
  filled: number;
  mistakes: number;
  hints: number;
  status: SudokuPlayerStatus;
  /** epoch ms when they completed or were knocked out */
  finishedAt: number | null;
  /** finishing order among those who completed (1 = first); null otherwise */
  place: number | null;
};

export type SudokuCellEvent = {
  seq: number; // monotonically increasing — a new seq means a new event to animate
  row: number;
  col: number;
  value: number;
  at: number; // epoch ms
};

/** One player's own board (private). */
export type SudokuBoardState = {
  cells: number[]; // 81 — givens + every digit this player placed correctly (and hints)
  hintCells: number[]; // cell indices revealed by this player's hints
  /** 81 — bitmask of digits already proven wrong for that (still empty) cell.
   * Re-trying one of these costs no life. */
  wrongMasks: number[];
  mistakes: number;
  hintsLeft: number;
  remaining: number[]; // 9 — remaining[d-1] = how many of digit d are still missing
  emptyCount: number;
  status: SudokuPlayerStatus;
  finishedAt: number | null;
  lastPlacement: (SudokuCellEvent & { hint: boolean }) | null;
};

export type SudokuPublicState = {
  phase: SudokuPhase;
  difficulty: SudokuDifficulty; // what the host asked for
  grade: SudokuDifficulty; // what the generator actually achieved (closest fallback)
  givens: number[]; // 81 — the printed clues everyone shares (0 = not a given)
  givenCount: number;
  mistakeLimit: number; // per player, 0 = unlimited
  hintsTotal: number; // per player
  showTimer: boolean;
  finish: RaceFinish;
  startedAt: number; // epoch ms
  endedAt: number | null;
  players: SudokuPlayerPublic[]; // seat order — progress only, never a board
  /** The full solution — null while phase === "play"; revealed once the game ended. */
  solution: number[] | null;
  /** Open "stop here" vote (someone is taking too long). Passing it ends the
   * game; whoever has not finished ranks by cells filled. */
  endVote?: SudokuEndVote | null;
  endVoteCooldownUntil?: number | null; // epoch ms; re-propose blocked until then
  /** true when the game ended by that vote */
  stopped?: boolean;
};

export type SudokuEndVote = { proposedBy: string; votes: Record<string, boolean> } & EndVoteTally;
export type SudokuVoteEndPayload = { agree: boolean };

export type SudokuActionFeedbackKind =
  | "placed" // correct — the cell is now filled
  | "wrong" // wrong — one of my lives is gone
  | "alreadyFilled" // a repeated send for a cell already filled (soft, not a mistake)
  | "knownWrong" // that digit was already proven wrong there (soft, not a mistake)
  | "hint"; // a hint revealed this cell

/** What a watcher sees of one board: its cells and pencil notes. */
export type SudokuWatchBoard = { cells: number[]; notes: number[]; hintCells: number[] };
/** Every seated board — only for those allowed to watch (finished, knocked
 * out, gave up, or spectators); never for anyone still solving. */
export type SudokuWatch = { boards: Record<string, SudokuWatchBoard> };

export type SudokuPrivateState = {
  /** boards of the whole table, once I may watch (else null) */
  watch?: SudokuWatch | null;
  board: SudokuBoardState; // my own board
  notes: number[]; // 81 — my pencil-note bitmasks
  /** Outcome of MY most recent place/hint action (soft results arrive here, not as errors). */
  lastResult: { seq: number; kind: SudokuActionFeedbackKind; row: number; col: number; value: number } | null;
};

export const SUDOKU_ACTIONS = {
  place: "sudoku:place", // { row, col, value }
  note: "sudoku:note", // { row, col, value, on? } — on omitted = toggle
  clearNotes: "sudoku:clearNotes", // { row, col }
  hint: "sudoku:hint", // { row?, col? } — omitted = server picks an empty cell
  proposeEnd: "sudoku:proposeEnd", // anyone seated (finished too): open the vote to stop (cooldown after a reject)
  voteEnd: "sudoku:voteEnd", // { agree }
  giveUp: "sudoku:giveUp", // stop solving: my board locks, I watch
} as const;

/** What a spectator receives instead of a private board. */
export type SudokuSpectatorState = { watch: SudokuWatch };

export type SudokuPlacePayload = { row: number; col: number; value: number };
export type SudokuNotePayload = { row: number; col: number; value: number; on?: boolean };
export type SudokuCellPayload = { row: number; col: number };

// ---------------------------------------------------------------------------
// Pure geometry helpers
// ---------------------------------------------------------------------------

export const sudokuIndex = (row: number, col: number): number => row * 9 + col;
export const sudokuRow = (index: number): number => Math.floor(index / 9);
export const sudokuCol = (index: number): number => index % 9;
export const sudokuBox = (index: number): number =>
  Math.floor(sudokuRow(index) / 3) * 3 + Math.floor(sudokuCol(index) / 3);

/** 27 units (9 rows, 9 cols, 9 boxes), each a list of 9 cell indices. */
export const SUDOKU_UNITS: readonly (readonly number[])[] = (() => {
  const units: number[][] = [];
  for (let r = 0; r < 9; r += 1) units.push(Array.from({ length: 9 }, (_, c) => r * 9 + c));
  for (let c = 0; c < 9; c += 1) units.push(Array.from({ length: 9 }, (_, r) => r * 9 + c));
  for (let b = 0; b < 9; b += 1) {
    const r0 = Math.floor(b / 3) * 3;
    const c0 = (b % 3) * 3;
    units.push(Array.from({ length: 9 }, (_, k) => (r0 + Math.floor(k / 3)) * 9 + c0 + (k % 3)));
  }
  return units;
})();

/** For each cell, the 20 other cells sharing its row, column or 3×3 box. */
export const SUDOKU_PEERS: readonly (readonly number[])[] = Array.from({ length: 81 }, (_, index) => {
  const peers: number[] = [];
  for (let other = 0; other < 81; other += 1) {
    if (other === index) continue;
    if (
      sudokuRow(other) === sudokuRow(index) ||
      sudokuCol(other) === sudokuCol(index) ||
      sudokuBox(other) === sudokuBox(index)
    ) {
      peers.push(other);
    }
  }
  return peers;
});

export const sudokuPeers = (index: number): readonly number[] => SUDOKU_PEERS[index] ?? [];

// ---------------------------------------------------------------------------
// Note bitmask helpers
// ---------------------------------------------------------------------------

export const SUDOKU_ALL_NOTES = 0x1ff;
export const sudokuNoteBit = (digit: number): number => 1 << (digit - 1);
export const sudokuHasNote = (mask: number, digit: number): boolean => (mask & sudokuNoteBit(digit)) !== 0;
export const sudokuSetNote = (mask: number, digit: number, on: boolean): number =>
  on ? mask | sudokuNoteBit(digit) : mask & ~sudokuNoteBit(digit);
export const sudokuToggleNote = (mask: number, digit: number): number => mask ^ sudokuNoteBit(digit);
export const sudokuNoteDigits = (mask: number): number[] => {
  const digits: number[] = [];
  for (let d = 1; d <= 9; d += 1) if (mask & (1 << (d - 1))) digits.push(d);
  return digits;
};

// ---------------------------------------------------------------------------
// Payload shape validation (the server re-validates; the client can pre-check)
// ---------------------------------------------------------------------------

const isIntIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

export const isSudokuDigit = (value: unknown): value is number => isIntIn(value, 1, 9);

export const isSudokuCellPayload = (payload: unknown): payload is SudokuCellPayload => {
  if (typeof payload !== "object" || payload === null) return false;
  const p = payload as Record<string, unknown>;
  return isIntIn(p.row, 0, 8) && isIntIn(p.col, 0, 8);
};

export const isSudokuPlacePayload = (payload: unknown): payload is SudokuPlacePayload =>
  isSudokuCellPayload(payload) && isSudokuDigit((payload as Record<string, unknown>).value);

export const isSudokuNotePayload = (payload: unknown): payload is SudokuNotePayload => {
  if (!isSudokuPlacePayload(payload)) return false;
  const on = (payload as Record<string, unknown>).on;
  return on === undefined || typeof on === "boolean";
};

// ---------------------------------------------------------------------------
// Board helpers
// ---------------------------------------------------------------------------

/** remaining[d-1] = how many of digit d are still missing from the board. */
export const sudokuRemainingCounts = (cells: readonly number[]): number[] => {
  const remaining = Array<number>(9).fill(9);
  for (const value of cells) {
    if (value >= 1 && value <= 9) remaining[value - 1] = (remaining[value - 1] ?? 0) - 1;
  }
  return remaining;
};

/** Peers of `index` that already hold `value` — a visible rule clash (not a
 * solution check; purely for client-side highlighting). */
export const sudokuConflicts = (cells: readonly number[], index: number, value: number): number[] =>
  sudokuPeers(index).filter((peer) => cells[peer] === value);

/** Bitmask of digits not yet used by any peer of `index` (auto-candidate aid). */
export const sudokuCandidateMask = (cells: readonly number[], index: number): number => {
  let mask = SUDOKU_ALL_NOTES;
  for (const peer of sudokuPeers(index)) {
    const value = cells[peer] ?? 0;
    if (value >= 1 && value <= 9) mask &= ~(1 << (value - 1));
  }
  return mask;
};

// Loop(루프) — shared wire types + board geometry (client-reusable).
//
// A loop puzzle: draw lines between the dots of an n×n grid so that they form
// ONE closed loop with no crossings or branches. A number in a cell says how
// many of that cell's four sides the loop uses.
//
// Race, like sudoku: everyone gets the SAME puzzle (seeded, exactly one
// solution) and solves it on their own private board; first to finish ranks
// first. The server keeps the solution to itself until the game ends and
// checks every board after each change.
//
// Geometry (n = cells per side):
//   dots   (n+1)², index = r * (n+1) + c
//   edges  horizontal (n+1)·n first: e = r * n + c       (dot (r,c) → (r,c+1))
//          then vertical n·(n+1):   e = H + r * (n+1) + c (dot (r,c) → (r+1,c)), H = (n+1)·n
//   cells  n², index = r * n + c
import type { EndVoteTally } from "../schema/domain";
import type { RaceFinish } from "./race";
import { defaultRaceFinish, isRaceFinish } from "./race";

export type LoopDifficulty = "normal" | "hard";
export const LOOP_DIFFICULTIES: readonly LoopDifficulty[] = ["normal", "hard"];
export const LOOP_SIZES: readonly number[] = [5, 7, 10];
export const LOOP_SIZE_DEFAULT = 7;

/** chosen in the lobby (travels with room:selectGame, read once at start) */
export type LoopOptions = { size: number; difficulty: LoopDifficulty; finish: RaceFinish };
export const defaultLoopOptions: LoopOptions = { size: LOOP_SIZE_DEFAULT, difficulty: "normal", finish: defaultRaceFinish };

/** what a player put on an edge */
export const LOOP_EMPTY = 0;
export const LOOP_LINE = 1;
export const LOOP_CROSS = 2;
export type LoopMark = 0 | 1 | 2;

export type LoopPhase = "play" | "over";
export type LoopPlayerStatus = "playing" | "done" | "gaveUp";

export type LoopPlayerPublic = {
  playerId: string;
  status: LoopPlayerStatus;
  finishedAt: number | null;
  /** finishing order among those who completed (1 = first) */
  place: number | null;
  /** how close an unfinished board got, 0–100 — null while the game is in play
   *  (a live number would let a player probe which lines are right) */
  progress: number | null;
};

export type LoopEndVote = { proposedBy: string; votes: Record<string, boolean> } & EndVoteTally;

export type LoopPublicState = {
  phase: LoopPhase;
  size: number; // n
  difficulty: LoopDifficulty;
  finish: RaceFinish;
  /** n² — the printed numbers everyone shares, −1 = no number */
  clues: number[];
  startedAt: number;
  endedAt: number | null;
  players: LoopPlayerPublic[];
  /** the loop (edge indices) — null while the game is in play */
  solution: number[] | null;
  endVote: LoopEndVote | null;
  endVoteCooldownUntil: number | null;
  stopped: boolean;
};

/** What a watcher sees of one board. progress = right − wrong lines, 0–100. */
export type LoopWatchBoard = { marks: number[]; progress: number };
/** Every seated board — only for those allowed to watch (finished, gave up,
 * or spectators); never for anyone still solving. */
export type LoopWatch = { boards: Record<string, LoopWatchBoard> };

export type LoopPrivateState = {
  /** boards of the whole table, once I may watch (else null) */
  watch?: LoopWatch | null;
  /** my board: one LoopMark per edge */
  marks: number[];
  /** my last accepted change (echo for the sender) */
  seq: number;
};

export type LoopSetPayload = { changes: Array<{ e: number; v: number }> };
export const LOOP_MAX_CHANGES = 400;

export const LOOP_ACTIONS = {
  set: "loop:set", // { changes: [{ e, v }] } — my board only
  proposeEnd: "loop:proposeEnd",
  voteEnd: "loop:voteEnd",
  giveUp: "loop:giveUp", // stop solving: my board locks, I watch
} as const;

/** What a spectator receives instead of a private board. */
export type LoopSpectatorState = { watch: LoopWatch };

// ---------------- geometry ----------------

export const loopEdgeCount = (n: number): number => 2 * n * (n + 1);
export const loopHEdge = (n: number, r: number, c: number): number => r * n + c;
export const loopVEdge = (n: number, r: number, c: number): number => (n + 1) * n + r * (n + 1) + c;
export const loopIsHorizontal = (n: number, e: number): boolean => e < (n + 1) * n;

/** the two dots of an edge */
export const loopEdgeDots = (n: number, e: number): [number, number] => {
  const H = (n + 1) * n;
  if (e < H) {
    const r = Math.floor(e / n);
    const c = e % n;
    return [r * (n + 1) + c, r * (n + 1) + c + 1];
  }
  const k = e - H;
  const r = Math.floor(k / (n + 1));
  const c = k % (n + 1);
  return [r * (n + 1) + c, (r + 1) * (n + 1) + c];
};

/** the four sides of a cell: top, bottom, left, right */
export const loopCellEdges = (n: number, cell: number): [number, number, number, number] => {
  const r = Math.floor(cell / n);
  const c = cell % n;
  return [loopHEdge(n, r, c), loopHEdge(n, r + 1, c), loopVEdge(n, r, c), loopVEdge(n, r, c + 1)];
};

/** the edges at a dot (2 to 4) */
export const loopDotEdges = (n: number, dot: number): number[] => {
  const r = Math.floor(dot / (n + 1));
  const c = dot % (n + 1);
  const out: number[] = [];
  if (c > 0) out.push(loopHEdge(n, r, c - 1));
  if (c < n) out.push(loopHEdge(n, r, c));
  if (r > 0) out.push(loopVEdge(n, r - 1, c));
  if (r < n) out.push(loopVEdge(n, r, c));
  return out;
};

/** the edge between two neighbouring dots, or −1 */
export const loopEdgeBetween = (n: number, a: number, b: number): number => {
  const [lo, hi] = a < b ? [a, b] : [b, a];
  const r = Math.floor(lo / (n + 1));
  const c = lo % (n + 1);
  if (hi === lo + 1 && c < n) return loopHEdge(n, r, c);
  if (hi === lo + n + 1 && r < n) return loopVEdge(n, r, c);
  return -1;
};

export const sanitizeLoopOptions = (raw: unknown): LoopOptions => {
  const v = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  return {
    size: typeof v.size === "number" && LOOP_SIZES.includes(v.size) ? v.size : defaultLoopOptions.size,
    difficulty: LOOP_DIFFICULTIES.includes(v.difficulty as LoopDifficulty)
      ? (v.difficulty as LoopDifficulty)
      : defaultLoopOptions.difficulty,
    finish: isRaceFinish(v.finish) ? v.finish : defaultLoopOptions.finish,
  };
};

export const isLoopSetPayload = (value: unknown, n: number): value is LoopSetPayload => {
  if (typeof value !== "object" || value === null) return false;
  const changes = (value as { changes?: unknown }).changes;
  if (!Array.isArray(changes) || changes.length === 0 || changes.length > LOOP_MAX_CHANGES) return false;
  const total = loopEdgeCount(n);
  return changes.every(
    (ch) =>
      typeof ch === "object" &&
      ch !== null &&
      Number.isInteger((ch as { e?: unknown }).e) &&
      (ch as { e: number }).e >= 0 &&
      (ch as { e: number }).e < total &&
      [LOOP_EMPTY, LOOP_LINE, LOOP_CROSS].includes((ch as { v?: unknown }).v as number),
  );
};

/** lines around each cell (n²) */
export const loopCellCounts = (n: number, marks: readonly number[]): number[] =>
  Array.from({ length: n * n }, (_, cell) => loopCellEdges(n, cell).filter((e) => marks[e] === LOOP_LINE).length);

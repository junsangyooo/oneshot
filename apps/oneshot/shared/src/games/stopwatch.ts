// Stopwatch(스톱워치) — shared wire types + pure scoring helpers.
//
// Everyone plays at once on their own phone: start, stop, and the time is
// read to the millisecond. Three modes, picked by the host in the in-game
// setup phase:
//   sum     — stop twice; the LAST DIGIT of each time (the millisecond digit)
//             is added: 0..18, higher is better.
//   product — the same two digits multiplied: 0..81, higher is better (a 0 sinks you).
//   target  — stop once as close to the target time as possible; the
//             distance is the score, lower is better. The host decides whether
//             the running clock is shown, hidden after 3 seconds, or hidden.
// Results are public the moment a player finishes (a live scoreboard). The
// game ends once every connected player is done, or by the end vote.
//
// Timing: the client measures its own run (performance.now) and sends the
// elapsed ms; the server accepts it only within STOPWATCH_TOLERANCE_MS of its
// own start→stop measurement, and otherwise uses its own.
import type { EndVoteTally } from "../schema/domain";

export type StopwatchMode = "sum" | "product" | "target";
export const STOPWATCH_MODES: readonly StopwatchMode[] = ["sum", "product", "target"];

/** target mode: is the running clock on screen? */
export type StopwatchClock = "show" | "hide3" | "hidden";
export const STOPWATCH_CLOCKS: readonly StopwatchClock[] = ["show", "hide3", "hidden"];
export const STOPWATCH_HIDE_AFTER_MS = 3_000;

export const STOPWATCH_TARGETS_S: readonly number[] = [3, 5, 10, 15, 20, 30];
export const STOPWATCH_TARGET_DEFAULT_S = 10;

/** how far the client's own measurement may differ from the server's */
export const STOPWATCH_TOLERANCE_MS = 500;
/** a run longer than this is not a stopwatch run any more (10 minutes) */
export const STOPWATCH_MAX_RUN_MS = 600_000;

// Configured in-game via `stopwatch:configure`, so the lobby has no options.
export type StopwatchOptions = Record<string, never>;
export const defaultStopwatchOptions: StopwatchOptions = {};

export type StopwatchSettings = {
  mode: StopwatchMode;
  targetS: number; // target mode only
  clock: StopwatchClock; // target mode only
};
export const defaultStopwatchSettings: StopwatchSettings = {
  mode: "sum",
  targetS: STOPWATCH_TARGET_DEFAULT_S,
  clock: "hide3",
};

export type StopwatchPhase = "setup" | "play" | "over";

export type StopwatchPlayerPublic = {
  playerId: string;
  /** finished runs, elapsed ms each (sum/product: up to 2, target: up to 1) */
  runs: number[];
  /** a run is going right now */
  running: boolean;
  /** done = every run finished (or skipped by the host: then score is null) */
  done: boolean;
  /** sum/product: the digit result; target: |elapsed − target| in ms. null until done */
  score: number | null;
  /** live rank among the done players (ties share). null until done */
  rank: number | null;
  /** the host skipped this player (no score) */
  skipped: boolean;
};

export type StopwatchEndVote = {
  proposedBy: string;
  votes: Record<string, boolean>;
} & EndVoteTally;

export type StopwatchPublicState = {
  phase: StopwatchPhase;
  mode: StopwatchMode;
  targetMs: number;
  clock: StopwatchClock;
  /** runs per player: 2 (sum/product) or 1 (target) */
  runsNeeded: number;
  players: StopwatchPlayerPublic[]; // seat order
  endVote: StopwatchEndVote | null;
  endVoteCooldownUntil: number | null;
  stopped: boolean;
};

// Nothing is secret.
export type StopwatchPrivateState = Record<string, never>;

export type StopwatchStopPayload = {
  /** the client's own measurement; omitted after a reload mid-run */
  elapsedMs?: number;
};

export const STOPWATCH_ACTIONS = {
  configure: "stopwatch:configure", // host: { mode, targetS, clock }
  start: "stopwatch:start", // start my next run
  stop: "stopwatch:stop", // stop it: { elapsedMs? }
  proposeEnd: "stopwatch:proposeEnd",
  voteEnd: "stopwatch:voteEnd",
} as const;

// ---------------- pure helpers (client + server) ----------------

/** the millisecond digit of a time */
export const stopwatchDigit = (elapsedMs: number): number => Math.round(elapsedMs) % 10;

export const stopwatchRunsNeeded = (mode: StopwatchMode): number => (mode === "target" ? 1 : 2);

/** score of finished runs (null if incomplete) */
export const stopwatchScore = (mode: StopwatchMode, runs: readonly number[], targetMs: number): number | null => {
  if (runs.length < stopwatchRunsNeeded(mode)) return null;
  if (mode === "target") return Math.abs(Math.round(runs[0]!) - targetMs);
  const a = stopwatchDigit(runs[0]!);
  const b = stopwatchDigit(runs[1]!);
  return mode === "sum" ? a + b : a * b;
};

/** true when `a` is a better score than `b` in this mode */
export const stopwatchBetter = (mode: StopwatchMode, a: number, b: number): boolean =>
  mode === "target" ? a < b : a > b;

/** "3.217" — seconds with milliseconds */
export const formatStopwatch = (elapsedMs: number): string => {
  const ms = Math.max(0, Math.round(elapsedMs));
  const s = Math.floor(ms / 1000);
  const rest = String(ms % 1000).padStart(3, "0");
  return `${s}.${rest}`;
};

export const isStopwatchSettings = (value: unknown): value is StopwatchSettings => {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    STOPWATCH_MODES.includes(v.mode as StopwatchMode) &&
    typeof v.targetS === "number" &&
    STOPWATCH_TARGETS_S.includes(v.targetS) &&
    STOPWATCH_CLOCKS.includes(v.clock as StopwatchClock)
  );
};

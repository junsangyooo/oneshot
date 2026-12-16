// Gomoku options and their choices: split from gomoku.ts so that the lobby
// (which only needs these) never pulls the rules engine into the first load.

export type GomokuRule = "renju" | "standard" | "freestyle";
export const GOMOKU_RULES: readonly GomokuRule[] = ["renju", "standard", "freestyle"];
export const GOMOKU_TURN_SECONDS = [0, 15, 30, 60] as const;
export type GomokuTurnSeconds = (typeof GOMOKU_TURN_SECONDS)[number];
/** Who takes black (moves first). "guest" = the non-host player. */
export type GomokuBlackChoice = "random" | "host" | "guest";
export const GOMOKU_BLACK_CHOICES: readonly GomokuBlackChoice[] = ["random", "host", "guest"];

export type GomokuOptions = {
  rule: GomokuRule;
  /** Per-move time limit in seconds; 0 = none. Running out loses the game. */
  turnSeconds: GomokuTurnSeconds;
  black: GomokuBlackChoice;
};

export const defaultGomokuOptions: GomokuOptions = {
  rule: "renju",
  turnSeconds: 0,
  black: "random",
};

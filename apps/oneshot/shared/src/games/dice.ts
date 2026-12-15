// Dice(주사위) — shared wire types.
//
// A pure-luck dice race. Every round each player rolls TWO dice; the round
// ranking is by the sum or the product of the two (the host's choice, `mode`;
// higher = better, ties share the rank). Across rounds the
// LOWEST sum of per-round ranks wins — same scoring convention as upstage /
// allout. The number of rounds is chosen in an in-game `setup` phase via
// `dice:configure` (NOT lobby options), so start() needs no options. The server
// is authoritative for every roll (seeded Randomizer); nothing is secret, so
// getStateFor() carries no private data.

// Configured in-game via `dice:configure`, so the game takes no lobby
// options. Kept as an (empty) object type for the catalog.
import type { EndVoteView } from "../schema/domain";

export type DiceOptions = Record<string, never>;
export const defaultDiceOptions: DiceOptions = {};

export const DICE_ROUNDS_MIN = 1;
export const DICE_ROUNDS_MAX = 10;
export const DICE_ROUNDS_DEFAULT = 1;

/** what a throw is worth: d1 + d2 (합) or d1 × d2 (곱) */
export type DiceMode = "sum" | "product";
export const DICE_MODES: readonly DiceMode[] = ["sum", "product"] as const;
export const DICE_MODE_DEFAULT: DiceMode = "sum";
export const isDiceMode = (value: unknown): value is DiceMode => value === "sum" || value === "product";

/** the value a throw scores in a mode */
export const diceValue = (mode: DiceMode, d1: number, d2: number): number => (mode === "product" ? d1 * d2 : d1 + d2);

export type DicePhase =
  | "setup" // host picks the number of rounds and sum / product
  | "rolling" // everyone throws their two dice
  | "roundEnd" // round ranking revealed, host advances
  | "ended"; // whole game finished (isOver returns the result)

// One player's throw for the current round. Fully public — pure luck.
export type DiceRoll = {
  d1: number; // 1..6
  d2: number; // 1..6
  sum: number; // d1 + d2 (pips — the tiebreaker, whatever the mode)
  value: number; // what the throw scores in this game's mode: d1 + d2 or d1 × d2
  auto: boolean; // true when the server rolled for a disconnected player
};

export type DicePlayerPublic = {
  playerId: string;
  roll: DiceRoll | null; // this round's throw (null until rolled)
  roundRank: number | null; // rank in the just-resolved round (ties share)
  cumulativeScore: number; // sum of round ranks across rounds (lower is better)
  pipTotal: number; // sum of every pip rolled so far — the rank-sum tiebreaker (higher wins), in either mode
};

export type DiceEndVote = EndVoteView;

export type DicePublicState = {
  phase: DicePhase;
  roundNumber: number; // 1-based; 0 during setup
  totalRounds: number;
  mode: DiceMode; // round ranking by d1 + d2 or by d1 × d2 (set at setup)
  players: DicePlayerPublic[]; // seat order
  waitingOn: string[]; // connected players who have not rolled yet (rolling phase)
  lastRoundRanking: string[] | null; // resolved round order, rank 1 first (ties by seat)
  endVote: DiceEndVote | null;
  endVoteCooldownUntil: number | null; // epoch ms; re-propose blocked until then (null = none)
};

// No secrets in this game.
export type DicePrivateState = Record<string, never>;

// --- action payloads (carried on { type: "game:action"; action: GameAction }) ---

export type DiceConfigurePayload = {
  totalRounds: number; // clamped to [DICE_ROUNDS_MIN, DICE_ROUNDS_MAX]
  mode?: DiceMode; // missing = "sum"; anything else is refused
};

export type DiceVoteEndPayload = { agree: boolean };

export const DICE_ACTIONS = {
  configure: "dice:configure",
  roll: "dice:roll",
  nextRound: "dice:nextRound", // anyone: roundEnd -> next round (or finish after the last)
  proposeEnd: "dice:proposeEnd", // anyone: open an early-end vote (from round 2 on, cooldown after a reject)
  voteEnd: "dice:voteEnd",
} as const;

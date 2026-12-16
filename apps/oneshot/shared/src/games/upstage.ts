import type { TurnSecondsOption } from "../schema/domain";

// Upstage(업스테이지) — shared wire types.
//
// A pure number-card shedding game. Players shed same-number sets on their turn;
// first to empty their hand wins the hand. Across several hands, the LOWEST sum
// of per-hand ranks wins. Options (penalty, number of hands) are chosen in an
// in-game `setup` phase via `upstage:configure` (NOT lobby options), so start()
// needs no options. Server is authoritative for deck/deal/validation/scoring;
// hands are delivered only via getStateFor(playerId).

// A single card. value 1..maxRank for number cards (lower = stronger), or
// "star" for the two wild cards. A star played alone counts as (maxRank + 1).
export type UpstageCard = { id: string; value: number | "star" };

// Configured in-game via `upstage:configure`, so the game takes no lobby
// options. Kept as an (empty) object type for the catalog.
export type UpstageOptions = Record<string, never>;
export const defaultUpstageOptions: UpstageOptions = {};

export const UPSTAGE_HANDS_MIN = 1;
export const UPSTAGE_HANDS_MAX = 10;
export const UPSTAGE_HANDS_DEFAULT = 5;

export type UpstagePhase =
  | "setup" // host picks penalty + totalHands
  | "draw" // first hand only: everyone flips one card to set initial order
  // "카드 나누는 중": with penalty on, EVERY hand opens with this fixed
  // UPSTAGE_DEAL_WINDOW_MS window, identical for everyone whether or not anyone
  // holds both stars. Only the holder (told privately) may declare inside it;
  // it always runs its full length, then the hand proceeds.
  | "declare"
  | "tax" // penalty exchange: receivers pick cards to return
  | "play" // the shedding trick loop
  | "handEnd" // show this hand's ranking, host advances
  | "ended"; // whole game finished (isOver returns the result)

// The standing play at the top of the current trick (also each discard).
export type UpstagePlay = {
  playerId: string;
  cards: UpstageCard[];
  value: number; // effective value of the set (stars adopt it; star-alone = maxRank+1)
  count: number; // set size
};

export type UpstagePlayerPublic = {
  playerId: string;
  handCount: number; // number of cards held — NEVER the contents
  rank: number | null; // finishing rank this hand (1 = first out); null while in
  cumulativeScore: number; // sum of ranks across completed hands (lower is better)
  passed: boolean; // has passed since the last play in the current trick
};


export const UPSTAGE_DEAL_WINDOW_MS = 5000;
// Beat before the server passes for a player who cannot beat the pile. Kept
// longer than the old client-side auto-pass (~1.3s) so a screen that still
// sends its own pass wins the race instead of colliding with the server.
export const UPSTAGE_AUTO_PASS_MS = 2200;

export type UpstageDeclareKind = "revolt" | "grandRevolt";

// One-shot markers for the client (key on seq).
export type UpstageLastAuto = {
  playerId: string;
  kind: "pass" | "lead" | "taxReturn" | "skip";
  reason: "timeout" | "noMove" | "skip";
  seq: number;
};

export type UpstageTaxPair = { giver: string; receiver: string; count: number };

export type UpstagePublicState = {
  phase: UpstagePhase;
  handNumber: number; // 1-based current hand
  totalHands: number;
  penalty: boolean;
  maxRank: number; // 12 or 13 depending on player count
  starSoloValue: number; // maxRank + 1
  order: string[]; // current ranking order, top (rank 1) first
  players: UpstagePlayerPublic[]; // keyed view, in seat order
  currentTurnPlayerId: string | null;
  leadPlayerId: string | null; // who holds the lead (fresh trick) or led the trick
  currentPlay: UpstagePlay | null; // null at a fresh lead
  drawnCards: Record<string, UpstageCard> | null; // draw phase reveal (hand 1)
  /** @deprecated Always null now — who holds both stars is a secret. Use the
   * private `canDeclare` / `declareKind` instead. Kept so old clients compile. */
  declarePlayerId: string | null;
  pendingTaxReceivers: string[]; // receivers who still owe a taxReturn
  /** Who hands whom how many cards: phase "tax" = this hand's exchange (the
   * snapshot taken when it began — a kick dissolves its pair), "handEnd" of a
   * penalty game with hands left = the next hand's exchange (unless a revolt
   * cancels it). [] otherwise. Read this; never derive pairs from `order`. */
  taxPairs: UpstageTaxPair[];
  lastHandRanking: string[] | null; // previous hand finishing order (display)
  // --- added ---
  turnSeconds: TurnSecondsOption; // 0 = 무제한
  /** Epoch ms the server acts by itself: play = current turn, tax = every
   * pending receiver, declare = end of the dealing window. null = untimed. */
  turnDeadline: number | null;
  /** Epoch ms the dealing window closes (phase "declare" only). */
  declareDeadline: number | null;
  /** Set when the current player cannot beat the pile: the server passes for
   * them at this time (replaces the client-side auto-pass). */
  autoPassAt: number | null;
  /** A revolt declared this hand (public once the window closes). */
  lastDeclare: { handNumber: number; playerId: string; kind: UpstageDeclareKind } | null;
  lastAuto: UpstageLastAuto | null;
};

export type UpstagePrivateState = {
  hand: UpstageCard[]; // my cards, sorted strongest-first
  holdsBothStars: boolean;
  // --- added ---
  /** True only for the star-pair holder while the dealing window is open and
   * they have not answered yet. */
  canDeclare: boolean;
  /** What a "yes" means for me: last place → grandRevolt, otherwise revolt. */
  declareKind: UpstageDeclareKind | null;
  /** My answer inside the window (null = not answered). */
  declared: boolean | null;
};

// --- action payloads (carried on { type: "game:action"; action: GameAction }) ---

export type UpstageConfigurePayload = {
  penalty: boolean;
  totalHands: number; // clamped to [UPSTAGE_HANDS_MIN, UPSTAGE_HANDS_MAX]
  turnSeconds?: TurnSecondsOption; // omitted = DEFAULT_TURN_SECONDS (60)
};

export type UpstagePlayPayload = { cards: string[] }; // card ids
export type UpstageTaxReturnPayload = { cards: string[] }; // card ids to give back
export type UpstageDeclarePayload = { revolt: boolean };

export const UPSTAGE_ACTIONS = {
  configure: "upstage:configure",
  startHand: "upstage:startHand", // host: leave draw reveal, deal & begin hand 1
  declare: "upstage:declare",
  taxReturn: "upstage:taxReturn",
  play: "upstage:play",
  pass: "upstage:pass",
  nextHand: "upstage:nextHand", // host: handEnd -> deal next hand
  // Any client may report an expired deadline; the server checks its own clock
  // (and also acts by itself on its tick). Always answers ok.
  timeout: "upstage:timeout",
} as const;

// Deck shape helpers (shared so client can render the same expectations).
export const upstageMaxRank = (playerCount: number): number => (playerCount >= 9 ? 13 : 12);

// Strength of a card for sorting/comparison: lower is stronger. A star is the
// weakest possible (maxRank + 1) when judged alone or for "best card" picks.
export const upstageCardStrength = (card: UpstageCard, maxRank: number): number =>
  card.value === "star" ? maxRank + 1 : card.value;

// Gomoku(오목) — shared wire types + the pure rules engine.
//
// Two players on a 15×15 board; everyone else in the room spectates through
// the public state. Nothing is secret — the private state only tells a client
// which colour it plays. The engine below is pure (no I/O, no randomness) so
// the server validates with it and the client reuses it to paint forbidden
// points and preview wins.
//
// Rule sets:
//   renju     — Korean-style. Black may not play a double-three (3-3), a
//               double-four (4-4) or an overline (6+). Black wins with EXACTLY
//               five; a move that makes five is always allowed even when it
//               also makes a forbidden shape. White is unrestricted and wins
//               with five or more.
//   standard  — exactly five wins for both; an overline is legal but no win.
//   freestyle — five or more wins; no restrictions.

export const GOMOKU_SIZE = 15;
export const GOMOKU_CELLS = GOMOKU_SIZE * GOMOKU_SIZE;

export type GomokuColor = "black" | "white";
export type GomokuRule = "renju" | "standard" | "freestyle";
/** 0 = empty, 1 = black, 2 = white. */
export type GomokuCell = 0 | 1 | 2;
/** Flat row-major board: index = y * GOMOKU_SIZE + x. */
export type GomokuBoard = GomokuCell[];
export type GomokuPoint = { x: number; y: number };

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

/** With no way to time out, the opponent of a player who has been
 * disconnected this long may claim the win. */
export const GOMOKU_CLAIM_AFTER_MS = 60_000;

export type GomokuForbiddenReason = "double-three" | "double-four" | "overline";

export type GomokuMove = {
  /** 1-based order number (black plays the odd ones). */
  n: number;
  x: number;
  y: number;
  color: GomokuColor;
};

export type GomokuEndReason =
  | "five" // a winning line
  | "resign"
  | "timeout" // ran out of move time
  | "abandoned" // opponent claimed the win after a long disconnect
  | "kicked" // a player was removed from the room
  | "draw-agreed"
  | "board-full"
  | "no-legal-move"; // renju: black has only forbidden points left

export type GomokuResult = {
  /** null = draw. */
  winner: GomokuColor | null;
  reason: GomokuEndReason;
};

export type GomokuPhase = "play" | "ended";

export type GomokuPublicState = {
  phase: GomokuPhase;
  rule: GomokuRule;
  boardSize: number;
  turnSeconds: GomokuTurnSeconds;
  /** Seat owners. null once that player has been removed from the room. */
  blackId: string | null;
  whiteId: string | null;
  board: GomokuBoard;
  /** Side to move (unchanged once the game has ended). */
  turn: GomokuColor;
  turnPlayerId: string | null;
  /** Bumps on every move / takeback — `gomoku:timeout` must echo it. */
  turnNumber: number;
  /** Epoch ms when the side to move loses on time; null = no limit / ended. */
  turnDeadline: number | null;
  moves: GomokuMove[];
  lastMove: GomokuMove | null;
  /** The five (or more) stones that won, in line order. */
  winLine: GomokuPoint[] | null;
  /** Points the side to move may NOT play (renju + black to move only). */
  forbidden: GomokuPoint[];
  /** Pending offers — at most one of each. */
  takebackRequest: { from: GomokuColor } | null;
  drawOffer: { from: GomokuColor } | null;
  /** Sides that already asked at this position (one request per move): the
   * button is locked for them until another stone is placed. */
  asked?: { takeback: GomokuColor[]; draw: GomokuColor[] };
  /** Epoch ms since each side has been disconnected (null = connected). */
  disconnectedSince: Record<GomokuColor, number | null>;
  claimAfterMs: number;
  result: GomokuResult | null;
};

export type GomokuPrivateState = {
  /** null = spectator. */
  color: GomokuColor | null;
};

export const GOMOKU_ACTIONS = {
  place: "gomoku:place", // { x, y }
  resign: "gomoku:resign",
  requestTakeback: "gomoku:requestTakeback",
  acceptTakeback: "gomoku:acceptTakeback",
  declineTakeback: "gomoku:declineTakeback", // the requester may also use it to withdraw
  offerDraw: "gomoku:offerDraw",
  acceptDraw: "gomoku:acceptDraw",
  declineDraw: "gomoku:declineDraw", // the offerer may also use it to withdraw
  timeout: "gomoku:timeout", // { turnNumber } — any client; server checks the deadline
  claimWin: "gomoku:claimWin", // opponent disconnected >= GOMOKU_CLAIM_AFTER_MS
} as const;

// ------------------------------------------------------------------ engine

const EMPTY = 0;
const BLACK = 1;
const WHITE = 2;

const DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [0, 1],
  [1, 1],
  [1, -1],
];

export const gomokuIndex = (x: number, y: number): number => y * GOMOKU_SIZE + x;
export const gomokuInBounds = (x: number, y: number): boolean =>
  Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < GOMOKU_SIZE && y < GOMOKU_SIZE;
export const gomokuCellOf = (color: GomokuColor): GomokuCell => (color === "black" ? BLACK : WHITE);
export const gomokuOpponent = (color: GomokuColor): GomokuColor => (color === "black" ? "white" : "black");
export const createGomokuBoard = (): GomokuBoard => new Array<GomokuCell>(GOMOKU_CELLS).fill(EMPTY);
export const isGomokuBoardFull = (board: readonly GomokuCell[]): boolean => !board.includes(EMPTY);

/** Cell value, or -1 off the board (so an edge never counts as empty). */
const at = (b: readonly GomokuCell[], x: number, y: number): number =>
  x < 0 || y < 0 || x >= GOMOKU_SIZE || y >= GOMOKU_SIZE ? -1 : (b[y * GOMOKU_SIZE + x] as number);

/** Extent [lo, hi] (offsets along the direction) of the same-colour run
 * through (x, y). The cell itself must already hold `c`. */
const runOf = (
  b: readonly GomokuCell[],
  x: number,
  y: number,
  dx: number,
  dy: number,
  c: number,
): [number, number] => {
  let lo = 0;
  let hi = 0;
  while (at(b, x + (lo - 1) * dx, y + (lo - 1) * dy) === c) lo -= 1;
  while (at(b, x + (hi + 1) * dx, y + (hi + 1) * dy) === c) hi += 1;
  return [lo, hi];
};

/** How many distinct fours black's stone at (x, y) forms along one line.
 * A four = a point that would complete EXACTLY five through this stone.
 * A straight (open) four has two such points but is one four; a broken
 * shape like X.XXX.X has two and is a double-four on a single line. */
const blackFours = (b: GomokuBoard, x: number, y: number, dx: number, dy: number): number => {
  const completions: number[] = [];
  for (let off = -4; off <= 4; off += 1) {
    if (off === 0) continue;
    const ex = x + off * dx;
    const ey = y + off * dy;
    if (at(b, ex, ey) !== EMPTY) continue;
    const i = gomokuIndex(ex, ey);
    b[i] = BLACK;
    const [lo, hi] = runOf(b, ex, ey, dx, dy, BLACK);
    b[i] = EMPTY;
    // exactly five, and the five runs through our stone (offset 0)
    if (hi - lo === 4 && off + lo <= 0 && off + hi >= 0) completions.push(off);
  }
  if (completions.length === 2) {
    const [lo, hi] = runOf(b, x, y, dx, dy, BLACK);
    if (hi - lo === 3 && completions[0] === lo - 1 && completions[1] === hi + 1) return 1;
  }
  return completions.length;
};

/** Does black's stone at (x, y) form an OPEN three along this line?
 * Open three = one more LEGAL black move turns it into a straight four
 * (four in a row whose both ends each complete exactly five). A three whose
 * every such move is itself forbidden is a false three and does not count. */
const blackOpenThree = (b: GomokuBoard, x: number, y: number, dx: number, dy: number): boolean => {
  if (blackFours(b, x, y, dx, dy) > 0) return false; // already a four on this line
  for (let off = -3; off <= 3; off += 1) {
    if (off === 0) continue;
    const ex = x + off * dx;
    const ey = y + off * dy;
    if (at(b, ex, ey) !== EMPTY) continue;
    const i = gomokuIndex(ex, ey);
    b[i] = BLACK;
    const [lo, hi] = runOf(b, x, y, dx, dy, BLACK);
    const straightFour =
      hi - lo === 3 &&
      off >= lo &&
      off <= hi &&
      at(b, x + (lo - 1) * dx, y + (lo - 1) * dy) === EMPTY &&
      at(b, x + (hi + 1) * dx, y + (hi + 1) * dy) === EMPTY &&
      // each end must make exactly five — a black stone just beyond would make six
      at(b, x + (lo - 2) * dx, y + (lo - 2) * dy) !== BLACK &&
      at(b, x + (hi + 2) * dx, y + (hi + 2) * dy) !== BLACK;
    b[i] = EMPTY;
    if (straightFour && blackForbiddenAt(b, ex, ey) === null) return true;
  }
  return false;
};

/** Renju verdict for black playing the EMPTY point (x, y). Mutates `b` only
 * temporarily (restored before returning). */
const blackForbiddenAt = (b: GomokuBoard, x: number, y: number): GomokuForbiddenReason | null => {
  const i = gomokuIndex(x, y);
  b[i] = BLACK;
  try {
    let overline = false;
    for (const [dx, dy] of DIRS) {
      const [lo, hi] = runOf(b, x, y, dx, dy, BLACK);
      const len = hi - lo + 1;
      if (len === 5) return null; // five always wins, whatever else it makes
      if (len > 5) overline = true;
    }
    if (overline) return "overline";

    let fours = 0;
    for (const [dx, dy] of DIRS) fours += blackFours(b, x, y, dx, dy);
    if (fours >= 2) return "double-four";

    let threes = 0;
    for (const [dx, dy] of DIRS) {
      if (blackOpenThree(b, x, y, dx, dy)) {
        threes += 1;
        if (threes >= 2) return "double-three";
      }
    }
    return null;
  } finally {
    b[i] = EMPTY;
  }
};

/** Why black may not play (x, y) under renju — null when the point is legal
 * (or occupied / off the board: those are not "forbidden", just unplayable). */
export const gomokuForbiddenReason = (
  board: readonly GomokuCell[],
  x: number,
  y: number,
): GomokuForbiddenReason | null => {
  if (!gomokuInBounds(x, y) || board[gomokuIndex(x, y)] !== EMPTY) return null;
  return blackForbiddenAt(board.slice(), x, y);
};

/** Every point black may not play under renju. Call it for black's turn. */
export const forbiddenPoints = (board: readonly GomokuCell[]): GomokuPoint[] => {
  const b = board.slice();
  // a forbidden shape needs at least two black stones already on the board
  let blacks = 0;
  for (const c of b) if (c === BLACK) blacks += 1;
  if (blacks < 2) return [];
  const out: GomokuPoint[] = [];
  for (let y = 0; y < GOMOKU_SIZE; y += 1) {
    for (let x = 0; x < GOMOKU_SIZE; x += 1) {
      if (b[gomokuIndex(x, y)] !== EMPTY) continue;
      if (blackForbiddenAt(b, x, y) !== null) out.push({ x, y });
    }
  }
  return out;
};

const winsWith = (len: number, color: GomokuColor, rule: GomokuRule): boolean => {
  if (rule === "freestyle") return len >= 5;
  if (rule === "standard") return len === 5;
  return color === "black" ? len === 5 : len >= 5;
};

/** The winning line through the stone already sitting at (x, y), or null. */
export const gomokuWinLine = (
  board: readonly GomokuCell[],
  x: number,
  y: number,
  rule: GomokuRule,
): GomokuPoint[] | null => {
  if (!gomokuInBounds(x, y)) return null;
  const c = board[gomokuIndex(x, y)];
  if (c !== BLACK && c !== WHITE) return null;
  const color: GomokuColor = c === BLACK ? "black" : "white";
  for (const [dx, dy] of DIRS) {
    const [lo, hi] = runOf(board, x, y, dx, dy, c);
    if (!winsWith(hi - lo + 1, color, rule)) continue;
    const line: GomokuPoint[] = [];
    for (let k = lo; k <= hi; k += 1) line.push({ x: x + k * dx, y: y + k * dy });
    return line;
  }
  return null;
};

export type GomokuMoveCheck =
  | { ok: true; winLine: GomokuPoint[] | null }
  | { ok: false; reason: "out-of-bounds" | "occupied" }
  | { ok: false; reason: "forbidden"; forbidden: GomokuForbiddenReason };

/** Validate `color` playing (x, y) and report whether it wins. Pure. */
export const checkGomokuMove = (
  board: readonly GomokuCell[],
  x: number,
  y: number,
  color: GomokuColor,
  rule: GomokuRule,
): GomokuMoveCheck => {
  if (!gomokuInBounds(x, y)) return { ok: false, reason: "out-of-bounds" };
  if (board[gomokuIndex(x, y)] !== EMPTY) return { ok: false, reason: "occupied" };
  const b = board.slice();
  if (rule === "renju" && color === "black") {
    const forbidden = blackForbiddenAt(b, x, y);
    if (forbidden) return { ok: false, reason: "forbidden", forbidden };
  }
  b[gomokuIndex(x, y)] = gomokuCellOf(color);
  return { ok: true, winLine: gomokuWinLine(b, x, y, rule) };
};

/** Is there any point `color` may play? (Only renju-black can run out while
 * the board still has empty points.) */
export const hasGomokuLegalMove = (
  board: readonly GomokuCell[],
  color: GomokuColor,
  rule: GomokuRule,
): boolean => {
  if (rule !== "renju" || color !== "black") return board.includes(EMPTY);
  const b = board.slice();
  for (let y = 0; y < GOMOKU_SIZE; y += 1) {
    for (let x = 0; x < GOMOKU_SIZE; x += 1) {
      if (b[gomokuIndex(x, y)] === EMPTY && blackForbiddenAt(b, x, y) === null) return true;
    }
  }
  return false;
};

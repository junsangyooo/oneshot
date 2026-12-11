// Chess(체스) — shared wire types + a pure, dependency-free rules engine.
//
// The engine lives here (not in the server) so the client can reuse it for
// legal-move highlighting and promotion prompts. The server stays the only
// authority: it re-validates every move with the same functions.
//
// Board layout: 64 squares in FEN order — index 0 = a8, 7 = h8, 56 = a1,
// 63 = h1. `index & 7` is the file (0 = a), `index >> 3` is the row from the
// top (0 = rank 8). White pawns therefore move toward smaller indices.
//
// Everything is immutable: applyMove() returns a new position.

// ------------------------------- engine types -------------------------------

export type ChessColor = "w" | "b";
export type ChessPieceType = "p" | "n" | "b" | "r" | "q" | "k";
export type ChessPromotion = "q" | "r" | "b" | "n";
/** FEN piece letter: uppercase = white, lowercase = black. */
export type ChessPieceCode = "P" | "N" | "B" | "R" | "Q" | "K" | "p" | "n" | "b" | "r" | "q" | "k";
/** Algebraic square name, "a1".."h8". */
export type ChessSquare = string;

export type ChessCastling = { wk: boolean; wq: boolean; bk: boolean; bq: boolean };

export type ChessPosition = {
  readonly board: ReadonlyArray<ChessPieceCode | null>;
  readonly turn: ChessColor;
  readonly castling: Readonly<ChessCastling>;
  /** En passant target square index (the square the pawn skipped), or null. */
  readonly ep: number | null;
  /** Plies since the last pawn move or capture (fifty-move rule at 100). */
  readonly halfmove: number;
  readonly fullmove: number;
};

export type ChessMoveFlag = "normal" | "capture" | "double" | "enpassant" | "castle-k" | "castle-q";

export type ChessMove = {
  from: ChessSquare;
  to: ChessSquare;
  color: ChessColor;
  piece: ChessPieceType;
  captured: ChessPieceType | null;
  promotion: ChessPromotion | null;
  flag: ChessMoveFlag;
};

export type ChessPiece = { color: ChessColor; type: ChessPieceType };

export const CHESS_START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

// ------------------------------- squares -------------------------------

const FILES = "abcdefgh";

const SQUARE_NAMES: string[] = Array.from(
  { length: 64 },
  (_, i) => `${FILES[i & 7]}${8 - (i >> 3)}`,
);

export const chessSquareName = (index: number): ChessSquare => SQUARE_NAMES[index] ?? "";

export const isChessSquare = (value: unknown): value is ChessSquare =>
  typeof value === "string" && /^[a-h][1-8]$/.test(value);

/** Index of a valid square name. Callers must validate with isChessSquare. */
export const chessSquareIndex = (square: ChessSquare): number =>
  (56 - square.charCodeAt(1)) * 8 + (square.charCodeAt(0) - 97);

const colorOfCode = (code: ChessPieceCode): ChessColor => (code < "a" ? "w" : "b");
const typeOfCode = (code: ChessPieceCode): ChessPieceType => code.toLowerCase() as ChessPieceType;
const codeOf = (color: ChessColor, type: ChessPieceType): ChessPieceCode =>
  (color === "w" ? type.toUpperCase() : type) as ChessPieceCode;

export const chessOpponent = (color: ChessColor): ChessColor => (color === "w" ? "b" : "w");

// ------------------------------- FEN -------------------------------

const PIECE_CODES = "PNBRQKpnbrqk";

/** Parse a FEN string. Throws on malformed input. The last two fields
 * (halfmove clock, fullmove number) are optional. */
export const parseChessFen = (fen: string): ChessPosition => {
  const parts = fen.trim().split(/\s+/);
  if (parts.length < 4 || parts.length > 6) throw new Error("FEN: expected 4-6 fields");
  const [placement, turn, castlingRaw, epRaw, halfRaw = "0", fullRaw = "1"] = parts as [
    string,
    string,
    string,
    string,
    string?,
    string?,
  ];

  const rows = placement.split("/");
  if (rows.length !== 8) throw new Error("FEN: expected 8 ranks");
  const board: Array<ChessPieceCode | null> = [];
  for (const row of rows) {
    let count = 0;
    for (const ch of row) {
      if (ch >= "1" && ch <= "8") {
        const n = Number(ch);
        for (let i = 0; i < n; i += 1) board.push(null);
        count += n;
      } else if (PIECE_CODES.includes(ch)) {
        board.push(ch as ChessPieceCode);
        count += 1;
      } else {
        throw new Error(`FEN: bad piece '${ch}'`);
      }
    }
    if (count !== 8) throw new Error("FEN: rank does not have 8 squares");
  }
  if (board.filter((p) => p === "K").length !== 1 || board.filter((p) => p === "k").length !== 1) {
    throw new Error("FEN: each side needs exactly one king");
  }
  for (let file = 0; file < 8; file += 1) {
    for (const index of [file, 56 + file]) {
      if (board[index] === "P" || board[index] === "p") throw new Error("FEN: pawn on back rank");
    }
  }

  if (turn !== "w" && turn !== "b") throw new Error("FEN: bad side to move");
  if (!/^(-|K?Q?k?q?)$/.test(castlingRaw) || castlingRaw === "") throw new Error("FEN: bad castling field");
  // Rights that contradict the board (king/rook not at home) are dropped, so
  // the generator never has to re-check them.
  const castling: ChessCastling = {
    wk: castlingRaw.includes("K") && board[60] === "K" && board[63] === "R",
    wq: castlingRaw.includes("Q") && board[60] === "K" && board[56] === "R",
    bk: castlingRaw.includes("k") && board[4] === "k" && board[7] === "r",
    bq: castlingRaw.includes("q") && board[4] === "k" && board[0] === "r",
  };

  let ep: number | null = null;
  if (epRaw !== "-") {
    if (!isChessSquare(epRaw)) throw new Error("FEN: bad en passant square");
    const index = chessSquareIndex(epRaw);
    const row = index >> 3;
    // Must sit on the rank just skipped by the side that just moved, with
    // that side's pawn right in front of it.
    const okRow = turn === "w" ? row === 2 : row === 5;
    const pawnIndex = turn === "w" ? index + 8 : index - 8;
    const pawn = turn === "w" ? "p" : "P";
    if (okRow && board[index] === null && board[pawnIndex] === pawn) ep = index;
  }

  if (!/^\d+$/.test(halfRaw) || !/^\d+$/.test(fullRaw)) throw new Error("FEN: bad move counters");
  const position: ChessPosition = {
    board,
    turn,
    castling,
    ep,
    halfmove: Number(halfRaw),
    fullmove: Math.max(1, Number(fullRaw)),
  };
  // The side that just moved must not have left its king en prise.
  const waiting = chessOpponent(turn);
  if (isChessSquareAttacked(board, findKing(board, waiting), turn)) {
    throw new Error("FEN: side not to move is in check");
  }
  return position;
};

const placementOf = (board: ReadonlyArray<ChessPieceCode | null>): string => {
  const rows: string[] = [];
  for (let row = 0; row < 8; row += 1) {
    let out = "";
    let empty = 0;
    for (let file = 0; file < 8; file += 1) {
      const piece = board[row * 8 + file];
      if (piece) {
        if (empty > 0) out += empty;
        empty = 0;
        out += piece;
      } else {
        empty += 1;
      }
    }
    if (empty > 0) out += empty;
    rows.push(out);
  }
  return rows.join("/");
};

const castlingField = (c: Readonly<ChessCastling>): string =>
  `${c.wk ? "K" : ""}${c.wq ? "Q" : ""}${c.bk ? "k" : ""}${c.bq ? "q" : ""}` || "-";

export const chessFen = (position: ChessPosition): string =>
  [
    placementOf(position.board),
    position.turn,
    castlingField(position.castling),
    position.ep === null ? "-" : chessSquareName(position.ep),
    position.halfmove,
    position.fullmove,
  ].join(" ");

export const chessStartPosition = (): ChessPosition => parseChessFen(CHESS_START_FEN);

/** square name → piece, only occupied squares. */
export const chessPieceMap = (position: ChessPosition): Record<ChessSquare, ChessPiece> => {
  const map: Record<ChessSquare, ChessPiece> = {};
  position.board.forEach((code, index) => {
    if (code) map[chessSquareName(index)] = { color: colorOfCode(code), type: typeOfCode(code) };
  });
  return map;
};

// ------------------------------- attacks -------------------------------

const KNIGHT_STEPS: ReadonlyArray<readonly [number, number]> = [
  [1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2],
];
const DIAGONAL_STEPS: ReadonlyArray<readonly [number, number]> = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const STRAIGHT_STEPS: ReadonlyArray<readonly [number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const ALL_STEPS = [...DIAGONAL_STEPS, ...STRAIGHT_STEPS];

const findKing = (board: ReadonlyArray<ChessPieceCode | null>, color: ChessColor): number =>
  board.indexOf(color === "w" ? "K" : "k");

/** Is `index` attacked by any piece of colour `by`? */
export const isChessSquareAttacked = (
  board: ReadonlyArray<ChessPieceCode | null>,
  index: number,
  by: ChessColor,
): boolean => {
  const file = index & 7;
  const row = index >> 3;
  const white = by === "w";

  // A white pawn attacks upward, so it sits one row BELOW its target.
  const pawnRow = white ? row + 1 : row - 1;
  if (pawnRow >= 0 && pawnRow < 8) {
    const pawn = white ? "P" : "p";
    if (file > 0 && board[pawnRow * 8 + file - 1] === pawn) return true;
    if (file < 7 && board[pawnRow * 8 + file + 1] === pawn) return true;
  }

  const knight = white ? "N" : "n";
  for (const [df, dr] of KNIGHT_STEPS) {
    const f = file + df;
    const r = row + dr;
    if (f >= 0 && f < 8 && r >= 0 && r < 8 && board[r * 8 + f] === knight) return true;
  }

  const king = white ? "K" : "k";
  for (const [df, dr] of ALL_STEPS) {
    const f = file + df;
    const r = row + dr;
    if (f >= 0 && f < 8 && r >= 0 && r < 8 && board[r * 8 + f] === king) return true;
  }

  const queen = white ? "Q" : "q";
  const bishop = white ? "B" : "b";
  const rook = white ? "R" : "r";
  for (const [steps, slider] of [
    [DIAGONAL_STEPS, bishop],
    [STRAIGHT_STEPS, rook],
  ] as const) {
    for (const [df, dr] of steps) {
      let f = file + df;
      let r = row + dr;
      while (f >= 0 && f < 8 && r >= 0 && r < 8) {
        const piece = board[r * 8 + f];
        if (piece) {
          if (piece === slider || piece === queen) return true;
          break;
        }
        f += df;
        r += dr;
      }
    }
  }
  return false;
};

/** Is the given side's king (default: side to move) attacked? */
export const isChessCheck = (position: ChessPosition, color: ChessColor = position.turn): boolean =>
  isChessSquareAttacked(position.board, findKing(position.board, color), chessOpponent(color));

// ------------------------------- move generation -------------------------------

const PROMOTIONS: readonly ChessPromotion[] = ["q", "r", "b", "n"];

const pseudoLegalMoves = (position: ChessPosition): ChessMove[] => {
  const { board, turn } = position;
  const moves: ChessMove[] = [];
  const white = turn === "w";
  const enemy = chessOpponent(turn);

  const push = (
    from: number,
    to: number,
    piece: ChessPieceType,
    flag: ChessMoveFlag,
    captured: ChessPieceType | null = null,
    promotion: ChessPromotion | null = null,
  ) => {
    moves.push({
      from: SQUARE_NAMES[from]!,
      to: SQUARE_NAMES[to]!,
      color: turn,
      piece,
      captured,
      promotion,
      flag,
    });
  };

  for (let from = 0; from < 64; from += 1) {
    const code = board[from];
    if (!code || colorOfCode(code) !== turn) continue;
    const type = typeOfCode(code);
    const file = from & 7;
    const row = from >> 3;

    if (type === "p") {
      const dir = white ? -1 : 1;
      const startRow = white ? 6 : 1;
      const promoRow = white ? 0 : 7;
      const nextRow = row + dir;
      if (nextRow < 0 || nextRow > 7) continue;
      const pushPawn = (to: number, flag: ChessMoveFlag, captured: ChessPieceType | null) => {
        if (nextRow === promoRow) {
          for (const promotion of PROMOTIONS) push(from, to, "p", flag, captured, promotion);
        } else {
          push(from, to, "p", flag, captured);
        }
      };
      const ahead = nextRow * 8 + file;
      if (!board[ahead]) {
        pushPawn(ahead, "normal", null);
        const twoAhead = (row + 2 * dir) * 8 + file;
        if (row === startRow && !board[twoAhead]) push(from, twoAhead, "p", "double");
      }
      for (const df of [-1, 1]) {
        const f = file + df;
        if (f < 0 || f > 7) continue;
        const to = nextRow * 8 + f;
        const target = board[to];
        if (target) {
          if (colorOfCode(target) === enemy) pushPawn(to, "capture", typeOfCode(target));
        } else if (to === position.ep) {
          push(from, to, "p", "enpassant", "p");
        }
      }
      continue;
    }

    const stepTo = (f: number, r: number): boolean => {
      // returns true when the ray may continue past this square
      const to = r * 8 + f;
      const target = board[to];
      if (!target) {
        push(from, to, type, "normal");
        return true;
      }
      if (colorOfCode(target) === enemy) push(from, to, type, "capture", typeOfCode(target));
      return false;
    };

    if (type === "n" || type === "k") {
      for (const [df, dr] of type === "n" ? KNIGHT_STEPS : ALL_STEPS) {
        const f = file + df;
        const r = row + dr;
        if (f >= 0 && f < 8 && r >= 0 && r < 8) stepTo(f, r);
      }
    } else {
      const steps = type === "b" ? DIAGONAL_STEPS : type === "r" ? STRAIGHT_STEPS : ALL_STEPS;
      for (const [df, dr] of steps) {
        let f = file + df;
        let r = row + dr;
        while (f >= 0 && f < 8 && r >= 0 && r < 8 && stepTo(f, r)) {
          f += df;
          r += dr;
        }
      }
    }

    if (type === "k") {
      // Castling: rights intact (implies king + rook at home), squares between
      // empty, king not in check and not crossing/landing on an attacked square.
      const home = white ? 60 : 4;
      if (from !== home) continue;
      const rights = position.castling;
      const kingSide = white ? rights.wk : rights.bk;
      const queenSide = white ? rights.wq : rights.bq;
      const rook = white ? "R" : "r";
      const safe = (index: number) => !isChessSquareAttacked(board, index, enemy);
      if (
        kingSide &&
        board[home + 3] === rook &&
        !board[home + 1] &&
        !board[home + 2] &&
        safe(home) &&
        safe(home + 1) &&
        safe(home + 2)
      ) {
        push(home, home + 2, "k", "castle-k");
      }
      if (
        queenSide &&
        board[home - 4] === rook &&
        !board[home - 1] &&
        !board[home - 2] &&
        !board[home - 3] &&
        safe(home) &&
        safe(home - 1) &&
        safe(home - 2)
      ) {
        push(home, home - 2, "k", "castle-q");
      }
    }
  }
  return moves;
};

/** Apply a move produced by legalChessMoves() for this exact position.
 * Performs NO validation — use playChessMove() for untrusted input. */
export const applyChessMove = (position: ChessPosition, move: ChessMove): ChessPosition => {
  const board = position.board.slice();
  const from = chessSquareIndex(move.from);
  const to = chessSquareIndex(move.to);
  const white = move.color === "w";

  board[to] = codeOf(move.color, move.promotion ?? move.piece);
  board[from] = null;
  if (move.flag === "enpassant") {
    // The captured pawn stands beside the mover: origin row, target file.
    board[(from >> 3) * 8 + (to & 7)] = null;
  } else if (move.flag === "castle-k") {
    board[to - 1] = board[to + 1]!;
    board[to + 1] = null;
  } else if (move.flag === "castle-q") {
    board[to + 1] = board[to - 2]!;
    board[to - 2] = null;
  }

  const castling: ChessCastling = { ...position.castling };
  if (move.piece === "k") {
    if (white) castling.wk = castling.wq = false;
    else castling.bk = castling.bq = false;
  }
  // A rook leaving its corner, or anything landing on a corner (capturing the
  // rook), kills that side's right.
  for (const corner of [from, to]) {
    if (corner === 63) castling.wk = false;
    else if (corner === 56) castling.wq = false;
    else if (corner === 7) castling.bk = false;
    else if (corner === 0) castling.bq = false;
  }

  return {
    board,
    turn: chessOpponent(position.turn),
    castling,
    ep: move.flag === "double" ? (from + to) / 2 : null,
    halfmove: move.piece === "p" || move.captured ? 0 : position.halfmove + 1,
    fullmove: position.fullmove + (white ? 0 : 1),
  };
};

/** All legal moves for the side to move (optionally only from one square). */
export const legalChessMoves = (position: ChessPosition, from?: ChessSquare): ChessMove[] => {
  const mover = position.turn;
  const enemy = chessOpponent(mover);
  return pseudoLegalMoves(position).filter((move) => {
    if (from !== undefined && move.from !== from) return false;
    const next = applyChessMove(position, move);
    return !isChessSquareAttacked(next.board, findKing(next.board, mover), enemy);
  });
};

/** Node count of the legal move tree — the standard engine correctness test. */
export const chessPerft = (position: ChessPosition, depth: number): number => {
  if (depth <= 0) return 1;
  const moves = legalChessMoves(position);
  if (depth === 1) return moves.length;
  let nodes = 0;
  for (const move of moves) nodes += chessPerft(applyChessMove(position, move), depth - 1);
  return nodes;
};

// ------------------------------- SAN -------------------------------

/** Standard Algebraic Notation for a legal move of `position`
 * (e.g. "e4", "Nbd7", "exd6", "e8=Q+", "O-O-O", "Qh4#"). */
export const chessMoveToSan = (
  position: ChessPosition,
  move: ChessMove,
  legal: ChessMove[] = legalChessMoves(position),
): string => {
  let san: string;
  if (move.flag === "castle-k") {
    san = "O-O";
  } else if (move.flag === "castle-q") {
    san = "O-O-O";
  } else if (move.piece === "p") {
    san = `${move.captured ? `${move.from[0]}x` : ""}${move.to}`;
    if (move.promotion) san += `=${move.promotion.toUpperCase()}`;
  } else {
    const rivals = legal.filter(
      (other) => other.piece === move.piece && other.to === move.to && other.from !== move.from,
    );
    let origin = "";
    if (rivals.length > 0) {
      if (!rivals.some((other) => other.from[0] === move.from[0])) origin = move.from[0]!;
      else if (!rivals.some((other) => other.from[1] === move.from[1])) origin = move.from[1]!;
      else origin = move.from;
    }
    san = `${move.piece.toUpperCase()}${origin}${move.captured ? "x" : ""}${move.to}`;
  }
  const next = applyChessMove(position, move);
  if (isChessCheck(next)) san += legalChessMoves(next).length === 0 ? "#" : "+";
  return san;
};

/** Find the legal move written as `san` (check/mate marks optional). */
export const chessMoveFromSan = (position: ChessPosition, san: string): ChessMove | null => {
  const strip = (s: string) => s.replace(/[+#?!]+$/, "");
  const wanted = strip(san.trim());
  const legal = legalChessMoves(position);
  return legal.find((move) => strip(chessMoveToSan(position, move, legal)) === wanted) ?? null;
};

// ------------------------------- playing a move -------------------------------

export type ChessMoveInput = { from: ChessSquare; to: ChessSquare; promotion?: ChessPromotion | null };

export type ChessPlayedMove = { position: ChessPosition; move: ChessMove; san: string };

/** Validate and play an untrusted {from,to,promotion}. Returns null when the
 * move is illegal — including a promotion move without a promotion piece, or
 * a promotion piece on a non-promotion move. */
export const playChessMove = (position: ChessPosition, input: ChessMoveInput): ChessPlayedMove | null => {
  const legal = legalChessMoves(position);
  const promotion = input.promotion ?? null;
  const move = legal.find(
    (candidate) =>
      candidate.from === input.from && candidate.to === input.to && candidate.promotion === promotion,
  );
  if (!move) return null;
  return { position: applyChessMove(position, move), move, san: chessMoveToSan(position, move, legal) };
};

/** Does moving from→to need a promotion choice? (client: open the picker) */
export const isChessPromotionMove = (position: ChessPosition, from: ChessSquare, to: ChessSquare): boolean =>
  legalChessMoves(position, from).some((move) => move.to === to && move.promotion !== null);

// ------------------------------- game-end helpers -------------------------------

export type ChessBoardStatus = "ongoing" | "checkmate" | "stalemate";

export const chessBoardStatus = (position: ChessPosition): ChessBoardStatus => {
  if (legalChessMoves(position).length > 0) return "ongoing";
  return isChessCheck(position) ? "checkmate" : "stalemate";
};

const squareShade = (index: number): number => ((index & 7) + (index >> 3)) & 1;

type Material = { heavy: boolean; knights: number; bishopShades: number[] };

const materialOf = (position: ChessPosition, color: ChessColor | null): Material => {
  const material: Material = { heavy: false, knights: 0, bishopShades: [] };
  position.board.forEach((code, index) => {
    if (!code) return;
    if (color !== null && colorOfCode(code) !== color) return;
    const type = typeOfCode(code);
    if (type === "p" || type === "r" || type === "q") material.heavy = true;
    else if (type === "n") material.knights += 1;
    else if (type === "b") material.bishopShades.push(squareShade(index));
  });
  return material;
};

const cannotMateWith = (m: Material): boolean => {
  if (m.heavy) return false;
  const minors = m.knights + m.bishopShades.length;
  if (minors <= 1) return true;
  // Any number of bishops that all run on the same shade can never mate.
  return m.knights === 0 && m.bishopShades.every((shade) => shade === m.bishopShades[0]);
};

/** Dead position by material: K v K, K+minor v K, or only same-shade bishops
 * on the board (either side). Neither side can ever deliver mate. */
export const isChessInsufficientMaterial = (position: ChessPosition): boolean =>
  cannotMateWith(materialOf(position, null));

/** Can `color` never win on its own material? Used when the OTHER side's flag
 * falls: lone king, king + one minor, or king + same-shade bishops → draw.
 * (The common online simplification — it ignores helpmates that need the
 * opponent's own pieces to box in their king.) */
export const chessCannotWin = (position: ChessPosition, color: ChessColor): boolean =>
  cannotMateWith(materialOf(position, color));

/** Identity of a position for threefold repetition: placement, side to move,
 * castling rights, and the en passant square ONLY when a capture there is
 * actually legal (FIDE 9.2). */
export const chessRepetitionKey = (position: ChessPosition): string => {
  let ep = "-";
  if (position.ep !== null && legalChessMoves(position).some((move) => move.flag === "enpassant")) {
    ep = chessSquareName(position.ep);
  }
  return `${placementOf(position.board)} ${position.turn} ${castlingField(position.castling)} ${ep}`;
};

export const CHESS_FIFTY_MOVE_PLIES = 100;

// ------------------------------- wire types -------------------------------

export const CHESS_MINUTES = [0, 3, 5, 10, 15] as const;
export type ChessMinutes = (typeof CHESS_MINUTES)[number];
export const CHESS_MAX_INCREMENT_SECONDS = 60;
/** With no time control, a seated player gone this long can be claimed against. */
export const CHESS_CLAIM_AFTER_MS = 60_000;

export type ChessOptions = {
  /** Who plays white. null = random between the two seated players. */
  whitePlayerId: string | null;
  /** Who plays black. null = the first other player in seat order. Only
   * matters when the room holds more than two people (the rest spectate). */
  blackPlayerId: string | null;
  /** Minutes per player. 0 = no clock. */
  minutes: ChessMinutes;
  /** Seconds added to the mover's clock after each move (ignored when minutes = 0). */
  incrementSeconds: number;
};

export const defaultChessOptions: ChessOptions = {
  whitePlayerId: null,
  blackPlayerId: null,
  minutes: 0,
  incrementSeconds: 0,
};

export type ChessEndReason =
  | "checkmate"
  | "resign"
  | "timeout" // flag fell
  | "abandoned" // a seated player was kicked
  | "disconnect" // opponent claimed the win after CHESS_CLAIM_AFTER_MS
  | "stalemate"
  | "threefold"
  | "fifty-move"
  | "insufficient"
  | "agreement"
  | "timeout-insufficient"; // flag fell but the opponent cannot mate → draw

export type ChessResult = { winner: ChessColor | null; reason: ChessEndReason };

export type ChessMoveRecord = {
  san: string;
  from: ChessSquare;
  to: ChessSquare;
  color: ChessColor;
  piece: ChessPieceType;
  captured: ChessPieceType | null;
  promotion: ChessPromotion | null;
};

export type ChessClockState = {
  initialMs: number;
  incrementMs: number;
  /** Time left as of `runningSince` (or final, when nothing is running). */
  remainingMs: Record<ChessColor, number>;
  /** Whose clock is ticking, null once the game has ended. */
  running: ChessColor | null;
  /** Server epoch ms when the running clock last started. Live value =
   * remainingMs[running] - (now - runningSince). */
  runningSince: number | null;
};

export type ChessPublicState = {
  phase: "play" | "ended";
  /** Seated players. null = that player was kicked. Everyone else spectates. */
  players: Record<ChessColor, string | null>;
  fen: string;
  pieces: Record<ChessSquare, ChessPiece>;
  turn: ChessColor;
  inCheck: boolean;
  /** Square of the checked king, for highlighting. */
  checkSquare: ChessSquare | null;
  lastMove: { from: ChessSquare; to: ChessSquare } | null;
  /** Full move list, oldest first. */
  moves: ChessMoveRecord[];
  /** capturedBy.w = black pieces white has taken (and vice versa), in order. */
  capturedBy: Record<ChessColor, ChessPieceType[]>;
  timeControl: { minutes: ChessMinutes; incrementSeconds: number };
  clocks: ChessClockState | null;
  /** Colour that has an open draw offer waiting on the opponent. */
  drawOffer: ChessColor | null;
  /** Open takeback request: `plies` half-moves would be undone on accept. */
  takebackRequest: { by: ChessColor; plies: 1 | 2 } | null;
  /** Sides that already asked at this position (one request per move): the
   * button is locked for them until another move is played. */
  asked?: { takeback: ChessColor[]; draw: ChessColor[] };
  /** Server epoch ms since each seated player dropped, null while connected. */
  disconnectedSince: Record<ChessColor, number | null>;
  result: ChessResult | null;
};

export type ChessPrivateState = {
  /** My colour, or null when I am spectating. */
  color: ChessColor | null;
};

export const CHESS_ACTIONS = {
  /** payload: { from, to, promotion? } */
  move: "chess:move",
  resign: "chess:resign",
  offerDraw: "chess:offerDraw",
  acceptDraw: "chess:acceptDraw",
  /** Also withdraws my own open offer. */
  declineDraw: "chess:declineDraw",
  requestTakeback: "chess:requestTakeback",
  acceptTakeback: "chess:acceptTakeback",
  /** Also withdraws my own open request. */
  declineTakeback: "chess:declineTakeback",
  /** No clock only: opponent disconnected for CHESS_CLAIM_AFTER_MS. */
  claimWin: "chess:claimWin",
  /** Sent by any client when a clock visibly hits zero. Idempotent — the
   * server re-checks its own clock and ignores early/stale signals. */
  flag: "chess:flag",
} as const;

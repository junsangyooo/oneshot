// Chess options and their choices: split from chess.ts so that the lobby
// (which only needs these) never pulls the rules engine into the first load.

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

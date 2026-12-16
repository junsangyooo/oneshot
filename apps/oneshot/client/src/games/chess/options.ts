import type { ChessMinutes } from "@oneshot/shared";
import { CHESS_MINUTES } from "@oneshot/shared";

/* The host's chess options as the lobby card edits them. Kept for the session
   (module state) so a trip through the picker keeps the host's choices, and
   sent with room:selectGame (rememberedChessOptions). */
export type ChessChoice = {
  mode: "random" | "pick";
  whiteId: string | null;
  blackId: string | null;
  minutes: ChessMinutes;
  increment: number;
};

let remembered: ChessChoice = { mode: "random", whiteId: null, blackId: null, minutes: 0, increment: 0 };

export const rememberedChessChoice = (): ChessChoice => remembered;
export const rememberChessChoice = (choice: ChessChoice): void => {
  remembered = choice;
};

/** the room's stored options → the card's choice (null = not chess options) */
export const parseChessChoice = (raw: Record<string, unknown>): ChessChoice | null => {
  if (!CHESS_MINUTES.includes(raw.minutes as ChessMinutes)) return null;
  const white = typeof raw.whitePlayerId === "string" ? raw.whitePlayerId : null;
  const black = typeof raw.blackPlayerId === "string" ? raw.blackPlayerId : null;
  const increment = typeof raw.incrementSeconds === "number" ? raw.incrementSeconds : 0;
  return { mode: white && black ? "pick" : "random", whiteId: white, blackId: black, minutes: raw.minutes as ChessMinutes, increment };
};

/** what this tab last chose, as room options (room:selectGame carries them) */
export const rememberedChessOptions = (): Record<string, unknown> => ({
  whitePlayerId: remembered.mode === "pick" ? remembered.whiteId : null,
  blackPlayerId: remembered.mode === "pick" ? remembered.blackId : null,
  minutes: remembered.minutes,
  incrementSeconds: remembered.minutes === 0 ? 0 : remembered.increment,
});

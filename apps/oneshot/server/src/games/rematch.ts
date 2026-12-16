import type { GameId } from "@oneshot/shared";

/* [한 판 더] (room:replay) plays the same game with the same options — except
   that a two-seat game whose colours the host picked hands them to the other
   side, as people expect from a rematch. Random colours stay random. */
export const rematchOptions = (gameId: GameId, options: Record<string, unknown>): Record<string, unknown> => {
  if (gameId === "chess") {
    const white = options.whitePlayerId;
    const black = options.blackPlayerId;
    if (typeof white === "string" && white.length > 0 && typeof black === "string" && black.length > 0) {
      return { ...options, whitePlayerId: black, blackPlayerId: white };
    }
  }
  if (gameId === "gomoku" && (options.black === "host" || options.black === "guest")) {
    return { ...options, black: options.black === "host" ? "guest" : "host" };
  }
  return options;
};

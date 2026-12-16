/* Failures of a join / create request that are not a refusal the room gave
   (those are JoinRefusedError). */

/** HTTP 429 from POST /api/rooms or from the matchmaker's per-address limits
 * (colyseus.js surfaces those as ServerError(429, "RATE_LIMITED")). */
export const isRateLimited = (error: unknown): boolean => {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  return code === 429 || message === "RATE_LIMITED";
};

/** The matchmaker found no room with that code (it closed since). */
export const isRoomGone = (error: unknown): boolean =>
  /no rooms found/i.test(error instanceof Error ? error.message : "");

/** What a failed join attempt says about the seat: the room is gone (stop),
 * we were rate limited (keep the token, back off), or nothing (try again). */
export const attemptFailure = (error: unknown): "gone" | "limited" | "failed" =>
  isRoomGone(error) ? "gone" : isRateLimited(error) ? "limited" : "failed";

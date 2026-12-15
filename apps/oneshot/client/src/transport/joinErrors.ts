/* Failures of a join / create request that are not a refusal the room
   explained (those arrive as error events + JoinRefusedError). */

/** HTTP 429 from POST /api/rooms or from the matchmaker's per-address limits
 * (colyseus.js surfaces those as ServerError(429, "RATE_LIMITED")). */
export const isRateLimited = (error: unknown): boolean => {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  return code === 429 || message === "RATE_LIMITED";
};

/** The matchmaker found no room with that code (it closed since). */
export const isRoomGone = (error: unknown): boolean =>
  /no rooms found/i.test(error instanceof Error ? error.message : "");

/** Boot-time token reconnect failed with `error` on try number `attempt`
 * (0-based): try again (a drop before the join was confirmed, a failed
 * request), give the token up (the room is gone, or out of tries), or keep it
 * (rate limited — no verdict on the seat). */
export const bootReconnectStep = (error: unknown, attempt: number, retries: number): "retry" | "giveUp" | "keep" => {
  if (isRoomGone(error)) return "giveUp";
  if (attempt < retries) return "retry";
  return isRateLimited(error) ? "keep" : "giveUp";
};

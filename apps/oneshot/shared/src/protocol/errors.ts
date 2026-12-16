export type ErrorCode =
  | "ROOM_NOT_FOUND"
  | "ROOM_FULL"
  | "ROOM_CLOSED"
  | "INVALID_NICKNAME"
  | "HOST_ONLY"
  | "GAME_NOT_FOUND"
  | "GAME_ALREADY_RUNNING"
  | "NOT_ENOUGH_PLAYERS"
  | "INVALID_ACTION"
  | "NOT_YOUR_TURN"
  | "RECONNECT_FAILED"
  | "KICKED"
  | "SERVER_ERROR"
  // --- added (clients branch on these) ---
  // Late or duplicate action: the state it was aimed at is already gone (the
  // server auto-acted on a timeout, or the same clientActionId arrived twice).
  // Clients should swallow it silently.
  | "STALE_ACTION"
  // Start blocked: more seated players than the game's maxPlayers.
  | "TOO_MANY_PLAYERS"
  // This seat was resumed on another device; this device's token is void.
  | "SEAT_TAKEN_OVER"
  // room:resume asked for a seat that is not a (disconnected) resume candidate.
  | "RESUME_UNAVAILABLE"
  // This connection sent messages faster than the per-connection budget; the
  // excess was dropped. Sent at most once a second.
  | "RATE_LIMITED"
  // The client speaks an older ROOM_PROTOCOL_VERSION than the server accepts:
  // it must reload to the new version (join refused with CLOSE_CODES.outdated).
  | "CLIENT_OUTDATED";

/** A stable, language-neutral reason riding along with a game error so each
 * client can say it in its own language (`error.detail.<key>` in the client
 * dictionary, `{name}` placeholders filled from params). The Korean `message`
 * stays as the fallback. */
export type ErrorDetail = {
  key: string;
  params?: Record<string, string | number>;
};

export type ErrorCode =
  | "ROOM_NOT_FOUND"
  | "ROOM_FULL"
  | "ROOM_EXPIRED"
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

export type ProtocolError = {
  code: ErrorCode;
  message: string;
  retryable: boolean;
};

export const ERROR_MESSAGES: Record<ErrorCode, string> = {
  ROOM_NOT_FOUND: "방을 찾을 수 없어요.",
  ROOM_FULL: "방이 가득 찼어요.",
  ROOM_EXPIRED: "만료된 방이에요.",
  ROOM_CLOSED: "방장이 방을 닫았어요.",
  INVALID_NICKNAME: "닉네임을 확인해주세요.",
  HOST_ONLY: "방장만 할 수 있어요.",
  GAME_NOT_FOUND: "게임을 찾을 수 없어요.",
  GAME_ALREADY_RUNNING: "이미 게임이 진행 중이에요.",
  NOT_ENOUGH_PLAYERS: "인원이 부족해요.",
  INVALID_ACTION: "지금은 할 수 없는 동작이에요.",
  NOT_YOUR_TURN: "당신 차례가 아니에요.",
  RECONNECT_FAILED: "다시 연결하지 못했어요.",
  KICKED: "방장이 내보냈어요.",
  SERVER_ERROR: "잠시 후 다시 시도해주세요.",
  STALE_ACTION: "이미 처리된 동작이에요.",
  TOO_MANY_PLAYERS: "인원이 너무 많아요. 쉬는 사람을 정해주세요.",
  SEAT_TAKEN_OVER: "다른 기기에서 이어하고 있어요.",
  RESUME_UNAVAILABLE: "이어받을 수 있는 자리가 없어요.",
  RATE_LIMITED: "너무 빨라요. 잠시 후 다시 시도해주세요.",
  CLIENT_OUTDATED: "새 버전이 나왔어요. 새로고침해주세요.",
};

export const RETRYABLE_ERRORS: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  "RECONNECT_FAILED",
  "SERVER_ERROR",
]);

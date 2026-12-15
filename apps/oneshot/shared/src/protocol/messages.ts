import type { ErrorCode, ErrorDetail } from "./errors";
import type { GameId, PartyRoomState } from "../schema/domain";

export type GameAction = {
  type: string;
  payload?: unknown;
  clientActionId: string;
  /** Optional: the `activeGame.actionSeq` the client was looking at when it
   * sent this. If the action fails and the game has moved on since, the server
   * answers STALE_ACTION (swallow) instead of the original error. */
  basedOnSeq?: number;
};

export type ClientToServerMessage =
  | { type: "room:updateNickname"; nickname: string }
  | { type: "room:updateProfile"; nickname?: string; avatarKey?: string; themeId?: string }
  | { type: "room:selectGame"; gameId: GameId; options?: Record<string, unknown> }
  | { type: "room:startGame" }
  | { type: "room:returnToLobby" }
  | { type: "room:close" }
  | { type: "room:kickPlayer"; playerId: string }
  // --- added ---
  // Permanent: give up my seat (≠ a dropped socket, which keeps the seat).
  | { type: "room:leave" }
  // Host (the real one, not a temporary host) hands the room to another member.
  // Lobby / results only.
  | { type: "room:transferHost"; playerId: string }
  // "Sit out the next game". Own seat by default; the host may pass playerId to
  // set someone else's. Lobby / results only.
  | { type: "room:sitOut"; sitOut: boolean; playerId?: string }
  // Host: force the current actor's turn on. Only for untimed turns
  // (turnSeconds 0, king game), after the actor was disconnected 10s or
  // unresponsive 60s — see PartyRoomState.turnWait.
  | { type: "room:skipTurn" }
  // Host: buzz the current (connected but unresponsive) actor.
  | { type: "room:nudge" }
  // 기권: give up the running game (only in phase "game", past its setup step,
  // only for games whose catalog `forfeit` is not "none"). clientActionId is
  // echoed by game:ack (accepted) or the error (refused).
  | { type: "room:forfeit"; clientActionId?: string }
  | { type: "game:action"; action: GameAction };

export type JoinResult = {
  roomId: string;
  roomCode: string;
  playerId: string;
  reconnectToken: string;
};

/** One-shot room notices (toasts). Never carry secrets. */
export type RoomNotice =
  // A disconnected seat was taken over from another device (JOIN.resume).
  | { kind: "seat_resumed"; playerId: string; nickname: string }
  // The acting host changed. `temporary` = standing in for a disconnected host.
  | {
      kind: "host_changed";
      hostPlayerId: string; // who runs the room now
      previousHostPlayerId: string | null;
      temporary: boolean;
      reason: "disconnected" | "returned" | "left" | "kicked" | "transferred";
    }
  // A member left for good (room:leave).
  | { kind: "player_left"; playerId: string; nickname: string }
  // The game stopped before anything was scored: the room is back in the lobby
  // with no results screen. reason "vote" = an end vote passed;
  // "notEnoughPlayers" = kicks / leaves left fewer seats than the game needs;
  // "forfeit" = playerId's own room:forfeit stopped it (too few seats left, or
  // a give-up with nothing scored).
  // (Absent on servers before protocol 3: read it as "vote".)
  | { kind: "game_canceled"; reason?: GameCancelReason; playerId?: string }
  // The original owner took a resumed seat back (join option reclaim: true);
  // the device that had resumed it got room:takenOver.
  | { kind: "seat_reclaimed"; playerId: string; nickname: string }
  // A seated player forfeited the running game (room:forfeit).
  | { kind: "player_forfeited"; playerId: string; nickname: string }
  // The host skipped this player's turn (room:skipTurn). Timer-driven moves
  // are not announced here — read the game's public lastAuto / lastEvent.
  | { kind: "turn_auto"; playerId: string; reason: "timeout" | "skip" };

export type GameCancelReason = "vote" | "notEnoughPlayers" | "forfeit";

export type ServerEvent =
  | { type: "room:joined"; result: JoinResult }
  | { type: "room:state"; state: PartyRoomState }
  | { type: "game:privateState"; state: unknown }
  // clientActionId is set when the error answers a specific game:action.
  // `message` is the most specific Korean text the server has (a game's own
  // reason when there is one); `detail` lets the client localize the common ones.
  | {
      type: "error";
      code: ErrorCode;
      message: string;
      retryable: boolean;
      clientActionId?: string;
      detail?: ErrorDetail;
    }
  // --- added ---
  | { type: "room:notice"; notice: RoomNotice }
  // Sent only to the nudged player (vibrate / ring).
  | { type: "room:nudge"; fromPlayerId: string }
  // Sent to a device whose seat was resumed elsewhere, right before its socket
  // closes with CLOSE_CODES.takenOver.
  | { type: "room:takenOver" }
  // Sent to the leaver right before its socket closes with CLOSE_CODES.left.
  | { type: "room:left" }
  // Only to the sender, after an accepted game:action (or room:forfeit with a
  // clientActionId), AFTER the room:state / game:privateState it caused.
  // actionSeq = activeGame.actionSeq after the action (unchanged for a
  // private-only action such as a sudoku note).
  | { type: "game:ack"; clientActionId: string; actionSeq: number };

/** WebSocket close codes the server uses (4006/4007 predate this table).
 * `outdated` is also the matchmaker error code (client.join rejects with it)
 * when the client speaks an older ROOM_PROTOCOL_VERSION than the server. */
export const CLOSE_CODES = {
  joinRejected: 4000,
  kicked: 4006,
  roomClosed: 4007,
  takenOver: 4008,
  left: 4009,
  outdated: 4010,
} as const;

/** Sent as `protocol` in the join options. The server refuses anything older
 * than this (CLOSE_CODES.outdated / CLIENT_OUTDATED → "새 버전" state).
 * 2: the client bundles the game catalog (room:state carries none).
 * 3: game:ack, room:forfeit, reclaim, game_canceled reasons. */
export const ROOM_PROTOCOL_VERSION = 3;

export const MESSAGE_CHANNEL = {
  clientToServer: "message",
  hello: "hello",
  event: "event",
} as const;

export type PlayerProfileInput = { avatarKey?: string; themeId?: string };

export type RoomTransport = {
  createRoom(input: { nickname: string } & PlayerProfileInput): Promise<JoinResult>;
  // resume: true = take over the disconnected seat that has this nickname
  // (invalidates the old device's token). See RoomSummary.resumeCandidate.
  joinByCode(
    input: { roomCode: string; nickname: string; resume?: boolean } & PlayerProfileInput,
  ): Promise<JoinResult>;
  joinByLink(
    input: { roomCode: string; nickname?: string; resume?: boolean } & PlayerProfileInput,
  ): Promise<JoinResult>;
  // reclaim: true = this token was pushed out of its seat by a resume (the
  // device got SEAT_TAKEN_OVER) and takes the seat back. Only a token issued
  // EARLIER than the seat's current one can reclaim it.
  reconnect(input: { reconnectToken: string; reclaim?: boolean }): Promise<JoinResult>;
  send(message: ClientToServerMessage): void;
  onEvent(handler: (event: ServerEvent) => void): () => void;
  leave(): Promise<void>;
};

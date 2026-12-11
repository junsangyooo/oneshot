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
  // The game was stopped by an end vote before anything was scored: the room is
  // back in the lobby with no results screen.
  | { kind: "game_canceled" }
  // The host skipped this player's turn (room:skipTurn). Timer-driven moves
  // are not announced here — read the game's public lastAuto / lastEvent.
  | { kind: "turn_auto"; playerId: string; reason: "timeout" | "skip" };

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
  | { type: "room:left" };

/** WebSocket close codes the server uses (4006/4007 predate this table). */
export const CLOSE_CODES = {
  joinRejected: 4000,
  kicked: 4006,
  roomClosed: 4007,
  takenOver: 4008,
  left: 4009,
} as const;

/** Sent as `protocol` in the join options. 2 = "I bundle the game catalog;
 * leave it out of room:state". Absent / 1 = legacy client (gets the catalog). */
export const ROOM_PROTOCOL_VERSION = 2;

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
  reconnect(input: { reconnectToken: string }): Promise<JoinResult>;
  send(message: ClientToServerMessage): void;
  onEvent(handler: (event: ServerEvent) => void): () => void;
  leave(): Promise<void>;
};

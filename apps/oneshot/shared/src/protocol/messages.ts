import type { ErrorCode, ErrorDetail } from "./errors";
import type { GameId, PartyRoomState, RoomPhase } from "../schema/domain";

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
  | { type: "room:updateProfile"; nickname?: string; avatarKey?: string; themeId?: string }
  | { type: "room:selectGame"; gameId: GameId; options?: Record<string, unknown> }
  | { type: "room:startGame" }
  // Host, results screen only: the same game again with the same options, in
  // one step (back to the lobby + start). Two-seat games with picked colours
  // swap sides. Refused with the start-block reason when it cannot start.
  | { type: "room:replay" }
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
  // The early-end vote of the running game (dice, allout, upstage, tile,
  // stopwatch, sudoku, loop): seated players only, the game says when a vote
  // may open. The tally is ActiveGameState.endVote. clientActionId as for
  // room:forfeit; a late one (the vote already resolved / opened) is
  // STALE_ACTION.
  | { type: "room:proposeEnd"; clientActionId?: string }
  | { type: "room:voteEnd"; agree: boolean; clientActionId?: string }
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
      clientActionId?: string;
      detail?: ErrorDetail;
    }
  // --- added ---
  | { type: "room:notice"; notice: RoomNotice }
  // Sent only to the nudged player (vibrate / ring).
  | { type: "room:nudge"; fromPlayerId: string }
  // Only to the sender, after an accepted game:action (or room:forfeit /
  // room:proposeEnd / room:voteEnd with a clientActionId), AFTER the
  // room:state / game:privateState it caused.
  // actionSeq = activeGame.actionSeq after the action (unchanged for a
  // private-only action such as a sudoku note).
  | { type: "game:ack"; clientActionId: string; actionSeq: number };

/** WebSocket close codes (and matchmaker refusal codes) of ours. The close
 * code is the ONE signal for a socket the server ends on purpose — no event
 * comes before it. Colyseus owns 4000 (a consented leave: the client's own
 * room.leave(), and also room.disconnect() on shutdown), 4002, 4010 (devMode
 * restart), 4201/4202 and 4210–4217 (matchmaker errors), so ours live in
 * 4100–4199 — except `outdated`, which stays 4010 for good: bundles in the
 * wild compare against it to know they must reload. */
export const CLOSE_CODES = {
  /** a join / reconnect the room refused; the close reason is the ErrorCode */
  joinRejected: 4100,
  kicked: 4101,
  /** the host closed the room */
  roomClosed: 4102,
  /** this seat now lives on another socket (resume / reclaim / second tab) */
  takenOver: 4103,
  /** room:leave (or a join with `leave: true`) went through */
  left: 4104,
  /** the server process is stopping (deploy): the seat is kept if the room
   * survives — clients go back to the seat loop */
  serverRestart: 4105,
  /** matchmaker: a room created over the WebSocket (only POST /api/rooms may) */
  createRefused: 4110,
  /** matchmaker: a join that names no room code */
  codeRequired: 4111,
  /** the client speaks an older ROOM_PROTOCOL_VERSION (also the matchmaker
   * refusal code). Never renumbered. */
  outdated: 4010,
} as const;

/** Sent as `protocol` in the join options. The server refuses anything older
 * than this (CLOSE_CODES.outdated / CLIENT_OUTDATED → "새 버전" state).
 * 2: the client bundles the game catalog (room:state carries none).
 * 3: game:ack, room:forfeit, reclaim, game_canceled reasons.
 * 4: close codes 41xx as the one end signal (no room:left / room:takenOver /
 *    ROOM_CLOSED events), room:replay, join `leave: true`, no game selected
 *    in a new room (selectedGameId null). */
export const ROOM_PROTOCOL_VERSION = 4;

export const MESSAGE_CHANNEL = {
  clientToServer: "message",
  hello: "hello",
  event: "event",
} as const;

export type PlayerProfileInput = { avatarKey?: string; themeId?: string };

/** Options of a join (colyseus `client.join("party", options)`). */
export type RoomJoinOptions = PlayerProfileInput & {
  roomCode: string;
  protocol: number;
  nickname?: string;
  /** an existing seat's token: reconnect to it */
  reconnectToken?: string;
  /** take over the disconnected seat that has `nickname` (RoomSummary.resumeCandidate) */
  resume?: boolean;
  /** with reconnectToken: a token a resume pushed out takes its seat back.
   * Only the seat's ORIGINAL token can. */
  reclaim?: boolean;
  /** with reconnectToken: give the seat up for good without coming back
   * online (a [방 나가기] made while the link was down). The socket is closed
   * with CLOSE_CODES.left; the room hears only player_left. */
  leave?: boolean;
};

/** GET /api/rooms/:code/summary — what a visitor sees before joining. */
export type RoomSummary = {
  roomCode: string;
  phase: RoomPhase;
  playerCount: number; // members, watchers included
  selectedGameId: GameId | null;
  activeGameId: GameId | null;
  hostNickname: string; // who runs the room right now (temporary host included)
  spectatorCount: number; // watching the running game (included in playerCount)
  joinsAsSpectator: boolean; // a new join now would watch until this game ends
  /** Only meaningful with ?nickname=: that name matches a DISCONNECTED seat,
   * so the join screen may offer "이어하기" (join with resume). */
  resumeCandidate: boolean;
};

/** Body of every HTTP 429 (POST /api/rooms, the preview, the matchmaker —
 * colyseus.js turns `{ code, error }` into ServerError(code, error)). */
export const RATE_LIMITED_BODY = { code: 429, error: "RATE_LIMITED" } as const;

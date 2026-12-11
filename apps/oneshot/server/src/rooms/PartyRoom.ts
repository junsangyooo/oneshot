import { randomUUID } from "node:crypto";
import type { Client } from "@colyseus/core";
import { Room, ServerError } from "@colyseus/core";
import type { ErrorCode, ErrorDetail, JoinResult, PartyRoomState, ServerEvent } from "@oneshot/shared";
import {
  CLOSE_CODES,
  ERROR_MESSAGES,
  gameCatalog,
  MESSAGE_CHANNEL,
  RETRYABLE_ERRORS,
  ROOM_PROTOCOL_VERSION,
} from "@oneshot/shared";
import { getServerConfig } from "../config/env";
import { buildErrorEvent, receiveClientMessage } from "./clientMessageGate";
import { HELLO_BURST, HELLO_RATE_PER_SECOND, MessageRateLimiter } from "./MessageRateLimiter";
import { PartyRoomCore } from "./PartyRoomCore";
import { roomRegistry, type RoomSummary } from "./RoomRegistry";

const KICK_CLOSE_CODE = CLOSE_CODES.kicked;
const ROOM_CLOSE_CODE = CLOSE_CODES.roomClosed;
// How often the room runs game deadlines (turn timers, dealing window).
const GAME_TICK_MS = 250;

type PartyRoomCreateOptions = {
  roomCode?: unknown;
  createKey?: unknown;
};

// Known only to this process. POST /api/rooms passes it to the matchmaker;
// nothing a WebSocket client sends can contain it, so a room can only come
// into being through the rate-limited HTTP route, with a server-chosen code.
const ROOM_CREATE_KEY = randomUUID();

/** The create options of a room the SERVER decided to open. */
export const serverCreateOptions = (roomCode: string): { roomCode: string; createKey: string } => ({
  roomCode,
  createKey: ROOM_CREATE_KEY,
});

const ROOM_CREATE_REFUSED = 4210;
const ROOM_CODE_REQUIRED = 4211;

type PartyRoomJoinOptions = {
  roomCode?: string;
  nickname?: string;
  avatarKey?: string;
  themeId?: string;
  reconnectToken?: string;
  /** Take over the disconnected seat that has `nickname` (JOIN.resume). */
  resume?: boolean;
  /** ROOM_PROTOCOL_VERSION the client speaks (absent = 1). */
  protocol?: unknown;
};

export const reserveAvailableRoomCode = (): string => roomRegistry().reserveCode();

export const releaseReservedRoomCode = (roomCode: string): void => {
  roomRegistry().releaseReservedCode(roomCode);
};

export const getRoomSummaryByCode = (roomCode: string, nickname?: string): RoomSummary | null =>
  roomRegistry().summary(roomCode, nickname);

export class PartyRoom extends Room {
  override maxClients = Number.MAX_SAFE_INTEGER;
  override autoDispose = false;

  private core!: PartyRoomCore;
  private roomCode = "";
  private readonly playerIdBySessionId = new Map<string, string>();
  private readonly sessionIdByPlayerId = new Map<string, string>();
  private readonly pendingJoinBySessionId = new Map<string, JoinResult>();
  private readonly rateBySessionId = new Map<string, MessageRateLimiter>();
  private readonly helloRateBySessionId = new Map<string, MessageRateLimiter>();
  // Sessions whose client bundles the game catalog (protocol >= 2): their
  // room:state goes out without it.
  private readonly leanSessionIds = new Set<string>();
  private emptyRoomTimer: NodeJS.Timeout | null = null;
  private gameTickTimer: NodeJS.Timeout | null = null;
  private closing = false;

  constructor() {
    super();
    this.hardenMessageDispatch();
  }

  /** No room code → the matchmaker would seat the caller in ANY room. */
  static override onAuth(_token: string, options: unknown): Promise<boolean> {
    const roomCode = (options as { roomCode?: unknown } | null | undefined)?.roomCode;
    if (typeof roomCode !== "string" || roomCode.trim().length === 0) {
      return Promise.reject(new ServerError(ROOM_CODE_REQUIRED, "room code required"));
    }
    return Promise.resolve(true);
  }

  /* Colyseus looks a message's channel name up in a plain object
     (`onMessageHandlers[type]`): a client naming its channel "__proto__",
     "constructor" or "toString" gets Object.prototype's member back, calling
     its missing `.callback` throws inside the WebSocket listener, and an
     uncaught exception there used to end the process. Two layers:
     1. the handler map has no prototype, so only registered channels resolve;
     2. nothing thrown while dispatching a client frame escapes the listener. */
  private hardenMessageDispatch(): void {
    const internals = this as unknown as {
      onMessageHandlers: Record<string, unknown>;
      _onMessage: (client: Client, buffer: unknown) => void;
    };
    Object.setPrototypeOf(internals.onMessageHandlers, null);
    const dispatch = internals._onMessage;
    internals._onMessage = (client, buffer) => {
      try {
        dispatch.call(this, client, buffer);
      } catch (error) {
        console.error("[party-room] dropped a frame that failed to dispatch", error);
      }
    };
  }

  override async onCreate(options: PartyRoomCreateOptions): Promise<void> {
    // Only a room the server itself opened (POST /api/rooms) may exist: the
    // code must be the one it just reserved, vouched for by the process key.
    const requestedCode = typeof options?.roomCode === "string" ? options.roomCode.toUpperCase() : "";
    if (options?.createKey !== ROOM_CREATE_KEY || !roomRegistry().isReserved(requestedCode)) {
      throw new ServerError(ROOM_CREATE_REFUSED, "rooms are created with POST /api/rooms");
    }
    this.roomCode = requestedCode;
    this.core = new PartyRoomCore({
      roomId: this.roomId,
      roomCode: this.roomCode,
      sessionSecret: getServerConfig().SESSION_SECRET,
    });
    this.core.setCallbacks({
      broadcastRoomState: (state) => {
        this.broadcastState(state);
      },
      sendPrivateState: (playerId, state) => {
        const client = this.clientForPlayer(playerId);
        client?.send(MESSAGE_CHANNEL.event, { type: "game:privateState", state } satisfies ServerEvent);
      },
      sendError: (playerId, code, devMessage, clientActionId, detail) => {
        this.sendErrorToClient(this.clientForPlayer(playerId), code, devMessage, clientActionId, detail);
      },
      broadcastNotice: (notice) => {
        this.broadcast(MESSAGE_CHANNEL.event, { type: "room:notice", notice } satisfies ServerEvent);
      },
      sendNudge: (playerId, fromPlayerId) => {
        this.clientForPlayer(playerId)?.send(MESSAGE_CHANNEL.event, {
          type: "room:nudge",
          fromPlayerId,
        } satisfies ServerEvent);
      },
      dropConnection: (playerId, reason) => {
        // Unbind FIRST so the socket's onLeave is not mistaken for a drop.
        const client = this.clientForPlayer(playerId);
        this.unbindPlayer(playerId);
        if (!client) {
          return;
        }
        if (reason === "taken_over") {
          client.send(MESSAGE_CHANNEL.event, { type: "room:takenOver" } satisfies ServerEvent);
          this.sendErrorToClient(client, "SEAT_TAKEN_OVER", "다른 기기에서 이어하고 있습니다.");
          void client.leave(CLOSE_CODES.takenOver);
        } else {
          client.send(MESSAGE_CHANNEL.event, { type: "room:left" } satisfies ServerEvent);
          void client.leave(CLOSE_CODES.left);
        }
      },
      kickPlayer: (playerId) => {
        const client = this.clientForPlayer(playerId);
        if (client) {
          void client.leave(KICK_CLOSE_CODE);
        }
        this.unbindPlayer(playerId);
      },
      closeRoom: () => {
        this.closeRoom();
      },
    });

    await this.setMetadata({ roomCode: this.roomCode });
    roomRegistry().register(this.roomCode, { summary: (nickname) => this.core.toSummary(nickname) });
    // Server-authoritative game clock: turn timers fire even when every
    // client is asleep or gone.
    this.gameTickTimer = setInterval(() => {
      if (this.closing) {
        return;
      }
      try {
        this.core.tick();
      } catch (error) {
        // A game bug must not take the whole server down with it.
        console.error("[party-room] game tick failed", error);
      }
    }, GAME_TICK_MS);

    // hello = "send me the snapshot". Every reply serializes the whole room, so
    // it has its own small budget: a flood of hellos must not slow other rooms.
    this.onMessage(MESSAGE_CHANNEL.hello, (client) => {
      try {
        const now = Date.now();
        let limiter = this.helloRateBySessionId.get(client.sessionId);
        if (!limiter) {
          limiter = new MessageRateLimiter(now, HELLO_RATE_PER_SECOND, HELLO_BURST);
          this.helloRateBySessionId.set(client.sessionId, limiter);
        }
        if (limiter.take(now) !== "allow") {
          return;
        }
        this.sendInitialSnapshot(client);
      } catch (error) {
        console.error("[party-room] hello failed", error);
      }
    });
    // `raw` is whatever the socket sent — it is validated in the gate, which
    // also never lets a handler error escape into the WebSocket listener.
    this.onMessage(MESSAGE_CHANNEL.clientToServer, (client, raw: unknown) => {
      const playerId = this.playerIdBySessionId.get(client.sessionId);
      if (!playerId) {
        return;
      }
      const now = Date.now();
      let limiter = this.rateBySessionId.get(client.sessionId);
      if (!limiter) {
        limiter = new MessageRateLimiter(now);
        this.rateBySessionId.set(client.sessionId, limiter);
      }
      receiveClientMessage({
        raw,
        now,
        limiter,
        handle: (message) => {
          this.core.handleMessage(playerId, message);
        },
        reply: (code, devMessage, clientActionId) => {
          this.sendErrorToClient(client, code, devMessage, clientActionId);
        },
      });
    });
    // Any other message type is not part of the protocol: ignore it.
    this.onMessage("*", () => {});
    this.scheduleEmptyRoomCleanup();
  }

  override onJoin(client: Client, rawOptions: PartyRoomJoinOptions | null | undefined): void {
    // Join options come straight off the wire too.
    const options: PartyRoomJoinOptions =
      typeof rawOptions === "object" && rawOptions !== null ? rawOptions : {};
    const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
    // The matchmaker only filters by roomCode when one is given (and joinById
    // skips the filter): whoever is here must have named THIS room.
    if (text(options.roomCode)?.toUpperCase() !== this.roomCode) {
      this.sendErrorToClient(client, "ROOM_NOT_FOUND", "방 코드 불일치");
      void client.leave(CLOSE_CODES.joinRejected);
      return;
    }
    this.cancelEmptyRoomTimer();
    if (typeof options.protocol === "number" && options.protocol >= ROOM_PROTOCOL_VERSION) {
      this.leanSessionIds.add(client.sessionId);
    }
    const reconnectToken = text(options.reconnectToken);
    const outcome = reconnectToken
      ? this.core.reconnect({ reconnectToken })
      : this.core.join({
          nickname: text(options.nickname),
          avatarKey: text(options.avatarKey),
          themeId: text(options.themeId),
          resume: options.resume === true,
        });

    if (!outcome.ok) {
      this.leanSessionIds.delete(client.sessionId);
      this.sendErrorToClient(client, outcome.code, outcome.message);
      // A device whose seat was resumed elsewhere must be able to tell that
      // apart from an ordinary failed reconnect, even though the join itself
      // is refused: it gets its own close code.
      void client.leave(
        outcome.code === "SEAT_TAKEN_OVER" ? CLOSE_CODES.takenOver : CLOSE_CODES.joinRejected,
      );
      return;
    }

    this.bindPlayer(client.sessionId, outcome.result.playerId);
    this.pendingJoinBySessionId.set(client.sessionId, outcome.result);
  }

  override onLeave(client: Client, _consented: boolean): void {
    const playerId = this.playerIdBySessionId.get(client.sessionId);
    this.playerIdBySessionId.delete(client.sessionId);
    this.pendingJoinBySessionId.delete(client.sessionId);
    this.rateBySessionId.delete(client.sessionId);
    this.helloRateBySessionId.delete(client.sessionId);
    this.leanSessionIds.delete(client.sessionId);
    if (!playerId) {
      return;
    }

    if (this.closing) {
      this.sessionIdByPlayerId.delete(playerId);
      return;
    }

    if (this.sessionIdByPlayerId.get(playerId) === client.sessionId) {
      this.sessionIdByPlayerId.delete(playerId);
      this.core.markReconnecting(playerId);
    }

    if (!this.core.hasOnlinePlayers()) {
      this.scheduleEmptyRoomCleanup();
    }
  }

  override onDispose(): void {
    roomRegistry().unregister(this.roomCode);
    this.cancelEmptyRoomTimer();
    if (this.gameTickTimer) {
      clearInterval(this.gameTickTimer);
      this.gameTickTimer = null;
    }
  }

  private bindPlayer(sessionId: string, playerId: string): void {
    const previousSessionId = this.sessionIdByPlayerId.get(playerId);
    if (previousSessionId) {
      this.playerIdBySessionId.delete(previousSessionId);
    }
    this.playerIdBySessionId.set(sessionId, playerId);
    this.sessionIdByPlayerId.set(playerId, sessionId);
  }

  private unbindPlayer(playerId: string): void {
    const sessionId = this.sessionIdByPlayerId.get(playerId);
    if (!sessionId) {
      return;
    }
    this.sessionIdByPlayerId.delete(playerId);
    this.playerIdBySessionId.delete(sessionId);
    this.pendingJoinBySessionId.delete(sessionId);
  }

  private clientForPlayer(playerId: string): Client | undefined {
    const sessionId = this.sessionIdByPlayerId.get(playerId);
    return sessionId ? this.clients.find((client) => client.sessionId === sessionId) : undefined;
  }

  private sendInitialSnapshot(client: Client): void {
    const pendingJoin = this.pendingJoinBySessionId.get(client.sessionId);
    if (pendingJoin) {
      client.send(MESSAGE_CHANNEL.event, {
        type: "room:joined",
        result: pendingJoin,
      } satisfies ServerEvent);
      this.pendingJoinBySessionId.delete(client.sessionId);
    }

    client.send(MESSAGE_CHANNEL.event, {
      type: "room:state",
      state: this.stateFor(client, this.core.toState()),
    } satisfies ServerEvent);

    const playerId = this.playerIdBySessionId.get(client.sessionId);
    const privateState = playerId ? this.core.getPrivateStateFor(playerId) : undefined;
    if (privateState !== undefined) {
      client.send(MESSAGE_CHANNEL.event, {
        type: "game:privateState",
        state: privateState,
      } satisfies ServerEvent);
    }
  }

  /** Legacy clients (no `protocol` in their join options) still read the game
   * catalog off every room:state; everyone else has it in their bundle. */
  private stateFor(client: Client, state: PartyRoomState): PartyRoomState {
    return this.leanSessionIds.has(client.sessionId) ? state : { ...state, catalog: gameCatalog };
  }

  private broadcastState(state: PartyRoomState): void {
    const legacy = this.clients.filter((client) => !this.leanSessionIds.has(client.sessionId));
    // One encode for everyone on the current protocol…
    this.broadcast(MESSAGE_CHANNEL.event, { type: "room:state", state } satisfies ServerEvent, {
      except: legacy,
    });
    // …and the catalog only for clients that predate it.
    for (const client of legacy) {
      client.send(MESSAGE_CHANNEL.event, {
        type: "room:state",
        state: this.stateFor(client, state),
      } satisfies ServerEvent);
    }
  }

  private sendErrorToClient(
    client: Client | undefined,
    code: ErrorCode,
    devMessage: string,
    clientActionId?: string,
    detail?: ErrorDetail,
  ): void {
    if (!client) {
      return;
    }
    client.send(MESSAGE_CHANNEL.event, buildErrorEvent(code, devMessage, clientActionId, detail));
  }

  private closeRoom(): void {
    this.closing = true;
    this.cancelEmptyRoomTimer();
    this.broadcast(MESSAGE_CHANNEL.event, {
      type: "error",
      code: "ROOM_CLOSED",
      message: ERROR_MESSAGES.ROOM_CLOSED,
      retryable: RETRYABLE_ERRORS.has("ROOM_CLOSED"),
    } satisfies ServerEvent);
    for (const client of this.clients) {
      void client.leave(ROOM_CLOSE_CODE);
    }
    void this.disconnect();
  }

  private scheduleEmptyRoomCleanup(): void {
    this.cancelEmptyRoomTimer();
    const ttlMs = getServerConfig().EMPTY_ROOM_TTL_SECONDS * 1000;
    this.emptyRoomTimer = setTimeout(() => {
      if (!this.core.hasOnlinePlayers()) {
        void this.disconnect();
      }
    }, ttlMs);
  }

  private cancelEmptyRoomTimer(): void {
    if (this.emptyRoomTimer) {
      clearTimeout(this.emptyRoomTimer);
      this.emptyRoomTimer = null;
    }
  }
}

import { randomUUID } from "node:crypto";
import type { Client } from "@colyseus/core";
import { Room, ServerError } from "@colyseus/core";
import type { ErrorCode, ErrorDetail, JoinResult, PartyRoomState, RoomSummary, ServerEvent } from "@oneshot/shared";
import { CLOSE_CODES, MESSAGE_CHANNEL, ROOM_PROTOCOL_VERSION } from "@oneshot/shared";
import { getServerConfig } from "../config/env";
import { buildErrorEvent, receiveClientMessage } from "./clientMessageGate";
import { HELLO_BURST, HELLO_RATE_PER_SECOND, MessageRateLimiter } from "./MessageRateLimiter";
import { PartyRoomCore } from "./PartyRoomCore";
import { roomRegistry } from "./RoomRegistry";

// How often the room runs game deadlines (turn timers, dealing window) and
// flushes the held host notice / coalesced watch boards. Runs in every phase.
const GAME_TICK_MS = 250;
/** A room nobody ever got into (POST /api/rooms, then the tab was closed or
 * the join failed) closes after this long. A room that had people waits
 * EMPTY_ROOM_TTL_SECONDS for them to come back. */
export const NEVER_JOINED_ROOM_TTL_MS = 60_000;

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

type PartyRoomJoinOptions = {
  roomCode?: string;
  nickname?: string;
  avatarKey?: string;
  themeId?: string;
  reconnectToken?: string;
  /** Take over the disconnected seat that has `nickname` (JOIN.resume). */
  resume?: boolean;
  /** With reconnectToken: take back a seat this token was resumed away from. */
  reclaim?: boolean;
  /** With reconnectToken: give the seat up for good (RoomJoinOptions.leave). */
  leave?: boolean;
  /** ROOM_PROTOCOL_VERSION the client speaks (absent = 1). */
  protocol?: unknown;
};

/** The client speaks the current protocol (older ones must reload first). */
const speaksCurrentProtocol = (options: unknown): boolean => {
  const protocol = (options as { protocol?: unknown } | null | undefined)?.protocol;
  return typeof protocol === "number" && protocol >= ROOM_PROTOCOL_VERSION;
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
  private emptyRoomTimer: NodeJS.Timeout | null = null;
  private gameTickTimer: NodeJS.Timeout | null = null;
  private closing = false;
  /** someone has been seated here at least once (empty-room TTL) */
  private everJoined = false;

  constructor() {
    super();
    this.hardenMessageDispatch();
  }

  /** No room code → the matchmaker would seat the caller in ANY room.
   * An older client protocol is refused before a seat is even reserved:
   * client.join rejects with code CLOSE_CODES.outdated ("CLIENT_OUTDATED"). */
  static override onAuth(_token: string, options: unknown): Promise<boolean> {
    const roomCode = (options as { roomCode?: unknown } | null | undefined)?.roomCode;
    if (typeof roomCode !== "string" || roomCode.trim().length === 0) {
      return Promise.reject(new ServerError(CLOSE_CODES.codeRequired, "room code required"));
    }
    if (!speaksCurrentProtocol(options)) {
      return Promise.reject(new ServerError(CLOSE_CODES.outdated, "CLIENT_OUTDATED"));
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
      throw new ServerError(CLOSE_CODES.createRefused, "rooms are created with POST /api/rooms");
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
      sendAck: (playerId, clientActionId, actionSeq) => {
        this.clientForPlayer(playerId)?.send(MESSAGE_CHANNEL.event, {
          type: "game:ack",
          clientActionId,
          actionSeq,
        } satisfies ServerEvent);
      },
      sendNudge: (playerId, fromPlayerId) => {
        this.clientForPlayer(playerId)?.send(MESSAGE_CHANNEL.event, {
          type: "room:nudge",
          fromPlayerId,
        } satisfies ServerEvent);
      },
      // The close code is the one signal of an ending the server chose: no
      // event goes before it (CLOSE_CODES).
      dropConnection: (playerId, reason) => {
        // Unbind FIRST so the socket's onLeave is not mistaken for a drop.
        const client = this.clientForPlayer(playerId);
        this.unbindPlayer(playerId);
        void client?.leave(reason === "taken_over" ? CLOSE_CODES.takenOver : CLOSE_CODES.left);
      },
      kickPlayer: (playerId) => {
        const client = this.clientForPlayer(playerId);
        this.unbindPlayer(playerId);
        void client?.leave(CLOSE_CODES.kicked);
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
    // A refused join never gets an event (its handshake is still open): the
    // close code and the ErrorCode as its reason are the whole answer.
    if (text(options.roomCode)?.toUpperCase() !== this.roomCode) {
      void client.leave(CLOSE_CODES.joinRejected, "ROOM_NOT_FOUND");
      return;
    }
    // (onAuth already refused it; a direct joinById must not slip past)
    if (!speaksCurrentProtocol(options)) {
      void client.leave(CLOSE_CODES.outdated, "CLIENT_OUTDATED");
      return;
    }
    const reconnectToken = text(options.reconnectToken);
    if (reconnectToken && options.leave === true) {
      // [방 나가기] while the link was down: give the seat up, never sit down.
      const left = this.core.leaveWithToken(reconnectToken);
      void client.leave(
        left.ok ? CLOSE_CODES.left : left.code === "SEAT_TAKEN_OVER" ? CLOSE_CODES.takenOver : CLOSE_CODES.joinRejected,
        left.ok ? undefined : left.code,
      );
      return;
    }
    const outcome = reconnectToken
      ? this.core.reconnect({ reconnectToken, reclaim: options.reclaim === true })
      : this.core.join({
          nickname: text(options.nickname),
          avatarKey: text(options.avatarKey),
          themeId: text(options.themeId),
          resume: options.resume === true,
        });

    if (!outcome.ok) {
      // A device whose seat was resumed elsewhere must be able to tell that
      // apart from an ordinary failed reconnect: it gets its own close code.
      // Every other refusal names its ErrorCode as the close reason (ROOM_FULL
      // vs a bad nickname both close with joinRejected).
      void client.leave(
        outcome.code === "SEAT_TAKEN_OVER" ? CLOSE_CODES.takenOver : CLOSE_CODES.joinRejected,
        outcome.code,
      );
      return;
    }

    // Only a join that got in keeps the room alive: a refused one must leave
    // the empty-room timer running, or the room (and its 250 ms tick) would
    // outlive everyone forever (B1).
    this.everJoined = true;
    this.cancelEmptyRoomTimer();
    this.bindPlayer(client.sessionId, outcome.result.playerId);
    this.pendingJoinBySessionId.set(client.sessionId, outcome.result);
  }

  override onLeave(client: Client, _consented: boolean): void {
    const playerId = this.playerIdBySessionId.get(client.sessionId);
    this.playerIdBySessionId.delete(client.sessionId);
    this.pendingJoinBySessionId.delete(client.sessionId);
    this.rateBySessionId.delete(client.sessionId);
    this.helloRateBySessionId.delete(client.sessionId);
    if (!playerId) {
      // a refused join leaving: nobody may be left at all
      if (!this.closing && !this.core.hasOnlinePlayers() && !this.emptyRoomTimer) {
        this.scheduleEmptyRoomCleanup();
      }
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

  /** The process is stopping (deploy, docker stop). Every socket is closed
   * with serverRestart — never Colyseus' default 4000, which clients cannot
   * tell from their own leave. Nobody is marked disconnected and nothing is
   * broadcast: the room is going away with the process. */
  override onBeforeShutdown(): void {
    this.closing = true;
    this.cancelEmptyRoomTimer();
    this.stopTick();
    void this.disconnect(CLOSE_CODES.serverRestart);
  }

  override onDispose(): void {
    roomRegistry().unregister(this.roomCode);
    this.cancelEmptyRoomTimer();
    this.stopTick();
  }

  private stopTick(): void {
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
      state: this.core.toState(),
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

  private broadcastState(state: PartyRoomState): void {
    // One encode for everyone (every client bundles the catalog since protocol 2).
    this.broadcast(MESSAGE_CHANNEL.event, { type: "room:state", state } satisfies ServerEvent);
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
    void this.disconnect(CLOSE_CODES.roomClosed);
  }

  private scheduleEmptyRoomCleanup(): void {
    this.cancelEmptyRoomTimer();
    const ttlMs = this.everJoined ? getServerConfig().EMPTY_ROOM_TTL_SECONDS * 1000 : NEVER_JOINED_ROOM_TTL_MS;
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

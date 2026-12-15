import { Client } from "colyseus.js";
import type { Room } from "colyseus.js";
import type {
  ErrorCode,
  ClientToServerMessage,
  JoinResult,
  RoomTransport,
  ServerEvent,
} from "@oneshot/shared";
import {
  CLOSE_CODES,
  MESSAGE_CHANNEL,
  readRoomCodeFromReconnectToken,
  ROOM_PROTOCOL_VERSION,
} from "@oneshot/shared";
import { clientConfig } from "../config/env";

type EventHandler = (event: ServerEvent) => void;

/** The server refused the join / reconnect and closed the socket. It already
    said why with an error event, so callers only need to stop waiting. */
export class JoinRefusedError extends Error {
  constructor() {
    super("join refused");
    this.name = "JoinRefusedError";
  }
}

const KICK_CLOSE_CODE = 4006;
const ROOM_CLOSE_CODE = 4007;

/* Close codes that end a join for good: the server refused it on purpose and
   said why. Every other close before the join completes is retried. */
const FINAL_CLOSE_CODES: ReadonlySet<number> = new Set<number>([
  CLOSE_CODES.joinRejected,
  CLOSE_CODES.takenOver,
  CLOSE_CODES.outdated,
  CLOSE_CODES.kicked,
  CLOSE_CODES.roomClosed,
  CLOSE_CODES.left,
]);

/* Refusal codes the server may put in the close reason of a refused join. */
const NAMED_REFUSALS: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  "ROOM_FULL",
  "ROOM_NOT_FOUND",
  "INVALID_NICKNAME",
  "RESUME_UNAVAILABLE",
  "RECONNECT_FAILED",
]);

export class ColyseusRoomTransport implements RoomTransport {
  private readonly client = new Client(clientConfig.wsUrl);
  private room: Room | null = null;
  private readonly handlers = new Set<EventHandler>();
  private readonly joinResolvers = new Set<(result: JoinResult) => void>();
  private readonly joinRejecters = new Set<(error: Error) => void>();
  private lastJoinResult: JoinResult | null = null;
  private readonly dropHandlers = new Set<() => void>();

  /** The socket closed without us asking and without a kick / room close.
      While someone listens, that is reported here instead of as an error
      event, so the store can try to get the seat back. */
  onDrop(handler: () => void): () => void {
    this.dropHandlers.add(handler);
    return () => {
      this.dropHandlers.delete(handler);
    };
  }

  async createRoom(input: { nickname: string; avatarKey?: string; themeId?: string }): Promise<JoinResult> {
    const response = await fetch(`${clientConfig.apiUrl}/api/rooms`, { method: "POST" });
    if (response.status === 429) {
      throw Object.assign(new Error("RATE_LIMITED"), { code: 429 });
    }
    if (!response.ok) {
      throw new Error("방을 만들 수 없습니다.");
    }
    const createdRoom = (await response.json()) as { roomCode?: unknown };
    if (typeof createdRoom.roomCode !== "string") {
      throw new Error("방 코드를 받지 못했습니다.");
    }
    return this.joinByCode({ ...input, roomCode: createdRoom.roomCode });
  }

  async joinByCode(input: {
    roomCode: string;
    nickname: string;
    avatarKey?: string;
    themeId?: string;
    /** Take over the disconnected seat with this nickname (JOIN.resume). */
    resume?: boolean;
  }): Promise<JoinResult> {
    const room = await this.joinOrExplain(
      {
        roomCode: input.roomCode.toUpperCase(),
        nickname: input.nickname,
        avatarKey: input.avatarKey,
        themeId: input.themeId,
        ...(input.resume ? { resume: true } : {}),
      },
      input.resume ? "RESUME_UNAVAILABLE" : "INVALID_NICKNAME",
    );
    return this.bindAndWaitForJoin(room);
  }

  async joinByLink(input: {
    roomCode: string;
    nickname?: string;
    avatarKey?: string;
    themeId?: string;
    resume?: boolean;
  }): Promise<JoinResult> {
    return this.joinByCode({ ...input, nickname: input.nickname ?? "Guest" });
  }

  async reconnect(input: { reconnectToken: string; reclaim?: boolean }): Promise<JoinResult> {
    const roomCode = readRoomCodeFromReconnectToken(input.reconnectToken);
    if (!roomCode) {
      throw new Error("Reconnect token is invalid");
    }
    const room = await this.joinOrExplain(
      { roomCode, reconnectToken: input.reconnectToken, ...(input.reclaim ? { reclaim: true } : {}) },
      "RECONNECT_FAILED",
    );
    return this.bindAndWaitForJoin(room);
  }

  /* A join the room refuses in onJoin is closed before the handshake ends, so
     the server's error event never reaches us — only the close code does
     (colyseus rejects the join with it). Turn that code back into the error
     event the store expects; `refusedAs` is what a plain refusal (4000) means
     for this kind of join. */
  private async joinOrExplain(options: Record<string, unknown>, refusedAs: ErrorCode): Promise<Room> {
    try {
      // protocol 3: the catalog ships in the bundle (the server leaves it out
      // of every room:state); game:ack, room:forfeit, reclaim.
      return await this.client.join("party", { ...options, protocol: ROOM_PROTOCOL_VERSION });
    } catch (error) {
      const closeCode = (error as { code?: unknown } | null)?.code;
      // the server names the refusal as the close reason (ROOM_FULL …)
      const reason = (error as { message?: unknown } | null)?.message;
      const named = typeof reason === "string" && NAMED_REFUSALS.has(reason as ErrorCode) ? (reason as ErrorCode) : null;
      const code: ErrorCode | null =
        closeCode === CLOSE_CODES.takenOver
          ? "SEAT_TAKEN_OVER"
          : closeCode === CLOSE_CODES.outdated
            ? "CLIENT_OUTDATED"
            : closeCode === CLOSE_CODES.joinRejected
              ? (named ?? refusedAs)
              : null;
      if (!code) throw error;
      for (const handler of this.handlers) {
        handler({ type: "error", code, message: "", retryable: false });
      }
      throw new JoinRefusedError();
    }
  }

  send(message: ClientToServerMessage): void {
    if (!this.room) {
      throw new Error("Room is not connected");
    }
    this.room.send(MESSAGE_CHANNEL.clientToServer, message);
  }

  onEvent(handler: EventHandler): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  async leave(): Promise<void> {
    await this.room?.leave();
    this.room = null;
    this.lastJoinResult = null;
  }

  private bindAndWaitForJoin(room: Room): Promise<JoinResult> {
    this.room = room;
    this.lastJoinResult = null;
    // A transport that joins again replaces its room. Whatever the replaced
    // socket still says (the server closes it as "taken over" when the same
    // token comes back on a new socket) is not about the current seat.
    const current = () => this.room === room;
    room.onMessage(MESSAGE_CHANNEL.event, (event: ServerEvent) => {
      if (!current()) return;
      if (event.type === "room:joined") {
        this.lastJoinResult = event.result;
        for (const resolve of this.joinResolvers) {
          resolve(event.result);
        }
        this.joinResolvers.clear();
        this.joinRejecters.clear();
      }
      for (const handler of this.handlers) {
        handler(event);
      }
    });
    room.onLeave((code: number) => {
      if (!current()) return;
      // 1000 = normal close (our own consented leave); we unsubscribe before
      // leaving, so only involuntary leaves (kick / server drop) reach here.
      // closed before the join was confirmed: whoever awaits it must not hang.
      // Only a refusal the server meant is final; anything else (1006 from a
      // network blip, a server restart) is worth another try (D2).
      if (!this.lastJoinResult && this.joinRejecters.size > 0) {
        const final = FINAL_CLOSE_CODES.has(code);
        for (const reject of this.joinRejecters) reject(final ? new JoinRefusedError() : new Error(`closed before join (${code})`));
        this.joinRejecters.clear();
        this.joinResolvers.clear();
        return;
      }
      if (code === 1000) return;
      // The server closed this socket on purpose and already said why with an
      // event (room:left after our own room:leave; room:takenOver + a
      // SEAT_TAKEN_OVER error when the seat was resumed on another device).
      // Neither is a drop: do not try to win the seat back.
      if (code === CLOSE_CODES.left || code === CLOSE_CODES.takenOver) return;
      // A refused join (bad nickname, dead token, no resume seat) was also
      // explained by an error event; there is no seat to win back.
      if (code === CLOSE_CODES.joinRejected) return;
      if (code !== KICK_CLOSE_CODE && code !== ROOM_CLOSE_CODE && this.dropHandlers.size > 0) {
        for (const handler of this.dropHandlers) handler();
        return;
      }
      const event = leaveEventForCode(code);
      for (const handler of this.handlers) {
        handler(event);
      }
    });

    room.send(MESSAGE_CHANNEL.hello);

    return new Promise<JoinResult>((resolve, reject) => {
      if (this.lastJoinResult) {
        resolve(this.lastJoinResult);
        return;
      }
      this.joinResolvers.add(resolve);
      this.joinRejecters.add(reject);
    });
  }
}

const leaveEventForCode = (code: number): ServerEvent => {
  const mapped: { code: ErrorCode; message: string; retryable: boolean } =
    code === KICK_CLOSE_CODE
      ? { code: "KICKED", message: "방장이 내보냈어요.", retryable: false }
      : code === ROOM_CLOSE_CODE
        ? { code: "ROOM_CLOSED", message: "방장이 방을 닫았어요.", retryable: false }
        : { code: "SERVER_ERROR", message: "서버와의 연결이 끊겼어요.", retryable: true };

  return {
    type: "error",
    code: mapped.code,
    message: mapped.message,
    retryable: mapped.retryable,
  };
};

import { Client } from "colyseus.js";
import type { Room } from "colyseus.js";
import type { ClientToServerMessage, ErrorCode, JoinResult, RoomJoinOptions, ServerEvent } from "@oneshot/shared";
import { CLOSE_CODES, MESSAGE_CHANNEL, ROOM_PROTOCOL_VERSION } from "@oneshot/shared";
import { clientConfig } from "../config/env";
import { endForCloseCode, refusalFor } from "./closeCodes";
import type { RoomEnd } from "./closeCodes";

/** a link that delivered anything this recently needs no hello to prove it lives */
const PROBE_FRESH_MS = 3000;

/** The room refused the join on purpose (bad name, full, dead token, taken
    over, outdated…). `code` says why; there is nothing to retry. */
export class JoinRefusedError extends Error {
  constructor(readonly code: ErrorCode) {
    super(`join refused: ${code}`);
    this.name = "JoinRefusedError";
  }
}

/** One step of a join took too long and was cut off — nothing of it can
    still land: the request was aborted / the socket closed. */
export class AttemptTimeoutError extends Error {
  constructor(step: "reserve" | "connect") {
    super(`join timed out (${step})`);
    this.name = "AttemptTimeoutError";
  }
}

/* colyseus.js has no timeout or abort on client.join(): a hung matchmake
   request kept the reconnect banner up forever, and a late attempt carrying
   the seat's token could take the seat from a newer socket. So the join is
   done in its two steps here, each with its own limit:
   1. reserve: the matchmake HTTP request, with an XHR timeout (aborted
      client-side — a seat it may have reserved expires unused, no socket
      ever comes for it);
   2. connect: the WebSocket, closed by us when the room has not said
      room:joined in time.
   Either way the attempt is over for good when the promise settles. */
const RESERVE_TIMEOUT_MS = 8000;
const CONNECT_TIMEOUT_MS = 8000;

type SeatReservation = Parameters<Client["consumeSeatReservation"]>[0];

/* The colyseus Client, but it hands over the Room it is about to connect
   (consumeSeatReservation only resolves once the socket has joined). */
class TrackingClient extends Client {
  onRoom: ((room: Room) => void) | null = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected override createRoom<T>(roomName: string, rootSchema?: any): Room<T> {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    const room = super.createRoom<T>(roomName, rootSchema);
    this.onRoom?.(room as Room);
    return room;
  }
}

export type TransportHandlers = {
  /** room:joined arrived: the seat is ours (called before any later event). */
  onJoined: (result: JoinResult) => void;
  onEvent: (event: ServerEvent) => void;
  /** The joined socket closed without our asking. */
  onEnd: (end: RoomEnd) => void;
};

/* One socket into one room. A transport is used for ONE join; reconnecting
   makes a new one. */
export class ColyseusRoomTransport {
  private readonly client = new TrackingClient(clientConfig.wsUrl);
  private room: Room | null = null;
  private joined = false;
  /** set by leave(): closes from here on are our own doing (Colyseus closes
      a consented leave with 4000, which says nothing else) */
  private leaving = false;
  private lastEventAt = 0;

  constructor(private readonly handlers: TransportHandlers) {}

  /** POST /api/rooms, then join the new room by its code. */
  static async createRoomCode(): Promise<string> {
    const response = await fetch(`${clientConfig.apiUrl}/api/rooms`, { method: "POST" });
    if (response.status === 429) {
      throw Object.assign(new Error("RATE_LIMITED"), { code: 429 });
    }
    if (!response.ok) {
      throw new Error(`create failed (${response.status})`);
    }
    const created = (await response.json()) as { roomCode?: unknown };
    if (typeof created.roomCode !== "string") {
      throw new Error("create: no room code");
    }
    return created.roomCode;
  }

  /** Joins and resolves once the room says room:joined. Rejects with
      JoinRefusedError (the room's verdict), AttemptTimeoutError, or the
      network / matchmaker error (429 → code 429, a vanished room → "no rooms
      found"). `refusedAs` names a bare refusal (no reason) for this kind of join. */
  async join(options: Omit<RoomJoinOptions, "protocol">, refusedAs: ErrorCode): Promise<JoinResult> {
    const body: RoomJoinOptions = { ...options, roomCode: options.roomCode.toUpperCase(), protocol: ROOM_PROTOCOL_VERSION };
    let reservation: SeatReservation & { error?: string; code?: number };
    try {
      const response = await this.client.http.post("matchmake/join/party", {
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify(body),
        timeout: RESERVE_TIMEOUT_MS,
      });
      reservation = response.data as typeof reservation;
    } catch (error) {
      if ((error as { timeout?: unknown } | null)?.timeout === true) throw new AttemptTimeoutError("reserve");
      throw error;
    }
    if (reservation.error) {
      // the matchmaker's refusal: protocol (4010), no such room, …
      const refused = refusalFor(reservation.code ?? 0, reservation.error, refusedAs);
      if (refused) throw new JoinRefusedError(refused);
      throw Object.assign(new Error(reservation.error), { code: reservation.code });
    }
    return this.connect(reservation, refusedAs);
  }

  private connect(reservation: SeatReservation, refusedAs: ErrorCode): Promise<JoinResult> {
    return new Promise<JoinResult>((resolve, reject) => {
      let settled = false;
      const settle = (outcome: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        outcome();
      };
      const timer = setTimeout(() => {
        settle(() => reject(new AttemptTimeoutError("connect")));
        this.closeSocket();
      }, CONNECT_TIMEOUT_MS);

      this.client.onRoom = (room) => {
        this.room = room;
        this.client.onRoom = null;
        room.onMessage(MESSAGE_CHANNEL.event, (event: ServerEvent) => {
          this.lastEventAt = Date.now();
          if (event.type === "room:joined") {
            if (settled) return; // cut off already: closing
            this.joined = true;
            this.handlers.onJoined(event.result);
            settle(() => resolve(event.result));
            return;
          }
          if (this.joined) this.handlers.onEvent(event);
        });
        room.onLeave((code: number) => {
          if (!settled) {
            // closed after the handshake, before room:joined
            const refused = refusalFor(code, undefined, refusedAs);
            settle(() =>
              reject(refused ? new JoinRefusedError(refused) : Object.assign(new Error(`closed before join (${code})`), { code })),
            );
            return;
          }
          if (!this.joined || this.leaving) return;
          this.joined = false;
          this.handlers.onEnd(endForCloseCode(code));
        });
      };

      this.client
        .consumeSeatReservation(reservation)
        .then((room) => {
          if (settled) {
            // cut off while the socket was opening: it must not keep the seat
            void room.leave().catch(() => undefined);
            return;
          }
          room.send(MESSAGE_CHANNEL.hello);
        })
        .catch((error: unknown) => {
          // closed during the handshake: a refused join closes here with its
          // code and the ErrorCode as the reason
          const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
          const refused = refusalFor(typeof code === "number" ? code : 0, typeof message === "string" ? message : undefined, refusedAs);
          settle(() => reject(refused ? new JoinRefusedError(refused) : error instanceof Error ? error : new Error(String(message ?? code))));
        });
    });
  }

  send(message: ClientToServerMessage): void {
    if (!this.room || !this.joined) {
      throw new Error("Room is not connected");
    }
    this.room.send(MESSAGE_CHANNEL.clientToServer, message);
  }

  /** Our own leave of this socket (the seat stays — room:leave gives it up).
      Every close after this is ours: never reported. */
  async leave(): Promise<void> {
    this.leaving = true;
    this.client.onRoom = null;
    const room = this.room;
    this.room = null;
    this.joined = false;
    if (room?.connection?.isOpen) await room.leave();
    else this.closeSocket(room);
  }

  /** The link may be half dead (the app slept, the network changed): ask for
      a snapshot; false when nothing at all came back in `timeoutMs`. */
  /* Probes are coalesced: the server answers hello at most ~1/s (and stays
     silent past that budget), so quick app switches must not stack hellos and
     read the silence as a dead link. A link that spoke recently is alive. */
  private probing: Promise<boolean> | null = null;

  probe(timeoutMs: number): Promise<boolean> {
    if (!this.room || !this.joined) return Promise.resolve(false);
    if (Date.now() - this.lastEventAt < PROBE_FRESH_MS) return Promise.resolve(true);
    this.probing ??= this.probeOnce(timeoutMs).finally(() => {
      this.probing = null;
    });
    return this.probing;
  }

  private async probeOnce(timeoutMs: number): Promise<boolean> {
    if (!this.room || !this.joined) return false;
    const asked = Date.now();
    try {
      this.room.send(MESSAGE_CHANNEL.hello);
    } catch {
      return false;
    }
    const deadline = asked + timeoutMs;
    while (Date.now() < deadline) {
      if (this.lastEventAt >= asked) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return this.lastEventAt >= asked;
  }

  /** Close the socket as if the network had dropped it (a dead probe): the
      handlers hear a drop, and the store gets the seat back. */
  dropLink(): void {
    if (!this.joined) return;
    this.joined = false;
    this.closeSocket();
    this.handlers.onEnd("drop");
  }

  private closeSocket(room: Room | null = this.room): void {
    try {
      (room?.connection as { close?: () => void } | undefined)?.close?.();
    } catch {
      /* already closed */
    }
  }
}

export { CLOSE_CODES };
export type { RoomEnd };

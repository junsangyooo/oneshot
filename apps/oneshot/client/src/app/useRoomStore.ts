import { create } from "zustand";
import type {
  ClientToServerMessage,
  ErrorCode,
  JoinResult,
  PartyRoomState,
  PlayerProfileInput,
  RoomJoinOptions,
  RoomNotice,
  ServerEvent,
} from "@oneshot/shared";
import { CLOSE_CODES, readRoomCodeFromReconnectToken } from "@oneshot/shared";
import { ColyseusRoomTransport, JoinRefusedError } from "../transport/ColyseusRoomTransport";
import type { RoomEnd } from "../transport/closeCodes";
import { attemptFailure, isRateLimited, isRoomGone } from "../transport/joinErrors";
import { fmt, lookup, useLangStore } from "../i18n";
import { errorText } from "./errorText";
import { reloadForFreshBuild } from "./freshBuild";
import { createPendingActions } from "./pendingActions";
import { createServerClock } from "./serverClock";
import type { PendingIds } from "./pendingActions";
import { reclaimOfferFor } from "./reclaimOffer";
import { createSeatClaims, shouldYieldSeat, yielded } from "./seatClaims";
import { exclusive, runSeatLoop } from "./seatLoop";
import type { AttemptOutcome, SeatLoop, SeatLoopResult } from "./seatLoop";
import { storage } from "./storage";
import { routeRoomCode } from "../lobby/roomCode";

const tokenRoom = (token: string): string | null => readRoomCodeFromReconnectToken(token)?.toUpperCase() ?? null;
const sameRoom = (a: string, b: string): boolean => {
  const room = tokenRoom(a);
  return room !== null && room === tokenRoom(b);
};
/** the address is another room's invite link than the stored seat's room */
const linkedElsewhere = (token: string, pathname: string): boolean => {
  const linked = routeRoomCode(pathname);
  return !!linked && linked !== tokenRoom(token);
};

type ConnectionState = "idle" | "connecting" | "connected" | "failed";

/** A full-screen state page (ui/states.tsx kindForCode). */
export type ScreenError = { code: string };

/** The room messages a screen waits on like a game action (sendRoomAction). */
export type TrackedRoomMessage =
  | { type: "room:forfeit" }
  | { type: "room:proposeEnd" }
  | { type: "room:voteEnd"; agree: boolean };

type RoomStore = {
  connectionState: ConnectionState;
  // True only while the boot-time token reconnect is in flight. That is the one
  // case that replaces the screen with "connecting"; create/join keep the form
  // on screen and show progress on the pressed button instead.
  reconnecting: boolean;
  // Set by the results screen's "pick next game": the lobby opens its picker
  // once for the host when it mounts.
  pickerRequested: boolean;
  setPickerRequested: (requested: boolean) => void;
  /** "leave the room?" is open. Kept here, not in a screen, so the question
   * survives the screen changing under it (lobby → game, results → game). */
  leaveAsk: boolean;
  setLeaveAsk: (open: boolean) => void;
  joinResult: JoinResult | null;
  roomState: PartyRoomState | null;
  privateGameState: unknown;
  toast: string | null;
  /** clientActionIds of game actions (and the tracked room messages: forfeit,
      end vote) sent and not answered
      yet — see sendGameAction. `id in pendingActions` = still waiting. */
  pendingActions: PendingIds;
  /** Bumps whenever the server refuses one of MY game actions (an error that
      carries a clientActionId, STALE_ACTION included). Screens that drew an
      optimistic change (sudoku digits, loop lines) drop it on a bump. */
  rejectSeq: number;
  // Bumps when the host nudges this player (room:nudge) — screens may pulse.
  nudgeSeq: number;
  /** This device's clock minus the server's (ms), from the room broadcasts
      (app/serverClock.ts). Add it to a server time to get a local one:
      deadlines, clocks, "since". Read it with games/frame useServerSkew. */
  skewMs: number;
  screenError: ScreenError | null;
  // The socket dropped mid-room and the store is trying to get the seat back
  // with the reconnect token. The game frame shows its reconnect banner and
  // locks input while this is true; the last room state stays on screen.
  linkLost: boolean;
  createRoom: (nickname: string, profile?: PlayerProfileInput) => Promise<void>;
  joinRoom: (
    roomCode: string,
    nickname: string,
    profile?: PlayerProfileInput & { resume?: boolean },
  ) => Promise<void>;
  /** Give the seat up for good and go home. ≠ `leave`, which only drops this
      device's socket and keeps the seat for a later resume by name. While the
      link is down the leave is made with the token (join `leave: true`) — now,
      and on every boot until it goes through or the room is gone. */
  leaveRoom: () => void;
  /** Boot-time token reconnect. `force` = the user asked to continue HERE
      after this tab had given the seat to another tab / device. `reclaim` =
      take the seat back with the token a resume pushed out (reclaimToken). */
  reconnect: (options?: { force?: boolean; reclaim?: boolean }) => Promise<void>;
  send: (message: ClientToServerMessage) => void;
  /** Send a game action. Returns its clientActionId (null = not sent: the link
      is down), which stays in `pendingActions` until the server answers it
      (game:ack, its error / STALE_ACTION) or ACTION_LOCK_MS pass.
      `gated`: the action only makes sense in the state on screen (start, next
      round, play, pass, vote, configure) — it carries basedOnSeq, so if it
      fails because the game moved on, the server answers STALE_ACTION (no
      toast). Never for race inputs (sudoku digits, loop lines): those stand on
      their own whatever anyone else did.
      `track: false`: fire-and-forget (high-rate inputs nobody waits on). */
  sendGameAction: (
    type: string,
    payload?: unknown,
    options?: { gated?: boolean; track?: boolean },
  ) => string | null;
  /** A room message about the running game — room:forfeit (기권),
      room:proposeEnd / room:voteEnd (the room's end vote). Tracked like a game
      action (clientActionId → pendingActions, answered by game:ack or its
      error). */
  sendRoomAction: (message: TrackedRoomMessage) => string | null;
  /** Home without waiting for the link (the reconnect banner): this socket
      goes, the seat stays disconnected in the room. */
  leave: () => Promise<void>;
  clearToast: () => void;
  clearScreenError: () => void;
};

// boot: the screen says "reconnecting" until this, then the route's own page
const BOOT_GIVE_UP_MS = 10_000;
// relink: the last room stays on screen under the reconnect banner
const RELINK_GIVE_UP_MS = 30_000;
// a link that answers no hello in this long after the app comes back is dead
const PROBE_TIMEOUT_MS = 5000;
// room:leave sent: the server closes with CLOSE_CODES.left; nothing by then = bad link
const LEAVE_ANSWER_MS = 1500;

/** The socket the screen talks through (null while there is none). */
let live: ColyseusRoomTransport | null = null;
/** The seat loop that is running (boot or relink). */
let loop: SeatLoop | null = null;
/** Bumps per create / join: only the newest may take the seat. */
let joinRun = 0;

// one id per tab (page load), so a tab can tell its own seat claim from another tab's
const TAB_ID = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
const seatClaims = createSeatClaims(TAB_ID);
const serverClock = createServerClock();

type SetStore = (partial: Partial<RoomStore>) => void;
type GetStore = () => RoomStore;

export const useRoomStore = create<RoomStore>((set, get) => {
  /* ---------- sockets ---------- */

  /** A new socket whose events reach the store once it holds the seat. It
      takes the seat the moment room:joined arrives — if still `wanted()`. */
  const openSocket = (wanted: () => boolean): ColyseusRoomTransport => {
    const socket: ColyseusRoomTransport = new ColyseusRoomTransport({
      onJoined: (result) => {
        if (wanted()) adopt(socket, result);
      },
      onEvent: (event) => {
        if (socket === live) handleServerEvent(event);
      },
      onEnd: (end) => {
        if (socket === live) onRoomEnd(end);
      },
    });
    return socket;
  };

  /** This socket now holds the seat: the one place a join is stored. */
  const adopt = (socket: ColyseusRoomTransport, result: JoinResult): void => {
    const previous = live;
    live = socket;
    if (previous && previous !== socket) void previous.leave().catch(() => undefined);
    // One seat per browser: sitting down in another room gives up the stored
    // seat of the old one (it would otherwise hang there as a disconnected member
    // nobody can reach — the token is about to be overwritten).
    const stored = storage.getReconnectToken();
    if (stored && stored !== result.reconnectToken && !sameRoom(stored, result.reconnectToken)) {
      storage.setPendingLeave(stored);
      void flushPendingLeave();
    }
    storage.setReconnectToken(result.reconnectToken);
    // a seat is held again: an older pushed-out token has nothing left to reclaim
    storage.clearReclaimToken();
    yielded.clear();
    seatClaims.announce(result.reconnectToken);
    // whatever was in flight died with the old socket; the state is fresh
    pending.clear();
    // a new socket: its broadcasts measure the clock afresh
    serverClock.reset();
    set({
      joinResult: result,
      connectionState: "connected",
      reconnecting: false,
      linkLost: false,
      screenError: null,
    });
  };

  /** Out of the room — every way out goes through here. */
  const exitRoom = (
    next: { page?: string; toast?: string | null; connection?: ConnectionState },
    options: { keepToken?: boolean; homeUrl?: boolean } = {},
  ): void => {
    loop?.cancel();
    loop = null;
    joinRun += 1;
    const socket = live;
    live = null;
    void socket?.leave().catch(() => undefined);
    pending.clear();
    if (!options.keepToken) storage.clearReconnectToken();
    // the address must stop naming the room, or "home" and a refresh land back on its join page
    if (options.homeUrl) goHomeUrl();
    set({
      connectionState: next.connection ?? (next.page ? "failed" : "idle"),
      reconnecting: false,
      linkLost: false,
      joinResult: null,
      roomState: null,
      privateGameState: null,
      toast: next.toast ?? null,
      screenError: next.page ? { code: next.page } : null,
    });
  };

  /** This bundle is older than the server: reload into the new one. The
      token is kept, so the reload lands back in the same seat — unless this
      was a fresh create / join: then there is no seat to promise. */
  const outdated = (hadSeat: boolean): void => {
    exitRoom({ page: hadSeat ? "CLIENT_OUTDATED" : "CLIENT_OUTDATED_NEW" }, { keepToken: true });
    reloadForFreshBuild();
  };

  /* The seat moved to another tab / device while this one was sitting in it.
     Stop for good — no relink, no retry — and show the "continuing elsewhere"
     page. The stored token is left alone: in the same browser it is the OTHER
     tab's token too; a token that really is dead gets cleared when the server
     refuses it. */
  const yieldSeat = (by: "server" | "tab"): void => {
    const token = storage.getReconnectToken();
    if (token) {
      yielded.mark(token);
      // pushed out by a resume elsewhere? this token may take the seat back.
      // (Another tab of this browser holds the very same live token: nothing to reclaim.)
      if (by === "server") storage.setReclaimToken(token);
    }
    exitRoom({ page: "SEAT_TAKEN_OVER" }, { keepToken: true, homeUrl: true });
  };

  /** The joined socket closed without our asking. */
  const onRoomEnd = (end: RoomEnd): void => {
    switch (end) {
      case "drop": {
        // a lost network, a server restart: get the seat back, screen kept
        const token = get().joinResult?.reconnectToken ?? storage.getReconnectToken();
        live = null;
        if (token) void startSeatLoop("relink", token);
        else exitRoom({}, { homeUrl: true });
        return;
      }
      case "left":
        // my own room:leave went through
        exitRoom({}, { homeUrl: true });
        return;
      case "kicked":
        exitRoom({ page: "KICKED" }, { homeUrl: true });
        return;
      case "closed":
        exitRoom({ page: "ROOM_CLOSED" }, { homeUrl: true });
        return;
      case "takenOver":
        // this seat now lives on another tab / device: this one is done with the room
        yieldSeat("server");
        return;
      case "outdated":
        outdated(true);
        return;
    }
  };

  /* ---------- the seat loop: boot and relink ---------- */

  /** One reconnect with the token, over a new socket. */
  const seatAttempt = async (
    token: string,
    reclaim: boolean,
    wanted: () => boolean,
  ): Promise<AttemptOutcome> => {
    const roomCode = readRoomCodeFromReconnectToken(token);
    if (!roomCode) return { kind: "refused", code: "RECONNECT_FAILED" };
    const socket = openSocket(wanted);
    try {
      const result = await socket.join(
        { roomCode, reconnectToken: token, ...(reclaim ? { reclaim: true } : {}) },
        "RECONNECT_FAILED",
      );
      // won after the loop was over: it must not keep the seat from whatever came next
      if (!wanted()) void socket.leave().catch(() => undefined);
      return { kind: "seated", result };
    } catch (error) {
      void socket.leave().catch(() => undefined);
      if (error instanceof JoinRefusedError) return { kind: "refused", code: error.code };
      return { kind: attemptFailure(error) };
    }
  };

  const startSeatLoop = (mode: "boot" | "relink", token: string, reclaim = false): Promise<void> => {
    loop?.cancel();
    const thisLoop: SeatLoop = runSeatLoop(
      {
        attempt: () => seatAttempt(token, reclaim, () => loop === thisLoop && !thisLoop.isOver()),
        onLateSeat: () => {
          /* seatAttempt already left it */
        },
      },
      { giveUpMs: mode === "boot" ? BOOT_GIVE_UP_MS : RELINK_GIVE_UP_MS },
    );
    loop = thisLoop;
    set(
      mode === "boot"
        ? { connectionState: "connecting", reconnecting: true, toast: null, screenError: null }
        : { linkLost: true, toast: null },
    );
    return thisLoop.done.then((result) => {
      if (loop !== thisLoop) return; // replaced, or the room was left meanwhile
      loop = null;
      afterSeatLoop(mode, token, reclaim, result);
    });
  };

  const afterSeatLoop = (mode: "boot" | "relink", token: string, reclaim: boolean, result: SeatLoopResult): void => {
    const boot = mode === "boot";
    switch (result.kind) {
      case "seated":
      case "canceled":
        return;
      case "refused":
        if (result.code === "CLIENT_OUTDATED") {
          outdated(true);
          return;
        }
        if (result.code === "SEAT_TAKEN_OVER") {
          if (reclaim) {
            // [여기서 이어하기] refused: this token can never take the seat back
            storage.clearReclaimToken();
            exitRoom({ page: "SEAT_TAKEN_OVER", toast: tr("state.takenOver.reclaimFailed") }, { homeUrl: true });
            return;
          }
          // a resume elsewhere pushed this token out: it may still reclaim
          storage.setReclaimToken(token);
          exitRoom({ page: "SEAT_TAKEN_OVER" }, { homeUrl: true });
          return;
        }
        // the seat (or the token) is gone
        if (reclaim) storage.clearReclaimToken();
        if (boot) exitRoom({});
        else exitRoom({ page: "RECONNECT_FAILED" }, { homeUrl: true });
        return;
      case "gone":
        if (reclaim) storage.clearReclaimToken();
        // boot: the route decides (an invite link shows "no such room");
        // relink: the room ended while this screen was on it (a deploy)
        if (boot) exitRoom({});
        else exitRoom({ page: "ROOM_GONE" }, { homeUrl: true });
        return;
      case "gaveUp": {
        // no verdict on the seat: the token stays (a refresh, [다시 시도] try again)
        const toast = result.limited ? rateLimitedText() : connectFailedText();
        if (reclaim) {
          // [여기서 이어하기] could not get through: the page stays, so does its token
          exitRoom({ page: "SEAT_TAKEN_OVER", toast }, { keepToken: true });
          return;
        }
        if (boot) exitRoom({ toast }, { keepToken: true });
        else exitRoom({ page: "RECONNECT_FAILED" }, { keepToken: true, homeUrl: true });
        return;
      }
    }
  };

  /* ---------- leaving while the link is down ---------- */

  let flushingLeave = false;
  /** The pending leave (a [방 나가기] made without a link), sent with the
      token. Kept until the room took it or is gone. */
  const flushPendingLeave = async (): Promise<void> => {
    const token = storage.getPendingLeave();
    const roomCode = token ? readRoomCodeFromReconnectToken(token) : null;
    if (!token || flushingLeave) return;
    if (!roomCode) {
      storage.clearPendingLeave();
      return;
    }
    flushingLeave = true;
    try {
      const done = await exclusive(async () => {
        const socket = new ColyseusRoomTransport({ onJoined: () => {}, onEvent: () => {}, onEnd: () => {} });
        const options: Omit<RoomJoinOptions, "protocol"> = { roomCode, reconnectToken: token, leave: true };
        try {
          await socket.join(options, "RECONNECT_FAILED");
          return false; // (never: the room closes a leave instead of seating it)
        } catch (error) {
          // the room's answer (left, or the seat / token is gone) and a vanished room are final
          if (error instanceof JoinRefusedError) return true;
          if ((error as { code?: unknown } | null)?.code === CLOSE_CODES.left) return true;
          return isRoomGone(error);
        } finally {
          void socket.leave().catch(() => undefined);
        }
      });
      if (done && storage.getPendingLeave() === token) storage.clearPendingLeave();
    } finally {
      flushingLeave = false;
    }
  };

  const leaveByToken = (seat: JoinResult): void => {
    storage.setPendingLeave(seat.reconnectToken);
    exitRoom({}, { homeUrl: true });
    void flushPendingLeave();
  };

  /* ---------- fresh create / join ---------- */

  const freshJoin = async (options: Omit<RoomJoinOptions, "protocol">, refusedAs: ErrorCode, run: number): Promise<void> => {
    const socket = openSocket(() => run === joinRun);
    try {
      await socket.join(options, refusedAs);
      if (run !== joinRun) void socket.leave().catch(() => undefined);
    } catch (error) {
      void socket.leave().catch(() => undefined);
      throw error;
    }
  };

  const freshJoinFailed = (error: unknown, kind: "create" | "join"): void => {
    if (error instanceof JoinRefusedError) {
      if (error.code === "CLIENT_OUTDATED") {
        outdated(false);
        return;
      }
      if (error.code === "INVALID_NICKNAME" || error.code === "RESUME_UNAVAILABLE") {
        // the form is still on screen: say why and let them try again
        set({ connectionState: "idle", toast: errorText(useLangStore.getState().lang, { code: error.code, message: "" }) });
        return;
      }
      set({ connectionState: "failed", screenError: { code: error.code } });
      return;
    }
    if (isRateLimited(error)) {
      // too many tries from this address: say so, keep the form as typed
      set({ connectionState: "idle", toast: rateLimitedText() });
      return;
    }
    if (kind === "create") {
      console.error("createRoom failed", error);
      set({ connectionState: "idle", toast: connectFailedText() });
      return;
    }
    set({ connectionState: "failed", screenError: { code: isRoomGone(error) ? "ROOM_NOT_FOUND" : "SERVER_ERROR" } });
  };

  /* ---------- server events ---------- */

  type Handlers = { [K in ServerEvent["type"]]: (event: Extract<ServerEvent, { type: K }>) => void };
  const handlers: Handlers = {
    // the transport answers the join with it (TransportHandlers.onJoined → adopt)
    "room:joined": () => {},
    "room:state": (event) => {
      syncRoomUrl(event.state.roomCode);
      // someone walked in while the game runs: the table would otherwise only
      // find out at the next setup
      const before = get().roomState;
      const meId = get().joinResult?.playerId ?? null;
      let arrived: string | null = null;
      if (meId && before?.phase === "game" && event.state.phase === "game") {
        for (const [id, watcher] of Object.entries(event.state.spectators ?? {})) {
          if (id !== meId && !(id in before.players) && !(id in (before.spectators ?? {}))) arrived = watcher.nickname;
        }
      }
      serverClock.sample(event.state.updatedAt, Date.now());
      const skewMs = serverClock.skew();
      set({
        roomState: event.state,
        connectionState: "connected",
        ...(skewMs !== get().skewMs ? { skewMs } : {}),
        ...(gameKey(before) !== gameKey(event.state) ? { privateGameState: null } : {}),
        ...(arrived ? { toast: tr("notice.watching", { name: arrived }) } : {}),
      });
    },
    "game:privateState": (event) => {
      set({ privateGameState: event.state });
    },
    "game:ack": (event) => {
      pending.settle(event.clientActionId);
    },
    "room:notice": (event) => {
      const text = noticeText(event.notice, get);
      if (text) set({ toast: text });
    },
    "room:nudge": () => {
      // the host is waiting on me: buzz (where the device can) and say so
      try {
        globalThis.navigator?.vibrate?.([200, 100, 200]);
      } catch {
        /* vibration is best-effort */
      }
      set({ toast: tr("notice.nudged"), nudgeSeq: get().nudgeSeq + 1 });
    },
    error: (event) => {
      // the answer to one of my game actions: release whatever waits on it
      if (event.clientActionId !== undefined) {
        pending.settle(event.clientActionId);
        set({ rejectSeq: get().rejectSeq + 1 });
      }
      // A late or duplicate tap: the state it aimed at is gone. Nothing to say.
      if (event.code === "STALE_ACTION") return;
      set({ toast: errorText(useLangStore.getState().lang, event) });
    },
  };
  const handleServerEvent = (event: ServerEvent): void => {
    (handlers[event.type] as (event: ServerEvent) => void)(event);
  };

  /* ---------- a link that may have died while the app slept ---------- */

  const probeLink = async (): Promise<void> => {
    const socket = live;
    if (!socket || get().linkLost) return;
    if (!(await socket.probe(PROBE_TIMEOUT_MS)) && live === socket) socket.dropLink();
  };
  if (typeof document !== "undefined" && typeof window !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void probeLink();
    });
    window.addEventListener("online", () => void probeLink());
  }

  /* Another tab of this browser took the seat this tab sits in (same token). */
  seatClaims.listen((claim) => {
    if (shouldYieldSeat(claim, { tabId: TAB_ID, token: get().joinResult?.reconnectToken ?? null })) {
      yieldSeat("tab");
    }
  });

  return {
    connectionState: "idle",
    reconnecting: false,
    leaveAsk: false,
    setLeaveAsk(open: boolean) {
      set({ leaveAsk: open });
    },
    pickerRequested: false,
    setPickerRequested(requested: boolean) {
      set({ pickerRequested: requested });
    },
    joinResult: null,
    roomState: null,
    privateGameState: null,
    toast: null,
    pendingActions: {},
    rejectSeq: 0,
    nudgeSeq: 0,
    skewMs: 0,
    screenError: null,
    linkLost: false,

    async createRoom(nickname: string, profile?: PlayerProfileInput) {
      storage.setNickname(nickname);
      loop?.cancel();
      loop = null;
      const run = ++joinRun;
      set({ connectionState: "connecting", toast: null, screenError: null });
      try {
        const roomCode = await ColyseusRoomTransport.createRoomCode();
        await freshJoin({ roomCode, nickname, ...profile }, "INVALID_NICKNAME", run);
      } catch (error) {
        if (run === joinRun) freshJoinFailed(error, "create");
      }
    },

    async joinRoom(roomCode: string, nickname: string, profile?: PlayerProfileInput & { resume?: boolean }) {
      storage.setNickname(nickname);
      loop?.cancel();
      loop = null;
      const run = ++joinRun;
      set({ connectionState: "connecting", toast: null, screenError: null });
      const { resume, ...rest } = profile ?? {};
      try {
        await freshJoin(
          { roomCode, nickname, ...rest, ...(resume ? { resume: true } : {}) },
          resume ? "RESUME_UNAVAILABLE" : "INVALID_NICKNAME",
          run,
        );
      } catch (error) {
        if (run === joinRun) freshJoinFailed(error, "join");
      }
    },

    leaveRoom() {
      const seat = get().joinResult;
      if (!seat) {
        exitRoom({}, { homeUrl: true });
        return;
      }
      const socket = live;
      if (socket && !get().linkLost) {
        try {
          socket.send({ type: "room:leave" });
          // the server closes with CLOSE_CODES.left; if that never comes, the link is bad
          setTimeout(() => {
            if (live === socket && get().joinResult === seat) leaveByToken(seat);
          }, LEAVE_ANSWER_MS);
          return;
        } catch {
          /* no socket after all: leave with the token */
        }
      }
      leaveByToken(seat);
    },

    async reconnect(options?: { force?: boolean; reclaim?: boolean }) {
      void flushPendingLeave();
      const reclaim = options?.reclaim === true;
      const token = (reclaim ? storage.getReclaimToken() : null) ?? storage.getReconnectToken();
      if (get().connectionState === "connected" || (loop && !options)) return;
      if (!token) {
        // Boot with no seat but a token a resume pushed out: bring the
        // "continuing elsewhere" page back (its button reclaims; never by itself).
        if (!options && reclaimOfferFor(storage.getReclaimToken(), window.location.pathname)) {
          set({ connectionState: "failed", reconnecting: false, screenError: { code: "SEAT_TAKEN_OVER" } });
        }
        return;
      }
      // left for good while offline: that seat is not ours to sit in
      if (token === storage.getPendingLeave()) return;
      // The link is absolute: opened on another room's invite link (/r/CODE), the
      // app shows that room's join screen instead of walking back into the stored
      // seat. That seat is released only once this one joins elsewhere (adopt).
      if (!options && linkedElsewhere(token, window.location.pathname)) return;
      // This tab handed the seat to another tab: a refresh must not grab it back.
      if (!options?.force && yielded.has(token)) return;
      await startSeatLoop("boot", token, reclaim);
    },

    send(message: ClientToServerMessage) {
      // nothing can be sent while the seat is being recovered
      if (get().linkLost || !live) return;
      try {
        live.send(message);
      } catch {
        set({ toast: connectFailedText() });
      }
    },

    sendGameAction(type, payload, options) {
      if (get().linkLost || !live) return null;
      const clientActionId = newActionId();
      const basedOnSeq = options?.gated ? get().roomState?.activeGame?.actionSeq : undefined;
      try {
        live.send({
          type: "game:action",
          action: {
            type,
            ...(payload !== undefined ? { payload } : {}),
            clientActionId,
            ...(typeof basedOnSeq === "number" ? { basedOnSeq } : {}),
          },
        });
      } catch {
        set({ toast: connectFailedText() });
        return null;
      }
      if (options?.track !== false) pending.add(clientActionId);
      return clientActionId;
    },

    sendRoomAction(message) {
      if (get().linkLost || !live) return null;
      const clientActionId = newActionId();
      try {
        live.send({ ...message, clientActionId });
      } catch {
        set({ toast: connectFailedText() });
        return null;
      }
      pending.add(clientActionId);
      return clientActionId;
    },

    leave() {
      exitRoom({});
      return Promise.resolve();
    },

    clearToast() {
      set({ toast: null });
    },

    clearScreenError() {
      set({ screenError: null, connectionState: "idle", reconnecting: false });
    },
  };
});

const pending = createPendingActions((ids) => useRoomStore.setState({ pendingActions: ids }));

const newActionId = (): string =>
  globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/* One game = one identity. A private state belongs to the game it was dealt
   in: a seat of game 1 who watches game 2 must not keep game 1's secret (D1). */
const gameKey = (state: PartyRoomState | null): string | null =>
  state?.activeGame ? `${state.activeGame.gameId}:${state.activeGame.startedAt}` : null;

const goHomeUrl = (): void => {
  if (window.location.pathname !== "/") window.history.replaceState(null, "", "/");
};

/* Address bar == the room this tab sits in, set the moment the state arrives
   (before the room screen mounts and arms its Back guard on that entry). The
   one place the URL follows the room. */
const syncRoomUrl = (roomCode: string): void => {
  const want = `/r/${roomCode}`;
  if (window.location.pathname !== want) window.history.replaceState(window.history.state, "", want);
};

const tr = (key: string, vars: Record<string, string | number> = {}): string =>
  fmt(lookup(useLangStore.getState().lang, key) ?? "", vars);

/* room:notice → one toast line, written from the viewer's side. Names come
   from the room state we already hold (the notice only carries ids). */
const noticeText = (notice: RoomNotice, get: GetStore): string | null => {
  const room = get().roomState;
  const meId = get().joinResult?.playerId ?? null;
  // still (re)joining: whatever this says is about my own arrival
  if (!meId || !room) return null;
  const nameOf = (id: string | null): string =>
    (id ? (room.players[id]?.nickname ?? room.spectators?.[id]?.nickname) : null) ?? "";
  switch (notice.kind) {
    case "game_canceled":
      if (notice.reason === "forfeit") {
        return notice.playerId === meId
          ? tr("notice.gameCanceled.myForfeit")
          : tr("notice.gameCanceled.forfeit", { name: nameOf(notice.playerId ?? null) });
      }
      return notice.reason === "notEnoughPlayers" ? tr("notice.gameCanceled.players") : tr("notice.gameCanceled");
    case "seat_reclaimed":
      return notice.playerId === meId ? null : tr("notice.reclaimed", { name: notice.nickname });
    case "player_forfeited":
      return notice.playerId === meId ? null : tr("notice.forfeited", { name: notice.nickname });
    case "seat_resumed":
      return notice.playerId === meId ? null : tr("notice.resumed", { name: notice.nickname });
    case "player_left":
      return tr("notice.left", { name: notice.nickname });
    case "turn_auto":
      return notice.playerId === meId
        ? tr("notice.skipped.me")
        : tr("notice.skipped", { name: nameOf(notice.playerId) });
    case "host_changed": {
      const host = nameOf(notice.hostPlayerId);
      const prev = nameOf(notice.previousHostPlayerId);
      const mine = notice.hostPlayerId === meId;
      if (notice.reason === "disconnected" && notice.temporary) {
        return mine ? tr("notice.host.temp.me", { prev }) : tr("notice.host.temp", { prev, host });
      }
      if (notice.reason === "returned") return mine ? tr("notice.host.back.me") : tr("notice.host.back", { host });
      if (mine) return tr("notice.host.me");
      return tr("notice.host.now", { host });
    }
    default: {
      // every notice kind is said above (a new kind must be added here)
      const unknown: never = notice;
      return unknown;
    }
  }
};

const connectFailedText = (): string => lookup(useLangStore.getState().lang, "toast.connectFailed") ?? "";

const rateLimitedText = (): string => lookup(useLangStore.getState().lang, "error.RATE_LIMITED") ?? "";

// out of the room (left, kicked, closed): no "leave?" question may outlive it
useRoomStore.subscribe((state) => {
  if (!state.roomState && state.leaveAsk) useRoomStore.setState({ leaveAsk: false });
});

export type { SetStore };

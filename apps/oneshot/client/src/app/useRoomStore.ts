import { create } from "zustand";
import type {
  ClientToServerMessage,
  JoinResult,
  PartyRoomState,
  PlayerProfileInput,
  RoomNotice,
  ServerEvent,
} from "@oneshot/shared";
import { ColyseusRoomTransport, JoinRefusedError } from "../transport/ColyseusRoomTransport";
import { bootReconnectStep, isRateLimited, isRoomGone } from "../transport/joinErrors";
import { fmt, lookup, useLangStore } from "../i18n";
import { errorText } from "./errorText";
import { reloadForFreshBuild } from "./freshBuild";
import { createPendingActions } from "./pendingActions";
import type { PendingIds } from "./pendingActions";
import { reclaimOfferFor } from "./reclaimOffer";
import { createSeatClaims, shouldYieldSeat, yielded } from "./seatClaims";
import { storage } from "./storage";

type ConnectionState = "idle" | "connecting" | "connected" | "failed";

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
  /** clientActionIds of game actions (and room:forfeit) sent and not answered
      yet — see sendGameAction. `id in pendingActions` = still waiting. */
  pendingActions: PendingIds;
  /** Bumps whenever the server refuses one of MY game actions (an error that
      carries a clientActionId, STALE_ACTION included). Screens that drew an
      optimistic change (sudoku digits, loop lines) drop it on a bump. */
  rejectSeq: number;
  // Bumps when the host nudges this player (room:nudge) — screens may pulse.
  nudgeSeq: number;
  screenError: { code?: string; message: string; retryable: boolean } | null;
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
  /** Give the seat up for good (room:leave) and go home. ≠ `leave`, which only
      drops this device's socket and keeps the seat for a later resume. */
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
  /** room:forfeit (기권). Tracked like a game action. */
  forfeit: () => string | null;
  leave: () => Promise<void>;
  clearToast: () => void;
  clearScreenError: () => void;
};

let transport = new ColyseusRoomTransport();
let unsubscribeTransport: (() => void) | null = null;
// a reconnect({ reclaim }) is in flight: its refusal gets a line of its own
let reclaimAttempt = false;
// bumps per boot-time reconnect (its retry loop stops when a newer one starts)
let bootRun = 0;
// bumps whenever a relink loop must stop (success, give up, leave)
let relinkRun = 0;

// one id per tab (page load), so a tab can tell its own seat claim from another tab's
const TAB_ID = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
const seatClaims = createSeatClaims(TAB_ID);

const RELINK_EVERY_MS = 2000;
const RELINK_GIVE_UP_MS = 30_000;
// boot-time reconnect: a socket that drops before the join is confirmed (or a
// matchmake request that fails on the way) is tried this many times more,
// RELINK_EVERY_MS apart, before the token is given up (C4)
const BOOT_RETRIES = 4;

type SetStore = (partial: Partial<RoomStore>) => void;
type GetStore = () => RoomStore;

const bindTransport = (emit: (event: ServerEvent) => void, onDrop?: () => void): void => {
  unsubscribeTransport?.();
  const offEvent = transport.onEvent(emit);
  const offDrop = onDrop ? transport.onDrop(onDrop) : null;
  unsubscribeTransport = () => {
    offEvent();
    offDrop?.();
  };
};

/* The socket dropped: keep the screen, retry the token reconnect every 2s,
   and give up after 30s with the "couldn't reconnect" page. */
const startRelink = (set: SetStore, get: GetStore): void => {
  const run = ++relinkRun;
  const startedAt = Date.now();
  set({ linkLost: true, toast: null });
  const attempt = async (): Promise<void> => {
    if (run !== relinkRun) return;
    // the seat THIS tab holds — another tab may have stored a different room's token since
    const reconnectToken = get().joinResult?.reconnectToken ?? storage.getReconnectToken();
    if (!reconnectToken) return;
    const next = new ColyseusRoomTransport();
    try {
      transport = next;
      bindTransport((event) => handleServerEvent(event, set, get), () => startRelink(set, get));
      const result = await next.reconnect({ reconnectToken });
      if (run !== relinkRun) {
        // the user stopped waiting while this attempt was in flight
        void next.leave().catch(() => undefined);
        return;
      }
      relinkRun += 1;
      seated(result);
      // whatever was in flight died with the old socket; the state is fresh
      pending.clear();
      set({ linkLost: false, connectionState: "connected", joinResult: result });
    } catch (error) {
      if (run !== relinkRun) return;
      // refused outright (taken over, token void): the error event set the page
      if (error instanceof JoinRefusedError) return;
      if (Date.now() - startedAt >= RELINK_GIVE_UP_MS) {
        relinkRun += 1;
        storage.clearReconnectToken();
        set({
          linkLost: false,
          connectionState: "failed",
          joinResult: null,
          roomState: null,
          privateGameState: null,
          screenError: { code: "RECONNECT_FAILED", message: "", retryable: true },
        });
        return;
      }
      setTimeout(() => void attempt(), RELINK_EVERY_MS);
    }
  };
  void attempt();
};

export const useRoomStore = create<RoomStore>((set, get) => ({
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
  screenError: null,
  linkLost: false,

  async createRoom(nickname: string, profile?: PlayerProfileInput) {
    storage.setNickname(nickname);
    set({ connectionState: "connecting", toast: null, screenError: null });
    try {
      transport = new ColyseusRoomTransport();
      bindTransport((event) => handleServerEvent(event, set, get), () => startRelink(set, get));
      const result = await transport.createRoom({ nickname, ...profile });
      seated(result);
      set({ connectionState: "connected", joinResult: result });
    } catch (error) {
      if (error instanceof JoinRefusedError) return; // the error event already chose what to show
      // Rate limit / server trouble: say why in a toast and keep the form as typed.
      console.error("createRoom failed", error);
      set({ connectionState: "idle", toast: isRateLimited(error) ? rateLimitedText() : connectFailedText() });
    }
  },

  async joinRoom(roomCode: string, nickname: string, profile?: PlayerProfileInput & { resume?: boolean }) {
    storage.setNickname(nickname);
    set({ connectionState: "connecting", toast: null, screenError: null });
    try {
      transport = new ColyseusRoomTransport();
      bindTransport((event) => handleServerEvent(event, set, get), () => startRelink(set, get));
      const result = await transport.joinByCode({ roomCode, nickname, ...profile });
      seated(result);
      set({ connectionState: "connected", joinResult: result });
    } catch (error) {
      if (error instanceof JoinRefusedError) return; // the error event already chose what to show
      if (isRateLimited(error)) {
        // too many tries from this address: say so, keep the form as typed
        set({ connectionState: "idle", toast: rateLimitedText() });
        return;
      }
      set({
        connectionState: "failed",
        screenError: { code: joinErrorCode(error), message: userMessage(error), retryable: true },
      });
    }
  },

  leaveRoom() {
    if (get().linkLost || !get().joinResult) {
      goHomeUrl();
      void get().leave();
      return;
    }
    try {
      transport.send({ type: "room:leave" });
    } catch {
      goHomeUrl();
      void get().leave();
      return;
    }
    // the server answers with room:left; if that never arrives, leave anyway
    const room = get().joinResult;
    setTimeout(() => {
      if (get().joinResult === room && room) {
        goHomeUrl();
        void get().leave();
      }
    }, 1500);
  },

  async reconnect(options?: { force?: boolean; reclaim?: boolean }) {
    const reclaim = options?.reclaim === true;
    const reconnectToken = (reclaim ? storage.getReclaimToken() : null) ?? storage.getReconnectToken();
    if (get().connectionState === "connected") return;
    if (!reconnectToken) {
      // Boot with no seat but a token a resume pushed out: bring the
      // "continuing elsewhere" page back (its button reclaims; never by itself).
      if (!options && reclaimOfferFor(storage.getReclaimToken(), window.location.pathname)) {
        set({
          connectionState: "failed",
          reconnecting: false,
          screenError: { code: "SEAT_TAKEN_OVER", message: "", retryable: false },
        });
      }
      return;
    }
    // This tab handed the seat to another tab: a refresh must not grab it back.
    if (!options?.force && yielded.has(reconnectToken)) {
      return;
    }
    const run = ++bootRun;
    set({ connectionState: "connecting", reconnecting: true, toast: null, screenError: null });
    for (let attempt = 0; ; attempt += 1) {
      try {
        transport = new ColyseusRoomTransport();
        bindTransport((event) => handleServerEvent(event, set, get), () => startRelink(set, get));
        reclaimAttempt = reclaim;
        const result = await transport.reconnect({ reconnectToken, ...(reclaim ? { reclaim: true } : {}) });
        reclaimAttempt = false;
        if (run !== bootRun || !get().reconnecting) {
          // the user stopped waiting (home) while this attempt was in flight
          void transport.leave().catch(() => undefined);
          return;
        }
        seated(result);
        set({ connectionState: "connected", reconnecting: false, joinResult: result });
        return;
      } catch (error) {
        reclaimAttempt = false;
        if (error instanceof JoinRefusedError) return; // the error event chose the page
        if (run !== bootRun || !get().reconnecting) return;
        // a drop before the join was confirmed, a failed request: like a
        // mid-session drop, try again a few times — a room that is gone is final
        const step = bootReconnectStep(error, attempt, BOOT_RETRIES);
        if (step === "retry") {
          await new Promise((resolve) => setTimeout(resolve, RELINK_EVERY_MS));
          if (run !== bootRun || !get().reconnecting) return;
          continue;
        }
        if (step === "keep") {
          // too many requests from this address is no verdict on the seat: keep the token
          set({ connectionState: "idle", reconnecting: false, toast: rateLimitedText() });
          return;
        }
        if (reclaim) {
          // [여기서 이어하기] could not get through: the page stays, so does its token
          set({
            connectionState: "failed",
            reconnecting: false,
            toast: connectFailedText(),
            screenError: { code: "SEAT_TAKEN_OVER", message: "", retryable: false },
          });
          return;
        }
        storage.clearReconnectToken();
        set({ connectionState: "idle", reconnecting: false, joinResult: null, roomState: null, privateGameState: null });
        return;
      }
    }
  },

  send(message: ClientToServerMessage) {
    // nothing can be sent while the seat is being recovered
    if (get().linkLost) return;
    try {
      transport.send(message);
    } catch (error) {
      set({ toast: userMessage(error) });
    }
  },

  sendGameAction(type, payload, options) {
    if (get().linkLost) return null;
    const clientActionId = newActionId();
    const basedOnSeq = options?.gated ? get().roomState?.activeGame?.actionSeq : undefined;
    try {
      transport.send({
        type: "game:action",
        action: {
          type,
          ...(payload !== undefined ? { payload } : {}),
          clientActionId,
          ...(typeof basedOnSeq === "number" ? { basedOnSeq } : {}),
        },
      });
    } catch (error) {
      set({ toast: userMessage(error) });
      return null;
    }
    if (options?.track !== false) pending.add(clientActionId);
    return clientActionId;
  },

  forfeit() {
    if (get().linkLost) return null;
    const clientActionId = newActionId();
    try {
      transport.send({ type: "room:forfeit", clientActionId });
    } catch (error) {
      set({ toast: userMessage(error) });
      return null;
    }
    pending.add(clientActionId);
    return clientActionId;
  },

  async leave() {
    relinkRun += 1;
    unsubscribeTransport?.();
    unsubscribeTransport = null;
    try {
      await transport.leave();
    } catch (error) {
      console.error("leave failed", error);
    }
    storage.clearReconnectToken();
    pending.clear();
    set({
      connectionState: "idle",
      joinResult: null,
      roomState: null,
      privateGameState: null,
      toast: null,
      screenError: null,
      linkLost: false,
    });
  },

  clearToast() {
    set({ toast: null });
  },

  clearScreenError() {
    set({ screenError: null, connectionState: "idle", reconnecting: false });
  },
}));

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
   (before the room screen mounts and arms its Back guard on that entry). */
const syncRoomUrl = (roomCode: string): void => {
  const want = `/r/${roomCode}`;
  if (window.location.pathname !== want) window.history.replaceState(window.history.state, "", want);
};

/* This tab now holds the seat: remember the token and tell the other tabs. */
const seated = (result: JoinResult): void => {
  storage.setReconnectToken(result.reconnectToken);
  // a seat is held again: an older pushed-out token has nothing left to reclaim
  storage.clearReclaimToken();
  yielded.clear();
  seatClaims.announce(result.reconnectToken);
};

/* The seat moved to another tab / device while this one was sitting in it.
   Stop for good — no relink, no retry — and show the "continuing elsewhere"
   page. The stored token is left alone: in the same browser it is the OTHER
   tab's token too; a token that really is dead gets cleared when the server
   refuses it. */
const yieldSeat = (set: SetStore, by: "server" | "tab" = "server"): void => {
  relinkRun += 1;
  unsubscribeTransport?.();
  unsubscribeTransport = null;
  const token = storage.getReconnectToken();
  if (token) {
    yielded.mark(token);
    // pushed out by a resume elsewhere? this token may take the seat back.
    // (Another tab of this browser holds the very same live token: nothing to reclaim.)
    if (by === "server") storage.setReclaimToken(token);
  }
  pending.clear();
  void transport.leave().catch(() => undefined);
  goHomeUrl();
  set({
    connectionState: "failed",
    reconnecting: false,
    linkLost: false,
    joinResult: null,
    roomState: null,
    privateGameState: null,
    toast: null,
    screenError: { code: "SEAT_TAKEN_OVER", message: "", retryable: false },
  });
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
    (id ? (room?.players[id]?.nickname ?? room?.spectators?.[id]?.nickname) : null) ?? "";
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
        return mine
          ? tr("notice.host.temp.me", { prev })
          : tr("notice.host.temp", { prev, host: host });
      }
      if (notice.reason === "returned") return mine ? tr("notice.host.back.me") : tr("notice.host.back", { host: host });
      if (mine) return tr("notice.host.me");
      return tr("notice.host.now", { host: host });
    }
    default:
      return null;
  }
};

const handleServerEvent = (event: ServerEvent, set: SetStore, get: GetStore): void => {
  if (event.type === "room:joined") {
    storage.setReconnectToken(event.result.reconnectToken);
    set({ joinResult: event.result, connectionState: "connected" });
    return;
  }
  if (event.type === "room:state") {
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
    set({
      roomState: event.state,
      connectionState: "connected",
      ...(gameKey(before) !== gameKey(event.state) ? { privateGameState: null } : {}),
      ...(arrived ? { toast: tr("notice.watching", { name: arrived }) } : {}),
    });
    return;
  }
  if (event.type === "game:ack") {
    pending.settle(event.clientActionId);
    return;
  }
  if (event.type === "game:privateState") {
    set({ privateGameState: event.state });
    return;
  }
  if (event.type === "room:notice") {
    const text = noticeText(event.notice, get);
    if (text) set({ toast: text });
    return;
  }
  if (event.type === "room:nudge") {
    // the host is waiting on me: buzz (where the device can) and say so
    try {
      globalThis.navigator?.vibrate?.([200, 100, 200]);
    } catch {
      /* vibration is best-effort */
    }
    set({ toast: tr("notice.nudged"), nudgeSeq: get().nudgeSeq + 1 });
    return;
  }
  if (event.type === "room:takenOver") {
    // this seat now lives on another tab / device: this one is done with the room
    yieldSeat(set);
    return;
  }
  if (event.type === "room:left") {
    // my own room:leave went through
    relinkRun += 1;
    storage.clearReconnectToken();
    pending.clear();
    goHomeUrl();
    set({
      connectionState: "idle",
      reconnecting: false,
      linkLost: false,
      joinResult: null,
      roomState: null,
      privateGameState: null,
      toast: null,
      screenError: null,
    });
    return;
  }
  if (event.type === "error") {
    // the answer to one of my game actions: release whatever waits on it
    const mine = event.clientActionId !== undefined;
    if (mine) {
      pending.settle(event.clientActionId!);
      set({ rejectSeq: get().rejectSeq + 1 });
    }
    // A late or duplicate tap: the state it aimed at is gone. Nothing to say.
    if (event.code === "STALE_ACTION") return;
    if (event.code === "CLIENT_OUTDATED") {
      // this bundle is older than the server: reload into the new one (the
      // reconnect token is kept, so the reload lands back in the same seat —
      // unless this was a fresh create / join: then there is no seat to promise)
      const hadSeat = !!get().joinResult || get().reconnecting || get().linkLost;
      relinkRun += 1;
      pending.clear();
      set({
        connectionState: "failed",
        reconnecting: false,
        linkLost: false,
        joinResult: null,
        roomState: null,
        privateGameState: null,
        toast: null,
        screenError: { code: hadSeat ? event.code : "CLIENT_OUTDATED_NEW", message: "", retryable: true },
      });
      reloadForFreshBuild();
      return;
    }
    if (event.code === "SEAT_TAKEN_OVER" && get().joinResult && !get().linkLost) {
      // told by the error alone (the room:takenOver event was lost)
      yieldSeat(set);
      return;
    }
    if (event.code === "SEAT_TAKEN_OVER" && reclaimAttempt) {
      // [여기서 이어하기] refused: this token can never take the seat back
      storage.clearReclaimToken();
    } else if (event.code === "SEAT_TAKEN_OVER") {
      // refused with a token a resume pushed out: keep it, it can still reclaim
      const token = get().joinResult?.reconnectToken ?? storage.getReconnectToken();
      if (token) storage.setReclaimToken(token);
    }
    if (event.code === "RECONNECT_FAILED" && reclaimAttempt) {
      // the seat (or the room) is gone: nothing left to reclaim
      storage.clearReclaimToken();
    }
    const terminal =
      event.code === "KICKED" ||
      event.code === "ROOM_CLOSED" ||
      event.code === "SEAT_TAKEN_OVER" ||
      // the seat is gone while we were trying to win it back
      (event.code === "RECONNECT_FAILED" && get().linkLost);
    // refused before a seat existed (dead token, name problem, no seat to resume)
    const refusedJoin = !get().joinResult && !get().roomState;
    if (refusedJoin && (event.code === "RESUME_UNAVAILABLE" || event.code === "INVALID_NICKNAME")) {
      // the form is still on screen: say why and let them try again
      set({ connectionState: "idle", toast: errorText(useLangStore.getState().lang, event) });
      return;
    }
    if (terminal || (refusedJoin && event.code === "RECONNECT_FAILED")) {
      relinkRun += 1;
      pending.clear();
      storage.clearReconnectToken();
    }
    // Out of the room for good: the address must stop naming it, or "home"
    // and a refresh land right back on its join page.
    if (event.code === "KICKED" || event.code === "ROOM_CLOSED" || event.code === "ROOM_EXPIRED" || event.code === "SEAT_TAKEN_OVER") {
      goHomeUrl();
    }
    if (refusedJoin && event.code === "RECONNECT_FAILED" && get().reconnecting) {
      // boot-time reconnect with a token the room no longer knows: just land on the page
      set({ connectionState: "idle", reconnecting: false });
      return;
    }
    // "continue here" could not take the seat back: the other device holds it for good
    const reclaimRefused = reclaimAttempt && event.code === "SEAT_TAKEN_OVER";
    set({
      ...(terminal || refusedJoin
        ? {
            connectionState: "failed" as const,
            reconnecting: false,
            linkLost: false,
            joinResult: null,
            roomState: null,
            privateGameState: null,
          }
        : {}),
      toast: reclaimRefused
        ? tr("state.takenOver.reclaimFailed")
        : terminal || refusedJoin
          ? null
          : errorText(useLangStore.getState().lang, event),
      screenError: { code: event.code, message: event.message, retryable: event.retryable },
    });
  }
};

/* A thrown transport error carries internal English/Korean wording; the user
   only ever gets our own localized line. */
const userMessage = (_error: unknown): string => connectFailedText();

const connectFailedText = (): string =>
  lookup(useLangStore.getState().lang, "toast.connectFailed") ?? "";

const rateLimitedText = (): string => lookup(useLangStore.getState().lang, "error.RATE_LIMITED") ?? "";

/* Colyseus matchmake failures arrive as plain Error messages (English,
   internal wording). Map the known ones onto our ErrorCodes so the state
   screen shows a proper localized page instead of the raw string. */
const joinErrorCode = (error: unknown): string | undefined => {
  const msg = error instanceof Error ? error.message : "";
  if (isRoomGone(error)) return "ROOM_NOT_FOUND";
  if (/is full|locked|max.*clients/i.test(msg)) return "ROOM_FULL";
  return undefined;
};

/* Another tab of this browser took the seat this tab sits in (same token). */
seatClaims.listen((claim) => {
  const { joinResult } = useRoomStore.getState();
  if (shouldYieldSeat(claim, { tabId: TAB_ID, token: joinResult?.reconnectToken ?? null })) {
    yieldSeat((partial) => useRoomStore.setState(partial), "tab");
  }
});

// out of the room (left, kicked, closed): no "leave?" question may outlive it
useRoomStore.subscribe((state) => {
  if (!state.roomState && state.leaveAsk) useRoomStore.setState({ leaveAsk: false });
});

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
import { fmt, lookup, subjectParticle, useLangStore } from "../i18n";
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
  joinResult: JoinResult | null;
  roomState: PartyRoomState | null;
  privateGameState: unknown;
  toast: string | null;
  // Bumps on every server "error" event, even when the message text repeats.
  // Screens that latch a local in-flight flag (e.g. Rummikub's `busy`) watch
  // this to release it when an action is rejected without a state change.
  errorSeq: number;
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
  reconnect: () => Promise<void>;
  send: (message: ClientToServerMessage) => void;
  leave: () => Promise<void>;
  clearToast: () => void;
  clearScreenError: () => void;
};

let transport = new ColyseusRoomTransport();
let unsubscribeTransport: (() => void) | null = null;
let errorCounter = 0;
// bumps whenever a relink loop must stop (success, give up, leave)
let relinkRun = 0;

const RELINK_EVERY_MS = 2000;
const RELINK_GIVE_UP_MS = 30_000;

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
    const reconnectToken = storage.getReconnectToken();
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
      storage.setReconnectToken(result.reconnectToken);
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
  pickerRequested: false,
  setPickerRequested(requested: boolean) {
    set({ pickerRequested: requested });
  },
  joinResult: null,
  roomState: null,
  privateGameState: null,
  toast: null,
  errorSeq: 0,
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
      storage.setReconnectToken(result.reconnectToken);
      set({ connectionState: "connected", joinResult: result });
    } catch (error) {
      // Rate limit / server trouble: say why in a toast and keep the form as typed.
      console.error("createRoom failed", error);
      set({ connectionState: "idle", toast: connectFailedText() });
    }
  },

  async joinRoom(roomCode: string, nickname: string, profile?: PlayerProfileInput & { resume?: boolean }) {
    storage.setNickname(nickname);
    set({ connectionState: "connecting", toast: null, screenError: null });
    try {
      transport = new ColyseusRoomTransport();
      bindTransport((event) => handleServerEvent(event, set, get), () => startRelink(set, get));
      const result = await transport.joinByCode({ roomCode, nickname, ...profile });
      storage.setReconnectToken(result.reconnectToken);
      set({ connectionState: "connected", joinResult: result });
    } catch (error) {
      if (error instanceof JoinRefusedError) return; // the error event already chose what to show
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

  async reconnect() {
    const reconnectToken = storage.getReconnectToken();
    if (!reconnectToken || get().connectionState === "connected") {
      return;
    }
    set({ connectionState: "connecting", reconnecting: true, toast: null, screenError: null });
    try {
      transport = new ColyseusRoomTransport();
      bindTransport((event) => handleServerEvent(event, set, get), () => startRelink(set, get));
      const result = await transport.reconnect({ reconnectToken });
      storage.setReconnectToken(result.reconnectToken);
      set({ connectionState: "connected", reconnecting: false, joinResult: result });
    } catch (error) {
      if (error instanceof JoinRefusedError) return;
      storage.clearReconnectToken();
      set({ connectionState: "idle", reconnecting: false, joinResult: null, roomState: null, privateGameState: null });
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

const goHomeUrl = (): void => {
  if (window.location.pathname !== "/") window.history.replaceState(null, "", "/");
};

const tr = (key: string, vars: Record<string, string | number> = {}): string =>
  fmt(lookup(useLangStore.getState().lang, key) ?? "", vars);

/** "지우가" / "민수가" (ko subject particle); plain name in English */
const subj = (name: string): string => (useLangStore.getState().lang === "ko" ? `${name}${subjectParticle(name)}` : name);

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
    case "seat_resumed":
      return notice.playerId === meId ? null : tr("notice.resumed", { name: subj(notice.nickname) });
    case "player_left":
      return tr("notice.left", { name: subj(notice.nickname) });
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
          : tr("notice.host.temp", { prev, host: subj(host) });
      }
      if (notice.reason === "returned") return mine ? tr("notice.host.back.me") : tr("notice.host.back", { host: subj(host) });
      if (mine) return tr("notice.host.me");
      return tr("notice.host.now", { host: subj(host) });
    }
  }
};

const handleServerEvent = (event: ServerEvent, set: SetStore, get: GetStore): void => {
  if (event.type === "room:joined") {
    storage.setReconnectToken(event.result.reconnectToken);
    set({ joinResult: event.result, connectionState: "connected" });
    return;
  }
  if (event.type === "room:state") {
    set({ roomState: event.state, connectionState: "connected" });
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
    // this seat now lives on another device: this one is done with the room
    relinkRun += 1;
    storage.clearReconnectToken();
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
    return;
  }
  if (event.type === "room:left") {
    // my own room:leave went through
    relinkRun += 1;
    storage.clearReconnectToken();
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
    errorCounter += 1;
    // A late or duplicate tap: the state it aimed at is gone. Nothing to say —
    // only release whatever in-flight lock was waiting on an answer.
    if (event.code === "STALE_ACTION") {
      set({ errorSeq: errorCounter });
      return;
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
      set({ errorSeq: errorCounter, connectionState: "idle", toast: errorText(event.code, event.message) });
      return;
    }
    if (terminal || (refusedJoin && event.code === "RECONNECT_FAILED")) {
      relinkRun += 1;
      storage.clearReconnectToken();
    }
    if (refusedJoin && event.code === "RECONNECT_FAILED" && get().reconnecting) {
      // boot-time reconnect with a token the room no longer knows: just land on the page
      set({ errorSeq: errorCounter, connectionState: "idle", reconnecting: false });
      return;
    }
    set({
      errorSeq: errorCounter,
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
      toast: terminal || refusedJoin ? null : errorText(event.code, event.message),
      screenError: { code: event.code, message: event.message, retryable: event.retryable },
    });
  }
};

/* Server error messages are Korean only: show our own localized line for the
   codes we know, and fall back to the server text. */
const errorText = (code: string, message: string): string =>
  lookup(useLangStore.getState().lang, `error.${code}`) ?? message;

const userMessage = (error: unknown): string => {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return connectFailedText();
};

const connectFailedText = (): string =>
  lookup(useLangStore.getState().lang, "toast.connectFailed") ?? "";

/* Colyseus matchmake failures arrive as plain Error messages (English,
   internal wording). Map the known ones onto our ErrorCodes so the state
   screen shows a proper localized page instead of the raw string. */
const joinErrorCode = (error: unknown): string | undefined => {
  const msg = error instanceof Error ? error.message : "";
  if (/no rooms found/i.test(msg)) return "ROOM_NOT_FOUND";
  if (/is full|locked|max.*clients/i.test(msg)) return "ROOM_FULL";
  return undefined;
};

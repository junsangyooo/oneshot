import { vi } from "vitest";
import type { ErrorCode, ErrorDetail, GameId, JoinResult, PartyRoomState, RoomNotice } from "@oneshot/shared";
import { PartyRoomCore } from "../../src/rooms/PartyRoomCore";

// The one PartyRoomCore harness for room-level tests: every callback is
// recorded. Use with vi.useFakeTimers() so join order (joinedAt) and grace
// periods are well defined (join() advances the clock 10 ms).

export type RoomHarness = {
  core: PartyRoomCore;
  states: PartyRoomState[];
  privates: Array<{ playerId: string; state: unknown }>;
  errors: Array<{ playerId: string; code: ErrorCode; message: string; clientActionId?: string; detail?: ErrorDetail }>;
  acks: Array<{ playerId: string; clientActionId: string; actionSeq: number }>;
  notices: RoomNotice[];
  nudges: Array<{ playerId: string; fromPlayerId: string }>;
  dropped: Array<{ playerId: string; reason: string }>;
  kicked: string[];
  closed: { count: number };
  /** Everything recorded so far is forgotten (count only what comes next). */
  clear(): void;
};

export const createRoomHarness = (roomCode = "ABCD"): RoomHarness => {
  const core = new PartyRoomCore({
    roomId: `room-${roomCode}`,
    roomCode,
    sessionSecret: "test-secret-value",
    now: () => Date.now(),
  });
  const h: RoomHarness = {
    core,
    states: [],
    privates: [],
    errors: [],
    acks: [],
    notices: [],
    nudges: [],
    dropped: [],
    kicked: [],
    closed: { count: 0 },
    clear() {
      h.states.length = 0;
      h.privates.length = 0;
      h.errors.length = 0;
      h.acks.length = 0;
      h.notices.length = 0;
      h.nudges.length = 0;
      h.dropped.length = 0;
      h.kicked.length = 0;
    },
  };
  core.setCallbacks({
    broadcastRoomState: (state) => h.states.push(state),
    sendPrivateState: (playerId, state) => h.privates.push({ playerId, state }),
    sendError: (playerId, code, message, clientActionId, detail) =>
      h.errors.push({ playerId, code, message, clientActionId, detail }),
    sendAck: (playerId, clientActionId, actionSeq) => h.acks.push({ playerId, clientActionId, actionSeq }),
    kickPlayer: (playerId) => h.kicked.push(playerId),
    closeRoom: () => {
      h.closed.count += 1;
    },
    broadcastNotice: (notice) => h.notices.push(notice),
    sendNudge: (playerId, fromPlayerId) => h.nudges.push({ playerId, fromPlayerId }),
    dropConnection: (playerId, reason) => h.dropped.push({ playerId, reason }),
  });
  return h;
};

export const joinRoom = (h: RoomHarness, nickname: string, extra: { resume?: boolean } = {}): JoinResult => {
  vi.advanceTimersByTime(10);
  const outcome = h.core.join({ nickname, ...extra });
  if (!outcome.ok) throw new Error(`join failed: ${outcome.code}`);
  return outcome.result;
};

let actionCounter = 0;
/** Sends a game:action; returns its clientActionId. */
export const sendAction = (
  h: RoomHarness,
  playerId: string,
  type: string,
  payload?: unknown,
  extra: { basedOnSeq?: number; id?: string } = {},
): string => {
  actionCounter += 1;
  const clientActionId = extra.id ?? `act-${actionCounter}`;
  h.core.handleMessage(playerId, {
    type: "game:action",
    action: { type, payload, clientActionId, ...(extra.basedOnSeq !== undefined ? { basedOnSeq: extra.basedOnSeq } : {}) },
  });
  return clientActionId;
};

/** Host picks `gameId` (with options) and starts it. */
export const startRoomGame = (
  h: RoomHarness,
  hostId: string,
  gameId: GameId,
  options: Record<string, unknown> = {},
): PartyRoomState => {
  h.core.handleMessage(hostId, { type: "room:selectGame", gameId, options });
  h.core.handleMessage(hostId, { type: "room:startGame" });
  return h.core.toState();
};

export const lastErrorCode = (h: RoomHarness): ErrorCode | undefined => h.errors[h.errors.length - 1]?.code;

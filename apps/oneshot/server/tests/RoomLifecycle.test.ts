import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoomHarness, joinRoom, lastErrorCode, startRoomGame } from "./helpers/room";
import { LONG_DISCONNECTED_MS, MAX_ROOM_MEMBERS } from "../src/rooms/PartyRoomCore";

// Room lifecycle (protocol 4): no game picked in a new room, [한 판 더] as one
// message, long-gone seats sit a game out, the member cap lets the longest-gone
// go, and a leave made while the link was down.

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

describe("OWNER: a new room has no game picked", () => {
  it("selectedGameId starts null: nothing to start, no start block, the summary says so", () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    const state = h.core.toState();
    // was: "kinggame" — a game a room of one cannot play
    expect(state.selectedGameId).toBeNull();
    expect(state.startBlock).toBeNull();
    expect(state.tableIds).toBeNull();
    expect(h.core.toSummary().selectedGameId).toBeNull();

    joinRoom(h, "guest");
    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    expect(lastErrorCode(h)).toBe("GAME_NOT_FOUND");
    expect(h.core.toState().phase).toBe("lobby");
  });
});

describe("ASM-A7 room:replay — [한 판 더] in one message", () => {
  const finishChess = (options: Record<string, unknown> = {}) => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    const guest = joinRoom(h, "guest");
    startRoomGame(h, host.playerId, "chess", options);
    h.core.handleMessage(guest.playerId, { type: "room:forfeit" });
    expect(h.core.toState().phase).toBe("results");
    h.clear();
    return { h, host, guest };
  };

  it("goes from results straight into the same game: one broadcast, never a lobby state", () => {
    const { h, host } = finishChess({ minutes: 5, incrementSeconds: 3 });
    h.core.handleMessage(host.playerId, { type: "room:replay" });
    expect(h.errors).toEqual([]);
    expect(h.states.map((state) => state.phase)).toEqual(["game"]);
    const state = h.core.toState();
    expect(state.activeGame?.gameId).toBe("chess");
    expect(state.selectedGameOptions).toMatchObject({ minutes: 5, incrementSeconds: 3 });
  });

  it("a rematch with picked colours swaps them on the server and keeps the swap in the room", () => {
    const h0 = createRoomHarness();
    const host = joinRoom(h0, "host");
    const guest = joinRoom(h0, "guest");
    startRoomGame(h0, host.playerId, "chess", { minutes: 0, whitePlayerId: host.playerId, blackPlayerId: guest.playerId });
    h0.core.handleMessage(guest.playerId, { type: "room:forfeit" });
    h0.core.handleMessage(host.playerId, { type: "room:replay" });
    expect(h0.core.toState().selectedGameOptions).toMatchObject({
      whitePlayerId: guest.playerId,
      blackPlayerId: host.playerId,
    });
    const pub = h0.core.toState().activeGame?.publicState as { white?: { playerId?: string }; players?: unknown };
    expect(JSON.stringify(pub)).toContain(guest.playerId);
  });

  it("gomoku: a picked black passes to the other side; random stays random", () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    const guest = joinRoom(h, "guest");
    startRoomGame(h, host.playerId, "gomoku", { rule: "free", turnSeconds: 0, black: "host" });
    h.core.handleMessage(guest.playerId, { type: "room:forfeit" });
    h.core.handleMessage(host.playerId, { type: "room:replay" });
    expect(h.core.toState().selectedGameOptions).toMatchObject({ black: "guest" });
  });

  it("only the host, only on the results screen (a second tap is STALE_ACTION)", () => {
    const { h, host, guest } = finishChess();
    h.core.handleMessage(guest.playerId, { type: "room:replay" });
    expect(lastErrorCode(h)).toBe("HOST_ONLY");
    h.core.handleMessage(host.playerId, { type: "room:replay" });
    h.core.handleMessage(host.playerId, { type: "room:replay" });
    expect(lastErrorCode(h)).toBe("STALE_ACTION");
    expect(h.core.toState().phase).toBe("game");
  });

  it("refused with the start-block reason, and the room stays on the results screen", () => {
    const { h, host, guest } = finishChess();
    h.core.handleMessage(guest.playerId, { type: "room:leave" });
    h.clear();
    h.core.handleMessage(host.playerId, { type: "room:replay" });
    expect(lastErrorCode(h)).toBe("NOT_ENOUGH_PLAYERS");
    expect(h.core.toState().phase).toBe("results");
    expect(h.states).toEqual([]);
  });
});

describe("N15 seats gone a long time sit the next game out", () => {
  it(`a member disconnected ≥ ${LONG_DISCONNECTED_MS / 1000} s at the start watches it; the seat (and resume) stays`, () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    const a = joinRoom(h, "a");
    const gone = joinRoom(h, "gone");
    h.core.markReconnecting(gone.playerId);
    vi.advanceTimersByTime(LONG_DISCONNECTED_MS);
    const state = startRoomGame(h, host.playerId, "dice");
    expect(state.phase).toBe("game");
    expect(Object.keys(state.players).sort()).toEqual([host.playerId, a.playerId].sort());
    expect(state.spectators?.[gone.playerId]?.sittingOut).toBe(true);
    // coming back mid-game: they watch, their seat in the room is intact
    expect(h.core.reconnect({ reconnectToken: gone.reconnectToken })).toMatchObject({ ok: true });
    expect(h.core.toState().spectators?.[gone.playerId]?.connectionStatus).toBe("online");
  });

  it("a short drop (a refresh) still plays", () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    const a = joinRoom(h, "a");
    h.core.markReconnecting(a.playerId);
    vi.advanceTimersByTime(LONG_DISCONNECTED_MS - 1000);
    const state = startRoomGame(h, host.playerId, "dice");
    expect(Object.keys(state.players)).toContain(a.playerId);
  });

  it("never when it would leave too few to start (the game starts as before)", () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    const gone = joinRoom(h, "gone");
    h.core.markReconnecting(gone.playerId);
    vi.advanceTimersByTime(LONG_DISCONNECTED_MS * 2);
    const state = startRoomGame(h, host.playerId, "kinggame");
    expect(state.phase).toBe("game");
    expect(Object.keys(state.players)).toContain(gone.playerId);
  });

  it("the sit-out ends with that game like any other", () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    joinRoom(h, "a");
    const gone = joinRoom(h, "gone");
    h.core.markReconnecting(gone.playerId);
    vi.advanceTimersByTime(LONG_DISCONNECTED_MS);
    startRoomGame(h, host.playerId, "chess");
    const [white] = h.core.toState().activeGame?.playerIds ?? [];
    h.core.handleMessage(white!, { type: "room:forfeit" });
    expect(h.core.toState().phase).toBe("results");
    expect(h.core.toState().players[gone.playerId]?.sittingOut).toBeFalsy();
  });
});

describe("N15 the member cap lets the longest-gone seat go", () => {
  it(`at ${MAX_ROOM_MEMBERS} members a newcomer replaces the member disconnected longest`, () => {
    const h = createRoomHarness();
    const seats = Array.from({ length: MAX_ROOM_MEMBERS }, (_, index) => joinRoom(h, `p${index}`));
    h.core.markReconnecting(seats[5]!.playerId);
    vi.advanceTimersByTime(1000);
    h.core.markReconnecting(seats[9]!.playerId);
    h.clear();
    const newcomer = h.core.join({ nickname: "late" });
    expect(newcomer.ok).toBe(true);
    const state = h.core.toState();
    expect(Object.keys(state.players)).toHaveLength(MAX_ROOM_MEMBERS);
    expect(state.players[seats[5]!.playerId]).toBeUndefined();
    expect(state.players[seats[9]!.playerId]).toBeDefined();
    expect(h.notices).toContainEqual({ kind: "player_left", playerId: seats[5]!.playerId, nickname: "p5" });
  });

  it("nobody disconnected: still ROOM_FULL; disconnected seats below the cap are kept", () => {
    const h = createRoomHarness();
    const seats = Array.from({ length: MAX_ROOM_MEMBERS }, (_, index) => joinRoom(h, `p${index}`));
    expect(h.core.join({ nickname: "late" })).toMatchObject({ ok: false, code: "ROOM_FULL" });
    h.core.handleMessage(seats[0]!.playerId, { type: "room:leave" });
    h.core.markReconnecting(seats[1]!.playerId);
    vi.advanceTimersByTime(LONG_DISCONNECTED_MS * 10);
    expect(h.core.join({ nickname: "late" }).ok).toBe(true);
    expect(h.core.toState().players[seats[1]!.playerId]).toBeDefined();
  });
});

describe("N7 leave with a token (join option leave: true)", () => {
  it("removes the seat without bringing it online; only player_left is told", () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    const guest = joinRoom(h, "guest");
    h.core.markReconnecting(guest.playerId);
    h.clear();
    expect(h.core.leaveWithToken(guest.reconnectToken)).toEqual({ ok: true });
    expect(h.core.toState().players[guest.playerId]).toBeUndefined();
    expect(h.notices).toEqual([{ kind: "player_left", playerId: guest.playerId, nickname: "guest" }]);
    expect(h.states.every((state) => state.players[guest.playerId]?.connectionStatus !== "online")).toBe(true);
    // the token is spent
    expect(h.core.leaveWithToken(guest.reconnectToken)).toMatchObject({ ok: false, code: "RECONNECT_FAILED" });
    expect(h.core.reconnect({ reconnectToken: guest.reconnectToken })).toMatchObject({ ok: false });
    expect(h.core.toState().players[host.playerId]).toBeDefined();
  });

  it("a token a resume pushed out cannot leave for the new device (SEAT_TAKEN_OVER)", () => {
    const h = createRoomHarness();
    joinRoom(h, "host");
    const guest = joinRoom(h, "guest");
    h.core.markReconnecting(guest.playerId);
    expect(h.core.join({ nickname: "guest", resume: true }).ok).toBe(true);
    expect(h.core.leaveWithToken(guest.reconnectToken)).toMatchObject({ ok: false, code: "SEAT_TAKEN_OVER" });
    expect(h.core.toState().players[guest.playerId]).toBeDefined();
  });

  it("the last member leaving this way closes the room", () => {
    const h = createRoomHarness();
    const solo = joinRoom(h, "solo");
    h.core.markReconnecting(solo.playerId);
    expect(h.core.leaveWithToken(solo.reconnectToken)).toEqual({ ok: true });
    expect(h.closed.count).toBe(1);
  });
});

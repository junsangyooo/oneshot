import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LONG_DISCONNECTED_MS } from "../src/rooms/PartyRoomCore";
import { createRoomHarness, joinRoom } from "./helpers/room";

// Members gone ≥ LONG_DISCONNECTED_MS sit the next game out on their own, so
// the lobby's start lock must not count them as "too many" either (the server
// would start; the lobby asked for watchers it doesn't need).

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("start lock vs long-disconnected members", () => {
  it("sudoku (max 8) with 9 members, one gone a minute: not blocked, and it starts with 8", () => {
    const h = createRoomHarness();
    const ids = Array.from({ length: 9 }, (_, i) => joinRoom(h, `p${i + 1}`).playerId);
    h.core.handleMessage(ids[0]!, { type: "room:selectGame", gameId: "sudoku" });
    expect(h.core.toState().startBlock).toMatchObject({ reason: "TOO_MANY_PLAYERS", seated: 9 });

    h.core.markReconnecting(ids[8]!);
    expect(h.core.toState().startBlock).toMatchObject({ reason: "TOO_MANY_PLAYERS" }); // just dropped: still counts
    vi.advanceTimersByTime(LONG_DISCONNECTED_MS);
    expect(h.core.toState().startBlock).toBeNull();

    h.core.handleMessage(ids[0]!, { type: "room:startGame" });
    const state = h.core.toState();
    expect(state.phase).toBe("game");
    expect(state.activeGame?.playerIds).toHaveLength(8);
    expect(state.activeGame?.playerIds).not.toContain(ids[8]);
  });

  it("two members over, one gone: still blocked, asking for one watcher", () => {
    const h = createRoomHarness();
    const ids = Array.from({ length: 10 }, (_, i) => joinRoom(h, `p${i + 1}`).playerId);
    h.core.handleMessage(ids[0]!, { type: "room:selectGame", gameId: "sudoku" });
    h.core.markReconnecting(ids[9]!);
    vi.advanceTimersByTime(LONG_DISCONNECTED_MS);
    expect(h.core.toState().startBlock).toMatchObject({ reason: "TOO_MANY_PLAYERS", seated: 9, maxPlayers: 8 });
  });
});

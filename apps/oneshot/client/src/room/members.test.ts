import { describe, expect, it } from "vitest";
import type { PartyRoomState, PublicPlayerState } from "@oneshot/shared";
import { faceOf, playerName, rowFace } from "./members";

const member = (id: string, over: Partial<PublicPlayerState> = {}): PublicPlayerState =>
  ({
    id,
    nickname: id.toUpperCase(),
    avatarKey: "01",
    seatIndex: 0,
    joinedAt: 0,
    isHost: false,
    connectionStatus: "online",
    ...over,
  }) as PublicPlayerState;

const room = (over: Partial<PartyRoomState> = {}): PartyRoomState =>
  ({
    roomCode: "ABCD",
    phase: "results",
    players: { a: member("a"), b: member("b", { connectionStatus: "reconnecting" }) },
    spectators: { s: member("s") },
    activeGame: {
      gameId: "dice",
      departed: { d: { nickname: "Gone", avatarKey: "03" } },
      forfeits: [{ id: "f", nickname: "Quit", avatarKey: "04", at: 1 }],
    },
    ...over,
  }) as unknown as PartyRoomState;

describe("faces of a game's players", () => {
  it("looks a player up in the seats, the watchers, the departed, then the forfeits", () => {
    const state = room();
    expect(faceOf(state, "a")?.nickname).toBe("A");
    expect(faceOf(state, "s")?.nickname).toBe("S");
    expect(faceOf(state, "d")).toMatchObject({ nickname: "Gone", avatarKey: "03", offline: false });
    expect(faceOf(state, "f")).toMatchObject({ nickname: "Quit", avatarKey: "04" });
    expect(faceOf(state, "nobody")).toBeNull();
    expect(playerName(state, "nobody")).toBe("—");
  });

  it("calls a seat whose link is down disconnected (the server's status is reconnecting, never offline)", () => {
    const state = room();
    expect(faceOf(state, "b")?.offline).toBe(true);
    expect(faceOf(state, "a")?.offline).toBe(false);
  });

  it("gives a result row its face and marks me", () => {
    expect(rowFace(room(), "b", "b")).toEqual({ id: "b", nickname: "B", avatarKey: "01", me: true, offline: true });
    expect(rowFace(room(), "zz", "a")).toEqual({ id: "zz", nickname: "—", avatarKey: null, me: false, offline: false });
  });
});

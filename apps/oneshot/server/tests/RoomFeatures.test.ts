import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AlloutPublicState,
  ErrorCode,
  KingGamePublicState,
  PartyRoomState,
  RoomNotice,
  UpstagePublicState,
} from "@oneshot/shared";
import { SKIP_DISCONNECTED_GRACE_MS, SKIP_UNRESPONSIVE_GRACE_MS } from "@oneshot/shared";
import { HOST_NOTICE_GRACE_MS, PartyRoomCore } from "../src/rooms/PartyRoomCore";

// Room-level features: leave / host transfer / sit-out + maxPlayers /
// spectators / setup→lobby / resume (seat takeover) / notices / summary /
// STALE_ACTION / the server tick / host skip + nudge.
//
// The clock is vitest's fake system time, shared by the room (`now`) and the
// game modules (Date.now), so grace periods and turn deadlines line up.

type Harness = {
  core: PartyRoomCore;
  errors: Array<{ playerId: string; code: ErrorCode; clientActionId?: string }>;
  notices: RoomNotice[];
  privateTo: string[];
  nudges: Array<{ playerId: string; fromPlayerId: string }>;
  dropped: Array<{ playerId: string; reason: string }>;
  kicked: string[];
  closed: { count: number };
  states: PartyRoomState[];
};

const createHarness = (): Harness => {
  const core = new PartyRoomCore({
    roomId: "room-features",
    roomCode: "ABCDE",
    sessionSecret: "test-secret-value",
    now: () => Date.now(),
  });
  const h: Harness = {
    core,
    errors: [],
    notices: [],
    privateTo: [],
    nudges: [],
    dropped: [],
    kicked: [],
    closed: { count: 0 },
    states: [],
  };
  core.setCallbacks({
    broadcastRoomState: (state) => h.states.push(state),
    sendPrivateState: (playerId) => h.privateTo.push(playerId),
    sendError: (playerId, code, _message, clientActionId) => h.errors.push({ playerId, code, clientActionId }),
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

const join = (h: Harness, nickname: string) => {
  // distinct joinedAt per member → a well-defined join order
  vi.advanceTimersByTime(10);
  const outcome = h.core.join({ nickname });
  if (!outcome.ok) throw new Error(`join failed: ${outcome.code}`);
  return outcome.result;
};

let actionCounter = 0;
const action = (h: Harness, playerId: string, type: string, payload?: unknown, extra?: { basedOnSeq?: number; id?: string }) => {
  actionCounter += 1;
  h.core.handleMessage(playerId, {
    type: "game:action",
    action: { type, payload, clientActionId: extra?.id ?? `a${actionCounter}`, basedOnSeq: extra?.basedOnSeq },
  });
};

const lastCode = (h: Harness): ErrorCode | undefined => h.errors[h.errors.length - 1]?.code;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("room:leave", () => {
  it("removes the seat for good and tells the room", () => {
    const h = createHarness();
    const host = join(h, "host");
    const guest = join(h, "guest");

    h.core.handleMessage(guest.playerId, { type: "room:leave" });

    const state = h.core.toState();
    expect(Object.keys(state.players)).toEqual([host.playerId]);
    expect(h.dropped).toEqual([{ playerId: guest.playerId, reason: "left" }]);
    expect(h.notices).toContainEqual({ kind: "player_left", playerId: guest.playerId, nickname: "guest" });
    // the seat is gone: the old token cannot bring it back
    expect(h.core.reconnect({ reconnectToken: guest.reconnectToken })).toMatchObject({
      ok: false,
      code: "RECONNECT_FAILED",
    });
  });

  it("a leaving host hands the room to the next member in join order", () => {
    const h = createHarness();
    const a = join(h, "a");
    const b = join(h, "b");
    const c = join(h, "c");

    h.core.handleMessage(a.playerId, { type: "room:leave" });

    let state = h.core.toState();
    expect(state.hostPlayerId).toBe(b.playerId);
    expect(state.players[b.playerId]?.isHost).toBe(true);
    expect(h.notices).toContainEqual({
      kind: "host_changed",
      hostPlayerId: b.playerId,
      previousHostPlayerId: null, // the old host is no longer in the room
      temporary: false,
      reason: "left",
    });

    // "next" wraps around: the last joiner hands over to the earliest one
    h.core.handleMessage(b.playerId, { type: "room:transferHost", playerId: c.playerId });
    h.core.handleMessage(c.playerId, { type: "room:leave" });
    state = h.core.toState();
    expect(state.hostPlayerId).toBe(b.playerId);
  });

  it("closes the room when the last member leaves", () => {
    const h = createHarness();
    const host = join(h, "host");
    h.core.handleMessage(host.playerId, { type: "room:leave" });
    expect(h.closed.count).toBe(1);
  });

  it("leaving mid-game drops the player from the game roster (no ghost)", () => {
    const h = createHarness();
    const host = join(h, "host");
    const b = join(h, "b");
    const c = join(h, "c");
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "allout" });
    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    action(h, host.playerId, "allout:configure", { totalRounds: 1, bankruptcyOn: false, bankruptcyLimit: 15 });

    h.core.handleMessage(c.playerId, { type: "room:leave" });

    const state = h.core.toState();
    const pub = state.activeGame?.publicState as AlloutPublicState;
    expect(pub.players.map((p) => p.playerId).sort()).toEqual([host.playerId, b.playerId].sort());
    expect(JSON.stringify(pub)).not.toContain(c.playerId);
    expect(state.activeGame?.playerIds).not.toContain(c.playerId);
  });
});

describe("room:transferHost", () => {
  it("lets only the host hand the room over, to a connected member, outside a game", () => {
    const h = createHarness();
    const host = join(h, "host");
    const guest = join(h, "guest");
    const third = join(h, "third");

    h.core.handleMessage(guest.playerId, { type: "room:transferHost", playerId: third.playerId });
    expect(lastCode(h)).toBe("HOST_ONLY");

    h.core.markReconnecting(third.playerId);
    h.core.handleMessage(host.playerId, { type: "room:transferHost", playerId: third.playerId });
    expect(lastCode(h)).toBe("INVALID_ACTION"); // not to a dropped member

    h.core.handleMessage(host.playerId, { type: "room:transferHost", playerId: guest.playerId });
    const state = h.core.toState();
    expect(state.hostPlayerId).toBe(guest.playerId);
    expect(state.players[guest.playerId]?.isHost).toBe(true);
    expect(state.players[host.playerId]?.isHost).toBe(false);
    expect(h.notices).toContainEqual({
      kind: "host_changed",
      hostPlayerId: guest.playerId,
      previousHostPlayerId: host.playerId,
      temporary: false,
      reason: "transferred",
    });

    // not during a game
    h.core.handleMessage(guest.playerId, { type: "room:selectGame", gameId: "kinggame" });
    h.core.handleMessage(guest.playerId, { type: "room:startGame" });
    h.core.handleMessage(guest.playerId, { type: "room:transferHost", playerId: host.playerId });
    expect(lastCode(h)).toBe("INVALID_ACTION");
    expect(h.core.toState().hostPlayerId).toBe(guest.playerId);
  });
});

describe("temporary host notice", () => {
  const hostChanges = (h: Harness) => h.notices.filter((n) => n.kind === "host_changed");

  it("announces the stand-in once the grace has passed, and the return when they are back", () => {
    const h = createHarness();
    const host = join(h, "host");
    const guest = join(h, "guest");

    h.core.markReconnecting(host.playerId);
    // the stand-in runs the room at once; the room is told after the grace
    expect(h.core.toState().temporaryHostPlayerId).toBe(guest.playerId);
    expect(hostChanges(h)).toHaveLength(0);
    vi.advanceTimersByTime(HOST_NOTICE_GRACE_MS - 100);
    h.core.tick();
    expect(hostChanges(h)).toHaveLength(0);
    vi.advanceTimersByTime(100);
    h.core.tick();
    expect(h.notices).toContainEqual({
      kind: "host_changed",
      hostPlayerId: guest.playerId,
      previousHostPlayerId: host.playerId,
      temporary: true,
      reason: "disconnected",
    });
    h.core.tick();
    expect(hostChanges(h)).toHaveLength(1);

    h.core.reconnect({ reconnectToken: host.reconnectToken });
    expect(h.notices).toContainEqual({
      kind: "host_changed",
      hostPlayerId: host.playerId,
      previousHostPlayerId: guest.playerId,
      temporary: false,
      reason: "returned",
    });
    // no notice for the very first host
    expect(hostChanges(h)).toHaveLength(2);
  });

  it("a host refresh (back within the grace) tells the room nothing", () => {
    const h = createHarness();
    const host = join(h, "host");
    const guest = join(h, "guest");

    h.core.markReconnecting(host.playerId);
    expect(h.core.toState().temporaryHostPlayerId).toBe(guest.playerId);
    vi.advanceTimersByTime(200);
    h.core.reconnect({ reconnectToken: host.reconnectToken });
    expect(h.core.toState().temporaryHostPlayerId).toBeNull();
    vi.advanceTimersByTime(HOST_NOTICE_GRACE_MS * 2);
    h.core.tick();
    expect(hostChanges(h)).toHaveLength(0);
  });
});

describe("sit out lasts one game", () => {
  const playDice = (h: Harness, ids: string[], hostId: string) => {
    h.core.handleMessage(hostId, { type: "room:startGame" });
    action(h, hostId, "dice:configure", { totalRounds: 1 });
    for (const id of ids) action(h, id, "dice:roll");
    if (h.core.toState().phase === "game") action(h, hostId, "dice:nextRound");
    expect(h.core.toState().phase).toBe("results");
  };

  it("the sitter is seated again when the game ends, and plays the rematch", () => {
    const h = createHarness();
    const host = join(h, "host");
    const b = join(h, "b");
    const sitter = join(h, "sitter");
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "dice" });
    h.core.handleMessage(sitter.playerId, { type: "room:sitOut", sitOut: true });
    playDice(h, [host.playerId, b.playerId], host.playerId);

    expect(h.core.toState().players[sitter.playerId]?.sittingOut).toBe(false);
    // "한 판 더": back to the lobby and straight in
    h.core.handleMessage(host.playerId, { type: "room:returnToLobby" });
    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    const state = h.core.toState();
    expect(state.activeGame?.playerIds).toContain(sitter.playerId);
    expect(state.spectatorCount).toBe(0);
  });

  it("stays while a capped game is over its cap (someone has to watch for it to start)", () => {
    const h = createHarness();
    const host = join(h, "host");
    const others = Array.from({ length: 16 }, (_, i) => join(h, `p${i}`));
    const sitter = others[15]!;
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "allout" }); // max 16 (tile is hidden: coming_soon)
    h.core.handleMessage(sitter.playerId, { type: "room:sitOut", sitOut: true });
    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    expect(h.core.toState().phase).toBe("game");
    // out of the setup step, back to the lobby: the same seventeen, the same game
    h.core.handleMessage(host.playerId, { type: "room:returnToLobby" });
    expect(h.core.toState().players[sitter.playerId]?.sittingOut).toBe(true);
    expect(h.core.toState().startBlock).toBeNull();
    // a game that seats everyone clears the leftover sit-out
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "dice" });
    expect(h.core.toState().players[sitter.playerId]?.sittingOut).toBe(false);
  });
});

describe("maxPlayers + sit out", () => {
  it("blocks start while more are seated than the game allows, until someone sits out", () => {
    const h = createHarness();
    const host = join(h, "host");
    const others = Array.from({ length: 16 }, (_, i) => join(h, `p${i}`));
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "allout" }); // max 16 (tile is hidden: coming_soon)

    expect(h.core.toState().startBlock).toEqual({
      reason: "TOO_MANY_PLAYERS",
      seated: 17,
      minPlayers: 2,
      maxPlayers: 16,
    });
    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    expect(lastCode(h)).toBe("TOO_MANY_PLAYERS");
    expect(h.core.toState().phase).toBe("lobby");

    const sitter = others[15]!;
    h.core.handleMessage(sitter.playerId, { type: "room:sitOut", sitOut: true });
    expect(h.core.toState().players[sitter.playerId]?.sittingOut).toBe(true);
    expect(h.core.toState().startBlock).toBeNull();

    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    const state = h.core.toState();
    expect(state.phase).toBe("game");
    // `players` is exactly the table; the sitter watches
    expect(Object.keys(state.players)).toHaveLength(16);
    expect(state.players[sitter.playerId]).toBeUndefined();
    expect(state.spectators?.[sitter.playerId]?.sittingOut).toBe(true);
    expect(state.spectatorCount).toBe(1);
    expect(state.activeGame?.playerIds).toHaveLength(16);
    expect(state.activeGame?.playerIds).not.toContain(sitter.playerId);
    // the game itself never heard of the sitter
    expect(JSON.stringify(state.activeGame?.publicState)).not.toContain(sitter.playerId);
  });

  it("reports NOT_ENOUGH_PLAYERS when too many sit out; only the host may sit others out", () => {
    const h = createHarness();
    const host = join(h, "host");
    const b = join(h, "b");
    const c = join(h, "c");
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "upstage" }); // min 3
    expect(h.core.toState().startBlock).toBeNull();

    h.core.handleMessage(b.playerId, { type: "room:sitOut", sitOut: true, playerId: c.playerId });
    expect(lastCode(h)).toBe("HOST_ONLY");

    h.core.handleMessage(host.playerId, { type: "room:sitOut", sitOut: true, playerId: c.playerId });
    expect(h.core.toState().startBlock).toMatchObject({ reason: "NOT_ENOUGH_PLAYERS", seated: 2, minPlayers: 3 });
    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    expect(lastCode(h)).toBe("NOT_ENOUGH_PLAYERS");

    h.core.handleMessage(c.playerId, { type: "room:sitOut", sitOut: false });
    expect(h.core.toState().startBlock).toBeNull();
  });
});

describe("spectators (late joiners)", () => {
  const startAllout = (h: Harness) => {
    const host = join(h, "host");
    const guest = join(h, "guest");
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "allout" });
    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    action(h, host.playerId, "allout:configure", { totalRounds: 1, bankruptcyOn: false, bankruptcyLimit: 15 });
    return { host, guest };
  };

  it("a join during a game watches: public state only, no game actions", () => {
    const h = createHarness();
    const { host, guest } = startAllout(h);

    const late = join(h, "late");
    let state = h.core.toState();
    expect(state.players[late.playerId]).toBeUndefined();
    expect(state.spectators?.[late.playerId]?.nickname).toBe("late");
    expect(state.spectatorCount).toBe(1);
    expect(Object.keys(state.players).sort()).toEqual([host.playerId, guest.playerId].sort());

    // never any private state — not in the snapshot, not in broadcasts
    expect(h.core.getPrivateStateFor(late.playerId)).toBeUndefined();
    expect(h.core.getPrivateStateFor(host.playerId)).toBeDefined();
    h.privateTo.length = 0;
    action(h, host.playerId, "allout:proposeEnd");
    expect(h.privateTo).not.toContain(late.playerId);
    expect(h.privateTo).toContain(guest.playerId);

    // a spectator cannot act (here: cannot vote the game away)
    action(h, late.playerId, "allout:voteEnd", { agree: true });
    expect(lastCode(h)).toBe("STALE_ACTION"); // refused silently (F4)
    state = h.core.toState();
    expect(state.phase).toBe("game");
    const pub = state.activeGame?.publicState as AlloutPublicState;
    expect(pub.endVote?.connectedCount).toBe(2); // the watcher is not in the base
  });

  it("seats the watcher when the game is over — before the next game's first random step", () => {
    const h = createHarness();
    const { host, guest } = startAllout(h);
    const late = join(h, "late");

    // end vote passes → straight back to the lobby
    action(h, host.playerId, "allout:proposeEnd");
    action(h, guest.playerId, "allout:voteEnd", { agree: true });
    let state = h.core.toState();
    expect(state.phase).toBe("lobby");
    expect(state.players[late.playerId]?.nickname).toBe("late");
    expect(state.spectatorCount).toBe(0);

    // next game: the late joiner is dealt in from the very start (setup)
    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    state = h.core.toState();
    expect(state.activeGame?.playerIds).toContain(late.playerId);
    const pub = state.activeGame?.publicState as AlloutPublicState;
    expect(pub.phase).toBe("setup");
    expect(pub.players.map((p) => p.playerId)).toContain(late.playerId);
  });

  it("room summary says a join now would watch", () => {
    const h = createHarness();
    startAllout(h);
    expect(h.core.toSummary()).toMatchObject({ phase: "game", joinsAsSpectator: true, playerCount: 2 });
    join(h, "late");
    expect(h.core.toSummary()).toMatchObject({ playerCount: 3, spectatorCount: 1 });
  });
});

describe("a join during the setup step is seated (UX QA ux: late by seconds, not a whole game)", () => {
  const startSetup = (h: Harness, gameId: "upstage" | "allout", names: string[]) => {
    const ids = names.map((name) => join(h, name));
    h.core.handleMessage(ids[0]!.playerId, { type: "room:selectGame", gameId });
    h.core.handleMessage(ids[0]!.playerId, { type: "room:startGame" });
    return ids;
  };

  it("nothing dealt yet: the newcomer gets a seat, private state and a place in the deal", () => {
    const h = createHarness();
    const [host, , third] = startSetup(h, "upstage", ["host", "b", "c"]);
    expect((h.core.toState().activeGame?.publicState as UpstagePublicState).phase).toBe("setup");
    expect(h.core.toSummary()).toMatchObject({ phase: "game", joinsAsSpectator: false });

    // a dropped seat at the table does not stop the restart (it is re-marked as gone)
    h.core.markReconnecting(third!.playerId);
    const late = join(h, "late");
    let state = h.core.toState();
    expect(state.players[late.playerId]?.nickname).toBe("late");
    expect(state.spectators?.[late.playerId]).toBeUndefined();
    expect(state.activeGame?.playerIds).toHaveLength(4);
    expect(state.activeGame?.playerIds).toContain(late.playerId);
    const pub = state.activeGame?.publicState as UpstagePublicState;
    expect(pub.phase).toBe("setup");
    expect(pub.players.map((p) => p.playerId)).toContain(late.playerId);
    expect(h.core.getPrivateStateFor(late.playerId)).toBeDefined();

    // the host's configure (sent from the setup screen) deals four hands
    action(h, host!.playerId, "upstage:configure", { penalty: false, totalHands: 1, turnSeconds: 0 });
    state = h.core.toState();
    expect(lastCode(h)).toBeUndefined();
    expect((state.activeGame?.publicState as UpstagePublicState).phase).not.toBe("setup");
    expect((state.activeGame?.publicState as UpstagePublicState).players).toHaveLength(4);

    // dealt: from here a join watches again
    expect(h.core.toSummary()).toMatchObject({ joinsAsSpectator: true });
    const later = join(h, "later");
    state = h.core.toState();
    expect(state.players[later.playerId]).toBeUndefined();
    expect(state.spectators?.[later.playerId]?.nickname).toBe("later");
  });

  it("a capped game that is full keeps the newcomer watching", () => {
    const h = createHarness();
    // allout seats 16 (tile, the old example, is hidden: coming_soon)
    startSetup(h, "allout", Array.from({ length: 16 }, (_, i) => `p${i + 1}`));
    expect(h.core.toSummary()).toMatchObject({ joinsAsSpectator: true });
    const late = join(h, "late");
    const state = h.core.toState();
    expect(state.spectators?.[late.playerId]?.nickname).toBe("late");
    expect(state.activeGame?.playerIds).toHaveLength(16);
  });
});

describe("room:returnToLobby from setup", () => {
  it("lets the host back out of a game that is still in setup, but not once it is dealt", () => {
    const h = createHarness();
    const host = join(h, "host");
    const guest = join(h, "guest");
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "allout" });
    h.core.handleMessage(host.playerId, { type: "room:startGame" });

    h.core.handleMessage(guest.playerId, { type: "room:returnToLobby" });
    expect(lastCode(h)).toBe("HOST_ONLY");

    h.core.handleMessage(host.playerId, { type: "room:returnToLobby" });
    let state = h.core.toState();
    expect(state.phase).toBe("lobby");
    expect(state.activeGame).toBeNull();
    expect(Object.keys(state.players)).toHaveLength(2);

    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    action(h, host.playerId, "allout:configure", { totalRounds: 1, bankruptcyOn: false, bankruptcyLimit: 15 });
    h.core.handleMessage(host.playerId, { type: "room:returnToLobby" });
    expect(lastCode(h)).toBe("INVALID_ACTION");
    state = h.core.toState();
    expect(state.phase).toBe("game");
  });

  it("the host can start the next game straight from the results screen", () => {
    const h = createHarness();
    const host = join(h, "host");
    join(h, "guest");
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "kinggame" });
    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    action(h, host.playerId, "kinggame:configure", { mode: "free" });
    action(h, host.playerId, "kinggame:endGame");
    expect(h.core.toState().phase).toBe("results");

    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    const state = h.core.toState();
    expect(state.phase).toBe("game");
    expect(state.activeGame?.result).toBeNull();
    expect((state.activeGame?.publicState as KingGamePublicState).phase).toBe("setup");
  });
});

describe("resume (seat takeover)", () => {
  it("offers a disconnected seat by nickname, voids the old token, tells the room", () => {
    const h = createHarness();
    const host = join(h, "host");
    const minsu = join(h, "민수");

    // connected seats are never offered
    expect(h.core.toSummary("민수").resumeCandidate).toBe(false);
    expect(h.core.join({ nickname: "민수", resume: true })).toMatchObject({ ok: false, code: "RESUME_UNAVAILABLE" });

    h.core.markReconnecting(minsu.playerId);
    expect(h.core.toSummary("민수").resumeCandidate).toBe(true);
    expect(h.core.toSummary(" 민수 ").resumeCandidate).toBe(true); // normalized like a join
    expect(h.core.toSummary("host").resumeCandidate).toBe(false);
    expect(h.core.toSummary().resumeCandidate).toBe(false);

    const resumed = h.core.join({ nickname: "민수", resume: true });
    expect(resumed.ok).toBe(true);
    if (!resumed.ok) return;
    // same seat, new token
    expect(resumed.result.playerId).toBe(minsu.playerId);
    expect(resumed.result.reconnectToken).not.toBe(minsu.reconnectToken);
    expect(resumed.isNew).toBe(false);
    expect(h.core.toState().players[minsu.playerId]?.connectionStatus).toBe("online");
    expect(Object.keys(h.core.toState().players)).toHaveLength(2);

    // the old device is cut off, and learns why
    expect(h.dropped).toContainEqual({ playerId: minsu.playerId, reason: "taken_over" });
    expect(h.core.reconnect({ reconnectToken: minsu.reconnectToken })).toMatchObject({
      ok: false,
      code: "SEAT_TAKEN_OVER",
    });
    // the new device's token works
    expect(h.core.reconnect({ reconnectToken: resumed.result.reconnectToken })).toMatchObject({ ok: true });
    // everyone is told
    expect(h.notices).toContainEqual({ kind: "seat_resumed", playerId: minsu.playerId, nickname: "민수" });
    // an unrelated bad token is still a plain reconnect failure
    expect(h.core.reconnect({ reconnectToken: host.reconnectToken.slice(0, -4) })).toMatchObject({ ok: false });
  });

  it("resuming mid-game puts the player back at the table with their private state", () => {
    const h = createHarness();
    const host = join(h, "host");
    const guest = join(h, "guest");
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "allout" });
    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    action(h, host.playerId, "allout:configure", { totalRounds: 1, bankruptcyOn: false, bankruptcyLimit: 15 });
    h.core.markReconnecting(guest.playerId);

    const resumed = h.core.join({ nickname: "guest", resume: true });
    expect(resumed).toMatchObject({ ok: true, isNew: false });
    const state = h.core.toState();
    expect(state.players[guest.playerId]?.connectionStatus).toBe("online");
    expect(state.spectatorCount).toBe(0); // back in the seat, not watching
    expect(h.core.getPrivateStateFor(guest.playerId)).toBeDefined();
  });

  it("a plain join with a taken nickname gets a distinct name instead", () => {
    const h = createHarness();
    join(h, "민수");
    const second = join(h, "민수");
    const third = join(h, "민수");
    const players = h.core.toState().players;
    expect(players[second.playerId]?.nickname).toBe("민수2");
    expect(players[third.playerId]?.nickname).toBe("민수3");
  });
});

describe("room summary", () => {
  it("carries host nickname, member count and phase", () => {
    const h = createHarness();
    const host = join(h, "방장");
    join(h, "guest");
    expect(h.core.toSummary()).toMatchObject({
      roomCode: "ABCDE",
      phase: "lobby",
      playerCount: 2,
      hostNickname: "방장",
      spectatorCount: 0,
      joinsAsSpectator: false,
      resumeCandidate: false,
    });
    // a temporary host is the one a visitor would meet
    h.core.markReconnecting(host.playerId);
    expect(h.core.toSummary().hostNickname).toBe("guest");
  });
});

describe("STALE_ACTION", () => {
  const startDice = (h: Harness) => {
    const host = join(h, "host");
    const guest = join(h, "guest");
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "dice" });
    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    action(h, host.playerId, "dice:configure", { totalRounds: 2 });
    return { host, guest };
  };

  it("swallows a duplicate clientActionId", () => {
    const h = createHarness();
    const { host } = startDice(h);
    action(h, host.playerId, "dice:roll", undefined, { id: "dup-1" });
    expect(h.errors).toHaveLength(0);
    action(h, host.playerId, "dice:roll", undefined, { id: "dup-1" });
    expect(h.errors[0]).toMatchObject({ playerId: host.playerId, code: "STALE_ACTION", clientActionId: "dup-1" });
  });

  it("turns a failed action aimed at an older game state into STALE_ACTION", () => {
    const h = createHarness();
    const { host, guest } = startDice(h);
    const seqBefore = h.core.toState().activeGame?.actionSeq ?? 0;
    action(h, host.playerId, "dice:roll");
    expect(h.core.toState().activeGame?.actionSeq).toBeGreaterThan(seqBefore);

    // host rolls again, still looking at the old state → late, not "wrong"
    action(h, host.playerId, "dice:roll", undefined, { basedOnSeq: seqBefore, id: "late-1" });
    expect(h.errors[h.errors.length - 1]).toMatchObject({ code: "STALE_ACTION", clientActionId: "late-1" });

    // the same failure from an up-to-date view keeps its real code
    action(h, guest.playerId, "dice:voteEnd", { agree: true }, {
      basedOnSeq: h.core.toState().activeGame?.actionSeq,
      id: "wrong-1",
    });
    expect(h.errors[h.errors.length - 1]).toMatchObject({ code: "INVALID_ACTION", clientActionId: "wrong-1" });
  });

  it("answers a tap that arrives after the game already ended", () => {
    const h = createHarness();
    const { host, guest } = startDice(h);
    action(h, host.playerId, "dice:roll");
    action(h, guest.playerId, "dice:roll");
    action(h, host.playerId, "dice:nextRound");
    action(h, host.playerId, "dice:proposeEnd");
    action(h, guest.playerId, "dice:voteEnd", { agree: true });
    expect(h.core.toState().phase).toBe("results");

    action(h, guest.playerId, "dice:roll");
    expect(lastCode(h)).toBe("STALE_ACTION");
  });
});

describe("server tick (turn timer)", () => {
  it("acts for the player whose time ran out, and their crossing tap is STALE_ACTION", () => {
    const h = createHarness();
    const host = join(h, "host");
    const guest = join(h, "guest");
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "allout" });
    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    action(h, host.playerId, "allout:configure", {
      totalRounds: 1,
      bankruptcyOn: false,
      bankruptcyLimit: 15,
      turnSeconds: 15,
    });

    let pub = h.core.toState().activeGame?.publicState as AlloutPublicState;
    const first = pub.currentTurnPlayerId!;
    expect(pub.turnSeconds).toBe(15);
    expect(pub.turnDeadline).toBe(Date.now() + 15_000);
    const handBefore = pub.players.find((p) => p.playerId === first)!.handCount;
    // timed turns never offer the host skip
    expect(h.core.toState().turnWait).toMatchObject({ actorId: first, timed: true, skipAllowedAt: null });

    // nothing happens early
    vi.advanceTimersByTime(14_000);
    const broadcastsBefore = h.states.length;
    h.core.tick();
    expect(h.states.length).toBe(broadcastsBefore);

    vi.advanceTimersByTime(1_500);
    h.core.tick();
    expect(h.states.length).toBeGreaterThan(broadcastsBefore); // the room re-broadcast
    pub = h.core.toState().activeGame?.publicState as AlloutPublicState;
    expect(pub.currentTurnPlayerId).not.toBe(first);
    expect(pub.players.find((p) => p.playerId === first)!.handCount).toBe(handBefore + 1); // drew one
    expect(pub.lastAuto).toMatchObject({ playerId: first, kind: "draw", reason: "timeout" });
    expect(pub.turnDeadline).toBe(Date.now() + 15_000); // next player's clock

    // the timed-out player's own tap crosses the auto-move on the wire
    action(h, first, "allout:draw");
    expect(h.errors[h.errors.length - 1]).toMatchObject({ playerId: first, code: "STALE_ACTION" });

    // …but much later it is an ordinary "not your turn"
    vi.advanceTimersByTime(5_000);
    action(h, first, "allout:draw");
    expect(lastCode(h)).toBe("NOT_YOUR_TURN");
    void guest;
  });

  it("a disconnected current player no longer freezes the game", () => {
    const h = createHarness();
    const host = join(h, "host");
    join(h, "b");
    join(h, "c");
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "upstage" });
    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    action(h, host.playerId, "upstage:configure", { penalty: false, totalHands: 1, turnSeconds: 15 });
    action(h, host.playerId, "upstage:startHand");

    let pub = h.core.toState().activeGame?.publicState as UpstagePublicState;
    const first = pub.currentTurnPlayerId!;
    h.core.markReconnecting(first);

    vi.advanceTimersByTime(15_100);
    h.core.tick();
    pub = h.core.toState().activeGame?.publicState as UpstagePublicState;
    expect(pub.currentTurnPlayerId).not.toBe(first);
    expect(pub.currentPlay?.playerId).toBe(first); // the server led for them
  });
});

describe("host skip + nudge (untimed turns)", () => {
  const startUntimedUpstage = (h: Harness) => {
    const host = join(h, "host");
    const b = join(h, "b");
    const c = join(h, "c");
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "upstage" });
    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    action(h, host.playerId, "upstage:configure", { penalty: false, totalHands: 1, turnSeconds: 0 });
    action(h, host.playerId, "upstage:startHand");
    const pub = h.core.toState().activeGame?.publicState as UpstagePublicState;
    return { host, b, c, first: pub.currentTurnPlayerId! };
  };

  it("skips a disconnected actor only after 10s, and keeps their hand", () => {
    const h = createHarness();
    const { host, b, first } = startUntimedUpstage(h);
    const hostId = first === host.playerId ? b.playerId : host.playerId; // whoever ends up running the room

    h.core.markReconnecting(first);
    const droppedAt = Date.now();
    const wait = h.core.toState().turnWait;
    expect(wait).toMatchObject({
      actorId: first,
      timed: false,
      disconnectedSince: droppedAt,
      skipAllowedAt: droppedAt + SKIP_DISCONNECTED_GRACE_MS,
      nudgeAllowedAt: null, // a dropped device cannot buzz
    });
    const effectiveHost = Object.values(h.core.toState().players).find((p) => p.isHost)!.id;
    expect([host.playerId, hostId]).toContain(effectiveHost);

    const nonHost = Object.keys(h.core.toState().players).find((id) => id !== effectiveHost && id !== first)!;
    h.core.handleMessage(nonHost, { type: "room:skipTurn" });
    expect(lastCode(h)).toBe("HOST_ONLY");

    vi.advanceTimersByTime(SKIP_DISCONNECTED_GRACE_MS - 1000);
    h.core.handleMessage(effectiveHost, { type: "room:skipTurn" });
    expect(lastCode(h)).toBe("INVALID_ACTION"); // too early

    const handBefore = (h.core.toState().activeGame?.publicState as UpstagePublicState).players.find(
      (p) => p.playerId === first,
    )!.handCount;
    vi.advanceTimersByTime(1000);
    h.core.handleMessage(effectiveHost, { type: "room:skipTurn" });
    const pub = h.core.toState().activeGame?.publicState as UpstagePublicState;
    expect(pub.currentTurnPlayerId).not.toBe(first);
    expect(pub.players.find((p) => p.playerId === first)!.handCount).toBe(handBefore);
    expect(pub.lastAuto).toMatchObject({ playerId: first, kind: "skip", reason: "skip" });
    expect(h.notices).toContainEqual({ kind: "turn_auto", playerId: first, reason: "skip" });
    // the wait now points at the next actor, exactly one
    expect(h.core.toState().turnWait?.actorId).toBe(pub.currentTurnPlayerId);
  });

  it("an unresponsive (connected) actor can be nudged, then skipped, after 60s", () => {
    const h = createHarness();
    const { host, b, first } = startUntimedUpstage(h);
    const effectiveHost = host.playerId;
    // make sure the host is not the one being waited on
    const actor = first === effectiveHost ? null : first;
    if (!actor) {
      // host leads first: let them play so the wait moves to someone else
      const hostPrivate = h.core.getPrivateStateFor(host.playerId) as { hand: Array<{ id: string }> };
      action(h, host.playerId, "upstage:play", { cards: [hostPrivate.hand[hostPrivate.hand.length - 1]!.id] });
    }
    const wait = h.core.toState().turnWait!;
    expect(wait.actorId).not.toBe(effectiveHost);
    expect(wait.skipAllowedAt).toBe(wait.since + SKIP_UNRESPONSIVE_GRACE_MS);
    expect(wait.nudgeAllowedAt).toBe(wait.since + SKIP_UNRESPONSIVE_GRACE_MS);

    h.core.handleMessage(effectiveHost, { type: "room:nudge" });
    expect(lastCode(h)).toBe("INVALID_ACTION"); // not yet
    expect(h.nudges).toHaveLength(0);

    vi.advanceTimersByTime(SKIP_UNRESPONSIVE_GRACE_MS);
    h.core.handleMessage(b.playerId === effectiveHost ? host.playerId : b.playerId === wait.actorId ? wait.actorId : b.playerId, {
      type: "room:nudge",
    });
    expect(lastCode(h)).toBe("HOST_ONLY"); // only the host buzzes

    h.core.handleMessage(effectiveHost, { type: "room:nudge" });
    expect(h.nudges).toEqual([{ playerId: wait.actorId, fromPlayerId: effectiveHost }]);
    // no buzz spam
    h.core.handleMessage(effectiveHost, { type: "room:nudge" });
    expect(h.nudges).toHaveLength(1);
    expect(lastCode(h)).toBe("STALE_ACTION");

    h.core.handleMessage(effectiveHost, { type: "room:skipTurn" });
    const pub = h.core.toState().activeGame?.publicState as UpstagePublicState;
    expect(pub.currentTurnPlayerId).not.toBe(wait.actorId);
  });

  it("an actor who keeps acting is not 'unresponsive'", () => {
    const h = createHarness();
    const host = join(h, "host");
    join(h, "guest");
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "allout" });
    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    action(h, host.playerId, "allout:configure", {
      totalRounds: 1,
      bankruptcyOn: false,
      bankruptcyLimit: 15,
      turnSeconds: 0,
    });
    const first = (h.core.toState().activeGame?.publicState as AlloutPublicState).currentTurnPlayerId!;
    const since0 = h.core.toState().turnWait!.since;
    vi.advanceTimersByTime(50_000);
    action(h, first, "allout:draw"); // still their turn if the card is playable, else it moved on
    const wait = h.core.toState().turnWait!;
    expect(wait.since).toBeGreaterThan(since0);
    expect(wait.skipAllowedAt).toBe(wait.since + SKIP_UNRESPONSIVE_GRACE_MS);
  });

  it("king game: the host can move on from a king who dropped", () => {
    const h = createHarness();
    const host = join(h, "host");
    join(h, "b");
    join(h, "c");
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "kinggame" });
    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    action(h, host.playerId, "kinggame:configure", { mode: "mild" });

    let pub = h.core.toState().activeGame?.publicState as KingGamePublicState;
    const king = pub.kingPlayerId!;
    expect(h.core.toState().turnWait).toMatchObject({ actorId: king, timed: false });
    const round = pub.round;

    h.core.markReconnecting(king);
    vi.advanceTimersByTime(SKIP_DISCONNECTED_GRACE_MS);
    const effectiveHost = Object.values(h.core.toState().players).find((p) => p.isHost)!.id;
    h.core.handleMessage(effectiveHost, { type: "room:skipTurn" });

    pub = h.core.toState().activeGame?.publicState as KingGamePublicState;
    expect(pub.round).toBe(round + 1);
    expect(pub.phase).toBe("command");
  });
});

describe("avatars are unique per room while it fits the set", () => {
  const joinAs = (h: Harness, nickname: string, avatarKey?: string): string => {
    const outcome = h.core.join({ nickname, avatarKey });
    if (!outcome.ok) throw new Error(outcome.code);
    return outcome.result.playerId;
  };
  const avatars = (h: Harness): string[] => Object.values(h.core.toState().players).map((p) => p.avatarKey);

  it("hands a free character to someone asking for a taken one (10 members, 10 characters)", () => {
    const h = createHarness();
    for (let i = 0; i < 10; i += 1) joinAs(h, `p${i}`, "03");
    const keys = avatars(h);
    expect(new Set(keys).size).toBe(10);
    expect(keys[0]).toBe("03"); // the first to ask keeps it
  });

  it("maps unknown / missing keys onto the set and only repeats from the 11th member", () => {
    const h = createHarness();
    for (let i = 0; i < 10; i += 1) joinAs(h, `p${i}`, i % 2 ? undefined : "legacy-key");
    expect(new Set(avatars(h)).size).toBe(10);
    joinAs(h, "eleventh", "05");
    const keys = avatars(h);
    expect(keys).toHaveLength(11);
    expect(keys.filter((k) => k === "05")).toHaveLength(2);
  });

  it("refuses a profile change onto a character someone else holds", () => {
    const h = createHarness();
    const a = joinAs(h, "a", "01");
    const b = joinAs(h, "b", "02");
    h.core.handleMessage(b, { type: "room:updateProfile", avatarKey: "01" });
    expect(h.core.toState().players[b]!.avatarKey).toBe("02");
    expect(h.errors.at(-1)).toMatchObject({ playerId: b, code: "INVALID_ACTION" });
    h.core.handleMessage(b, { type: "room:updateProfile", avatarKey: "07" });
    expect(h.core.toState().players[b]!.avatarKey).toBe("07");
    expect(h.core.toState().players[a]!.avatarKey).toBe("01");
  });
});

describe("end vote endings are never silent (UX QA partyA F12 / partyB)", () => {
  it("a game stopped before anything was scored returns to the lobby WITH a notice", () => {
    const h = createHarness();
    const host = join(h, "host");
    const guest = join(h, "guest");
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "allout" });
    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    action(h, host.playerId, "allout:configure", { totalRounds: 2, bankruptcyOn: false, bankruptcyLimit: 15 });
    expect(h.core.toState().phase).toBe("game");
    action(h, host.playerId, "allout:proposeEnd");
    action(h, guest.playerId, "allout:voteEnd", { agree: true });
    expect(h.core.toState().phase).toBe("lobby");
    expect(h.notices).toContainEqual({ kind: "game_canceled", reason: "vote" });
  });

  it("a game that already has scores ends on the results screen instead", () => {
    const h = createHarness();
    const host = join(h, "host");
    const guest = join(h, "guest");
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "dice" });
    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    action(h, host.playerId, "dice:configure", { totalRounds: 3 });
    action(h, host.playerId, "dice:roll");
    action(h, guest.playerId, "dice:roll");
    action(h, host.playerId, "dice:nextRound");
    action(h, host.playerId, "dice:proposeEnd");
    action(h, guest.playerId, "dice:voteEnd", { agree: true });
    const state = h.core.toState();
    expect(state.phase).toBe("results");
    expect(state.activeGame?.result?.ranking).toHaveLength(2);
    expect(h.notices).not.toContainEqual({ kind: "game_canceled" });
  });
});

describe("two-seat games: the rest watch (UX QA gomoku F1)", () => {
  it("never blocks on too many: host + first joiner play, the others watch without sitting out", () => {
    const h = createHarness();
    const host = join(h, "host");
    const a = join(h, "a");
    const b = join(h, "b");
    const c = join(h, "c");
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "gomoku" });

    expect(h.core.toState().startBlock).toBeNull();
    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    const state = h.core.toState();
    expect(state.phase).toBe("game");
    expect(state.activeGame?.playerIds).toEqual([host.playerId, a.playerId]);
    expect(Object.keys(state.players).sort()).toEqual([host.playerId, a.playerId].sort());
    expect(Object.keys(state.spectators ?? {}).sort()).toEqual([b.playerId, c.playerId].sort());
    // watching because the table is full is not a sit-out choice
    expect(state.spectators?.[b.playerId]?.sittingOut).toBeFalsy();
    expect(JSON.stringify(state.activeGame?.publicState)).not.toContain(c.playerId);
  });

  it("the host stays first even after handing over the room; sit-outs still choose the pair", () => {
    const h = createHarness();
    const host = join(h, "host");
    const a = join(h, "a");
    const b = join(h, "b");
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "chess" });

    // host picks a vs b by sitting out
    h.core.handleMessage(host.playerId, { type: "room:sitOut", playerId: host.playerId, sitOut: true });
    expect(h.core.toState().startBlock).toBeNull();
    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    expect(h.core.toState().activeGame?.playerIds).toEqual([a.playerId, b.playerId]);
  });

  it("the new host takes a seat ahead of seat order", () => {
    const h = createHarness();
    const host = join(h, "host");
    const a = join(h, "a");
    const b = join(h, "b");
    h.core.handleMessage(host.playerId, { type: "room:transferHost", playerId: b.playerId });
    h.core.handleMessage(b.playerId, { type: "room:selectGame", gameId: "chess" });
    h.core.handleMessage(b.playerId, { type: "room:startGame" });
    expect(h.core.toState().activeGame?.playerIds).toEqual([host.playerId, b.playerId]);
    expect(Object.keys(h.core.toState().spectators ?? {})).toEqual([a.playerId]);
  });

  it("still says not enough when fewer than two are willing", () => {
    const h = createHarness();
    const host = join(h, "host");
    const a = join(h, "a");
    const b = join(h, "b");
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "chess" });
    h.core.handleMessage(host.playerId, { type: "room:sitOut", playerId: a.playerId, sitOut: true });
    h.core.handleMessage(host.playerId, { type: "room:sitOut", playerId: b.playerId, sitOut: true });
    expect(h.core.toState().startBlock).toMatchObject({ reason: "NOT_ENOUGH_PLAYERS", seated: 1 });
  });

  it("a game with a real cap (not two-seat) still blocks on too many", () => {
    const h = createHarness();
    const host = join(h, "host");
    for (let i = 0; i < 8; i += 1) join(h, `p${i}`);
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "sudoku" }); // max 8
    expect(h.core.toState().startBlock).toMatchObject({ reason: "TOO_MANY_PLAYERS", seated: 9 });
  });
});

describe("selected game options are room state (UX QA sudoku F1 / chess F4)", () => {
  it("every member sees what the host chose", () => {
    const h = createHarness();
    const host = join(h, "host");
    join(h, "guest");
    h.core.handleMessage(host.playerId, {
      type: "room:selectGame",
      gameId: "chess",
      options: { whitePlayerId: null, blackPlayerId: null, minutes: 3, incrementSeconds: 2 },
    });
    expect(h.core.toState().selectedGameOptions).toEqual({
      whitePlayerId: null,
      blackPlayerId: null,
      minutes: 3,
      incrementSeconds: 2,
    });
  });

  it("a selectGame that crosses the host's own start is stale, not an error, and changes nothing", () => {
    const h = createHarness();
    const host = join(h, "host");
    join(h, "guest");
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "sudoku", options: { difficulty: "easy" } });
    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    h.errors.length = 0;

    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "sudoku", options: { difficulty: "hard" } });
    expect(h.errors.map((e) => e.code)).toEqual(["STALE_ACTION"]);
    expect(h.core.toState().phase).toBe("game");
    expect(h.core.toState().selectedGameOptions).toEqual({ difficulty: "easy" });
  });
});

describe("race games: watching boards", () => {
  it("a private stroke reaches the actor, the players who are done and the spectators — never another solver", () => {
    const h = createHarness();
    const a = join(h, "a");
    const b = join(h, "b");
    const c = join(h, "c");
    h.core.handleMessage(a.playerId, { type: "room:selectGame", gameId: "loop", options: { size: 5, difficulty: "normal", finish: "all" } });
    h.core.handleMessage(a.playerId, { type: "room:startGame" });
    expect(h.core.toState().phase).toBe("game");
    const late = join(h, "late"); // joins mid-game → spectator
    expect(Object.keys(h.core.toState().spectators ?? {})).toContain(late.playerId);
    // the spectator is offered the boards to watch; a seated solver gets only their own
    expect(h.core.getPrivateStateFor(late.playerId)).toMatchObject({ watch: { boards: expect.any(Object) } });
    expect(h.core.getPrivateStateFor(b.playerId)).toMatchObject({ watch: null });

    // a gives up → a watches
    action(h, a.playerId, "loop:giveUp");
    expect(h.core.getPrivateStateFor(a.playerId)).toMatchObject({ watch: { boards: expect.any(Object) } });

    h.privateTo.length = 0;
    action(h, b.playerId, "loop:set", { changes: [{ e: 0, v: 1 }] });
    expect(h.errors).toEqual([]);
    // the actor at once; the watchers on the next room tick (coalesced, W3)
    expect(h.privateTo).toEqual([b.playerId]);
    h.core.tick();
    expect(new Set(h.privateTo)).toEqual(new Set([b.playerId, a.playerId, late.playerId]));
    expect(h.privateTo).not.toContain(c.playerId);
  });
});

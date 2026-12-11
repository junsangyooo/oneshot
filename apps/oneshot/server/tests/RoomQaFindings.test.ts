import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ErrorCode, GameAction, GameResult, PartyRoomState } from "@oneshot/shared";
import {
  AVATAR_IDS,
  normalizeNickname,
  SKIP_DISCONNECTED_GRACE_MS,
  SKIP_UNRESPONSIVE_GRACE_MS,
} from "@oneshot/shared";
import { CLOUDFLARE_CIDRS, createClientIpResolver, parseCidrList } from "../src/core/clientIp";
import { cacheControlFor } from "../src/app";
import type { GameModule } from "../src/games/GameModule";
import { PartyRoomCore } from "../src/rooms/PartyRoomCore";

// Room-level regressions from the functional QA report (#2 #13 #14 #17 #20
// #22 #26 #28) plus the client-address logic behind #7. The game is a
// scripted stand-in so each test controls exactly what the room is told.

type Seen = { playerId: string; action: GameAction; isHost: boolean; skipAllowed?: boolean };
const game = {
  actorId: null as string | null,
  turnKey: null as string | number | null,
  timed: false,
  over: null as GameResult | null,
  seen: [] as Seen[],
};

vi.mock("../src/games/registry", () => {
  const module: GameModule<unknown, unknown, unknown> = {
    id: "dice",
    minPlayers: 1,
    start: () => {},
    handleAction: (input) => {
      game.seen.push(input);
      return { ok: true };
    },
    getPublicState: () => ({ phase: "play", turnKey: game.turnKey }),
    getStateFor: () => ({}),
    onPlayerLeave: () => {},
    onPlayerReturn: () => {},
    onPlayerRemoved: () => {},
    isOver: () => game.over,
    getCurrentActorId: () => game.actorId,
    getTurnKey: () => game.turnKey,
    isTurnTimed: () => game.timed,
    skipActor: () => ({ ok: true }),
  };
  return { getGameModule: () => module, isGameAvailable: () => true };
});

type Harness = {
  core: PartyRoomCore;
  errors: Array<{ playerId: string; code: ErrorCode; clientActionId?: string }>;
  dropped: Array<{ playerId: string; reason: string }>;
  kicked: string[];
  closed: number;
  states: PartyRoomState[];
};

const createHarness = (): Harness => {
  const core = new PartyRoomCore({
    roomId: "room-qa",
    roomCode: "ABCD",
    sessionSecret: "test-secret-value",
    now: () => Date.now(),
  });
  const h: Harness = { core, errors: [], dropped: [], kicked: [], closed: 0, states: [] };
  core.setCallbacks({
    broadcastRoomState: (state) => h.states.push(state),
    sendError: (playerId, code, _message, clientActionId) => h.errors.push({ playerId, code, clientActionId }),
    kickPlayer: (playerId) => h.kicked.push(playerId),
    closeRoom: () => {
      h.closed += 1;
    },
    dropConnection: (playerId, reason) => h.dropped.push({ playerId, reason }),
  });
  return h;
};

const join = (h: Harness, nickname: string) => {
  vi.advanceTimersByTime(10);
  const outcome = h.core.join({ nickname });
  if (!outcome.ok) throw new Error(`join failed: ${outcome.code}`);
  return outcome.result;
};

let actionCounter = 0;
const act = (h: Harness, playerId: string, type = "x:act"): string => {
  actionCounter += 1;
  const clientActionId = `q${actionCounter}`;
  h.core.handleMessage(playerId, { type: "game:action", action: { type, clientActionId } });
  return clientActionId;
};

const start = (h: Harness, hostId: string): void => {
  h.core.handleMessage(hostId, { type: "room:selectGame", gameId: "dice" });
  h.core.handleMessage(hostId, { type: "room:startGame" });
  expect(h.core.toState().phase).toBe("game");
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  Object.assign(game, { actorId: null, turnKey: null, timed: false, over: null, seen: [] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("#2 reconnect with a token whose seat still has a socket", () => {
  it("drops the old connection as taken over before the new one is bound", () => {
    const h = createHarness();
    join(h, "host");
    const alice = join(h, "alice");

    const again = h.core.reconnect({ reconnectToken: alice.reconnectToken });

    expect(again.ok).toBe(true);
    // was: nothing — the first tab kept a socket the room no longer listened to
    expect(h.dropped).toEqual([{ playerId: alice.playerId, reason: "taken_over" }]);
    expect(h.core.toState().players[alice.playerId]?.connectionStatus).toBe("online");
    // same token keeps working (same device, other tab)
    expect(h.core.reconnect({ reconnectToken: alice.reconnectToken }).ok).toBe(true);
  });
});

describe("#17 #20 an action that arrives after the game ended", () => {
  it("is STALE_ACTION and never reaches the finished game", () => {
    const h = createHarness();
    const host = join(h, "host");
    const guest = join(h, "guest");
    start(h, host.playerId);
    game.over = { ranking: [], winnerPlayerIds: [host.playerId], summary: "" };
    act(h, host.playerId);
    expect(h.core.toState().phase).toBe("results");
    const seenAtEnd = game.seen.length;
    const resultBefore = JSON.stringify(h.core.toState().activeGame);

    const lateId = act(h, guest.playerId, "kinggame:nextTurn");

    // was: handed to the module → INVALID_ACTION toast on the results screen,
    // or (king game nextTurn) accepted and the finished state changed
    expect(h.errors.at(-1)).toEqual({ playerId: guest.playerId, code: "STALE_ACTION", clientActionId: lateId });
    expect(game.seen.length).toBe(seenAtEnd);
    expect(JSON.stringify(h.core.toState().activeGame)).toBe(resultBefore);
  });
});

describe("#13 a game's own skip action follows the room's skip grace", () => {
  it("tells the module skipAllowed only once the disconnected actor's 10s have passed", () => {
    const h = createHarness();
    const host = join(h, "host");
    const guest = join(h, "guest");
    game.actorId = guest.playerId;
    start(h, host.playerId);
    h.core.markReconnecting(guest.playerId);

    vi.advanceTimersByTime(1000);
    act(h, host.playerId, "rummikub:skipTurn");
    expect(game.seen.at(-1)?.skipAllowed).toBe(false);

    vi.advanceTimersByTime(SKIP_DISCONNECTED_GRACE_MS);
    act(h, host.playerId, "rummikub:skipTurn");
    expect(game.seen.at(-1)?.skipAllowed).toBe(true);
  });

  it("never on a timed turn — the server timer moves it on", () => {
    const h = createHarness();
    const host = join(h, "host");
    const guest = join(h, "guest");
    game.actorId = guest.playerId;
    game.timed = true;
    start(h, host.playerId);
    h.core.markReconnecting(guest.playerId);
    vi.advanceTimersByTime(SKIP_UNRESPONSIVE_GRACE_MS * 2);
    act(h, host.playerId, "rummikub:skipTurn");
    expect(game.seen.at(-1)?.skipAllowed).toBe(false);
  });
});

describe("#22 a new turn restarts the wait clock even for the same actor", () => {
  it("resets turnWait.since when the game's turn key changes", () => {
    const h = createHarness();
    const host = join(h, "host");
    const guest = join(h, "guest");
    game.actorId = guest.playerId;
    game.turnKey = 1;
    start(h, host.playerId);
    const firstSince = h.core.toState().turnWait!.since;

    vi.advanceTimersByTime(SKIP_UNRESPONSIVE_GRACE_MS + 1000);
    // the host opens turn 2 and the same player is the actor again
    game.turnKey = 2;
    act(h, host.playerId);
    const wait = h.core.toState().turnWait!;

    expect(wait.actorId).toBe(guest.playerId);
    // was: `since` stayed at turn 1's → skip / nudge allowed half a second in
    expect(wait.since).toBeGreaterThan(firstSince);
    expect(wait.skipAllowedAt).toBe(wait.since + SKIP_UNRESPONSIVE_GRACE_MS);
    h.core.handleMessage(host.playerId, { type: "room:skipTurn" });
    expect(h.errors.at(-1)?.code).toBe("INVALID_ACTION");

    // same turn, somebody else acts: the clock keeps running
    vi.advanceTimersByTime(5000);
    act(h, host.playerId);
    expect(h.core.toState().turnWait!.since).toBe(wait.since);
  });
});

describe("#14 a temporary host stands in — it does not take the room", () => {
  it("cannot kick the real host or close the room; the real host still can", () => {
    const h = createHarness();
    const host = join(h, "host");
    const temp = join(h, "temp");
    const third = join(h, "third");
    h.core.markReconnecting(host.playerId);
    expect(h.core.toState().temporaryHostPlayerId).toBe(temp.playerId);

    h.core.handleMessage(temp.playerId, { type: "room:kickPlayer", playerId: host.playerId });
    expect(h.errors.at(-1)).toMatchObject({ playerId: temp.playerId, code: "HOST_ONLY" });
    expect(h.kicked).toEqual([]);
    expect(h.core.reconnect({ reconnectToken: host.reconnectToken }).ok).toBe(true);

    h.core.markReconnecting(host.playerId);
    h.core.handleMessage(temp.playerId, { type: "room:close" });
    expect(h.errors.at(-1)).toMatchObject({ playerId: temp.playerId, code: "HOST_ONLY" });
    expect(h.closed).toBe(0);

    // standing in still covers running the room: kicking someone else works
    h.core.handleMessage(temp.playerId, { type: "room:kickPlayer", playerId: third.playerId });
    expect(h.kicked).toEqual([third.playerId]);

    h.core.reconnect({ reconnectToken: host.reconnectToken });
    h.core.handleMessage(host.playerId, { type: "room:close" });
    expect(h.closed).toBe(1);
  });
});

describe("#26 nicknames cannot be invisible or look-alike", () => {
  it("strips zero-width / control / bidi characters and keeps emoji whole", () => {
    expect(normalizeNickname("​‍﻿")).toBe("");
    expect(normalizeNickname("qa​")).toBe("qa");
    expect(normalizeNickname("‮evil\u0000name")).toBe("evilname");
    expect(normalizeNickname("  민수 \n  김  ")).toBe("민수 김");
    expect(normalizeNickname("ㅤ")).toBe("");
    // 15 letters + one emoji (2 UTF-16 units): the emoji must not be cut in half
    const clipped = normalizeNickname(`${"a".repeat(15)}😀`);
    expect(clipped).toBe("a".repeat(15));
    expect(normalizeNickname(`${"a".repeat(14)}😀`)).toBe(`${"a".repeat(14)}😀`);
    expect(normalizeNickname("é")).toBe("é");
  });

  it("refuses an invisible name and tells a look-alike apart", () => {
    const h = createHarness();
    join(h, "qa");
    expect(h.core.join({ nickname: "​⁠" })).toMatchObject({ ok: false, code: "INVALID_NICKNAME" });
    const twin = h.core.join({ nickname: "qa​" });
    expect(twin.ok).toBe(true);
    const names = Object.values(h.core.toState().players).map((player) => player.nickname);
    expect(names.sort()).toEqual(["qa", "qa2"]);
  });
});

describe("#28 only the known characters can be picked", () => {
  it("ignores an avatar key that is not in the set", () => {
    const h = createHarness();
    const host = join(h, "host");
    const before = h.core.toState().players[host.playerId]!.avatarKey;
    expect(AVATAR_IDS).toContain(before);
    h.core.handleMessage(host.playerId, { type: "room:updateProfile", avatarKey: "zz-not-art" });
    expect(h.core.toState().players[host.playerId]!.avatarKey).toBe(before);
    const free = AVATAR_IDS.find((id) => id !== before)!;
    h.core.handleMessage(host.playerId, { type: "room:updateProfile", avatarKey: free });
    expect(h.core.toState().players[host.playerId]!.avatarKey).toBe(free);
  });
});

describe("room state no longer carries the constant catalog", () => {
  it("leaves catalog to the transport (legacy clients only)", () => {
    const h = createHarness();
    join(h, "host");
    expect(h.core.toState().catalog).toBeUndefined();
    expect(h.states.every((state) => state.catalog === undefined)).toBe(true);
  });
});

describe("#7 who is really asking (Cloudflare → proxy → Docker)", () => {
  const resolve = createClientIpResolver();
  it("believes CF-Connecting-IP only from a Cloudflare address", () => {
    expect(resolve({ ip: "173.245.48.5", headers: { "cf-connecting-ip": "203.0.113.7" } })).toBe("203.0.113.7");
    expect(resolve({ ip: "::ffff:104.16.1.1", headers: { "cf-connecting-ip": "2001:db8::1" } })).toBe("2001:db8::1");
    expect(resolve({ ip: "2606:4700::1", headers: { "cf-connecting-ip": "203.0.113.8" } })).toBe("203.0.113.8");
    // not Cloudflare → the header is just something the caller typed
    expect(resolve({ ip: "203.0.113.99", headers: { "cf-connecting-ip": "1.2.3.4" } })).toBe("203.0.113.99");
    expect(resolve({ ip: "172.19.0.1", headers: { "cf-connecting-ip": "1.2.3.4" } })).toBe("172.19.0.1");
    // Cloudflare, but a broken header → fall back to the edge address
    expect(resolve({ ip: "173.245.48.5", headers: { "cf-connecting-ip": "not-an-ip" } })).toBe("173.245.48.5");
    expect(resolve({ ip: "173.245.48.5", headers: {} })).toBe("173.245.48.5");
  });

  it("takes a replacement CDN list from TRUSTED_CDN_CIDRS", () => {
    expect(parseCidrList(undefined)).toBeNull();
    expect(parseCidrList(" , ")).toBeNull();
    const custom = createClientIpResolver(parseCidrList("192.0.2.0/24, 2001:db8:ffff::/48")!);
    expect(custom({ ip: "192.0.2.9", headers: { "cf-connecting-ip": "198.51.100.1" } })).toBe("198.51.100.1");
    expect(custom({ ip: "173.245.48.5", headers: { "cf-connecting-ip": "198.51.100.1" } })).toBe("173.245.48.5");
    expect(CLOUDFLARE_CIDRS.length).toBeGreaterThan(10);
  });
});

describe("perf: only content-hashed files are immutable", () => {
  it("picks the cache policy by path", () => {
    expect(cacheControlFor("assets/index-abc.js")).toContain("immutable");
    expect(cacheControlFor("themes/pop/avatars/01.webp")).not.toContain("immutable");
    expect(cacheControlFor("favicon.svg")).not.toContain("immutable");
    expect(cacheControlFor("index.html")).toBe("no-cache");
  });
});

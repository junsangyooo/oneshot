import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ErrorCode, ErrorDetail, GameId, PartyRoomState } from "@oneshot/shared";
import * as shared from "@oneshot/shared";
import {
  DICE_ACTIONS,
  ERROR_MESSAGES,
  GOMOKU_ACTIONS,
  ROULETTE_SERVER_GRACE_MS,
  ROULETTE_SPIN_MS,
  RUMMIKUB_ACTIONS,
  SUDOKU_ACTIONS,
  gameCatalog,
} from "@oneshot/shared";
import { installProcessGuards } from "../src/core/processGuards";
import { buildErrorEvent, receiveClientMessage } from "../src/rooms/clientMessageGate";
import { parseClientMessage } from "../src/rooms/clientMessageSchema";
import { MESSAGE_BURST, MESSAGE_RATE_PER_SECOND, MessageRateLimiter } from "../src/rooms/MessageRateLimiter";
import { PartyRoomCore } from "../src/rooms/PartyRoomCore";
import { RummikubModule } from "../src/games/rummikub/RummikubModule";
import { makePlayers } from "./helpers/players";

// Hardening regressions: the WebSocket boundary (malformed messages, rate
// limit, process guards), prototype-pollution-safe id lookups, game-specific
// error messages reaching the client, server-driven clocks, and private-only
// sudoku notes.

type SentError = { playerId: string; code: ErrorCode; message: string; clientActionId?: string; detail?: ErrorDetail };

type Harness = {
  core: PartyRoomCore;
  errors: SentError[];
  states: PartyRoomState[];
  privateTo: string[];
  kicked: string[];
};

const createHarness = (): Harness => {
  const core = new PartyRoomCore({
    roomId: "room-hardening",
    roomCode: "ABCDE",
    sessionSecret: "test-secret-value",
    now: () => Date.now(),
  });
  const h: Harness = { core, errors: [], states: [], privateTo: [], kicked: [] };
  core.setCallbacks({
    broadcastRoomState: (state) => h.states.push(state),
    sendPrivateState: (playerId) => h.privateTo.push(playerId),
    sendError: (playerId, code, message, clientActionId, detail) =>
      h.errors.push({ playerId, code, message, clientActionId, detail }),
    kickPlayer: (playerId) => h.kicked.push(playerId),
  });
  return h;
};

const join = (h: Harness, nickname: string): string => {
  vi.advanceTimersByTime(10);
  const outcome = h.core.join({ nickname });
  if (!outcome.ok) throw new Error(`join failed: ${outcome.code}`);
  return outcome.result.playerId;
};

let actionCounter = 0;
const action = (h: Harness, playerId: string, type: string, payload?: unknown): void => {
  actionCounter += 1;
  h.core.handleMessage(playerId, {
    type: "game:action",
    action: { type, payload, clientActionId: `h${actionCounter}` },
  });
};

const startGame = (h: Harness, gameId: GameId, count: number, options?: Record<string, unknown>): string[] => {
  const ids = Array.from({ length: count }, (_, index) => join(h, `p${index}`));
  h.core.handleMessage(ids[0]!, { type: "room:selectGame", gameId, options });
  h.core.handleMessage(ids[0]!, { type: "room:startGame" });
  expect(h.core.toState().phase).toBe("game");
  return ids;
};

const lastError = (h: Harness): SentError | undefined => h.errors[h.errors.length - 1];

const prototypeSnapshot = (): string =>
  [Object.prototype, Object, Function.prototype, Array.prototype]
    .map((target) => Object.getOwnPropertyNames(target).sort().join(","))
    .join("|");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------- item 1
describe("WebSocket boundary — malformed messages never throw", () => {
  const MALFORMED: unknown[] = [
    undefined,
    null,
    0,
    "game:action",
    [],
    {},
    { type: 5 },
    { type: "nope" },
    { type: "game:action" }, // no action
    { type: "game:action", action: null },
    { type: "game:action", action: "roll" },
    { type: "game:action", action: {} },
    { type: "game:action", action: { type: 3, clientActionId: "x" } },
    { type: "game:action", action: { type: "dice:roll" } }, // no clientActionId
    { type: "game:action", action: { type: "dice:roll", clientActionId: 7 } },
    { type: "game:action", action: { type: "dice:roll", clientActionId: "x", basedOnSeq: "1" } },
    { type: "room:updateNickname" },
    { type: "room:updateNickname", nickname: { toString: 1 } },
    { type: "room:updateProfile", avatarKey: 3 },
    { type: "room:selectGame" },
    { type: "room:selectGame", gameId: "dice", options: "x" },
    { type: "room:kickPlayer" },
    { type: "room:kickPlayer", playerId: 1 },
    { type: "room:transferHost", playerId: null },
    { type: "room:sitOut" },
    { type: "room:sitOut", sitOut: "yes" },
    { type: "room:sitOut", sitOut: true, playerId: {} },
  ];

  it("rejects every malformed shape with INVALID_ACTION and never reaches the core", () => {
    for (const raw of MALFORMED) {
      const replies: Array<{ code: ErrorCode; clientActionId?: string }> = [];
      const handle = vi.fn();
      expect(() =>
        receiveClientMessage({
          raw,
          now: Date.now(),
          limiter: new MessageRateLimiter(Date.now()),
          handle,
          reply: (code, _message, clientActionId) => replies.push({ code, clientActionId }),
        }),
      ).not.toThrow();
      expect(handle).not.toHaveBeenCalled();
      expect(replies.map((reply) => reply.code)).toEqual(["INVALID_ACTION"]);
    }
  });

  it("echoes the clientActionId of a rejected game:action so the sender's lock is released", () => {
    const replies: Array<string | undefined> = [];
    receiveClientMessage({
      raw: { type: "game:action", action: { type: 3, clientActionId: "abc" } },
      now: Date.now(),
      limiter: new MessageRateLimiter(Date.now()),
      handle: vi.fn(),
      reply: (_code, _message, clientActionId) => replies.push(clientActionId),
    });
    expect(replies).toEqual(["abc"]);
  });

  it("lets every valid message through, stripped of unknown keys", () => {
    expect(parseClientMessage({ type: "room:startGame", extra: 1 })).toEqual({ type: "room:startGame" });
    expect(
      parseClientMessage({
        type: "game:action",
        action: { type: "dice:roll", payload: { a: [1] }, clientActionId: "id", basedOnSeq: 3, junk: true },
      }),
    ).toEqual({
      type: "game:action",
      action: { type: "dice:roll", payload: { a: [1] }, clientActionId: "id", basedOnSeq: 3 },
    });
    expect(parseClientMessage({ type: "room:sitOut", sitOut: false })).toEqual({ type: "room:sitOut", sitOut: false });
    expect(parseClientMessage({ type: "room:selectGame", gameId: "chess", options: { minutes: 3 } })).toEqual({
      type: "room:selectGame",
      gameId: "chess",
      options: { minutes: 3 },
    });
  });

  it("a handler that throws becomes an INVALID_ACTION reply, not an uncaught exception", () => {
    const replies: Array<{ code: ErrorCode; clientActionId?: string }> = [];
    const log = vi.fn();
    expect(() =>
      receiveClientMessage({
        raw: { type: "game:action", action: { type: "dice:roll", clientActionId: "boom" } },
        now: Date.now(),
        limiter: new MessageRateLimiter(Date.now()),
        handle: () => {
          throw new Error("game bug");
        },
        reply: (code, _message, clientActionId) => replies.push({ code, clientActionId }),
        log,
      }),
    ).not.toThrow();
    expect(replies).toEqual([{ code: "INVALID_ACTION", clientActionId: "boom" }]);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("even a failing reply cannot escape the gate", () => {
    expect(() =>
      receiveClientMessage({
        raw: null,
        now: Date.now(),
        limiter: new MessageRateLimiter(Date.now()),
        handle: vi.fn(),
        reply: () => {
          throw new Error("socket gone");
        },
        log: vi.fn(),
      }),
    ).not.toThrow();
  });

  it("malformed input pushed through the gate into a real room leaves it serving", () => {
    const h = createHarness();
    const [host] = startGame(h, "dice", 2);
    const limiter = new MessageRateLimiter(Date.now(), 1000, 1000);
    const replies: ErrorCode[] = [];
    for (const raw of MALFORMED) {
      receiveClientMessage({
        raw,
        now: Date.now(),
        limiter,
        handle: (message) => h.core.handleMessage(host!, message),
        reply: (code) => replies.push(code),
      });
    }
    expect(replies).toHaveLength(MALFORMED.length);
    // the room still answers a normal action
    const before = h.states.length;
    action(h, host!, DICE_ACTIONS.configure, { totalRounds: 1 });
    expect(h.states.length).toBeGreaterThan(before);
  });
});

describe("per-connection message rate limit (token bucket)", () => {
  it("allows the burst, then drops with at most one warning a second", () => {
    const t0 = Date.now();
    const limiter = new MessageRateLimiter(t0);
    const verdicts = Array.from({ length: MESSAGE_BURST + 5 }, () => limiter.take(t0));
    expect(verdicts.slice(0, MESSAGE_BURST).every((verdict) => verdict === "allow")).toBe(true);
    expect(verdicts.slice(MESSAGE_BURST)).toEqual(["drop_and_warn", "drop", "drop", "drop", "drop"]);
  });

  it("refills at the steady rate, so normal play is never throttled", () => {
    const t0 = Date.now();
    const limiter = new MessageRateLimiter(t0);
    // 10 minutes at exactly the steady rate (a note every 50ms)
    const stepMs = 1000 / MESSAGE_RATE_PER_SECOND;
    for (let i = 1; i <= 12_000; i += 1) {
      expect(limiter.take(t0 + i * stepMs)).toBe("allow");
    }
  });

  it("recovers after a flood and warns again only after a second", () => {
    const t0 = Date.now();
    const limiter = new MessageRateLimiter(t0);
    for (let i = 0; i < MESSAGE_BURST; i += 1) limiter.take(t0);
    expect(limiter.take(t0)).toBe("drop_and_warn");
    expect(limiter.take(t0 + 10)).toBe("drop");
    // 50ms = one token back
    expect(limiter.take(t0 + 60)).toBe("allow");
    expect(limiter.take(t0 + 61)).toBe("drop");
    expect(limiter.take(t0 + 1000)).toBe("allow"); // refilled meanwhile
    // a second flood, a second later: exactly one more warning
    const again = Array.from({ length: MESSAGE_BURST }, () => limiter.take(t0 + 1000));
    expect(again.filter((verdict) => verdict === "drop_and_warn")).toHaveLength(1);
    expect(limiter.take(t0 + 1000)).toBe("drop");
  });

  it("the gate answers a flood with RATE_LIMITED once and handles nothing over budget", () => {
    const t0 = Date.now();
    const limiter = new MessageRateLimiter(t0);
    const handle = vi.fn();
    const replies: ErrorCode[] = [];
    for (let i = 0; i < MESSAGE_BURST + 100; i += 1) {
      receiveClientMessage({
        raw: { type: "room:nudge" },
        now: t0,
        limiter,
        handle,
        reply: (code) => replies.push(code),
      });
    }
    expect(handle).toHaveBeenCalledTimes(MESSAGE_BURST);
    expect(replies).toEqual(["RATE_LIMITED"]);
  });
});

describe("process guards", () => {
  it("log unhandledRejection / uncaughtException instead of letting the process die", () => {
    const fakeProcess = new EventEmitter();
    const log = vi.fn();
    installProcessGuards(fakeProcess, log);
    // With a listener installed Node does not exit on these events.
    expect(fakeProcess.listenerCount("unhandledRejection")).toBe(1);
    expect(fakeProcess.listenerCount("uncaughtException")).toBe(1);
    const error = new Error("handler bug");
    expect(() => fakeProcess.emit("uncaughtException", error)).not.toThrow();
    expect(() => fakeProcess.emit("unhandledRejection", "nope")).not.toThrow();
    expect(log.mock.calls).toEqual([
      ["[process] uncaughtException", error],
      ["[process] unhandledRejection", "nope"],
    ]);
  });
});

// ---------------------------------------------------------------- item 2
describe("prototype pollution — client-supplied ids only match OWN members", () => {
  const HOSTILE_IDS = ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf"];

  it("room:sitOut / kickPlayer / transferHost refuse them and write nothing", () => {
    const before = prototypeSnapshot();
    for (const hostile of HOSTILE_IDS) {
      const h = createHarness();
      const host = join(h, "host");
      join(h, "guest");

      for (const sitOut of [true, false]) {
        h.core.handleMessage(host, { type: "room:sitOut", sitOut, playerId: hostile });
        expect(lastError(h)).toMatchObject({ playerId: host, code: "INVALID_ACTION" });
      }
      h.errors.length = 0;
      h.core.handleMessage(host, { type: "room:kickPlayer", playerId: hostile });
      expect(lastError(h)).toMatchObject({ code: "INVALID_ACTION" });
      expect(h.kicked).toEqual([]);
      h.errors.length = 0;
      h.core.handleMessage(host, { type: "room:transferHost", playerId: hostile });
      expect(lastError(h)).toMatchObject({ code: "INVALID_ACTION" });
      expect(h.core.toState().hostPlayerId).toBe(host);
      expect(Object.keys(h.core.toState().players)).toHaveLength(2);
    }
    expect(({} as Record<string, unknown>).sittingOut).toBeUndefined();
    expect((Object as unknown as Record<string, unknown>).sittingOut).toBeUndefined();
    expect((Object.prototype.toString as unknown as Record<string, unknown>).sittingOut).toBeUndefined();
    expect(prototypeSnapshot()).toBe(before);
  });

  it("a hostile id is never a member, a participant or a reconnect target", () => {
    const h = createHarness();
    const ids = startGame(h, "dice", 2);
    for (const hostile of HOSTILE_IDS) {
      // messages attributed to a non-member are ignored outright
      expect(() => h.core.handleMessage(hostile, { type: "room:startGame" })).not.toThrow();
      expect(() => h.core.markReconnecting(hostile)).not.toThrow();
      expect(h.core.getPrivateStateFor(hostile)).toBeUndefined();
    }
    expect(h.errors).toEqual([]);
    expect(Object.keys(h.core.toState().players).sort()).toEqual([...ids].sort());
  });

  const HOSTILE_PAYLOADS: unknown[] = [
    undefined,
    null,
    0,
    -1,
    Number.POSITIVE_INFINITY,
    Number.NaN,
    "__proto__",
    [],
    ["__proto__"],
    {},
    JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}'),
    { playerId: "__proto__", targetId: "constructor", target: "toString", targetPlayerId: "__proto__" },
    { cards: ["__proto__", "constructor", "toString"] },
    { cards: "__proto__", cardIds: ["__proto__"], card: "constructor", color: "__proto__" },
    { targetNumbers: ["__proto__", "constructor"] },
    { targetNumbers: [1, 2] },
    { row: "__proto__", col: "constructor", value: "toString" },
    { row: 0, col: 0, value: 1, on: "__proto__" },
    { x: "__proto__", y: "constructor" },
    { x: 7, y: 7 },
    { from: "__proto__", to: "constructor", promotion: "toString" },
    { from: "e2", to: "e4" },
    { agree: "__proto__" },
    { agree: true },
    { board: [["__proto__", "constructor", "toString"]], melds: [["__proto__"]], tiles: ["constructor"] },
    { board: [{ tiles: ["__proto__", "constructor", "toString"] }, { tiles: "__proto__" }, null] },
    { turnNumber: "__proto__" },
    { mode: "__proto__" },
    { mode: "custom", customMissions: [{ kind: "preset", missionId: "__proto__" }, { kind: "__proto__" }] },
    { mode: "mild" },
    { categoryId: "__proto__", liarCount: 1 },
    { categoryId: "constructor", liarCount: "toString" },
    { penalty: "__proto__", totalHands: "constructor", totalRounds: "toString", turnSeconds: "__proto__" },
    { penalty: false, totalHands: 1, totalRounds: 1, turnSeconds: 0 },
    { revolt: "__proto__" },
  ];

  const ALL_ACTION_TYPES = Object.entries(shared)
    .filter(([name, value]) => name.endsWith("_ACTIONS") && typeof value === "object" && value !== null)
    .flatMap(([, value]) => Object.values(value as Record<string, string>));

  it("every game module survives hostile action payloads without throwing or polluting", () => {
    expect(ALL_ACTION_TYPES.length).toBeGreaterThan(40);
    const before = prototypeSnapshot();
    for (const game of gameCatalog.filter((item) => item.status === "available")) {
      const h = createHarness();
      const count = Math.max(game.minPlayers, Math.min(4, game.maxPlayers ?? 4));
      const ids = startGame(h, game.id, count);
      const prefix = `${game.id}:`;
      const types = [...ALL_ACTION_TYPES.filter((type) => type.startsWith(prefix)), "__proto__", "constructor"];
      // two passes: the plausible payloads in the list move the game along,
      // so the second pass hits later phases too
      for (let pass = 0; pass < 2; pass += 1) {
        for (const type of types) {
          for (const payload of HOSTILE_PAYLOADS) {
            for (const playerId of ids) {
              expect(() => action(h, playerId, type, payload), `${game.id} ${type}`).not.toThrow();
              expect(() => h.core.tick()).not.toThrow();
            }
          }
        }
      }
      expect(() => h.core.toState()).not.toThrow();
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(prototypeSnapshot()).toBe(before);
  });
});

// ---------------------------------------------------------------- item 5
describe("game-specific error messages reach the client", () => {
  it("the module's own message wins over the generic line for the code", () => {
    expect(buildErrorEvent("INVALID_ACTION", "첫 등록은 30점 이상이어야 합니다. (현재 12점)", "a1")).toEqual({
      type: "error",
      code: "INVALID_ACTION",
      message: "첫 등록은 30점 이상이어야 합니다. (현재 12점)",
      retryable: false,
      clientActionId: "a1",
    });
    // nothing specific → the generic line
    expect(buildErrorEvent("INVALID_ACTION", "  ").message).toBe(ERROR_MESSAGES.INVALID_ACTION);
    expect(buildErrorEvent("RATE_LIMITED", "").message).toBe(ERROR_MESSAGES.RATE_LIMITED);
    expect(
      buildErrorEvent("INVALID_ACTION", "x", undefined, { key: "voteCooldown", params: { seconds: 9 } }).detail,
    ).toEqual({ key: "voteCooldown", params: { seconds: 9 } });
  });

  it("gomoku: a renju forbidden point carries its reason as message + stable detail key", () => {
    const h = createHarness();
    const ids = startGame(h, "gomoku", 2, { rule: "renju", turnSeconds: 0, black: "host" });
    const pub = () => h.core.toState().activeGame!.publicState as shared.GomokuPublicState;
    const black = pub().blackId!;
    const white = ids.find((id) => id !== black)!;
    // Black builds an open double-three around (7,7): (6,7),(8,7) and (7,6),(7,8).
    const blackMoves = [
      [6, 7],
      [8, 7],
      [7, 6],
      [7, 8],
    ];
    const whiteMoves = [
      [0, 0],
      [14, 0],
      [0, 14],
      [14, 14],
    ];
    blackMoves.forEach(([x, y], index) => {
      action(h, black, GOMOKU_ACTIONS.place, { x, y });
      const [wx, wy] = whiteMoves[index]!;
      action(h, white, GOMOKU_ACTIONS.place, { x: wx, y: wy });
    });
    expect(h.errors).toEqual([]);
    expect(pub().forbidden).toContainEqual({ x: 7, y: 7 });

    action(h, black, GOMOKU_ACTIONS.place, { x: 7, y: 7 });

    expect(lastError(h)).toMatchObject({
      playerId: black,
      code: "INVALID_ACTION",
      message: "흑은 삼삼(3-3) 금지",
      detail: { key: "gomoku.forbidden.double-three" },
    });
  });

  // Tile is hidden (coming_soon), so a room cannot start it any more: the
  // module answers directly (the room passes code + detail through as-is —
  // see the dice cooldown below).
  it("rummikub: a first meld under 30 says so, with the totals as params", () => {
    const module = new RummikubModule();
    const ids = makePlayers(2).map((p) => p.id);
    module.start({ players: makePlayers(2), options: {}, randomSeed: "first-meld" });
    let n = 0;
    const send = (playerId: string, type: string, payload?: unknown) =>
      module.handleAction({ playerId, action: { type, payload, clientActionId: `m${(n += 1)}` }, isHost: playerId === ids[0] });
    send(ids[0]!, RUMMIKUB_ACTIONS.configure, { turnSeconds: 0 });
    const pub = () => module.getPublicState();
    expect(pub().phase).toBe("play");
    type Tile = shared.Tile;
    let found: { playerId: string; meld: Tile[]; total: number } | null = null;
    for (let turn = 0; turn < 60 && !found; turn += 1) {
      const current = pub().currentTurnPlayerId!;
      const hand = module.getStateFor(current).hand;
      for (let i = 0; i < hand.length && !found; i += 1) {
        for (let j = 0; j < hand.length && !found; j += 1) {
          for (let k = 0; k < hand.length && !found; k += 1) {
            if (i === j || j === k || i === k) continue;
            const meld = [hand[i]!, hand[j]!, hand[k]!];
            if (!shared.classifyMeld(meld).valid) continue;
            const total = shared.meldValue(meld);
            if (total < shared.RUMMIKUB_INITIAL_MELD_MIN) found = { playerId: current, meld, total };
          }
        }
      }
      if (!found) send(current, RUMMIKUB_ACTIONS.draw);
    }
    expect(found).not.toBeNull();
    const answer = send(found!.playerId, RUMMIKUB_ACTIONS.commit, {
      board: [
        ...pub().board.map((meld) => ({ tiles: meld.tiles.map((tile) => tile.id) })),
        { tiles: found!.meld.map((tile) => tile.id) },
      ],
    });
    expect(answer).toMatchObject({
      ok: false,
      code: "INVALID_ACTION",
      detail: { key: "rummikub.firstMeld", params: { need: 30, total: found!.total } },
    });
    expect(answer.ok ? "" : answer.message).toContain("30점");
  });

  it("dice: the end-vote cooldown carries the seconds left", () => {
    const h = createHarness();
    const ids = startGame(h, "dice", 3);
    action(h, ids[0]!, DICE_ACTIONS.configure, { totalRounds: 5 });
    for (const id of ids) action(h, id, DICE_ACTIONS.roll);
    action(h, ids[0]!, DICE_ACTIONS.nextRound);
    action(h, ids[0]!, DICE_ACTIONS.proposeEnd);
    action(h, ids[1]!, DICE_ACTIONS.voteEnd, { agree: false });
    action(h, ids[2]!, DICE_ACTIONS.voteEnd, { agree: false });
    expect(h.errors).toEqual([]);

    action(h, ids[0]!, DICE_ACTIONS.proposeEnd);

    const error = lastError(h)!;
    expect(error.code).toBe("INVALID_ACTION");
    expect(error.detail?.key).toBe("voteCooldown");
    expect(error.detail?.params?.seconds).toBeGreaterThan(0);
    expect(error.message).toContain(`${error.detail!.params!.seconds}초`);
  });
});

// ---------------------------------------------------------------- item 6
describe("the room clock drives clocks the clients used to have to report", () => {
  it("roulette: the round ends by itself when no client ever sends reveal", () => {
    const h = createHarness();
    startGame(h, "roulette", 3);
    vi.advanceTimersByTime(ROULETTE_SPIN_MS);
    h.core.tick();
    expect(h.core.toState().phase).toBe("game"); // clients still finishing their spin
    vi.advanceTimersByTime(ROULETTE_SERVER_GRACE_MS);
    h.core.tick();
    const state = h.core.toState();
    expect(state.phase).toBe("results");
    expect(state.activeGame?.result?.winnerPlayerIds).toHaveLength(1);
  });

  it("roulette: a client reveal still ends it right at the spin time", () => {
    const h = createHarness();
    const ids = startGame(h, "roulette", 2);
    vi.advanceTimersByTime(ROULETTE_SPIN_MS);
    action(h, ids[1]!, shared.ROULETTE_ACTIONS.reveal);
    expect(h.core.toState().phase).toBe("results");
  });

  it("chess: a clock that runs out is flagged by the tick, with no client flag message", () => {
    const h = createHarness();
    startGame(h, "chess", 2, { minutes: 3, incrementSeconds: 0 });
    vi.advanceTimersByTime(179_000);
    h.core.tick();
    expect(h.core.toState().phase).toBe("game");
    vi.advanceTimersByTime(1_000);
    h.core.tick();
    const state = h.core.toState();
    expect(state.phase).toBe("results");
    expect((state.activeGame!.publicState as shared.ChessPublicState).result).toEqual({
      winner: "b",
      reason: "timeout",
    });
  });

  it("chess: no clock → the tick never ends the game", () => {
    const h = createHarness();
    startGame(h, "chess", 2, { minutes: 0 });
    vi.advanceTimersByTime(3_600_000);
    h.core.tick();
    expect(h.core.toState().phase).toBe("game");
  });

  it("gomoku: the turn limit is enforced by the tick, with no client timeout message", () => {
    const h = createHarness();
    startGame(h, "gomoku", 2, { rule: "free", turnSeconds: 30, black: "host" });
    vi.advanceTimersByTime(29_999);
    h.core.tick();
    expect(h.core.toState().phase).toBe("game");
    vi.advanceTimersByTime(1);
    h.core.tick();
    const state = h.core.toState();
    expect(state.phase).toBe("results");
    expect((state.activeGame!.publicState as shared.GomokuPublicState).result).toEqual({
      winner: "white",
      reason: "timeout",
    });
  });
});

// ---------------------------------------------------------------- item 8
describe("sudoku notes are private — no public re-broadcast", () => {
  it("note / clearNotes update only the sender; place still broadcasts", () => {
    const h = createHarness();
    const ids = startGame(h, "sudoku", 3);
    const pub = () => h.core.toState().activeGame!.publicState as shared.SudokuPublicState;
    const index = pub().givens.findIndex((cell) => cell === 0);
    const cell = { row: Math.floor(index / 9), col: index % 9 };
    const seqBefore = h.core.toState().activeGame!.actionSeq;
    h.states.length = 0;
    h.privateTo.length = 0;

    action(h, ids[1]!, SUDOKU_ACTIONS.note, { ...cell, value: 4 });
    action(h, ids[1]!, SUDOKU_ACTIONS.note, { ...cell, value: 7 });

    expect(h.errors).toEqual([]);
    expect(h.states).toHaveLength(0); // nobody else hears about it
    expect(h.privateTo).toEqual([ids[1], ids[1]]); // only the sender is updated
    expect(h.core.toState().activeGame!.actionSeq).toBe(seqBefore);
    const notes = (h.core.getPrivateStateFor(ids[1]!) as shared.SudokuPrivateState).notes;
    expect(notes[index]).toBe((1 << 3) | (1 << 6));
    expect((h.core.getPrivateStateFor(ids[0]!) as shared.SudokuPrivateState).notes[index]).toBe(0);

    action(h, ids[1]!, SUDOKU_ACTIONS.clearNotes, cell);
    expect(h.states).toHaveLength(0);
    expect(h.privateTo).toEqual([ids[1], ids[1], ids[1]]);
    expect((h.core.getPrivateStateFor(ids[1]!) as shared.SudokuPrivateState).notes[index]).toBe(0);

    // a real placement is public
    action(h, ids[1]!, SUDOKU_ACTIONS.hint, cell);
    expect(h.states.length).toBeGreaterThan(0);
  });
});

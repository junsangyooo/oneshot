import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AlloutCard, PublicPlayerState, UpstageCard } from "@oneshot/shared";
import {
  ALLOUT_ACTIONS,
  ALLOUT_AUTO_PASS_MS,
  ALLOUT_AUTO_TAKE_MS,
  DICE_ACTIONS,
  KING_ACTIONS,
  RUMMIKUB_ACTIONS,
  UPSTAGE_ACTIONS,
  UPSTAGE_AUTO_PASS_MS,
  UPSTAGE_DEAL_WINDOW_MS,
} from "@oneshot/shared";
import { AlloutModule } from "../src/games/allout/AlloutModule";
import { DiceModule } from "../src/games/dice/DiceModule";
import type { GameModule } from "../src/games/GameModule";
import { KingGameModule } from "../src/games/kinggame/KingGameModule";
import { RummikubModule } from "../src/games/rummikub/RummikubModule";
import { UpstageModule } from "../src/games/upstage/UpstageModule";

// Turn timers (D-turn-timer / D-upstage-timeout), the upstage dealing window
// (D-upstage-declare-window), server-side forced moves, the host-skip hooks,
// and the vote-chip tally. Time is vitest's fake system clock.

const makePlayers = (count: number): PublicPlayerState[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `p${index}`,
    nickname: `P${index}`,
    avatarKey: "a",
    themeId: "pop",
    seatIndex: index,
    isHost: index === 0,
    connectionStatus: "online" as const,
    joinedAt: index,
    lastSeenAt: index,
  }));

const act = (
  module: GameModule<never, unknown, unknown> | { handleAction: UpstageModule["handleAction"] },
  playerId: string,
  type: string,
  payload?: unknown,
  isHost = false,
) => module.handleAction({ playerId, action: { type, payload, clientActionId: "t" }, isHost });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

/** Advance the clock and run the module's tick, like the room does. */
const advance = (module: { tick(now: number): boolean }, ms: number): boolean => {
  vi.advanceTimersByTime(ms);
  return module.tick(Date.now());
};

// =============================== ALL OUT ===============================

const N = (id: string, color: "red" | "yellow" | "blue" | "green", value: number): AlloutCard => ({
  id,
  kind: "number",
  color,
  value,
});
const P2 = (id: string, color: "red" | "yellow" | "blue" | "green"): AlloutCard => ({ id, kind: "plus2", color });

const startAllout = (count: number, turnSeconds?: number) => {
  const module = new AlloutModule();
  module.start({ players: makePlayers(count), options: {}, randomSeed: "timer-allout" });
  const payload: Record<string, unknown> = { totalRounds: 2, bankruptcyOn: false, bankruptcyLimit: 15 };
  if (turnSeconds !== undefined) payload.turnSeconds = turnSeconds;
  const result = act(module, "p0", ALLOUT_ACTIONS.configure, payload, true);
  return { module, core: module.forTest_core(), result };
};

describe("allout — turn timer", () => {
  it("takes turnSeconds from setup (default 60, 0 = unlimited) and exposes the deadline", () => {
    expect(startAllout(3).module.getPublicState()).toMatchObject({
      turnSeconds: 60,
      turnDeadline: Date.now() + 60_000,
    });
    expect(startAllout(3, 15).module.getPublicState()).toMatchObject({
      turnSeconds: 15,
      turnDeadline: Date.now() + 15_000,
    });
    expect(startAllout(3, 0).module.getPublicState()).toMatchObject({ turnSeconds: 0, turnDeadline: null });
    // only the offered choices
    const bad = startAllout(3, 45);
    expect(bad.result).toMatchObject({ ok: false, code: "INVALID_ACTION" });
    expect(bad.module.getPublicState().phase).toBe("setup");
  });

  it("on timeout draws one and passes; the next player gets a fresh clock", () => {
    const { module, core } = startAllout(3, 30);
    // p0 holds a playable card → no forced move, only the timer
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setHand("p0", [N("c1", "red", 3), N("c2", "blue", 9)]);
    core.forTest_rearm();
    expect(module.getPublicState().autoActAt).toBeNull();

    expect(advance(module, 29_000)).toBe(false);
    expect(module.getPublicState().currentTurnPlayerId).toBe("p0");

    expect(advance(module, 1_000)).toBe(true);
    const pub = module.getPublicState();
    expect(pub.currentTurnPlayerId).toBe("p1");
    expect(pub.players.find((p) => p.playerId === "p0")!.handCount).toBe(3);
    expect(pub.drawnPendingPlayerId).toBeNull();
    expect(pub.lastAuto).toMatchObject({ playerId: "p0", kind: "draw", reason: "timeout" });
    expect(pub.turnDeadline).toBe(Date.now() + 30_000);
    expect(module.getStateFor("p0").drawnCardId).toBeNull();
  });

  it("on timeout under attack takes the whole pile", () => {
    const { module, core } = startAllout(3, 15);
    core.forTest_setTop(P2("top", "red"), "red");
    core.forTest_setHand("p0", [P2("mine", "red"), N("c2", "blue", 9)]); // could answer, but does nothing
    core.forTest_setPending(4, "p2");
    core.forTest_rearm();
    expect(module.getPublicState().autoActAt).toBeNull(); // has a response → not forced

    expect(advance(module, 15_000)).toBe(true);
    const pub = module.getPublicState();
    expect(pub.pendingAttack).toBe(0);
    expect(pub.players.find((p) => p.playerId === "p0")!.handCount).toBe(6);
    expect(pub.currentTurnPlayerId).toBe("p1");
    expect(pub.lastAuto).toMatchObject({ playerId: "p0", kind: "take", reason: "timeout" });
  });

  it("unlimited never times out; a client `timeout` hint is checked against the server clock", () => {
    const untimed = startAllout(3, 0);
    expect(advance(untimed.module, 10 * 60_000)).toBe(false);
    expect(untimed.module.getPublicState().currentTurnPlayerId).toBe("p0");

    const timed = startAllout(3, 15);
    timed.core.forTest_setTop(N("top", "red", 7), "red");
    timed.core.forTest_setHand("p0", [N("c1", "red", 3)]);
    timed.core.forTest_rearm();
    // early hint from any client: a no-op → STALE_ACTION (no broadcast, no seq bump)
    expect(act(timed.module, "p2", ALLOUT_ACTIONS.timeout)).toMatchObject({ ok: false, code: "STALE_ACTION" });
    expect(timed.module.getPublicState().currentTurnPlayerId).toBe("p0");
    vi.advanceTimersByTime(15_000);
    expect(act(timed.module, "p2", ALLOUT_ACTIONS.timeout)).toMatchObject({ ok: true });
    expect(timed.module.getPublicState().currentTurnPlayerId).toBe("p1");
  });

  it("the old manual actions still work under a timer", () => {
    const { module, core } = startAllout(3, 60);
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setHand("p0", [N("c1", "red", 3), N("c2", "blue", 9)]);
    expect(act(module, "p0", ALLOUT_ACTIONS.play, { cards: ["c1"] })).toMatchObject({ ok: true });
    expect(module.getPublicState().currentTurnPlayerId).toBe("p1");
  });
});

describe("allout — forced moves run on the server (no client auto-pass)", () => {
  it("auto-takes an attack the player cannot answer", () => {
    const { module, core } = startAllout(3, 0); // even with no turn timer
    core.forTest_setTop(P2("top", "red"), "red");
    core.forTest_setHand("p0", [N("c1", "blue", 3), N("c2", "green", 9)]);
    core.forTest_setPending(2, "p2");
    core.forTest_rearm();
    expect(module.getPublicState()).toMatchObject({
      autoActKind: "take",
      autoActAt: Date.now() + ALLOUT_AUTO_TAKE_MS,
    });

    expect(advance(module, ALLOUT_AUTO_TAKE_MS - 100)).toBe(false);
    expect(advance(module, 100)).toBe(true);
    const pub = module.getPublicState();
    expect(pub.players.find((p) => p.playerId === "p0")!.handCount).toBe(4);
    expect(pub.currentTurnPlayerId).toBe("p1");
    expect(pub.lastAuto).toMatchObject({ playerId: "p0", kind: "take", reason: "noMove" });
    expect(pub.autoActAt).toBeNull();
  });

  it("auto-passes after drawing a card that cannot be played, but waits when it can", () => {
    const { module, core } = startAllout(3, 0);
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setHand("p0", [N("c1", "blue", 3)]);
    core.forTest_rearm();
    expect(act(module, "p0", ALLOUT_ACTIONS.draw)).toMatchObject({ ok: true });

    const drawnId = module.getStateFor("p0").drawnCardId!;
    const drawn = module.getStateFor("p0").hand.find((c) => c.id === drawnId)!;
    const playable =
      drawn.kind === "plus4" ||
      drawn.kind === "plus7" ||
      drawn.kind === "wild" ||
      drawn.kind === "exchange" ||
      ("color" in drawn && drawn.color === "red" && drawn.kind !== "shield") ||
      (drawn.kind === "number" && drawn.value === 7);

    const pub = module.getPublicState();
    if (playable) {
      expect(pub.autoActAt).toBeNull();
      expect(advance(module, 60_000)).toBe(false); // unlimited + a real choice → wait
    } else {
      expect(pub).toMatchObject({ autoActKind: "pass", autoActAt: Date.now() + ALLOUT_AUTO_PASS_MS });
      expect(advance(module, ALLOUT_AUTO_PASS_MS)).toBe(true);
      const after = module.getPublicState();
      expect(after.currentTurnPlayerId).toBe("p1");
      expect(after.lastAuto).toMatchObject({ playerId: "p0", kind: "pass", reason: "noMove" });
    }
  });

  it("counts a same-number set as playable when only a sibling matches the color", () => {
    const { module, core } = startAllout(3, 0);
    // under no attack, holding red 4 + blue 4 on a red top is a legal set → no force
    core.forTest_setTop(P2("top", "red"), "red");
    core.forTest_setPending(2, "p2");
    core.forTest_setHand("p0", [P2("b", "blue"), N("c2", "green", 9)]); // +2 stacks on a +2 top
    core.forTest_rearm();
    expect(module.getPublicState().autoActAt).toBeNull();
  });
});

describe("allout — host-skip hooks", () => {
  it("names the current player and skips by drawing one", () => {
    const { module, core } = startAllout(3, 0);
    expect(module.isTurnTimed()).toBe(false);
    expect(startAllout(3, 30).module.isTurnTimed()).toBe(true);
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setHand("p0", [N("c1", "red", 3)]);
    expect(module.getCurrentActorId()).toBe("p0");

    expect(module.skipActor()).toMatchObject({ ok: true });
    const pub = module.getPublicState();
    expect(pub.currentTurnPlayerId).toBe("p1");
    expect(pub.players.find((p) => p.playerId === "p0")!.handCount).toBe(2);
    expect(pub.lastAuto).toMatchObject({ playerId: "p0", reason: "skip" });
    expect(module.getCurrentActorId()).toBe("p1");
  });
});

// =============================== UPSTAGE ===============================

const num = (value: number, i = 0): UpstageCard => ({ id: `t${value}-${i}`, value });
const star = (i: number): UpstageCard => ({ id: `tstar-${i}`, value: "star" });

const startUpstage = (count: number, opts: { penalty?: boolean; turnSeconds?: number; seed?: string } = {}) => {
  const module = new UpstageModule();
  module.start({ players: makePlayers(count), options: {}, randomSeed: opts.seed ?? "timer-upstage" });
  const payload: Record<string, unknown> = { penalty: opts.penalty ?? false, totalHands: 2 };
  if (opts.turnSeconds !== undefined) payload.turnSeconds = opts.turnSeconds;
  const result = act(module, "p0", UPSTAGE_ACTIONS.configure, payload, true);
  if (result.ok) act(module, "p0", UPSTAGE_ACTIONS.startHand);
  return { module, core: module.forTest_core(), result };
};

/** Move both stars into `holderId`'s hand (or out of everyone's reach = split). */
const rigStars = (module: UpstageModule, holderId: string | null) => {
  const core = module.forTest_core();
  const ids = module.getPublicState().order;
  const hands = new Map(ids.map((id) => [id, module.getStateFor(id).hand.filter((c) => c.value !== "star")]));
  const stars: UpstageCard[] = [
    { id: "star-0", value: "star" },
    { id: "star-1", value: "star" },
  ];
  if (holderId) {
    hands.get(holderId)!.push(...stars);
  } else {
    hands.get(ids[0]!)!.push(stars[0]!);
    hands.get(ids[1]!)!.push(stars[1]!);
  }
  for (const [id, cards] of hands) core.forTest_setHand(id, cards);
  core.forTest_rescanStarHolder();
};

describe("upstage — turn timer (D-upstage-timeout)", () => {
  it("takes turnSeconds from setup (default 60, 0 = unlimited)", () => {
    expect(startUpstage(3).module.getPublicState()).toMatchObject({
      phase: "play",
      turnSeconds: 60,
      turnDeadline: Date.now() + 60_000,
    });
    expect(startUpstage(3, { turnSeconds: 0 }).module.getPublicState()).toMatchObject({
      turnSeconds: 0,
      turnDeadline: null,
    });
    const bad = startUpstage(3, { turnSeconds: 7 });
    expect(bad.result).toMatchObject({ ok: false, code: "INVALID_ACTION" });
    expect(bad.module.getPublicState().phase).toBe("setup");
  });

  it("lead timeout plays every copy of the weakest number held", () => {
    const { module, core } = startUpstage(3, { turnSeconds: 15 });
    const lead = module.getPublicState().currentTurnPlayerId!;
    core.forTest_setHand(lead, [num(2), num(9, 0), num(9, 1), num(9, 2), num(5), star(0)]);
    core.forTest_rearm();

    expect(advance(module, 14_000)).toBe(false);
    expect(advance(module, 1_000)).toBe(true);
    const pub = module.getPublicState();
    expect(pub.currentPlay).toMatchObject({ playerId: lead, value: 9, count: 3 });
    expect(pub.currentPlay!.cards.every((c) => c.value === 9)).toBe(true); // stars are kept
    expect(pub.currentTurnPlayerId).not.toBe(lead);
    expect(pub.lastAuto).toMatchObject({ playerId: lead, kind: "lead", reason: "timeout" });
    expect(module.getStateFor(lead).hand).toHaveLength(3);
  });

  it("follow timeout passes (even when the player could have beaten the pile)", () => {
    const { module, core } = startUpstage(3, { turnSeconds: 15 });
    const pub0 = module.getPublicState();
    const lead = pub0.currentTurnPlayerId!;
    core.forTest_setHand(lead, [num(8), num(3)]);
    act(module, lead, UPSTAGE_ACTIONS.play, { cards: ["t8-0"] });
    const follower = module.getPublicState().currentTurnPlayerId!;
    core.forTest_setHand(follower, [num(4), num(6)]); // can beat an 8
    core.forTest_rearm();
    expect(module.getPublicState().autoPassAt).toBeNull();

    expect(advance(module, 15_000)).toBe(true);
    const pub = module.getPublicState();
    expect(pub.players.find((p) => p.playerId === follower)).toMatchObject({ passed: true, handCount: 2 });
    expect(pub.currentTurnPlayerId).not.toBe(follower);
    expect(pub.currentPlay?.playerId).toBe(lead);
    expect(pub.lastAuto).toMatchObject({ playerId: follower, kind: "pass", reason: "timeout" });
  });

  it("tax timeout returns the weakest N cards for every pending receiver", () => {
    const { module, core } = startUpstage(6, { penalty: true, turnSeconds: 30 });
    rigStars(module, null);
    advance(module, UPSTAGE_DEAL_WINDOW_MS); // dealing window → tax
    let pub = module.getPublicState();
    expect(pub.phase).toBe("tax");
    expect(pub.pendingTaxReceivers).toHaveLength(2);
    expect(pub.turnDeadline).toBe(Date.now() + 30_000);

    const [top, second] = pub.order;
    core.forTest_setHand(top!, [num(1), num(4), num(11), num(12), star(0)]);
    const giverTop = pub.order[pub.order.length - 1]!;
    const giverBefore = module.getStateFor(giverTop).hand.length;

    expect(advance(module, 30_000)).toBe(true);
    pub = module.getPublicState();
    expect(pub.phase).toBe("play");
    expect(pub.pendingTaxReceivers).toHaveLength(0);
    // the two weakest NUMBER cards went back; the wild star stayed
    expect(module.getStateFor(top!).hand.map((c) => c.value)).toEqual([1, 4, "star"]);
    expect(module.getStateFor(giverTop).hand).toHaveLength(giverBefore + 2);
    expect(module.getStateFor(giverTop).hand.map((c) => c.id)).toEqual(expect.arrayContaining(["t11-0", "t12-0"]));
    expect(module.getStateFor(second!).hand.length).toBeGreaterThan(0);
  });

  it("with no timer, play and tax wait forever (the host skip is the way out)", () => {
    const { module } = startUpstage(3, { turnSeconds: 0 });
    const lead = module.getPublicState().currentTurnPlayerId!;
    expect(advance(module, 30 * 60_000)).toBe(false);
    expect(module.getPublicState().currentTurnPlayerId).toBe(lead);
    expect(module.isTurnTimed()).toBe(false);
  });
});

describe("upstage — server-side auto-pass when nothing can beat the pile", () => {
  it("passes for the player after a short beat, with or without a turn timer", () => {
    const { module, core } = startUpstage(3, { turnSeconds: 0 });
    const lead = module.getPublicState().currentTurnPlayerId!;
    core.forTest_setHand(lead, [num(1), num(3)]);
    act(module, lead, UPSTAGE_ACTIONS.play, { cards: ["t1-0"] }); // nothing beats a 1
    const follower = module.getPublicState().currentTurnPlayerId!;
    expect(module.getPublicState().autoPassAt).toBe(Date.now() + UPSTAGE_AUTO_PASS_MS);

    expect(advance(module, UPSTAGE_AUTO_PASS_MS - 1)).toBe(false);
    expect(advance(module, 1)).toBe(true);
    const pub = module.getPublicState();
    expect(pub.players.find((p) => p.playerId === follower)!.passed).toBe(true);
    expect(pub.lastAuto).toMatchObject({ playerId: follower, kind: "pass", reason: "noMove" });
    // the old client-side pass is still accepted when it gets there first
    const next = pub.currentTurnPlayerId!;
    if (pub.currentPlay) expect(act(module, next, UPSTAGE_ACTIONS.pass)).toMatchObject({ ok: true });
  });
});

describe("upstage — dealing window (D-upstage-declare-window)", () => {
  const publicShape = (module: UpstageModule) => {
    const pub = module.getPublicState();
    return {
      phase: pub.phase,
      declarePlayerId: pub.declarePlayerId,
      declareDeadline: pub.declareDeadline,
      turnDeadline: pub.turnDeadline,
      lastDeclare: pub.lastDeclare,
      pendingTaxReceivers: pub.pendingTaxReceivers,
    };
  };

  it("opens the same fixed 5s window every hand, holder or not, and never names the holder", () => {
    const withHolder = startUpstage(4, { penalty: true });
    rigStars(withHolder.module, "p2");
    const without = startUpstage(4, { penalty: true });
    rigStars(without.module, null);

    const expected = {
      phase: "declare",
      declarePlayerId: null,
      declareDeadline: Date.now() + UPSTAGE_DEAL_WINDOW_MS,
      turnDeadline: Date.now() + UPSTAGE_DEAL_WINDOW_MS,
      lastDeclare: null,
      pendingTaxReceivers: [],
    };
    expect(publicShape(withHolder.module)).toEqual(expected);
    expect(publicShape(without.module)).toEqual(expected);
    // nothing in the public state tells the two tables apart
    const strip = (m: UpstageModule) => {
      const { players, order, ...rest } = m.getPublicState();
      void players;
      void order;
      return rest;
    };
    expect(strip(withHolder.module)).toEqual(strip(without.module));

    // only the holder is told, privately
    expect(withHolder.module.getStateFor("p2")).toMatchObject({ canDeclare: true, declared: null });
    for (const id of ["p0", "p1", "p3"]) {
      expect(withHolder.module.getStateFor(id)).toMatchObject({ canDeclare: false, declareKind: null });
    }
    for (const id of ["p0", "p1", "p2", "p3"]) {
      expect(without.module.getStateFor(id).canDeclare).toBe(false);
    }
    // the window is always timed, even with turnSeconds 0
    expect(withHolder.module.isTurnTimed()).toBe(true);
    expect(withHolder.module.getCurrentActorId()).toBeNull();
  });

  it("nobody but the holder can declare", () => {
    const { module } = startUpstage(4, { penalty: true });
    rigStars(module, "p2");
    expect(act(module, "p1", UPSTAGE_ACTIONS.declare, { revolt: true })).toMatchObject({
      ok: false,
      code: "INVALID_ACTION",
    });
    expect(module.getPublicState().phase).toBe("declare");
  });

  it("an answer is private and the window still runs its full 5s", () => {
    const { module } = startUpstage(4, { penalty: true });
    const order = module.getPublicState().order;
    const holder = order[1]!; // not last place → plain revolt
    rigStars(module, holder);
    expect(module.getStateFor(holder).declareKind).toBe("revolt");
    const before = JSON.stringify(module.getPublicState());

    vi.advanceTimersByTime(1_000);
    const result = act(module, holder, UPSTAGE_ACTIONS.declare, { revolt: true });
    expect(result).toMatchObject({ ok: true, privateOnly: true });
    // the table sees nothing change
    expect(JSON.stringify(module.getPublicState())).toBe(before);
    expect(module.getStateFor(holder)).toMatchObject({ canDeclare: false, declared: true });
    expect(act(module, holder, UPSTAGE_ACTIONS.declare, { revolt: false })).toMatchObject({ ok: false });

    expect(module.tick(Date.now())).toBe(false); // 1s in: still dealing
    expect(advance(module, UPSTAGE_DEAL_WINDOW_MS - 1_001)).toBe(false);
    expect(advance(module, 1)).toBe(true);

    const pub = module.getPublicState();
    expect(pub.phase).toBe("play"); // a revolt skips the tax
    expect(pub.order).toEqual(order); // a plain revolt keeps the order
    expect(pub.lastDeclare).toEqual({ handNumber: 1, playerId: holder, kind: "revolt" });
    expect(pub.declareDeadline).toBeNull();
    expect(module.getStateFor(holder)).toMatchObject({ canDeclare: false, declareKind: null, declared: null });
  });

  it("last place declaring is a grand revolt: the order flips", () => {
    const { module } = startUpstage(4, { penalty: true });
    const order = module.getPublicState().order;
    const last = order[order.length - 1]!;
    rigStars(module, last);
    expect(module.getStateFor(last).declareKind).toBe("grandRevolt");

    act(module, last, UPSTAGE_ACTIONS.declare, { revolt: true });
    advance(module, UPSTAGE_DEAL_WINDOW_MS);
    const pub = module.getPublicState();
    expect(pub.phase).toBe("play");
    expect(pub.order).toEqual([...order].reverse());
    expect(pub.lastDeclare).toEqual({ handNumber: 1, playerId: last, kind: "grandRevolt" });
    expect(pub.currentTurnPlayerId).toBe(last); // the new top leads
  });

  it("'그냥 진행', no answer, and no holder all proceed to the tax when the window ends", () => {
    for (const mode of ["decline", "silent", "noHolder"] as const) {
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      const { module } = startUpstage(4, { penalty: true, turnSeconds: 0 });
      const holder = module.getPublicState().order[1]!;
      rigStars(module, mode === "noHolder" ? null : holder);
      if (mode === "decline") {
        expect(act(module, holder, UPSTAGE_ACTIONS.declare, { revolt: false })).toMatchObject({ ok: true });
      }
      expect(advance(module, UPSTAGE_DEAL_WINDOW_MS - 1)).toBe(false);
      expect(advance(module, 1)).toBe(true);
      const pub = module.getPublicState();
      expect(pub.phase).toBe("tax");
      expect(pub.lastDeclare).toBeNull();
      expect(pub.pendingTaxReceivers).toHaveLength(1);
    }
  });

  it("removing the holder mid-window does not close it early (no leak)", () => {
    const { module } = startUpstage(5, { penalty: true });
    const holder = module.getPublicState().order[2]!;
    rigStars(module, holder);
    vi.advanceTimersByTime(2_000);
    module.onPlayerRemoved(holder);
    let pub = module.getPublicState();
    expect(pub.phase).toBe("declare");
    expect(pub.declareDeadline).toBe(Date.now() + UPSTAGE_DEAL_WINDOW_MS - 2_000);
    expect(JSON.stringify(pub)).not.toContain(holder);

    advance(module, UPSTAGE_DEAL_WINDOW_MS - 2_000);
    pub = module.getPublicState();
    expect(pub.phase).toBe("tax");
  });

  it("without the penalty there is no window", () => {
    const { module } = startUpstage(4, { penalty: false });
    expect(module.getPublicState()).toMatchObject({ phase: "play", declareDeadline: null });
  });
});

describe("upstage — host-skip hooks", () => {
  it("a skipped leader hands the lead on and keeps every card", () => {
    const { module } = startUpstage(3, { turnSeconds: 0 });
    const lead = module.getPublicState().currentTurnPlayerId!;
    const handBefore = module.getStateFor(lead).hand.length;
    expect(module.getCurrentActorId()).toBe(lead);

    expect(module.skipActor()).toMatchObject({ ok: true });
    const pub = module.getPublicState();
    expect(pub.currentTurnPlayerId).not.toBe(lead);
    expect(pub.leadPlayerId).toBe(pub.currentTurnPlayerId);
    expect(pub.currentPlay).toBeNull();
    expect(module.getStateFor(lead).hand).toHaveLength(handBefore);
    expect(pub.lastAuto).toMatchObject({ playerId: lead, kind: "skip", reason: "skip" });
  });

  it("a skipped follower passes; a skipped tax receiver pays the weakest cards", () => {
    const { module, core } = startUpstage(3, { turnSeconds: 0 });
    const lead = module.getPublicState().currentTurnPlayerId!;
    core.forTest_setHand(lead, [num(12), num(3)]);
    act(module, lead, UPSTAGE_ACTIONS.play, { cards: ["t12-0"] });
    const follower = module.getPublicState().currentTurnPlayerId!;
    core.forTest_setHand(follower, [num(4), num(6)]);
    expect(module.skipActor()).toMatchObject({ ok: true });
    expect(module.getPublicState().players.find((p) => p.playerId === follower)).toMatchObject({
      passed: true,
      handCount: 2,
    });

    const tax = startUpstage(4, { penalty: true, turnSeconds: 0 });
    rigStars(tax.module, null);
    advance(tax.module, UPSTAGE_DEAL_WINDOW_MS);
    const receiver = tax.module.getPublicState().pendingTaxReceivers[0]!;
    expect(tax.module.getCurrentActorId()).toBe(receiver);
    const before = tax.module.getStateFor(receiver).hand.length;
    expect(tax.module.skipActor()).toMatchObject({ ok: true });
    expect(tax.module.getPublicState().phase).toBe("play");
    expect(tax.module.getStateFor(receiver).hand).toHaveLength(before - 2);
  });
});

// =============================== RUMMIKUB ===============================

describe("rummikub — server tick + skip hook", () => {
  const startRummikub = (turnSeconds: number) => {
    const module = new RummikubModule();
    module.start({ players: makePlayers(3), options: {}, randomSeed: "timer-rk" });
    act(module, "p0", RUMMIKUB_ACTIONS.configure, { turnSeconds }, true);
    return module;
  };

  it("the server itself draws-and-passes at the deadline (no client needed)", () => {
    const module = startRummikub(30);
    const pub0 = module.getPublicState();
    const first = pub0.currentTurnPlayerId!;
    const handBefore = pub0.players.find((p) => p.playerId === first)!.handCount;
    expect(module.isTurnTimed()).toBe(true);

    expect(advance(module, 29_999)).toBe(false);
    expect(advance(module, 1)).toBe(true);
    const pub = module.getPublicState();
    expect(pub.currentTurnPlayerId).not.toBe(first);
    expect(pub.players.find((p) => p.playerId === first)!.handCount).toBe(handBefore + 1);
    expect(pub.turnDeadline).toBe(Date.now() + 30_000);
    // the old client hint for the already-handled turn is a no-op → STALE_ACTION
    expect(act(module, "p1", RUMMIKUB_ACTIONS.timeout, { turnNumber: pub0.turnNumber })).toMatchObject({
      ok: false,
      code: "STALE_ACTION",
    });
    expect(module.getPublicState().turnNumber).toBe(pub.turnNumber);
  });

  it("unlimited: no tick timeout, the host skip draws one for the actor", () => {
    const module = startRummikub(0);
    const first = module.getPublicState().currentTurnPlayerId!;
    expect(advance(module, 60 * 60_000)).toBe(false);
    expect(module.isTurnTimed()).toBe(false);
    expect(module.getCurrentActorId()).toBe(first);

    expect(module.skipActor()).toMatchObject({ ok: true });
    const pub = module.getPublicState();
    expect(pub.currentTurnPlayerId).not.toBe(first);
    expect(pub.lastEvent).toMatchObject({ kind: "draw", playerId: first });
  });
});

// =============================== KING GAME ===============================

describe("kinggame — host-skip hooks", () => {
  it("the king is the actor while a mission is pending; skipping deals a new turn", () => {
    const module = new KingGameModule();
    module.start({ players: makePlayers(4), options: {}, randomSeed: "timer-king" });
    expect(module.getCurrentActorId()).toBeNull(); // setup
    act(module, "p0", KING_ACTIONS.configure, { mode: "mild" }, true);

    const pub = module.getPublicState();
    expect(module.getCurrentActorId()).toBe(pub.kingPlayerId);
    expect(module.isTurnTimed()).toBe(false);

    expect(module.skipActor()).toMatchObject({ ok: true });
    const next = module.getPublicState();
    expect(next.round).toBe(pub.round + 1);
    expect(next.phase).toBe("command");
    expect(next.command).toBeNull();
  });
});

// =============================== VOTE CHIP ===============================

describe("end vote tally — 찬성 n / 접속 N · 과반 m (connected base)", () => {
  type Tally = { agreeCount: number; rejectCount: number; connectedCount: number; needed: number };
  type VoteModule = {
    handleAction: UpstageModule["handleAction"];
    onPlayerLeave(id: string): void;
    getPublicState(): { endVote: (Tally & { votes: Record<string, boolean> }) | null };
  };

  const cases: Array<{ name: string; make: () => VoteModule; propose: string; vote: string }> = [
    {
      name: "upstage",
      propose: UPSTAGE_ACTIONS.proposeEnd,
      vote: UPSTAGE_ACTIONS.voteEnd,
      make: () => startUpstage(5).module,
    },
    {
      name: "allout",
      propose: ALLOUT_ACTIONS.proposeEnd,
      vote: ALLOUT_ACTIONS.voteEnd,
      make: () => startAllout(5).module,
    },
    {
      name: "rummikub",
      propose: RUMMIKUB_ACTIONS.proposeEnd,
      vote: RUMMIKUB_ACTIONS.voteEnd,
      make: () => {
        const module = new RummikubModule();
        module.start({ players: makePlayers(5), options: {}, randomSeed: "vote-rk" });
        act(module, "p0", RUMMIKUB_ACTIONS.configure, { turnSeconds: 0 }, true);
        return module;
      },
    },
    {
      name: "dice",
      propose: DICE_ACTIONS.proposeEnd,
      vote: DICE_ACTIONS.voteEnd,
      make: () => {
        const module = new DiceModule();
        module.start({ players: makePlayers(5), options: {}, randomSeed: "vote-dice" });
        act(module, "p0", DICE_ACTIONS.configure, { totalRounds: 3 }, true);
        for (let i = 0; i < 5; i += 1) act(module, `p${i}`, DICE_ACTIONS.roll);
        act(module, "p0", DICE_ACTIONS.nextRound); // votes open from round 2
        return module;
      },
    },
  ];

  for (const c of cases) {
    it(`${c.name}: exposes agree / connected / needed, and a drop shrinks the base`, () => {
      const module = c.make();
      expect(act(module, "p0", c.propose)).toMatchObject({ ok: true });
      expect(module.getPublicState().endVote).toMatchObject({
        agreeCount: 1,
        rejectCount: 0,
        connectedCount: 5,
        needed: 3,
      });

      act(module, "p1", c.vote, { agree: false });
      expect(module.getPublicState().endVote).toMatchObject({ agreeCount: 1, rejectCount: 1, connectedCount: 5 });

      // one player drops: 4 connected → a majority is still 3
      module.onPlayerLeave("p4");
      expect(module.getPublicState().endVote).toMatchObject({ agreeCount: 1, connectedCount: 4, needed: 3 });

      // the voter who said no drops: their vote no longer counts, base 3 → 2 needed
      module.onPlayerLeave("p1");
      expect(module.getPublicState().endVote).toMatchObject({
        agreeCount: 1,
        rejectCount: 0,
        connectedCount: 3,
        needed: 2,
      });
      // the raw votes map is still there for older clients
      expect(module.getPublicState().endVote?.votes.p0).toBe(true);
    });
  }
});

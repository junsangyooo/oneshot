import { describe, expect, it } from "vitest";
import type { PublicPlayerState, StopwatchSettings } from "@oneshot/shared";
import {
  STOPWATCH_ACTIONS,
  STOPWATCH_TOLERANCE_MS,
  defaultStopwatchOptions,
  formatStopwatch,
  gameCatalog,
  stopwatchDigit,
  stopwatchScore,
} from "@oneshot/shared";
import { getGameModule } from "../src/games/registry";
import { StopwatchModule } from "../src/games/stopwatch/StopwatchModule";

const makePlayers = (count: number): PublicPlayerState[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `p${index + 1}`,
    nickname: `P${index + 1}`,
    avatarKey: "01",
    themeId: "pop",
    seatIndex: index,
    isHost: index === 0,
    connectionStatus: "online" as const,
    joinedAt: index,
    lastSeenAt: index,
  }));

const act = (m: StopwatchModule, playerId: string, type: string, payload?: unknown, isHost = playerId === "p1") =>
  m.handleAction({ playerId, action: { type, payload, clientActionId: "t" }, isHost });

/** a module on a fake clock, configured and in play */
const setup = (count: number, settings: Partial<StopwatchSettings> = {}) => {
  const m = new StopwatchModule();
  let clock = 1_000_000;
  m.now = () => clock;
  m.start({ players: makePlayers(count), options: defaultStopwatchOptions, randomSeed: "s" });
  const configured = act(m, "p1", STOPWATCH_ACTIONS.configure, { mode: "sum", targetS: 10, clock: "hide3", ...settings });
  expect(configured.ok).toBe(true);
  /** one run: start, wait `ms` on the server clock, stop claiming `claimed` (default: exact) */
  const run = (id: string, ms: number, claimed: number | undefined = ms) => {
    expect(act(m, id, STOPWATCH_ACTIONS.start).ok).toBe(true);
    clock += ms;
    return act(m, id, STOPWATCH_ACTIONS.stop, claimed === undefined ? {} : { elapsedMs: claimed });
  };
  return { m, run, tick: (ms: number) => (clock += ms) };
};
const pub = (m: StopwatchModule, id: string) => m.getPublicState().players.find((p) => p.playerId === id)!;

describe("stopwatch helpers", () => {
  it("reads the millisecond digit and scores each mode", () => {
    expect(stopwatchDigit(3217)).toBe(7);
    expect(stopwatchDigit(10_000)).toBe(0);
    expect(stopwatchScore("sum", [3217, 1408], 0)).toBe(15);
    expect(stopwatchScore("product", [3217, 1408], 0)).toBe(56);
    expect(stopwatchScore("product", [3210, 1408], 0)).toBe(0);
    expect(stopwatchScore("sum", [3217], 0)).toBeNull();
    expect(stopwatchScore("target", [9876], 10_000)).toBe(124);
    expect(formatStopwatch(3217)).toBe("3.217");
    expect(formatStopwatch(45)).toBe("0.045");
  });
});

describe("StopwatchModule", () => {
  it("is registered and in the catalog with no lobby options", () => {
    expect(getGameModule("stopwatch")).toBeInstanceOf(StopwatchModule);
    expect(gameCatalog.find((g) => g.id === "stopwatch")).toMatchObject({ minPlayers: 1, maxPlayers: null, status: "available" });
  });

  it("only the host configures, once, with valid settings", () => {
    const m = new StopwatchModule();
    m.start({ players: makePlayers(2), options: defaultStopwatchOptions, randomSeed: "s" });
    expect(m.getPublicState().phase).toBe("setup");
    expect(act(m, "p2", STOPWATCH_ACTIONS.configure, { mode: "sum", targetS: 10, clock: "show" }, false)).toMatchObject({ code: "HOST_ONLY" });
    for (const bad of [null, {}, { mode: "x", targetS: 10, clock: "show" }, { mode: "target", targetS: 7, clock: "show" }, { mode: "target", targetS: 10, clock: "peek" }]) {
      expect(act(m, "p1", STOPWATCH_ACTIONS.configure, bad).ok).toBe(false);
    }
    expect(act(m, "p1", STOPWATCH_ACTIONS.start).ok).toBe(false); // not yet
    expect(act(m, "p1", STOPWATCH_ACTIONS.configure, { mode: "target", targetS: 5, clock: "hidden" }).ok).toBe(true);
    expect(m.getPublicState()).toMatchObject({ phase: "play", mode: "target", targetMs: 5000, clock: "hidden", runsNeeded: 1 });
    // a second [시작] crossing the first is stale, not an error
    expect(act(m, "p1", STOPWATCH_ACTIONS.configure, { mode: "sum", targetS: 5, clock: "hidden" })).toMatchObject({ code: "STALE_ACTION" });
  });

  it("sum: two runs, the millisecond digits added; the scoreboard is live", () => {
    const { m, run } = setup(2);
    expect(run("p1", 3217).ok).toBe(true);
    expect(pub(m, "p1")).toMatchObject({ runs: [3217], done: false, score: null, running: false });
    run("p1", 1408);
    expect(pub(m, "p1")).toMatchObject({ runs: [3217, 1408], done: true, score: 15, rank: 1 });
    expect(m.isOver()).toBeNull(); // p2 has not played
    run("p2", 2009);
    run("p2", 999);
    expect(pub(m, "p2")).toMatchObject({ score: 18, rank: 1 });
    expect(pub(m, "p1").rank).toBe(2);
    const result = m.isOver()!;
    expect(result.ranking.map((r) => [r.playerId, r.rank, r.scoreDelta])).toEqual([["p2", 1, 18], ["p1", 2, 15]]);
    expect(result.winnerPlayerIds).toEqual(["p2"]);
    expect(m.getPublicState().phase).toBe("over");
  });

  it("product: a 0 sinks you; ties share a rank", () => {
    const { m, run } = setup(3, { mode: "product" });
    run("p1", 1230); run("p1", 1009); // 0 × 9 = 0
    run("p2", 1233); run("p2", 1003); // 3 × 3 = 9
    run("p3", 1239); run("p3", 1001); // 9 × 1 = 9
    const result = m.isOver()!;
    expect(result.ranking.map((r) => [r.playerId, r.rank, r.scoreDelta])).toEqual([["p2", 1, 9], ["p3", 1, 9], ["p1", 3, 0]]);
    expect(result.winnerPlayerIds).toEqual(["p2", "p3"]);
  });

  it("target: one run, closest wins, over and under count the same", () => {
    const { m, run } = setup(3, { mode: "target", targetS: 10 });
    run("p1", 10_120); // 120 over
    run("p2", 9_950); // 50 under
    run("p3", 10_050); // 50 over
    const result = m.isOver()!;
    expect(result.ranking.map((r) => [r.playerId, r.rank, r.scoreDelta])).toEqual([["p2", 1, 50], ["p3", 1, 50], ["p1", 3, 120]]);
  });

  it("the client's time is kept within the tolerance; beyond it the server's own is used", () => {
    const { m, run } = setup(1, { mode: "target" });
    run("p1", 10_000, 10_000 + STOPWATCH_TOLERANCE_MS); // claimed within the window
    expect(pub(m, "p1").runs).toEqual([10_000 + STOPWATCH_TOLERANCE_MS]);
    const two = setup(1, { mode: "target" });
    two.run("p1", 12_345, 10_000); // a tampered claim far from the server's measure
    expect(pub(two.m, "p1").runs).toEqual([12_345]);
    const three = setup(1, { mode: "target" });
    three.run("p1", 9_000, undefined); // a reload mid-run: no claim, the server's time
    expect(pub(three.m, "p1").runs).toEqual([9_000]);
    const four = setup(1);
    expect(act(four.m, "p1", STOPWATCH_ACTIONS.start).ok).toBe(true);
    for (const bad of [-1, Number.NaN, "3", Infinity]) {
      expect(act(four.m, "p1", STOPWATCH_ACTIONS.stop, { elapsedMs: bad }).ok).toBe(false);
    }
  });

  it("double taps and late taps are stale, never a second run", () => {
    const { m, run, tick } = setup(2);
    expect(act(m, "p1", STOPWATCH_ACTIONS.stop, { elapsedMs: 5 })).toMatchObject({ code: "STALE_ACTION" });
    expect(act(m, "p1", STOPWATCH_ACTIONS.start).ok).toBe(true);
    expect(pub(m, "p1").running).toBe(true);
    expect(act(m, "p1", STOPWATCH_ACTIONS.start)).toMatchObject({ code: "STALE_ACTION" });
    tick(1000);
    act(m, "p1", STOPWATCH_ACTIONS.stop, { elapsedMs: 1000 });
    expect(act(m, "p1", STOPWATCH_ACTIONS.stop, { elapsedMs: 1000 })).toMatchObject({ code: "STALE_ACTION" });
    run("p1", 1000);
    expect(act(m, "p1", STOPWATCH_ACTIONS.start)).toMatchObject({ code: "STALE_ACTION" }); // all runs used
    expect(pub(m, "p1").runs).toHaveLength(2);
    expect(act(m, "stranger", STOPWATCH_ACTIONS.start).ok).toBe(false);
  });

  it("waits for a dropped player; the host can skip the last one, who ranks last", () => {
    const { m, run } = setup(3);
    m.onPlayerLeave("p3");
    run("p1", 1001); run("p1", 1002);
    expect(m.getCurrentActorId()).toBe("p3"); // two left: the dropped one is offered first (D5)
    run("p2", 1005); run("p2", 1005);
    expect(m.isOver()).toBeNull(); // p3 is still owed a turn
    expect(m.getCurrentActorId()).toBe("p3");
    expect(m.isTurnTimed()).toBe(false);
    expect(m.skipActor().ok).toBe(true);
    expect(pub(m, "p3")).toMatchObject({ skipped: true, done: true, score: null });
    const result = m.isOver()!;
    expect(result.ranking.map((r) => [r.playerId, r.rank])).toEqual([["p2", 1], ["p1", 2], ["p3", 3]]);
  });

  it("D5: a dropped player plus an idle one cannot stall — the host skips them one at a time", () => {
    const { m, run } = setup(3);
    run("p1", 1001); run("p1", 1002); // p1 is done; p2 idles (connected); p3 drops
    m.onPlayerLeave("p3");
    expect(m.getCurrentActorId()).toBe("p3");
    expect(m.skipActor().ok).toBe(true);
    expect(m.getCurrentActorId()).toBe("p2"); // the last one left: nudge / skip after the grace
    expect(m.skipActor().ok).toBe(true);
    expect(m.isOver()?.ranking.map((r) => r.playerId)).toEqual(["p1", "p2", "p3"]);
  });

  it("the end vote stops the game; the unfinished rank last; nobody finished = canceled", () => {
    const { m, run } = setup(3);
    run("p1", 1009); run("p1", 1009);
    act(m, "p2", STOPWATCH_ACTIONS.proposeEnd);
    expect(m.getPublicState().endVote).toMatchObject({ agreeCount: 1, needed: 2 });
    act(m, "p1", STOPWATCH_ACTIONS.voteEnd, { agree: true });
    expect(m.getPublicState()).toMatchObject({ phase: "over", stopped: true });
    const result = m.isOver()!;
    expect(result.ranking.map((r) => [r.playerId, r.rank])).toEqual([["p1", 1], ["p2", 2], ["p3", 2]]);
    expect(result.canceled).toBe(false);

    const empty = setup(2);
    act(empty.m, "p1", STOPWATCH_ACTIONS.proposeEnd);
    act(empty.m, "p2", STOPWATCH_ACTIONS.voteEnd, { agree: true });
    expect(empty.m.isOver()).toMatchObject({ canceled: true, winnerPlayerIds: [] });
  });

  it("a disconnected voter does not deadlock the vote; a rejected vote cools down", () => {
    const { m } = setup(3);
    m.onPlayerLeave("p3");
    act(m, "p1", STOPWATCH_ACTIONS.proposeEnd);
    expect(m.getPublicState().endVote).toMatchObject({ connectedCount: 2, needed: 2 });
    act(m, "p2", STOPWATCH_ACTIONS.voteEnd, { agree: false });
    expect(m.getPublicState().endVote).toBeNull();
    expect(m.getPublicState().endVoteCooldownUntil).not.toBeNull();
    expect(act(m, "p1", STOPWATCH_ACTIONS.proposeEnd)).toMatchObject({ detail: { key: "voteCooldown" } });
  });

  it("kick: no ghost id, and kicking the last one we waited on ends the game", () => {
    const { m, run } = setup(3);
    run("p1", 1001); run("p1", 1002);
    act(m, "p2", STOPWATCH_ACTIONS.start);
    run("p3", 1003); run("p3", 1003);
    m.onPlayerRemoved("p2");
    expect(JSON.stringify(m.getPublicState())).not.toContain("p2");
    const result = m.isOver()!;
    expect(result.ranking.map((r) => r.playerId)).toEqual(["p3", "p1"]);
    m.onPlayerRemoved("p1"); // after the end too
    expect(JSON.stringify(m.isOver())).not.toContain("p1");
  });

  it("bots of every size finish", () => {
    for (const count of [1, 2, 5, 12]) {
      for (const mode of ["sum", "product", "target"] as const) {
        const { m, run } = setup(count, { mode });
        for (let i = 1; i <= count; i += 1) {
          run(`p${i}`, 1000 + i * 37);
          if (mode !== "target") run(`p${i}`, 2000 + i * 11);
        }
        const result = m.isOver()!;
        expect(result.ranking).toHaveLength(count);
        expect(result.ranking[0]!.rank).toBe(1);
      }
    }
  });
});

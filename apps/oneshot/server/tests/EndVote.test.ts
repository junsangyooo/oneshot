import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AlloutCard, GameAction } from "@oneshot/shared";
import { ALLOUT_ACTIONS, DICE_ACTIONS, END_VOTE_COOLDOWN_MS, UPSTAGE_ACTIONS } from "@oneshot/shared";
import { AlloutModule } from "../src/games/allout/AlloutModule";
import { DiceModule } from "../src/games/dice/DiceModule";
import { EndVote } from "../src/games/endVote";
import type { GameModule } from "../src/games/GameModule";
import { UpstageModule } from "../src/games/upstage/UpstageModule";
import { makePlayers } from "./helpers/players";

// One EndVote for every ranked game (A1) and the bugs the seven copies had:
// C2 a kicked proposer stayed in an open vote (dice / allout / upstage),
// C3 a return did not re-count (allout / upstage: agree 3 / needed 3 stayed open).

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

type AnyModule = GameModule<unknown, unknown, unknown>;
let n = 0;
const act = (m: AnyModule, playerId: string, type: string, payload?: unknown, isHost = false) =>
  m.handleAction({ playerId, action: { type, payload, clientActionId: `v${(n += 1)}` } as GameAction, isHost });
const endVoteOf = (m: AnyModule) => (m.getPublicState() as { endVote: { proposedBy: string; agreeCount: number; needed: number } | null }).endVote;

type Case = { name: string; make: (count: number) => { m: AnyModule; ids: string[] }; propose: string; vote: string };

const cases: Case[] = [
  {
    name: "dice",
    propose: DICE_ACTIONS.proposeEnd,
    vote: DICE_ACTIONS.voteEnd,
    make: (count) => {
      const m = new DiceModule() as AnyModule;
      const players = makePlayers(count);
      m.start({ players, options: {}, randomSeed: "vote" });
      const ids = players.map((p) => p.id);
      act(m, ids[0]!, DICE_ACTIONS.configure, { totalRounds: 5 }, true);
      for (const id of ids) act(m, id, DICE_ACTIONS.roll);
      act(m, ids[0]!, DICE_ACTIONS.nextRound, undefined, true); // round 2: votes allowed
      return { m, ids };
    },
  },
  {
    name: "allout",
    propose: ALLOUT_ACTIONS.proposeEnd,
    vote: ALLOUT_ACTIONS.voteEnd,
    make: (count) => {
      const m = new AlloutModule() as AnyModule;
      const players = makePlayers(count);
      m.start({ players, options: {}, randomSeed: "vote" });
      act(m, players[0]!.id, ALLOUT_ACTIONS.configure, { totalRounds: 3, bankruptcyOn: false, bankruptcyLimit: 15, turnSeconds: 0 }, true);
      return { m, ids: players.map((p) => p.id) };
    },
  },
  {
    name: "upstage",
    propose: UPSTAGE_ACTIONS.proposeEnd,
    vote: UPSTAGE_ACTIONS.voteEnd,
    make: (count) => {
      const m = new UpstageModule() as AnyModule;
      const players = makePlayers(count);
      m.start({ players, options: {}, randomSeed: "vote" });
      act(m, players[0]!.id, UPSTAGE_ACTIONS.configure, { penalty: false, totalHands: 3, turnSeconds: 0 }, true);
      return { m, ids: players.map((p) => p.id) };
    },
  },
];

describe.each(cases)("$name end vote", ({ make, propose, vote }) => {
  it("C2: a kicked proposer never stays behind an open vote", () => {
    const { m, ids } = make(5);
    expect(act(m, ids[1]!, propose)).toMatchObject({ ok: true });
    expect(endVoteOf(m)?.proposedBy).toBe(ids[1]);
    m.onPlayerRemoved(ids[1]!);
    expect(endVoteOf(m)?.proposedBy).not.toBe(ids[1]);
    expect(endVoteOf(m)).toBeNull();
    // and a fresh proposal is possible right away (no cooldown for a closed vote)
    expect(act(m, ids[2]!, propose)).toMatchObject({ ok: true });
  });

  it("C3: a returning agree-voter re-counts the vote (and it passes)", () => {
    const { m, ids } = make(5);
    const [p1, p2, p3] = ids as [string, string, string];
    act(m, p1, propose); // agree 1 / 5
    act(m, p2, vote, { agree: true }); // 2 / 5
    m.onPlayerLeave(p2); // base 4: agree counted 1 / need 3
    act(m, p3, vote, { agree: true }); // 2 / need 3 — still open
    expect(endVoteOf(m)).not.toBeNull();
    m.onPlayerReturn(p2); // base 5: p1 + p2 + p3 = 3 / need 3 → passes
    expect(endVoteOf(m)).toBeNull();
    expect(m.isOver()).not.toBeNull();
  });

  it("a dropped voter cannot deadlock it and a rejected vote starts the cooldown", () => {
    const { m, ids } = make(4);
    act(m, ids[0]!, propose);
    act(m, ids[1]!, vote, { agree: false });
    act(m, ids[2]!, vote, { agree: false }); // can no longer pass → rejected
    expect(endVoteOf(m)).toBeNull();
    expect(act(m, ids[3]!, propose)).toMatchObject({ ok: false, detail: { key: "voteCooldown" } });
    vi.advanceTimersByTime(END_VOTE_COOLDOWN_MS + 1);
    expect(act(m, ids[3]!, propose)).toMatchObject({ ok: true });
  });
});

describe("EndVote class", () => {
  it("counts the connected base, closes on a removed proposer, re-counts on return", () => {
    const connected = new Set(["a", "b", "c", "d"]);
    const vote = new EndVote(() => [...connected]);
    expect(vote.propose("a")).toBe("open");
    expect(vote.view()).toMatchObject({ proposedBy: "a", agreeCount: 1, connectedCount: 4, needed: 3 });
    expect(vote.vote("b", true)).toBe("open");
    connected.delete("b"); // b drops: 1 / need 2 of 3
    expect(vote.recount()).toBe("open");
    connected.add("b"); // back: 2 / need 3 of 4
    expect(vote.recount()).toBe("open");
    expect(vote.removePlayer("a")).toBe("none"); // proposer gone → closed, no cooldown
    expect(vote.view()).toBeNull();
    expect(vote.proposeRefusal()).toBeNull();
  });

  it("passes when a drop shrinks the base under the agrees", () => {
    const connected = new Set(["a", "b", "c", "d"]);
    const vote = new EndVote(() => [...connected]);
    vote.propose("a");
    vote.vote("b", true);
    connected.delete("d");
    connected.delete("c");
    expect(vote.recount()).toBe("passed");
    expect(vote.view()).toBeNull();
  });

  it("refuses while open or cooling down, with the detail keys the clients read", () => {
    let now = 1000;
    const vote = new EndVote(() => ["a", "b"], () => now);
    vote.propose("a");
    expect(vote.proposeRefusal()).toMatchObject({ detail: { key: "voteOpen" } });
    expect(vote.vote("b", false)).toBe("rejected");
    expect(vote.proposeRefusal()).toMatchObject({ detail: { key: "voteCooldown", params: { seconds: 30 } } });
    expect(vote.cooldownView()).toBe(1000 + END_VOTE_COOLDOWN_MS);
    now += END_VOTE_COOLDOWN_MS;
    expect(vote.proposeRefusal()).toBeNull();
    expect(vote.removePlayer("zz")).toBe("none");
  });
});

// C4: kicked ids must not linger in the last round's ranking.
describe("C4: last-round ranking drops a kicked player", () => {
  it("allout lastRoundRanking", () => {
    const m = new AlloutModule();
    const players = makePlayers(3);
    m.start({ players, options: {}, randomSeed: "c4" });
    const core = m.forTest_core();
    core.configure(true, { totalRounds: 3, bankruptcyOn: false, bankruptcyLimit: 15, turnSeconds: 0 });
    const [a, b, c] = players.map((p) => p.id) as [string, string, string];
    const red = (id: string, value: number): AlloutCard => ({ id, kind: "number", color: "red", value });
    core.forTest_setTop(red("top", 7), "red");
    core.forTest_setTurn(a);
    core.forTest_setHand(a, [red("a1", 5)]);
    core.forTest_setHand(b, [red("b1", 6)]);
    expect(core.play(a, { cards: ["a1"] }).ok).toBe(true);
    expect(core.getPublicState().currentTurnPlayerId).toBe(b);
    expect(core.play(b, { cards: ["b1"] }).ok).toBe(true);
    expect(m.getPublicState().phase).toBe("roundEnd");
    expect(m.getPublicState().lastRoundRanking).toContain(c);
    m.onPlayerRemoved(c);
    expect(m.getPublicState().lastRoundRanking).not.toContain(c);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AlloutCard } from "@oneshot/shared";
import { ALLOUT_ACTIONS, DICE_ACTIONS, END_VOTE_COOLDOWN_MS, UPSTAGE_ACTIONS } from "@oneshot/shared";
import { AlloutModule } from "../src/games/allout/AlloutModule";
import { DiceModule } from "../src/games/dice/DiceModule";
import { EndVote } from "../src/games/endVote";
import type { GameModule } from "../src/games/GameModule";
import { UpstageModule } from "../src/games/upstage/UpstageModule";
import { act, makePlayers } from "./helpers/players";
import { createRoomHarness, joinRoom, type RoomHarness, sendAction, startRoomGame } from "./helpers/room";
import { tableVote } from "./helpers/vote";

// One end vote for every ranked game — counted by the room (TableEndVote), the
// game only says when it may open and how it ends — and the bugs the seven
// per-game copies had:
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
type Table = { m: AnyModule; ids: string[] };
type Case = { name: string; make: (count: number) => Table };

const cases: Case[] = [
  {
    name: "dice",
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
    make: (count) => {
      const m = new UpstageModule() as AnyModule;
      const players = makePlayers(count);
      m.start({ players, options: {}, randomSeed: "vote" });
      act(m, players[0]!.id, UPSTAGE_ACTIONS.configure, { penalty: false, totalHands: 3, turnSeconds: 0 }, true);
      return { m, ids: players.map((p) => p.id) };
    },
  },
];

const open = (make: Case["make"], count: number) => {
  const table = make(count);
  return { ...table, v: tableVote(table.m, table.ids) };
};

describe.each(cases)("$name end vote", ({ make }) => {
  it("C2: a kicked proposer never stays behind an open vote", () => {
    const { m, ids, v } = open(make, 5);
    expect(v.propose(ids[1]!)).toMatchObject({ ok: true });
    expect(v.state().endVote?.proposedBy).toBe(ids[1]);
    v.remove(ids[1]!);
    expect(v.state().endVote?.proposedBy).not.toBe(ids[1]);
    expect(v.state().endVote).toBeNull();
    // and a fresh proposal is possible right away (no cooldown for a closed vote)
    expect(v.propose(ids[2]!)).toMatchObject({ ok: true });
  });

  it("C3: a returning agree-voter re-counts the vote (and it passes)", () => {
    const { m, ids, v } = open(make, 5);
    const [p1, p2, p3] = ids as [string, string, string];
    v.propose(p1); // agree 1 / 5
    v.vote(p2, true); // 2 / 5
    v.drop(p2); // base 4: agree counted 1 / need 3
    v.vote(p3, true); // 2 / need 3 — still open
    expect(v.state().endVote).not.toBeNull();
    v.back(p2); // base 5: p1 + p2 + p3 = 3 / need 3 → passes
    expect(v.state().endVote).toBeNull();
    expect(m.isOver()).not.toBeNull();
  });

  it("a dropped voter cannot deadlock it and a rejected vote starts the cooldown", () => {
    const { m, ids, v } = open(make, 4);
    v.propose(ids[0]!);
    v.vote(ids[1]!, false);
    v.vote(ids[2]!, false); // can no longer pass → rejected
    expect(v.state().endVote).toBeNull();
    expect(v.propose(ids[3]!)).toMatchObject({ ok: false, detail: { key: "voteCooldown" } });
    vi.advanceTimersByTime(END_VOTE_COOLDOWN_MS + 1);
    expect(v.propose(ids[3]!)).toMatchObject({ ok: true });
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

// The room runs the vote (room:proposeEnd / room:voteEnd): acks, refusals and
// the re-count on every seat change, through the real PartyRoomCore.
describe("room end vote", () => {
  const diceRound2 = (seats: number) => {
    const h = createRoomHarness();
    const ids = Array.from({ length: seats }, (_, i) => joinRoom(h, `p${i + 1}`).playerId);
    startRoomGame(h, ids[0]!, "dice");
    sendAction(h, ids[0]!, DICE_ACTIONS.configure, { totalRounds: 5 });
    for (const id of ids) sendAction(h, id, DICE_ACTIONS.roll);
    sendAction(h, ids[0]!, DICE_ACTIONS.nextRound);
    h.clear();
    return { h, ids };
  };
  const propose = (h: RoomHarness, playerId: string, clientActionId?: string) =>
    h.core.handleMessage(playerId, { type: "room:proposeEnd", ...(clientActionId ? { clientActionId } : {}) });
  const cast = (h: RoomHarness, playerId: string, agree: boolean, clientActionId?: string) =>
    h.core.handleMessage(playerId, { type: "room:voteEnd", agree, ...(clientActionId ? { clientActionId } : {}) });
  const view = (h: RoomHarness) => h.core.toState().activeGame?.endVote ?? null;

  it("lays the vote onto activeGame and acks both messages like any game action", () => {
    const { h, ids } = diceRound2(3);
    const seq = h.core.toState().activeGame?.actionSeq;
    propose(h, ids[0]!, "v-1");
    expect(view(h)).toMatchObject({ proposedBy: ids[0], agreeCount: 1, connectedCount: 3, needed: 2 });
    expect(h.core.toState().activeGame?.endVoteCooldownUntil).toBeNull();
    expect(h.acks.at(-1)).toMatchObject({ playerId: ids[0], clientActionId: "v-1" });
    expect(h.core.toState().activeGame?.actionSeq).toBe(seq! + 1);
    expect(h.acks.at(-1)?.actionSeq).toBe(seq! + 1);
    cast(h, ids[1]!, true, "v-2");
    expect(h.acks.at(-1)).toMatchObject({ playerId: ids[1], clientActionId: "v-2" });
    expect(h.core.toState().phase).toBe("results");
    expect(h.core.toState().activeGame?.endVote).toBeUndefined(); // only while the game runs
  });

  it("keeps the game's own gate (dice: from round 2) and refuses crossed or late messages quietly", () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host").playerId;
    const guest = joinRoom(h, "guest").playerId;
    startRoomGame(h, host, "dice");
    sendAction(h, host, DICE_ACTIONS.configure, { totalRounds: 3 });
    propose(h, host, "early");
    expect(h.errors.at(-1)).toMatchObject({ code: "INVALID_ACTION", clientActionId: "early", detail: { key: "dice.voteFromRound2" } });
    sendAction(h, host, DICE_ACTIONS.roll);
    sendAction(h, guest, DICE_ACTIONS.roll);
    sendAction(h, host, DICE_ACTIONS.nextRound);
    cast(h, guest, true, "no-vote");
    expect(h.errors.at(-1)).toMatchObject({ code: "STALE_ACTION", clientActionId: "no-vote" });
    propose(h, host);
    propose(h, guest, "crossed"); // two proposals crossed on the wire
    expect(h.errors.at(-1)).toMatchObject({ code: "STALE_ACTION", clientActionId: "crossed" });
    cast(h, guest, false);
    expect(view(h)).toBeNull(); // 1 of 2 can no longer pass → rejected
    propose(h, guest, "cooling");
    expect(h.errors.at(-1)).toMatchObject({ code: "INVALID_ACTION", clientActionId: "cooling", detail: { key: "voteCooldown" } });
  });

  it("a watcher cannot vote, and a game without an end vote refuses it", () => {
    const { h } = diceRound2(2);
    const late = joinRoom(h, "late").playerId; // watches the running game
    propose(h, late, "watch");
    expect(h.errors.at(-1)).toMatchObject({ code: "STALE_ACTION", clientActionId: "watch" });

    const king = createRoomHarness("KING");
    const host = joinRoom(king, "host").playerId;
    joinRoom(king, "a");
    startRoomGame(king, host, "kinggame");
    propose(king, host, "king");
    expect(king.errors.at(-1)).toMatchObject({ code: "INVALID_ACTION", clientActionId: "king" });
    expect(king.core.toState().activeGame?.endVote).toBeUndefined();
  });

  it("re-counts on a drop, a return, a kick and a forfeit", () => {
    // drop: 2 of 4 → 2 of 3 passes
    const dropped = diceRound2(4);
    propose(dropped.h, dropped.ids[0]!);
    cast(dropped.h, dropped.ids[1]!, true);
    expect(dropped.h.core.toState().phase).toBe("game");
    dropped.h.core.markReconnecting(dropped.ids[3]!);
    expect(dropped.h.core.toState().phase).toBe("results");

    // forfeit (dice removes the seat): 2 of 4 → 2 of 3 passes
    const forfeited = diceRound2(4);
    propose(forfeited.h, forfeited.ids[0]!);
    cast(forfeited.h, forfeited.ids[1]!, true);
    forfeited.h.core.handleMessage(forfeited.ids[3]!, { type: "room:forfeit" });
    expect(forfeited.h.core.toState().phase).toBe("results");

    // kick of the proposer: the vote closes with no cooldown
    const kicked = diceRound2(4);
    propose(kicked.h, kicked.ids[1]!);
    kicked.h.core.handleMessage(kicked.ids[0]!, { type: "room:kickPlayer", playerId: kicked.ids[1]! });
    expect(view(kicked.h)).toBeNull();
    expect(kicked.h.core.toState().activeGame?.endVoteCooldownUntil).toBeNull();
    propose(kicked.h, kicked.ids[2]!, "again");
    expect(view(kicked.h)).toMatchObject({ proposedBy: kicked.ids[2], connectedCount: 3 });
  });
});

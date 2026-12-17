import { describe, it, expect } from "vitest";
import type { AlloutCard, AlloutPublicState } from "@oneshot/shared";
import { AlloutCore } from "../src/games/allout/alloutCore";
import type { GameModule } from "../src/games/GameModule";
import { tableVote } from "./helpers/vote";
import { makePlayers } from "./helpers/players";

const setupCore = (
  n: number,
  opts?: Partial<{ totalRounds: number; bankruptcyOn: boolean; bankruptcyLimit: number }>,
): AlloutCore => {
  const core = new AlloutCore();
  core.start({ players: makePlayers(n, "p", 0), randomSeed: "seed-allout-1" });
  core.configure(true, { totalRounds: 2, bankruptcyOn: false, bankruptcyLimit: 15, ...opts });
  return core;
};

// ------- test card factories -------
const N = (id: string, color: "red" | "yellow" | "blue" | "green", value: number): AlloutCard => ({
  id,
  kind: "number",
  color,
  value,
});
const P2 = (id: string, color: "red" | "yellow" | "blue" | "green"): AlloutCard => ({ id, kind: "plus2", color });
const SH = (id: string, color: "red" | "yellow" | "blue" | "green"): AlloutCard => ({ id, kind: "shield", color });
const RV = (id: string, color: "red" | "yellow" | "blue" | "green"): AlloutCard => ({ id, kind: "reverse", color });
const RF = (id: string): AlloutCard => ({ id, kind: "reflect" });
const XC = (id: string): AlloutCard => ({ id, kind: "exchange" });

describe("allout deck & deal", () => {
  it("deals 7 each, single deck for <=8, draw pile = 80-7n-1, number start card", () => {
    const core = setupCore(4);
    const pub = core.getPublicState();
    expect(pub.phase).toBe("play");
    expect(pub.players.every((p) => p.handCount === 7)).toBe(true);
    expect(pub.drawPileCount).toBe(80 - 7 * 4 - 1);
    expect(pub.top?.card.kind).toBe("number");
    expect(pub.doubleDeck).toBe(false);
    expect(pub.currentTurnPlayerId).toBe("p0");
  });

  it("doubles deck for 9+ players (160 cards)", () => {
    const core = setupCore(9);
    const pub = core.getPublicState();
    expect(pub.doubleDeck).toBe(true);
    expect(pub.drawPileCount).toBe(160 - 7 * 9 - 1);
  });

  it("getStateFor returns 7 private hand cards, hidden from public", () => {
    const core = setupCore(3);
    expect(core.getStateFor("p1").hand.length).toBe(7);
    const pub = core.getPublicState();
    expect((pub as unknown as { hands?: unknown }).hands).toBeUndefined();
  });
});

describe("allout play validation", () => {
  it("rejects a card matching neither color nor number", () => {
    const core = setupCore(2);
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setTurn("p0");
    core.forTest_setHand("p0", [N("c1", "blue", 3)]);
    const r = core.play("p0", { cards: ["c1"] });
    expect(r.ok).toBe(false);
  });

  it("accepts a color match and advances the turn + updates active color", () => {
    const core = setupCore(2);
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setTurn("p0");
    core.forTest_setHand("p0", [N("c1", "red", 3), N("keep", "blue", 9)]);
    const r = core.play("p0", { cards: ["c1"] });
    expect(r.ok).toBe(true);
    const pub = core.getPublicState();
    expect(pub.top?.color).toBe("red");
    expect(pub.currentTurnPlayerId).toBe("p1");
  });

  it("accepts a multi-card same-number set (red5 + blue5) and sets color to the last card", () => {
    const core = setupCore(3);
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setTurn("p0");
    core.forTest_setHand("p0", [N("a", "red", 5), N("b", "blue", 5)]);
    const r = core.play("p0", { cards: ["a", "b"] }); // last = blue5
    expect(r.ok).toBe(true);
    expect(core.getPublicState().top?.color).toBe("blue");
  });

  it("rejects mixing number with a function card", () => {
    const core = setupCore(2);
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setTurn("p0");
    core.forTest_setHand("p0", [N("a", "red", 5), RV("r", "red")]);
    expect(core.play("p0", { cards: ["a", "r"] }).ok).toBe(false);
  });

  it("requires a chosen color for a wild card", () => {
    const core = setupCore(2);
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setTurn("p0");
    core.forTest_setHand("p0", [{ id: "w", kind: "wild" }]);
    expect(core.play("p0", { cards: ["w"] }).ok).toBe(false);
    const r = core.play("p0", { cards: ["w"], chosenColor: "green" });
    expect(r.ok).toBe(true);
    expect(core.getPublicState().top?.color).toBe("green");
  });
});

describe("allout attacks", () => {
  it("plus2 stacks (x2 = +4) and the victim draws the whole pile", () => {
    const core = setupCore(2);
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setTurn("p0");
    core.forTest_setHand("p0", [P2("a", "red"), P2("b", "red"), N("keep", "blue", 9)]);
    core.forTest_setHand("p1", [N("x", "blue", 9)]);
    expect(core.play("p0", { cards: ["a", "b"] }).ok).toBe(true);
    let pub = core.getPublicState();
    expect(pub.pendingAttack).toBe(4);
    expect(pub.currentTurnPlayerId).toBe("p1");
    expect(core.draw("p1").ok).toBe(true); // take the pile
    pub = core.getPublicState();
    expect(pub.pendingAttack).toBe(0);
    expect(pub.players.find((p) => p.playerId === "p1")!.handCount).toBe(1 + 4);
    expect(pub.currentTurnPlayerId).toBe("p0");
  });

  it("shield of the active color clears the whole stack", () => {
    const core = setupCore(2);
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setTurn("p0");
    core.forTest_setPending(6, "p1");
    core.forTest_setHand("p0", [SH("s", "red")]);
    expect(core.play("p0", { cards: ["s"] }).ok).toBe(true);
    expect(core.getPublicState().pendingAttack).toBe(0);
  });

  it("reflect bounces the stack to the previous attacker and reverses direction", () => {
    const core = setupCore(3);
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setPending(4, "p0");
    core.forTest_setTurn("p1");
    core.forTest_setHand("p1", [RF("rf")]);
    expect(core.play("p1", { cards: ["rf"], chosenColor: "red" }).ok).toBe(true);
    const pub = core.getPublicState();
    expect(pub.pendingAttack).toBe(4);
    expect(pub.currentTurnPlayerId).toBe("p0");
    expect(pub.direction).toBe(-1);
  });

  it("reverse with 2 players returns the turn to self", () => {
    const core = setupCore(2);
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setTurn("p0");
    core.forTest_setHand("p0", [RV("r", "red"), N("k", "red", 2)]);
    expect(core.play("p0", { cards: ["r"] }).ok).toBe(true);
    expect(core.getPublicState().currentTurnPlayerId).toBe("p0");
  });

  it("an idle shield plays like a plain card: same colour (or onto a shield), nothing else", () => {
    const core = setupCore(3);
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setTurn("p0");
    core.forTest_setHand("p0", [SH("b", "blue"), SH("s", "red"), N("keep", "green", 1)]);
    expect(core.play("p0", { cards: ["b"] })).toMatchObject({ ok: false, detail: { key: "allout.matchKind" } });
    expect(core.play("p0", { cards: ["s"] }).ok).toBe(true);
    const pub = core.getPublicState();
    expect(pub).toMatchObject({ currentTurnPlayerId: "p1", pendingAttack: 0, top: { color: "red" } });
    // a shield of another colour goes onto a shield, like a reverse onto a reverse
    core.forTest_setHand("p1", [SH("y", "yellow"), N("keep2", "green", 2)]);
    expect(core.play("p1", { cards: ["y"] }).ok).toBe(true);
    expect(core.getPublicState().top).toMatchObject({ color: "yellow" });
  });
});

describe("allout exchange & bankruptcy", () => {
  it("exchange swaps the full hand with the chosen target", () => {
    const core = setupCore(2);
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setTurn("p0");
    core.forTest_setHand("p0", [XC("xc")]);
    core.forTest_setHand("p1", [N("a", "blue", 1), N("b", "blue", 2), N("c", "blue", 3)]);
    expect(core.play("p0", { cards: ["xc"], chosenColor: "blue", exchangeTargetId: "p1" }).ok).toBe(true);
    // p0 now holds p1's old 3 cards; p1 holds p0's empty hand -> p1 finished
    expect(core.getStateFor("p0").hand.length).toBe(3);
  });

  it("bankruptcy eliminates a player who crosses the limit (auto last)", () => {
    const core = setupCore(2, { totalRounds: 1, bankruptcyOn: true, bankruptcyLimit: 8 });
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setPending(4, "p0");
    core.forTest_setTurn("p1");
    core.forTest_setHand("p1", [
      N("a", "blue", 1), N("b", "blue", 2), N("c", "blue", 3),
      N("d", "blue", 4), N("e", "blue", 5), N("f", "blue", 6), N("g", "blue", 7),
    ]); // 7 cards
    expect(core.draw("p1").ok).toBe(true); // take 4 -> 11 >= 8 -> bankrupt
    const pub = core.getPublicState();
    expect(pub.players.find((p) => p.playerId === "p1")!.bankrupt).toBe(true);
    // 2 players, one bankrupt -> round over (final round) -> host finishes
    expect(pub.phase).toBe("roundEnd");
    core.nextRound("p0");
    const result = core.isOver();
    expect(result).not.toBeNull();
    expect(result!.winnerPlayerIds).toContain("p0"); // p1 bankrupt = worst
  });
});

describe("allout edge cases (regression)", () => {
  it("a play after drawing must include the drawn card", () => {
    const core = setupCore(2);
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setTurn("p0");
    core.forTest_setHand("p0", [N("r5", "red", 5), N("keep", "red", 9)]); // r5 legal on red
    core.draw("p0"); // not under attack -> draw 1, sets drawnPending
    expect(core.getStateFor("p0").drawnCardId).not.toBeNull();
    // r5 is otherwise legal, but the play omits the drawn card -> rejected
    expect(core.play("p0", { cards: ["r5"] }).ok).toBe(false);
  });

  it("exchange that hands over an empty hand finishes the target (rank 1)", () => {
    const core = setupCore(2, { totalRounds: 1 });
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setTurn("p0");
    core.forTest_setHand("p0", [XC("xc")]); // only the exchange
    core.forTest_setHand("p1", [N("a", "blue", 1), N("b", "blue", 2)]);
    expect(core.play("p0", { cards: ["xc"], chosenColor: "blue", exchangeTargetId: "p1" }).ok).toBe(true);
    const pub = core.getPublicState();
    expect(pub.players.find((p) => p.playerId === "p1")!.finished).toBe(true);
    expect(pub.lastRoundRanking?.[0]).toBe("p1"); // emptied first -> rank 1
  });

  it("exchange can bankrupt the player who receives a large hand", () => {
    const core = setupCore(2, { totalRounds: 1, bankruptcyOn: true, bankruptcyLimit: 8 });
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setTurn("p0");
    core.forTest_setHand("p0", [XC("xc"), N("k", "red", 9)]);
    core.forTest_setHand("p1", Array.from({ length: 10 }, (_, i) => N(`b${i}`, "blue", (i % 13) + 1)));
    expect(core.play("p0", { cards: ["xc"], chosenColor: "blue", exchangeTargetId: "p1" }).ok).toBe(true);
    expect(core.getPublicState().players.find((p) => p.playerId === "p0")!.bankrupt).toBe(true);
  });

  it("two reverses (even count) return the turn to self with 3 players", () => {
    const core = setupCore(3);
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setTurn("p0");
    core.forTest_setHand("p0", [RV("r1", "red"), RV("r2", "red"), N("k", "red", 2)]);
    expect(core.play("p0", { cards: ["r1", "r2"] }).ok).toBe(true);
    const pub = core.getPublicState();
    expect(pub.currentTurnPlayerId).toBe("p0");
    expect(pub.direction).toBe(1); // even -> direction unchanged
  });

  it("reflect bounces to the previous attacker who then takes the pile", () => {
    const core = setupCore(3);
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setPending(4, "p0");
    core.forTest_setTurn("p1");
    core.forTest_setHand("p1", [RF("rf"), N("k", "red", 2)]);
    expect(core.play("p1", { cards: ["rf"], chosenColor: "red" }).ok).toBe(true);
    let pub = core.getPublicState();
    expect(pub.currentTurnPlayerId).toBe("p0");
    expect(pub.pendingAttack).toBe(4);
    expect(pub.direction).toBe(-1);
    core.forTest_setHand("p0", [N("x", "blue", 9)]);
    expect(core.draw("p0").ok).toBe(true);
    pub = core.getPublicState();
    expect(pub.pendingAttack).toBe(0);
    expect(pub.players.find((p) => p.playerId === "p0")!.handCount).toBe(5);
  });

  it("multi +2 of mixed colors stacks the full amount", () => {
    const core = setupCore(2);
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setTurn("p0");
    core.forTest_setHand("p0", [P2("a", "red"), P2("b", "blue"), N("k", "red", 1)]);
    expect(core.play("p0", { cards: ["a", "b"] }).ok).toBe(true); // red+2 legal opener, blue+2 grouped
    expect(core.getPublicState().pendingAttack).toBe(4);
    expect(core.getPublicState().top?.color).toBe("blue"); // last card sets color
  });
});

// ------- bot full-game driver -------
const botMove = (core: AlloutCore, pub: AlloutPublicState): void => {
  const turn = pub.currentTurnPlayerId;
  if (!turn) throw new Error("play phase with no current turn");
  const me = core.getStateFor(turn);
  const activeOthers = pub.players.filter((p) => p.playerId !== turn && !p.finished).map((p) => p.playerId);

  const attempt = (cardId: string | null): boolean => {
    if (!cardId) return false;
    const card = me.hand.find((c) => c.id === cardId);
    if (!card) return false;
    const extra: { chosenColor?: "red"; exchangeTargetId?: string } = {};
    const colorless = ["plus4", "plus7", "exchange", "reflect", "wild"].includes(card.kind);
    if (colorless) extra.chosenColor = "red";
    if (card.kind === "exchange") {
      if (activeOthers.length === 0) return false;
      extra.exchangeTargetId = activeOthers[0];
    }
    return core.play(turn, { cards: [cardId], ...extra }).ok;
  };

  if (pub.drawnPendingPlayerId === turn) {
    if (attempt(me.drawnCardId)) return;
    core.pass(turn);
    return;
  }
  for (const c of me.hand) {
    if (attempt(c.id)) return;
  }
  core.draw(turn);
};

const playGame = (core: AlloutCore): void => {
  for (let i = 0; i < 300000; i += 1) {
    if (core.isOver()) return;
    const pub = core.getPublicState();
    if (pub.phase === "roundEnd") {
      core.nextRound("p0");
      continue;
    }
    if (pub.phase !== "play") return;
    botMove(core, pub);
  }
  throw new Error("game did not terminate");
};

describe("allout full games (bot loop)", () => {
  for (const n of [2, 3, 4, 6]) {
    it(`completes a ${n}-player, 2-round game with a valid ranking`, () => {
      const core = new AlloutCore();
      core.start({ players: makePlayers(n, "p", 0), randomSeed: `bot-${n}` });
      core.configure(true, { totalRounds: 2, bankruptcyOn: false, bankruptcyLimit: 15 });
      playGame(core);
      const result = core.isOver();
      expect(result).not.toBeNull();
      expect(result!.ranking.length).toBe(n);
      expect(result!.winnerPlayerIds.length).toBeGreaterThanOrEqual(1);
    });
  }

  it("completes a 4-player game with bankruptcy on", () => {
    const core = new AlloutCore();
    core.start({ players: makePlayers(4, "p", 0), randomSeed: "bot-bankrupt" });
    core.configure(true, { totalRounds: 2, bankruptcyOn: true, bankruptcyLimit: 12 });
    playGame(core);
    expect(core.isOver()).not.toBeNull();
  });
});

describe("allout robustness", () => {
  it("removing the current victim mid-attack hands the turn (and pile) onward", () => {
    const core = setupCore(3);
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setPending(4, "p0");
    core.forTest_setTurn("p1"); // p1 is the current victim
    core.onPlayerRemoved("p1");
    const pub = core.getPublicState();
    expect(pub.currentTurnPlayerId).not.toBe("p1");
    expect(pub.currentTurnPlayerId).not.toBeNull(); // game not frozen
    expect(pub.players.some((p) => p.playerId === "p1")).toBe(false);
  });

  it("removing the drawn-pending player advances cleanly", () => {
    const core = setupCore(3);
    core.forTest_setTurn("p1");
    core.draw("p1"); // p1 now has a drawn-pending card
    expect(core.getPublicState().drawnPendingPlayerId).toBe("p1");
    core.onPlayerRemoved("p1");
    const pub = core.getPublicState();
    expect(pub.drawnPendingPlayerId).toBeNull();
    expect(pub.currentTurnPlayerId).not.toBe("p1");
  });

  // the room's vote (TableEndVote) around the core, as AlloutModule exposes it
  const voteOn = (core: AlloutCore, n: number) =>
    tableVote(core as unknown as GameModule<unknown, unknown, unknown>, makePlayers(n, "p", 0).map((p) => p.id));

  it("disconnected players do not deadlock the early-end vote", () => {
    const core = setupCore(3);
    const vote = voteOn(core, 3);
    vote.drop("p2"); // disconnected, cannot vote
    expect(vote.propose("p0").ok).toBe(true); // the proposer agrees
    vote.vote("p1", true); // 2 of 2 connected agree -> end
    const res = core.isOver();
    expect(res).not.toBeNull();
    expect(res!.canceled).toBe(true); // vote-stop -> room returns to lobby
  });

  it("a temporarily disconnected player does not end the game by themselves", () => {
    const core = setupCore(4);
    const vote = voteOn(core, 4);
    vote.drop("p3");
    expect(vote.propose("p0").ok).toBe(true); // 1 of 3 connected
    expect(core.isOver()).toBeNull();
  });
});

describe("allout animation triggers (lastPlay / lastDraw)", () => {
  it("starts null, then lastPlay carries the played card ids + bumps seq", () => {
    const core = setupCore(2);
    expect(core.getPublicState().lastPlay).toBeNull();
    expect(core.getPublicState().lastDraw).toBeNull();

    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setTurn("p0");
    core.forTest_setHand("p0", [N("c1", "red", 3), N("keep", "blue", 9)]);
    expect(core.play("p0", { cards: ["c1"] }).ok).toBe(true);

    const lp = core.getPublicState().lastPlay!;
    expect(lp).not.toBeNull();
    expect(lp.byPlayerId).toBe("p0");
    expect(lp.cardIds).toEqual(["c1"]);
    expect(lp.seq).toBeGreaterThan(0);
  });

  it("lastDraw exposes only the count (no card ids leak) and bumps seq monotonically", () => {
    const core = setupCore(2);
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setTurn("p0");
    core.forTest_setHand("p0", [N("mine", "blue", 3)]); // no legal move -> must draw
    core.forTest_stackDraw([N("secret9", "red", 9)]); // playable: the turn stays
    expect(core.draw("p0").ok).toBe(true);

    const ld = core.getPublicState().lastDraw!;
    expect(ld).not.toBeNull();
    expect(ld.playerId).toBe("p0");
    expect(ld.count).toBe(1);
    // lastDraw must NOT reveal which card was drawn — shape is count-only.
    expect(Object.keys(ld).sort()).toEqual(["count", "playerId", "seq"]);
    expect(JSON.stringify(core.getPublicState())).not.toContain("secret9");
  });

  it("resets to null at the start of a new round", () => {
    const core = setupCore(2, { totalRounds: 2 });
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setTurn("p0");
    core.forTest_setHand("p0", [N("c1", "red", 3)]);
    core.play("p0", { cards: ["c1"] }); // p0 empties hand -> round should end
    expect(core.getPublicState().lastPlay).not.toBeNull();
    // advance to next round; triggers must be cleared so the old play doesn't replay
    if (core.getPublicState().phase === "roundEnd") core.nextRound("p0");
    expect(core.getPublicState().lastPlay).toBeNull();
    expect(core.getPublicState().lastDraw).toBeNull();
  });
});

// QA #3 / #18 / #6 — an away seat, the removed hand, tied totals.
describe("allout stall, away seats, conservation, ties (QA regressions)", () => {
  // The host skips the away seat whenever the turn reaches it; everyone else
  // plays the bot. Returns the number of steps the round took, or -1 when it
  // never ended (the QA report: 1,218 skips and still running).
  const runWithAwaySeat = (core: AlloutCore, away: string, maxSteps: number): number => {
    for (let step = 0; step < maxSteps; step += 1) {
      const pub = core.getPublicState();
      if (pub.phase !== "play") return step;
      if (pub.currentTurnPlayerId === away) core.skipActor();
      else botMove(core, pub);
    }
    return -1;
  };

  it("QA#3: a round with an away seat and bankruptcy off always ends", () => {
    for (const seed of ["hoard-1", "hoard-2", "hoard-3", "hoard-4", "hoard-5", "hoard-6"]) {
      const core = new AlloutCore();
      core.start({ players: makePlayers(3, "p", 0), randomSeed: seed });
      core.configure(true, { totalRounds: 1, bankruptcyOn: false, bankruptcyLimit: 15, turnSeconds: 0 });
      core.onPlayerLeave("p2");
      expect(runWithAwaySeat(core, "p2", 5000), `seed ${seed}`).toBeGreaterThanOrEqual(0);
      expect(core.getPublicState().phase).toBe("roundEnd");
    }
  });

  it("QA#3: skipping an away seat never makes it draw (it cannot hoard the deck)", () => {
    const core = setupCore(3);
    core.onPlayerLeave("p2");
    core.forTest_setTurn("p2");
    core.forTest_rearm();
    const before = core.getPublicState();
    for (let i = 0; i < 20; i += 1) {
      core.forTest_setTurn("p2");
      expect(core.skipActor().ok).toBe(true);
    }
    const after = core.getPublicState();
    expect(after.players.find((p) => p.playerId === "p2")!.handCount).toBe(7);
    expect(after.drawPileCount).toBe(before.drawPileCount);
    expect(after.lastAuto).toMatchObject({ playerId: "p2", kind: "pass", reason: "skip" });
  });

  it("QA#3: an away seat still takes an attack aimed at it", () => {
    const core = setupCore(3);
    core.onPlayerLeave("p2");
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setPending(4, "p1");
    core.forTest_setTurn("p2");
    core.skipActor();
    expect(core.getPublicState().players.find((p) => p.playerId === "p2")!.handCount).toBe(11);
  });

  it("QA#3: everyone passing with nothing left to draw ends the round by hand count", () => {
    const core = setupCore(3, { totalRounds: 1 });
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_emptyDrawPile();
    core.forTest_setHand("p0", [N("a1", "blue", 1), N("a2", "blue", 2), N("a3", "blue", 3)]);
    core.forTest_setHand("p1", [N("b1", "green", 1)]);
    core.forTest_setHand("p2", [N("c1", "yellow", 1), N("c2", "yellow", 2), N("c3", "yellow", 3)]);
    core.forTest_setTurn("p0");
    // Nobody can match red 7 and there is nothing to draw: three empty draws.
    expect(core.draw("p0").ok).toBe(true);
    expect(core.getPublicState().phase).toBe("play");
    expect(core.draw("p1").ok).toBe(true);
    expect(core.getPublicState().phase).toBe("play");
    expect(core.draw("p2").ok).toBe(true);
    const pub = core.getPublicState();
    expect(pub.phase).toBe("roundEnd");
    expect(pub.roundEndReason).toBe("stall");
    const rank = (id: string): number | null => pub.players.find((p) => p.playerId === id)!.rank;
    expect(rank("p1")).toBe(1); // 1 card
    expect(rank("p0")).toBe(2); // 3 cards — tied with p2
    expect(rank("p2")).toBe(2);
    expect(pub.lastRoundRanking?.[0]).toBe("p1");
  });

  it("QA#3: a play between the passes resets the stall count", () => {
    const core = setupCore(3, { totalRounds: 1 });
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_emptyDrawPile();
    core.forTest_setHand("p0", [N("a1", "blue", 1), N("a2", "blue", 2)]);
    core.forTest_setHand("p1", [N("b1", "red", 1), N("b2", "green", 9), N("b3", "green", 8)]);
    core.forTest_setHand("p2", [N("c1", "yellow", 3), N("c2", "yellow", 2)]);
    core.forTest_setTurn("p0");
    core.draw("p0"); // empty draw (1)
    expect(core.play("p1", { cards: ["b1"] }).ok).toBe(true); // progress
    // The played card left the discard's reshuffle stock at 1 → drawable again.
    expect(core.getPublicState().phase).toBe("play");
  });

  it("QA#18: a removed player's hand goes back into the draw pile", () => {
    const core = setupCore(3);
    const total = (): number => {
      const pub = core.getPublicState();
      return pub.players.reduce((sum, p) => sum + p.handCount, 0) + pub.drawPileCount + 1; // + start card
    };
    expect(total()).toBe(80);
    const before = core.getPublicState().drawPileCount;
    core.onPlayerRemoved("p2");
    expect(core.getPublicState().drawPileCount).toBe(before + 7);
    expect(total()).toBe(80);
  });

  it("QA#6: tied cumulative totals share a rank (1, 1, 3) and are all winners", () => {
    const core = setupCore(3, { totalRounds: 2 });
    // round 1: p0 > p1 > p2, round 2: p1 > p0 > p2 → totals 3 / 3 / 6
    const endRound = (order: string[]): void => {
      core.forTest_setTop(N("top", "red", 7), "red");
      core.forTest_setHand(order[0]!, [N("w", "red", 1)]);
      core.forTest_setHand(order[1]!, [N("x", "red", 2)]);
      core.forTest_setHand(order[2]!, [N("y", "blue", 9), N("z", "blue", 10)]);
      core.forTest_setTurn(order[0]!);
      expect(core.play(order[0]!, { cards: ["w"] }).ok).toBe(true);
      core.forTest_setTurn(order[1]!);
      expect(core.play(order[1]!, { cards: ["x"] }).ok).toBe(true);
      expect(core.getPublicState().phase).toBe("roundEnd");
    };
    endRound(["p0", "p1", "p2"]);
    core.nextRound("p0");
    endRound(["p1", "p0", "p2"]);
    core.nextRound("p0");
    const result = core.isOver()!;
    const rank = (id: string): number => result.ranking.find((r) => r.playerId === id)!.rank;
    expect(rank("p0")).toBe(1);
    expect(rank("p1")).toBe(1);
    expect(rank("p2")).toBe(3);
    expect([...result.winnerPlayerIds].sort()).toEqual(["p0", "p1"]);
  });
});

describe("allout draw: an unplayable card moves the turn on, a playable one brings its siblings", () => {
  it("passes at once when the drawn card cannot be played (count only, flagged passed)", () => {
    const core = setupCore(3);
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setTurn("p0");
    core.forTest_setHand("p0", [N("mine", "blue", 3)]);
    core.forTest_stackDraw([N("dead", "green", 9)]);
    expect(core.draw("p0").ok).toBe(true);
    const pub = core.getPublicState();
    expect(pub).toMatchObject({ currentTurnPlayerId: "p1", drawnPendingPlayerId: null, lastDraw: { playerId: "p0", count: 1, passed: true } });
    expect(core.getStateFor("p0")).toMatchObject({ drawnCardId: null });
    expect(core.getStateFor("p0").hand.map((c) => c.id).sort()).toEqual(["dead", "mine"]);
    expect(JSON.stringify(pub)).not.toContain("dead");
  });

  it("a playable drawn card goes down with same-number cards of other colours", () => {
    const core = setupCore(3);
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setTurn("p0");
    core.forTest_setHand("p0", [N("b5", "blue", 5), N("g5", "green", 5), N("x", "yellow", 1)]);
    core.forTest_stackDraw([N("r5", "red", 5)]);
    expect(core.draw("p0").ok).toBe(true);
    expect(core.getPublicState()).toMatchObject({ currentTurnPlayerId: "p0", drawnPendingPlayerId: "p0" });
    // without the drawn card: refused; with it and its siblings: one play, last card names the colour
    expect(core.play("p0", { cards: ["b5"] })).toMatchObject({ ok: false, detail: { key: "allout.needDrawn" } });
    expect(core.play("p0", { cards: ["r5", "b5", "g5"] }).ok).toBe(true);
    expect(core.getPublicState()).toMatchObject({ currentTurnPlayerId: "p1", top: { color: "green" } });
    expect(core.getStateFor("p0").hand.map((c) => c.id)).toEqual(["x"]);
  });
});

describe("allout exchange: the colour is named after the swap", () => {
  const rig = () => {
    const core = setupCore(3);
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setTurn("p0");
    core.forTest_setHand("p0", [XC("xc"), N("a", "red", 1)]);
    core.forTest_setHand("p1", [N("b1", "blue", 1), N("b2", "blue", 2), N("y", "yellow", 3)]);
    expect(core.play("p0", { cards: ["xc"], exchangeTargetId: "p1" }).ok).toBe(true);
    return core;
  };

  it("swaps, keeps the turn on the player until a colour is chosen, then moves on", () => {
    const core = rig();
    expect(core.getPublicState()).toMatchObject({ currentTurnPlayerId: "p0", colorPendingPlayerId: "p0" });
    expect(core.getStateFor("p0").hand.map((c) => c.id).sort()).toEqual(["b1", "b2", "y"]);
    expect(core.play("p0", { cards: ["b1"] })).toMatchObject({ ok: false, detail: { key: "allout.pickColor" } });
    expect(core.draw("p0")).toMatchObject({ ok: false, detail: { key: "allout.pickColor" } });
    expect(core.chooseColor("p1", { color: "blue" })).toMatchObject({ ok: false, code: "STALE_ACTION" });
    expect(core.chooseColor("p0", { color: "pink" })).toMatchObject({ ok: false, code: "INVALID_ACTION" });
    expect(core.chooseColor("p0", { color: "blue" }).ok).toBe(true);
    expect(core.getPublicState()).toMatchObject({ currentTurnPlayerId: "p1", colorPendingPlayerId: null, top: { color: "blue" } });
    expect(core.chooseColor("p0", { color: "red" })).toMatchObject({ ok: false, code: "STALE_ACTION" });
  });

  it("the turn timer (and a host skip) names the colour the new hand holds most of", () => {
    const core = rig();
    expect(core.timeout()).toMatchObject({ ok: false }); // the clock has not run out
    const deadline = core.getPublicState().turnDeadline!;
    expect(core.tick(deadline - 1)).toBe(false);
    expect(core.tick(deadline + 1)).toBe(true);
    expect(core.getPublicState()).toMatchObject({
      currentTurnPlayerId: "p1",
      colorPendingPlayerId: null,
      top: { color: "blue" },
      lastAuto: { playerId: "p0", kind: "color", reason: "timeout" },
    });

    const skipped = rig();
    skipped.skipActor();
    expect(skipped.getPublicState()).toMatchObject({
      currentTurnPlayerId: "p1",
      top: { color: "blue" },
      lastAuto: { playerId: "p0", kind: "color", reason: "skip" },
    });
  });

  it("a kicked chooser leaves the colour as it was and the turn moves on", () => {
    const core = rig();
    core.onPlayerRemoved("p0");
    expect(core.getPublicState()).toMatchObject({ currentTurnPlayerId: "p1", colorPendingPlayerId: null, top: { color: "red" } });
  });

  it("an exchange sent with its colour (older clients) still resolves at once", () => {
    const core = setupCore(3);
    core.forTest_setTop(N("top", "red", 7), "red");
    core.forTest_setTurn("p0");
    core.forTest_setHand("p0", [XC("xc"), N("a", "red", 1)]);
    expect(core.play("p0", { cards: ["xc"], chosenColor: "yellow", exchangeTargetId: "p1" }).ok).toBe(true);
    expect(core.getPublicState()).toMatchObject({ currentTurnPlayerId: "p1", colorPendingPlayerId: null, top: { color: "yellow" } });
  });
});

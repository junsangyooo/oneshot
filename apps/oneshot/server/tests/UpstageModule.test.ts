import { describe, expect, it } from "vitest";
import type {
  PublicPlayerState,
  UpstageCard,
  UpstagePublicState,
} from "@oneshot/shared";
import { UPSTAGE_ACTIONS, UPSTAGE_DEAL_WINDOW_MS } from "@oneshot/shared";
import { tableVote } from "./helpers/vote";
import { UpstageModule } from "../src/games/upstage/UpstageModule";
import { act, makePlayers } from "./helpers/players";


// Penalty on: every hand opens with the fixed dealing window (phase
// "declare"), which only the server clock closes. Run it out.
/** what a receiver owes: the exchange the hand began with (never derived
 * from `order`, which a kick shifts) */
const owedBy = (pub: UpstagePublicState, receiver: string): number =>
  pub.taxPairs.find((pair) => pair.receiver === receiver)!.count;

const closeDealWindow = (module: UpstageModule): void => {
  if (module.getPublicState().phase === "declare") {
    module.tick(Date.now() + UPSTAGE_DEAL_WINDOW_MS + 1);
  }
};

const startGame = (count: number, seed = "seed") => {
  const module = new UpstageModule();
  const players = makePlayers(count);
  module.start({ players, options: {}, randomSeed: seed });
  return { module, players, host: players[0]!, vote: tableVote(module, players.map((p) => p.id)) };
};

const effValue = (cards: UpstageCard[], maxRank: number): number => {
  const numbers = cards.filter((c) => c.value !== "star").map((c) => c.value as number);
  return numbers.length === 0 ? maxRank + 1 : numbers[0]!;
};

// A simple legal-move bot. Returns true if it acted (play/pass), false if no move.
const botTurn = (module: UpstageModule, pub: UpstagePublicState): void => {
  const me = pub.currentTurnPlayerId!;
  const priv = module.getStateFor(me);
  const hand = priv.hand;
  const stars = hand.filter((c) => c.value === "star");
  const byValue = new Map<number, UpstageCard[]>();
  for (const c of hand) {
    if (c.value === "star") continue;
    const arr = byValue.get(c.value) ?? [];
    arr.push(c);
    byValue.set(c.value, arr);
  }

  if (!pub.currentPlay) {
    // Lead: dump the largest same-number group (weakest value among ties).
    let best: UpstageCard[] | null = null;
    for (const [, group] of [...byValue.entries()].sort((a, b) => b[0] - a[0])) {
      if (!best || group.length > best.length) best = group;
    }
    const lead = best ?? stars;
    act(module, me, UPSTAGE_ACTIONS.play, { cards: lead.map((c) => c.id) });
    return;
  }

  // Follower: find a set of the right count and a strictly lower value.
  const need = pub.currentPlay.count;
  const target = pub.currentPlay.value;
  for (const [value, group] of [...byValue.entries()].sort((a, b) => b[0] - a[0])) {
    if (value >= target) continue;
    const fillers = stars.length;
    if (group.length + fillers >= need) {
      const useNumbers = group.slice(0, Math.min(need, group.length));
      const useStars = stars.slice(0, need - useNumbers.length);
      const cards = [...useNumbers, ...useStars];
      if (effValue(cards, pub.maxRank) < target && cards.length === need) {
        act(module, me, UPSTAGE_ACTIONS.play, { cards: cards.map((c) => c.id) });
        return;
      }
    }
  }
  act(module, me, UPSTAGE_ACTIONS.pass);
};

// Drive a full game to completion with bots. alwaysDeclineRevolt keeps tax flowing.
const driveToEnd = (module: UpstageModule, players: PublicPlayerState[], penalty: boolean, totalHands: number) => {
  const host = players[0]!;
  act(module, host.id, UPSTAGE_ACTIONS.configure, { penalty, totalHands }, true);

  for (let i = 0; i < 200000; i += 1) {
    if (module.isOver()) break;
    const pub = module.getPublicState();
    switch (pub.phase) {
      case "draw":
        act(module, host.id, UPSTAGE_ACTIONS.startHand, undefined, true);
        break;
      case "declare":
        closeDealWindow(module); // nobody declares → "그냥 진행"
        break;
      case "tax": {
        const receiver = pub.pendingTaxReceivers[0]!;
        const priv = module.getStateFor(receiver);
        // return the weakest cards (end of strongest-first sort)
        const owed = owedBy(pub, receiver);
        const give = priv.hand.slice(-owed).map((c) => c.id);
        act(module, receiver, UPSTAGE_ACTIONS.taxReturn, { cards: give });
        break;
      }
      case "play":
        botTurn(module, pub);
        break;
      case "handEnd":
        act(module, host.id, UPSTAGE_ACTIONS.nextHand, undefined, true);
        break;
      default:
        throw new Error(`unexpected phase ${pub.phase}`);
    }
  }
  return module.isOver();
};

describe("UpstageModule — setup", () => {
  it("starts in setup; only host configures", () => {
    const { module, players } = startGame(4);
    expect(module.getPublicState().phase).toBe("setup");
    expect(act(module, players[1]!.id, UPSTAGE_ACTIONS.configure, { penalty: false, totalHands: 3 })).toMatchObject({
      ok: false,
      code: "HOST_ONLY",
    });
    expect(act(module, players[0]!.id, UPSTAGE_ACTIONS.configure, { penalty: false, totalHands: 3 }, true)).toMatchObject(
      { ok: true },
    );
    expect(module.getPublicState().phase).toBe("draw");
  });

  it("clamps totalHands into range", () => {
    const { module, host } = startGame(3);
    act(module, host.id, UPSTAGE_ACTIONS.configure, { penalty: false, totalHands: 99 }, true);
    expect(module.getPublicState().totalHands).toBe(10);
  });

  it("uses a 13-rank deck for 9+ players, 12 otherwise", () => {
    expect(startGame(8).module.getPublicState().maxRank).toBe(12);
    expect(startGame(9).module.getPublicState().maxRank).toBe(13);
  });
});

describe("UpstageModule — deck & draw", () => {
  it("deals the whole deck each hand (80 cards for <=8 players)", () => {
    const { module, host, players } = startGame(5);
    act(module, host.id, UPSTAGE_ACTIONS.configure, { penalty: false, totalHands: 1 }, true);
    act(module, host.id, UPSTAGE_ACTIONS.startHand, undefined, true);
    const total = players.reduce((sum, p) => sum + (module.getStateFor(p.id)).hand.length, 0);
    expect(total).toBe(80);
  });

  it("draw orders players by drawn card (lower is better)", () => {
    const { module, host } = startGame(4);
    act(module, host.id, UPSTAGE_ACTIONS.configure, { penalty: false, totalHands: 1 }, true);
    const pub = module.getPublicState();
    expect(pub.drawnCards).not.toBeNull();
    const order = pub.order;
    const strength = (id: string) => {
      const c = pub.drawnCards![id]!;
      return c.value === "star" ? pub.maxRank + 1 : (c.value);
    };
    for (let i = 1; i < order.length; i += 1) {
      expect(strength(order[i - 1]!)).toBeLessThanOrEqual(strength(order[i]!));
    }
  });
});

describe("UpstageModule — play validation", () => {
  const setup = (count: number) => {
    const { module, host, players } = startGame(count, "play-seed");
    act(module, host.id, UPSTAGE_ACTIONS.configure, { penalty: false, totalHands: 1 }, true);
    act(module, host.id, UPSTAGE_ACTIONS.startHand, undefined, true);
    return { module, host, players };
  };

  it("rejects a play out of turn", () => {
    const { module, players } = setup(4);
    const pub = module.getPublicState();
    const notTurn = players.find((p) => p.id !== pub.currentTurnPlayerId)!;
    const hand = (module.getStateFor(notTurn.id)).hand;
    expect(act(module, notTurn.id, UPSTAGE_ACTIONS.play, { cards: [hand[0]!.id] })).toMatchObject({
      ok: false,
      code: "NOT_YOUR_TURN",
    });
  });

  it("rejects a mixed-number set", () => {
    const { module } = setup(4);
    const pub = module.getPublicState();
    const me = pub.currentTurnPlayerId!;
    const hand = (module.getStateFor(me)).hand.filter((c) => c.value !== "star");
    const a = hand.find((c) => c.value !== hand[0]!.value);
    if (a) {
      expect(act(module, me, UPSTAGE_ACTIONS.play, { cards: [hand[0]!.id, a.id] })).toMatchObject({ ok: false });
    }
  });

  it("rejects a follower playing an equal/higher value or wrong count", () => {
    const { module } = setup(4);
    const pub = module.getPublicState();
    const leader = pub.currentTurnPlayerId!;
    const leadHand = (module.getStateFor(leader)).hand.filter((c) => c.value !== "star");
    // lead a single weakest number
    const lead = leadHand[leadHand.length - 1]!;
    act(module, leader, UPSTAGE_ACTIONS.play, { cards: [lead.id] });
    const pub2 = module.getPublicState();
    const follower = pub2.currentTurnPlayerId!;
    const fhand = (module.getStateFor(follower)).hand.filter((c) => c.value !== "star");
    // a card with value >= lead value must be rejected
    const weaker = fhand.find((c) => (c.value as number) >= pub2.currentPlay!.value);
    if (weaker) {
      expect(act(module, follower, UPSTAGE_ACTIONS.play, { cards: [weaker.id] })).toMatchObject({ ok: false });
    }
  });
});

describe("UpstageModule — full games complete", () => {
  for (const count of [3, 6, 9]) {
    for (const penalty of [false, true]) {
      it(`${count} players, penalty=${penalty} finishes with a valid ranking`, () => {
        const { module, players } = startGame(count, `full-${count}-${penalty}`);
        const result = driveToEnd(module, players, penalty, 3);
        expect(result).not.toBeNull();
        expect(result!.ranking).toHaveLength(count);
        expect(result!.winnerPlayerIds.length).toBeGreaterThanOrEqual(1);
        // competition ranking: 1 + how many scored strictly better (ties share)
        for (const entry of result!.ranking) {
          const better = result!.ranking.filter((other) => other.scoreDelta! < entry.scoreDelta!).length;
          expect(entry.rank).toBe(better + 1);
        }
        // winner has the lowest cumulative score
        const scores = result!.ranking.map((r) => r.scoreDelta!);
        expect(Math.min(...scores)).toBe(result!.ranking[0]!.scoreDelta);
      });
    }
  }
});

describe("UpstageModule — penalty exchange preserves hand sizes", () => {
  it("6 players: two-pair exchange, totals unchanged after tax", () => {
    const { module, host, players } = startGame(6, "tax-seed");
    act(module, host.id, UPSTAGE_ACTIONS.configure, { penalty: true, totalHands: 1 }, true);
    act(module, host.id, UPSTAGE_ACTIONS.startHand, undefined, true);
    // every penalty hand opens with the dealing window; let it run out
    expect(module.getPublicState().phase).toBe("declare");
    closeDealWindow(module);
    const pub = module.getPublicState();
    expect(pub.phase).toBe("tax");
    expect(pub.pendingTaxReceivers).toHaveLength(2);
    // receivers return; after the exchange, hand sizes return to the balanced
    // deal (80 cards across 6 players => four 13s + two 14s).
    while (module.getPublicState().phase === "tax") {
      const cur = module.getPublicState();
      const receiver = cur.pendingTaxReceivers[0]!;
      const owed = owedBy(cur, receiver);
      const priv = module.getStateFor(receiver);
      act(module, receiver, UPSTAGE_ACTIONS.taxReturn, { cards: priv.hand.slice(-owed).map((c) => c.id) });
    }
    const after = players.map((p) => (module.getStateFor(p.id)).hand.length);
    expect(after.reduce((s, n) => s + n, 0)).toBe(80);
    expect([...after].sort((a, b) => a - b)).toEqual([13, 13, 13, 13, 14, 14]);
    expect(module.getPublicState().phase).toBe("play");
  });
});

describe("UpstageModule — public state hides secrets", () => {
  it("never exposes card contents or star ownership in public state", () => {
    const { module, host } = startGame(4);
    act(module, host.id, UPSTAGE_ACTIONS.configure, { penalty: true, totalHands: 1 }, true);
    act(module, host.id, UPSTAGE_ACTIONS.startHand, undefined, true);
    const json = JSON.stringify(module.getPublicState());
    expect(json).not.toContain("holdsBothStars");
    // public players only carry handCount, not hand arrays
    for (const p of module.getPublicState().players) {
      expect(p).not.toHaveProperty("hand");
      expect(typeof p.handCount).toBe("number");
    }
  });
});

describe("UpstageModule — early-end vote", () => {
  it("majority agree ends the game with completed-hand totals", () => {
    const { module, host, players, vote } = startGame(4, "vote-seed");
    act(module, host.id, UPSTAGE_ACTIONS.configure, { penalty: false, totalHands: 5 }, true);
    act(module, host.id, UPSTAGE_ACTIONS.startHand, undefined, true);
    // propose during play
    expect(vote.propose(host.id)).toMatchObject({ ok: true });
    // others agree
    for (const p of players.slice(1)) {
      vote.vote(p.id, true);
    }
    expect(module.isOver()).not.toBeNull();
  });

  it("anyone can propose; a rejected vote clears and starts a cooldown", () => {
    const { module, host, players, vote } = startGame(4, "vote2");
    act(module, host.id, UPSTAGE_ACTIONS.configure, { penalty: false, totalHands: 5 }, true);
    act(module, host.id, UPSTAGE_ACTIONS.startHand, undefined, true);
    // a non-host guest opens the vote
    expect(vote.propose(players[1]!.id)).toMatchObject({ ok: true });
    for (const p of [host, players[2]!, players[3]!]) vote.vote(p.id, false);
    expect(vote.state().endVote).toBeNull();
    expect(module.isOver()).toBeNull();
    // rejected → nobody (host included) can re-propose during the cooldown
    expect(vote.state().endVoteCooldownUntil).not.toBeNull();
    expect(vote.propose(host.id)).toMatchObject({ ok: false });
  });

  it("any player can advance draw -> hand 1 and handEnd -> next hand", () => {
    const { module, host, players, vote } = startGame(4, "advance");
    act(module, host.id, UPSTAGE_ACTIONS.configure, { penalty: false, totalHands: 5 }, true);
    expect(module.getPublicState().phase).toBe("draw");
    expect(act(module, players[2]!.id, UPSTAGE_ACTIONS.startHand)).toMatchObject({ ok: true });
    expect(module.getPublicState().phase).toBe("play");
  });
});

describe("UpstageModule — removal", () => {
  it("drops a kicked player without leaving ghosts", () => {
    const { module, host, players } = startGame(5, "kick-seed");
    act(module, host.id, UPSTAGE_ACTIONS.configure, { penalty: false, totalHands: 1 }, true);
    act(module, host.id, UPSTAGE_ACTIONS.startHand, undefined, true);
    const victim = players[3]!;
    module.onPlayerRemoved(victim.id);
    const pub = module.getPublicState();
    expect(pub.order).not.toContain(victim.id);
    expect(pub.players.find((p) => p.playerId === victim.id)).toBeUndefined();
  });

  // Regression: kicking a pending tax receiver used to delete its debt WITHOUT
  // re-checking "all settled?", stranding the hand in `tax` forever.
  const reachTax = (count: number, seed: string) => {
    const { module, host, players } = startGame(count, seed);
    act(module, host.id, UPSTAGE_ACTIONS.configure, { penalty: true, totalHands: 1 }, true);
    act(module, host.id, UPSTAGE_ACTIONS.startHand, undefined, true);
    closeDealWindow(module);
    return { module, host, players };
  };

  it("kicking the only pending tax receiver advances to play (no hang)", () => {
    const { module } = reachTax(5, "tax-kick");
    expect(module.getPublicState().phase).toBe("tax");
    const receiver = module.getPublicState().pendingTaxReceivers[0]!;
    module.onPlayerRemoved(receiver);
    expect(module.getPublicState().phase).toBe("play");
  });

  it("kicking a middle player mid-tax (6p) lets remaining receivers still settle", () => {
    const { module, players } = reachTax(6, "tax-kick-6");
    const pub = module.getPublicState();
    expect(pub.phase).toBe("tax");
    expect(pub.pendingTaxReceivers).toHaveLength(2);
    // remove a player who is neither receiver nor giver of one pair
    const involved = new Set([...pub.pendingTaxReceivers, pub.order[pub.order.length - 1]]);
    const middle = players.find((p) => !involved.has(p.id))!;
    module.onPlayerRemoved(middle.id);
    // drive remaining receivers to completion — must not get stuck
    let guard = 0;
    while (module.getPublicState().phase === "tax" && guard++ < 10) {
      const cur = module.getPublicState();
      const r = cur.pendingTaxReceivers[0]!;
      const owed = owedBy(cur, r);
      const priv = module.getStateFor(r);
      const res = act(module, r, UPSTAGE_ACTIONS.taxReturn, { cards: priv.hand.slice(-owed).map((c) => c.id) });
      expect(res).toMatchObject({ ok: true });
    }
    expect(module.getPublicState().phase).toBe("play");
  });
  it("6p: the rank-1 receiver leaving keeps the other pair as it was (owes 1, not 2)", () => {
    for (const leave of ["kick", "forfeit"] as const) {
      const { module } = reachTax(6, `tax-rank1-${leave}`);
      const pub = module.getPublicState();
      const [first, second] = pub.order as [string, string];
      const giverOf2 = pub.order[4]!;
      expect(pub.taxPairs).toEqual([
        { giver: pub.order[5], receiver: first, count: 2 },
        { giver: giverOf2, receiver: second, count: 1 },
      ]);
      module.onPlayerRemoved(first); // a kick and a "remove" forfeit take the same path
      const after = module.getPublicState();
      expect(after.pendingTaxReceivers).toEqual([second]);
      // the order shifted (second is now order[0]), the debt did not
      expect(after.order[0]).toBe(second);
      expect(after.taxPairs).toEqual([{ giver: giverOf2, receiver: second, count: 1 }]);
      const hand = module.getStateFor(second).hand;
      expect(act(module, second, UPSTAGE_ACTIONS.taxReturn, { cards: hand.slice(-2).map((c) => c.id) })).toMatchObject({ ok: false });
      expect(act(module, second, UPSTAGE_ACTIONS.taxReturn, { cards: hand.slice(-1).map((c) => c.id) })).toMatchObject({ ok: true });
      expect(module.getPublicState()).toMatchObject({ phase: "play", taxPairs: [] });
    }
  });

  it("6p tax: the actor is a dropped receiver, else the first still owing", () => {
    const { module } = reachTax(6, "tax-actor");
    const [first, second] = module.getPublicState().order as [string, string];
    expect(module.getCurrentActorId()).toBe(first); // two connected receivers: the first in pairing order
    module.onPlayerLeave(second);
    expect(module.getCurrentActorId()).toBe(second); // the host can skip them
    module.onPlayerReturn(second);
    expect(module.getCurrentActorId()).toBe(first);
    const hand = module.getStateFor(first).hand;
    act(module, first, UPSTAGE_ACTIONS.taxReturn, { cards: hand.slice(-2).map((c) => c.id) });
    expect(module.getCurrentActorId()).toBe(second); // the only one still owing
  });

  it("handEnd of a penalty game with hands left shows the next hand's exchange", () => {
    const { module, host } = startGame(6, "tax-next");
    act(module, host.id, UPSTAGE_ACTIONS.configure, { penalty: true, totalHands: 2 }, true);
    act(module, host.id, UPSTAGE_ACTIONS.startHand, undefined, true);
    expect(module.getPublicState().taxPairs).toEqual([]); // the dealing window: not yet
    closeDealWindow(module);
    while (module.getPublicState().phase === "tax") {
      const cur = module.getPublicState();
      const receiver = cur.pendingTaxReceivers[0]!;
      const hand = module.getStateFor(receiver).hand;
      act(module, receiver, UPSTAGE_ACTIONS.taxReturn, { cards: hand.slice(-owedBy(cur, receiver)).map((c) => c.id) });
    }
    for (let i = 0; i < 5000 && module.getPublicState().phase === "play"; i += 1) botTurn(module, module.getPublicState());
    const pub = module.getPublicState();
    expect(pub.phase).toBe("handEnd");
    const ranking = pub.lastHandRanking!;
    expect(pub.taxPairs).toEqual([
      { giver: ranking[5], receiver: ranking[0], count: 2 },
      { giver: ranking[4], receiver: ranking[1], count: 1 },
    ]);
  });

});

describe("UpstageModule — early-end vote with disconnects", () => {
  it("resolves against the CONNECTED base (a disconnect can't deadlock it)", () => {
    const { module, host, players, vote } = startGame(4, "vote-dc");
    act(module, host.id, UPSTAGE_ACTIONS.configure, { penalty: false, totalHands: 5 }, true);
    act(module, host.id, UPSTAGE_ACTIONS.startHand, undefined, true);
    vote.propose(host.id); // host auto-yes
    vote.drop(players[3]!.id); // one drops -> connected base = 3
    vote.vote(players[1]!.id, true); // 2/3 connected
    expect(module.isOver()).not.toBeNull();
  });

  it("a connected-majority reject clears the vote (no hang)", () => {
    const { module, host, players, vote } = startGame(4, "vote-dc2");
    act(module, host.id, UPSTAGE_ACTIONS.configure, { penalty: false, totalHands: 5 }, true);
    act(module, host.id, UPSTAGE_ACTIONS.startHand, undefined, true);
    vote.propose(host.id);
    vote.drop(players[3]!.id);
    vote.vote(players[1]!.id, false);
    vote.vote(players[2]!.id, false);
    expect(vote.state().endVote).toBeNull();
    expect(module.isOver()).toBeNull();
  });
});

// Regression: onPlayerRemoved filtered `order` BEFORE asking "who is next after
// the removed seat" — its index was then -1, so the turn always jumped to
// order[0] instead of the seat that actually follows.
describe("UpstageModule — removing the current-turn player hands the turn to the NEXT seat", () => {
  const nextInOrder = (order: string[], id: string): string => order[(order.indexOf(id) + 1) % order.length]!;

  const reachPlay = (count: number, seed: string, penalty: boolean) => {
    const { module, host, players } = startGame(count, seed);
    act(module, host.id, UPSTAGE_ACTIONS.configure, { penalty, totalHands: 2 }, true);
    act(module, host.id, UPSTAGE_ACTIONS.startHand, undefined, true);
    return { module, host, players };
  };

  // Walk the turn away from order[0] so "next seat" and "order[0]" differ.
  const leadAndFollowTo = (module: UpstageModule, turns: number): void => {
    for (let i = 0; i < turns; i += 1) botTurn(module, module.getPublicState());
  };

  it("lead: kicking a leader in the middle of the order", () => {
    // Find a seed-independent mid-order leader: play until a NEW trick is led
    // by someone who is not order[0].
    const { module } = reachPlay(5, "kick-lead", false);
    let guard = 0;
    while (guard++ < 400) {
      const pub = module.getPublicState();
      if (pub.phase !== "play") break;
      if (!pub.currentPlay && pub.currentTurnPlayerId !== pub.order[0]) break;
      botTurn(module, pub);
    }
    const before = module.getPublicState();
    expect(before.phase).toBe("play");
    expect(before.currentPlay).toBeNull();
    const victim = before.currentTurnPlayerId!;
    expect(victim).not.toBe(before.order[0]);
    const active = before.players.filter((p) => p.handCount > 0).map((p) => p.playerId);
    let expected = nextInOrder(before.order, victim);
    while (!active.includes(expected)) expected = nextInOrder(before.order, expected);

    module.onPlayerRemoved(victim);
    const after = module.getPublicState();
    expect(after.currentTurnPlayerId).toBe(expected);
    expect(after.leadPlayerId).toBe(expected);
    expect(after.currentPlay).toBeNull();
    expect(after.order).not.toContain(victim);
  });

  it("follow: kicking the follower whose turn it is", () => {
    const { module } = reachPlay(5, "kick-follow", false);
    leadAndFollowTo(module, 1); // order[0] leads → order[1] is to follow
    const before = module.getPublicState();
    expect(before.currentPlay).not.toBeNull();
    const victim = before.currentTurnPlayerId!;
    expect(victim).toBe(before.order[1]);

    module.onPlayerRemoved(victim);
    const after = module.getPublicState();
    expect(after.currentTurnPlayerId).toBe(before.order[2]);
    // the standing pile and its leader are untouched
    expect(after.currentPlay).toEqual(before.currentPlay);
    expect(after.leadPlayerId).toBe(before.order[0]);
  });

  it("follow: kicking the LAST seat in the order wraps to the first active seat", () => {
    const { module } = reachPlay(4, "kick-wrap", false);
    let guard = 0;
    while (guard++ < 400) {
      const pub = module.getPublicState();
      if (pub.phase !== "play" || pub.currentTurnPlayerId === pub.order[pub.order.length - 1]) break;
      botTurn(module, pub);
    }
    const before = module.getPublicState();
    expect(before.phase).toBe("play");
    const victim = before.currentTurnPlayerId!;
    expect(victim).toBe(before.order[before.order.length - 1]);
    module.onPlayerRemoved(victim);
    const after = module.getPublicState();
    if (after.phase === "play") {
      expect(after.order).toContain(after.currentTurnPlayerId);
      expect(after.currentTurnPlayerId).not.toBe(victim);
    }
  });

  it("tax: kicking the top seat mid-tax starts play with the new top seat", () => {
    const { module } = reachPlay(5, "kick-tax", true);
    closeDealWindow(module);
    const before = module.getPublicState();
    expect(before.phase).toBe("tax");
    module.onPlayerRemoved(before.order[0]!);
    const after = module.getPublicState();
    expect(after.phase).toBe("play");
    expect(after.currentTurnPlayerId).toBe(before.order[1]);
    expect(after.leadPlayerId).toBe(before.order[1]);
  });

  it("declare: kicking a seat during the dealing window still opens on a live seat", () => {
    const { module } = reachPlay(5, "kick-declare", true);
    const before = module.getPublicState();
    expect(before.phase).toBe("declare");
    const victim = before.order[0]!;
    module.onPlayerRemoved(victim);
    expect(module.getPublicState().phase).toBe("declare"); // the window is not cut short
    closeDealWindow(module);
    // settle whatever tax is left, then the first turn must belong to a live seat
    let guard = 0;
    while (module.getPublicState().phase === "tax" && guard++ < 10) {
      const cur = module.getPublicState();
      const receiver = cur.pendingTaxReceivers[0]!;
      const owed = owedBy(cur, receiver);
      const hand = module.getStateFor(receiver).hand;
      act(module, receiver, UPSTAGE_ACTIONS.taxReturn, { cards: hand.slice(-owed).map((c) => c.id) });
    }
    const after = module.getPublicState();
    expect(after.phase).toBe("play");
    expect(after.order).not.toContain(victim);
    expect(after.currentTurnPlayerId).toBe(after.order[0]);
  });
});

describe("UpstageModule — QA#6 tied totals share a rank", () => {
  it("equal cumulative scores get the same rank; every winner is rank 1", () => {
    let ties = 0;
    for (let seed = 0; seed < 40; seed += 1) {
      const { module, players } = startGame(3, `tie-${seed}`);
      const result = driveToEnd(module, players, false, 2)!;
      expect(result).not.toBeNull();
      for (const entry of result.ranking) {
        const better = result.ranking.filter((other) => other.scoreDelta! < entry.scoreDelta!).length;
        expect(entry.rank, `seed ${seed}`).toBe(1 + better);
      }
      for (const winner of result.winnerPlayerIds) {
        expect(result.ranking.find((entry) => entry.playerId === winner)!.rank).toBe(1);
      }
      if (new Set(result.ranking.map((entry) => entry.scoreDelta)).size < result.ranking.length) ties += 1;
    }
    // the scenario must actually occur, or this test proves nothing
    expect(ties).toBeGreaterThan(0);
  });
});

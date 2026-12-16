import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DICE_ACTIONS } from "@oneshot/shared";
import { createRoomHarness, joinRoom, sendAction, startRoomGame } from "./helpers/room";

// A kick / leave / forfeit can be what passes an open end vote (the quorum
// shrinks). The game must already be rid of that seat when the vote ends it:
// otherwise the result still ranks the departed seat and may lose its winner.

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const diceRound2 = (seats: number) => {
  const h = createRoomHarness();
  const ids = Array.from({ length: seats }, (_, i) => joinRoom(h, `p${i + 1}`).playerId);
  startRoomGame(h, ids[0]!, "dice");
  sendAction(h, ids[0]!, DICE_ACTIONS.configure, { totalRounds: 5 });
  for (const id of ids) sendAction(h, id, DICE_ACTIONS.roll);
  sendAction(h, ids[0]!, DICE_ACTIONS.nextRound);
  return { h, ids };
};

describe("an end vote passed by a removal", () => {
  it("kick: the result ranks only the seats still at the table, with a winner", () => {
    const { h, ids } = diceRound2(4);
    h.core.handleMessage(ids[0]!, { type: "room:proposeEnd" });
    h.core.handleMessage(ids[1]!, { type: "room:voteEnd", agree: true });
    expect(h.core.toState().phase).toBe("game"); // 2 of 4
    h.core.handleMessage(ids[0]!, { type: "room:kickPlayer", playerId: ids[3]! }); // 2 of 3
    const result = h.core.toState().activeGame?.result;
    expect(h.core.toState().phase).toBe("results");
    expect(result?.ranking.map((r) => r.playerId)).not.toContain(ids[3]);
    expect(result?.ranking).toHaveLength(3);
    expect(result?.winnerPlayerIds.length).toBeGreaterThan(0);
    expect(result?.ranking[0]?.rank).toBe(1);
  });

  it("forfeit: the forfeited seat is ranked last as forfeited, the rest keep a winner", () => {
    for (let run = 0; run < 6; run += 1) {
      const { h, ids } = diceRound2(4);
      h.core.handleMessage(ids[0]!, { type: "room:proposeEnd" });
      h.core.handleMessage(ids[1]!, { type: "room:voteEnd", agree: true });
      h.core.handleMessage(ids[3]!, { type: "room:forfeit" });
      const result = h.core.toState().activeGame?.result;
      expect(h.core.toState().phase).toBe("results");
      const ranked = result?.ranking ?? [];
      expect(ranked.filter((r) => r.playerId === ids[3])).toHaveLength(1);
      expect(ranked.at(-1)).toMatchObject({ playerId: ids[3], forfeited: true });
      expect(ranked[0]?.rank).toBe(1);
      expect(result?.winnerPlayerIds.length).toBeGreaterThan(0);
      expect(result?.winnerPlayerIds).not.toContain(ids[3]);
    }
  });
});

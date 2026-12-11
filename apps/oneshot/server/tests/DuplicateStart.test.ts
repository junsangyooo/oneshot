import { describe, expect, it } from "vitest";
import type { GameId, PublicPlayerState } from "@oneshot/shared";
import {
  ALLOUT_ACTIONS,
  DICE_ACTIONS,
  KING_ACTIONS,
  LIAR_ACTIONS,
  RUMMIKUB_ACTIONS,
  UPSTAGE_ACTIONS,
} from "@oneshot/shared";
import { getGameModule } from "../src/games/registry";

// UX QA (room F3 / partyA F5): a second tap on [시작] that crosses the first on
// the wire used to come back INVALID_ACTION and paint an error toast over a
// game that had started fine. A late duplicate is STALE_ACTION — the client
// swallows it.

const makePlayers = (count: number): PublicPlayerState[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `player-${index + 1}`,
    nickname: `P${index + 1}`,
    avatarKey: `0${index + 1}`,
    themeId: "pop",
    seatIndex: index,
    isHost: index === 0,
    connectionStatus: "online" as const,
    joinedAt: index,
    lastSeenAt: index,
  }));

const cases: Array<{ id: GameId; type: string; payload: unknown }> = [
  { id: "dice", type: DICE_ACTIONS.configure, payload: { totalRounds: 3 } },
  { id: "allout", type: ALLOUT_ACTIONS.configure, payload: { totalRounds: 2, bankruptcyOn: false, bankruptcyLimit: 15 } },
  { id: "upstage", type: UPSTAGE_ACTIONS.configure, payload: { penalty: false, totalHands: 2 } },
  { id: "rummikub", type: RUMMIKUB_ACTIONS.configure, payload: { turnSeconds: 60 } },
  { id: "liar", type: LIAR_ACTIONS.configure, payload: { categoryId: "jobs", liarCount: 1 } },
  { id: "kinggame", type: KING_ACTIONS.configure, payload: { mode: "mild" } },
];

describe("duplicate start taps are stale, not errors", () => {
  for (const entry of cases) {
    it(`${entry.id}: the second configure answers STALE_ACTION`, () => {
      const module = getGameModule(entry.id)!;
      const players = makePlayers(4);
      module.start({ players, options: {}, randomSeed: "dup" });
      const send = () =>
        module.handleAction({
          playerId: players[0]!.id,
          action: { type: entry.type, payload: entry.payload, clientActionId: "t" },
          isHost: true,
        });
      expect(send()).toMatchObject({ ok: true });
      expect(send()).toMatchObject({ ok: false, code: "STALE_ACTION" });
    });
  }

  it("upstage: two players pressing [이 순서로 시작] at once — the loser is stale", () => {
    const module = getGameModule("upstage")!;
    const players = makePlayers(4);
    module.start({ players, options: {}, randomSeed: "dup" });
    const act = (playerId: string, type: string, payload?: unknown, isHost = false) =>
      module.handleAction({ playerId, action: { type, payload, clientActionId: "t" }, isHost });
    act(players[0]!.id, UPSTAGE_ACTIONS.configure, { penalty: false, totalHands: 2 }, true);
    expect(act(players[1]!.id, UPSTAGE_ACTIONS.startHand)).toMatchObject({ ok: true });
    expect(act(players[2]!.id, UPSTAGE_ACTIONS.startHand)).toMatchObject({ ok: false, code: "STALE_ACTION" });
  });
});

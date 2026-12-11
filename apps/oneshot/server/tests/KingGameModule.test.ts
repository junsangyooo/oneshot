import { describe, expect, it } from "vitest";
import type { KingGameMode, PublicPlayerState } from "@oneshot/shared";
import { KING_ACTIONS } from "@oneshot/shared";
import { KingGameModule } from "../src/games/kinggame/KingGameModule";

const makePlayers = (count: number): PublicPlayerState[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `player-${index + 1}`,
    nickname: `P${index + 1}`,
    avatarKey: `shot-${index + 1}`,
    themeId: "arcade",
    seatIndex: index,
    isHost: index === 0,
    connectionStatus: "online",
    joinedAt: index,
    lastSeenAt: index,
  }));

const act = (
  module: KingGameModule,
  playerId: string,
  type: string,
  payload: unknown,
  isHost = false,
) =>
  module.handleAction({
    playerId,
    action: { type, payload, clientActionId: "test" },
    isHost,
  });

const startGame = (count: number, seed = "seed") => {
  const module = new KingGameModule();
  const players = makePlayers(count);
  module.start({ players, options: {}, randomSeed: seed });
  return { module, players, host: players[0]! };
};

const configure = (
  module: KingGameModule,
  host: PublicPlayerState,
  mode: KingGameMode,
  customMissions?: unknown,
) => act(module, host.id, KING_ACTIONS.configure, { mode, customMissions }, true);

describe("KingGameModule — setup", () => {
  it("starts in setup with no king, mode, or numbers", () => {
    const { module } = startGame(4);
    const state = module.getPublicState();
    expect(state.phase).toBe("setup");
    expect(state.mode).toBeNull();
    expect(state.kingPlayerId).toBeNull();
    expect(state.round).toBe(0);
    expect(state.availableNumbers).toEqual([]);
  });

  it("only the host can configure", () => {
    const { module, players } = startGame(4);
    const nonHost = players[1]!;
    expect(act(module, nonHost.id, KING_ACTIONS.configure, { mode: "mild" }, false)).toMatchObject({
      ok: false,
      code: "HOST_ONLY",
    });
    expect(module.getPublicState().phase).toBe("setup");
  });

  it("rejects an unknown mode and double configuration", () => {
    const { module, host } = startGame(4);
    expect(act(module, host.id, KING_ACTIONS.configure, { mode: "nope" }, true)).toMatchObject({
      ok: false,
      code: "INVALID_ACTION",
    });
    expect(configure(module, host, "mild")).toMatchObject({ ok: true });
    expect(configure(module, host, "spicy")).toMatchObject({ ok: false, code: "STALE_ACTION" });
  });
});

describe("KingGameModule — dealing", () => {
  it("deals exactly one king and unique numbers 1..N-1 every turn", () => {
    for (let round = 0; round < 100; round += 1) {
      const { module, players, host } = startGame(8, `deal-${round}`);
      configure(module, host, "mild");

      const states = players.map((p) => module.getStateFor(p.id));
      expect(states.filter((s) => s.role === "king")).toHaveLength(1);
      const numbers = states.filter((s) => s.role === "subject").map((s) => s.number);
      expect(new Set(numbers).size).toBe(players.length - 1);
      expect([...numbers].sort((a, b) => Number(a) - Number(b))).toEqual([1, 2, 3, 4, 5, 6, 7]);

      // king number is null; public king id matches the king-role player
      const king = module.getPublicState().kingPlayerId;
      expect(states.find((s) => s.role === "king")).toMatchObject({ number: null });
      expect(king).toBeTruthy();
    }
  });

  it("re-deals on nextTurn and increments the round", () => {
    const { module, host } = startGame(6, "redeal");
    configure(module, host, "free");
    expect(module.getPublicState().round).toBe(1);
    const king1 = module.getPublicState().kingPlayerId!;
    expect(act(module, king1, KING_ACTIONS.nextTurn, undefined)).toMatchObject({ ok: true });
    expect(module.getPublicState().round).toBe(2);
    expect(module.getPublicState().kingPlayerId).toBeTruthy();
  });
});

describe("KingGameModule — free mode", () => {
  it("has no mission and lets the king advance turns", () => {
    const { module, host } = startGame(4);
    configure(module, host, "free");
    const king = module.getPublicState().kingPlayerId!;
    expect(module.getStateFor(king).pendingMission).toBeNull();
    // reveal is meaningless in free mode
    expect(act(module, king, KING_ACTIONS.reveal, { targetNumbers: [1] })).toMatchObject({
      ok: false,
      code: "INVALID_ACTION",
    });
    expect(act(module, king, KING_ACTIONS.nextTurn, undefined)).toMatchObject({ ok: true });
  });

  it("forbids a non-king non-host from advancing", () => {
    const { module, players, host } = startGame(4);
    configure(module, host, "free");
    const king = module.getPublicState().kingPlayerId!;
    const other = players.find((p) => p.id !== king && p.id !== host.id)!;
    expect(act(module, other.id, KING_ACTIONS.nextTurn, undefined, false)).toMatchObject({
      ok: false,
      code: "NOT_YOUR_TURN",
    });
  });
});

describe("KingGameModule — random mode reveal", () => {
  it("shows the pending mission only to the king and never in public state", () => {
    const { module, players, host } = startGame(5, "secret");
    configure(module, host, "spicy");
    const king = module.getPublicState().kingPlayerId!;

    expect(module.getStateFor(king).pendingMission).not.toBeNull();
    for (const p of players) {
      if (p.id !== king) expect(module.getStateFor(p.id).pendingMission).toBeNull();
    }
    // public state has no pendingMission field and no command yet
    const pub = module.getPublicState();
    expect(pub.command).toBeNull();
    expect(JSON.stringify(pub)).not.toContain("pendingMission");
  });

  it("lets only the king reveal, then exposes the command with targets + revealAt", () => {
    const { module, players, host } = startGame(5, "reveal");
    configure(module, host, "mild");
    const king = module.getPublicState().kingPlayerId!;
    const slots = module.getStateFor(king).pendingMission!.slots;
    const targetNumbers = module.getPublicState().availableNumbers.slice(0, slots);

    const subject = players.find((p) => p.id !== king)!;
    expect(act(module, subject.id, KING_ACTIONS.reveal, { targetNumbers })).toMatchObject({
      ok: false,
      code: "NOT_YOUR_TURN",
    });

    expect(act(module, king, KING_ACTIONS.reveal, { targetNumbers })).toMatchObject({ ok: true });
    const cmd = module.getPublicState().command!;
    expect(module.getPublicState().phase).toBe("revealed");
    expect(cmd.targets.map((t) => t.number)).toEqual(targetNumbers);
    expect(cmd.revealAt).toBeGreaterThan(0);
    // each target number maps to the player actually holding it
    for (const t of cmd.targets) {
      expect(module.getStateFor(t.playerId).number).toBe(t.number);
    }
    // after reveal the king's pending mission is no longer exposed
    expect(module.getStateFor(king).pendingMission).toBeNull();
  });

  it("rejects wrong target counts and duplicate/unknown numbers", () => {
    const { module, host } = startGame(5, "validate");
    configure(module, host, "mild");
    const king = module.getPublicState().kingPlayerId!;
    const slots = module.getStateFor(king).pendingMission!.slots;
    const numbers = module.getPublicState().availableNumbers;

    expect(act(module, king, KING_ACTIONS.reveal, { targetNumbers: [] })).toMatchObject({
      ok: false,
      code: "INVALID_ACTION",
    });
    expect(act(module, king, KING_ACTIONS.reveal, { targetNumbers: [999] })).toMatchObject({
      ok: false,
      code: "INVALID_ACTION",
    });
    if (slots === 2) {
      expect(
        act(module, king, KING_ACTIONS.reveal, { targetNumbers: [numbers[0], numbers[0]] }),
      ).toMatchObject({ ok: false, code: "INVALID_ACTION" });
    }
  });

  it("rejects non-number target payloads instead of coercing them", () => {
    const { module, host } = startGame(5, "coerce");
    configure(module, host, "mild");
    const king = module.getPublicState().kingPlayerId!;
    const slots = module.getStateFor(king).pendingMission!.slots;
    const stringTargets = module.getPublicState().availableNumbers.slice(0, slots).map(String);
    expect(act(module, king, KING_ACTIONS.reveal, { targetNumbers: stringTargets })).toMatchObject({
      ok: false,
      code: "INVALID_ACTION",
    });
    expect(module.getPublicState().phase).toBe("command");
  });
});

describe("KingGameModule — two players", () => {
  it("never rolls a 2-target mission when only one number exists", () => {
    for (let round = 0; round < 50; round += 1) {
      const { module, host } = startGame(2, `two-${round}`);
      configure(module, host, "spicy");
      const king = module.getPublicState().kingPlayerId!;
      expect(module.getPublicState().availableNumbers).toEqual([1]);
      expect(module.getStateFor(king).pendingMission!.slots).toBe(1);
    }
  });
});

describe("KingGameModule — custom mode", () => {
  it("accepts a mix of preset and typed missions", () => {
    const { module, host } = startGame(5, "custom-ok");
    const res = configure(module, host, "custom", [
      { kind: "preset", missionId: "mild-s1-01" },
      { kind: "custom", text: "원샷하기", slots: 1 },
      { kind: "custom", text: "둘이 손잡고 한 바퀴", slots: 2 },
    ]);
    expect(res).toMatchObject({ ok: true });
    expect(module.getPublicState().customMissionCount).toBe(3);
    const king = module.getPublicState().kingPlayerId!;
    expect(module.getStateFor(king).pendingMission).not.toBeNull();
  });

  it("rejects an empty pool and an unknown preset", () => {
    const a = startGame(5, "custom-empty");
    expect(configure(a.module, a.host, "custom", [])).toMatchObject({
      ok: false,
      code: "INVALID_ACTION",
    });
    const b = startGame(5, "custom-badpreset");
    expect(
      configure(b.module, b.host, "custom", [{ kind: "preset", missionId: "does-not-exist" }]),
    ).toMatchObject({ ok: false, code: "INVALID_ACTION" });
  });

  it("requires a 1-target mission for a 2-player room", () => {
    const a = startGame(2, "custom-2p-bad");
    expect(
      configure(a.module, a.host, "custom", [{ kind: "custom", text: "둘이 백허그", slots: 2 }]),
    ).toMatchObject({ ok: false, code: "INVALID_ACTION" });

    const b = startGame(2, "custom-2p-ok");
    expect(
      configure(b.module, b.host, "custom", [{ kind: "custom", text: "원샷", slots: 1 }]),
    ).toMatchObject({ ok: true });
  });
});

describe("KingGameModule — ending", () => {
  it("only the host can end the game, producing a neutral result", () => {
    const { module, players, host } = startGame(4);
    configure(module, host, "free");
    const nonHost = players[1]!;
    expect(act(module, nonHost.id, KING_ACTIONS.endGame, undefined, false)).toMatchObject({
      ok: false,
      code: "HOST_ONLY",
    });
    expect(module.isOver()).toBeNull();
    expect(act(module, host.id, KING_ACTIONS.endGame, undefined, true)).toMatchObject({ ok: true });
    const result = module.isOver();
    expect(result).not.toBeNull();
    expect(result!.ranking).toEqual([]);
    expect(result!.winnerPlayerIds).toEqual([]);
  });
});

describe("KingGameModule — kick / removal", () => {
  it("prunes a kicked player so future turns never deal them a card", () => {
    const { module, players, host } = startGame(4, "kick");
    configure(module, host, "free");
    const victim = players.find((p) => p.id !== host.id)!;
    module.onPlayerRemoved(victim.id);

    for (let i = 0; i < 30; i += 1) {
      act(module, host.id, KING_ACTIONS.nextTurn, undefined, true);
      expect(module.getStateFor(victim.id)).toMatchObject({ role: "subject", number: null });
      expect(module.getPublicState().kingPlayerId).not.toBe(victim.id);
      expect(module.getPublicState().availableNumbers).toEqual([1, 2]);
    }
  });

  it("restores the 2-player number guarantee after a kick down to two", () => {
    const { module, players, host } = startGame(3, "kick2");
    configure(module, host, "spicy");
    const victim = players.find((p) => p.id !== host.id)!;
    module.onPlayerRemoved(victim.id);
    act(module, host.id, KING_ACTIONS.nextTurn, undefined, true);

    expect(module.getPublicState().availableNumbers).toEqual([1]);
    const king = module.getPublicState().kingPlayerId!;
    expect(module.getStateFor(king).pendingMission!.slots).toBe(1);
  });

  it("drops a kicked subject's number so a mid-turn reveal never targets an empty seat", () => {
    const { module, players, host } = startGame(4, "kick-mid");
    configure(module, host, "mild");
    const king = module.getPublicState().kingPlayerId!;
    const victim = players.find((p) => p.id !== king)!;
    const victimNumber = module.getStateFor(victim.id).number;
    expect(victimNumber).not.toBeNull();

    module.onPlayerRemoved(victim.id);

    const numbers = module.getPublicState().availableNumbers;
    expect(numbers).not.toContain(victimNumber);

    const slots = module.getStateFor(king).pendingMission!.slots;
    const targetNumbers = numbers.slice(0, slots);
    expect(act(module, king, KING_ACTIONS.reveal, { targetNumbers })).toMatchObject({ ok: true });
    const targets = module.getPublicState().command!.targets;
    expect(targets.every((target) => target.playerId !== "")).toBe(true);
  });
});

// Regression (AGENTS §4-B): a turn used to wait on a kicked king / mission
// target until the host noticed and pressed "next turn".
describe("KingGameModule — removal never strands the turn", () => {
  it("kicking the king while the mission is pending deals a new turn", () => {
    const { module, players, host } = startGame(4, "kick-king");
    configure(module, host, "mild");
    const before = module.getPublicState();
    const king = before.kingPlayerId!;

    module.onPlayerRemoved(king);

    const after = module.getPublicState();
    expect(after.phase).toBe("command");
    expect(after.round).toBe(before.round + 1);
    expect(after.kingPlayerId).not.toBeNull();
    expect(after.kingPlayerId).not.toBe(king);
    expect(players.map((p) => p.id)).toContain(after.kingPlayerId);
    expect(after.availableNumbers).toEqual([1, 2]);
    // the new king can act right away — nobody had to press anything
    const slots = module.getStateFor(after.kingPlayerId!).pendingMission!.slots;
    expect(
      act(module, after.kingPlayerId!, KING_ACTIONS.reveal, { targetNumbers: after.availableNumbers.slice(0, slots) }),
    ).toMatchObject({ ok: true });
  });

  it("kicking the king in free mode deals a new turn too", () => {
    const { module, host } = startGame(4, "kick-king-free");
    configure(module, host, "free");
    const king = module.getPublicState().kingPlayerId!;
    module.onPlayerRemoved(king);
    const after = module.getPublicState();
    expect(after.round).toBe(2);
    expect(after.kingPlayerId).not.toBeNull();
    expect(after.kingPlayerId).not.toBe(king);
    expect(module.getCurrentActorId()).toBe(after.kingPlayerId);
  });

  it("kicking a revealed mission target moves on (no ghost target left on screen)", () => {
    const { module, host } = startGame(5, "kick-target");
    configure(module, host, "mild");
    const king = module.getPublicState().kingPlayerId!;
    const slots = module.getStateFor(king).pendingMission!.slots;
    act(module, king, KING_ACTIONS.reveal, { targetNumbers: module.getPublicState().availableNumbers.slice(0, slots) });
    const revealed = module.getPublicState();
    expect(revealed.phase).toBe("revealed");
    const target = revealed.command!.targets[0]!.playerId;

    module.onPlayerRemoved(target);

    const after = module.getPublicState();
    expect(after.phase).toBe("command");
    expect(after.round).toBe(revealed.round + 1);
    expect(after.command).toBeNull();
    expect(after.kingPlayerId).not.toBe(target);
  });

  it("kicking a bystander of a revealed mission leaves the turn alone", () => {
    const { module, players, host } = startGame(6, "kick-bystander");
    configure(module, host, "mild");
    const king = module.getPublicState().kingPlayerId!;
    const slots = module.getStateFor(king).pendingMission!.slots;
    act(module, king, KING_ACTIONS.reveal, { targetNumbers: module.getPublicState().availableNumbers.slice(0, slots) });
    const revealed = module.getPublicState();
    const targets = new Set(revealed.command!.targets.map((target) => target.playerId));
    const bystander = players.find((p) => p.id !== king && !targets.has(p.id))!;

    module.onPlayerRemoved(bystander.id);

    const after = module.getPublicState();
    expect(after.phase).toBe("revealed");
    expect(after.round).toBe(revealed.round);
    expect(after.command).toEqual(revealed.command);
  });

  it("a pending 2-target mission that lost its second number is re-dealt", () => {
    // 3 players = 2 numbers. Find a turn whose mission needs both, then kick a subject.
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const { module, players, host } = startGame(3, `two-slot-${attempt}`);
      configure(module, host, "mild");
      const king = module.getPublicState().kingPlayerId!;
      if (module.getStateFor(king).pendingMission!.slots !== 2) continue;
      const subject = players.find((p) => p.id !== king)!;

      module.onPlayerRemoved(subject.id);

      const after = module.getPublicState();
      expect(after.round).toBe(2);
      expect(after.availableNumbers).toEqual([1]);
      expect(module.getStateFor(after.kingPlayerId!).pendingMission!.slots).toBe(1);
      return;
    }
    throw new Error("no 2-slot mission was rolled in 40 seeds");
  });
});

describe("KingGameModule — bot marathon", () => {
  it("plays many random-mode turns for 2..10 players without breaking", () => {
    for (let count = 2; count <= 10; count += 1) {
      const { module, host } = startGame(count, `bot-${count}`);
      configure(module, host, count % 2 === 0 ? "mild" : "spicy");
      for (let turn = 0; turn < 20; turn += 1) {
        const king = module.getPublicState().kingPlayerId!;
        expect(king).toBeTruthy();
        const slots = module.getStateFor(king).pendingMission!.slots;
        const targetNumbers = module.getPublicState().availableNumbers.slice(0, slots);
        expect(act(module, king, KING_ACTIONS.reveal, { targetNumbers })).toMatchObject({ ok: true });
        expect(module.getPublicState().command!.revealAt).toBeGreaterThan(0);
        expect(act(module, king, KING_ACTIONS.nextTurn, undefined)).toMatchObject({ ok: true });
      }
      expect(module.getPublicState().round).toBe(21);
    }
  });
});

describe("KingGameModule — QA regressions", () => {
  const kingOf = (module: KingGameModule): string => module.getPublicState().kingPlayerId!;

  it("QA#4: a second nextTurn issued for the same round is STALE, not a skipped turn", () => {
    const { module, host } = startGame(4);
    configure(module, host, "free");
    const king = kingOf(module);
    const round = module.getPublicState().round;
    // king and host both press "next turn" looking at the same round
    expect(act(module, king, KING_ACTIONS.nextTurn, { round })).toMatchObject({ ok: true });
    expect(act(module, host.id, KING_ACTIONS.nextTurn, { round }, true)).toMatchObject({
      ok: false,
      code: "STALE_ACTION",
    });
    expect(module.getPublicState().round).toBe(round + 1);
  });

  it("QA#4: a nextTurn whose round is not a positive integer is rejected", () => {
    const { module, host } = startGame(3);
    configure(module, host, "free");
    for (const round of ["1", 1.5, null, -1, {}]) {
      expect(act(module, host.id, KING_ACTIONS.nextTurn, { round }, true)).toMatchObject({ ok: false });
    }
    expect(module.getPublicState().round).toBe(1);
  });

  it("QA#5: a custom pool with only 2-target missions falls back to a mild 1-target preset after a leave", () => {
    const { module, host, players } = startGame(3);
    expect(
      configure(module, host, "custom", [{ kind: "custom", text: "둘이 함께 노래하기", slots: 2 }]),
    ).toMatchObject({ ok: true });
    const leaver = players.find((player) => player.id !== host.id && player.id !== kingOf(module)) ?? players[2]!;
    module.onPlayerRemoved(leaver.id);
    for (let turn = 0; turn < 6; turn += 1) {
      const king = kingOf(module);
      const pending = module.getStateFor(king).pendingMission;
      expect(pending, `turn ${turn}`).not.toBeNull();
      expect(pending!.slots).toBe(1);
      expect(pending!.missionId).toMatch(/^mild-s1-/);
      expect(module.getCurrentActorId()).toBe(king);
      expect(act(module, king, KING_ACTIONS.reveal, { targetNumbers: [1] })).toMatchObject({ ok: true });
      const round = module.getPublicState().round;
      expect(act(module, king, KING_ACTIONS.nextTurn, { round })).toMatchObject({ ok: true });
    }
  });

  it("QA#5: a king with no mission to issue is not reported as the actor", () => {
    const { module, host, players } = startGame(2);
    configure(module, host, "mild");
    // the only subject leaves: no numbers remain, so no mission can be issued
    const subject = players.find((player) => player.id !== kingOf(module))!;
    module.onPlayerRemoved(subject.id);
    const king = kingOf(module);
    expect(module.getStateFor(king).pendingMission).toBeNull();
    expect(module.getCurrentActorId()).toBeNull();
  });

  it("QA#20: nothing is accepted once the game is over", () => {
    const { module, host } = startGame(3);
    configure(module, host, "free");
    expect(act(module, host.id, KING_ACTIONS.endGame, undefined, true)).toMatchObject({ ok: true });
    const before = module.getPublicState();
    expect(act(module, host.id, KING_ACTIONS.nextTurn, { round: before.round }, true)).toMatchObject({
      ok: false,
      code: "STALE_ACTION",
    });
    expect(act(module, host.id, KING_ACTIONS.nextTurn, undefined, true)).toMatchObject({ ok: false });
    expect(module.getPublicState()).toEqual(before);
  });

  it("QA#21: reveal rejects a target list with any non-integer entry", () => {
    const { module, host } = startGame(4);
    configure(module, host, "custom", [{ kind: "custom", text: "둘이 함께 노래하기", slots: 2 }]);
    const king = kingOf(module);
    for (const targetNumbers of [[1, "junk", null, 2.5, 2], [1, "2"], [1, 2, null], [1.5, 2]]) {
      expect(act(module, king, KING_ACTIONS.reveal, { targetNumbers }), JSON.stringify(targetNumbers)).toMatchObject({
        ok: false,
        code: "INVALID_ACTION",
      });
    }
    expect(module.getPublicState().phase).toBe("command");
    expect(act(module, king, KING_ACTIONS.reveal, { targetNumbers: [1, 2] })).toMatchObject({ ok: true });
  });

  it("QA#22: the turn key changes every turn even when the same player is king again", () => {
    const { module, host } = startGame(2);
    configure(module, host, "free");
    const keys = new Set<unknown>();
    for (let turn = 0; turn < 5; turn += 1) {
      keys.add(module.getTurnKey());
      act(module, host.id, KING_ACTIONS.nextTurn, { round: module.getPublicState().round }, true);
    }
    expect(keys.size).toBe(5);
  });
});

describe("KingGameModule — mission variety (UX QA F8)", () => {
  const dealt = (module: KingGameModule): string => {
    const king = module.getPublicState().kingPlayerId!;
    const pending = module.getStateFor(king).pendingMission!;
    return pending.missionId ?? pending.missionRaw ?? "";
  };
  const next = (module: KingGameModule, host: PublicPlayerState) =>
    act(module, host.id, KING_ACTIONS.nextTurn, { round: module.getPublicState().round }, true);

  it("does not repeat a preset mission until the whole pool has been dealt", () => {
    for (const seed of ["a", "b", "c"]) {
      const { module, host } = startGame(5, seed);
      configure(module, host, "mild");
      const seen: string[] = [dealt(module)];
      for (let turn = 0; turn < 14; turn += 1) {
        expect(next(module, host)).toMatchObject({ ok: true });
        seen.push(dealt(module));
      }
      expect(new Set(seen).size).toBe(seen.length);
    }
  });

  it("a small custom pool cycles through every mission and never deals the same one twice in a row", () => {
    const { module, host } = startGame(4, "bag");
    expect(
      configure(module, host, "custom", [
        { kind: "custom", text: "원샷하기", slots: 1 },
        { kind: "custom", text: "노래 한 소절", slots: 1 },
        { kind: "custom", text: "춤추기 열 번", slots: 1 },
      ]),
    ).toMatchObject({ ok: true });
    const seen: string[] = [dealt(module)];
    for (let turn = 0; turn < 11; turn += 1) {
      next(module, host);
      seen.push(dealt(module));
    }
    for (let index = 0; index < seen.length; index += 3) {
      expect(new Set(seen.slice(index, index + 3)).size).toBe(3);
    }
    for (let index = 1; index < seen.length; index += 1) {
      expect(seen[index]).not.toBe(seen[index - 1]);
    }
  });
});

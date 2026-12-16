import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChessPublicState, DicePublicState, PartyRoomState, SudokuPublicState } from "@oneshot/shared";
import { CHESS_ACTIONS, DICE_ACTIONS } from "@oneshot/shared";
import { DiceModule } from "../src/games/dice/DiceModule";
import { MAX_ROOM_MEMBERS } from "../src/rooms/PartyRoomCore";
import type { AlloutCore } from "../src/games/allout/alloutCore";
import { createRoomHarness, joinRoom, lastErrorCode, sendAction, startRoomGame } from "./helpers/room";

// Protocol 3 on the room: game:ack (S5), no-op / duplicate → STALE_ACTION (S4),
// the seat floor and cancel reasons (S4), room:forfeit (S9), seat reclaim
// (S10), member cap (B4), spectator secrets (D1), two-seat rematch (D3),
// hidden games (G3), results-phase kicks (G5), one public build per change
// and coalesced watch states (S7).

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const seq = (state: PartyRoomState): number => state.activeGame?.actionSeq ?? -1;

describe("S5 game:ack", () => {
  it("answers an accepted action after the state it caused, with the new actionSeq", () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    joinRoom(h, "guest");
    startRoomGame(h, host.playerId, "dice");
    h.clear();
    const order: string[] = [];
    h.core.setCallbacks({
      broadcastRoomState: () => order.push("state"),
      sendAck: (_playerId, clientActionId, actionSeq) => order.push(`ack:${clientActionId}:${actionSeq}`),
    });
    sendAction(h, host.playerId, DICE_ACTIONS.configure, { totalRounds: 2 }, { id: "cfg" });
    expect(order).toEqual(["state", `ack:cfg:${seq(h.core.toState())}`]);
  });

  it("acks a private-only action without a broadcast or a seq bump; a refusal gets no ack", () => {
    const h = createRoomHarness();
    const a = joinRoom(h, "a");
    startRoomGame(h, a.playerId, "sudoku", { difficulty: "easy" });
    const pub = h.core.toState().activeGame!.publicState as SudokuPublicState;
    const before = seq(h.core.toState());
    const givens = pub.givens;
    const empty = givens.findIndex((value) => value === 0);
    h.clear();
    sendAction(h, a.playerId, "sudoku:note", { row: Math.floor(empty / 9), col: empty % 9, value: 5 }, { id: "note-1" });
    expect(h.states).toHaveLength(0);
    expect(h.acks).toEqual([{ playerId: a.playerId, clientActionId: "note-1", actionSeq: before }]);
    sendAction(h, a.playerId, "sudoku:place", { row: 0, col: 0, value: 99 }, { id: "bad-1" });
    expect(h.acks).toHaveLength(1);
    expect(h.errors[h.errors.length - 1]).toMatchObject({ clientActionId: "bad-1" });
  });

  it("a no-op (a second [시작] after the game began) is STALE_ACTION: no broadcast, no seq bump, no ack (D4)", () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    joinRoom(h, "b");
    startRoomGame(h, host.playerId, "dice");
    sendAction(h, host.playerId, DICE_ACTIONS.configure, { totalRounds: 2 });
    const before = seq(h.core.toState());
    h.clear();
    for (let i = 0; i < 5; i += 1) sendAction(h, host.playerId, DICE_ACTIONS.configure, { totalRounds: 2 });
    expect(h.states).toHaveLength(0);
    expect(h.acks).toHaveLength(0);
    expect(seq(h.core.toState())).toBe(before);
    expect(h.errors.every((error) => error.code === "STALE_ACTION")).toBe(true);
  });
});

describe("S4 duplicates are late, not wrong (C5)", () => {
  it("a second [다음 라운드] and a second [시작] answer STALE_ACTION", () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    const guest = joinRoom(h, "guest");
    startRoomGame(h, host.playerId, "dice");
    sendAction(h, host.playerId, DICE_ACTIONS.configure, { totalRounds: 3 });
    sendAction(h, host.playerId, DICE_ACTIONS.roll);
    sendAction(h, guest.playerId, DICE_ACTIONS.roll);
    sendAction(h, host.playerId, DICE_ACTIONS.nextRound);
    sendAction(h, guest.playerId, DICE_ACTIONS.nextRound); // crossed the host's on the wire
    expect(lastErrorCode(h)).toBe("STALE_ACTION");
    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    expect(lastErrorCode(h)).toBe("STALE_ACTION");
  });
});

describe("S4 the seat floor: fewer seats than the game needs ends it", () => {
  it("kinggame 2 → 1 after a kick: back to the lobby, game_canceled notEnoughPlayers", () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    const guest = joinRoom(h, "guest");
    startRoomGame(h, host.playerId, "kinggame");
    sendAction(h, host.playerId, "kinggame:configure", { mode: "basic" });
    h.core.handleMessage(host.playerId, { type: "room:kickPlayer", playerId: guest.playerId });
    expect(h.core.toState().phase).toBe("lobby");
    expect(h.notices).toContainEqual({ kind: "game_canceled", reason: "notEnoughPlayers" });
  });

  it("allout with scores ends on the results screen with the one who stayed (A14)", () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    const guest = joinRoom(h, "guest");
    startRoomGame(h, host.playerId, "allout");
    sendAction(h, host.playerId, "allout:configure", { totalRounds: 3, bankruptcyOn: false, bankruptcyLimit: 15, turnSeconds: 0 });
    // score a round through the engine-level path: the host empties a hand
    const module = (h.core as unknown as { activeGame: { forTest_core(): AlloutCore } }).activeGame;
    const core = module.forTest_core();
    core.forTest_setTop({ id: "top", kind: "number", color: "red", value: 7 }, "red");
    core.forTest_setTurn(host.playerId);
    core.forTest_setHand(host.playerId, [{ id: "last", kind: "number", color: "red", value: 4 }]);
    sendAction(h, host.playerId, "allout:play", { cards: ["last"] });
    expect((h.core.toState().activeGame!.publicState as { phase: string }).phase).toBe("roundEnd");
    h.core.handleMessage(host.playerId, { type: "room:kickPlayer", playerId: guest.playerId });
    const state = h.core.toState();
    expect(state.phase).toBe("results");
    expect(state.activeGame?.result?.ranking.map((entry) => entry.playerId)).toEqual([host.playerId]);
  });

  // reason "vote" is pinned in RoomFeatures ("end vote endings are never silent")

  // F2: the module cancels itself inside the removal (allout: the open end
  // vote passes the moment the other seat goes, nothing scored) and the table
  // is now below allout's floor of 2 — the room must not call that "vote".
  const alloutWithOpenVote = () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    const guest = joinRoom(h, "guest");
    startRoomGame(h, host.playerId, "allout");
    sendAction(h, host.playerId, "allout:configure", { totalRounds: 3, bankruptcyOn: false, bankruptcyLimit: 15, turnSeconds: 0 });
    h.core.handleMessage(host.playerId, { type: "room:proposeEnd" });
    expect(h.core.toState().phase).toBe("game");
    h.clear();
    return { h, host, guest };
  };

  /* The game drops the seat BEFORE the open vote is re-counted (EndVoteRemoval.test.ts):
     a 2-seat allout whose guest is kicked or forfeits closes the round on the spot,
     so it ends scored — the same with or without a vote open, and no "canceled". */
  it("F2 a kick with a vote open ends as it would without one (the round the kick closes is scored)", () => {
    const { h, host } = alloutWithOpenVote();
    const guestId = Object.keys(h.core.toState().players).find((id) => id !== host.playerId)!;
    h.core.handleMessage(host.playerId, { type: "room:kickPlayer", playerId: guestId });
    const state = h.core.toState();
    expect(state.phase).toBe("results");
    expect(state.activeGame?.result?.winnerPlayerIds).toEqual([host.playerId]);
    expect(state.activeGame?.result?.ranking.map((row) => row.playerId)).toEqual([host.playerId]);
    expect(h.notices.filter((notice) => notice.kind === "game_canceled")).toEqual([]);
  });

  it("F2 a forfeit with a vote open: the forfeiter is ranked last, the other wins", () => {
    const { h, host, guest } = alloutWithOpenVote();
    h.core.handleMessage(guest.playerId, { type: "room:forfeit" });
    const state = h.core.toState();
    expect(state.phase).toBe("results");
    expect(state.activeGame?.result?.winnerPlayerIds).toEqual([host.playerId]);
    expect(state.activeGame?.result?.ranking.at(-1)).toMatchObject({ playerId: guest.playerId, forfeited: true });
    expect(h.notices.filter((notice) => notice.kind === "game_canceled")).toEqual([]);
  });

  it("F2 a forfeit that drops the table below the minimum, before any score, names the forfeiter (reason forfeit), once", () => {
    const h = createRoomHarness();
    const ids = ["host", "a", "b"].map((name) => joinRoom(h, name).playerId);
    startRoomGame(h, ids[0]!, "upstage"); // upstage needs 3
    sendAction(h, ids[0]!, "upstage:configure", { penalty: false, totalHands: 3, turnSeconds: 0 });
    expect(h.core.toState().phase).toBe("game");
    h.clear();
    h.core.handleMessage(ids[1]!, { type: "room:forfeit" });
    expect(h.core.toState().phase).toBe("lobby");
    expect(h.notices.filter((notice) => notice.kind === "game_canceled")).toEqual([
      { kind: "game_canceled", reason: "forfeit", playerId: ids[1] },
    ]);
  });

  it("F2 with enough seats left, a removal that passes the end vote still says vote", () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    const guest = joinRoom(h, "guest");
    startRoomGame(h, host.playerId, "stopwatch"); // stopwatch plays solo (min 1)
    sendAction(h, host.playerId, "stopwatch:configure", { mode: "target", targetS: 5, clock: "show" });
    h.core.handleMessage(host.playerId, { type: "room:proposeEnd" });
    h.clear();
    h.core.handleMessage(host.playerId, { type: "room:kickPlayer", playerId: guest.playerId });
    expect(h.core.toState().phase).toBe("lobby");
    expect(h.notices.filter((notice) => notice.kind === "game_canceled")).toEqual([{ kind: "game_canceled", reason: "vote" }]);
  });

  it("F2 a forfeit that leaves enough seats cancels nothing", () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    const guest = joinRoom(h, "guest");
    startRoomGame(h, host.playerId, "dice");
    sendAction(h, host.playerId, DICE_ACTIONS.configure, { totalRounds: 2 });
    h.clear();
    // dice plays on solo (min 1): no cancel at all
    h.core.handleMessage(guest.playerId, { type: "room:forfeit" });
    expect(h.core.toState().phase).toBe("game");
    expect(h.notices.some((notice) => notice.kind === "game_canceled")).toBe(false);
  });
});

describe("S9 room:forfeit", () => {
  const diceAtRound = () => {
    const h = createRoomHarness();
    const ids = ["a", "b", "c"].map((name) => joinRoom(h, name).playerId) as [string, string, string];
    startRoomGame(h, ids[0], "dice");
    sendAction(h, ids[0], DICE_ACTIONS.configure, { totalRounds: 1 });
    return { h, ids };
  };

  it('"remove": off the table into the audience, a null secret, an ack, ranked last (later forfeit higher)', () => {
    const { h, ids } = diceAtRound();
    const [a, b, c] = ids;
    h.clear();
    h.core.handleMessage(b, { type: "room:forfeit", clientActionId: "ff-1" });
    let state = h.core.toState();
    expect(state.players[b]).toBeUndefined();
    expect(state.spectators?.[b]?.nickname).toBe("b");
    expect(state.activeGame?.playerIds).not.toContain(b);
    expect(state.activeGame?.forfeits).toMatchObject([{ id: b, nickname: "b" }]);
    expect(JSON.stringify(state.activeGame?.publicState)).not.toContain(b);
    expect(h.privates).toContainEqual({ playerId: b, state: null });
    expect(h.acks).toEqual([{ playerId: b, clientActionId: "ff-1", actionSeq: seq(state) }]);
    expect(h.notices).toContainEqual({ kind: "player_forfeited", playerId: b, nickname: "b" });

    vi.advanceTimersByTime(1000);
    h.core.handleMessage(c, { type: "room:forfeit" }); // c held out longer
    expect(h.core.toState().phase).toBe("game"); // dice needs 1 seat: a plays on
    sendAction(h, a, DICE_ACTIONS.roll);
    sendAction(h, a, DICE_ACTIONS.nextRound);
    state = h.core.toState();
    expect(state.phase).toBe("results");
    expect(state.activeGame?.result?.ranking).toEqual([
      expect.objectContaining({ playerId: a, rank: 1 }),
      { playerId: c, rank: 2, forfeited: true },
      { playerId: b, rank: 3, forfeited: true },
    ]);
    expect(state.activeGame?.result?.winnerPlayerIds).toEqual([a]);
    // back at the table for the next game
    expect(Object.keys(state.players).sort()).toEqual([a, b, c].sort());
  });

  it("refused in setup, for spectators, and in games without a forfeit; answered with the clientActionId", () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    const guest = joinRoom(h, "guest");
    startRoomGame(h, host.playerId, "dice"); // setup step
    h.core.handleMessage(guest.playerId, { type: "room:forfeit", clientActionId: "x1" });
    expect(h.errors[h.errors.length - 1]).toMatchObject({ code: "INVALID_ACTION", clientActionId: "x1" });
    sendAction(h, host.playerId, DICE_ACTIONS.configure, { totalRounds: 2 });
    const late = joinRoom(h, "late"); // watches
    h.core.handleMessage(late.playerId, { type: "room:forfeit", clientActionId: "x2" });
    expect(h.errors[h.errors.length - 1]).toMatchObject({ code: "INVALID_ACTION", clientActionId: "x2" });

    const party = createRoomHarness("KING");
    const k1 = joinRoom(party, "k1");
    const k2 = joinRoom(party, "k2");
    startRoomGame(party, k1.playerId, "kinggame");
    sendAction(party, k1.playerId, "kinggame:configure", { mode: "basic" });
    party.core.handleMessage(k2.playerId, { type: "room:forfeit" });
    expect(lastErrorCode(party)).toBe("INVALID_ACTION");
    expect(party.core.toState().players[k2.playerId]).toBeDefined();

    const idle = createRoomHarness("IDLE");
    const i1 = joinRoom(idle, "i1");
    idle.core.handleMessage(i1.playerId, { type: "room:forfeit", clientActionId: "x3" });
    expect(idle.errors[idle.errors.length - 1]).toMatchObject({ code: "STALE_ACTION", clientActionId: "x3" });
  });

  it("F5 a second room:forfeit from someone who already forfeited is STALE_ACTION", () => {
    const { h, ids } = diceAtRound();
    const [, b] = ids;
    h.core.handleMessage(b, { type: "room:forfeit", clientActionId: "ff-1" });
    h.clear();
    h.core.handleMessage(b, { type: "room:forfeit", clientActionId: "ff-2" });
    expect(h.errors).toEqual([expect.objectContaining({ code: "STALE_ACTION", clientActionId: "ff-2" })]);
    expect(h.states).toHaveLength(0);
    expect(h.core.toState().activeGame?.forfeits).toHaveLength(1);
  });

  it("F4 a spectator's game action (forfeiter's late roll, a watcher's chess move) is STALE_ACTION, not a toast", () => {
    const { h, ids } = diceAtRound();
    const [, b] = ids;
    h.core.handleMessage(b, { type: "room:forfeit" });
    h.clear();
    sendAction(h, b, DICE_ACTIONS.roll, undefined, { id: "late-roll" });
    expect(h.errors).toEqual([expect.objectContaining({ code: "STALE_ACTION", clientActionId: "late-roll" })]);

    const duel = createRoomHarness("DUEL");
    const host = joinRoom(duel, "host");
    joinRoom(duel, "b");
    startRoomGame(duel, host.playerId, "chess", { minutes: 3 });
    const watcher = joinRoom(duel, "w"); // late: watches
    expect(duel.core.toState().spectators?.[watcher.playerId]).toBeDefined();
    duel.clear();
    sendAction(duel, watcher.playerId, CHESS_ACTIONS.move, { from: "e2", to: "e4" });
    expect(lastErrorCode(duel)).toBe("STALE_ACTION");
    // a spectating host's seat-only move is just as late
    const sat = createRoomHarness("SAT");
    const h2 = joinRoom(sat, "host");
    joinRoom(sat, "b");
    joinRoom(sat, "c");
    sat.core.handleMessage(h2.playerId, { type: "room:selectGame", gameId: "chess" });
    sat.core.handleMessage(h2.playerId, { type: "room:sitOut", sitOut: true });
    sat.core.handleMessage(h2.playerId, { type: "room:startGame" });
    expect(sat.core.toState().spectators?.[h2.playerId]).toBeDefined();
    sat.clear();
    sendAction(sat, h2.playerId, CHESS_ACTIONS.resign);
    expect(lastErrorCode(sat)).toBe("STALE_ACTION");
    expect(sat.core.toState().phase).toBe("game");
  });

  it('"module": chess resigns (the other side wins), sudoku gives up and watches', () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    const b = joinRoom(h, "b");
    startRoomGame(h, host.playerId, "chess");
    h.core.handleMessage(b.playerId, { type: "room:forfeit", clientActionId: "resign" });
    const state = h.core.toState();
    expect(state.phase).toBe("results");
    expect((state.activeGame!.publicState as ChessPublicState).result).toMatchObject({ reason: "resign" });
    expect(state.activeGame?.result?.winnerPlayerIds).toEqual([host.playerId]);

    const race = createRoomHarness("RACE");
    const r1 = joinRoom(race, "r1");
    const r2 = joinRoom(race, "r2");
    startRoomGame(race, r1.playerId, "sudoku", { difficulty: "easy" });
    race.core.handleMessage(r2.playerId, { type: "room:forfeit" });
    expect(race.core.toState().players[r2.playerId]).toBeDefined(); // still seated
    expect(race.core.getPrivateStateFor(r2.playerId)).toHaveProperty("watch.boards");
  });

  it("the floor applies: a two-seat allout forfeit ends the game for the one who stayed", () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    const guest = joinRoom(h, "guest");
    startRoomGame(h, host.playerId, "allout");
    sendAction(h, host.playerId, "allout:configure", { totalRounds: 3, bankruptcyOn: false, bankruptcyLimit: 15, turnSeconds: 0 });
    h.core.handleMessage(guest.playerId, { type: "room:forfeit" });
    // the round closes on the one hand left (it scores), then the floor ends the game:
    // results, the one who stayed first, the forfeiter last and flagged
    const state = h.core.toState();
    expect(state.phase).toBe("results");
    expect(state.activeGame?.result?.ranking).toEqual([
      expect.objectContaining({ playerId: host.playerId, rank: 1 }),
      { playerId: guest.playerId, rank: 2, forfeited: true },
    ]);
    expect(state.activeGame?.result?.winnerPlayerIds).toEqual([host.playerId]);
  });
});

describe("S10 seat reclaim", () => {
  const resumeAway = () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    const owner = joinRoom(h, "mina");
    h.core.markReconnecting(owner.playerId);
    const thief = joinRoom(h, "mina", { resume: true });
    return { h, host, owner, thief };
  };

  it("the pushed-out token reclaims with reclaim: true; plain reconnect still says SEAT_TAKEN_OVER", () => {
    const { h, owner, thief } = resumeAway();
    expect(thief.playerId).toBe(owner.playerId);
    expect(h.core.reconnect({ reconnectToken: owner.reconnectToken })).toMatchObject({ ok: false, code: "SEAT_TAKEN_OVER" });
    h.clear();
    const back = h.core.reconnect({ reconnectToken: owner.reconnectToken, reclaim: true });
    expect(back).toMatchObject({ ok: true, result: { playerId: owner.playerId, reconnectToken: owner.reconnectToken } });
    expect(h.dropped).toEqual([{ playerId: owner.playerId, reason: "taken_over" }]); // the resumer's socket
    expect(h.notices).toContainEqual({ kind: "seat_reclaimed", playerId: owner.playerId, nickname: "mina" });
    // the resumer is out for good — and can never reclaim from the earlier owner
    expect(h.core.reconnect({ reconnectToken: thief.reconnectToken })).toMatchObject({ code: "SEAT_TAKEN_OVER" });
    expect(h.core.reconnect({ reconnectToken: thief.reconnectToken, reclaim: true })).toMatchObject({ code: "SEAT_TAKEN_OVER" });
    // and the owner's token is the live one again
    expect(h.core.reconnect({ reconnectToken: owner.reconnectToken })).toMatchObject({ ok: true });
  });

  it("F1 owner A → thief B → owner's new phone C: B can never reclaim, C keeps the seat; A still can", () => {
    const h = createRoomHarness();
    joinRoom(h, "host");
    const a = joinRoom(h, "mina");
    h.core.markReconnecting(a.playerId); // owner's laptop drops
    const b = joinRoom(h, "mina", { resume: true }); // thief takes the seat by name
    h.core.markReconnecting(a.playerId); // thief closes the tab
    const c = joinRoom(h, "mina", { resume: true }); // owner resumes on a new phone
    h.clear();
    expect(h.core.reconnect({ reconnectToken: b.reconnectToken, reclaim: true })).toMatchObject({ ok: false, code: "SEAT_TAKEN_OVER" });
    expect(h.dropped).toEqual([]); // C was not pushed out
    expect(h.notices).toEqual([]);
    expect(h.core.reconnect({ reconnectToken: c.reconnectToken })).toMatchObject({ ok: true }); // C still holds it
    // the original token reclaims from anyone, and then every later token is dead
    expect(h.core.reconnect({ reconnectToken: a.reconnectToken, reclaim: true })).toMatchObject({ ok: true });
    expect(h.core.reconnect({ reconnectToken: c.reconnectToken, reclaim: true })).toMatchObject({ code: "SEAT_TAKEN_OVER" });
    expect(h.core.reconnect({ reconnectToken: b.reconnectToken, reclaim: true })).toMatchObject({ code: "SEAT_TAKEN_OVER" });
  });

  it("laptop → phone by name keeps working; a reclaim token dies with the member", () => {
    const { h, host, owner } = resumeAway();
    h.core.handleMessage(host.playerId, { type: "room:kickPlayer", playerId: owner.playerId });
    expect(h.core.reconnect({ reconnectToken: owner.reconnectToken, reclaim: true }).ok).toBe(false);
  });
});

describe("B4 member cap", () => {
  it(`takes at most ${MAX_ROOM_MEMBERS} members; a resume still gets in`, () => {
    const h = createRoomHarness();
    const first = joinRoom(h, "m0");
    for (let i = 1; i < MAX_ROOM_MEMBERS; i += 1) joinRoom(h, `m${i}`);
    expect(h.core.join({ nickname: "one-too-many" })).toMatchObject({ ok: false, code: "ROOM_FULL" });
    h.core.markReconnecting(first.playerId);
    expect(h.core.join({ nickname: "m0", resume: true })).toMatchObject({ ok: true });
  });
});

describe("D1 a spectator starts the game with no secret", () => {
  it("whoever watches the new game is sent a null private state at its start", () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    const b = joinRoom(h, "b");
    const c = joinRoom(h, "c");
    h.core.handleMessage(host.playerId, { type: "room:sitOut", sitOut: true, playerId: c.playerId });
    h.clear();
    startRoomGame(h, host.playerId, "chess");
    expect(h.core.toState().spectators?.[c.playerId]).toBeDefined();
    expect(h.privates).toContainEqual({ playerId: c.playerId, state: null });
    expect(h.privates.filter((entry) => entry.playerId === b.playerId).every((entry) => entry.state !== null)).toBe(true);
  });
});

describe("D3 a two-seat rematch keeps the table", () => {
  it("B vs C (host sat out) is B vs C again after [한 판 더]; tableIds says so", () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    const b = joinRoom(h, "b");
    const c = joinRoom(h, "c");
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "chess" });
    h.core.handleMessage(host.playerId, { type: "room:sitOut", sitOut: true });
    expect(h.core.toState().tableIds).toEqual([b.playerId, c.playerId]);
    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    sendAction(h, b.playerId, CHESS_ACTIONS.resign);
    sendAction(h, c.playerId, CHESS_ACTIONS.resign);
    expect(h.core.toState().phase).toBe("results");
    expect(h.core.toState().players[host.playerId]?.sittingOut).toBe(false); // released as before
    expect(h.core.toState().tableIds?.sort()).toEqual([b.playerId, c.playerId].sort());
    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    expect(h.core.toState().activeGame?.playerIds?.sort()).toEqual([b.playerId, c.playerId].sort());
  });

  it("F3 tableIds is only published for two-seat games", () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    joinRoom(h, "b");
    joinRoom(h, "c");
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "dice" });
    expect(h.core.toState().tableIds).toBeNull();
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "gomoku" });
    expect(h.core.toState().tableIds).toHaveLength(2);
    h.core.handleMessage(host.playerId, { type: "room:startGame" });
    expect(h.core.toState().tableIds).toBeNull(); // and never during a game
  });
});

describe("G3 a hidden game cannot be reached by a crafted message", () => {
  it("rummikub (coming_soon) is refused by selectGame", () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    joinRoom(h, "b");
    h.core.handleMessage(host.playerId, { type: "room:selectGame", gameId: "rummikub" });
    expect(lastErrorCode(h)).toBe("GAME_NOT_FOUND");
    expect(h.core.toState().selectedGameId).not.toBe("rummikub");
  });
});

describe("G5 a results-screen kick keeps the row", () => {
  it("the kicked player's name and face stay with their ranking row", () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    const b = joinRoom(h, "b");
    startRoomGame(h, host.playerId, "dice");
    sendAction(h, host.playerId, DICE_ACTIONS.configure, { totalRounds: 1 });
    sendAction(h, host.playerId, DICE_ACTIONS.roll);
    sendAction(h, b.playerId, DICE_ACTIONS.roll);
    sendAction(h, host.playerId, DICE_ACTIONS.nextRound);
    expect(h.core.toState().phase).toBe("results");
    const avatar = h.core.toState().players[b.playerId]!.avatarKey;
    h.core.handleMessage(host.playerId, { type: "room:kickPlayer", playerId: b.playerId });
    const state = h.core.toState();
    expect(state.activeGame?.result?.ranking.map((entry) => entry.playerId)).toContain(b.playerId);
    expect(state.activeGame?.departed?.[b.playerId]).toEqual({ nickname: "b", avatarKey: avatar });
  });
});

describe("S7 output path", () => {
  it("builds the game's public state once per accepted action (was twice)", () => {
    const h = createRoomHarness();
    const host = joinRoom(h, "host");
    joinRoom(h, "b");
    startRoomGame(h, host.playerId, "dice");
    sendAction(h, host.playerId, DICE_ACTIONS.configure, { totalRounds: 3 });
    const spy = vi.spyOn(DiceModule.prototype, "getPublicState");
    sendAction(h, host.playerId, DICE_ACTIONS.roll);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockClear();
    h.core.toState();
    expect(spy).not.toHaveBeenCalled();
    expect((h.core.toState().activeGame!.publicState as DicePublicState).players.some((p) => p.roll)).toBe(true);
  });

  it("race watch states are coalesced to one per watcher per tick, the latest, and dropped at game end (W3)", () => {
    const h = createRoomHarness();
    const a = joinRoom(h, "a");
    const b = joinRoom(h, "b");
    startRoomGame(h, a.playerId, "loop", { size: 5, difficulty: "normal", finish: "all" });
    const spectators = Array.from({ length: 4 }, (_, i) => joinRoom(h, `s${i}`).playerId);
    sendAction(h, a.playerId, "loop:giveUp"); // a watches
    h.clear();
    for (let i = 0; i < 10; i += 1) sendAction(h, b.playerId, "loop:set", { changes: [{ e: i, v: 1 }] });
    // the actor hears about each stroke; nobody else yet
    expect(h.privates.every((entry) => entry.playerId === b.playerId)).toBe(true);
    expect(h.privates).toHaveLength(10);
    h.privates.length = 0;
    h.core.tick();
    const to = h.privates.map((entry) => entry.playerId).sort();
    expect(to).toEqual([a.playerId, ...spectators].sort()); // one each
    const latest = h.privates.find((entry) => entry.playerId === spectators[0])!.state as { watch: { boards: Record<string, unknown> } };
    expect(JSON.stringify(latest.watch.boards[b.playerId])).toBeDefined();
    h.privates.length = 0;
    h.core.tick();
    expect(h.privates).toHaveLength(0); // nothing new → nothing sent

    // a stroke, then the game ends before the tick: the pending flush is dropped
    sendAction(h, b.playerId, "loop:set", { changes: [{ e: 20, v: 1 }] });
    sendAction(h, b.playerId, "loop:giveUp"); // everyone done → results
    expect(h.core.toState().phase).toBe("results");
    h.privates.length = 0;
    h.core.tick();
    expect(h.privates).toHaveLength(0);
  });
});

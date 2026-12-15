import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GOMOKU_ACTIONS,
  GOMOKU_CLAIM_AFTER_MS,
  GOMOKU_SIZE,
  type GomokuOptions,
  type GomokuPublicState,
  type PublicPlayerState,
} from "@oneshot/shared";
import { GomokuModule } from "../src/games/gomoku/GomokuModule";

const makePlayers = (count: number): PublicPlayerState[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `player-${i + 1}`,
    nickname: `P${i + 1}`,
    avatarKey: `shot-${i + 1}`,
    themeId: i % 2 === 0 ? "cyber" : "cozy",
    seatIndex: i,
    isHost: i === 0,
    connectionStatus: "online" as const,
    joinedAt: i,
    lastSeenAt: i,
  }));

const act = (m: GomokuModule, playerId: string, type: string, payload?: unknown) =>
  m.handleAction({ playerId, action: { type, payload, clientActionId: "t" }, isHost: playerId === "player-1" });

// host = black (B), guest = white (W) unless overridden
const B = "player-1";
const W = "player-2";

const start = (options: Partial<GomokuOptions> = {}, count = 2, seed = "seed") => {
  const m = new GomokuModule();
  m.start({
    players: makePlayers(count),
    options: { rule: "renju", turnSeconds: 0, black: "host", ...options },
    randomSeed: seed,
  });
  return m;
};

const pub = (m: GomokuModule): GomokuPublicState => m.getPublicState();
const place = (m: GomokuModule, id: string, x: number, y: number) => act(m, id, GOMOKU_ACTIONS.place, { x, y });

/** Alternate black/white over the given points; every move must succeed. */
const play = (m: GomokuModule, points: Array<[number, number]>) => {
  points.forEach(([x, y], i) => {
    const r = place(m, i % 2 === 0 ? B : W, x, y);
    expect(r.ok, `move ${i + 1} (${x},${y})`).toBe(true);
  });
};

afterEach(() => {
  vi.useRealTimers();
});

describe("GomokuModule — setup", () => {
  it("seats host/guest by option and treats everyone else as a spectator", () => {
    const hostBlack = start({ black: "host" }, 3);
    expect(pub(hostBlack).blackId).toBe(B);
    expect(pub(hostBlack).whiteId).toBe(W);
    expect(hostBlack.getStateFor(B)).toEqual({ color: "black" });
    expect(hostBlack.getStateFor(W)).toEqual({ color: "white" });
    expect(hostBlack.getStateFor("player-3")).toEqual({ color: null });

    const guestBlack = start({ black: "guest" });
    expect(pub(guestBlack).blackId).toBe(W);
    expect(pub(guestBlack).whiteId).toBe(B);
  });

  it("random colour is seed-deterministic and reaches both outcomes", () => {
    const blackOf = (seed: string) => pub(start({ black: "random" }, 2, seed)).blackId;
    expect(blackOf("abc")).toBe(blackOf("abc"));
    const seen = new Set(Array.from({ length: 40 }, (_, i) => blackOf(`seed-${i}`)));
    expect(seen).toEqual(new Set([B, W]));
  });

  it("falls back to defaults on junk options", () => {
    const m = new GomokuModule();
    m.start({
      players: makePlayers(2),
      options: { rule: "nope", turnSeconds: 7, black: 3 } as unknown as GomokuOptions,
      randomSeed: "s",
    });
    const s = pub(m);
    expect(s.rule).toBe("renju");
    expect(s.turnSeconds).toBe(0);
    expect(s.turnDeadline).toBeNull();
    expect(s.boardSize).toBe(GOMOKU_SIZE);
    expect(s.board).toHaveLength(GOMOKU_SIZE * GOMOKU_SIZE);
    expect(s.turn).toBe("black");
    expect(s.phase).toBe("play");
  });
});

describe("GomokuModule — placing", () => {
  it("validates turn, seat and coordinates on the server", () => {
    const m = start({}, 3);
    expect(place(m, W, 7, 7)).toMatchObject({ ok: false, code: "NOT_YOUR_TURN" });
    expect(place(m, "player-3", 7, 7)).toMatchObject({ ok: false, code: "INVALID_ACTION" });
    expect(place(m, B, 15, 0)).toMatchObject({ ok: false, code: "INVALID_ACTION" });
    expect(place(m, B, 1.5, 2)).toMatchObject({ ok: false, code: "INVALID_ACTION" });
    expect(act(m, B, GOMOKU_ACTIONS.place, { x: "7", y: 7 })).toMatchObject({ ok: false });
    expect(act(m, B, GOMOKU_ACTIONS.place, null)).toMatchObject({ ok: false });
    expect(act(m, B, "gomoku:nope")).toMatchObject({ ok: false, code: "INVALID_ACTION" });
    expect(pub(m).moves).toHaveLength(0);

    expect(place(m, B, 7, 7).ok).toBe(true);
    expect(place(m, W, 7, 7)).toMatchObject({ ok: false, code: "INVALID_ACTION" }); // occupied
    const s = pub(m);
    expect(s.moves).toEqual([{ n: 1, x: 7, y: 7, color: "black" }]);
    expect(s.lastMove).toEqual({ n: 1, x: 7, y: 7, color: "black" });
    expect(s.turn).toBe("white");
    expect(s.turnPlayerId).toBe(W);
    expect(s.turnNumber).toBe(2);
  });

  it("black wins with five: result, winning line and ranking", () => {
    const m = start();
    play(m, [
      [3, 7], [3, 8],
      [4, 7], [4, 8],
      [5, 7], [5, 8],
      [6, 7], [6, 8],
      [7, 7],
    ]);
    const s = pub(m);
    expect(s.phase).toBe("ended");
    expect(s.result).toEqual({ winner: "black", reason: "five" });
    expect(s.winLine).toEqual([3, 4, 5, 6, 7].map((x) => ({ x, y: 7 })));
    expect(s.turnPlayerId).toBeNull();
    expect(m.isOver()).toMatchObject({
      winnerPlayerIds: [B],
      ranking: [
        { playerId: B, rank: 1 },
        { playerId: W, rank: 2 },
      ],
    });
    // QA#17: an input that crosses the end of the game is stale, not an error toast
    expect(place(m, W, 0, 0)).toMatchObject({ ok: false, code: "STALE_ACTION" });
  });

  it("renju: publishes forbidden points on black's turn and rejects them", () => {
    const m = start({ rule: "renju" });
    play(m, [
      [5, 7], [0, 0],
      [6, 7], [0, 2],
      [7, 5], [0, 4],
      [7, 6],
    ]);
    expect(pub(m).forbidden).toEqual([]); // white to move
    expect(place(m, W, 0, 6).ok).toBe(true);
    expect(pub(m).forbidden).toEqual([{ x: 7, y: 7 }]);
    const before = pub(m);
    expect(place(m, B, 7, 7)).toMatchObject({ ok: false, code: "INVALID_ACTION" });
    expect(pub(m)).toEqual(before); // rejected move changes nothing
    expect(place(m, B, 8, 8).ok).toBe(true);
  });

  it("standard/freestyle: the same point is playable and nothing is published", () => {
    for (const rule of ["standard", "freestyle"] as const) {
      const m = start({ rule });
      play(m, [
        [5, 7], [0, 0],
        [6, 7], [0, 2],
        [7, 5], [0, 4],
        [7, 6], [0, 6],
      ]);
      expect(pub(m).forbidden).toEqual([]);
      expect(place(m, B, 7, 7).ok).toBe(true);
    }
  });

  it("renju: white wins with an overline", () => {
    const m = start({ rule: "renju" });
    play(m, [
      [0, 0], [3, 7],
      [2, 0], [4, 7],
      [4, 0], [5, 7],
      [6, 0], [7, 7],
      [8, 0], [8, 7],
      [10, 0], [6, 7],
    ]);
    expect(pub(m).result).toEqual({ winner: "white", reason: "five" });
    expect(pub(m).winLine).toHaveLength(6);
    expect(m.isOver()?.winnerPlayerIds).toEqual([W]);
  });

  it("a full board is a draw", () => {
    const m = start({ rule: "freestyle" });
    // XXOOXXOO… rows shifted every row: no line of five anywhere.
    const black: Array<[number, number]> = [];
    const white: Array<[number, number]> = [];
    for (let y = 0; y < GOMOKU_SIZE; y += 1) {
      for (let x = 0; x < GOMOKU_SIZE; x += 1) {
        ((Math.floor(x / 2) + y) % 2 === 0 ? black : white).push([x, y]);
      }
    }
    expect(black.length).toBe(white.length + 1);
    for (let i = 0; i < black.length; i += 1) {
      expect(place(m, B, ...black[i]!).ok).toBe(true);
      if (white[i]) expect(place(m, W, ...white[i]!).ok).toBe(true);
    }
    expect(pub(m).result).toEqual({ winner: null, reason: "board-full" });
    expect(m.isOver()).toMatchObject({ winnerPlayerIds: [] });
    expect(m.isOver()?.ranking.map((r) => r.rank)).toEqual([1, 1]);
  });

  it("resigning hands the win to the opponent", () => {
    const m = start();
    expect(act(m, "player-3", GOMOKU_ACTIONS.resign).ok).toBe(false);
    expect(act(m, W, GOMOKU_ACTIONS.resign).ok).toBe(true);
    expect(pub(m).result).toEqual({ winner: "black", reason: "resign" });
  });
});

describe("GomokuModule — takeback", () => {
  it("needs a stone to take back and cannot be self-accepted", () => {
    const m = start();
    expect(act(m, B, GOMOKU_ACTIONS.requestTakeback).ok).toBe(false);
    expect(act(m, B, GOMOKU_ACTIONS.acceptTakeback).ok).toBe(false);
    play(m, [[7, 7]]);
    expect(act(m, W, GOMOKU_ACTIONS.requestTakeback).ok).toBe(false); // white has no stone yet
    expect(act(m, B, GOMOKU_ACTIONS.requestTakeback).ok).toBe(true);
    expect(pub(m).takebackRequest).toEqual({ from: "black" });
    expect(act(m, B, GOMOKU_ACTIONS.requestTakeback).ok).toBe(false); // duplicate
    expect(act(m, B, GOMOKU_ACTIONS.acceptTakeback).ok).toBe(false); // own request
    expect(act(m, "player-3", GOMOKU_ACTIONS.acceptTakeback).ok).toBe(false);
  });

  it("undoes one stone when the opponent has not replied yet", () => {
    const m = start();
    play(m, [[7, 7], [8, 8], [7, 8]]);
    act(m, B, GOMOKU_ACTIONS.requestTakeback);
    const turnNumber = pub(m).turnNumber;
    expect(act(m, W, GOMOKU_ACTIONS.acceptTakeback).ok).toBe(true);
    const s = pub(m);
    expect(s.moves.map((mv) => mv.n)).toEqual([1, 2]);
    expect(s.board.filter((c) => c !== 0)).toHaveLength(2);
    expect(s.lastMove).toEqual({ n: 2, x: 8, y: 8, color: "white" });
    expect(s.turn).toBe("black");
    expect(s.takebackRequest).toBeNull();
    expect(s.turnNumber).toBeGreaterThan(turnNumber);
    expect(place(m, B, 7, 8).ok).toBe(true); // the point is free again
  });

  it("undoes two stones when the opponent already replied", () => {
    const m = start();
    play(m, [[7, 7], [8, 8], [7, 8], [8, 9]]);
    act(m, B, GOMOKU_ACTIONS.requestTakeback);
    expect(act(m, W, GOMOKU_ACTIONS.acceptTakeback).ok).toBe(true);
    const s = pub(m);
    expect(s.moves).toHaveLength(2);
    expect(s.turn).toBe("black");
    expect(s.turnPlayerId).toBe(B);
  });

  it("recomputes forbidden points after a takeback", () => {
    const m = start({ rule: "renju" });
    play(m, [
      [5, 7], [0, 0],
      [6, 7], [0, 2],
      [7, 5], [0, 4],
      [7, 6], [0, 6],
      [10, 10],
    ]);
    act(m, B, GOMOKU_ACTIONS.requestTakeback);
    act(m, W, GOMOKU_ACTIONS.acceptTakeback);
    expect(pub(m).turn).toBe("black");
    expect(pub(m).forbidden).toEqual([{ x: 7, y: 7 }]);
  });

  it("can be declined, withdrawn, or dropped by simply playing on", () => {
    const m = start();
    play(m, [[7, 7]]);
    act(m, B, GOMOKU_ACTIONS.requestTakeback);
    expect(act(m, W, GOMOKU_ACTIONS.declineTakeback).ok).toBe(true);
    expect(pub(m).takebackRequest).toBeNull();
    expect(act(m, W, GOMOKU_ACTIONS.declineTakeback).ok).toBe(false);

    // one request per position (QA#24): each further request needs a new stone
    expect(place(m, W, 8, 8).ok).toBe(true);
    expect(act(m, B, GOMOKU_ACTIONS.requestTakeback).ok).toBe(true);
    expect(act(m, B, GOMOKU_ACTIONS.declineTakeback).ok).toBe(true); // withdraw
    expect(place(m, B, 9, 9).ok).toBe(true);
    expect(act(m, B, GOMOKU_ACTIONS.requestTakeback).ok).toBe(true);
    expect(place(m, W, 10, 10).ok).toBe(true); // playing on drops it
    expect(pub(m).takebackRequest).toBeNull();
    expect(pub(m).moves).toHaveLength(4);
  });
});

describe("GomokuModule — draw offers", () => {
  it("accepting ends the game as a draw", () => {
    const m = start();
    expect(act(m, B, GOMOKU_ACTIONS.acceptDraw).ok).toBe(false);
    expect(act(m, B, GOMOKU_ACTIONS.offerDraw).ok).toBe(true);
    expect(pub(m).drawOffer).toEqual({ from: "black" });
    expect(act(m, W, GOMOKU_ACTIONS.offerDraw).ok).toBe(false);
    expect(act(m, B, GOMOKU_ACTIONS.acceptDraw).ok).toBe(false); // own offer
    expect(act(m, "player-3", GOMOKU_ACTIONS.acceptDraw).ok).toBe(false);
    expect(act(m, W, GOMOKU_ACTIONS.acceptDraw).ok).toBe(true);
    expect(pub(m).result).toEqual({ winner: null, reason: "draw-agreed" });
    expect(pub(m).drawOffer).toBeNull();
  });

  it("can be declined, or dropped by playing on", () => {
    const m = start();
    act(m, W, GOMOKU_ACTIONS.offerDraw);
    expect(act(m, B, GOMOKU_ACTIONS.declineDraw).ok).toBe(true);
    expect(pub(m).drawOffer).toBeNull();
    act(m, W, GOMOKU_ACTIONS.offerDraw);
    expect(place(m, B, 7, 7).ok).toBe(true);
    expect(pub(m).drawOffer).toBeNull();
    expect(pub(m).result).toBeNull();
  });
});

describe("GomokuModule — move clock", () => {
  it("has no deadline and ignores timeouts when unlimited", () => {
    const m = start({ turnSeconds: 0 });
    expect(pub(m).turnDeadline).toBeNull();
    // D4: a no-op report is STALE_ACTION (no broadcast, no actionSeq bump)
    expect(act(m, W, GOMOKU_ACTIONS.timeout, { turnNumber: 1 })).toMatchObject({ ok: false, code: "STALE_ACTION" });
    expect(pub(m).result).toBeNull();
  });

  it("ignores early and stale timeouts, then the side to move loses", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const m = start({ turnSeconds: 15 });
    expect(pub(m).turnDeadline).toBe(1_015_000);
    expect(place(m, B, 7, 7).ok).toBe(true);

    vi.setSystemTime(1_010_000);
    expect(act(m, B, GOMOKU_ACTIONS.timeout, { turnNumber: 2 })).toMatchObject({ code: "STALE_ACTION" }); // too early
    expect(pub(m).result).toBeNull();

    vi.setSystemTime(1_016_000); // past white's 15s
    expect(act(m, B, GOMOKU_ACTIONS.timeout, { turnNumber: 1 })).toMatchObject({ code: "STALE_ACTION" }); // stale turn
    expect(act(m, B, GOMOKU_ACTIONS.timeout, {})).toMatchObject({ code: "STALE_ACTION" }); // junk payload
    expect(pub(m).result).toBeNull();
    // any client — even a spectator — may report it
    expect(act(m, "player-3", GOMOKU_ACTIONS.timeout, { turnNumber: 2 }).ok).toBe(true);
    expect(pub(m).result).toEqual({ winner: "black", reason: "timeout" });
    expect(pub(m).turnDeadline).toBeNull();
    expect(act(m, W, GOMOKU_ACTIONS.timeout, { turnNumber: 2 })).toMatchObject({ code: "STALE_ACTION" }); // already over
  });

  it("a move restarts the clock", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const m = start({ turnSeconds: 30 });
    vi.setSystemTime(1_020_000);
    place(m, B, 7, 7);
    expect(pub(m).turnDeadline).toBe(1_050_000);
  });

  it("a late move ends the game instead of being played (and returns ok so the room settles)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const m = start({ turnSeconds: 15 });
    vi.setSystemTime(1_020_000);
    expect(place(m, B, 7, 7).ok).toBe(true);
    const s = pub(m);
    expect(s.moves).toHaveLength(0);
    expect(s.result).toEqual({ winner: "white", reason: "timeout" });
    expect(m.isOver()?.winnerPlayerIds).toEqual([W]);
  });
});

describe("GomokuModule — disconnects and kicks", () => {
  it("lets the opponent claim the win only after a 60s disconnect", () => {
    vi.useFakeTimers();
    vi.setSystemTime(2_000_000);
    const m = start({ turnSeconds: 0 });
    expect(act(m, B, GOMOKU_ACTIONS.claimWin).ok).toBe(false); // opponent is online

    m.onPlayerLeave(W);
    expect(pub(m).disconnectedSince).toEqual({ black: null, white: 2_000_000 });
    vi.setSystemTime(2_000_000 + GOMOKU_CLAIM_AFTER_MS - 1);
    expect(act(m, B, GOMOKU_ACTIONS.claimWin).ok).toBe(false);
    expect(act(m, W, GOMOKU_ACTIONS.claimWin).ok).toBe(false); // the absent side cannot claim
    expect(act(m, "player-3", GOMOKU_ACTIONS.claimWin).ok).toBe(false);

    vi.setSystemTime(2_000_000 + GOMOKU_CLAIM_AFTER_MS);
    expect(act(m, B, GOMOKU_ACTIONS.claimWin).ok).toBe(true);
    expect(pub(m).result).toEqual({ winner: "black", reason: "abandoned" });
  });

  it("returning resets the disconnect clock", () => {
    vi.useFakeTimers();
    vi.setSystemTime(2_000_000);
    const m = start();
    m.onPlayerLeave(W);
    vi.setSystemTime(2_050_000);
    m.onPlayerReturn(W);
    expect(pub(m).disconnectedSince.white).toBeNull();
    m.onPlayerLeave(W);
    vi.setSystemTime(2_100_000); // 50s into the second absence
    expect(act(m, B, GOMOKU_ACTIONS.claimWin).ok).toBe(false);
    expect(pub(m).result).toBeNull();
  });

  it("the game keeps going while a player is briefly away", () => {
    const m = start();
    m.onPlayerLeave(W);
    expect(place(m, B, 7, 7).ok).toBe(true);
    m.onPlayerReturn(W);
    expect(place(m, W, 8, 8).ok).toBe(true);
  });

  it("kicking a player ends the game for the other, leaving no ghost", () => {
    const m = start({ turnSeconds: 30 });
    play(m, [[7, 7], [8, 8]]);
    act(m, B, GOMOKU_ACTIONS.requestTakeback);
    act(m, B, GOMOKU_ACTIONS.offerDraw);

    m.onPlayerRemoved(B); // black is to move AND holds both pending offers
    const s = pub(m);
    expect(s.result).toEqual({ winner: "white", reason: "kicked" });
    expect(s.phase).toBe("ended");
    expect(JSON.stringify(s)).not.toContain(B);
    expect(s.blackId).toBeNull();
    expect(s.turnPlayerId).toBeNull();
    expect(s.takebackRequest).toBeNull();
    expect(s.drawOffer).toBeNull();
    expect(s.turnDeadline).toBeNull();
    expect(m.getStateFor(B)).toEqual({ color: null });
    expect(m.isOver()).toMatchObject({ winnerPlayerIds: [W], ranking: [{ playerId: W, rank: 1 }] });
  });

  it("kicking the player who is NOT to move also ends it", () => {
    const m = start();
    m.onPlayerRemoved(W);
    expect(pub(m).result).toEqual({ winner: "black", reason: "kicked" });
    expect(m.isOver()?.winnerPlayerIds).toEqual([B]);
  });

  it("kicking a spectator changes nothing", () => {
    const m = start({}, 3);
    play(m, [[7, 7]]);
    const before = pub(m);
    m.onPlayerRemoved("player-3");
    m.onPlayerLeave("player-3");
    m.onPlayerReturn("player-3");
    expect(pub(m)).toEqual(before);
    expect(m.isOver()).toBeNull();
  });

  it("a kick after the game ended keeps the result but drops the id", () => {
    const m = start();
    act(m, W, GOMOKU_ACTIONS.resign);
    m.onPlayerRemoved(W);
    expect(pub(m).result).toEqual({ winner: "black", reason: "resign" });
    expect(JSON.stringify(m.isOver())).not.toContain(W);
    expect(m.isOver()?.winnerPlayerIds).toEqual([B]);
  });
});

describe("GomokuModule — QA#24 one draw offer / takeback request per move", () => {
  it("a declined draw offer cannot be repeated until a stone is placed", () => {
    const m = start();
    play(m, [[7, 7]]);
    expect(act(m, B, GOMOKU_ACTIONS.offerDraw).ok).toBe(true);
    expect(act(m, W, GOMOKU_ACTIONS.declineDraw).ok).toBe(true);
    for (let i = 0; i < 5; i += 1) {
      expect(act(m, B, GOMOKU_ACTIONS.offerDraw)).toMatchObject({ ok: false, code: "INVALID_ACTION" });
      expect(pub(m).drawOffer).toBeNull();
    }
    // the other side still has its own offer for this position
    expect(act(m, W, GOMOKU_ACTIONS.offerDraw).ok).toBe(true);
    expect(act(m, B, GOMOKU_ACTIONS.declineDraw).ok).toBe(true);
    expect(place(m, W, 8, 8).ok).toBe(true);
    expect(act(m, B, GOMOKU_ACTIONS.offerDraw).ok).toBe(true);
  });

  it("a declined takeback request cannot be repeated until a stone is placed", () => {
    const m = start();
    play(m, [[7, 7]]);
    expect(act(m, B, GOMOKU_ACTIONS.requestTakeback).ok).toBe(true);
    expect(act(m, W, GOMOKU_ACTIONS.declineTakeback).ok).toBe(true);
    // the lock is public, so the button can say why before it is pressed
    expect(pub(m).asked).toEqual({ takeback: ["black"], draw: [] });
    for (let i = 0; i < 5; i += 1) {
      expect(act(m, B, GOMOKU_ACTIONS.requestTakeback)).toMatchObject({ ok: false, code: "INVALID_ACTION" });
      expect(pub(m).takebackRequest).toBeNull();
    }
    expect(place(m, W, 8, 8).ok).toBe(true);
    expect(pub(m).asked).toEqual({ takeback: [], draw: [] });
    expect(act(m, B, GOMOKU_ACTIONS.requestTakeback).ok).toBe(true);
  });
});

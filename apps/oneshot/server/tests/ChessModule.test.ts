import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CHESS_ACTIONS,
  CHESS_CLAIM_AFTER_MS,
  CHESS_START_FEN,
  chessMoveFromSan,
  defaultChessOptions,
  gameCatalog,
  legalChessMoves,
  parseChessFen,
  type ChessColor,
  type ChessOptions,
  type ChessPosition,
  type PublicPlayerState,
} from "@oneshot/shared";
import { ChessModule } from "../src/games/chess/ChessModule";
import { getGameModule } from "../src/games/registry";

// ------------------------------- helpers -------------------------------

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

const W = "player-1";
const B = "player-2";
const SPECTATOR = "player-3";

const act = (module: ChessModule, playerId: string, type: string, payload?: unknown) =>
  module.handleAction({ playerId, action: { type, payload, clientActionId: "t" }, isHost: playerId === W });

/** Start with player-1 as white unless told otherwise. */
const start = (options: Partial<ChessOptions> = {}, count = 2, seed = "seed") => {
  const module = new ChessModule();
  module.start({
    players: makePlayers(count),
    options: { ...defaultChessOptions, whitePlayerId: W, ...options },
    randomSeed: seed,
  });
  return module;
};

const idOf = (module: ChessModule, color: ChessColor) => module.getPublicState().players[color]!;

/** Play one SAN move for whoever is to move. */
const san = (module: ChessModule, move: string) => {
  const pub = module.getPublicState();
  const found = chessMoveFromSan(parseChessFen(pub.fen), move);
  if (!found) throw new Error(`illegal SAN ${move} at ${pub.fen}`);
  const result = act(module, idOf(module, pub.turn), CHESS_ACTIONS.move, {
    from: found.from,
    to: found.to,
    ...(found.promotion ? { promotion: found.promotion } : {}),
  });
  if (!result.ok) throw new Error(`${move} rejected: ${result.message}`);
};

const line = (module: ChessModule, moves: string) => moves.split(/\s+/).filter(Boolean).forEach((m) => san(module, m));

/** Drop the module straight into a position (test-only back door). */
const setPosition = (module: ChessModule, fen: string) => {
  (module as unknown as { positions: ChessPosition[] }).positions = [parseChessFen(fen)];
};

const T0 = 1_700_000_000_000;
const clockAt = (ms: number) => vi.setSystemTime(T0 + ms);

afterEach(() => {
  vi.useRealTimers();
});

// ------------------------------- wiring -------------------------------

describe("chess wiring", () => {
  it("is registered and in the catalog as a 2-player available game", () => {
    expect(getGameModule("chess")).toBeInstanceOf(ChessModule);
    const item = gameCatalog.find((g) => g.id === "chess");
    expect(item).toMatchObject({ minPlayers: 2, maxPlayers: 2, complexity: 3, status: "available" });
    expect(item?.defaultOptions).toEqual(defaultChessOptions);
  });

  it("refuses to start with one player", () => {
    expect(() =>
      new ChessModule().start({ players: makePlayers(1), options: defaultChessOptions, randomSeed: "s" }),
    ).toThrow();
  });
});

// ------------------------------- seating -------------------------------

describe("chess seating", () => {
  it("random colours come from the seed and cover both outcomes", () => {
    const whites = new Set<string>();
    for (let i = 0; i < 40; i += 1) {
      const module = new ChessModule();
      module.start({ players: makePlayers(2), options: defaultChessOptions, randomSeed: `seed-${i}` });
      const { players } = module.getPublicState();
      expect([players.w, players.b].sort()).toEqual([W, B]);
      whites.add(players.w!);
      // same seed → same colours
      const again = new ChessModule();
      again.start({ players: makePlayers(2), options: defaultChessOptions, randomSeed: `seed-${i}` });
      expect(again.getPublicState().players).toEqual(players);
    }
    expect(whites.size).toBe(2);
  });

  it("host picks white; private state is just my colour", () => {
    const module = start({ whitePlayerId: B });
    expect(module.getPublicState().players).toEqual({ w: B, b: W });
    expect(module.getStateFor(B)).toEqual({ color: "w" });
    expect(module.getStateFor(W)).toEqual({ color: "b" });
  });

  it("with 3+ people the extras spectate and cannot act", () => {
    const module = start({}, 4);
    expect(module.getPublicState().players).toEqual({ w: W, b: B });
    expect(module.getStateFor(SPECTATOR)).toEqual({ color: null });
    for (const type of [CHESS_ACTIONS.move, CHESS_ACTIONS.resign, CHESS_ACTIONS.offerDraw, CHESS_ACTIONS.claimWin]) {
      expect(act(module, SPECTATOR, type, { from: "e2", to: "e4" }).ok).toBe(false);
    }
    expect(module.getPublicState().fen).toBe(CHESS_START_FEN);
    expect(module.isOver()).toBeNull();
  });

  it("host can seat any two of the room; random default seats the first two", () => {
    const picked = start({ whitePlayerId: "player-3", blackPlayerId: "player-4" }, 4);
    expect(picked.getPublicState().players).toEqual({ w: "player-3", b: "player-4" });
    const blackOnly = start({ whitePlayerId: null, blackPlayerId: W }, 3);
    expect(blackOnly.getPublicState().players).toEqual({ w: B, b: W });
    const random = start({ whitePlayerId: null }, 5);
    expect(Object.values(random.getPublicState().players).sort()).toEqual([W, B]);
  });

  it("sanitises junk options instead of trusting them", () => {
    const module = new ChessModule();
    module.start({
      players: makePlayers(2),
      options: { whitePlayerId: "ghost", blackPlayerId: 7, minutes: 7, incrementSeconds: "x" } as unknown as ChessOptions,
      randomSeed: "s",
    });
    const pub = module.getPublicState();
    expect(Object.values(pub.players).sort()).toEqual([W, B]);
    expect(pub.timeControl).toEqual({ minutes: 0, incrementSeconds: 0 });
    expect(pub.clocks).toBeNull();
    const clamped = start({ minutes: 5, incrementSeconds: 999.7 });
    expect(clamped.getPublicState().timeControl).toEqual({ minutes: 5, incrementSeconds: 60 });
    // same player picked for both colours → black falls back to the other one
    expect(start({ whitePlayerId: W, blackPlayerId: W }).getPublicState().players).toEqual({ w: W, b: B });
  });
});

// ------------------------------- moves -------------------------------

describe("chess moves", () => {
  it("validates turn, payload and legality on the server", () => {
    const module = start();
    expect(act(module, B, CHESS_ACTIONS.move, { from: "e7", to: "e5" })).toMatchObject({ ok: false, code: "NOT_YOUR_TURN" });
    for (const payload of [
      undefined,
      null,
      "e2e4",
      {},
      { from: "e2" },
      { from: "e2", to: "e9" },
      { from: "z2", to: "e4" },
      { from: 12, to: 28 },
      { from: "e2", to: "e5" }, // illegal
      { from: "e7", to: "e5" }, // opponent's piece
      { from: "e2", to: "e4", promotion: "k" },
      { from: "e2", to: "e4", promotion: "q" }, // promotion on a non-promotion move
    ]) {
      expect(act(module, W, CHESS_ACTIONS.move, payload), JSON.stringify(payload)).toMatchObject({
        ok: false,
        code: "INVALID_ACTION",
      });
    }
    expect(module.getPublicState().fen).toBe(CHESS_START_FEN);
    expect(act(module, W, "chess:nope").ok).toBe(false);
    expect(act(module, W, CHESS_ACTIONS.move, { from: "e2", to: "e4" }).ok).toBe(true);
    // white cannot move twice
    expect(act(module, W, CHESS_ACTIONS.move, { from: "d2", to: "d4" })).toMatchObject({ code: "NOT_YOUR_TURN" });
  });

  it("publishes board, last move, SAN list, captures and check", () => {
    const module = start();
    line(module, "e4 d5 exd5 Qxd5 Nc3 Qe5+");
    const pub = module.getPublicState();
    expect(pub.fen).toBe("rnb1kbnr/ppp1pppp/8/4q3/8/2N5/PPPP1PPP/R1BQKBNR w KQkq - 2 4");
    expect(pub.moves.map((m) => m.san)).toEqual(["e4", "d5", "exd5", "Qxd5", "Nc3", "Qe5+"]);
    expect(pub.lastMove).toEqual({ from: "d5", to: "e5" });
    expect(pub.capturedBy).toEqual({ w: ["p"], b: ["p"] });
    expect(pub.turn).toBe("w");
    expect(pub.inCheck).toBe(true);
    expect(pub.checkSquare).toBe("e1");
    expect(pub.pieces.e5).toEqual({ color: "b", type: "q" });
    expect(Object.keys(pub.pieces)).toHaveLength(30);
    expect(pub.phase).toBe("play");
    expect(pub.result).toBeNull();
    // in check: an unrelated move is rejected, a block is accepted
    expect(act(module, W, CHESS_ACTIONS.move, { from: "a2", to: "a3" }).ok).toBe(false);
    expect(act(module, W, CHESS_ACTIONS.move, { from: "f1", to: "e2" }).ok).toBe(true);
    expect(module.getPublicState().inCheck).toBe(false);
  });

  it("promotion needs an explicit piece; castling and en passant go through", () => {
    const module = start();
    setPosition(module, "r3k3/6P1/8/3pP3/8/8/8/4K2R w Kq d6 0 1");
    expect(act(module, W, CHESS_ACTIONS.move, { from: "g7", to: "g8" }).ok).toBe(false);
    expect(act(module, W, CHESS_ACTIONS.move, { from: "e5", to: "d6" }).ok).toBe(true); // en passant
    expect(module.getPublicState().pieces.d5).toBeUndefined();
    expect(module.getPublicState().capturedBy.w).toEqual(["p"]);
    expect(act(module, B, CHESS_ACTIONS.move, { from: "e8", to: "c8" }).ok).toBe(true); // O-O-O
    expect(act(module, W, CHESS_ACTIONS.move, { from: "e1", to: "g1" }).ok).toBe(true); // O-O
    expect(act(module, B, CHESS_ACTIONS.move, { from: "c8", to: "b8" }).ok).toBe(true);
    expect(act(module, W, CHESS_ACTIONS.move, { from: "d6", to: "d7" }).ok).toBe(true);
    expect(act(module, B, CHESS_ACTIONS.move, { from: "b8", to: "a7" }).ok).toBe(true);
    expect(act(module, W, CHESS_ACTIONS.move, { from: "g7", to: "g8", promotion: "n" }).ok).toBe(true);
    const pub = module.getPublicState();
    expect(pub.moves.map((m) => m.san)).toEqual(["exd6", "O-O-O", "O-O", "Kb8", "d7", "Ka7", "g8=N"]);
    expect(pub.pieces.g8).toEqual({ color: "w", type: "n" });
  });
});

// ------------------------------- endings -------------------------------

describe("chess endings", () => {
  it("checkmate: winner, reason, and everything after is rejected", () => {
    const module = start();
    line(module, "f3 e5 g4 Qh4#");
    const pub = module.getPublicState();
    expect(pub.phase).toBe("ended");
    expect(pub.result).toEqual({ winner: "b", reason: "checkmate" });
    expect(module.isOver()).toMatchObject({
      winnerPlayerIds: [B],
      ranking: [
        { playerId: B, rank: 1 },
        { playerId: W, rank: 2 },
      ],
    });
    for (const type of [CHESS_ACTIONS.move, CHESS_ACTIONS.resign, CHESS_ACTIONS.offerDraw, CHESS_ACTIONS.requestTakeback]) {
      // QA#17: an input that crosses the end is stale (clients swallow it), not an error toast
      expect(act(module, W, type, { from: "a2", to: "a3" })).toMatchObject({ ok: false, code: "STALE_ACTION" });
    }
    // D4: a nudge that changes nothing is STALE_ACTION (no broadcast, no actionSeq bump)
    expect(act(module, W, CHESS_ACTIONS.flag)).toMatchObject({ ok: false, code: "STALE_ACTION" });
    expect(module.getPublicState().result).toEqual({ winner: "b", reason: "checkmate" });
  });

  it("stalemate is a draw (Sam Loyd's 10-mover)", () => {
    const module = start();
    line(module, "e3 a5 Qh5 Ra6 Qxa5 h5 h4 Rah6 Qxc7 f6 Qxd7+ Kf7 Qxb7 Qd3 Qxb8 Qh7 Qxc8 Kg6 Qe6");
    expect(module.getPublicState().result).toEqual({ winner: null, reason: "stalemate" });
    const over = module.isOver()!;
    expect(over.winnerPlayerIds).toEqual([]);
    expect(over.ranking.map((r) => r.rank)).toEqual([1, 1]);
  });

  it("threefold repetition ends the game on the third occurrence, not before", () => {
    const module = start();
    line(module, "Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1");
    expect(module.isOver()).toBeNull();
    san(module, "Ng8");
    expect(module.getPublicState().result).toEqual({ winner: null, reason: "threefold" });
  });

  it("repetition does not count positions with different castling rights", () => {
    const module = start();
    // The rook shuffle drops the king-side rights, so the start position's
    // twin (same placement, fewer rights) only reaches three on ITS third
    // visit — the original start position does not count toward it.
    line(module, "Nf3 Nf6 Rg1 Rg8 Rh1 Rh8 Ng1 Ng8"); // twin #1
    expect(module.getPublicState().fen.split(" ").slice(0, 3).join(" ")).toBe(
      "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w Qq",
    );
    line(module, "Nc3 Nc6 Nb1 Nb8"); // twin #2 (would already be #3 if rights were ignored)
    expect(module.isOver()).toBeNull();
    line(module, "Nf3 Nc6 Ng1");
    expect(module.isOver()).toBeNull();
    san(module, "Nb8"); // twin #3
    expect(module.getPublicState().result).toEqual({ winner: null, reason: "threefold" });
  });

  it("fifty-move rule at 100 quiet plies; a mating 100th ply still wins", () => {
    const module = start();
    setPosition(module, "4k3/8/8/8/8/8/8/R3K3 w - - 98 80");
    san(module, "Ra2");
    expect(module.isOver()).toBeNull();
    san(module, "Kd8");
    expect(module.getPublicState().result).toEqual({ winner: null, reason: "fifty-move" });

    const mate = start();
    setPosition(mate, "7k/8/6K1/8/8/8/8/R7 w - - 99 80");
    san(mate, "Ra8#");
    expect(mate.getPublicState().result).toEqual({ winner: "w", reason: "checkmate" });
  });

  it("insufficient material draws immediately", () => {
    const module = start();
    setPosition(module, "4k3/8/8/8/8/8/3p4/4KB2 w - - 0 1");
    san(module, "Kxd2");
    expect(module.getPublicState().result).toEqual({ winner: null, reason: "insufficient" });
  });

  it("resign gives the other side the win", () => {
    const module = start();
    san(module, "e4");
    expect(act(module, W, CHESS_ACTIONS.resign).ok).toBe(true); // not white's turn — still allowed
    expect(module.getPublicState().result).toEqual({ winner: "b", reason: "resign" });
    expect(module.isOver()?.winnerPlayerIds).toEqual([B]);
  });
});

// ------------------------------- draw offers -------------------------------

describe("chess draw offers", () => {
  it("offer → accept", () => {
    const module = start();
    san(module, "e4");
    expect(act(module, B, CHESS_ACTIONS.acceptDraw).ok).toBe(false); // nothing to accept
    expect(act(module, W, CHESS_ACTIONS.offerDraw).ok).toBe(true);
    expect(module.getPublicState().drawOffer).toBe("w");
    expect(act(module, W, CHESS_ACTIONS.acceptDraw).ok).toBe(false); // cannot accept my own
    expect(act(module, W, CHESS_ACTIONS.offerDraw).ok).toBe(false); // already open
    expect(act(module, B, CHESS_ACTIONS.acceptDraw).ok).toBe(true);
    const pub = module.getPublicState();
    expect(pub.result).toEqual({ winner: null, reason: "agreement" });
    expect(pub.drawOffer).toBeNull();
  });

  it("decline clears it and blocks an instant re-offer until the offerer moves", () => {
    const module = start();
    expect(act(module, W, CHESS_ACTIONS.offerDraw).ok).toBe(true);
    expect(act(module, B, CHESS_ACTIONS.declineDraw).ok).toBe(true);
    expect(module.getPublicState().drawOffer).toBeNull();
    expect(act(module, B, CHESS_ACTIONS.declineDraw).ok).toBe(false);
    expect(act(module, W, CHESS_ACTIONS.offerDraw).ok).toBe(false); // same position → no spam
    san(module, "e4");
    expect(act(module, W, CHESS_ACTIONS.offerDraw).ok).toBe(true);
  });

  it("the opponent moving declines implicitly; the offerer moving keeps it open", () => {
    const module = start();
    expect(act(module, W, CHESS_ACTIONS.offerDraw).ok).toBe(true);
    san(module, "e4");
    expect(module.getPublicState().drawOffer).toBe("w");
    san(module, "e5");
    expect(module.getPublicState().drawOffer).toBeNull();
  });

  it("the offerer can withdraw; mutual offers agree", () => {
    const module = start();
    act(module, W, CHESS_ACTIONS.offerDraw);
    expect(act(module, W, CHESS_ACTIONS.declineDraw).ok).toBe(true);
    expect(module.getPublicState().drawOffer).toBeNull();
    san(module, "e4");
    act(module, B, CHESS_ACTIONS.offerDraw);
    expect(act(module, W, CHESS_ACTIONS.offerDraw).ok).toBe(true);
    expect(module.getPublicState().result).toEqual({ winner: null, reason: "agreement" });
  });
});

// ------------------------------- takebacks -------------------------------

describe("chess takebacks", () => {
  it("nothing to take back before the requester has moved", () => {
    const module = start();
    expect(act(module, W, CHESS_ACTIONS.requestTakeback).ok).toBe(false);
    san(module, "e4");
    expect(act(module, B, CHESS_ACTIONS.requestTakeback).ok).toBe(false); // black has not moved yet
    expect(module.getPublicState().takebackRequest).toBeNull();
  });

  it("one ply when the requester just moved", () => {
    const module = start();
    line(module, "e4 d5 exd5");
    expect(act(module, W, CHESS_ACTIONS.requestTakeback).ok).toBe(true);
    expect(module.getPublicState().takebackRequest).toEqual({ by: "w", plies: 1 });
    expect(act(module, W, CHESS_ACTIONS.acceptTakeback).ok).toBe(false); // not my own
    expect(act(module, B, CHESS_ACTIONS.acceptTakeback).ok).toBe(true);
    const pub = module.getPublicState();
    expect(pub.moves.map((m) => m.san)).toEqual(["e4", "d5"]);
    expect(pub.turn).toBe("w");
    expect(pub.capturedBy).toEqual({ w: [], b: [] });
    expect(pub.lastMove).toEqual({ from: "d7", to: "d5" });
    expect(pub.fen).toBe("rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 2");
    expect(pub.takebackRequest).toBeNull();
    san(module, "e5"); // game continues from the restored position
  });

  it("two plies when the opponent has already replied", () => {
    const module = start();
    line(module, "e4 e5 Nf3 Nc6");
    expect(act(module, W, CHESS_ACTIONS.requestTakeback).ok).toBe(true);
    expect(module.getPublicState().takebackRequest).toEqual({ by: "w", plies: 2 });
    expect(act(module, B, CHESS_ACTIONS.acceptTakeback).ok).toBe(true);
    const pub = module.getPublicState();
    expect(pub.moves.map((m) => m.san)).toEqual(["e4", "e5"]);
    expect(pub.turn).toBe("w");
  });

  it("decline / withdraw / stale-on-move / no instant re-request", () => {
    const module = start();
    line(module, "e4 e5");
    expect(act(module, B, CHESS_ACTIONS.requestTakeback).ok).toBe(true);
    expect(act(module, W, CHESS_ACTIONS.requestTakeback).ok).toBe(false); // one open at a time
    expect(act(module, W, CHESS_ACTIONS.declineTakeback).ok).toBe(true);
    expect(module.getPublicState().takebackRequest).toBeNull();
    expect(act(module, B, CHESS_ACTIONS.requestTakeback).ok).toBe(false); // same position
    expect(act(module, W, CHESS_ACTIONS.acceptTakeback).ok).toBe(false);
    // a move makes an open request stale
    expect(act(module, W, CHESS_ACTIONS.requestTakeback).ok).toBe(true);
    san(module, "Nf3");
    expect(module.getPublicState().takebackRequest).toBeNull();
    expect(act(module, B, CHESS_ACTIONS.acceptTakeback).ok).toBe(false);
    expect(module.getPublicState().moves).toHaveLength(3);
  });

  it("a takeback rewinds repetition history too", () => {
    const module = start();
    line(module, "Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1");
    act(module, W, CHESS_ACTIONS.requestTakeback);
    act(module, B, CHESS_ACTIONS.acceptTakeback);
    expect(module.getPublicState().moves).toHaveLength(6);
    san(module, "Ng1"); // replayed: this position has now stood twice, not three times
    expect(module.isOver()).toBeNull();
    san(module, "Ng8");
    expect(module.getPublicState().result).toEqual({ winner: null, reason: "threefold" });
  });
});

// ------------------------------- clocks -------------------------------

describe("chess clocks (server authoritative)", () => {
  it("no time control → no clocks, flag is a harmless no-op (STALE_ACTION)", () => {
    const module = start();
    expect(module.getPublicState().clocks).toBeNull();
    expect(act(module, SPECTATOR, CHESS_ACTIONS.flag)).toMatchObject({ ok: false, code: "STALE_ACTION" });
    expect(module.isOver()).toBeNull();
  });

  it("deducts thinking time, adds the increment, switches sides", () => {
    vi.useFakeTimers();
    clockAt(0);
    const module = start({ minutes: 3, incrementSeconds: 2 });
    expect(module.getPublicState().clocks).toEqual({
      initialMs: 180_000,
      incrementMs: 2_000,
      remainingMs: { w: 180_000, b: 180_000 },
      running: "w",
      runningSince: T0,
    });
    clockAt(10_000);
    san(module, "e4");
    expect(module.getPublicState().clocks).toMatchObject({
      remainingMs: { w: 172_000, b: 180_000 },
      running: "b",
      runningSince: T0 + 10_000,
    });
    clockAt(40_000);
    san(module, "e5");
    expect(module.getPublicState().clocks).toMatchObject({
      remainingMs: { w: 172_000, b: 152_000 },
      running: "w",
      runningSince: T0 + 40_000,
    });
  });

  it("flag: ignored while time remains, loss once it is gone (anyone may signal)", () => {
    vi.useFakeTimers();
    clockAt(0);
    const module = start({ minutes: 3 }, 3);
    san(module, "e4");
    clockAt(179_999);
    expect(act(module, SPECTATOR, CHESS_ACTIONS.flag)).toMatchObject({ ok: false, code: "STALE_ACTION" });
    expect(module.isOver()).toBeNull();
    clockAt(180_000);
    expect(act(module, SPECTATOR, CHESS_ACTIONS.flag).ok).toBe(true);
    const pub = module.getPublicState();
    expect(pub.result).toEqual({ winner: "w", reason: "timeout" });
    expect(pub.clocks).toMatchObject({ remainingMs: { w: 180_000, b: 0 }, running: null, runningSince: null });
    expect(module.isOver()?.winnerPlayerIds).toEqual([W]);
  });

  it("a move that arrives after the flag fell does not count — the mover loses on time", () => {
    vi.useFakeTimers();
    clockAt(0);
    const module = start({ minutes: 5 });
    clockAt(300_001);
    expect(act(module, W, CHESS_ACTIONS.move, { from: "e2", to: "e4" }).ok).toBe(true); // ok = state changed (game over)
    const pub = module.getPublicState();
    expect(pub.moves).toHaveLength(0);
    expect(pub.result).toEqual({ winner: "b", reason: "timeout" });
  });

  it("a late draw accept / resign by the opponent cannot rescue a fallen flag", () => {
    vi.useFakeTimers();
    clockAt(0);
    const module = start({ minutes: 3 });
    act(module, W, CHESS_ACTIONS.offerDraw);
    clockAt(200_000); // white's flag is down
    expect(act(module, B, CHESS_ACTIONS.acceptDraw).ok).toBe(true);
    expect(module.getPublicState().result).toEqual({ winner: "b", reason: "timeout" });
  });

  it("flag fall is a draw when the opponent cannot mate", () => {
    vi.useFakeTimers();
    clockAt(0);
    const module = start({ minutes: 3 });
    setPosition(module, "4k3/8/8/8/8/8/PPPP4/4K3 w - - 0 1"); // black: lone king
    clockAt(180_000);
    act(module, B, CHESS_ACTIONS.flag);
    expect(module.getPublicState().result).toEqual({ winner: null, reason: "timeout-insufficient" });

    clockAt(0);
    const minor = start({ minutes: 3 });
    setPosition(minor, "4kn2/8/8/8/8/8/PPPP4/4K3 w - - 0 1"); // black: king + knight
    clockAt(180_000);
    act(minor, B, CHESS_ACTIONS.flag);
    expect(minor.getPublicState().result).toEqual({ winner: null, reason: "timeout-insufficient" });

    clockAt(0);
    const pawn = start({ minutes: 3 });
    setPosition(pawn, "4k3/p7/8/8/8/8/PPPP4/4K3 w - - 0 1"); // black has a pawn → can still win
    clockAt(180_000);
    act(pawn, B, CHESS_ACTIONS.flag);
    expect(pawn.getPublicState().result).toEqual({ winner: "b", reason: "timeout" });
  });

  it("a disconnected player's clock keeps running, and the leave hook itself can settle it", () => {
    vi.useFakeTimers();
    clockAt(0);
    const module = start({ minutes: 3 });
    clockAt(60_000);
    module.onPlayerLeave(W);
    expect(module.getPublicState().clocks).toMatchObject({ running: "w", runningSince: T0 });
    expect(module.getPublicState().disconnectedSince).toEqual({ w: T0 + 60_000, b: null });
    // claimWin is for clockless games only
    clockAt(60_000 + CHESS_CLAIM_AFTER_MS + 1);
    expect(act(module, B, CHESS_ACTIONS.claimWin).ok).toBe(false);
    expect(module.isOver()).toBeNull();
    clockAt(180_000);
    module.onPlayerLeave(B); // any lifecycle hook sweeps the clock
    expect(module.getPublicState().result).toEqual({ winner: "b", reason: "timeout" });
  });

  it("takeback: no refund, the clock switches to the side to move", () => {
    vi.useFakeTimers();
    clockAt(0);
    const module = start({ minutes: 3 });
    clockAt(10_000);
    san(module, "e4");
    clockAt(15_000);
    act(module, W, CHESS_ACTIONS.requestTakeback);
    clockAt(20_000);
    act(module, B, CHESS_ACTIONS.acceptTakeback);
    expect(module.getPublicState().clocks).toMatchObject({
      remainingMs: { w: 170_000, b: 170_000 },
      running: "w",
      runningSince: T0 + 20_000,
    });
  });

  it("clocks freeze at the end of the game", () => {
    vi.useFakeTimers();
    clockAt(0);
    const module = start({ minutes: 3 });
    clockAt(5_000);
    act(module, B, CHESS_ACTIONS.resign);
    expect(module.getPublicState().clocks).toMatchObject({
      remainingMs: { w: 175_000, b: 180_000 },
      running: null,
      runningSince: null,
    });
  });
});

// ------------------------------- disconnect / kick -------------------------------

describe("chess disconnects and kicks never stall", () => {
  it("clockless: the opponent may claim the win after 60s, not before", () => {
    vi.useFakeTimers();
    clockAt(0);
    const module = start();
    san(module, "e4");
    expect(act(module, W, CHESS_ACTIONS.claimWin).ok).toBe(false); // opponent is connected
    module.onPlayerLeave(B);
    expect(module.getPublicState().disconnectedSince).toEqual({ w: null, b: T0 });
    clockAt(CHESS_CLAIM_AFTER_MS - 1);
    expect(act(module, W, CHESS_ACTIONS.claimWin).ok).toBe(false);
    expect(act(module, B, CHESS_ACTIONS.claimWin).ok).toBe(false); // the absent side cannot claim
    clockAt(CHESS_CLAIM_AFTER_MS);
    expect(act(module, W, CHESS_ACTIONS.claimWin).ok).toBe(true);
    expect(module.getPublicState().result).toEqual({ winner: "w", reason: "disconnect" });
    expect(module.isOver()?.winnerPlayerIds).toEqual([W]);
  });

  it("returning resets the 60s window; a repeated leave does not restart it", () => {
    vi.useFakeTimers();
    clockAt(0);
    const module = start();
    module.onPlayerLeave(B);
    clockAt(30_000);
    module.onPlayerLeave(B); // duplicate hook — keeps the original timestamp
    expect(module.getPublicState().disconnectedSince.b).toBe(T0);
    clockAt(50_000);
    module.onPlayerReturn(B);
    expect(module.getPublicState().disconnectedSince.b).toBeNull();
    clockAt(70_000);
    expect(act(module, W, CHESS_ACTIONS.claimWin).ok).toBe(false);
    module.onPlayerLeave(B);
    clockAt(70_000 + CHESS_CLAIM_AFTER_MS);
    expect(act(module, W, CHESS_ACTIONS.claimWin).ok).toBe(true);
  });

  it("a disconnected player can still be played against and returns to a live game", () => {
    const module = start();
    module.onPlayerLeave(B);
    san(module, "e4");
    module.onPlayerReturn(B);
    san(module, "e5");
    expect(module.getPublicState().moves).toHaveLength(2);
  });

  it("kicking the player to move ends the game for the other side — no ghost seat", () => {
    const module = start();
    san(module, "e4");
    act(module, W, CHESS_ACTIONS.offerDraw);
    module.onPlayerRemoved(B); // black is to move
    const pub = module.getPublicState();
    expect(pub.result).toEqual({ winner: "w", reason: "abandoned" });
    expect(pub.players).toEqual({ w: W, b: null });
    expect(pub.drawOffer).toBeNull();
    expect(pub.takebackRequest).toBeNull();
    expect(JSON.stringify(pub)).not.toContain(B);
    expect(module.getStateFor(B)).toEqual({ color: null });
    const over = module.isOver()!;
    expect(over.winnerPlayerIds).toEqual([W]);
    expect(JSON.stringify(over)).not.toContain(B);
  });

  it("kicking the waiting side, or a requester with an open takeback, also ends cleanly", () => {
    const module = start({ minutes: 5 });
    line(module, "e4 e5");
    act(module, B, CHESS_ACTIONS.requestTakeback);
    module.onPlayerRemoved(B);
    const pub = module.getPublicState();
    expect(pub.result).toEqual({ winner: "w", reason: "abandoned" });
    expect(pub.takebackRequest).toBeNull();
    expect(pub.clocks).toMatchObject({ running: null, runningSince: null });
    expect(JSON.stringify(pub)).not.toContain(B);
  });

  it("kicking a spectator changes nothing; kicking after the end keeps the result", () => {
    const module = start({}, 3);
    san(module, "e4");
    const before = JSON.stringify(module.getPublicState());
    module.onPlayerRemoved(SPECTATOR);
    module.onPlayerLeave(SPECTATOR);
    module.onPlayerReturn(SPECTATOR);
    expect(JSON.stringify(module.getPublicState())).toBe(before);
    expect(module.isOver()).toBeNull();

    act(module, B, CHESS_ACTIONS.resign);
    module.onPlayerRemoved(B);
    expect(module.getPublicState().result).toEqual({ winner: "w", reason: "resign" });
    expect(module.getPublicState().players).toEqual({ w: W, b: null });
    expect(module.isOver()).toMatchObject({ winnerPlayerIds: [W], ranking: [{ playerId: W, rank: 1 }] });
  });

  it("kicking both seated players leaves a finished game, not a stuck one", () => {
    const module = start({}, 3);
    module.onPlayerRemoved(W);
    module.onPlayerRemoved(B);
    const pub = module.getPublicState();
    expect(pub.phase).toBe("ended");
    expect(pub.players).toEqual({ w: null, b: null });
    expect(module.isOver()).toMatchObject({ winnerPlayerIds: [], ranking: [] });
  });
});

// ------------------------------- bots -------------------------------

describe("chess random-bot games always finish", () => {
  it("plays seeded random games to a result with consistent public state", () => {
    const reasons = new Set<string>();
    for (let game = 0; game < 12; game += 1) {
      const module = new ChessModule();
      module.start({ players: makePlayers(2), options: defaultChessOptions, randomSeed: `bot-${game}` });
      let state = game * 7919 + 1;
      const rand = (n: number) => {
        state = (Math.imul(state, 1103515245) + 12345) >>> 0;
        return state % n;
      };
      let plies = 0;
      while (!module.isOver()) {
        const pub = module.getPublicState();
        const position = parseChessFen(pub.fen);
        const moves = legalChessMoves(position);
        const move = moves[rand(moves.length)]!;
        const result = act(module, idOf(module, pub.turn), CHESS_ACTIONS.move, {
          from: move.from,
          to: move.to,
          ...(move.promotion ? { promotion: move.promotion } : {}),
        });
        expect(result.ok).toBe(true);
        plies += 1;
        expect(module.getPublicState().moves).toHaveLength(plies);
        expect(plies).toBeLessThan(2000);
      }
      const pub = module.getPublicState();
      expect(pub.phase).toBe("ended");
      reasons.add(pub.result!.reason);
    }
    expect(reasons.size).toBeGreaterThan(0);
  });
});

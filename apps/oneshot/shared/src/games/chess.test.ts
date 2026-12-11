import { describe, expect, it } from "vitest";
import {
  CHESS_START_FEN,
  applyChessMove,
  chessBoardStatus,
  chessCannotWin,
  chessFen,
  chessMoveFromSan,
  chessMoveToSan,
  chessPerft,
  chessPieceMap,
  chessRepetitionKey,
  chessStartPosition,
  isChessCheck,
  isChessInsufficientMaterial,
  isChessPromotionMove,
  legalChessMoves,
  parseChessFen,
  playChessMove,
  type ChessPosition,
} from "./chess";

const KIWIPETE = "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1";

/** Play a SAN line, asserting every move is legal and round-trips. */
const playLine = (start: ChessPosition, line: string): ChessPosition => {
  let position = start;
  for (const san of line.split(/\s+/).filter(Boolean)) {
    const move = chessMoveFromSan(position, san);
    if (!move) throw new Error(`illegal SAN ${san} in ${chessFen(position)}`);
    expect(chessMoveToSan(position, move)).toBe(san);
    position = applyChessMove(position, move);
  }
  return position;
};

const sans = (fen: string): string[] => {
  const position = parseChessFen(fen);
  return legalChessMoves(position).map((move) => chessMoveToSan(position, move));
};

describe("chess perft", () => {
  const cases: Array<[string, string, number[]]> = [
    ["startpos", CHESS_START_FEN, [20, 400, 8902, 197281]],
    ["kiwipete (castling, pins, ep)", KIWIPETE, [48, 2039, 97862]],
    ["pos3 (en passant discovered checks)", "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1", [14, 191, 2812, 43238]],
    [
      "pos4 (promotions, castling through attack)",
      "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1",
      [6, 264, 9467],
    ],
    [
      "pos4 mirrored",
      "r2q1rk1/pP1p2pp/Q4n2/bbp1p3/Np6/1B3NBn/pPPP1PPP/R3K2R b KQ - 0 1",
      [6, 264, 9467],
    ],
    ["pos5 (promotion captures)", "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8", [44, 1486, 62379]],
    [
      "pos6",
      "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10",
      [46, 2079, 89890],
    ],
    // Targeted edge cases (well-known perft suite entries).
    ["illegal ep #1 (pinned capturer)", "3k4/3p4/8/K1P4r/8/8/8/8 b - - 0 1", [18, 92, 1670, 10138]],
    ["ep gives check", "8/8/1k6/2b5/2pP4/8/5K2/8 b - d3 0 1", [15, 126, 1928, 13931]],
    ["short castling gives check", "5k2/8/8/8/8/8/8/4K2R w K - 0 1", [15, 66, 1198, 6399]],
    ["long castling gives check", "3k4/8/8/8/8/8/8/R3K3 w Q - 0 1", [16, 71, 1286, 7418]],
    ["castling rights lost by rook capture", "r3k2r/1b4bq/8/8/8/8/7B/R3K2R w KQkq - 0 1", [26, 1141, 27826]],
    ["castling prevented", "r3k2r/8/3Q4/8/8/5q2/8/R3K2R b KQkq - 0 1", [44, 1494, 50509]],
    ["promote out of check", "2K2r2/4P3/8/8/8/8/8/3k4 w - - 0 1", [11, 133, 1442, 19174]],
    ["discovered check", "8/8/1P2K3/8/2n5/1q6/8/5k2 b - - 0 1", [29, 165, 5160, 31961]],
    ["promotion gives check", "4k3/1P6/8/8/8/8/K7/8 w - - 0 1", [9, 40, 472, 2661]],
    ["underpromotion gives check", "8/P1k5/K7/8/8/8/8/8 w - - 0 1", [6, 27, 273, 1329]],
    ["self stalemate", "K1k5/8/P7/8/8/8/8/8 w - - 0 1", [2, 6, 13, 63]],
    ["stalemate/checkmate", "8/k1P5/8/1K6/8/8/8/8 w - - 0 1", [10, 25, 268, 926]],
    ["double check", "8/8/2k5/5q2/5n2/8/5K2/8 b - - 0 1", [37, 183, 6559, 23527]],
  ];
  for (const [name, fen, counts] of cases) {
    it(`${name}: ${counts.join(", ")}`, () => {
      const position = parseChessFen(fen);
      counts.forEach((expected, i) => expect(chessPerft(position, i + 1)).toBe(expected));
    });
  }
});

describe("chess FEN", () => {
  it("round-trips", () => {
    for (const fen of [CHESS_START_FEN, KIWIPETE, "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 12 40"]) {
      expect(chessFen(parseChessFen(fen))).toBe(fen);
    }
  });

  it("tracks ep square, counters and castling rights through play", () => {
    let p = playLine(chessStartPosition(), "e4");
    expect(chessFen(p)).toBe("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1");
    p = playLine(p, "c5 Nf3");
    expect(chessFen(p)).toBe("rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2");
    p = playLine(p, "Nc6 Rg1 Rb8");
    expect(chessFen(p)).toBe("1rbqkbnr/pp1ppppp/2n5/2p5/4P3/5N2/PPPP1PPP/RNBQKBR1 w Qk - 4 4");
  });

  it("rejects malformed input", () => {
    for (const bad of [
      "",
      "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR",
      "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBN w KQkq - 0 1",
      "rnbqkbnr/pppppppp/9/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      "rnbq1bnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", // no black king
      "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR x KQkq - 0 1",
      "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQxq - 0 1",
      "4k3/8/8/8/8/8/8/4K2P w - - 0 1", // pawn on back rank
      "4k3/8/8/8/8/8/4R3/4K3 w - - 0 1", // side not to move is in check
    ]) {
      expect(() => parseChessFen(bad), bad).toThrow();
    }
  });

  it("drops castling rights that contradict the board", () => {
    expect(chessFen(parseChessFen("4k3/8/8/8/8/8/8/4K3 w KQkq - 0 1"))).toBe("4k3/8/8/8/8/8/8/4K3 w - - 0 1");
  });

  it("piece map lists occupied squares only", () => {
    const map = chessPieceMap(chessStartPosition());
    expect(Object.keys(map)).toHaveLength(32);
    expect(map.e1).toEqual({ color: "w", type: "k" });
    expect(map.d8).toEqual({ color: "b", type: "q" });
    expect(map.e4).toBeUndefined();
  });
});

describe("chess special moves", () => {
  it("castles both sides and moves the rook", () => {
    const p = parseChessFen("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1");
    expect(chessFen(playLine(p, "O-O"))).toBe("r3k2r/8/8/8/8/8/8/R4RK1 b kq - 1 1");
    expect(chessFen(playLine(p, "O-O-O"))).toBe("r3k2r/8/8/8/8/8/8/2KR3R b kq - 1 1");
    expect(chessFen(playLine(p, "Ke2 O-O"))).toBe("r4rk1/8/8/8/8/8/4K3/R6R w - - 2 2");
    expect(chessFen(playLine(p, "Ke2 O-O-O"))).toBe("2kr3r/8/8/8/8/8/4K3/R6R w - - 2 2");
  });

  it("castling conditions: in check / through check / into check / blocked / rights", () => {
    // in check
    expect(sans("r3k2r/8/8/8/8/8/4r3/R3K2R w KQ - 0 1").filter((s) => s.startsWith("O-"))).toEqual([]);
    // f1 attacked → no O-O, O-O-O fine
    expect(sans("4k3/8/8/8/8/5r2/8/R3K2R w KQ - 0 1").filter((s) => s.startsWith("O-"))).toEqual(["O-O-O"]);
    // g1 attacked → no O-O
    expect(sans("4k3/8/8/8/8/6r1/8/R3K2R w KQ - 0 1").filter((s) => s.startsWith("O-"))).toEqual(["O-O-O"]);
    // b1 attacked is fine for O-O-O (only the rook crosses it); d1 attacked is not
    expect(sans("4k3/8/8/8/8/1r6/8/R3K2R w KQ - 0 1").filter((s) => s.startsWith("O-"))).toEqual(["O-O", "O-O-O"]);
    expect(sans("4k3/8/8/8/8/3r4/8/R3K2R w KQ - 0 1").filter((s) => s.startsWith("O-"))).toEqual(["O-O"]);
    // blocked on b1
    expect(sans("4k3/8/8/8/8/8/8/RN2K2R w KQ - 0 1").filter((s) => s.startsWith("O-"))).toEqual(["O-O"]);
    // no rights
    expect(sans("4k3/8/8/8/8/8/8/R3K2R w - - 0 1").filter((s) => s.startsWith("O-"))).toEqual([]);
    // rights gone for good after the rook moves away and back
    const p = playLine(parseChessFen("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1"), "Rh2 Ra7 Rh1 Ra8");
    expect(chessFen(p)).toBe("r3k2r/8/8/8/8/8/8/R3K2R w Qk - 4 3");
  });

  it("en passant: only immediately, removes the pawn, respects pins", () => {
    let p = playLine(chessStartPosition(), "e4 a6 e5 d5");
    expect(legalChessMoves(p).map((m) => chessMoveToSan(p, m))).toContain("exd6");
    const after = playLine(p, "exd6");
    expect(chessFen(after)).toBe("rnbqkbnr/1pp1pppp/p2P4/8/8/8/PPPP1PPP/RNBQKBNR b KQkq - 0 3");
    // not taken at once → gone
    p = playLine(p, "h3 h6");
    expect(legalChessMoves(p).map((m) => chessMoveToSan(p, m))).not.toContain("exd6");
    // horizontally pinned: capturing would expose the king along the rank
    expect(sans("8/8/8/8/k2Pp2Q/8/8/3K4 b - d3 0 1")).not.toContain("exd3");
  });

  it("promotion offers Q/R/B/N and requires a choice", () => {
    const p = parseChessFen("3n4/4P3/8/8/8/8/k7/4K3 w - - 0 1");
    const moves = sans(chessFen(p));
    for (const san of ["e8=Q", "e8=R", "e8=B", "e8=N", "exd8=Q", "exd8=R", "exd8=B", "exd8=N"]) {
      expect(moves).toContain(san);
    }
    expect(isChessPromotionMove(p, "e7", "e8")).toBe(true);
    expect(isChessPromotionMove(p, "e1", "e2")).toBe(false);
    expect(playChessMove(p, { from: "e7", to: "e8" })).toBeNull();
    expect(playChessMove(p, { from: "e1", to: "e2", promotion: "q" })).toBeNull();
    const played = playChessMove(p, { from: "e7", to: "d8", promotion: "n" });
    expect(played?.san).toBe("exd8=N");
    expect(chessFen(played!.position)).toBe("3N4/8/8/8/8/8/k7/4K3 b - - 0 1");
  });

  it("playChessMove rejects illegal input", () => {
    const p = chessStartPosition();
    expect(playChessMove(p, { from: "e2", to: "e5" })).toBeNull();
    expect(playChessMove(p, { from: "e7", to: "e5" })).toBeNull(); // not my piece
    expect(playChessMove(p, { from: "e1", to: "e2" })).toBeNull();
    expect(playChessMove(p, { from: "e2", to: "e4" })?.san).toBe("e4");
    // pinned piece cannot move
    const pinned = parseChessFen("4k3/8/8/8/8/8/4r3/4KB2 w - - 0 1");
    expect(legalChessMoves(pinned, "f1").map((m) => m.to)).toEqual(["e2"]);
  });
});

describe("chess SAN", () => {
  it("disambiguates by file, rank, then both", () => {
    expect(sans("4k3/8/8/8/8/8/K7/R6R w - - 0 1")).toEqual(expect.arrayContaining(["Rab1", "Rhg1"]));
    expect(sans("R7/4k3/8/8/8/8/8/R3K3 w - - 0 1")).toEqual(expect.arrayContaining(["R1a4", "R8a4"]));
    const three = sans("6k1/8/8/8/Q6Q/8/8/K6Q w - - 0 1");
    expect(three).toEqual(expect.arrayContaining(["Qh4e4", "Qae4", "Q1e4"]));
    expect(sans("4k3/8/8/8/8/8/8/1N2KN2 w - - 0 1")).toEqual(expect.arrayContaining(["Nbd2", "Nfd2"]));
    // a pinned rival does not force disambiguation
    expect(sans("4k3/4r3/8/8/8/2N5/4N3/4K3 w - - 0 1")).toContain("Nd5");
  });

  it("marks check and mate", () => {
    const fools = playLine(chessStartPosition(), "f3 e5 g4");
    const mate = chessMoveFromSan(fools, "Qh4");
    expect(chessMoveToSan(fools, mate!)).toBe("Qh4#");
    expect(sans("4k3/8/8/8/8/8/8/R3K3 w - - 0 1")).toContain("Ra8+");
  });

  it("plays a full game by SAN (Opera game) to checkmate", () => {
    const end = playLine(
      chessStartPosition(),
      "e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5 Bxb5+ Nbd7 O-O-O Rd8 Rxd7 Rxd7 Rd1 Qe6 Bxd7+ Nxd7 Qb8+ Nxb8 Rd8#",
    );
    expect(chessBoardStatus(end)).toBe("checkmate");
    expect(chessFen(end)).toBe("1n1Rkb1r/p4ppp/4q3/4p1B1/4P3/8/PPP2PPP/2K5 b k - 1 17");
  });
});

describe("chess end conditions", () => {
  it("checkmate / stalemate / ongoing", () => {
    expect(chessBoardStatus(chessStartPosition())).toBe("ongoing");
    expect(chessBoardStatus(parseChessFen("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"))).toBe("stalemate");
    const mated = parseChessFen("7k/6Q1/6K1/8/8/8/8/8 b - - 0 1");
    expect(chessBoardStatus(mated)).toBe("checkmate");
    expect(isChessCheck(mated)).toBe(true);
    expect(isChessCheck(mated, "w")).toBe(false);
  });

  it("insufficient material", () => {
    const dead = (fen: string) => isChessInsufficientMaterial(parseChessFen(fen));
    expect(dead("4k3/8/8/8/8/8/8/4K3 w - - 0 1")).toBe(true); // K v K
    expect(dead("4k3/8/8/8/8/8/8/4KN2 w - - 0 1")).toBe(true); // K+N v K
    expect(dead("4k3/8/8/8/8/8/8/4KB2 w - - 0 1")).toBe(true); // K+B v K
    expect(dead("4kb2/8/8/8/8/8/8/2B1K3 w - - 0 1")).toBe(true); // same-shade bishops (f8, c1 both dark)
    expect(dead("4kb2/8/8/8/8/8/8/4KB2 w - - 0 1")).toBe(false); // opposite-shade bishops
    expect(dead("4kn2/8/8/8/8/8/8/4KN2 w - - 0 1")).toBe(false); // N v N (helpmate exists)
    expect(dead("4k3/8/8/8/8/8/8/4KNN1 w - - 0 1")).toBe(false);
    expect(dead("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1")).toBe(false);
    expect(dead("4k3/8/8/8/8/8/8/4KR2 w - - 0 1")).toBe(false);
  });

  it("chessCannotWin is per side", () => {
    const p = parseChessFen("4k3/pppp4/8/8/8/8/8/4KN2 w - - 0 1");
    expect(chessCannotWin(p, "w")).toBe(true);
    expect(chessCannotWin(p, "b")).toBe(false);
    expect(chessCannotWin(parseChessFen("4k3/8/8/8/8/8/8/3QK3 w - - 0 1"), "b")).toBe(true);
  });

  it("repetition key ignores counters and unusable ep squares", () => {
    const start = chessStartPosition();
    const back = playLine(start, "Nf3 Nf6 Ng1 Ng8");
    expect(chessRepetitionKey(back)).toBe(chessRepetitionKey(start));
    expect(chessFen(back)).not.toBe(chessFen(start));
    // after 1.e4 nobody can capture on e3 → same key as the ep-less position
    const e4 = playLine(start, "e4");
    expect(chessRepetitionKey(e4)).toBe(
      chessRepetitionKey(parseChessFen("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1")),
    );
    // a real ep chance makes the position different
    const ep = parseChessFen("4k3/8/8/8/3pP3/8/8/4K3 b - e3 0 1");
    expect(chessRepetitionKey(ep)).not.toBe(chessRepetitionKey(parseChessFen("4k3/8/8/8/3pP3/8/8/4K3 b - - 0 1")));
    // castling rights are part of the identity
    const noRights = playLine(parseChessFen("4k3/8/8/8/8/8/8/R3K3 w Q - 0 1"), "Ra2 Kd8 Ra1 Ke8");
    expect(chessRepetitionKey(noRights)).not.toBe(
      chessRepetitionKey(parseChessFen("4k3/8/8/8/8/8/8/R3K3 w Q - 0 1")),
    );
  });
});

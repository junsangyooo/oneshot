import { describe, expect, it } from "vitest";
import {
  checkGomokuMove,
  createGomokuBoard,
  forbiddenPoints,
  gomokuForbiddenReason,
  gomokuIndex,
  gomokuWinLine,
  hasGomokuLegalMove,
  type GomokuBoard,
} from "@oneshot/shared";

type XY = [number, number];

const make = (black: XY[], white: XY[] = []): GomokuBoard => {
  const b = createGomokuBoard();
  for (const [x, y] of black) b[gomokuIndex(x, y)] = 1;
  for (const [x, y] of white) b[gomokuIndex(x, y)] = 2;
  return b;
};

// Two open threes crossing at (7,7): a row three and a column three.
const CROSS: XY[] = [
  [5, 7],
  [6, 7],
  [7, 5],
  [7, 6],
];

describe("renju — double-three", () => {
  it("forbids a true 3-3", () => {
    const b = make(CROSS);
    expect(gomokuForbiddenReason(b, 7, 7)).toBe("double-three");
    expect(checkGomokuMove(b, 7, 7, "black", "renju")).toEqual({
      ok: false,
      reason: "forbidden",
      forbidden: "double-three",
    });
  });

  it("forbids a 3-3 made of a broken (jump) three", () => {
    // row: X . X [p]  → filling the gap makes a straight four
    const b = make([
      [4, 7],
      [6, 7],
      [7, 5],
      [7, 6],
    ]);
    expect(gomokuForbiddenReason(b, 7, 7)).toBe("double-three");
  });

  it("exposes exactly the forbidden point through forbiddenPoints()", () => {
    expect(forbiddenPoints(make(CROSS))).toEqual([{ x: 7, y: 7 }]);
  });

  it("does not mutate the board it is given", () => {
    const b = make(CROSS);
    const before = [...b];
    forbiddenPoints(b);
    gomokuForbiddenReason(b, 7, 7);
    checkGomokuMove(b, 7, 7, "black", "renju");
    expect(b).toEqual(before);
  });

  it("a single open three is fine", () => {
    const b = make([
      [5, 7],
      [6, 7],
    ]);
    expect(gomokuForbiddenReason(b, 7, 7)).toBeNull();
    expect(forbiddenPoints(b)).toEqual([]);
  });

  it("false 3-3: a three closed by white stones is not a three", () => {
    // row: O . X X [p] . O — it can only ever become a dead four, never a straight four
    const b = make(CROSS, [
      [3, 7],
      [9, 7],
    ]);
    expect(gomokuForbiddenReason(b, 7, 7)).toBeNull();
  });

  it("false 3-3: a three hugging the board edge is not open", () => {
    // column 0..2 at the top edge: X X X can only extend downward
    const b = make([
      [7, 0],
      [7, 1],
      [5, 2],
      [6, 2],
    ]);
    // (7,2): column three is 0,1,2 — a four at 0..3 has no empty point above it
    expect(gomokuForbiddenReason(b, 7, 2)).toBeNull();
  });

  it("false 3-3 (recursive): the only four-making point is itself forbidden", () => {
    // Row three 5,6,[7] with white on (3,7): its ONLY way to a straight four is (8,7).
    const base = make(CROSS, [[3, 7]]);
    // Control — (8,7) is playable, so the row three is real and (7,7) is a 3-3.
    expect(gomokuForbiddenReason(base, 7, 7)).toBe("double-three");

    // Now make (8,7) an overline point (column 8 would become six in a row).
    const b = make(
      [
        ...CROSS,
        [8, 4],
        [8, 5],
        [8, 6],
        [8, 8],
        [8, 9],
      ],
      [[3, 7]],
    );
    expect(gomokuForbiddenReason(b, 8, 7)).toBe("overline");
    // The row three can no longer legally become a straight four → not a three
    // → (7,7) holds only ONE real three and is legal.
    expect(gomokuForbiddenReason(b, 7, 7)).toBeNull();
    expect(checkGomokuMove(b, 7, 7, "black", "renju")).toEqual({ ok: true, winLine: null });
  });

  it("a three that could only grow into an overline-blocked four is false", () => {
    // row 7: stones at x=1 and x=4,5; black plays x=6.
    // Filling 3 → 3..6, whose left end (2) would make SIX with the stone at 1,
    // but filling 7 → 4..7 is a clean straight four, so this three IS real.
    const real = make([
      [1, 7],
      [4, 7],
      [5, 7],
      [6, 5],
      [6, 6],
    ]);
    expect(gomokuForbiddenReason(real, 6, 7)).toBe("double-three");
    // Close the clean side with white: only the overline-tainted four remains.
    const fake = make(
      [
        [1, 7],
        [4, 7],
        [5, 7],
        [6, 5],
        [6, 6],
      ],
      [[8, 7]],
    );
    expect(gomokuForbiddenReason(fake, 6, 7)).toBeNull();
  });
});

describe("renju — double-four", () => {
  it("forbids a 4-4 across two lines", () => {
    const b = make([
      [4, 7],
      [5, 7],
      [6, 7],
      [7, 4],
      [7, 5],
      [7, 6],
    ]);
    expect(gomokuForbiddenReason(b, 7, 7)).toBe("double-four");
  });

  it("forbids a 4-4 on a single line (X.XX[p].X)", () => {
    const b = make([
      [3, 7],
      [5, 7],
      [6, 7],
      [9, 7],
    ]);
    expect(gomokuForbiddenReason(b, 7, 7)).toBe("double-four");
  });

  it("a straight (open) four is ONE four and legal", () => {
    const b = make([
      [4, 7],
      [5, 7],
      [6, 7],
    ]);
    expect(gomokuForbiddenReason(b, 7, 7)).toBeNull();
  });

  it("a 4-3 is legal", () => {
    const b = make([
      [5, 7],
      [6, 7], // row three
      [7, 4],
      [7, 5],
      [7, 6], // column four
    ]);
    expect(gomokuForbiddenReason(b, 7, 7)).toBeNull();
  });
});

describe("renju — overline and five", () => {
  const SIX: XY[] = [
    [3, 7],
    [4, 7],
    [5, 7],
    [7, 7],
    [8, 7],
  ];

  it("forbids black's overline", () => {
    expect(gomokuForbiddenReason(make(SIX), 6, 7)).toBe("overline");
    expect(forbiddenPoints(make(SIX))).toContainEqual({ x: 6, y: 7 });
  });

  it("five overrides every forbidden shape", () => {
    // row 3..7 = exactly five; column 4..9 = six
    const b = make([
      [3, 7],
      [4, 7],
      [5, 7],
      [6, 7],
      [7, 4],
      [7, 5],
      [7, 6],
      [7, 8],
      [7, 9],
    ]);
    expect(gomokuForbiddenReason(b, 7, 7)).toBeNull();
    const check = checkGomokuMove(b, 7, 7, "black", "renju");
    expect(check.ok).toBe(true);
    expect(check.ok && check.winLine).toEqual([3, 4, 5, 6, 7].map((x) => ({ x, y: 7 })));
  });

  it("five overrides a 3-3 too", () => {
    const b = make([
      ...CROSS,
      [3, 7],
      [4, 7],
    ]);
    const check = checkGomokuMove(b, 7, 7, "black", "renju");
    expect(check.ok && check.winLine?.length).toBe(5);
  });

  it("black wins with exactly five on a diagonal", () => {
    const b = make([
      [3, 3],
      [4, 4],
      [5, 5],
      [6, 6],
    ]);
    const check = checkGomokuMove(b, 7, 7, "black", "renju");
    expect(check.ok && check.winLine).toEqual([3, 4, 5, 6, 7].map((v) => ({ x: v, y: v })));
  });
});

describe("white is unrestricted in renju", () => {
  it("may play 3-3, 4-4 and overline shapes", () => {
    expect(checkGomokuMove(make([], CROSS), 7, 7, "white", "renju")).toEqual({ ok: true, winLine: null });
    const fourFour = make(
      [],
      [
        [4, 7],
        [5, 7],
        [6, 7],
        [7, 4],
        [7, 5],
        [7, 6],
      ],
    );
    expect(checkGomokuMove(fourFour, 7, 7, "white", "renju")).toEqual({ ok: true, winLine: null });
  });

  it("wins with six in a row", () => {
    const six = make(
      [],
      [
        [3, 7],
        [4, 7],
        [5, 7],
        [7, 7],
        [8, 7],
      ],
    );
    const check = checkGomokuMove(six, 6, 7, "white", "renju");
    expect(check.ok && check.winLine?.length).toBe(6);
  });

  it("white stones never produce forbidden points", () => {
    expect(forbiddenPoints(make([], CROSS))).toEqual([]);
  });
});

describe("rule sets", () => {
  const sixFor = (c: "black" | "white") => {
    const stones: XY[] = [
      [3, 7],
      [4, 7],
      [5, 7],
      [7, 7],
      [8, 7],
    ];
    return c === "black" ? make(stones) : make([], stones);
  };

  it("standard: overline is legal but does not win, for both colours", () => {
    for (const c of ["black", "white"] as const) {
      expect(checkGomokuMove(sixFor(c), 6, 7, c, "standard")).toEqual({ ok: true, winLine: null });
    }
  });

  it("standard: no forbidden moves, exactly five wins", () => {
    expect(checkGomokuMove(make(CROSS), 7, 7, "black", "standard")).toEqual({ ok: true, winLine: null });
    const four = make([
      [3, 7],
      [4, 7],
      [5, 7],
      [6, 7],
    ]);
    const check = checkGomokuMove(four, 7, 7, "black", "standard");
    expect(check.ok && check.winLine?.length).toBe(5);
  });

  it("freestyle: five or more wins, nothing is forbidden", () => {
    for (const c of ["black", "white"] as const) {
      const check = checkGomokuMove(sixFor(c), 6, 7, c, "freestyle");
      expect(check.ok && check.winLine?.length).toBe(6);
    }
    expect(checkGomokuMove(make(CROSS), 7, 7, "black", "freestyle")).toEqual({ ok: true, winLine: null });
  });

  it("rejects occupied and out-of-bounds points", () => {
    const b = make([[7, 7]]);
    expect(checkGomokuMove(b, 7, 7, "white", "renju")).toEqual({ ok: false, reason: "occupied" });
    expect(checkGomokuMove(b, -1, 0, "white", "renju")).toEqual({ ok: false, reason: "out-of-bounds" });
    expect(checkGomokuMove(b, 15, 0, "white", "renju")).toEqual({ ok: false, reason: "out-of-bounds" });
    expect(checkGomokuMove(b, 1.5, 0, "white", "renju")).toEqual({ ok: false, reason: "out-of-bounds" });
  });

  it("lines never wrap around the board edge", () => {
    // 11..14 on row 3 and 0 on row 4 are adjacent only in the flat array
    const b = make([
      [11, 3],
      [12, 3],
      [13, 3],
      [14, 3],
      [0, 4],
    ]);
    expect(gomokuWinLine(b, 14, 3, "freestyle")).toBeNull();
  });

  it("hasGomokuLegalMove sees a normal board as playable", () => {
    expect(hasGomokuLegalMove(make(CROSS), "black", "renju")).toBe(true);
    expect(hasGomokuLegalMove(createGomokuBoard().fill(1), "white", "renju")).toBe(false);
  });
});

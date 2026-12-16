import { describe, expect, it } from "vitest";
import { expireLines, overlayMarks, withStroke } from "./overlay";

describe("loop optimistic lines", () => {
  it("shows my strokes over the server's board", () => {
    const o = withStroke({}, [{ e: 1, v: 1 }, { e: 3, v: 2 }], 1_000);
    expect(overlayMarks([0, 0, 0, 0], o)).toEqual([0, 1, 0, 2]);
  });

  it("a later stroke on the same line restarts only that line's clock", () => {
    const a = withStroke({}, [{ e: 1, v: 1 }, { e: 2, v: 1 }], 1_000);
    const b = withStroke(a, [{ e: 2, v: 0 }], 4_000);
    // line 1 was never answered: it goes; line 2 is still young
    expect(expireLines(b, 6_500, 5_000)).toEqual({ 2: { v: 0, at: 4_000 } });
  });

  it("keeps the same object while nothing is old enough", () => {
    const o = withStroke({}, [{ e: 0, v: 1 }], 1_000);
    expect(expireLines(o, 2_000, 5_000)).toBe(o);
  });

  it("a lost line goes back to the server's value", () => {
    const o = withStroke({}, [{ e: 0, v: 1 }], 0);
    expect(overlayMarks([2, 0], expireLines(o, 5_000, 5_000))).toEqual([2, 0]);
  });
});

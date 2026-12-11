import { describe, expect, it } from "vitest";
import { resultMarks } from "./resultMarks";

const row = (playerId: string, rank: number) => ({ playerId, rank });

describe("resultMarks (QA#6: ties on the results screen)", () => {
  it("three players tied on the best score are all first, nobody is last", () => {
    const marks = resultMarks([row("a", 1), row("b", 1), row("c", 1)], ["a", "b", "c"]);
    expect([...marks.first].sort()).toEqual(["a", "b", "c"]);
    expect(marks.last.size).toBe(0);
  });

  it("co-winners share first; the lone third place is last", () => {
    const marks = resultMarks([row("c", 3), row("a", 1), row("b", 1)], ["a", "b"]);
    expect(marks.ordered.map((r) => r.playerId)).toEqual(["a", "b", "c"]);
    expect([...marks.first].sort()).toEqual(["a", "b"]);
    expect([...marks.last]).toEqual(["c"]);
  });

  it("a winner is never last, even if an older server gave it a worse rank", () => {
    // the pre-fix server output for 4/4/4 points: ranks 1/2/3, all three winners
    const marks = resultMarks([row("a", 1), row("b", 2), row("c", 3)], ["a", "b", "c"]);
    expect([...marks.first].sort()).toEqual(["a", "b", "c"]);
    expect(marks.last.size).toBe(0);
  });

  it("a tie at the bottom marks nobody last", () => {
    const marks = resultMarks([row("a", 1), row("b", 2), row("c", 2)], ["a"]);
    expect(marks.last.size).toBe(0);
  });

  it("two players: no last", () => {
    expect(resultMarks([row("a", 1), row("b", 2)], ["a"]).last.size).toBe(0);
  });

  it("empty ranking", () => {
    const marks = resultMarks([]);
    expect(marks.ordered).toEqual([]);
    expect(marks.first.size + marks.last.size).toBe(0);
  });
});

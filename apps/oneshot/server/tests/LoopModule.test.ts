import { describe, expect, it } from "vitest";
import type { LoopOptions, LoopPublicState, PublicPlayerState } from "@oneshot/shared";
import {
  LOOP_ACTIONS,
  LOOP_CROSS,
  LOOP_LINE,
  LOOP_MAX_CHANGES,
  LOOP_SIZES,
  gameCatalog,
  loopCellCounts,
  loopCellEdges,
  loopDotEdges,
  loopEdgeBetween,
  loopEdgeCount,
  loopEdgeDots,
} from "@oneshot/shared";
import { getGameModule } from "../src/games/registry";
import { LoopModule } from "../src/games/loop/LoopModule";
import { generateLoop } from "../src/games/loop/loopGenerator";
import { countLoopSolutions, solvesByLogic } from "../src/games/loop/loopSolver";

const makePlayers = (count: number): PublicPlayerState[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `p${index + 1}`,
    nickname: `P${index + 1}`,
    avatarKey: "01",
    themeId: "pop",
    seatIndex: index,
    isHost: index === 0,
    connectionStatus: "online" as const,
    joinedAt: index,
    lastSeenAt: index,
  }));

const act = (m: LoopModule, playerId: string, type: string, payload?: unknown) =>
  m.handleAction({ playerId, action: { type, payload, clientActionId: "t" }, isHost: playerId === "p1" });

const setup = (count: number, partial: Partial<LoopOptions> = {}, seed = "seed") => {
  const options: LoopOptions = { size: 5, difficulty: "normal", finish: "all", ...partial };
  const m = new LoopModule();
  m.start({ players: makePlayers(count), options, randomSeed: seed });
  const puzzle = generateLoop(seed, options.size, options.difficulty);
  const draw = (id: string, edges: number[], v = LOOP_LINE) =>
    act(m, id, LOOP_ACTIONS.set, { changes: edges.map((e) => ({ e, v })) });
  const solve = (id: string) => draw(id, puzzle.solution);
  const pub = () => m.getPublicState();
  return { m, puzzle, draw, solve, pub };
};

describe("loop geometry", () => {
  it("edges, dots and cells agree with each other", () => {
    for (const n of LOOP_SIZES) {
      const E = loopEdgeCount(n);
      const seen = new Map<number, number>();
      for (let cell = 0; cell < n * n; cell += 1) for (const e of loopCellEdges(n, cell)) seen.set(e, (seen.get(e) ?? 0) + 1);
      expect(seen.size).toBe(E); // every edge borders a cell
      for (let e = 0; e < E; e += 1) {
        const [a, b] = loopEdgeDots(n, e);
        expect(loopEdgeBetween(n, a, b)).toBe(e);
        expect(loopDotEdges(n, a)).toContain(e);
        expect(loopDotEdges(n, b)).toContain(e);
      }
      expect(loopEdgeBetween(n, 0, n + 2)).toBe(-1); // diagonal
      expect(loopEdgeBetween(n, n, n + 1)).toBe(-1); // row wrap
    }
  });
});

describe("loop generator", () => {
  it("is seeded, has exactly one solution, and its numbers match that loop", () => {
    for (const n of LOOP_SIZES) {
      for (const difficulty of ["normal", "hard"] as const) {
        const a = generateLoop("g1", n, difficulty);
        expect(generateLoop("g1", n, difficulty)).toEqual(a);
        expect(countLoopSolutions(n, a.clues, 2, undefined, 5_000_000)).toBe(1);
        const marks = Array<number>(loopEdgeCount(n)).fill(0);
        for (const e of a.solution) marks[e] = LOOP_LINE;
        const counts = loopCellCounts(n, marks);
        a.clues.forEach((clue, cell) => {
          if (clue >= 0) expect(counts[cell]).toBe(clue);
        });
        // normal never needs a guess; hard always does
        expect(solvesByLogic(n, a.clues)).toBe(difficulty === "normal");
      }
    }
  });

  // Properties over many seeds (the CSPRNG Randomizer makes any single seed an
  // arbitrary draw): unique solution, clues match it, normal never needs a
  // guess and hard always does.
  it("holds its guarantees across seeds", () => {
    const seedsFor = (n: number, difficulty: "normal" | "hard"): number => (n === 10 && difficulty === "hard" ? 4 : 20);
    for (const n of LOOP_SIZES) {
      for (const difficulty of ["normal", "hard"] as const) {
        for (let i = 0; i < seedsFor(n, difficulty); i += 1) {
          const g = generateLoop(`prop-${i}`, n, difficulty);
          expect(countLoopSolutions(n, g.clues, 2, undefined, 5_000_000), `${n}/${difficulty}/${i}`).toBe(1);
          const marks = Array<number>(loopEdgeCount(n)).fill(0);
          for (const e of g.solution) marks[e] = LOOP_LINE;
          const counts = loopCellCounts(n, marks);
          g.clues.forEach((clue, cell) => {
            if (clue >= 0) expect(counts[cell]).toBe(clue);
          });
          expect(solvesByLogic(n, g.clues), `${n}/${difficulty}/${i}`).toBe(difficulty === "normal");
        }
      }
    }
  }, 60_000);

  it("differs by seed", () => {
    expect(generateLoop("a", 7, "normal").clues).not.toEqual(generateLoop("b", 7, "normal").clues);
  });
});

describe("loop module", () => {
  it("is in the catalog and the registry", () => {
    expect(gameCatalog.find((g) => g.id === "loop")?.status).toBe("available");
    expect(getGameModule("loop")).toBeInstanceOf(LoopModule);
  });

  it("sanitizes the options it is started with", () => {
    const m = new LoopModule();
    m.start({ players: makePlayers(1), options: { size: 9, difficulty: "evil" } as never, randomSeed: "x" });
    const pub = m.getPublicState();
    expect(pub.size).toBe(7);
    expect(pub.difficulty).toBe("normal");
    expect(pub.clues).toHaveLength(49);
    expect(m.getStateFor("p1").marks).toHaveLength(loopEdgeCount(7));
  });

  it("a stroke changes only my board; nothing public tells right from wrong", () => {
    const { m, puzzle, draw, pub } = setup(2);
    const before = JSON.stringify(pub());
    const wrong = [...Array(loopEdgeCount(5)).keys()].find((e) => !puzzle.solution.includes(e))!;
    const r1 = draw("p1", [puzzle.solution[0]!]);
    const r2 = draw("p1", [wrong]);
    expect(r1).toEqual({ ok: true, privateOnly: true });
    expect(r2).toEqual({ ok: true, privateOnly: true });
    expect(JSON.stringify(pub())).toBe(before);
    expect(pub().solution).toBeNull();
    expect(pub().players.every((p) => p.progress === null)).toBe(true);
    expect(m.getStateFor("p1").marks[wrong]).toBe(LOOP_LINE);
    expect(m.getStateFor("p1").seq).toBe(2);
    expect(m.getStateFor("p2").marks.every((v) => v === 0)).toBe(true);
  });

  it("finishes a board the moment its lines are the loop — crosses don't matter, an extra line does", () => {
    const { m, puzzle, draw, solve, pub } = setup(2);
    const extra = [...Array(loopEdgeCount(5)).keys()].filter((e) => !puzzle.solution.includes(e));
    draw("p1", extra.slice(0, 3), LOOP_CROSS);
    draw("p1", [extra[5]!]);
    expect(solve("p1")).toEqual({ ok: true, privateOnly: true }); // one wrong line left
    expect(pub().players[0]!.status).toBe("playing");
    expect(draw("p1", [extra[5]!], 0)).toEqual({ ok: true }); // erase it → solved, broadcast
    expect(pub().players[0]).toMatchObject({ status: "done", place: 1 });
    expect(pub().phase).toBe("play");
    // my board is locked now
    expect(draw("p1", [extra[0]!]).ok).toBe(false);
    expect(draw("p1", [extra[0]!])).toMatchObject({ code: "STALE_ACTION" });
    expect(m.isOver()).toBeNull();
  });

  it("ends when everyone finished; ranks by finishing order; reveals the loop", () => {
    const { m, puzzle, solve, pub } = setup(3);
    solve("p2");
    solve("p3");
    solve("p1");
    const result = m.isOver();
    expect(result?.ranking.map((r) => [r.playerId, r.rank])).toEqual([
      ["p2", 1],
      ["p3", 2],
      ["p1", 3],
    ]);
    expect(result?.winnerPlayerIds).toEqual(["p2"]);
    expect(pub().phase).toBe("over");
    expect(pub().solution).toEqual([...puzzle.solution].sort((a, b) => a - b));
    expect(act(m, "p1", LOOP_ACTIONS.set, { changes: [{ e: 0, v: 1 }] })).toMatchObject({ code: "STALE_ACTION" });
  });

  it("rejects malformed strokes", () => {
    const { draw, m } = setup(1);
    const E = loopEdgeCount(5);
    for (const payload of [
      null,
      {},
      { changes: [] },
      { changes: [{ e: E, v: 1 }] },
      { changes: [{ e: -1, v: 1 }] },
      { changes: [{ e: 1.5, v: 1 }] },
      { changes: [{ e: 0, v: 3 }] },
      { changes: Array.from({ length: LOOP_MAX_CHANGES + 1 }, () => ({ e: 0, v: 1 })) },
    ]) {
      expect(act(m, "p1", LOOP_ACTIONS.set, payload)).toMatchObject({ ok: false, code: "INVALID_ACTION" });
    }
    expect(act(m, "p9", LOOP_ACTIONS.set, { changes: [{ e: 0, v: 1 }] }).ok).toBe(false);
    expect(draw("p1", [0]).ok).toBe(true);
  });

  it("the end vote counts connected players; the unfinished rank by how close they got", () => {
    const { m, puzzle, draw, solve, pub } = setup(4, { size: 7 });
    solve("p4");
    draw("p2", puzzle.solution.slice(0, 10)); // 10 right
    const wrong = [...Array(loopEdgeCount(7)).keys()].filter((e) => !puzzle.solution.includes(e));
    draw("p3", [...puzzle.solution.slice(0, 10), ...wrong.slice(0, 4)]); // 10 right, 4 wrong
    m.onPlayerLeave("p1"); // dropped: cannot vote, must not block
    expect(act(m, "p2", LOOP_ACTIONS.proposeEnd).ok).toBe(true);
    expect(pub().endVote?.connectedCount).toBe(3);
    expect(act(m, "p4", LOOP_ACTIONS.voteEnd, { agree: true }).ok).toBe(true);
    const result = m.isOver();
    expect(result).not.toBeNull();
    expect(pub().stopped).toBe(true);
    expect(result?.ranking.map((r) => r.playerId)).toEqual(["p4", "p2", "p3", "p1"]);
    const progress = Object.fromEntries(pub().players.map((p) => [p.playerId, p.progress]));
    expect(progress.p4).toBe(100);
    expect(progress.p2).toBeGreaterThan(progress.p3!);
    expect(progress.p1).toBe(0);
  });

  it("removing the last one still solving ends the game, with no trace of them", () => {
    const { m, solve, pub } = setup(3);
    solve("p1");
    solve("p2");
    act(m, "p3", LOOP_ACTIONS.proposeEnd);
    m.onPlayerRemoved("p3");
    expect(m.isOver()?.ranking.map((r) => r.playerId)).toEqual(["p1", "p2"]);
    const state: LoopPublicState = pub();
    expect(JSON.stringify(state)).not.toContain("p3");
  });

  it("finish all: whoever is done watches every board live; nobody still solving ever sees one", () => {
    const { m, puzzle, draw, solve, pub } = setup(3);
    draw("p2", [puzzle.solution[0]!]);
    expect(m.getStateFor("p2").watch).toBeNull();
    expect(m.getWatchers()).toEqual([]);
    solve("p1");
    expect(m.getWatchers()).toEqual(["p1"]);
    const watch = m.getStateFor("p1").watch!;
    expect(Object.keys(watch.boards).sort()).toEqual(["p1", "p2", "p3"]);
    expect(watch.boards.p2!.marks[puzzle.solution[0]!]).toBe(LOOP_LINE);
    expect(watch.boards.p1!.progress).toBe(100);
    expect(watch.boards.p2!.progress).toBeGreaterThan(0);
    expect(m.getStateFor("p2").watch).toBeNull(); // still solving
    expect(m.getStateFor("p3").watch).toBeNull();
    expect((m.getSpectatorState() as { watch: unknown }).watch).toEqual(watch);
    expect(pub().phase).toBe("play");
  });

  it("finish all: a give-up locks my board, lets me watch, and the last one standing ends it", () => {
    const { m, solve, draw, puzzle, pub } = setup(3);
    solve("p1");
    expect(act(m, "p2", LOOP_ACTIONS.giveUp)).toEqual({ ok: true });
    expect(pub().players[1]!.status).toBe("gaveUp");
    expect(m.getStateFor("p2").watch).not.toBeNull();
    expect(draw("p2", [puzzle.solution[0]!])).toMatchObject({ code: "STALE_ACTION" });
    expect(act(m, "p2", LOOP_ACTIONS.giveUp)).toMatchObject({ code: "STALE_ACTION" });
    expect(m.isOver()).toBeNull();
    draw("p3", puzzle.solution.slice(0, 4));
    act(m, "p3", LOOP_ACTIONS.giveUp);
    const result = m.isOver();
    expect(result?.ranking.map((r) => r.playerId)).toEqual(["p1", "p3", "p2"]); // p3 drew more right lines
    expect(m.getWatchers()).toEqual([]);
    expect(m.getSpectatorState()).toBeUndefined();
  });

  it("F7 nobody finished: a give-up never wins (solo give-up, a leader who gave up)", () => {
    const solo = setup(1);
    solo.draw("p1", solo.puzzle.solution.slice(0, 4));
    act(solo.m, "p1", LOOP_ACTIONS.giveUp);
    expect(solo.m.isOver()?.winnerPlayerIds).toEqual([]);

    const { m, draw, puzzle } = setup(3);
    draw("p1", puzzle.solution.slice(0, 6));
    act(m, "p1", LOOP_ACTIONS.giveUp);
    draw("p2", puzzle.solution.slice(0, 2));
    act(m, "p2", LOOP_ACTIONS.proposeEnd);
    act(m, "p3", LOOP_ACTIONS.voteEnd, { agree: true });
    expect(m.isOver()?.ranking[0]).toMatchObject({ playerId: "p1", rank: 1 });
    expect(m.isOver()?.winnerPlayerIds).toEqual([]);

    // the single leader still solving when the vote stops it wins
    const live = setup(3);
    live.draw("p2", live.puzzle.solution.slice(0, 3));
    act(live.m, "p1", LOOP_ACTIONS.proposeEnd);
    act(live.m, "p3", LOOP_ACTIONS.voteEnd, { agree: true });
    expect(live.m.isOver()?.winnerPlayerIds).toEqual(["p2"]);
  });

  it("finish first: the first finish ends the game; the rest rank by right lines", () => {
    const { m, puzzle, draw, solve, pub } = setup(3, { finish: "first", size: 7 });
    expect(pub().finish).toBe("first");
    draw("p1", puzzle.solution.slice(0, 3));
    draw("p3", puzzle.solution.slice(0, 9));
    solve("p2");
    expect(pub().phase).toBe("over");
    expect(m.isOver()?.ranking.map((r) => [r.playerId, r.rank])).toEqual([
      ["p2", 1],
      ["p3", 2],
      ["p1", 3],
    ]);
    expect(pub().players.find((p) => p.playerId === "p3")?.progress).toBeGreaterThan(0);
  });

  it("bots: 1–8 players on every size finish the race", () => {
    for (const n of LOOP_SIZES) {
      for (let count = 1; count <= 8; count += 3) {
        const { m, solve } = setup(count, { size: n }, `bot${n}${count}`);
        for (let i = count; i >= 1; i -= 1) solve(`p${i}`);
        expect(m.isOver()?.ranking[0]?.playerId).toBe(`p${count}`);
      }
    }
  });
});

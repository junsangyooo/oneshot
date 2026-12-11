import { describe, expect, it } from "vitest";
import type { PublicPlayerState, SudokuDifficulty, SudokuOptions } from "@oneshot/shared";
import {
  SUDOKU_ACTIONS,
  SUDOKU_PEERS,
  SUDOKU_UNITS,
  defaultSudokuOptions,
  gameCatalog,
  isSudokuNotePayload,
  isSudokuPlacePayload,
  sudokuBox,
  sudokuCandidateMask,
  sudokuCol,
  sudokuConflicts,
  sudokuHasNote,
  sudokuIndex,
  sudokuNoteDigits,
  sudokuRemainingCounts,
  sudokuRow,
  sudokuSetNote,
  sudokuToggleNote,
} from "@oneshot/shared";
import { getGameModule } from "../src/games/registry";
import { SudokuModule } from "../src/games/sudoku/SudokuModule";
import { generateSudoku } from "../src/games/sudoku/sudokuGenerator";
import {
  countSolutions,
  gradePuzzle,
  isConsistent,
  solvableAtLevel,
  solveUnique,
  techniqueLevel,
} from "../src/games/sudoku/sudokuSolver";

const DIFFICULTIES: SudokuDifficulty[] = ["easy", "medium", "hard", "expert"];
const SEEDS = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"];

const makePlayers = (count: number): PublicPlayerState[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `player-${index + 1}`,
    nickname: `P${index + 1}`,
    avatarKey: `shot-${index + 1}`,
    themeId: index % 2 === 0 ? "cyber" : "cozy",
    seatIndex: index,
    isHost: index === 0,
    connectionStatus: "online" as const,
    joinedAt: index,
    lastSeenAt: index,
  }));

const act = (module: SudokuModule, playerId: string, type: string, payload?: unknown) =>
  module.handleAction({ playerId, action: { type, payload, clientActionId: "t" }, isHost: false });

const startGame = (count: number, options: Partial<SudokuOptions> = {}, seed = "seed") => {
  const module = new SudokuModule();
  const players = makePlayers(count);
  module.start({ players, options: { ...defaultSudokuOptions, ...options }, randomSeed: seed });
  // The test derives the answer the same way a (very patient) player would:
  // by solving the public givens. The module never hands it out.
  const solution = solveUnique(module.getPublicState().givens)!;
  return { module, players, solution };
};

const rc = (index: number) => ({ row: sudokuRow(index), col: sudokuCol(index) });
const emptyCells = (module: SudokuModule) =>
  module.getPublicState().cells.flatMap((value, index) => (value === 0 ? [index] : []));
const wrongValue = (solution: number[], index: number, skip: number[] = []) =>
  [1, 2, 3, 4, 5, 6, 7, 8, 9].find((d) => d !== solution[index] && !skip.includes(d))!;
const place = (module: SudokuModule, playerId: string, index: number, value: number) =>
  act(module, playerId, SUDOKU_ACTIONS.place, { ...rc(index), value });

describe("sudoku shared helpers", () => {
  it("has 27 units and 20 peers per cell", () => {
    expect(SUDOKU_UNITS).toHaveLength(27);
    for (const unit of SUDOKU_UNITS) expect(new Set(unit).size).toBe(9);
    for (let i = 0; i < 81; i += 1) {
      expect(SUDOKU_PEERS[i]).toHaveLength(20);
      expect(SUDOKU_PEERS[i]).not.toContain(i);
    }
    expect(sudokuIndex(4, 7)).toBe(43);
    expect([sudokuRow(43), sudokuCol(43), sudokuBox(43)]).toEqual([4, 7, 5]);
  });

  it("note bitmask helpers round-trip", () => {
    let mask = 0;
    mask = sudokuSetNote(mask, 3, true);
    mask = sudokuToggleNote(mask, 9);
    expect(sudokuNoteDigits(mask)).toEqual([3, 9]);
    expect(sudokuHasNote(mask, 3)).toBe(true);
    mask = sudokuSetNote(mask, 3, false);
    expect(sudokuNoteDigits(mask)).toEqual([9]);
  });

  it("validates payload shapes", () => {
    expect(isSudokuPlacePayload({ row: 0, col: 8, value: 9 })).toBe(true);
    for (const bad of [null, 1, {}, { row: 9, col: 0, value: 1 }, { row: 0, col: 0, value: 0 },
      { row: 0, col: 0, value: 10 }, { row: 1.5, col: 0, value: 1 }, { row: "1", col: 0, value: 1 }]) {
      expect(isSudokuPlacePayload(bad)).toBe(false);
    }
    expect(isSudokuNotePayload({ row: 0, col: 0, value: 1, on: true })).toBe(true);
    expect(isSudokuNotePayload({ row: 0, col: 0, value: 1, on: "yes" })).toBe(false);
  });

  it("counts remaining digits, conflicts and candidates", () => {
    const cells = Array<number>(81).fill(0);
    cells[0] = 5;
    cells[40] = 5;
    expect(sudokuRemainingCounts(cells)[4]).toBe(7);
    expect(sudokuConflicts(cells, 8, 5)).toEqual([0]);
    expect(sudokuCandidateMask(cells, 8) & (1 << 4)).toBe(0);
    expect(sudokuCandidateMask(cells, 80)).toBe(0x1ff);
  });
});

describe("sudoku generator", () => {
  it("produces a uniquely solvable puzzle of the requested grade for every difficulty", () => {
    for (const difficulty of DIFFICULTIES) {
      for (const seed of SEEDS) {
        const g = generateSudoku(seed, difficulty);
        expect(isConsistent(g.solution)).toBe(true);
        expect(g.solution.every((v) => v >= 1 && v <= 9)).toBe(true);
        expect(countSolutions(g.puzzle, 2)).toBe(1);
        expect(solveUnique(g.puzzle)).toEqual(g.solution);
        g.puzzle.forEach((v, i) => expect(v === 0 || v === g.solution[i]).toBe(true));
        expect(g.grade).toBe(gradePuzzle(g.puzzle));
        expect(g.grade, `${difficulty}/${seed}`).toBe(difficulty);
        expect(g.clues).toBe(g.puzzle.filter((v) => v !== 0).length);
      }
    }
  });

  it("grades by technique: easy needs only singles, harder grades need more", () => {
    for (const seed of SEEDS) {
      expect(solvableAtLevel(generateSudoku(seed, "easy").puzzle, 1)).toBe(true);
      const medium = generateSudoku(seed, "medium").puzzle;
      expect(solvableAtLevel(medium, 1)).toBe(false);
      expect(solvableAtLevel(medium, 2)).toBe(true);
      const hard = generateSudoku(seed, "hard").puzzle;
      expect(techniqueLevel(hard)).toBe(3);
      expect(techniqueLevel(generateSudoku(seed, "expert").puzzle)).toBe(4);
    }
  });

  it("easier puzzles keep more clues", () => {
    const clues = (d: SudokuDifficulty) => generateSudoku("clues", d).clues;
    expect(clues("easy")).toBeGreaterThan(clues("medium"));
    expect(clues("medium")).toBeGreaterThan(clues("hard"));
  });

  it("is deterministic per seed and differs across seeds", () => {
    for (const difficulty of DIFFICULTIES) {
      const a = generateSudoku("same-seed", difficulty);
      const b = generateSudoku("same-seed", difficulty);
      expect(a).toEqual(b);
      expect(generateSudoku("other-seed", difficulty).solution).not.toEqual(a.solution);
    }
  });

  it("generates fast", () => {
    for (const difficulty of DIFFICULTIES) {
      const started = performance.now();
      for (let i = 0; i < 5; i += 1) generateSudoku(`speed-${i}`, difficulty);
      expect((performance.now() - started) / 5).toBeLessThan(1000);
    }
  });

  it("the brute-force counter detects multiple and zero solutions", () => {
    expect(countSolutions(Array<number>(81).fill(0), 2)).toBe(2);
    const broken = Array<number>(81).fill(0);
    broken[0] = 5;
    broken[1] = 5;
    expect(countSolutions(broken, 2)).toBe(0);
    expect(solveUnique(broken)).toBeNull();
  });
});

describe("SudokuModule", () => {
  it("is registered and in the catalog", () => {
    expect(getGameModule("sudoku")).toBeInstanceOf(SudokuModule);
    const item = gameCatalog.find((g) => g.id === "sudoku")!;
    expect(item).toMatchObject({ minPlayers: 1, maxPlayers: 8, complexity: 2, status: "available" });
    expect(item.defaultOptions).toEqual(defaultSudokuOptions);
  });

  it("starts with a sane public state and sanitizes hostile options", () => {
    const module = new SudokuModule();
    module.start({
      players: makePlayers(3),
      options: { difficulty: "nope", mistakeLimit: -4, hints: 999, showTimer: "x" } as unknown as SudokuOptions,
      randomSeed: "opt",
    });
    const pub = module.getPublicState();
    expect(pub.phase).toBe("play");
    expect(pub.difficulty).toBe("medium");
    // QA#25: an out-of-range limit is the default (3), not "unlimited"
    expect(pub.mistakeLimit).toBe(3);
    expect(pub.hintsLeft).toBe(9);
    expect(pub.showTimer).toBe(true);
    expect(pub.givens).toHaveLength(81);
    expect(pub.cells).toEqual(pub.givens);
    expect(pub.filledBy.every((by) => by === null)).toBe(true);
    expect(pub.remaining).toEqual(sudokuRemainingCounts(pub.givens));
    expect(pub.remaining.reduce((a, b) => a + b, 0)).toBe(pub.emptyCount);
    expect(pub.players.map((p) => p.playerId)).toEqual(["player-1", "player-2", "player-3"]);
    expect(pub.startedAt).toBeGreaterThan(0);
  });

  it("is deterministic for a seed", () => {
    expect(startGame(2, {}, "det").module.getPublicState().givens).toEqual(
      startGame(4, {}, "det").module.getPublicState().givens,
    );
  });

  it("a correct placement fills the cell permanently and credits the player", () => {
    const { module, solution } = startGame(2);
    const index = emptyCells(module)[0]!;
    const before = module.getPublicState();
    expect(place(module, "player-2", index, solution[index]!).ok).toBe(true);
    const pub = module.getPublicState();
    expect(pub.cells[index]).toBe(solution[index]);
    expect(pub.filledBy[index]).toBe("player-2");
    expect(pub.givens[index]).toBe(0);
    expect(pub.mistakes).toBe(0);
    expect(pub.emptyCount).toBe(before.emptyCount - 1);
    expect(pub.remaining[solution[index]! - 1]).toBe(before.remaining[solution[index]! - 1]! - 1);
    expect(pub.players.find((p) => p.playerId === "player-2")!.placed).toBe(1);
    expect(pub.lastPlacement).toMatchObject({ playerId: "player-2", ...rc(index), value: solution[index], hint: false });
    expect(module.getStateFor("player-2").lastResult).toMatchObject({ kind: "placed" });
  });

  it("a wrong placement is not placed, costs a shared life and is announced to everyone", () => {
    const { module, solution } = startGame(2);
    const index = emptyCells(module)[0]!;
    const bad = wrongValue(solution, index);
    const result = place(module, "player-1", index, bad);
    expect(result.ok).toBe(true);
    const pub = module.getPublicState();
    expect(pub.cells[index]).toBe(0);
    expect(pub.filledBy[index]).toBeNull();
    expect(pub.mistakes).toBe(1);
    expect(pub.lastMistake).toMatchObject({ playerId: "player-1", ...rc(index), value: bad });
    expect(pub.wrongMasks[index]).toBe(1 << (bad - 1));
    expect(pub.players[0]!.mistakes).toBe(1);
    expect(module.getStateFor("player-1").lastResult).toMatchObject({ kind: "wrong", value: bad });

    // Re-trying a digit everyone already saw fail is soft — no second life lost.
    expect(place(module, "player-2", index, bad).ok).toBe(true);
    expect(module.getPublicState().mistakes).toBe(1);
    expect(module.getStateFor("player-2").lastResult).toMatchObject({ kind: "knownWrong" });

    // Once the cell is filled the wrong marks are gone.
    place(module, "player-2", index, solution[index]!);
    expect(module.getPublicState().wrongMasks[index]).toBe(0);
  });

  it("concurrent placement: first wins, second gets a soft alreadyFilled (not a mistake)", () => {
    const { module, solution } = startGame(3);
    const index = emptyCells(module)[0]!;
    expect(place(module, "player-1", index, solution[index]!).ok).toBe(true);
    // Second player races the same cell — once with the right digit, once with a wrong one.
    const second = place(module, "player-2", index, solution[index]!);
    const third = place(module, "player-3", index, wrongValue(solution, index));
    expect(second.ok).toBe(true);
    expect(third.ok).toBe(true);
    const pub = module.getPublicState();
    expect(pub.filledBy[index]).toBe("player-1");
    expect(pub.mistakes).toBe(0);
    expect(pub.players.map((p) => p.placed)).toEqual([1, 0, 0]);
    expect(module.getStateFor("player-2").lastResult).toMatchObject({ kind: "alreadyFilled" });
    expect(module.getStateFor("player-3").lastResult).toMatchObject({ kind: "alreadyFilled" });
    // Givens are "already filled" too.
    const given = pub.givens.findIndex((v) => v !== 0);
    place(module, "player-2", given, wrongValue(solution, given));
    expect(module.getPublicState().mistakes).toBe(0);
  });

  it("rejects malformed payloads, unknown actions and outsiders without side effects", () => {
    const { module } = startGame(2);
    const before = JSON.stringify(module.getPublicState());
    for (const payload of [undefined, null, "x", {}, { row: -1, col: 0, value: 1 }, { row: 0, col: 9, value: 1 },
      { row: 0, col: 0, value: 0 }, { row: 0, col: 0, value: 1.5 }, { row: 0, col: 0, value: "1" }]) {
      expect(act(module, "player-1", SUDOKU_ACTIONS.place, payload).ok).toBe(false);
      expect(act(module, "player-1", SUDOKU_ACTIONS.note, payload).ok).toBe(false);
    }
    expect(act(module, "player-1", SUDOKU_ACTIONS.clearNotes, { row: 0 }).ok).toBe(false);
    expect(act(module, "player-1", SUDOKU_ACTIONS.hint, { row: 99, col: 0 }).ok).toBe(false);
    expect(act(module, "player-1", "sudoku:nope").ok).toBe(false);
    expect(act(module, "stranger", SUDOKU_ACTIONS.place, { row: 0, col: 0, value: 1 }).ok).toBe(false);
    expect(JSON.stringify(module.getPublicState())).toBe(before);
  });

  it("notes are per player and private", () => {
    const { module } = startGame(2);
    const index = emptyCells(module)[0]!;
    act(module, "player-1", SUDOKU_ACTIONS.note, { ...rc(index), value: 4 }); // toggle on
    act(module, "player-1", SUDOKU_ACTIONS.note, { ...rc(index), value: 7, on: true });
    act(module, "player-1", SUDOKU_ACTIONS.note, { ...rc(index), value: 7, on: true }); // idempotent
    expect(sudokuNoteDigits(module.getStateFor("player-1").notes[index]!)).toEqual([4, 7]);
    expect(module.getStateFor("player-2").notes.every((mask) => mask === 0)).toBe(true);
    expect(JSON.stringify(module.getPublicState())).not.toContain("notes");
    act(module, "player-1", SUDOKU_ACTIONS.note, { ...rc(index), value: 4 }); // toggle off
    expect(sudokuNoteDigits(module.getStateFor("player-1").notes[index]!)).toEqual([7]);
    act(module, "player-1", SUDOKU_ACTIONS.clearNotes, rc(index));
    expect(module.getStateFor("player-1").notes[index]).toBe(0);
    // No notes on filled cells.
    const given = module.getPublicState().givens.findIndex((v) => v !== 0);
    expect(act(module, "player-1", SUDOKU_ACTIONS.note, { ...rc(given), value: 1 }).ok).toBe(false);
  });

  it("a correct placement auto-clears that digit from EVERY player's notes in row/col/box", () => {
    const { module, players, solution } = startGame(3);
    const empties = emptyCells(module);
    const index = empties[0]!;
    const value = solution[index]!;
    const other = value === 9 ? 1 : value + 1;
    const peers = empties.filter((i) => SUDOKU_PEERS[index]!.includes(i));
    const strangers = empties.filter((i) => i !== index && !SUDOKU_PEERS[index]!.includes(i));
    expect(peers.length).toBeGreaterThan(0);
    expect(strangers.length).toBeGreaterThan(0);
    for (const p of players) {
      for (const cell of [index, ...peers, ...strangers]) {
        act(module, p.id, SUDOKU_ACTIONS.note, { ...rc(cell), value, on: true });
        act(module, p.id, SUDOKU_ACTIONS.note, { ...rc(cell), value: other, on: true });
      }
    }
    // A wrong guess must not touch anyone's notes.
    place(module, "player-1", index, wrongValue(solution, index));
    expect(sudokuHasNote(module.getStateFor("player-2").notes[index]!, value)).toBe(true);

    place(module, "player-1", index, value);
    for (const p of players) {
      const notes = module.getStateFor(p.id).notes;
      expect(notes[index]).toBe(0); // filled cell: all notes gone
      for (const peer of peers) {
        expect(sudokuHasNote(notes[peer]!, value)).toBe(false);
        expect(sudokuHasNote(notes[peer]!, other)).toBe(true); // other digits untouched
      }
      for (const far of strangers) expect(sudokuHasNote(notes[far]!, value)).toBe(true); // unrelated cells untouched
    }
  });

  it("loses when shared mistakes reach the limit", () => {
    const { module, solution } = startGame(2, { mistakeLimit: 3 });
    const [a, b] = emptyCells(module);
    place(module, "player-1", a!, wrongValue(solution, a!));
    place(module, "player-2", b!, wrongValue(solution, b!));
    expect(module.isOver()).toBeNull();
    expect(module.getPublicState().phase).toBe("play");
    const second = wrongValue(solution, a!, [wrongValue(solution, a!)]);
    place(module, "player-2", a!, second);
    const pub = module.getPublicState();
    expect(pub.phase).toBe("lost");
    expect(pub.mistakes).toBe(3);
    expect(pub.endedAt).not.toBeNull();
    expect(pub.solution).toEqual(solution); // revealed only after the end
    const result = module.isOver()!;
    expect(result.winnerPlayerIds).toEqual([]);
    expect(result.ranking.map((r) => r.playerId)).toEqual(["player-1", "player-2"]);
    expect(result.ranking.map((r) => r.scoreDelta)).toEqual([-1, -2]);
    // Nothing is accepted after the end.
    // QA#17: a late input is stale (clients swallow it), not an error toast
    expect(place(module, "player-1", b!, solution[b!]!)).toMatchObject({ ok: false, code: "STALE_ACTION" });
    expect(act(module, "player-1", SUDOKU_ACTIONS.note, { ...rc(b!), value: 1 })).toMatchObject({
      ok: false,
      code: "STALE_ACTION",
    });
  });

  it("mistakeLimit 0 is unlimited", () => {
    const { module, solution } = startGame(1, { mistakeLimit: 0 });
    for (const index of emptyCells(module).slice(0, 12)) place(module, "player-1", index, wrongValue(solution, index));
    expect(module.getPublicState().mistakes).toBe(12);
    expect(module.getPublicState().phase).toBe("play");
    expect(module.isOver()).toBeNull();
  });

  it("hints reveal a correct cell from the shared budget and are nobody's contribution", () => {
    const { module, solution } = startGame(2, { hints: 2 });
    const target = emptyCells(module)[3]!;
    const neighbour = emptyCells(module).find((i) => SUDOKU_PEERS[target]!.includes(i))!;
    act(module, "player-2", SUDOKU_ACTIONS.note, { ...rc(neighbour), value: solution[target]!, on: true });
    expect(act(module, "player-1", SUDOKU_ACTIONS.hint, rc(target)).ok).toBe(true);
    let pub = module.getPublicState();
    expect(pub.cells[target]).toBe(solution[target]);
    expect(pub.filledBy[target]).toBeNull();
    expect(pub.hintCells).toEqual([target]);
    expect(pub.hintsLeft).toBe(1);
    expect(pub.players[0]).toMatchObject({ placed: 0, hints: 1 });
    expect(pub.lastPlacement).toMatchObject({ hint: true, ...rc(target) });
    expect(sudokuHasNote(module.getStateFor("player-2").notes[neighbour]!, solution[target]!)).toBe(false);
    // A hint on a filled cell is rejected and does not burn the budget.
    expect(act(module, "player-1", SUDOKU_ACTIONS.hint, rc(target)).ok).toBe(false);
    expect(module.getPublicState().hintsLeft).toBe(1);
    // No payload: the server picks an empty cell.
    expect(act(module, "player-2", SUDOKU_ACTIONS.hint).ok).toBe(true);
    pub = module.getPublicState();
    expect(pub.hintCells).toHaveLength(2);
    expect(pub.hintsLeft).toBe(0);
    expect(act(module, "player-2", SUDOKU_ACTIONS.hint).ok).toBe(false);
    for (const cell of pub.hintCells) expect(pub.cells[cell]).toBe(solution[cell]);
  });

  it("never exposes the solution in public or private state while playing", () => {
    for (const difficulty of DIFFICULTIES) {
      const { module, players, solution } = startGame(4, { difficulty }, `secret-${difficulty}`);
      const check = () => {
        const pub = module.getPublicState();
        expect(pub.solution).toBeNull();
        const blobs = [JSON.stringify(pub), ...players.map((p) => JSON.stringify(module.getStateFor(p.id)))];
        const needle = JSON.stringify(solution).slice(1, -1);
        for (const blob of blobs) expect(blob).not.toContain(needle);
        // No 81-long array anywhere carries the answer for still-empty cells.
        const scan = (value: unknown): void => {
          if (Array.isArray(value)) {
            if (value.length === 81 && value.every((v) => typeof v === "number")) {
              const leaks = pub.cells.filter((cell, i) => cell === 0 && value[i] === solution[i]).length;
              expect(leaks).toBe(0);
            }
            value.forEach(scan);
          } else if (value && typeof value === "object") {
            Object.values(value).forEach(scan);
          }
        };
        scan(pub);
        for (const p of players) scan(module.getStateFor(p.id));
      };
      check();
      const empties = emptyCells(module);
      place(module, "player-1", empties[0]!, solution[empties[0]!]!);
      place(module, "player-2", empties[1]!, wrongValue(solution, empties[1]!));
      act(module, "player-3", SUDOKU_ACTIONS.hint);
      check();
    }
  });

  it("bots of every size finish a whole game and win together", () => {
    for (const count of [1, 2, 5, 8]) {
      const { module, players, solution } = startGame(count, { difficulty: "easy" }, `bots-${count}`);
      const empties = emptyCells(module);
      empties.forEach((index, turn) => {
        expect(module.isOver()).toBeNull();
        expect(place(module, players[turn % count]!.id, index, solution[index]!).ok).toBe(true);
      });
      const pub = module.getPublicState();
      expect(pub.phase).toBe("won");
      expect(pub.cells).toEqual(solution);
      expect(pub.emptyCount).toBe(0);
      expect(pub.remaining).toEqual(Array(9).fill(0));
      expect(pub.players.reduce((sum, p) => sum + p.placed, 0)).toBe(empties.length);
      const result = module.isOver()!;
      expect(result.canceled).toBeUndefined();
      expect([...result.winnerPlayerIds].sort()).toEqual(players.map((p) => p.id).sort());
      expect(result.ranking).toHaveLength(count);
      expect(result.ranking[0]!.rank).toBe(1);
    }
  });

  it("ranks by contribution (placed − mistakes), ties share a rank", () => {
    const { module, solution } = startGame(3, { mistakeLimit: 0, difficulty: "easy" });
    const empties = emptyCells(module);
    // player-3 makes one mistake; then p1 gets the lion's share.
    place(module, "player-3", empties[0]!, wrongValue(solution, empties[0]!));
    empties.forEach((index, i) => {
      const who = i < 2 ? "player-2" : i < 4 ? "player-3" : "player-1";
      place(module, who, index, solution[index]!);
    });
    const result = module.isOver()!;
    expect(result.ranking.map((r) => r.playerId)).toEqual(["player-1", "player-2", "player-3"]);
    expect(result.ranking.map((r) => r.scoreDelta)).toEqual([empties.length - 4, 2, 1]);
    expect(result.ranking.map((r) => r.rank)).toEqual([1, 2, 3]);
  });

  it("kick: filled cells stay, no ghost id remains, and the game keeps going to the end", () => {
    const { module, solution } = startGame(3, { difficulty: "easy" });
    const empties = emptyCells(module);
    place(module, "player-2", empties[0]!, solution[empties[0]!]!);
    place(module, "player-2", empties[1]!, wrongValue(solution, empties[1]!));
    act(module, "player-2", SUDOKU_ACTIONS.note, { ...rc(empties[2]!), value: 1, on: true });
    place(module, "player-2", empties[3]!, solution[empties[3]!]!); // lastPlacement = player-2

    module.onPlayerRemoved("player-2");
    let pub = module.getPublicState();
    expect(pub.cells[empties[0]!]).toBe(solution[empties[0]!]); // their work stays
    expect(pub.cells[empties[3]!]).toBe(solution[empties[3]!]);
    expect(pub.mistakes).toBe(1); // the shared life stays spent
    expect(JSON.stringify(pub)).not.toContain("player-2");
    expect(pub.players.map((p) => p.playerId)).toEqual(["player-1", "player-3"]);
    expect(pub.phase).toBe("play");
    // The removed player can no longer act; their private state is empty.
    expect(place(module, "player-2", empties[4]!, solution[empties[4]!]!).ok).toBe(false);
    expect(module.getStateFor("player-2")).toEqual({ notes: Array(81).fill(0), lastResult: null });

    // Temporary drops are harmless too; the others finish the board.
    module.onPlayerLeave("player-3");
    for (const index of emptyCells(module)) place(module, "player-1", index, solution[index]!);
    module.onPlayerReturn("player-3");
    pub = module.getPublicState();
    expect(pub.phase).toBe("won");
    const result = module.isOver()!;
    expect(result.ranking.map((r) => r.playerId)).toEqual(["player-1", "player-3"]);
    expect(result.winnerPlayerIds).toEqual(["player-1", "player-3"]);
    expect(JSON.stringify(result)).not.toContain("player-2");
  });

  it("kicking a player after the game ended scrubs them from the result", () => {
    const { module, solution } = startGame(2, { mistakeLimit: 1 });
    const index = emptyCells(module)[0]!;
    place(module, "player-2", index, wrongValue(solution, index));
    expect(module.getPublicState().phase).toBe("lost");
    module.onPlayerRemoved("player-2");
    expect(JSON.stringify(module.isOver())).not.toContain("player-2");
    expect(JSON.stringify(module.getPublicState())).not.toContain("player-2");
  });

  it("solo player can be the last one standing after everyone else is kicked", () => {
    const { module, solution } = startGame(8, { difficulty: "easy" });
    for (let i = 2; i <= 8; i += 1) module.onPlayerRemoved(`player-${i}`);
    for (const index of emptyCells(module)) place(module, "player-1", index, solution[index]!);
    expect(module.isOver()!.winnerPlayerIds).toEqual(["player-1"]);
  });
});

describe("Sudoku — QA#25 mistake limit out of range", () => {
  it("a negative or oversized mistakeLimit falls back to the default instead of unlimited / the cap", () => {
    for (const mistakeLimit of [-1, -4, 11, 999, 2.5]) {
      const { module } = startGame(1, { mistakeLimit });
      expect(module.getPublicState().mistakeLimit, String(mistakeLimit)).toBe(defaultSudokuOptions.mistakeLimit);
    }
    expect(startGame(1, { mistakeLimit: 0 }).module.getPublicState().mistakeLimit).toBe(0);
    expect(startGame(1, { mistakeLimit: 10 }).module.getPublicState().mistakeLimit).toBe(10);
  });
});

describe("Sudoku — stop vote (UX QA sudoku F5)", () => {
  const vote = (module: SudokuModule, playerId: string, agree: boolean) =>
    act(module, playerId, SUDOKU_ACTIONS.voteEnd, { agree });

  it("a majority of the connected players stops the game and reveals the solution", () => {
    const { module } = startGame(3);
    expect(act(module, "player-1", SUDOKU_ACTIONS.proposeEnd).ok).toBe(true);
    expect(module.getPublicState().endVote).toMatchObject({ proposedBy: "player-1", agreeCount: 1, connectedCount: 3, needed: 2 });
    expect(module.isOver()).toBeNull();
    vote(module, "player-2", true);
    const pub = module.getPublicState();
    expect(pub.phase).toBe("lost");
    expect(pub.stopped).toBe(true);
    expect(pub.endVote).toBeNull();
    expect(pub.solution).toHaveLength(81);
    expect(module.isOver()).toMatchObject({ winnerPlayerIds: [] });
  });

  it("solo: asking is enough", () => {
    const { module } = startGame(1);
    act(module, "player-1", SUDOKU_ACTIONS.proposeEnd);
    expect(module.getPublicState()).toMatchObject({ phase: "lost", stopped: true });
  });

  it("a rejected vote closes and starts a cooldown", () => {
    const { module } = startGame(3);
    act(module, "player-1", SUDOKU_ACTIONS.proposeEnd);
    vote(module, "player-2", false);
    vote(module, "player-3", false);
    const pub = module.getPublicState();
    expect(pub.phase).toBe("play");
    expect(pub.endVote).toBeNull();
    expect(pub.endVoteCooldownUntil).toBeGreaterThan(Date.now());
    expect(act(module, "player-1", SUDOKU_ACTIONS.proposeEnd)).toMatchObject({ ok: false, detail: { key: "voteCooldown" } });
  });

  it("a disconnected player does not deadlock the vote: the base is the connected players", () => {
    const { module } = startGame(3);
    module.onPlayerLeave("player-3");
    act(module, "player-1", SUDOKU_ACTIONS.proposeEnd);
    expect(module.getPublicState().endVote).toMatchObject({ connectedCount: 2, needed: 2 });
    vote(module, "player-2", true);
    expect(module.getPublicState().phase).toBe("lost");
  });

  it("a voter dropping mid-vote re-counts it (2 of 4 → 2 of 3 passes)", () => {
    const { module } = startGame(4);
    act(module, "player-1", SUDOKU_ACTIONS.proposeEnd);
    vote(module, "player-2", true);
    expect(module.getPublicState().phase).toBe("play"); // 2 of 4 needs 3
    module.onPlayerLeave("player-4");
    expect(module.getPublicState().phase).toBe("lost"); // 2 of 3
  });

  it("kicking the proposer leaves no ghost; kicking a no-voter can pass it", () => {
    const first = startGame(3).module;
    act(first, "player-1", SUDOKU_ACTIONS.proposeEnd);
    first.onPlayerRemoved("player-1");
    expect(first.getPublicState().endVote).toBeNull();
    expect(JSON.stringify(first.getPublicState())).not.toContain("player-1");

    const second = startGame(4).module;
    act(second, "player-1", SUDOKU_ACTIONS.proposeEnd);
    vote(second, "player-2", true);
    second.onPlayerRemoved("player-4");
    expect(second.getPublicState().phase).toBe("lost");
  });

  it("the board keeps working while a vote is open, and winning closes it", () => {
    const { module, solution } = startGame(3, { difficulty: "easy" });
    act(module, "player-1", SUDOKU_ACTIONS.proposeEnd);
    for (const index of emptyCells(module)) place(module, "player-2", index, solution[index]!);
    const pub = module.getPublicState();
    expect(pub.phase).toBe("won");
    expect(pub.endVote).toBeNull();
    expect(pub.stopped).toBe(false);
  });
});

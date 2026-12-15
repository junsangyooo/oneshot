import { describe, expect, it } from "vitest";
import { SUDOKU_PEERS, sudokuNoteBit } from "@oneshot/shared";
import { expireOverlay, newlyFilled, settleOverlay, shownNotes, stripPlaced } from "./noteSync";
import type { NoteOverlay } from "./noteSync";

/* The board shows the server's notes with my unconfirmed edits on top. These
   are the ways a correct placement reaches the screen; in none of them may the
   placed digit stay as a note in its row / column / box. */

const empty = (): number[] => Array<number>(81).fill(0);
const bit = sudokuNoteBit;

/** what the server does on a correct placement (SudokuModule.fill) */
const serverFill = (cells: number[], notes: number[], index: number, value: number) => {
  const nextCells = [...cells];
  const nextNotes = [...notes];
  nextCells[index] = value;
  nextNotes[index] = 0;
  for (const peer of SUDOKU_PEERS[index]!) nextNotes[peer] = nextNotes[peer]! & ~bit(value);
  return { cells: nextCells, notes: nextNotes };
};

/** one board copy reaching the screen: the same steps as the screen's effect */
const receive = (overlay: NoteOverlay, before: number[] | null, cells: number[], notes: number[]) =>
  settleOverlay(stripPlaced(overlay, newlyFilled(before, cells), cells), notes, cells);

/** no shown note digit equals a digit placed in a peer cell */
const noteClashes = (shown: number[], cells: number[]): string[] => {
  const out: string[] = [];
  shown.forEach((mask, i) => {
    for (const peer of SUDOKU_PEERS[i]!) {
      const v = cells[peer]!;
      if (v && mask & bit(v)) out.push(`cell ${i} still notes ${v} (placed at ${peer})`);
    }
  });
  return out;
};

const A = 0; // r1c1
const B = 4; // r1c5 — same row as A
const C = 40; // r5c5 — same column as B, not a peer of A

describe("sudoku notes after a correct placement", () => {
  it("one placement, nothing unconfirmed: the server copy is shown", () => {
    const notes = empty();
    notes[A] = bit(5) | bit(3);
    const after = serverFill(empty(), notes, B, 5);
    const overlay = receive({}, empty(), after.cells, after.notes);
    const shown = shownNotes(after.notes, overlay, after.cells);
    expect(shown[A]).toBe(bit(3));
    expect(noteClashes(shown, after.cells)).toEqual([]);
  });

  it("an unconfirmed note edit in the row keeps the placed digit out", () => {
    // I just added 3 to A (A had 5): my overlay says {5,3}; then 5 lands at B
    const notes = empty();
    notes[A] = bit(5);
    const overlay: NoteOverlay = { [A]: bit(5) | bit(3) };
    const after = serverFill(empty(), notes, B, 5);
    const next = receive(overlay, empty(), after.cells, after.notes);
    expect(shownNotes(after.notes, next, after.cells)[A]).toBe(bit(3));
  });

  it("two placements rendered as one update (coalesced): both digits leave the overlay", () => {
    // the old code followed only the LAST placement event, so 5 stayed on A
    const notes = empty();
    notes[A] = bit(5) | bit(7);
    const overlay: NoteOverlay = { [A]: bit(5) | bit(7) | bit(2) }; // 2 not confirmed yet
    const one = serverFill(empty(), notes, B, 5);
    const two = serverFill(one.cells, one.notes, 8, 7); // r1c9, same row
    const next = receive(overlay, empty(), two.cells, two.notes);
    const shown = shownNotes(two.notes, next, two.cells);
    expect(shown[A]).toBe(bit(2));
    expect(noteClashes(shown, two.cells)).toEqual([]);
  });

  it("a hint fills a cell the same way (column and box too)", () => {
    const notes = empty();
    notes[C] = bit(9);
    notes[B + 9] = bit(9); // r2c5: same box and column as B
    const overlay: NoteOverlay = { [C]: bit(9) | bit(1), [B + 9]: bit(9) };
    const after = serverFill(empty(), notes, B, 9);
    const next = receive(overlay, empty(), after.cells, after.notes);
    const shown = shownNotes(after.notes, next, after.cells);
    expect(shown[C]).toBe(bit(1));
    expect(shown[B + 9]).toBe(0);
    expect(noteClashes(shown, after.cells)).toEqual([]);
  });

  it("notes on the placed cell itself are gone, and so is my edit there", () => {
    const notes = empty();
    notes[B] = bit(5) | bit(6);
    const overlay: NoteOverlay = { [B]: bit(5) | bit(6) | bit(1) };
    const after = serverFill(empty(), notes, B, 5);
    const next = receive(overlay, empty(), after.cells, after.notes);
    expect(B in next).toBe(false);
    expect(shownNotes(after.notes, next, after.cells)[B]).toBe(0);
  });

  it("an edit the server has caught up with is dropped (it no longer shadows the server)", () => {
    const notes = empty();
    notes[A] = bit(5) | bit(3);
    // my 3 on A was confirmed in the same copy that carried the placement at B
    const overlay: NoteOverlay = { [A]: bit(5) | bit(3) };
    const after = serverFill(empty(), notes, B, 5);
    const next = receive(overlay, empty(), after.cells, after.notes);
    expect(next).toEqual({});
  });

  it("an edit the server never confirmed expires on its own clock, not the latest tap's", () => {
    const overlay: NoteOverlay = { [A]: bit(5), [C]: bit(2) };
    const editedAt = { [A]: 1_000, [C]: 3_000 };
    // the old code: every note tap re-armed one shared timer, so A never expired while I kept noting
    expect(expireOverlay(overlay, editedAt, 3_600, 2_500)).toEqual({ [C]: bit(2) });
    expect(expireOverlay(overlay, editedAt, 5_600, 2_500)).toEqual({});
    expect(expireOverlay(overlay, editedAt, 2_000, 2_500)).toBe(overlay);
  });

  it("a board copy without new cells changes nothing", () => {
    const cells = empty();
    expect(newlyFilled(null, cells)).toEqual([]);
    expect(newlyFilled(cells, cells)).toEqual([]);
    const overlay: NoteOverlay = { [A]: bit(4) };
    expect(stripPlaced(overlay, [], cells)).toBe(overlay);
  });
});

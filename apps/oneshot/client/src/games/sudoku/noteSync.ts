import { SUDOKU_PEERS, sudokuNoteBit } from "@oneshot/shared";

/* My pencil notes as the board shows them: the server's copy, with my own
   unconfirmed note edits (the overlay) on top. Pure functions, so every way a
   placement can reach the screen is covered by a unit test (noteSync.test.ts).

   The server's rule: a correct digit (typed or a hint) clears that digit from
   my notes in its row / column / box, and the filled cell loses all its notes.
   The overlay has to follow the same rule, or an unconfirmed edit keeps a
   digit the server already took away. */

export type NoteOverlay = Record<number, number>;

/** the notes as shown: a filled cell has none; an unconfirmed edit wins */
export const shownNotes = (serverNotes: readonly number[], overlay: NoteOverlay, cells: readonly number[]): number[] =>
  serverNotes.map((mask, i) => (cells[i] !== 0 ? 0 : (overlay[i] ?? mask)));

/** Cells filled since the last board I saw — every one of them, whether they
    came one per update or several in one (two quick taps, a hint and a tap:
    React can render two server updates as one). */
export const newlyFilled = (before: readonly number[] | null, cells: readonly number[]): number[] => {
  if (!before) return [];
  const filled: number[] = [];
  for (let i = 0; i < cells.length; i += 1) if ((before[i] ?? 0) === 0 && (cells[i] ?? 0) !== 0) filled.push(i);
  return filled;
};

/** Apply the server's auto-clear to my unconfirmed edits for each newly filled cell. */
export const stripPlaced = (overlay: NoteOverlay, filled: readonly number[], cells: readonly number[]): NoteOverlay => {
  let next = overlay;
  const edit = () => {
    if (next === overlay) next = { ...overlay };
    return next;
  };
  for (const index of filled) {
    if (index in next) delete edit()[index];
    const bit = sudokuNoteBit(cells[index] ?? 0);
    if (!bit) continue;
    for (const peer of SUDOKU_PEERS[index] ?? []) {
      const mask = next[peer];
      if (mask !== undefined && mask & bit) edit()[peer] = mask & ~bit;
    }
  }
  return next;
};

/** Drop the edits the server's copy now agrees with (and those on filled cells). */
export const settleOverlay = (overlay: NoteOverlay, serverNotes: readonly number[], cells: readonly number[]): NoteOverlay => {
  const done = Object.keys(overlay)
    .map(Number)
    .filter((i) => serverNotes[i] === overlay[i] || (cells[i] ?? 0) !== 0);
  if (done.length === 0) return overlay;
  const next = { ...overlay };
  for (const i of done) delete next[i];
  return next;
};

/** Drop edits older than `maxAge` (the server never answered them): each edit
    ages on its own, so new note taps do not keep an old one alive. */
export const expireOverlay = (
  overlay: NoteOverlay,
  editedAt: Readonly<Record<number, number>>,
  now: number,
  maxAge: number,
): NoteOverlay => {
  const old = Object.keys(overlay)
    .map(Number)
    .filter((i) => now - (editedAt[i] ?? 0) >= maxAge);
  if (old.length === 0) return overlay;
  const next = { ...overlay };
  for (const i of old) delete next[i];
  return next;
};

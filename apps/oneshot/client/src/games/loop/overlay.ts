/* My unconfirmed strokes, line by line. The server's copy of my board wins
   once it has seen every stroke I sent; until then each line I touched shows
   my value — and each line ages on its own, so one stroke the server never
   answered (a lost message) goes back to the server's value instead of
   staying on screen forever. */
export type LineOverlay = Readonly<Record<number, { v: number; at: number }>>;

export const withStroke = (
  overlay: LineOverlay,
  changes: ReadonlyArray<{ e: number; v: number }>,
  at: number,
): LineOverlay => {
  const next: Record<number, { v: number; at: number }> = { ...overlay };
  for (const { e, v } of changes) next[e] = { v, at };
  return next;
};

export const overlayMarks = (server: readonly number[], overlay: LineOverlay): number[] => {
  const marks = [...server];
  for (const [e, { v }] of Object.entries(overlay)) {
    const i = Number(e);
    if (i >= 0 && i < marks.length) marks[i] = v;
  }
  return marks;
};

/** Drop lines older than `maxAge`; the same object when none is. */
export const expireLines = (overlay: LineOverlay, now: number, maxAge: number): LineOverlay => {
  const old = Object.entries(overlay).filter(([, line]) => now - line.at >= maxAge);
  if (old.length === 0) return overlay;
  const next: Record<number, { v: number; at: number }> = { ...overlay };
  for (const [e] of old) delete next[Number(e)];
  return next;
};

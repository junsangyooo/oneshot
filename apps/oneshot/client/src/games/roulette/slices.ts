import { resolveAvatar } from "../../design/avatars";

/* What a slice can carry at each head count: full names up to 8, short names
   up to 16, slice numbers beyond that (with a number list one tap away). */
export type SliceLabelMode = "name" | "short" | "number";
export const sliceLabelMode = (count: number): SliceLabelMode => (count <= 8 ? "name" : count <= 16 ? "short" : "number");

/** first two characters — enough to tell friends apart on a thin slice */
export const shortName = (name: string): string => [...name].slice(0, 2).join("");

/* A slice is filled with its player's character colour. Neighbours that share
   a colour keep it — the divider between them is drawn thicker instead. */
export const sliceColors = (avatarKeys: Array<string | undefined>): Array<{ color: string; thickAfter: boolean }> => {
  const colors = avatarKeys.map((key) => resolveAvatar(key).color);
  return colors.map((color, i) => ({
    color,
    thickAfter: colors.length > 1 && colors[(i + 1) % colors.length] === color,
  }));
};

/* ---- fitting a name into its slice ----
   Labels stay upright while the disc turns, so the room a label has is the
   smaller of the slice's chord at the label radius and the ring it sits in.
   Widths are estimated in em (the label font is fixed in SVG units), and a
   name that does not fit is cut by whole graphemes — an emoji or a Hangul
   syllable is never split — with "…". The numbered list beside / under the
   wheel always carries the full names. */
const graphemes = (text: string): string[] => {
  const Segmenter = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: "grapheme" }) => { segment: (s: string) => Iterable<{ segment: string }> } }).Segmenter;
  if (Segmenter) return [...new Segmenter(undefined, { granularity: "grapheme" }).segment(text)].map((part) => part.segment);
  return [...text];
};
const emWidth = (grapheme: string): number => {
  const code = grapheme.codePointAt(0) ?? 0;
  if (code > 0x2e7f) return 1; // CJK, Hangul, emoji: full width
  if (grapheme === " ") return 0.3;
  if (/[A-Z]/.test(grapheme)) return grapheme === "W" || grapheme === "M" ? 0.95 : 0.72;
  if (/[a-z]/.test(grapheme)) return grapheme === "w" || grapheme === "m" ? 0.85 : /[iljtf]/.test(grapheme) ? 0.36 : 0.58;
  return 0.62;
};
export const textEm = (text: string): number => graphemes(text).reduce((sum, g) => sum + emWidth(g), 0);

/** `text` cut to `maxEm` (never below one grapheme) */
export const fitLabel = (text: string, maxEm: number): string => {
  if (textEm(text) <= maxEm) return text;
  const parts = graphemes(text);
  let out = "";
  let width = 1; // the "…"
  for (const part of parts) {
    const w = emWidth(part);
    if (out !== "" && width + w > maxEm) break;
    out += part;
    width += w;
  }
  return `${out}…`;
};

/** room for an upright label, in SVG units, in a wheel of radius `radius` */
export const sliceLabelRoom = (count: number, labelRadius: number, radius: number): number => {
  if (count <= 1) return radius * 1.7;
  const chord = count === 2 ? radius : 2 * labelRadius * Math.sin(Math.PI / count);
  return Math.max(0, Math.min(chord, 2 * (radius - labelRadius)) - 6);
};

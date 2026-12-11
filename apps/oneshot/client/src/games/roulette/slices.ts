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

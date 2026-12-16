import type { GameManifest } from "../manifest";

export const rummikubManifest: GameManifest = {
  id: "rummikub",
  screen: () => import("./RummikubGameScreen").then((m) => m.RummikubGameScreen),
  glyph: "▤",
  keyLine: 2,
  thumb: true,
  layout: { focus: "table" },
};

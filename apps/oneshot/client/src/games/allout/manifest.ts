import type { GameManifest } from "../manifest";

export const alloutManifest: GameManifest = {
  id: "allout",
  screen: () => import("./AlloutGameScreen").then((m) => m.AlloutGameScreen),
  resultView: () => import("./results").then((m) => m.alloutResultView),
  glyph: "◆",
  keyLine: 3,
  thumb: true,
  layout: { focus: "table" },
};

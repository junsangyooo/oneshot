import type { GameManifest } from "../manifest";

export const rouletteManifest: GameManifest = {
  id: "roulette",
  screen: () => import("./RouletteGameScreen").then((m) => m.RouletteGameScreen),
  glyph: "◉",
  keyLine: 3,
  thumb: true,
  layout: { focus: "stage" },
};

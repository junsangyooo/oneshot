import type { GameManifest } from "../manifest";

export const diceManifest: GameManifest = {
  id: "dice",
  screen: () => import("./DiceGameScreen").then((m) => m.DiceGameScreen),
  resultView: () => import("./results").then((m) => m.diceResultView),
  glyph: "⚄",
  keyLine: 3,
  thumb: true,
  layout: { focus: "stage" },
};

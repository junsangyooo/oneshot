import type { GameManifest } from "../manifest";

export const stopwatchManifest: GameManifest = {
  id: "stopwatch",
  screen: () => import("./StopwatchGameScreen").then((m) => m.StopwatchGameScreen),
  resultView: () => import("./results").then((m) => m.stopwatchResultView),
  glyph: "◷",
  keyLine: 2,
  thumb: true,
  layout: { focus: "board" },
};

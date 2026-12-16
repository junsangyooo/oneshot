import type { GameManifest } from "../manifest";

export const upstageManifest: GameManifest = {
  id: "upstage",
  screen: () => import("./UpstageGameScreen").then((m) => m.UpstageGameScreen),
  resultView: () => import("./results").then((m) => m.upstageResultView),
  glyph: "⛁",
  keyLine: 2,
  thumb: true,
  layout: { focus: "table" },
};

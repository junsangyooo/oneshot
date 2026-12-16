import type { GameManifest } from "../manifest";

export const kinggameManifest: GameManifest = {
  id: "kinggame",
  screen: () => import("./KingGameScreen").then((m) => m.KingGameScreen),
  glyph: "♔",
  adult: true,
  keyLine: 2,
  thumb: true,
  layout: { focus: "seats" },
};

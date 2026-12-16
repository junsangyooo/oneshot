import type { GameManifest } from "../manifest";
import { loadLoopOptions } from "./options";

export const loopManifest: GameManifest = {
  id: "loop",
  screen: () => import("./LoopGameScreen").then((m) => m.LoopGameScreen),
  lobbySetup: () => import("./LoopLobbySetup").then((m) => m.LoopLobbySetup),
  rememberedOptions: () => ({ ...loadLoopOptions() }),
  resultView: () => import("./results").then((m) => m.loopResultView),
  glyph: "⬚",
  keyLine: 3,
  thumb: true,
  layout: { focus: "board" },
};

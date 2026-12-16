import type { GameManifest } from "../manifest";
import { rememberedGomokuOptions } from "./options";

export const gomokuManifest: GameManifest = {
  id: "gomoku",
  screen: () => import("./GomokuGameScreen").then((m) => m.GomokuGameScreen),
  resultScreen: () => import("./GomokuResult").then((m) => m.GomokuResultScreen),
  lobbySetup: () => import("./GomokuLobbySetup").then((m) => m.GomokuLobbySetup),
  rememberedOptions: rememberedGomokuOptions,
  glyph: "●",
  keyLine: 3,
  thumb: true,
  layout: { focus: "duel" },
};

import type { GameManifest } from "../manifest";
import { rememberedChessOptions } from "./options";

export const chessManifest: GameManifest = {
  id: "chess",
  screen: () => import("./ChessGameScreen").then((m) => m.ChessGameScreen),
  resultScreen: () => import("./ChessResult").then((m) => m.ChessResultScreen),
  lobbySetup: () => import("./ChessLobbySetup").then((m) => m.ChessLobbySetup),
  rememberedOptions: rememberedChessOptions,
  glyph: "♞",
  keyLine: 3,
  thumb: true,
  layout: { focus: "duel" },
};

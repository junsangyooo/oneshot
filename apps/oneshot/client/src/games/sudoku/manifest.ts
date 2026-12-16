import type { GameManifest } from "../manifest";
import { loadSudokuOptions } from "./options";

export const sudokuManifest: GameManifest = {
  id: "sudoku",
  screen: () => import("./SudokuGameScreen").then((m) => m.SudokuGameScreen),
  lobbySetup: () => import("./SudokuLobbySetup").then((m) => m.SudokuLobbySetup),
  rememberedOptions: () => ({ ...loadSudokuOptions() }),
  resultView: () => import("./results").then((m) => m.sudokuResultView),
  glyph: "▦",
  keyLine: 3,
  thumb: true,
  layout: { focus: "board" },
};

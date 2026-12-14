import type { GameId } from "@oneshot/shared";
import type { GameModuleFactory } from "./GameModule";
import { AlloutModule } from "./allout/AlloutModule";
import { ChessModule } from "./chess/ChessModule";
import { DiceModule } from "./dice/DiceModule";
import { GomokuModule } from "./gomoku/GomokuModule";
import { FoolLiarModule } from "./fool-liar/FoolLiarModule";
import { KingGameModule } from "./kinggame/KingGameModule";
import { LiarModule } from "./liar/LiarModule";
import { RouletteModule } from "./roulette/RouletteModule";
import { RummikubModule } from "./rummikub/RummikubModule";
import { SudokuModule } from "./sudoku/SudokuModule";
import { StopwatchModule } from "./stopwatch/StopwatchModule";
import { LoopModule } from "./loop/LoopModule";
import { UpstageModule } from "./upstage/UpstageModule";

const registry = new Map<GameId, GameModuleFactory>([
  ["kinggame", () => new KingGameModule()],
  ["liar", () => new LiarModule()],
  ["fool-liar", () => new FoolLiarModule()],
  ["upstage", () => new UpstageModule()],
  ["allout", () => new AlloutModule()],
  ["dice", () => new DiceModule()],
  ["roulette", () => new RouletteModule()],
  ["rummikub", () => new RummikubModule()],
  ["chess", () => new ChessModule()],
  ["gomoku", () => new GomokuModule()],
  ["sudoku", () => new SudokuModule()],
  ["stopwatch", () => new StopwatchModule()],
  ["loop", () => new LoopModule()],
]);

export const getGameModule = (gameId: GameId) => registry.get(gameId)?.();

export const isGameAvailable = (gameId: GameId): boolean => registry.has(gameId);

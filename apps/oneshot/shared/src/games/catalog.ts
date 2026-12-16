import type { GameCatalogItem } from "../schema/domain";
import { defaultAlloutOptions } from "./allout";
import { defaultChessOptions } from "./chessOptions";
import { defaultDiceOptions } from "./dice";
import { defaultGomokuOptions } from "./gomokuOptions";
import { defaultKingGameOptions } from "./kinggame";
import { defaultRouletteOptions } from "./roulette";
import { defaultSudokuOptions } from "./sudoku";
import { defaultStopwatchOptions } from "./stopwatch";
import { defaultLoopOptions } from "./loop";
import { defaultUpstageOptions } from "./upstage";

export const gameCatalog: GameCatalogItem[] = [
  {
    id: "kinggame",
    title: "왕게임",
    minPlayers: 2,
    maxPlayers: null,
    complexity: 1,
    supportsJoinInProgress: false,
    defaultOptions: defaultKingGameOptions,
    status: "available",
    forfeit: "none",
  },
  {
    id: "upstage",
    title: "업스테이지",
    minPlayers: 3,
    maxPlayers: null,
    complexity: 3,
    supportsJoinInProgress: false,
    defaultOptions: defaultUpstageOptions,
    status: "available",
    forfeit: "remove",
  },
  {
    id: "liar",
    title: "라이어",
    minPlayers: 3,
    maxPlayers: null,
    complexity: 2,
    supportsJoinInProgress: false,
    defaultOptions: {},
    status: "available",
    forfeit: "none",
  },
  {
    id: "fool-liar",
    title: "바보 라이어",
    minPlayers: 3,
    maxPlayers: null,
    complexity: 1,
    supportsJoinInProgress: false,
    defaultOptions: {},
    status: "available",
    forfeit: "none",
  },
  {
    id: "allout",
    title: "올아웃",
    minPlayers: 2,
    maxPlayers: 16,
    complexity: 3,
    supportsJoinInProgress: false,
    defaultOptions: defaultAlloutOptions,
    status: "available",
    forfeit: "remove",
  },
  {
    id: "dice",
    title: "주사위",
    minPlayers: 1, // solo luck-checking is a valid way to play

    maxPlayers: null,
    complexity: 1,
    supportsJoinInProgress: false,
    defaultOptions: defaultDiceOptions,
    status: "available",
    forfeit: "remove",
  },
  {
    id: "roulette",
    title: "룰렛",
    minPlayers: 1, // solo spins are a valid way to play, mirrors dice
    maxPlayers: 24, // beyond this the wheel's slices/labels stop being legible
    complexity: 1,
    supportsJoinInProgress: false,
    defaultOptions: defaultRouletteOptions,
    status: "available",
    forfeit: "none",
  },
  {
    id: "rummikub",
    title: "타일",
    minPlayers: 2,
    maxPlayers: 8,
    complexity: 3,
    supportsJoinInProgress: false,
    defaultOptions: {},
    // hidden 2026-12-15: dragging lags badly on phones; back after a UI rework
    status: "coming_soon",
    forfeit: "remove",
  },
  {
    id: "stopwatch",
    title: "스톱워치",
    minPlayers: 1, // a solo try is a valid way to play, like dice
    maxPlayers: null,
    complexity: 1,
    supportsJoinInProgress: false,
    defaultOptions: defaultStopwatchOptions,
    status: "available",
    forfeit: "remove",
  },
  {
    id: "sudoku",
    title: "스도쿠",
    minPlayers: 1, // solo solving is a valid way to play
    maxPlayers: 8,
    complexity: 2,
    supportsJoinInProgress: false,
    defaultOptions: defaultSudokuOptions,
    status: "available",
    forfeit: "module",
  },
  {
    id: "loop",
    title: "루프",
    minPlayers: 1, // solo solving is a valid way to play, like sudoku
    maxPlayers: 8,
    complexity: 2,
    supportsJoinInProgress: false,
    defaultOptions: defaultLoopOptions,
    status: "available",
    forfeit: "module",
  },
  {
    id: "gomoku",
    title: "오목",
    minPlayers: 2,
    maxPlayers: 2,
    complexity: 1,
    supportsJoinInProgress: false,
    defaultOptions: defaultGomokuOptions,
    status: "available",
    forfeit: "module",
    extraWatch: true,
  },
  {
    id: "chess",
    title: "체스",
    minPlayers: 2,
    maxPlayers: 2, // two play; anyone else in the room watches
    complexity: 3,
    supportsJoinInProgress: false,
    defaultOptions: defaultChessOptions,
    status: "available",
    forfeit: "module",
    extraWatch: true,
  },
  {
    id: "arithmetic",
    title: "사칙연산",
    minPlayers: 2,
    maxPlayers: null,
    complexity: 2,
    supportsJoinInProgress: false,
    defaultOptions: {},
    status: "coming_soon",
    forfeit: "none",
  },
];

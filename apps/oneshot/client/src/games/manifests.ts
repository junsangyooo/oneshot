import type { GameId } from "@oneshot/shared";
import type { GameManifest } from "./manifest";
import { alloutManifest } from "./allout/manifest";
import { chessManifest } from "./chess/manifest";
import { diceManifest } from "./dice/manifest";
import { gomokuManifest } from "./gomoku/manifest";
import { kinggameManifest } from "./kinggame/manifest";
import { foolLiarManifest, liarManifest } from "./liar/manifest";
import { loopManifest } from "./loop/manifest";
import { rouletteManifest } from "./roulette/manifest";
import { rummikubManifest } from "./rummikub/manifest";
import { stopwatchManifest } from "./stopwatch/manifest";
import { sudokuManifest } from "./sudoku/manifest";
import { upstageManifest } from "./upstage/manifest";

/* Every game the client can show, in the order the lists show them (home
   preview, lobby picker). A catalog game with no manifest here is never
   listed; games/assembly.test.ts fails for an available one. */
export const GAME_MANIFESTS: readonly GameManifest[] = [
  kinggameManifest,
  upstageManifest,
  alloutManifest,
  rummikubManifest,
  sudokuManifest,
  loopManifest,
  chessManifest,
  gomokuManifest,
  diceManifest,
  rouletteManifest,
  stopwatchManifest,
  liarManifest,
  foolLiarManifest,
];

const BY_ID = new Map<GameId, GameManifest>(GAME_MANIFESTS.map((m) => [m.id, m]));
export const manifestOf = (id: GameId | null | undefined): GameManifest | undefined => (id ? BY_ID.get(id) : undefined);

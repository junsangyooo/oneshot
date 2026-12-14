// Race games (sudoku, loop): everyone solves the same puzzle on their own board.
//
// finish — when the race ends:
//   "all"   everyone finishes, gives up (or is knocked out). Whoever is done
//           watches the others' boards live until then.
//   "first" the moment someone finishes. Everyone else is ranked right away by
//           how far they got (each game's own measure).
export type RaceFinish = "all" | "first";
export const RACE_FINISHES: readonly RaceFinish[] = ["all", "first"];
export const defaultRaceFinish: RaceFinish = "all";

export const isRaceFinish = (value: unknown): value is RaceFinish => RACE_FINISHES.includes(value as RaceFinish);

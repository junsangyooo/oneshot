import type { PartyRoomState, SudokuPublicState } from "@oneshot/shared";
import { fmt, lookup } from "../../i18n";
import type { Lang } from "../../i18n";
import { formatElapsed } from "./options";

/* Final-results copy for the cooperative sudoku: "완성!" / "실패" instead of a
   winner, one fact line, and each player's contribution in cells. */
export type SudokuResultView = {
  headline: string;
  summary: string;
  /** row value for a player ("18칸") */
  valueOf: (playerId: string) => string | undefined;
  /** small second value: that player's wrong attempts ("실수 2") */
  subOf: (playerId: string) => string | undefined;
  /** co-op: nobody is singled out as the champion */
  hideChampion: true;
};

export const sudokuResultView = (roomState: PartyRoomState, lang: Lang): SudokuResultView | null => {
  const pub = roomState.activeGame?.publicState as SudokuPublicState | undefined;
  if (!pub || !Array.isArray(pub.players)) return null;
  const tr = (key: string) => lookup(lang, key) ?? "";
  const won = pub.phase === "won";
  const facts = [
    tr(`sudoku.difficulty.${pub.difficulty}`),
    pub.endedAt ? formatElapsed(pub.endedAt - pub.startedAt) : null,
    pub.mistakeLimit > 0
      ? fmt(tr("sudoku.status.mistakes"), { n: pub.mistakes, N: pub.mistakeLimit })
      : fmt(tr("sudoku.status.mistakesFree"), { n: pub.mistakes }),
    won
      ? pub.hintsTotal > 0
        ? fmt(tr("sudoku.result.hints"), { n: pub.hintsTotal - pub.hintsLeft })
        : null
      : fmt(tr("sudoku.result.left"), { n: pub.emptyCount }),
  ].filter(Boolean);
  const placed = new Map(pub.players.map((p) => [p.playerId, p.placed]));
  const mistakes = new Map(pub.players.map((p) => [p.playerId, p.mistakes]));
  return {
    headline: tr(won ? "sudoku.result.won" : pub.stopped ? "sudoku.result.stopped" : "sudoku.result.lost"),
    summary: facts.join(" · "),
    valueOf: (playerId) =>
      placed.has(playerId) ? fmt(tr("sudoku.result.count"), { n: placed.get(playerId) ?? 0 }) : undefined,
    subOf: (playerId) =>
      (mistakes.get(playerId) ?? 0) > 0
        ? fmt(tr("sudoku.status.mistakesFree"), { n: mistakes.get(playerId) ?? 0 })
        : undefined,
    hideChampion: true,
  };
};

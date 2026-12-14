import type { PartyRoomState, SudokuPublicState } from "@oneshot/shared";
import { fmt, lookup } from "../../i18n";
import type { Lang } from "../../i18n";
import { formatElapsed } from "./options";

/* Final-results copy for the sudoku race: the ranking is the server's
   (completers by finishing order, then the rest by cells filled); each row
   says how that player ended — their time, "탈락", or how far they got. */
export type SudokuResultView = {
  summary: string;
  headline?: string;
  /** row value for a player ("3:12" · "탈락" · "62/81") */
  valueOf: (playerId: string) => string | undefined;
  /** small second value: that player's wrong attempts ("실수 2") */
  subOf: (playerId: string) => string | undefined;
};

export const sudokuResultView = (roomState: PartyRoomState, lang: Lang): SudokuResultView | null => {
  const pub = roomState.activeGame?.publicState as SudokuPublicState | undefined;
  if (!pub || !Array.isArray(pub.players)) return null;
  const tr = (key: string) => lookup(lang, key) ?? "";
  const facts = [
    tr(`sudoku.difficulty.${pub.difficulty}`),
    pub.finish === "first" ? tr("race.result.first") : null,
    pub.stopped ? tr("sudoku.result.stopped") : null,
  ].filter(Boolean);
  const byId = new Map(pub.players.map((p) => [p.playerId, p]));
  return {
    summary: facts.join(" · "),
    // nobody finished and the top is tied: the race has no winner
    headline: roomState.activeGame?.result && roomState.activeGame.result.winnerPlayerIds.length === 0 ? tr("race.result.noWinner") : undefined,
    valueOf: (playerId) => {
      const p = byId.get(playerId);
      if (!p) return undefined;
      if (p.status === "done" && p.finishedAt) return formatElapsed(p.finishedAt - pub.startedAt);
      if (p.status === "out") return tr("sudoku.seat.out");
      return `${pub.givenCount + p.filled}/81`;
    },
    subOf: (playerId) => {
      const p = byId.get(playerId);
      const n = p?.mistakes ?? 0;
      const mistakes = n > 0 ? fmt(tr("sudoku.status.mistakesFree"), { n }) : null;
      return [p?.status === "gaveUp" ? tr("race.seat.gaveUp") : null, mistakes].filter(Boolean).join(" · ") || undefined;
    },
  };
};

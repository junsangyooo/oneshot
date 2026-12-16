import type { LoopPublicState, PartyRoomState } from "@oneshot/shared";
import { fmt, lookup } from "../../i18n";
import type { Lang } from "../../i18n";
import { formatElapsed } from "../frame/race";
import type { GameResultView } from "../manifest";

/* Final-results copy for the loop race: completers show their time; when the
   end vote stopped it, the rest show how close they got. */
export const loopResultView = (roomState: PartyRoomState, lang: Lang): GameResultView | null => {
  const pub = roomState.activeGame?.publicState as LoopPublicState | undefined;
  if (!pub || !Array.isArray(pub.players)) return null;
  const tr = (key: string) => lookup(lang, key) ?? "";
  const facts = [
    fmt(tr("loop.size"), { n: pub.size }),
    tr(`loop.difficulty.${pub.difficulty}`),
    pub.finish === "first" ? tr("race.result.first") : null,
    pub.stopped ? tr("loop.result.stopped") : null,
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
      return p.progress !== null ? `${p.progress}%` : undefined;
    },
    subOf: (playerId) => {
      const status = byId.get(playerId)?.status;
      if (status === "done") return undefined;
      return status === "gaveUp" ? tr("race.seat.gaveUp") : tr("loop.result.unfinished");
    },
  };
};

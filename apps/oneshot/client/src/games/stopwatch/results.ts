import type { PartyRoomState, StopwatchPublicState } from "@oneshot/shared";
import { formatStopwatch, stopwatchDigit } from "@oneshot/shared";
import { fmt, lookup } from "../../i18n";
import type { Lang } from "../../i18n";
import type { GameResultView } from "../registry";

/* Final rows: what each player scored ("7 + 3 = 10", the stopped time), and
   for the target mode how far off they were. */
export const stopwatchResultView = (roomState: PartyRoomState, lang: Lang): GameResultView | null => {
  const pub = roomState.activeGame?.publicState as StopwatchPublicState | undefined;
  if (!pub || !Array.isArray(pub.players)) return null;
  const tr = (key: string) => lookup(lang, key) ?? "";
  const byId = new Map(pub.players.map((p) => [p.playerId, p]));
  const target = pub.mode === "target";
  const facts = [
    tr(`stopwatch.mode.${pub.mode}`),
    target ? fmt(tr("stopwatch.target"), { t: formatStopwatch(pub.targetMs).replace(/\.000$/, "") }) : null,
    pub.stopped ? tr("stopwatch.result.stopped") : null,
  ].filter(Boolean);
  return {
    summary: facts.join(" · "),
    valueOf: (id) => {
      const p = byId.get(id);
      if (!p) return undefined;
      if (p.skipped) return tr("stopwatch.skipped");
      if (!p.done || p.score === null) return tr("stopwatch.unfinished");
      if (target) return formatStopwatch(p.runs[0] ?? 0);
      return String(p.score);
    },
    subOf: (id) => {
      const p = byId.get(id);
      if (!p?.done || p.score === null) return undefined;
      if (target) return fmt(tr("stopwatch.offBy"), { t: formatStopwatch(p.score) });
      const [a, b] = p.runs.map(stopwatchDigit);
      const formula = `${a} ${pub.mode === "sum" ? "+" : "×"} ${b}`;
      return pub.mode === "product" && p.score === 0 ? `${formula} · ${tr("stopwatch.bust")}` : formula;
    },
  };
};

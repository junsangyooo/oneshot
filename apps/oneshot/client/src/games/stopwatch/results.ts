import type { PartyRoomState, StopwatchPlayerPublic, StopwatchPublicState } from "@oneshot/shared";
import { formatStopwatch, stopwatchDigit } from "@oneshot/shared";
import { fmt, lookup } from "../../i18n";
import type { Lang } from "../../i18n";
import type { GameResultView } from "../manifest";

/* How a player's runs read — one wording for the round result, the seats and
   the final results screen. */
type T = (key: string) => string;

/** "10" · "10.123" — what a finished player scored (short: it ends a row) */
export const stopwatchValue = (t: T, pub: StopwatchPublicState, p: StopwatchPlayerPublic, unfinished = "–"): string => {
  if (p.skipped) return t("stopwatch.skipped");
  if (!p.done || p.score === null) return unfinished;
  if (pub.mode === "target") return formatStopwatch(p.runs[0] ?? 0);
  return String(p.score);
};

/** "7 + 3" · "7 × 0" — how the digits made the score */
export const stopwatchFormula = (pub: StopwatchPublicState, p: StopwatchPlayerPublic): string => {
  const [a, b] = p.runs.map(stopwatchDigit);
  return `${a} ${pub.mode === "sum" ? "+" : "×"} ${b}`;
};

/** target mode: "+0.123" over / "−0.045" under */
export const stopwatchOffset = (pub: StopwatchPublicState, p: StopwatchPlayerPublic): string => {
  const run = p.runs[0] ?? 0;
  const diff = run - pub.targetMs;
  return `${diff >= 0 ? "+" : "−"}${formatStopwatch(Math.abs(diff))}`;
};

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
      return p ? stopwatchValue(tr, pub, p, tr("stopwatch.unfinished")) : undefined;
    },
    subOf: (id) => {
      const p = byId.get(id);
      if (!p?.done || p.score === null) return undefined;
      if (target) return fmt(tr("stopwatch.offBy"), { t: formatStopwatch(p.score) });
      const formula = stopwatchFormula(pub, p);
      return pub.mode === "product" && p.score === 0 ? `${formula} · ${tr("stopwatch.bust")}` : formula;
    },
  };
};

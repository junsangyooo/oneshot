import type { ReactNode } from "react";
import { useT } from "../../i18n";
import { Avatar, Chip, Icon, NickText } from "../../ui/kit";
import { resultMarks } from "../resultMarks";

/* One ranking row, shared by a game's round result and the final results
   screen. Light on purpose: the results screen rides in the first load, the
   game frame does not. */
const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");

export type ResultRowData = {
  id: string;
  /** `null` = unranked (co-op results): the rank cell stays empty */
  rank: number | null;
  nickname: string;
  avatarKey?: string | null;
  me?: boolean;
  /** top rank: trophy + accent fill */
  first?: boolean;
  /** the single bottom rank: warning fill + "꼴찌" */
  last?: boolean;
  offline?: boolean;
  /** left the game by forfeiting (기권): listed below everyone who stayed,
   * with "—" in the rank cell instead of a number */
  forfeited?: boolean;
  /** short tag after the name ("자동") */
  tag?: string | null;
  /** main value at the end of the row ("11", "5+6 = 11") */
  value?: ReactNode;
  /** small second value ("누적 3") */
  sub?: string | null;
};

/** One ranking row. Same markup for a round result and the final results. */
export const ResultRow = ({ row, as: Tag = "li" }: { row: ResultRowData; as?: "li" | "div" }) => {
  const t = useT();
  return (
    <Tag
      className={cx(
        "result-row",
        row.first && "is-first",
        row.last && "is-last",
        row.me && "is-me",
        row.offline && "is-off",
        row.forfeited && "is-forfeit",
      )}
      data-player={row.id}
      data-forfeit={row.forfeited ? "1" : undefined}
    >
      {/* a forfeiter has no place (they are listed last, "기권"): a dash, not a number */}
      <span className="result-row__rank">
        {row.forfeited ? "—" : row.first ? <Icon name="trophy" /> : (row.rank ?? "")}
      </span>
      <Avatar avatarKey={row.avatarKey} size="sm" />
      <span className="result-row__name">
        {/* (the row is lit in my colour: the word is for screen readers) */}
        {row.me ? <span className="sr-only">{t("seat.me")}</span> : null}
        <NickText className="result-row__nick" name={row.nickname} />
        {row.tag ? <span className="result-row__tag">{row.tag}</span> : null}
        {row.last ? <Chip kind="last">{t("results.last")}</Chip> : null}
      </span>
      {row.value !== undefined && row.value !== null ? (
        <span className="result-row__score">
          {row.value}
          {row.sub ? <small className="result-row__sub">{row.sub}</small> : null}
        </span>
      ) : null}
    </Tag>
  );
};

/** Marks first / single-last on rows that carry only a rank — by the same
    rule as the final results (games/resultMarks.ts), best rank first. */
export const markEnds = <T extends { rank: number }>(rows: T[]): Array<T & { first: boolean; last: boolean }> => {
  const marks = resultMarks(rows.map((row, i) => ({ playerId: String(i), rank: row.rank, row })));
  return marks.ordered.map(({ playerId, row }) => ({
    ...row,
    first: marks.first.has(playerId),
    last: marks.last.has(playerId),
  }));
};


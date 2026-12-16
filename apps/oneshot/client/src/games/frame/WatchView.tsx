import { useEffect, useLayoutEffect, useState } from "react";
import type { ReactNode } from "react";
import { fmt, useT } from "../../i18n";
import { Avatar, Icon, IconButton, NickText } from "../../ui/kit";
import { FitBox } from "./FitBox";
import { useFrame } from "./GameFrame";
import { ResultRow } from "./resultRow";
import type { ResultRowData } from "./resultRow";

/* Watch view — the standings of a game in progress, and anyone's board on
   demand. Reusable by every game whose boards may be watched (race games
   once you are done, spectators).

   Closed: the standings fill the stage (rows look like the results).
   Open (a row picked): the standings slide to the left — as rows on a tablet
   or wider, as a rail of avatars on a phone — and the picked player's board
   fills the right. The close button (or Esc, or the same row again) slides
   back. Nothing is hidden for good: every row stays one tap away.
   While it is on screen the frame's own player display steps aside (the
   standings already list everyone; the list stays in the ⋯ menu). */

const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");

export type WatchEntry = ResultRowData & {
  /** short value under the avatar in the phone rail ("62/81", "1등") */
  short?: string;
};

export const WatchView = ({
  entries,
  renderBoard,
  title,
  initialPick = null,
}: {
  entries: WatchEntry[];
  /** the picked player's board, drawn large; it gets a square-friendly box
      (container units: min(100cqw, 100cqh)) */
  renderBoard: (playerId: string) => ReactNode;
  title?: string;
  /** open on this player's board (a player who just finished starts on their own) */
  initialPick?: string | null;
}) => {
  const t = useT();
  const { band, setWatchView } = useFrame();
  // before paint, so the frame never draws the players twice for a frame
  useLayoutEffect(() => {
    setWatchView(true);
    return () => setWatchView(false);
  }, [setWatchView]);
  const [picked, setPicked] = useState<string | null>(initialPick);
  // a picked player who left the table closes the view
  const current = picked && entries.some((e) => e.id === picked) ? picked : null;
  const open = current !== null;
  const rail = open && (band === "phone" || band === "landscape");
  // short rows when a board is open, or on a landscape phone (two columns)
  const compact = open || band === "landscape";
  const entry = entries.find((e) => e.id === current) ?? null;

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPicked(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const pick = (id: string) => setPicked((now) => (now === id ? null : id));

  return (
    <div className="gf-watch" data-open={open ? "1" : "0"} data-rail={rail ? "1" : "0"}>
      <section className="gf-watch__list" aria-label={title ?? t("watch.title")}>
        {rail ? (
          <ol className="gf-watch__rail">
            {entries.map((e) => (
              <li key={e.id}>
                <button
                  type="button"
                  className={cx("gf-watch__railpick", e.id === current && "is-picked", e.me && "is-me")}
                  data-player={e.id}
                  aria-pressed={e.id === current}
                  aria-label={fmt(t("watch.open"), { name: e.nickname })}
                  onClick={() => pick(e.id)}
                >
                  <span className="gf-watch__railhead">
                    <span className="gf-watch__railrank">{e.first ? <Icon name="trophy" /> : (e.rank ?? "")}</span>
                    <Avatar avatarKey={e.avatarKey} size="sm" />
                  </span>
                  <span className="gf-watch__railvalue">{e.short ?? ""}</span>
                </button>
              </li>
            ))}
          </ol>
        ) : (
          <>
            <h3 className="gf-watch__title">
              <Icon name="eye" />
              <span>{title ?? t("watch.title")}</span>
            </h3>
            <FitBox fitKey={`${entries.length}:${open ? 1 : 0}:${band}:${current ?? ""}`} className="gf-watch__fit">
              <ol className="gf-watch__rows">
                {entries.map((e) => (
                  <li key={e.id}>
                    <button
                      type="button"
                      className={cx("gf-watch__pick", compact && "gf-watch__pick--compact", compact && e.me && "is-me", e.id === current && "is-picked")}
                      data-player={e.id}
                      aria-pressed={e.id === current}
                      aria-label={fmt(t("watch.open"), { name: e.nickname })}
                      onClick={() => pick(e.id)}
                    >
                      {compact ? (
                        // a narrow list: the row keeps the name and a short value
                        <>
                          <span className="gf-watch__rank">{e.first ? <Icon name="trophy" /> : (e.rank ?? "")}</span>
                          <Avatar avatarKey={e.avatarKey} size="sm" />
                          <span className="gf-watch__who">
                            <NickText className="gf-watch__nick" name={e.nickname} />
                            {e.sub ? <small>{e.sub}</small> : null}
                          </span>
                          <span className="gf-watch__short">{e.short ?? e.value}</span>
                        </>
                      ) : (
                        <>
                          <ResultRow row={e} as="div" />
                          <Icon name="eye" />
                        </>
                      )}
                    </button>
                  </li>
                ))}
              </ol>
            </FitBox>
          </>
        )}
      </section>

      {entry ? (
        <section className="gf-watch__view" key={entry.id} aria-label={fmt(t("watch.board"), { name: entry.nickname })}>
          <header className="gf-watch__head">
            <Avatar avatarKey={entry.avatarKey} size="sm" />
            <NickText className="gf-watch__name" name={entry.nickname} />
            {entry.value !== undefined && entry.value !== null ? (
              <span className="gf-watch__value">
                {entry.value}
                {entry.sub ? <small>{entry.sub}</small> : null}
              </span>
            ) : null}
            <IconButton icon="close" label={t("watch.close")} className="gf-watch__close" onClick={() => setPicked(null)} />
          </header>
          <div className="gf-watch__board">{renderBoard(entry.id)}</div>
        </section>
      ) : null}
    </div>
  );
};

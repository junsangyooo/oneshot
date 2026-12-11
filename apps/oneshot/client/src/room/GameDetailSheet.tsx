import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { GameCatalogItem } from "@oneshot/shared";
import { gameRules, useLangStore, useT } from "../i18n";
import { Chip, GameThumb, Icon, Sheet } from "../ui/kit";
import { fitReason, gameHowto, gameStyle, isAdultGame, gameMetaLine, titleOf } from "./gameInfo";
import { lookup } from "../i18n";

/* SCR-GAME-DETAIL: name, one-line style, players/time, three "how to play"
   lines (the counter-intuitive rule in bold) and the full rules, expanded in
   flow. `foot` is the caller's action area (host: pick button; guest: note). */
export const GameDetailSheet = ({
  game,
  onClose,
  playerCount,
  foot,
}: {
  game: GameCatalogItem | null;
  onClose: () => void;
  /** people in the room right now; omit on the home preview */
  playerCount?: number;
  foot?: ReactNode;
}) => {
  const t = useT();
  const lang = useLangStore((s) => s.lang);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => setExpanded(false), [game?.id]);

  if (!game) return null;
  const howto = gameHowto(lang, game.id);
  const rules = gameRules(lang, game.id);
  const unfit = playerCount === undefined ? null : fitReason(lang, game, playerCount);
  const blurb = howto.lines.length === 0 ? lookup(lang, `gamedesc.${game.id}`) : undefined;

  return (
    <Sheet open onClose={onClose} title={titleOf(lang, game)} variant="side" className="detail-sheet" foot={foot}>
      <div className="detail-head">
        <GameThumb id={game.id} className="detail-head__thumb" />
        <div className="detail-head__text">
          <span className="detail-head__style">{gameStyle(lang, game.id)}</span>
          <span className="detail-head__meta">
            <Icon name="users" />
            <span>{gameMetaLine(lang, game)}</span>
            {isAdultGame(game.id) ? <Chip kind="adult">19+</Chip> : null}
          </span>
        </div>
      </div>

      {unfit ? (
        <Chip kind="warning" icon="warning" className="detail-unfit">
          {unfit}
        </Chip>
      ) : null}

      {howto.lines.length > 0 ? (
        <section className="detail-howto">
          <h3 className="detail-howto__title">{t("detail.howto")}</h3>
          <ol className="detail-howto__list">
            {howto.lines.map((line, i) => (
              <li key={i} className={i + 1 === howto.keyLine ? "is-key" : undefined}>
                <span className="detail-howto__n" aria-hidden="true">
                  {i + 1}
                </span>
                <span>{line}</span>
              </li>
            ))}
          </ol>
        </section>
      ) : blurb ? (
        <p className="ui-text">{blurb}</p>
      ) : null}

      {rules.length > 0 ? (
        <div className="detail-rules">
          <button
            type="button"
            className="detail-rules__toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            <Icon name={expanded ? "minus" : "plus"} />
            <span>{t("detail.allRules")}</span>
          </button>
          {/* in flow: opening pushes the rest down, nothing is overlaid */}
          {expanded ? (
            <div className="detail-rules__body">
              {rules.map((line, i) => (
                <p key={i}>{line}</p>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </Sheet>
  );
};

import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { GameCatalogItem } from "@oneshot/shared";
import { gameRules, gameRulesLink, lookup, useLangStore, useT } from "../i18n";
import { Chip, ExternalLink, GameThumb, Icon, Sheet } from "../ui/kit";
import { fitReason, gameHowto, isAdultGame, playersLabel, titleOf } from "./gameInfo";

/* SCR-GAME-DETAIL: name, players and time, three "how to play"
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
  const rulesLink = gameRulesLink(lang, game.id);
  const unfit = playerCount === undefined ? null : fitReason(lang, game, playerCount);
  const time = lookup(lang, `gametime.${game.id}`);

  return (
    <Sheet
      open
      onClose={onClose}
      title={titleOf(lang, game)}
      variant="side"
      className="detail-sheet"
      foot={foot}
    >
      {/* two plain facts beside the art: who can play, how long it takes */}
      <div className="detail-head">
        <GameThumb id={game.id} className="detail-head__thumb" />
        <dl className="detail-head__facts">
          <div className="detail-head__fact">
            <dt>
              <Icon name="users" />
              <span className="sr-only">{t("detail.players")}</span>
            </dt>
            <dd>{playersLabel(lang, game)}</dd>
          </div>
          {time ? (
            <div className="detail-head__fact">
              <dt>
                <Icon name="clock" />
                <span className="sr-only">{t("detail.time")}</span>
              </dt>
              <dd>{time}</dd>
            </div>
          ) : null}
          {isAdultGame(game.id) ? <Chip kind="adult">19+</Chip> : null}
        </dl>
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
              {rulesLink ? (
                <ExternalLink href={rulesLink.href}>{rulesLink.label}</ExternalLink>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </Sheet>
  );
};

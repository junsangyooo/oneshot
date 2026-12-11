import type { GameCatalogItem, GameId } from "@oneshot/shared";
import { fmt, useLangStore, useT } from "../i18n";
import { GameCard, GameGlyph } from "../ui/kit";
import { fitReason, gameMetaLine, gameStyle, isAdultGame, listedGames, titleOf } from "./gameInfo";

/* SCR-PICKER body: games that fit the room right now, then the ones that do
   not (dimmed, each with its reason). Tapping any card opens its detail;
   nothing is pre-selected by the client — `selectedId` is the room's state. */
export const GamePicker = ({
  catalog,
  playerCount,
  selectedId,
  onOpen,
}: {
  catalog: GameCatalogItem[];
  playerCount: number;
  selectedId: GameId | null;
  onOpen: (game: GameCatalogItem) => void;
}) => {
  const t = useT();
  const lang = useLangStore((s) => s.lang);
  const games = listedGames(catalog);
  const fit = games.filter((g) => fitReason(lang, g, playerCount) === null);
  const unfit = games.filter((g) => fitReason(lang, g, playerCount) !== null);

  return (
    <div className="picker">
      <section className="picker__group">
        <h3 className="picker__label">
          {t("picker.fit")} <small>{fmt(t("picker.count"), { n: fit.length })}</small>
        </h3>
        <div className="picker__grid">
          {fit.map((game) => (
            <GameCard
              key={game.id}
              id={game.id}
              title={titleOf(lang, game)}
              meta={gameMetaLine(lang, game, playerCount)}
              tag={gameStyle(lang, game.id)}
              adult={isAdultGame(game.id)}
              selected={game.id === selectedId}
              onPress={() => onOpen(game)}
            />
          ))}
        </div>
      </section>

      {unfit.length > 0 ? (
        <section className="picker__group">
          <h3 className="picker__label">
            {t("picker.unfit")} <small>{fmt(t("picker.count"), { n: unfit.length })}</small>
          </h3>
          <div className="picker__grid picker__grid--unfit">
            {unfit.map((game) => (
              <button
                key={game.id}
                type="button"
                className={`picker-unfit ${game.id === selectedId ? "is-selected" : ""}`}
                aria-pressed={game.id === selectedId}
                onClick={() => onOpen(game)}
              >
                <GameGlyph id={game.id} />
                <span className="picker-unfit__text">
                  <span className="picker-unfit__name">{titleOf(lang, game)}</span>
                  <span className="picker-unfit__why">{fitReason(lang, game, playerCount)}</span>
                </span>
              </button>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
};

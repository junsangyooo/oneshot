import type { GameCatalogItem, GameId } from "@oneshot/shared";
import { useLangStore } from "../i18n";
import { GameCard, GameGlyph } from "../ui/kit";
import { fitReason, gameMetaLine, isAdultGame, listedGames, titleOf } from "./gameInfo";

/* SCR-PICKER body: games that fit the room right now, a rule, then the ones
   that do not (dimmed, each with its reason) — no headings, the cards say it.
   Tapping any card opens its detail; nothing is pre-selected by the client — `selectedId` is the room's state. */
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
  const lang = useLangStore((s) => s.lang);
  const games = listedGames(catalog);
  const fit = games.filter((g) => fitReason(lang, g, playerCount) === null);
  const unfit = games.filter((g) => fitReason(lang, g, playerCount) !== null);

  return (
    <div className="picker">
      <section className="picker__group">
        <div className="picker__grid">
          {fit.map((game) => (
            <GameCard
              key={game.id}
              id={game.id}
              title={titleOf(lang, game)}
              meta={gameMetaLine(lang, game, playerCount)}
              adult={isAdultGame(game.id)}
              selected={game.id === selectedId}
              onPress={() => onOpen(game)}
            />
          ))}
        </div>
      </section>

      {unfit.length > 0 && fit.length > 0 ? <hr className="picker__rule" /> : null}
      {unfit.length > 0 ? (
        <section className="picker__group">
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

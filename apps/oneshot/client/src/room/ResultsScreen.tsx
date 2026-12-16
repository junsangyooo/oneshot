import { useEffect, useState } from "react";
import type { PartyRoomState } from "@oneshot/shared";
import { gameCatalog } from "@oneshot/shared";
import { useRoomStore } from "../app/useRoomStore";
import { fmt, gameTitle, useLangStore, useT } from "../i18n";
import { ResultRow } from "../games/frame/resultRow";
import { resultMarks } from "../games/resultMarks";
import { manifestOf } from "../games/manifests";
import { useLoaded } from "../games/registry";
import { Avatar, Button, Icon, IconButton, TopBar } from "../ui/kit";
import { titleOf } from "./gameInfo";
import { allMembers, faceOf, memberOf, rowFace } from "./members";
import { LinkLostBar } from "./LinkLostBar";
import { RoomMenu } from "./RoomMenu";
import { SettingsModal } from "../ui/SettingsSheet";

/** how long results wait for a game's own copy before showing the generic one */
const RESULT_VIEW_WAIT_MS = 4000;

type ResultsScreenProps = {
  roomState: PartyRoomState;
  currentPlayerId: string | null;
};

/* SCR-RESULTS: the game's final ranking with "me" marked, and the next
   action. Only the host gets next-action buttons; everyone else reads one
   line saying what the host is doing. */
export const ResultsScreen = ({ roomState, currentPlayerId }: ResultsScreenProps) => {
  const t = useT();
  const lang = useLangStore((s) => s.lang);
  const send = useRoomStore((state) => state.send);
  const setPickerRequested = useRoomStore((state) => state.setPickerRequested);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const setLeaveOpen = useRoomStore((state) => state.setLeaveAsk);
  // the socket is being recovered: nothing can be sent, the top bar says so
  const linkLost = useRoomStore((state) => state.linkLost);

  const me = memberOf(roomState, currentPlayerId);
  const isHost = me?.isHost ?? false;
  const result = roomState.activeGame?.result;
  const gameId = roomState.activeGame?.gameId ?? roomState.selectedGameId;
  const game = gameCatalog.find((g) => g.id === gameId);
  const players = allMembers(roomState);

  /* A row's face: a member (seated, or watching after a forfeit), else the
     name the room kept for someone who left after the game, else the forfeit
     record (room/members faceOf). */
  const face = (id: string) => faceOf(roomState, id);

  // tied players share a rank: every co-winner is first, and "last" is called
  // out only for one player alone at the bottom (never a winner). Forfeiters
  // (ranked below everyone who stayed) carry "기권" instead of either mark.
  const allRows = result?.ranking ?? [];
  const forfeited = new Set(allRows.filter((row) => row.forfeited).map((row) => row.playerId));
  const marks = resultMarks(
    allRows.filter((row) => !forfeited.has(row.playerId)),
    result?.winnerPlayerIds ?? [],
  );
  const ranking = [...marks.ordered, ...[...allRows].filter((row) => forfeited.has(row.playerId)).sort((a, b) => a.rank - b.rank)];
  // a ranking with nobody named winner (a race nobody finished, a lone
  // give-up): no trophy on anyone, no winner card, no winner line (G2)
  const noWinner = !!result && (result.winnerPlayerIds?.length ?? 0) === 0;
  const winners = (result?.winnerPlayerIds ?? [])
    .map((id) => face(id)?.nickname)
    .filter((name): name is string => !!name);
  const top = marks.ordered[0] ? face(marks.ordered[0].playerId) : null;
  // the hero card shows ONE winner; co-winners are all named in the headline
  const champion = !noWinner && marks.first.size === 1 ? top : null;
  const headline =
    winners.length > 0
      ? fmt(t("results.winner"), { name: winners.join(", ") })
      : top && !noWinner
        ? fmt(t("results.winner"), { name: top.nickname })
        : t("results.over");

  // a game may bring its own copy (co-op games have no winner line)
  const viewOf = useLoaded(manifestOf(gameId)?.resultView);
  // …but never for long: a chunk that won't come must not leave a screen with no buttons
  const viewPending = !!manifestOf(gameId)?.resultView && !viewOf;
  const [viewGaveUp, setViewGaveUp] = useState(false);
  useEffect(() => {
    if (!viewPending) return;
    const timer = setTimeout(() => setViewGaveUp(true), RESULT_VIEW_WAIT_MS);
    return () => clearTimeout(timer);
  }, [viewPending]);
  const view = viewOf?.(roomState, lang) ?? null;

  // the server knows whether the same game can start again (sit-outs included)
  const seated = players.filter((p) => !p.sittingOut).length;
  const canReplay =
    roomState.startBlock !== undefined
      ? roomState.startBlock === null
      : !!game && seated >= game.minPlayers && (game.maxPlayers === null || !!game.extraWatch || seated <= game.maxPlayers);
  const coop = !!view?.hideChampion;
  /* A locked [한 판 더] says why, in the lobby's words: someone left (too few)
     or a sitter stood back up (too many — someone has to watch again). */
  const seatedNow = roomState.startBlock?.seated ?? seated;
  const tooMany =
    roomState.startBlock?.reason === "TOO_MANY_PLAYERS" ||
    (roomState.startBlock === undefined && !!game && game.maxPlayers !== null && seatedNow > game.maxPlayers);
  const replayLock =
    !canReplay && game
      ? tooMany
        ? {
            text: fmt(t("lobby.lock.max"), { game: titleOf(lang, game), max: game.maxPlayers ?? 0, n: seatedNow }),
            sub: fmt(t("lobby.lock.max.sub"), { need: seatedNow - (game.maxPlayers ?? 0) }),
          }
        : {
            text: fmt(t("lobby.lock.min"), {
              game: titleOf(lang, game),
              min: game.minPlayers,
              need: game.minPlayers - seatedNow,
            }),
            sub: null,
          }
      : null;

  // Same game again, in one message: the server goes back through the lobby
  // and into the game's setup (or stays here and says why it cannot).
  const replay = () => {
    send({ type: "room:replay" });
  };
  const next = () => {
    setPickerRequested(true);
    send({ type: "room:returnToLobby" });
  };

  // A game with its own result copy (co-op: no trophy, no ranks) waits for
  // that copy: after a refresh the generic podium must not flash first.
  if (viewPending && !viewGaveUp) return <main className="scr scr--results" aria-busy="true" />;

  return (
    <main className="scr scr--results">
      {linkLost ? (
        <LinkLostBar />
      ) : (
        <TopBar
          title={
            <span className="results-game">
              {fmt(t("results.title"), { game: gameId ? gameTitle(lang, gameId, game?.title ?? gameId) : "" })}
            </span>
          }
          sub={`#${roomState.roomCode}`}
          actions={
            <>
              <IconButton icon="gear" label={t("home.config")} onClick={() => setSettingsOpen(true)} />
              <IconButton icon="dots" label={t("results.menu")} onClick={() => setMenuOpen(true)} />
            </>
          }
        />
      )}

      <div className="results-body">
        <div className="results-lead">
          <h1 className="results-headline">{view?.headline ?? headline}</h1>
          {/* the server's summary line is Korean only: games that have something
              to add say it through their result view (structured, both languages) */}
          {view?.summary ? <p className="results-summary">{view.summary}</p> : null}

          {/* wide screens repeat the winner as a hero card beside the list */}
          {champion && !view?.hideChampion ? (
            <div className="results-champ">
              <Icon name="trophy" />
              <Avatar avatarKey={champion.avatarKey} size="lg" />
              <span className="results-champ__name">{champion.nickname}</span>
            </div>
          ) : null}
        </div>

        {ranking.length > 0 ? (
          <section className="results-list">
            <h2 className="results-list__title">
              {fmt(t(coop ? "results.together" : "results.ranking"), { n: ranking.length })}
            </h2>
            <ol className="results-rows">
              {ranking.map((row) => {
                const gaveUp = forfeited.has(row.playerId);
                // co-op: nobody is first or last; no winner: nobody is first
                const first = !coop && !noWinner && !gaveUp && marks.first.has(row.playerId);
                const last = !coop && !gaveUp && marks.last.has(row.playerId);
                return (
                  <ResultRow
                    key={row.playerId}
                    row={{
                      ...rowFace(roomState, row.playerId, currentPlayerId),
                      rank: coop ? null : row.rank,
                      first,
                      last,
                      forfeited: gaveUp,
                      value: gaveUp
                        ? t("results.forfeited")
                        : view
                          ? view.valueOf(row.playerId)
                          : row.scoreDelta !== undefined
                            ? row.scoreDelta.toLocaleString()
                            : undefined,
                      sub: gaveUp ? undefined : view?.subOf?.(row.playerId),
                    }}
                  />
                );
              })}
            </ol>
          </section>
        ) : null}
      </div>

      <footer className="results-dock">
        {isHost ? (
          <>
            {replayLock ? (
              <p className="lobby-lock results-lock">
                <Icon name="warning" />
                <span className="lobby-lock__text">
                  <span>{replayLock.text}</span>
                  {replayLock.sub ? <small>{replayLock.sub}</small> : null}
                </span>
              </p>
            ) : null}
            <div className="results-dock__row">
              <Button size="lg" className="results-next" disabled={linkLost} onClick={next}>
                {t("results.other")}
              </Button>
              <Button
                kind="primary"
                icon="replay"
                size="lg"
                className="results-replay"
                disabled={!canReplay || linkLost}
                onClick={replay}
              >
                {t("results.replay")}
              </Button>
            </div>
            <Button
              kind="ghost"
              size="sm"
              className="results-to-lobby"
              disabled={linkLost}
              onClick={() => send({ type: "room:returnToLobby" })}
            >
              {t("results.toLobby")}
            </Button>
          </>
        ) : (
          <>
            <p className="lobby-guest-note">
              <Icon name="flag" />
              <span>{t("results.hostPicking")}</span>
            </p>
            <Button kind="ghost" icon="leave" className="results-leave" onClick={() => setLeaveOpen(true)}>
              {t("frame.menu.leave")}
            </Button>
          </>
        )}
      </footer>

      <RoomMenu
        roomState={roomState}
        currentPlayerId={currentPlayerId}
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
      />
      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </main>
  );
};

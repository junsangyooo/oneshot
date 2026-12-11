import { useState } from "react";
import type { PartyRoomState } from "@oneshot/shared";
import { gameCatalog } from "@oneshot/shared";
import { useRoomStore } from "../app/useRoomStore";
import { fmt, gameTitle, useLangStore, useT } from "../i18n";
import { ResultRow } from "../games/frame/phase";
import { resultMarks } from "../games/resultMarks";
import { GAME_RESULT_VIEWS } from "../games/registry";
import { Avatar, Button, ConfirmDialog, Icon, IconButton, TopBar } from "../ui/kit";
import { allMembers, memberOf } from "./members";
import { RoomMenu, leaveBodyFor } from "./RoomMenu";
import { SettingsModal } from "../ui/SettingsSheet";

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
  const [leaveOpen, setLeaveOpen] = useState(false);
  const leaveRoom = useRoomStore((state) => state.leaveRoom);

  const me = memberOf(roomState, currentPlayerId);
  const isHost = me?.isHost ?? false;
  const result = roomState.activeGame?.result;
  const gameId = roomState.activeGame?.gameId ?? roomState.selectedGameId;
  const game = gameCatalog.find((g) => g.id === gameId);
  const players = allMembers(roomState);

  // tied players share a rank: every co-winner is first, and "last" is called
  // out only for one player alone at the bottom (never a winner)
  const marks = resultMarks(result?.ranking ?? [], result?.winnerPlayerIds ?? []);
  const ranking = marks.ordered;
  const winners = (result?.winnerPlayerIds ?? [])
    .map((id) => roomState.players[id]?.nickname)
    .filter((name): name is string => !!name);
  const top = ranking[0] ? roomState.players[ranking[0].playerId] : null;
  // the hero card shows ONE winner; co-winners are all named in the headline
  const champion = marks.first.size === 1 ? top : null;
  const headline =
    winners.length > 0
      ? fmt(t("results.winner"), { name: winners.join(", ") })
      : top
        ? fmt(t("results.winner"), { name: top.nickname })
        : t("results.over");

  // a game may bring its own copy (co-op games have no winner line)
  const view = gameId ? (GAME_RESULT_VIEWS[gameId]?.(roomState, lang) ?? null) : null;

  // the server knows whether the same game can start again (sit-outs included)
  const seated = players.filter((p) => !p.sittingOut).length;
  const canReplay =
    roomState.startBlock !== undefined
      ? roomState.startBlock === null
      : !!game && seated >= game.minPlayers && (game.maxPlayers === null || seated <= game.maxPlayers);
  const coop = !!view?.hideChampion;

  // Same game again: back to the lobby (selection is kept) and straight into its setup.
  const replay = () => {
    send({ type: "room:returnToLobby" });
    send({ type: "room:startGame" });
  };
  const next = () => {
    setPickerRequested(true);
    send({ type: "room:returnToLobby" });
  };

  return (
    <main className="scr scr--results">
      <TopBar
        title={
          <span className="results-game">
            {fmt(t("results.title"), { game: gameTitle(lang, gameId, game?.title ?? gameId) })}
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
                const p = roomState.players[row.playerId];
                // co-op: nobody is first or last
                const first = !coop && marks.first.has(row.playerId);
                const last = !coop && marks.last.has(row.playerId);
                return (
                  <ResultRow
                    key={row.playerId}
                    row={{
                      id: row.playerId,
                      rank: coop ? null : row.rank,
                      nickname: p?.nickname ?? "—",
                      avatarKey: p?.avatarKey,
                      me: row.playerId === currentPlayerId,
                      first,
                      last,
                      offline: p?.connectionStatus === "offline",
                      value: view
                        ? view.valueOf(row.playerId)
                        : row.scoreDelta !== undefined
                          ? row.scoreDelta.toLocaleString()
                          : undefined,
                      sub: view?.subOf?.(row.playerId),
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
            <div className="results-dock__row">
              <Button size="lg" className="results-next" onClick={next}>
                {t("results.other")}
              </Button>
              <Button kind="primary" icon="replay" size="lg" className="results-replay" disabled={!canReplay} onClick={replay}>
                {t("results.replay")}
              </Button>
            </div>
            <Button
              kind="ghost"
              size="sm"
              className="results-to-lobby"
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
        onSettings={() => setSettingsOpen(true)}
      />
      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      <ConfirmDialog
        open={leaveOpen}
        onClose={() => setLeaveOpen(false)}
        onConfirm={leaveRoom}
        title={t("frame.leave.title")}
        body={leaveBodyFor(t, roomState, currentPlayerId)}
        confirmLabel={t("frame.leave.confirm")}
        cancelLabel={t("kick.cancel")}
      />
    </main>
  );
};

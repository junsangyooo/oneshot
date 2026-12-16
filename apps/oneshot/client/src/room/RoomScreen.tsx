import { useEffect, useState } from "react";
import type { GameCatalogItem, GameId, PartyRoomState, PublicPlayerState } from "@oneshot/shared";
import { gameCatalog } from "@oneshot/shared";
import { useRoomStore } from "../app/useRoomStore";
import { GameLobbySetup, hasLobbySetup, selectGameMessage } from "../games/registry";
import { fmt, useLangStore, useT } from "../i18n";
import { Button, Chip, ConfirmDialog, GameThumb, Icon, IconButton, PlayerSeat, Sheet, TopBar } from "../ui/kit";
import { allMembers, memberOf } from "./members";
import { RoomMenu } from "./RoomMenu";
import type { SeatLayout } from "../ui/kit";
import { SettingsModal } from "../ui/SettingsSheet";
import { GameDetailSheet } from "./GameDetailSheet";
import { GamePicker } from "./GamePicker";
import { InviteCard, InviteRow, InviteSheet } from "./Invite";
import { LinkLostBar } from "./LinkLostBar";
import { gameMetaLine, isAdultGame, titleOf } from "./gameInfo";

type RoomScreenProps = {
  roomState: PartyRoomState;
  currentPlayerId: string | null;
};

/* The player list changes shape with head count so it never becomes a wall:
   up to 8 → cards, 9–16 → avatar tiles, 17+ → compact rows with "+n show all". */
const seatLayoutFor = (count: number): SeatLayout => (count <= 8 ? "card" : count <= 16 ? "tile" : "compact");
const COMPACT_VISIBLE = 15;

/* true from the width where the picker sits inline next to the lobby */
const WIDE_QUERY = "(min-width: 1180px)";
const useWide = (): boolean => {
  const [wide, setWide] = useState(() => window.matchMedia(WIDE_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(WIDE_QUERY);
    const onChange = () => setWide(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return wide;
};

/* SCR-LOBBY: who is here, how to invite, which game is picked, and either the
   start button or the reason it is locked. */
export const RoomScreen = ({ roomState, currentPlayerId }: RoomScreenProps) => {
  const t = useT();
  const lang = useLangStore((s) => s.lang);
  const send = useRoomStore((state) => state.send);
  const pickerRequested = useRoomStore((state) => state.pickerRequested);
  const setPickerRequested = useRoomStore((state) => state.setPickerRequested);
  // the socket is being recovered: nothing can be sent, the top bar says so
  const linkLost = useRoomStore((state) => state.linkLost);
  const wide = useWide();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [allOpen, setAllOpen] = useState(false);
  const [detail, setDetail] = useState<GameCatalogItem | null>(null);
  const [kickTarget, setKickTarget] = useState<PublicPlayerState | null>(null);
  /* the game the host just picked, when it has lobby options and the screen is
     narrow: its card sits under the fold there (a host pressed start without
     ever seeing it), so the card opens its options sheet — once, for that pick */
  const [setupAsk, setSetupAsk] = useState<GameId | null>(null);

  const players = allMembers(roomState);
  const me = memberOf(roomState, currentPlayerId);
  const isHost = me?.isHost ?? false;
  const host = roomState.players[roomState.hostPlayerId] ?? players.find((p) => p.isHost) ?? players[0];
  const selectedGame = gameCatalog.find((g) => g.id === roomState.selectedGameId) ?? null;
  const offlineCount = players.filter((p) => p.connectionStatus !== "online").length;
  const alone = players.length <= 1;
  const layout = seatLayoutFor(players.length);

  // results → "pick next game" lands here with the picker already open (host only)
  useEffect(() => {
    if (!pickerRequested) return;
    setPickerRequested(false);
    if (isHost) setPickerOpen(true);
  }, [pickerRequested, isHost, setPickerRequested]);

  /* Why the start button is locked right now (null = can start). The server
     says so in `startBlock`; the local count only covers older servers. */
  const sittingOut = players.filter((p) => p.sittingOut).length;
  const seated = roomState.startBlock?.seated ?? players.length - sittingOut;
  const block: "min" | "max" | null = !selectedGame
    ? null
    : roomState.startBlock !== undefined
      ? roomState.startBlock === null
        ? null
        : roomState.startBlock.reason === "TOO_MANY_PLAYERS"
          ? "max"
          : "min"
      : seated < selectedGame.minPlayers
        ? "min"
        : selectedGame.maxPlayers !== null && seated > selectedGame.maxPlayers
          ? "max"
          : null;
  // how many must watch before the game fits (only while over the cap)
  const mustWatch =
    selectedGame?.maxPlayers != null && !selectedGame.extraWatch // two-seat games seat themselves
      ? Math.max(0, players.length - selectedGame.maxPlayers)
      : 0;
  const lockReason = (() => {
    // a new room starts with no game: the pick comes first
    if (!selectedGame) return t("lobby.lock.noGame");
    if (!block) return null;
    const game = titleOf(lang, selectedGame);
    if (block === "min") {
      return fmt(t("lobby.lock.min"), {
        game,
        min: selectedGame.minPlayers,
        need: selectedGame.minPlayers - seated,
      });
    }
    return fmt(t("lobby.lock.max"), { game, max: selectedGame.maxPlayers ?? 0, n: seated });
  })();
  const lockSub =
    block === "max" && selectedGame?.maxPlayers != null
      ? fmt(t("lobby.lock.max.sub"), { need: seated - selectedGame.maxPlayers })
      : null;
  // "sit this one out": offered while the table is over the cap, and kept
  // visible for anyone already sitting out so they can come back
  const showSitOut = !!me && (block === "max" || !!me.sittingOut);
  const sitOutButton = showSitOut ? (
    <Button
      icon="eye"
      size="lg"
      className="lobby-sitout"
      aria-pressed={!!me?.sittingOut}
      onClick={() => send({ type: "room:sitOut", sitOut: !me?.sittingOut })}
    >
      {t(me?.sittingOut ? "lobby.sitOut.on" : "lobby.sitOut")}
    </Button>
  ) : null;
  const sitCountNode =
    mustWatch > 0 ? (
      <p className="lobby-sitcount">{fmt(t("lobby.sitOut.count"), { n: sittingOut, need: mustWatch })}</p>
    ) : null;
  const lockNode = lockReason ? (
    <p className="lobby-lock">
      <Icon name="warning" />
      <span className="lobby-lock__text">
        <span>{lockReason}</span>
        {lockSub ? <small>{lockSub}</small> : null}
      </span>
    </p>
  ) : null;

  const seat = (p: PublicPlayerState, seatLayout: SeatLayout) => {
    // a stand-in host cannot remove the real (dropped) host — the server refuses it
    const kickable = isHost && p.id !== currentPlayerId && p.id !== roomState.hostPlayerId;
    return (
      <PlayerSeat
        key={p.id}
        layout={seatLayout}
        nickname={p.nickname}
        avatarKey={p.avatarKey}
        me={p.id === currentPlayerId}
        host={p.id === roomState.hostPlayerId}
        tempHost={roomState.temporaryHostPlayerId === p.id}
        offline={p.connectionStatus !== "online"}
        watching={!!p.sittingOut}
        status={
          p.id === roomState.temporaryHostPlayerId && p.id !== roomState.hostPlayerId
            ? t("role.temp")
            : p.isHost || p.id === roomState.hostPlayerId
              ? t("role.host")
              : p.sittingOut
                ? t("lobby.sitOut.status")
                : t(`status.${p.connectionStatus}`)
        }
        onPress={kickable ? () => setKickTarget(p) : undefined}
        pressLabel={kickable ? fmt(t("kick.label"), { name: p.nickname }) : undefined}
      />
    );
  };

  const visiblePlayers = layout === "compact" ? players.slice(0, COMPACT_VISIBLE) : players;
  const hiddenCount = players.length - visiblePlayers.length;

  const openDetail = (game: GameCatalogItem) => setDetail(game);
  const pick = (game: GameCatalogItem) => {
    setSetupAsk(!wide && hasLobbySetup(game.id) ? game.id : null);
    send(selectGameMessage(game.id));
    setDetail(null);
    setPickerOpen(false);
  };

  const startButton = (
    <Button
      kind="primary"
      size="lg"
      block
      className="lobby-start"
      disabled={lockReason !== null || linkLost}
      onClick={() => send({ type: "room:startGame" })}
    >
      {t("lobby.start")}
    </Button>
  );

  const picker = (
    <GamePicker
      catalog={gameCatalog}
      playerCount={players.length}
      selectedId={roomState.selectedGameId}
      onOpen={openDetail}
    />
  );

  return (
    <main className={`scr scr--lobby ${wide ? "is-wide" : ""}`}>
      {linkLost ? (
        <LinkLostBar />
      ) : (
        <TopBar
          title={fmt(t("lobby.title"), { name: host?.nickname ?? "" })}
          sub={<span className="lobby-code">#{roomState.roomCode}</span>}
          actions={
            <>
              <IconButton icon="gear" label={t("home.config")} onClick={() => setSettingsOpen(true)} />
              <IconButton icon="dots" label={t("lobby.menu")} onClick={() => setMenuOpen(true)} />
            </>
          }
        />
      )}

      <div className="lobby-body">
        <div className="lobby-side">
          {wide || alone ? (
            <InviteCard roomCode={roomState.roomCode} hero={!wide && alone} />
          ) : (
            <InviteRow roomCode={roomState.roomCode} onOpenSheet={() => setInviteOpen(true)} />
          )}

          <section className="lobby-players">
            <h2 className="lobby-heading">
              <Icon name="users" />
              <span>{fmt(t("lobby.players"), { n: players.length })}</span>
              {offlineCount > 0 ? <small>{fmt(t("lobby.offlineCount"), { n: offlineCount })}</small> : null}
              {sittingOut > 0 ? (
                <small className="lobby-watching">{fmt(t("lobby.watching"), { n: sittingOut })}</small>
              ) : null}
            </h2>
            <div className={`seat-grid seat-grid--${layout}`} data-count={players.length}>
              {visiblePlayers.map((p) => seat(p, layout))}
            </div>
            {hiddenCount > 0 ? (
              <Button kind="ghost" className="lobby-show-all" onClick={() => setAllOpen(true)}>
                {fmt(t("lobby.showAll"), { n: hiddenCount })}
              </Button>
            ) : null}
          </section>
        </div>

        <div className="lobby-main">
          {selectedGame ? (
            <section className="selected-game">
              <GameThumb id={selectedGame.id} className="selected-game__thumb" />
              <div className="selected-game__text">
                <span className="selected-game__label">{t("lobby.selected")}</span>
                <span className="selected-game__name">{titleOf(lang, selectedGame)}</span>
                <span className="selected-game__meta">
                  <Icon name="users" />
                  <span>{gameMetaLine(lang, selectedGame)}</span>
                  {isAdultGame(selectedGame.id) ? <Chip kind="adult">19+</Chip> : null}
                </span>
                {wide ? lockNode : null}
                {wide ? sitCountNode : null}
              </div>
              <div className="selected-game__actions">
                <Button kind="ghost" icon="help" className="selected-game__rules" onClick={() => openDetail(selectedGame)}>
                  {t("lobby.rulesMore")}
                </Button>
                {isHost && !wide ? (
                  <Button kind="ghost" className="selected-game__change" onClick={() => setPickerOpen(true)}>
                    {t("lobby.change")}
                  </Button>
                ) : null}
                {wide ? (
                  isHost ? (
                    <div className="selected-game__start">
                      {sitOutButton}
                      {startButton}
                    </div>
                  ) : (
                    <div className="selected-game__start">
                      {sitOutButton}
                      <span className="lobby-guest-note">
                        <Icon name="spinner" className="ui-spin" />
                        <span>{t("lobby.hostStarts")}</span>
                      </span>
                    </div>
                  )
                ) : null}
              </div>
            </section>
          ) : (
            // nothing picked yet (a new room): the host's first move is the picker
            <section className="selected-game is-empty">
              <span className="selected-game__thumb selected-game__thumb--empty" aria-hidden="true">
                <Icon name="cards" />
              </span>
              <div className="selected-game__text">
                <span className="selected-game__label">{t("lobby.selected")}</span>
                <span className="selected-game__name">{t("lobby.noGame")}</span>
                {wide ? lockNode : null}
              </div>
              {isHost && !wide ? (
                <div className="selected-game__actions">
                  <Button kind="primary" icon="cards" className="selected-game__change" onClick={() => setPickerOpen(true)}>
                    {t("lobby.pickGame")}
                  </Button>
                </div>
              ) : wide ? (
                <div className="selected-game__actions">
                  <div className="selected-game__start">
                    {isHost ? (
                      startButton
                    ) : (
                      <span className="lobby-guest-note">
                        <Icon name="spinner" className="ui-spin" />
                        <span>{t("lobby.hostPicks")}</span>
                      </span>
                    )}
                  </div>
                </div>
              ) : null}
            </section>
          )}
          {selectedGame ? (
            <GameLobbySetup
              gameId={selectedGame.id}
              readOnly={!isHost}
              autoOpen={isHost && !wide && setupAsk === selectedGame.id}
              onAutoOpened={() => setSetupAsk(null)}
            />
          ) : null}

          {/* wide: the game list sits inline — the host picks from it, guests read it */}
          {wide ? (
            <section className="lobby-picker">
              <h2 className="lobby-heading">
                <Icon name="cards" />
                <span>{t("picker.inline")}</span>
              </h2>
              {picker}
            </section>
          ) : null}
        </div>
      </div>

      {/* phone / tablet: the one primary action is docked at the bottom */}
      {!wide ? (
        <footer className="lobby-dock">
          {lockNode}
          {sitCountNode}
          <div className={`lobby-dock__row ${sitOutButton && isHost ? "has-two" : ""}`}>
            {sitOutButton}
            {isHost ? (
              startButton
            ) : sitOutButton ? null : (
              <p className="lobby-guest-note">
                <Icon name="spinner" className="ui-spin" />
                <span>{t(selectedGame ? "lobby.hostStarts" : "lobby.hostPicks")}</span>
              </p>
            )}
          </div>
          {!isHost && sitOutButton ? (
            <p className="lobby-guest-note">
              <Icon name="spinner" className="ui-spin" />
              <span>{t("lobby.hostStarts")}</span>
            </p>
          ) : null}
        </footer>
      ) : null}

      <Sheet
        open={pickerOpen && !wide}
        onClose={() => setPickerOpen(false)}
        title={fmt(t("picker.title"), { n: players.length })}
        className="picker-sheet"
      >
        {picker}
      </Sheet>

      <GameDetailSheet
        game={detail}
        onClose={() => setDetail(null)}
        playerCount={players.length}
        foot={
          isHost ? (
            detail && detail.id !== roomState.selectedGameId ? (
              <Button kind="primary" size="lg" block className="detail-pick" onClick={() => pick(detail)}>
                {t("detail.pick")}
              </Button>
            ) : undefined
          ) : (
            // only the host picks: guests see the same button, locked
            <Button kind="primary" size="lg" block className="detail-pick" disabled>
              {t("detail.pick")}
            </Button>
          )
        }
      />

      <InviteSheet open={inviteOpen} onClose={() => setInviteOpen(false)} roomCode={roomState.roomCode} />

      <Sheet
        open={allOpen}
        onClose={() => setAllOpen(false)}
        title={fmt(t("lobby.players"), { n: players.length })}
        className="players-sheet"
      >
        <div className="seat-grid seat-grid--card">{players.map((p) => seat(p, "card"))}</div>
      </Sheet>

      <RoomMenu
        roomState={roomState}
        currentPlayerId={currentPlayerId}
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
      />

      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />

      <ConfirmDialog
        open={kickTarget != null}
        onClose={() => setKickTarget(null)}
        onConfirm={() => {
          if (kickTarget) send({ type: "room:kickPlayer", playerId: kickTarget.id });
        }}
        title={fmt(t("kick.title"), { name: kickTarget?.nickname ?? "" })}
        body={t("kick.body")}
        confirmLabel={t("kick.confirm")}
        cancelLabel={t("kick.cancel")}
      />

    </main>
  );
};

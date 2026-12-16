import { useState } from "react";
import type { ReactNode } from "react";
import type { GameId, PartyRoomState } from "@oneshot/shared";
import { useRoomStore } from "../../app/useRoomStore";
import { gameTitle, useLangStore, useT } from "../../i18n";
import { faceOf } from "../../room/members";
import { LinkLostBar } from "../../room/LinkLostBar";
import { RoomMenu } from "../../room/RoomMenu";
import { Avatar, Button, Chip, Icon, IconButton, TopBar } from "../../ui/kit";
import { SettingsModal } from "../../ui/SettingsSheet";

/* =========================================================
   A two-seat game's results phase (chess, gomoku): the win /
   lose cards and the host's next actions (the same buttons as
   the shared results screen, AGENTS §9-6).
   ========================================================= */

const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");

export type DuelCard = {
  playerId: string | null;
  outcome: "win" | "lose" | "draw";
  /** the side's token (king / stone) and its name ("백") */
  token: ReactNode;
  side: string;
};

export const DuelResult = ({
  gameId,
  roomState,
  currentPlayerId,
  headline,
  detail,
  cards,
  onShowBoard,
}: {
  gameId: GameId;
  roomState: PartyRoomState;
  currentPlayerId: string | null;
  headline: string;
  detail: string;
  cards: DuelCard[];
  onShowBoard: () => void;
}) => {
  const t = useT();
  const lang = useLangStore((s) => s.lang);
  const send = useRoomStore((s) => s.send);
  const setPickerRequested = useRoomStore((s) => s.setPickerRequested);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // one leave question for the whole screen: RoomMenu's (in the store, like ResultsScreen)
  const setLeaveOpen = useRoomStore((s) => s.setLeaveAsk);
  // the socket is being recovered: nothing can be sent, the top bar says so
  const linkLost = useRoomStore((s) => s.linkLost);
  // the host may be one of the watchers
  const me = currentPlayerId ? (roomState.players[currentPlayerId] ?? roomState.spectators?.[currentPlayerId]) : null;
  const isHost = me?.isHost ?? false;
  const canReplay = roomState.startBlock == null;

  return (
    <main className={cx("scr du-result", `scr--${gameId}-result`)}>
      {linkLost ? (
        <LinkLostBar />
      ) : (
        <TopBar
          title={`${gameTitle(lang, gameId, gameId)} · ${t("duel.result")}`}
          sub={`#${roomState.roomCode}`}
          actions={
            <>
              <IconButton icon="gear" label={t("settings.title")} onClick={() => setSettingsOpen(true)} />
              <IconButton icon="dots" label={t("results.menu")} onClick={() => setMenuOpen(true)} />
            </>
          }
        />
      )}
      <div className="du-result__body">
        <div className="du-result__lead">
          <h1 className="du-result__headline">{headline}</h1>
          <p className="du-result__detail">{detail}</p>
        </div>
        <div className="du-result__cards">
          {cards.map((card, i) => {
            // a player who left after the game keeps a name and face (departed)
            const p = card.playerId ? faceOf(roomState, card.playerId) : null;
            return (
              <div key={card.playerId ?? i} className={cx("du-card", `is-${card.outcome}`)} data-outcome={card.outcome}>
                <Chip kind={card.outcome === "win" ? "turn" : "info"} className="du-card__tag">
                  {t(`duel.outcome.${card.outcome}`)}
                </Chip>
                <Avatar avatarKey={p?.avatarKey} size="lg" empty={!p} />
                <span className="du-card__name">
                  {p && card.playerId === currentPlayerId ? <Chip kind="me">{t("seat.me")}</Chip> : null}
                  <span className="du-card__nick">{p?.nickname ?? "—"}</span>
                </span>
                <span className="du-card__token">{card.token}</span>
                <span className="du-card__side">{card.side}</span>
              </div>
            );
          })}
        </div>
        <Button kind="ghost" size="sm" className="du-result__board" onClick={onShowBoard}>
          {t("duel.showBoard")}
        </Button>
      </div>

      <footer className="du-result__dock">
        {isHost ? (
          <>
            <div className="du-result__row">
              <Button
                size="lg"
                className="du-result__next"
                disabled={linkLost}
                onClick={() => {
                  setPickerRequested(true);
                  send({ type: "room:returnToLobby" });
                }}
              >
                {t("results.other")}
              </Button>
              <Button
                kind="primary"
                icon="replay"
                size="lg"
                className="du-result__replay"
                disabled={!canReplay || linkLost}
                // one message: the server swaps picked sides and starts the same game
                onClick={() => send({ type: "room:replay" })}
              >
                {t("results.replay")}
              </Button>
            </div>
            <Button
              kind="ghost"
              size="sm"
              className="du-result__lobby"
              disabled={linkLost}
              onClick={() => send({ type: "room:returnToLobby" })}
            >
              {t("results.toLobby")}
            </Button>
          </>
        ) : (
          <>
            <p className="du-result__note">
              <Icon name="flag" />
              <span>{t("results.hostPicking")}</span>
            </p>
            <Button kind="ghost" icon="leave" className="du-result__leave results-leave" onClick={() => setLeaveOpen(true)}>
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

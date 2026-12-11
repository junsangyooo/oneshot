import { useState } from "react";
import type { PartyRoomState } from "@oneshot/shared";
import { useRoomStore } from "../app/useRoomStore";
import { fmt, useT } from "../i18n";
import { Avatar, Button, ConfirmDialog, Icon, Sheet } from "../ui/kit";
import type { IconName } from "../ui/kit";
import { useBackGuard } from "../ui/useBackGuard";
import { allMembers, memberOf, successorOf } from "./members";

/* The room's ⋯ menu (SCR-LOBBY menu-host / menu-guest), shared by the lobby
   and the results screen.
   Host: hand the room over · close the room · leave · settings.
   Guest: leave · settings.
   Every destructive item goes through a confirm; leaving as the host says who
   takes over. */

/** "진행은 민수에게 넘어가요" — only when the leaver runs the room and someone remains */
export const leaveBodyFor = (
  t: (key: string) => string,
  roomState: PartyRoomState,
  currentPlayerId: string | null,
): string => {
  const me = memberOf(roomState, currentPlayerId);
  const next = successorOf(roomState, currentPlayerId);
  if (!next) return t("leave.body.last");
  return me?.isHost ? fmt(t("leave.body.host"), { name: next.nickname }) : t("leave.body");
};

const MenuItem = ({
  id,
  icon,
  name,
  sub,
  danger = false,
  onSelect,
}: {
  id: string;
  icon: IconName;
  name: string;
  sub?: string;
  danger?: boolean;
  onSelect: () => void;
}) => (
  <button type="button" className={`menu-item ${danger ? "menu-item--danger" : ""}`} data-item={id} onClick={onSelect}>
    <Icon name={icon} />
    <span className="menu-item__text">
      <span className="menu-item__name">{name}</span>
      {sub ? <span className="menu-item__sub">{sub}</span> : null}
    </span>
  </button>
);

export const RoomMenu = ({
  roomState,
  currentPlayerId,
  open,
  onClose,
  onSettings,
}: {
  roomState: PartyRoomState;
  currentPlayerId: string | null;
  open: boolean;
  onClose: () => void;
  onSettings: () => void;
}) => {
  const t = useT();
  const send = useRoomStore((s) => s.send);
  const leaveRoom = useRoomStore((s) => s.leaveRoom);
  const [transferOpen, setTransferOpen] = useState(false);
  const [closeOpen, setCloseOpen] = useState(false);
  // in the store: the question stays up when the host starts a game under it
  const leaveOpen = useRoomStore((s) => s.leaveAsk);
  const setLeaveOpen = useRoomStore((s) => s.setLeaveAsk);
  // Browser Back in the lobby / on the results asks first, like in a game.
  useBackGuard(() => setLeaveOpen(true));

  const me = memberOf(roomState, currentPlayerId);
  const isHost = me?.isHost ?? false;
  // only the real host may hand the room over or close it (a stand-in cannot)
  const ownsRoom = !!me && roomState.hostPlayerId === me.id;
  const others = allMembers(roomState).filter((p) => p.id !== currentPlayerId);
  const next = successorOf(roomState, currentPlayerId);
  const then = (open$: () => void) => () => {
    onClose();
    open$();
  };

  return (
    <>
      <Sheet open={open} onClose={onClose} title={t("lobby.menu")} className="menu-sheet">
        {ownsRoom && others.length > 0 ? (
          <MenuItem id="transfer" icon="crown" name={t("menu.transfer")} onSelect={then(() => setTransferOpen(true))} />
        ) : null}
        {ownsRoom ? (
          <MenuItem
            id="close"
            icon="close"
            danger
            name={t("lobby.closeRoom")}
            sub={t("lobby.closeRoom.sub")}
            onSelect={then(() => setCloseOpen(true))}
          />
        ) : null}
        {roomState.phase !== "game" && me ? (
          <button
            type="button"
            className="menu-item"
            data-item="sitout"
            aria-pressed={!!me.sittingOut}
            onClick={() => {
              send({ type: "room:sitOut", sitOut: !me.sittingOut });
              onClose();
            }}
          >
            <Icon name="eye" />
            <span className="menu-item__text">
              <span className="menu-item__name">{t(me.sittingOut ? "lobby.sitOut.on" : "lobby.sitOut")}</span>
            </span>
          </button>
        ) : null}
        <MenuItem
          id="leave"
          icon="leave"
          danger
          name={t("frame.menu.leave")}
          sub={isHost && next ? fmt(t("leave.body.host"), { name: next.nickname }) : undefined}
          onSelect={then(() => setLeaveOpen(true))}
        />
        <MenuItem id="settings" icon="gear" name={t("lobby.settings")} onSelect={then(onSettings)} />
      </Sheet>

      {/* hand the room over: pick a member (offline members cannot take it) */}
      <Sheet
        open={transferOpen}
        onClose={() => setTransferOpen(false)}
        title={t("menu.transfer.title")}
        className="menu-sheet transfer-sheet"
      >
        {others.map((p) => {
          const offline = p.connectionStatus !== "online";
          return (
            <button
              key={p.id}
              type="button"
              className="menu-item transfer-item"
              data-player={p.id}
              disabled={offline}
              onClick={() => {
                send({ type: "room:transferHost", playerId: p.id });
                setTransferOpen(false);
              }}
            >
              <Avatar avatarKey={p.avatarKey} size="sm" />
              <span className="menu-item__text">
                <span className="menu-item__name">{p.nickname}</span>
                {offline ? <span className="menu-item__sub">{t("menu.transfer.offline")}</span> : null}
              </span>
            </button>
          );
        })}
      </Sheet>

      <ConfirmDialog
        open={closeOpen}
        onClose={() => setCloseOpen(false)}
        onConfirm={() => send({ type: "room:close" })}
        title={t("eject.title")}
        body={t("eject.body")}
        confirmLabel={t("eject.confirm")}
        cancelLabel={t("eject.abort")}
      />

      <Sheet
        open={leaveOpen}
        onClose={() => setLeaveOpen(false)}
        title={t("frame.leave.title")}
        variant="dialog"
        className="leave-dialog"
        foot={
          <div className="ui-confirm__actions">
            <Button className="leave-dialog__stay" onClick={() => setLeaveOpen(false)}>
              {t("kick.cancel")}
            </Button>
            <Button
              kind="danger"
              className="leave-dialog__go"
              onClick={() => {
                setLeaveOpen(false);
                leaveRoom();
              }}
            >
              {t("frame.leave.confirm")}
            </Button>
          </div>
        }
      >
        <p className="ui-text">{leaveBodyFor(t, roomState, currentPlayerId)}</p>
      </Sheet>
    </>
  );
};

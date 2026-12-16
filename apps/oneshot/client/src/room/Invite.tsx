import { useEffect, useState } from "react";
import { clientConfig } from "../config/env";
import { useRoomStore } from "../app/useRoomStore";
import { fmt, useT } from "../i18n";
import { copyText, selectShownText } from "../ui/clipboard";
import { Button, IconButton, Sheet } from "../ui/kit";

/* Invite pieces of the lobby. Copy buttons copy EXACTLY what their label says:
   the code button the bare code, the link button the join URL. */

const joinUrlFor = (roomCode: string): string => `${clientConfig.publicOrigin}/r/${roomCode}`;

export const canShare = (): boolean =>
  typeof navigator !== "undefined" && typeof navigator.share === "function";

/* QR modules are scanner content, not theme decoration: always dark on a
   light quiet zone so every phone camera reads it in both themes. */
const QR_DARK = "#111111";
const QR_LIGHT = "#FFFFFF";

const QrCode = ({ value, className }: { value: string; className?: string }) => {
  const [url, setUrl] = useState("");
  useEffect(() => {
    let cancelled = false;
    // the encoder is its own chunk: only the invite sheet ever draws a code
    void import("qrcode")
      .then((QRCode) => QRCode.toDataURL(value, { margin: 1, width: 480, color: { dark: QR_DARK, light: QR_LIGHT } }))
      .then((d) => !cancelled && setUrl(d))
      .catch(() => !cancelled && setUrl(""));
    return () => {
      cancelled = true;
    };
  }, [value]);
  return <div className={`qr ${className ?? ""}`}>{url ? <img src={url} alt="QR" /> : null}</div>;
};

export const useInviteActions = (roomCode: string) => {
  const t = useT();
  const joinUrl = joinUrlFor(roomCode);
  const toast = (message: string) => useRoomStore.setState({ toast: message });
  // The clipboard can be missing or refuse (insecure origin, in-app browser,
  // no permission). Then: select the text where it is shown and say what to do
  // — a copy button that silently does nothing reads as broken.
  const copy = (text: string, done: string) =>
    void copyText(text).then((copied) => {
      if (copied) {
        toast(done);
        return;
      }
      toast(selectShownText(text) ? t("copy.failed.selected") : fmt(t("copy.failed.text"), { text }));
    });
  return {
    joinUrl,
    copyCode: () => copy(roomCode, t("lobby.copied.code")),
    copyLink: () => copy(joinUrl, t("lobby.copied.link")),
    // the link alone: apps such as KakaoTalk send `text` as a second message
    // after the link (its preview already names the room)
    share: () =>
      void navigator
        .share({ url: joinUrl })
        .catch(() => undefined), // dismissed share sheet is not an error
  };
};

/* The three invite actions. `share` exists only where the OS share sheet
   does; elsewhere the link-copy button is the last action instead. */
const InviteButtons = ({ roomCode, stacked = false }: { roomCode: string; stacked?: boolean }) => {
  const t = useT();
  const invite = useInviteActions(roomCode);
  return (
    <div className={`invite-actions ${stacked ? "invite-actions--stacked" : ""}`}>
      <Button icon="copy" className="invite-copy-code" onClick={invite.copyCode}>
        {t("lobby.copyCode")}
      </Button>
      <Button icon="link" className="invite-copy-link" onClick={invite.copyLink}>
        {t("lobby.copyLink")}
      </Button>
      {canShare() ? (
        <Button
          icon="share"
          kind={stacked ? "primary" : "secondary"}
          size={stacked ? "lg" : "md"}
          className="invite-share"
          onClick={invite.share}
        >
          {stacked ? t("lobby.shareLong") : t("lobby.share")}
        </Button>
      ) : null}
    </div>
  );
};

/* Big card: the lobby's centrepiece while the host is alone, and the left
   column's top card on wide screens. */
export const InviteCard = ({ roomCode, hero = false }: { roomCode: string; hero?: boolean }) => {
  const t = useT();
  return (
    <section className={`invite-card ${hero ? "invite-card--hero" : ""}`}>
      {hero ? <h2 className="invite-card__title">{t("lobby.inviteTitle")}</h2> : null}
      <QrCode value={joinUrlFor(roomCode)} />
      <div className="invite-card__code">
        <span className="invite-card__label">{t("lobby.code")}</span>
        <span className="room-code">{roomCode}</span>
      </div>
      <InviteButtons roomCode={roomCode} stacked={hero} />
    </section>
  );
};

/* One compact row for phones once friends are in: code, copy, share (or link
   copy where sharing is unavailable), and the QR button that opens the sheet. */
export const InviteRow = ({ roomCode, onOpenSheet }: { roomCode: string; onOpenSheet: () => void }) => {
  const t = useT();
  const invite = useInviteActions(roomCode);
  return (
    <section className="invite-row">
      <div className="invite-row__code">
        <span className="invite-card__label">{t("lobby.code")}</span>
        <span className="room-code">{roomCode}</span>
      </div>
      {/* one group: if the row is too narrow the three move down together */}
      <div className="invite-row__actions">
        <Button icon="copy" className="invite-copy-code" onClick={invite.copyCode}>
          {t("lobby.copyCode")}
        </Button>
        {canShare() ? (
          <IconButton icon="share" label={t("lobby.share")} className="invite-share" onClick={invite.share} />
        ) : (
          <IconButton icon="link" label={t("lobby.copyLink")} className="invite-copy-link" onClick={invite.copyLink} />
        )}
        <IconButton icon="qr" label={t("lobby.qr")} className="invite-open" onClick={onOpenSheet} />
      </div>
    </section>
  );
};

export const InviteSheet = ({
  open,
  onClose,
  roomCode,
}: {
  open: boolean;
  onClose: () => void;
  roomCode: string;
}) => {
  const t = useT();
  return (
    <Sheet open={open} onClose={onClose} title={t("lobby.inviteSheet")} className="invite-sheet">
      <QrCode value={joinUrlFor(roomCode)} className="qr--big" />
      <div className="invite-card__code">
        <span className="invite-card__label">{t("lobby.code")}</span>
        <span className="room-code">{roomCode}</span>
      </div>
      <InviteButtons roomCode={roomCode} stacked />
    </Sheet>
  );
};

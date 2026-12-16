import { memo, useEffect, useState } from "react";
import { NICKNAME_MAX, NICKNAME_MIN } from "@oneshot/shared";
import { LANGS, LANG_LABEL, fmt, useLangStore, useT } from "../i18n";
import type { Lang } from "../i18n";
import { THEMES, THEME_LABEL_KEY, useTheme } from "../theme";
import type { ThemeId } from "../theme";
import { loadThemeFonts } from "../theme/fonts";
import { AVATARS, resolveAvatar } from "../design/avatars";
import { useIdentity } from "../app/identity";
import { useRoomStore } from "../app/useRoomStore";
import { exitFullscreen, useFullscreen, useFullscreenPref, enterFullscreen } from "./useFullscreen";
import { useWakePref, wakeLockSupported } from "./useWakeLock";
import { Avatar, Button, Segmented, Sheet, TextField, Toggle } from "./kit";
import { useLatest } from "./useLatest";

/* Settings (SCR-SETTINGS): nickname, avatar, theme, language, keep-screen-on,
   fullscreen. Every change applies at once and is stored on this device;
   rows whose API is missing on this device are not rendered at all.
   Closed, nothing of it is mounted (SettingsModal below): it reads the room
   state, so a mounted body would re-render on every room update. */
const SettingsBody = ({
  open,
  onClose,
  onSaveNickname,
}: {
  open: boolean;
  onClose: () => void;
  onSaveNickname?: (nickname: string) => void;
}) => {
  const t = useT();
  const fullscreen = useFullscreen();
  const autoFullscreen = useFullscreenPref((s) => s.auto);
  const setAutoFullscreen = useFullscreenPref((s) => s.setAuto);
  const wakeOn = useWakePref((s) => s.on);
  const setWakeOn = useWakePref((s) => s.setOn);
  const identity = useIdentity();
  const lang = useLangStore((s) => s.lang);
  const setLang = useLangStore((s) => s.setLang);
  const theme = useTheme((s) => s.theme);
  const setTheme = useTheme((s) => s.setTheme);
  const roomState = useRoomStore((s) => s.roomState);
  const send = useRoomStore((s) => s.send);
  const [nickname, setNickname] = useState(identity.nickname);
  const [nickError, setNickError] = useState<string | null>(null);

  // The theme switch lives here: have the other theme's fonts ready before
  // it is tapped, so switching does not flash the fallback face.
  useEffect(() => {
    if (open) for (const id of THEMES) loadThemeFonts(id);
  }, [open]);
  // re-seed only when the sheet opens (not while typing, when the saved name moves)
  const savedNickname = useLatest(identity.nickname);
  useEffect(() => {
    if (open) {
      setNickname(savedNickname.current);
      setNickError(null);
    }
  }, [open, savedNickname]);

  // The character is locked once a game is running (server: updateProfile).
  const inGame = roomState?.phase === "game";
  const inRoom = roomState != null;
  // In a room the server keeps characters unique (while it fits the set): the
  // one I actually have is the checked one, and those others hold are taken.
  const joinedId = useRoomStore((s) => s.joinResult?.playerId ?? null);
  const members = roomState
    ? [...Object.values(roomState.players), ...Object.values(roomState.spectators ?? {})]
    : [];
  const myAvatar = members.find((p) => p.id === joinedId)?.avatarKey;
  const currentAvatar = inRoom && myAvatar ? resolveAvatar(myAvatar).id : identity.avatarId;
  const takenAvatars = new Set(
    members.length <= AVATARS.length
      ? members.filter((p) => p.id !== joinedId).map((p) => resolveAvatar(p.avatarKey).id)
      : [],
  );

  /* true when the typed nickname was valid (and saved if it changed) */
  const commitNickname = (): boolean => {
    const next = nickname.trim();
    if (next.length < NICKNAME_MIN || next.length > NICKNAME_MAX) {
      setNickError(fmt(t("settings.err.nickname"), { min: NICKNAME_MIN, max: NICKNAME_MAX }));
      return false;
    }
    setNickError(null);
    if (next !== identity.nickname) {
      identity.setNickname(next);
      if (inRoom) send({ type: "room:updateProfile", nickname: next });
      onSaveNickname?.(next);
    }
    return true;
  };

  const close = () => {
    // an invalid draft is dropped rather than trapping the player in the sheet
    if (nickname.trim().length > 0 || identity.nickname.length > 0) commitNickname();
    onClose();
  };

  const pickAvatar = (id: string) => {
    identity.setAvatar(id);
    if (inRoom) send({ type: "room:updateProfile", avatarKey: id });
  };
  const pickTheme = (next: ThemeId) => {
    setTheme(next);
    if (inRoom) send({ type: "room:updateProfile", themeId: next });
  };

  return (
    <Sheet
      open={open}
      onClose={close}
      title={t("settings.title")}
      className="settings-sheet"
      foot={
        <Button block size="lg" onClick={close}>
          {t("action.close")}
        </Button>
      }
    >
      <TextField
        label={t("settings.nickname")}
        value={nickname}
        maxLength={NICKNAME_MAX}
        error={nickError}
        onChange={(value) => {
          setNickname(value);
          setNickError(null);
        }}
        onBlur={() => {
          if (nickname.trim().length > 0) commitNickname();
        }}
      />

      <div className="set-block">
        <span className="set-label">{t("settings.avatar")}</span>
        {inGame ? (
          <p className="ui-text set-note">{t("settings.avatarLocked")}</p>
        ) : (
          <div className="avatar-picker" role="radiogroup" aria-label={t("settings.avatar")}>
            {AVATARS.map((a) => (
              <button
                key={a.id}
                type="button"
                role="radio"
                aria-checked={a.id === currentAvatar}
                aria-label={
                  takenAvatars.has(a.id) ? `${t(`avatar.${a.id}`)} · ${t("settings.avatarTaken")}` : t(`avatar.${a.id}`)
                }
                title={takenAvatars.has(a.id) ? t("settings.avatarTaken") : undefined}
                disabled={takenAvatars.has(a.id)}
                className={`avatar-picker__opt ${a.id === currentAvatar ? "is-on" : ""} ${takenAvatars.has(a.id) ? "is-taken" : ""}`}
                onClick={() => pickAvatar(a.id)}
              >
                <Avatar avatarKey={a.id} />
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="set-rows">
        <div className="set-row">
          <span className="set-row__label">{t("settings.theme")}</span>
          <Segmented<ThemeId>
            label={t("settings.theme")}
            value={theme}
            options={THEMES.map((id) => ({ value: id, label: t(THEME_LABEL_KEY[id]) }))}
            onChange={pickTheme}
          />
        </div>
        <div className="set-row">
          <span className="set-row__label">
            {t("settings.language")}
            <small>{t("settings.languageSub")}</small>
          </span>
          <Segmented<Lang>
            label={t("settings.language")}
            value={lang}
            options={LANGS.map((id) => ({ value: id, label: LANG_LABEL[id] }))}
            onChange={setLang}
          />
        </div>
        {wakeLockSupported() ? (
          <div className="set-row">
            <span className="set-row__label">
              {t("settings.wake")}
              <small>{t("settings.wakeSub")}</small>
            </span>
            <Toggle
              label={t("settings.wake")}
              checked={wakeOn}
              onChange={setWakeOn}
              onLabel={t("toggle.on")}
              offLabel={t("toggle.off")}
            />
          </div>
        ) : null}
        {/* not rendered at all where the API is missing (iPhone Safari) */}
        {fullscreen.supported ? (
          <div className="set-row">
            <span className="set-row__label">
              {t("settings.fullscreen")}
              <small>{t("settings.fullscreenSub")}</small>
            </span>
            <span className="set-row__controls">
              {fullscreen.active ? (
                <Button kind="ghost" size="sm" onClick={() => void exitFullscreen()}>
                  {t("settings.fullscreenExit")}
                </Button>
              ) : null}
              <Toggle
                label={t("settings.fullscreen")}
                checked={autoFullscreen}
                onChange={(on) => {
                  setAutoFullscreen(on);
                  if (on && inGame) void enterFullscreen();
                }}
                onLabel={t("toggle.on")}
                offLabel={t("toggle.off")}
              />
            </span>
          </div>
        ) : null}
      </div>
    </Sheet>
  );
};

type SettingsModalProps = {
  open: boolean;
  onClose: () => void;
  onSaveNickname?: (nickname: string) => void;
};
export const SettingsModal = memo(
  (props: SettingsModalProps) => (props.open ? <SettingsBody {...props} /> : null),
  (a, b) => !a.open && !b.open,
);

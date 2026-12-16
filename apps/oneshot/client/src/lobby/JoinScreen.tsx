import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useRoomStore } from "../app/useRoomStore";
import { useIdentity } from "../app/identity";
import { fetchRoomSummary } from "../app/roomSummary";
import type { RoomSummary } from "../app/roomSummary";
import { NICKNAME_MAX, gameCatalog } from "@oneshot/shared";
import { AVATARS } from "../design/avatars";
import { fmt, gameTitle, useLangStore, useT } from "../i18n";
import { useTheme } from "../theme";
import { Avatar, Banner, Button, Chip, Icon, IconButton, TextField, TopBar } from "../ui/kit";
import { SettingsModal } from "../ui/SettingsSheet";
import { StateScreen } from "../ui/states";
import { copyText } from "../ui/clipboard";
import { useLatest } from "../ui/useLatest";

/* SCR-JOIN: landing page for invite links / QR scans (/r/CODE). The room
   already exists, so there is a nickname, an avatar and one join button — no
   room creation here. "Different code?" leads to the home screen. */

const inKakaoTalk = (): boolean => /KAKAOTALK/i.test(globalThis.navigator?.userAgent ?? "");
const isAndroid = (): boolean => /Android/i.test(globalThis.navigator?.userAgent ?? "");

export const JoinScreen = ({ roomCode }: { roomCode: string }) => {
  const t = useT();
  const lang = useLangStore((s) => s.lang);
  const joinRoom = useRoomStore((state) => state.joinRoom);
  const connectionState = useRoomStore((state) => state.connectionState);
  const identity = useIdentity();
  const theme = useTheme((s) => s.theme);
  const [nickname, setNickname] = useState(identity.nickname);
  const [nickError, setNickError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // undefined = still loading (or lookup failed), null = no such room
  const [summary, setSummary] = useState<RoomSummary | null | undefined>(undefined);
  const [linkCopied, setLinkCopied] = useState(false);
  // which button was pressed — only that one shows progress
  const [pending, setPending] = useState<"resume" | "join">("join");
  const nickRef = useRef<HTMLInputElement | null>(null);
  const connecting = connectionState === "connecting";

  // The preview, and whether the typed name is a dropped seat that can be
  // resumed. Re-asked (debounced) as the name changes.
  const askedName = nickname.trim();
  // the first lookup goes out at once; later ones (the name being typed) wait
  const summaryRef = useLatest(summary);
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(
      () => {
        void fetchRoomSummary(roomCode, askedName || undefined).then((result) => {
          if (!cancelled) setSummary(result);
        });
      },
      summaryRef.current === undefined ? 0 : 250,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [roomCode, askedName, summaryRef]);

  if (summary === null) {
    const home = () => {
      window.location.href = "/";
    };
    // "make a room" really makes one when this device already has a nickname
    const create = () => {
      const name = identity.nickname.trim();
      if (name.length === 0) home();
      else void useRoomStore.getState().createRoom(name, { avatarKey: identity.avatarId, themeId: theme });
    };
    return <StateScreen kind="roomNotFound" onHome={home} onRetry={create} />;
  }

  // mid-game joiners watch and are seated when the next game starts (a game
  // still in its setup step seats them now: the server says which)
  const running = summary?.joinsAsSpectator ?? summary?.phase === "game";
  const runningGame = summary?.activeGameId ?? summary?.selectedGameId;
  const canResume = !!summary?.resumeCandidate && askedName.length > 0;

  const doJoin = (resume: boolean) => {
    if (connecting) return;
    const name = nickname.trim();
    if (name.length === 0) {
      setNickError(t("home.err.nickname"));
      nickRef.current?.focus();
      return;
    }
    identity.setNickname(name);
    setPending(resume ? "resume" : "join");
    void joinRoom(roomCode, name, { avatarKey: identity.avatarId, themeId: theme, resume });
  };
  // Enter = the primary action on screen
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    doJoin(canResume);
  };

  const openExternal = () => {
    const url = window.location.href;
    if (isAndroid()) {
      window.location.href = `intent://${url.replace(/^https?:\/\//, "")}#Intent;scheme=https;package=com.android.chrome;end`;
      return;
    }
    void copyText(url).then((copied) => {
      if (copied) {
        setLinkCopied(true);
        return;
      }
      // nothing could copy (in-app browsers often refuse): show the link itself
      useRoomStore.setState({ toast: fmt(t("copy.failed.text"), { text: url }) });
    });
  };

  const phaseText = summary
    ? summary.phase === "game" && runningGame
      ? fmt(t(summary.joinsAsSpectator === false ? "join.phase.setup" : "join.phase.game"), {
          game: gameTitle(lang, runningGame, gameCatalog.find((g) => g.id === runningGame)?.title ?? runningGame),
        })
      : t(`join.phase.${summary.phase}`)
    : null;

  return (
    <main className="scr scr--join">
      <TopBar
        title={<span className="join-code">#{roomCode}</span>}
        actions={<IconButton icon="gear" label={t("home.config")} onClick={() => setSettingsOpen(true)} />}
      />

      <div className="join-body">
        {inKakaoTalk() ? (
          <Banner
            kind="info"
            icon="external"
            action={
              <Button size="sm" onClick={openExternal}>
                {isAndroid() ? t("join.inapp.chrome") : t("lobby.copyLink")}
              </Button>
            }
          >
            {linkCopied ? t("join.inapp.copied") : t("join.inapp")}
          </Banner>
        ) : null}

        {/* room preview: reserved height so the form does not jump when it loads */}
        <section className="join-preview" aria-busy={summary === undefined}>
          {summary ? (
            <>
              <div className="join-preview__head">
                <Chip icon="users">{fmt(t("join.players"), { n: summary.playerCount })}</Chip>
                {(summary.spectatorCount ?? 0) > 0 ? (
                  <Chip icon="eye">{fmt(t("lobby.watching"), { n: summary.spectatorCount ?? 0 })}</Chip>
                ) : null}
              </div>
              {summary.hostNickname ? (
                <h1 className="join-preview__room">{fmt(t("lobby.title"), { name: summary.hostNickname })}</h1>
              ) : null}
              <span className="join-preview__phase">{phaseText}</span>
            </>
          ) : null}
        </section>

        <form className="join-form" onSubmit={onSubmit} autoComplete="off" noValidate>
          <TextField
            label={t("home.nickname")}
            value={nickname}
            maxLength={NICKNAME_MAX}
            error={nickError}
            inputRef={nickRef}
            autoFocus
            onChange={(value) => {
              setNickname(value);
              setNickError(null);
            }}
          />
          {canResume ? (
            <section className="join-resume">
              <div className="join-resume__who">
                <Avatar avatarKey={identity.avatarId} />
                <div className="join-resume__text">
                  <b>{fmt(t("join.resume.title"), { name: askedName })}</b>
                  <span>{t("join.resume.sub")}</span>
                </div>
              </div>
              <Button
                kind="primary"
                size="lg"
                block
                type="submit"
                className="join-resume__go"
                loading={connecting && pending === "resume"}
              >
                {t("join.resume.go")}
              </Button>
            </section>
          ) : null}
          <div className="set-block">
            <span className="set-label">{t("settings.avatar")}</span>
            <div className="avatar-picker" role="radiogroup" aria-label={t("settings.avatar")}>
              {AVATARS.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  role="radio"
                  aria-checked={a.id === identity.avatarId}
                  aria-label={t(`avatar.${a.id}`)}
                  className={`avatar-picker__opt ${a.id === identity.avatarId ? "is-on" : ""}`}
                  onClick={() => identity.setAvatar(a.id)}
                >
                  <Avatar avatarKey={a.id} />
                </button>
              ))}
            </div>
          </div>
          {running && !canResume ? (
            <p className="join-note">
              <Icon name="clock" />
              <span>{t("join.running")}</span>
            </p>
          ) : null}
          <Button
            kind={canResume ? "secondary" : "primary"}
            size="lg"
            block
            type={canResume ? "button" : "submit"}
            icon={running ? "eye" : undefined}
            className="join-go"
            loading={connecting && pending === "join"}
            onClick={canResume ? () => doJoin(false) : undefined}
          >
            {running ? t("join.watch") : canResume ? t("join.fresh") : t("home.join")}
          </Button>
          {canResume ? <p className="join-hint">{fmt(t("join.fresh.hint"), { name: askedName })}</p> : null}
        </form>

        <a className="join-other" href="/">
          {t("join.other")} ›
        </a>
      </div>

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onSaveNickname={(n) => setNickname(n)}
      />
    </main>
  );
};

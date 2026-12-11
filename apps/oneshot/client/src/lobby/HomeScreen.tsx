import { useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { GameCatalogItem } from "@oneshot/shared";
import { clientConfig } from "../config/env";
import { useRoomStore } from "../app/useRoomStore";
import { useIdentity } from "../app/identity";
import { fetchRoomSummary } from "../app/roomSummary";
import { fmt, useLangStore, useT } from "../i18n";
import { useTheme } from "../theme";
import { GAME_ORDER } from "../design/games";
import { Button, CodeField, GameCard, IconButton, TextField, TopBar } from "../ui/kit";
import { SettingsModal } from "../ui/SettingsSheet";
import { GameDetailSheet } from "../room/GameDetailSheet";
import { gameMetaLine, gameStyle, isAdultGame, listedGames, titleOf } from "../room/gameInfo";

/* The home preview shows the games in GAME_ORDER that the catalog marks
   "available"; flipping a game's status surfaces it here automatically. */
const PREVIEW_GAMES = listedGames().filter((game) => GAME_ORDER.includes(game.id));

const CODE_LENGTH = clientConfig.roomCodeLength;

/* SCR-HOME: create a room, or join with a code heard out loud.
   Enter follows intent: any character in the code field means JOIN (short
   codes get an error under the field); only an empty code field creates. */
export const HomeScreen = () => {
  const t = useT();
  const lang = useLangStore((s) => s.lang);
  const createRoom = useRoomStore((state) => state.createRoom);
  const joinRoom = useRoomStore((state) => state.joinRoom);
  const connectionState = useRoomStore((state) => state.connectionState);
  const identity = useIdentity();
  const theme = useTheme((s) => s.theme);
  const [nickname, setNickname] = useState(identity.nickname);
  const [code, setCode] = useState("");
  const [nickError, setNickError] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  // which button the player pressed — only that one shows progress
  const [pending, setPending] = useState<"create" | "join" | null>(null);
  const [checking, setChecking] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [detail, setDetail] = useState<GameCatalogItem | null>(null);
  const nickRef = useRef<HTMLInputElement | null>(null);
  const codeRef = useRef<HTMLInputElement | null>(null);

  const busy = checking || connectionState === "connecting";
  const hasCode = code.length > 0;
  const profile = useMemo(() => ({ avatarKey: identity.avatarId, themeId: theme }), [identity.avatarId, theme]);

  const onCode = (raw: string) => {
    setCode(raw.replace(/[^a-zA-Z0-9]/g, "").toUpperCase().slice(0, CODE_LENGTH));
    setCodeError(null);
  };

  /* the trimmed nickname, or null after flagging the field */
  const validNickname = (): string | null => {
    const name = nickname.trim();
    if (name.length === 0) {
      setNickError(t("home.err.nickname"));
      nickRef.current?.focus();
      return null;
    }
    identity.setNickname(name);
    return name;
  };

  const doCreate = async () => {
    if (busy) return;
    const name = validNickname();
    if (!name) return;
    setPending("create");
    await createRoom(name, profile);
    setPending(null);
  };

  const doJoin = async () => {
    if (busy) return;
    if (code.length < CODE_LENGTH) {
      setCodeError(fmt(t("home.err.codeShort"), { n: CODE_LENGTH }));
      codeRef.current?.focus();
      return;
    }
    const name = validNickname();
    if (!name) return;
    setPending("join");
    setChecking(true);
    // an unknown code is an inline error here, not a trip to an error page
    const summary = await fetchRoomSummary(code, name);
    setChecking(false);
    if (summary === null) {
      setPending(null);
      setCodeError(t("home.err.noRoom"));
      codeRef.current?.focus();
      return;
    }
    if (summary?.resumeCandidate) {
      // that name has a dropped seat in this room: the join page asks
      // "resume or join as someone new" instead of silently seating a "name2"
      window.location.href = `/r/${code}`;
      return;
    }
    await joinRoom(code, name, profile);
    setPending(null);
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (hasCode) void doJoin();
    else void doCreate();
  };

  return (
    <main className="scr scr--home">
      <TopBar
        brand
        title="OneShot"
        actions={<IconButton icon="gear" label={t("home.config")} onClick={() => setSettingsOpen(true)} />}
      />

      <div className="home-body">
        <div className="home-lead">
          <h1 className="home-title">{t("home.title")}</h1>

          <form className="home-form" onSubmit={onSubmit} autoComplete="off" noValidate>
            <TextField
              label={t("home.nickname")}
              value={nickname}
              maxLength={12}
              error={nickError}
              inputRef={nickRef}
              onChange={(value) => {
                setNickname(value);
                setNickError(null);
                // stored as typed, so a refresh never loses it
                identity.setNickname(value.trim());
              }}
            />
            {/* hidden default submit so Enter always routes through onSubmit */}
            <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
            <Button
              kind={hasCode ? "secondary" : "primary"}
              size="lg"
              block
              loading={pending === "create"}
              disabled={busy || nickname.trim().length === 0}
              onClick={() => void doCreate()}
            >
              {t("home.create")}
            </Button>

            <div className="home-or" role="separator">
              <span>{t("home.or")}</span>
            </div>

            <CodeField
              label={t("home.code")}
              value={code}
              length={CODE_LENGTH}
              error={codeError}
              hint={hasCode ? undefined : fmt(t("home.codeHint"), { n: CODE_LENGTH })}
              inputRef={codeRef}
              onChange={onCode}
            />
            <Button
              kind={hasCode ? "primary" : "secondary"}
              size="md"
              block
              loading={pending === "join"}
              disabled={busy || !hasCode}
              onClick={() => void doJoin()}
            >
              {t("home.join")}
            </Button>
          </form>
        </div>

        <section className="home-games" aria-label={fmt(t("home.games"), { n: PREVIEW_GAMES.length })}>
          <h2 className="home-games__title">{fmt(t("home.games"), { n: PREVIEW_GAMES.length })}</h2>
          <div className="home-games__grid">
            {PREVIEW_GAMES.map((game) => (
              <GameCard
                key={game.id}
                id={game.id}
                title={titleOf(lang, game)}
                meta={gameMetaLine(lang, game)}
                tag={gameStyle(lang, game.id)}
                adult={isAdultGame(game.id)}
                onPress={() => setDetail(game)}
              />
            ))}
          </div>
        </section>
      </div>

      <GameDetailSheet game={detail} onClose={() => setDetail(null)} />
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onSaveNickname={(n) => setNickname(n)}
      />
    </main>
  );
};

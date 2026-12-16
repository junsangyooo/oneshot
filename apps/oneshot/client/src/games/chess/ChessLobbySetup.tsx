import type { ChessMinutes } from "@oneshot/shared";
import { CHESS_MAX_INCREMENT_SECONDS, CHESS_MINUTES } from "@oneshot/shared";
import { fmt, useT } from "../../i18n";
import { Avatar, Chip, Segmented, Stepper } from "../../ui/kit";
import { DuelLobbyCard, useSeated } from "../duel/DuelLobby";
import { SetupGroup, SetupLine, useLobbyOptions } from "../lobbySetup";
import type { LobbySetupProps } from "../lobbySetup";
import { ChessPieceArt } from "./ChessPieces";
import { parseChessChoice, rememberChessChoice, rememberedChessChoice } from "./options";
import type { ChessChoice } from "./options";

/* Lobby card: who plays which colour, and the clock. The host edits it;
   everyone else sees the same chips read-only. */
export const ChessLobbySetup = ({ readOnly = false, autoOpen, onAutoOpened }: LobbySetupProps) => {
  const t = useT();
  const { seated } = useSeated();
  const [choice, setChoice] = useLobbyOptions<ChessChoice>("chess", parseChessChoice, rememberedChessChoice);
  const patch = (part: Partial<ChessChoice>) => {
    const next = { ...choice, ...part };
    rememberChessChoice(next);
    setChoice(next);
  };
  const { mode, minutes } = choice;
  const increment = minutes === 0 ? 0 : choice.increment;

  // colours go to the two people who play; a pick that is no longer seated falls back to seat order
  const players = seated.slice(0, 2);
  const has = (id: string | null) => !!id && players.some((p) => p.id === id);
  const white = has(choice.whiteId) ? choice.whiteId! : (players.find((p) => p.id !== choice.blackId)?.id ?? null);
  const black = players.find((p) => p.id !== white)?.id ?? null;
  const nameOf = (id: string | null) => players.find((p) => p.id === id)?.nickname ?? "—";
  const swap = () => patch({ whiteId: black, blackId: white });

  const seatCard = (side: "w" | "b", id: string | null) => {
    const p = players.find((x) => x.id === id);
    return (
      <button
        type="button"
        className="du-seatpick"
        data-side={side}
        aria-label={fmt(t("chess.setup.seat"), { color: t(`chess.color.${side}`), name: p?.nickname ?? "" })}
        onClick={swap}
      >
        <span className="du-seatpick__token">
          <ChessPieceArt color={side} type="k" />
        </span>
        <span className="du-seatpick__side">{t(`chess.color.${side}`)}</span>
        <Avatar avatarKey={p?.avatarKey} size="sm" empty={!p} />
        <span className="du-seatpick__name">{p?.nickname ?? "—"}</span>
      </button>
    );
  };

  const timeLabel =
    minutes === 0
      ? t("chess.setup.noClock")
      : increment > 0
        ? fmt(t("chess.setup.clockInc"), { n: minutes, s: increment })
        : fmt(t("chess.setup.min"), { n: minutes });

  return (
    <DuelLobbyCard
      gameId="chess"
      readOnly={readOnly}
      autoOpen={autoOpen}
      onAutoOpened={onAutoOpened}
      sheetTitle={t("chess.setup.sheet")}
      options={{
        whitePlayerId: mode === "pick" ? white : null,
        blackPlayerId: mode === "pick" ? black : null,
        minutes,
        incrementSeconds: increment,
      }}
      chips={
        <>
          <Chip className="du-lobby__color">
            {mode === "pick"
              ? fmt(t("chess.setup.seats"), { white: nameOf(white), black: nameOf(black) })
              : t("chess.setup.colorRandom")}
          </Chip>
          <Chip icon="clock" className="du-lobby__time">
            {timeLabel}
          </Chip>
        </>
      }
    >
      <SetupGroup label={t("chess.setup.color")}>
        <Segmented
          label={t("chess.setup.color")}
          value={mode}
          onChange={(value) => patch({ mode: value })}
          options={[
            { value: "random", label: t("duel.setup.random") },
            { value: "pick", label: t("chess.setup.pick") },
          ]}
        />
        {mode === "pick" ? (
          <div className="du-seatpicks">
            {seatCard("w", white)}
            {seatCard("b", black)}
          </div>
        ) : null}
      </SetupGroup>
      <SetupGroup label={t("chess.setup.time")}>
        <Segmented
          label={t("chess.setup.time")}
          value={String(minutes)}
          onChange={(value) => patch({ minutes: Number(value) as ChessMinutes })}
          options={CHESS_MINUTES.map((m) => ({
            value: String(m),
            label: m === 0 ? t("duel.setup.none") : fmt(t("chess.setup.min"), { n: m }),
          }))}
        />
        <SetupLine label={t("chess.setup.increment")} off={minutes === 0 ? t("chess.setup.increment.off") : null}>
          <Stepper
            label={t("chess.setup.increment")}
            value={increment}
            min={0}
            max={minutes === 0 ? 0 : CHESS_MAX_INCREMENT_SECONDS}
            onChange={(value) => patch({ increment: value })}
            decreaseLabel={t("stepper.decrease")}
            increaseLabel={t("stepper.increase")}
          />
        </SetupLine>
      </SetupGroup>
    </DuelLobbyCard>
  );
};

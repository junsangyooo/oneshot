import type { GomokuBlackChoice, GomokuOptions, GomokuRule, GomokuTurnSeconds } from "@oneshot/shared";
import { GOMOKU_BLACK_CHOICES, GOMOKU_RULES, GOMOKU_TURN_SECONDS, defaultGomokuOptions } from "@oneshot/shared";
import { fmt, useT } from "../../i18n";
import { Chip, Segmented } from "../../ui/kit";
import { LobbySetupCard, SetupGroup, useLobbyOptions, useSeated } from "../chess/duel";
import type { LobbySetupProps } from "../chess/duel";
import { GomokuStone } from "./GomokuBoard";

/* kept for the session so a trip through the picker keeps the host's choices */
let remembered: GomokuOptions = { ...defaultGomokuOptions };

const parseOptions = (raw: Record<string, unknown>): GomokuOptions | null =>
  GOMOKU_RULES.includes(raw.rule as GomokuRule) &&
  GOMOKU_TURN_SECONDS.includes(raw.turnSeconds as GomokuTurnSeconds) &&
  GOMOKU_BLACK_CHOICES.includes(raw.black as GomokuBlackChoice)
    ? { rule: raw.rule as GomokuRule, turnSeconds: raw.turnSeconds as GomokuTurnSeconds, black: raw.black as GomokuBlackChoice }
    : null;

/** "한 판 더" with a picked black: the other player takes black (null = random stays random) */
export const gomokuRematchOptions = (raw: Record<string, unknown> | undefined): Record<string, unknown> | null => {
  const options = raw ? parseOptions(raw) : null;
  if (!options || options.black === "random") return null;
  return { ...options, black: options.black === "host" ? "guest" : "host" };
};

/* Lobby card: rule set, move clock, who takes black. The host edits it;
   everyone else sees the same chips read-only. */
export const GomokuLobbySetup = ({ readOnly = false, autoOpen, onAutoOpened }: LobbySetupProps) => {
  const t = useT();
  const { seated: players } = useSeated();
  const [options, setOptions] = useLobbyOptions<GomokuOptions>("gomoku", parseOptions, () => remembered);
  const patch = (part: Partial<GomokuOptions>) => {
    remembered = { ...options, ...part };
    setOptions(remembered);
  };

  // among the people who play, the server calls the room host (else the first seat) "host"
  const host = players.find((p) => p.isHost) ?? players[0];
  const guest = players.find((p) => p.id !== host?.id);
  const blackName =
    options.black === "random" ? t("duel.setup.random") : ((options.black === "host" ? host : guest)?.nickname ?? "—");

  return (
    <LobbySetupCard
      gameId="gomoku"
      readOnly={readOnly}
      autoOpen={autoOpen}
      onAutoOpened={onAutoOpened}
      sheetTitle={t("gomoku.setup.sheet")}
      options={options}
      chips={
        <>
          <Chip className="du-lobby__rule">{t(`gomoku.rule.${options.rule}`)}</Chip>
          <Chip icon="clock" className="du-lobby__time">
            {options.turnSeconds === 0 ? t("gomoku.setup.noLimit") : fmt(t("gomoku.setup.sec"), { n: options.turnSeconds })}
          </Chip>
          <Chip className="du-lobby__black">
            <span className="du-lobby__stone">
              <GomokuStone color="black" />
            </span>
            {blackName}
          </Chip>
        </>
      }
    >
      <SetupGroup label={t("gomoku.setup.rule")}>
        <Segmented
          label={t("gomoku.setup.rule")}
          value={options.rule}
          onChange={(rule) => patch({ rule })}
          options={GOMOKU_RULES.map((r) => ({ value: r, label: t(`gomoku.rule.${r}`) }))}
        />
        <p className="du-setup__hint">{t(`gomoku.rule.${options.rule}.hint`)}</p>
      </SetupGroup>
      <SetupGroup label={t("gomoku.setup.time")}>
        <Segmented
          label={t("gomoku.setup.time")}
          value={String(options.turnSeconds)}
          onChange={(value) => patch({ turnSeconds: Number(value) as GomokuTurnSeconds })}
          options={GOMOKU_TURN_SECONDS.map((s) => ({
            value: String(s),
            label: s === 0 ? t("duel.setup.none") : fmt(t("gomoku.setup.sec"), { n: s }),
          }))}
        />
      </SetupGroup>
      <SetupGroup label={t("gomoku.setup.black")}>
        <Segmented<GomokuBlackChoice>
          label={t("gomoku.setup.black")}
          value={options.black}
          onChange={(black) => patch({ black })}
          options={[
            { value: "random", label: t("duel.setup.random") },
            { value: "host", label: host?.nickname ?? "—" },
            { value: "guest", label: guest?.nickname ?? "—" },
          ]}
        />
      </SetupGroup>
    </LobbySetupCard>
  );
};

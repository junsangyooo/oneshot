import { useState } from "react";
import type { GomokuBlackChoice, GomokuOptions, GomokuTurnSeconds } from "@oneshot/shared";
import { GOMOKU_RULES, GOMOKU_TURN_SECONDS, defaultGomokuOptions } from "@oneshot/shared";
import { fmt, useT } from "../../i18n";
import { Chip, Segmented } from "../../ui/kit";
import { LobbySetupCard, SetupGroup, useSeated } from "../chess/duel";
import { GomokuStone } from "./GomokuBoard";

/* kept for the session so "one more game" keeps the host's choices */
let remembered: GomokuOptions = { ...defaultGomokuOptions };

/* Host-only lobby card: rule set, move clock, who takes black. */
export const GomokuLobbySetup = () => {
  const t = useT();
  const { seated: players } = useSeated();
  const [options, setOptions] = useState<GomokuOptions>(remembered);
  const patch = (part: Partial<GomokuOptions>) =>
    setOptions((prev) => {
      remembered = { ...prev, ...part };
      return remembered;
    });

  // among the people who play, the server calls the room host (else the first seat) "host"
  const host = players.find((p) => p.isHost) ?? players[0];
  const guest = players.find((p) => p.id !== host?.id);
  const blackName =
    options.black === "random" ? t("duel.setup.random") : ((options.black === "host" ? host : guest)?.nickname ?? "—");

  return (
    <LobbySetupCard
      gameId="gomoku"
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

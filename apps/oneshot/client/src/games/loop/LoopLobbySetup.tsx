import type { LoopDifficulty, LoopOptions } from "@oneshot/shared";
import { LOOP_DIFFICULTIES, LOOP_SIZES, isRaceFinish, sanitizeLoopOptions } from "@oneshot/shared";
import { fmt, useT } from "../../i18n";
import { Chip, Segmented } from "../../ui/kit";
import { RaceFinishBlock, RaceFinishChip } from "../frame/race";
import { LobbySetupCard, SetupGroup, useLobbyOptions } from "../lobbySetup";
import type { LobbySetupProps } from "../lobbySetup";
import { loadLoopOptions, saveLoopOptions } from "./options";

const parseOptions = (raw: Record<string, unknown>): LoopOptions | null =>
  LOOP_SIZES.includes(raw.size as number) &&
  LOOP_DIFFICULTIES.includes(raw.difficulty as LoopDifficulty) &&
  isRaceFinish(raw.finish)
    ? sanitizeLoopOptions(raw)
    : null;

/* Lobby card for the selected loop game: size, difficulty and how the race
   ends as chips; the host edits them in the card's sheet. */
export const LoopLobbySetup = (props: LobbySetupProps) => {
  const t = useT();
  const [options, setOptions] = useLobbyOptions<LoopOptions>("loop", parseOptions, loadLoopOptions);
  const patch = (part: Partial<LoopOptions>) => {
    const next = { ...options, ...part };
    saveLoopOptions(next);
    setOptions(next);
  };
  return (
    <LobbySetupCard
      {...props}
      gameId="loop"
      options={options}
      sheetTitle={t("loop.setup.sheet")}
      chips={
        <>
          <Chip className="lp-lobby__size">{fmt(t("loop.size"), { n: options.size })}</Chip>
          <Chip className="lp-lobby__difficulty">{t(`loop.difficulty.${options.difficulty}`)}</Chip>
          <RaceFinishChip finish={options.finish} />
        </>
      }
    >
      <SetupGroup label={t("loop.setup.size")}>
        <Segmented<string>
          label={t("loop.setup.size")}
          options={LOOP_SIZES.map((n) => ({ value: String(n), label: fmt(t("loop.size"), { n }) }))}
          value={String(options.size)}
          onChange={(value) => patch({ size: Number(value) })}
        />
      </SetupGroup>
      <SetupGroup label={t("loop.setup.difficulty")} hint={t(`loop.difficulty.${options.difficulty}.hint`)}>
        <Segmented<LoopDifficulty>
          label={t("loop.setup.difficulty")}
          options={LOOP_DIFFICULTIES.map((d) => ({ value: d, label: t(`loop.difficulty.${d}`) }))}
          value={options.difficulty}
          onChange={(difficulty) => patch({ difficulty })}
        />
      </SetupGroup>
      <RaceFinishBlock game="loop" value={options.finish} onChange={(finish) => patch({ finish })} />
    </LobbySetupCard>
  );
};

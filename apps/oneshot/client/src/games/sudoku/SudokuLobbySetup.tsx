import type { SudokuDifficulty, SudokuOptions } from "@oneshot/shared";
import { SUDOKU_DIFFICULTIES, SUDOKU_HINTS_MAX } from "@oneshot/shared";
import { fmt, useT } from "../../i18n";
import { Chip, Segmented, Stepper, Toggle } from "../../ui/kit";
import { RaceFinishBlock, RaceFinishChip } from "../frame/race";
import { LobbySetupCard, SetupGroup, SetupLine, useLobbyOptions } from "../lobbySetup";
import type { LobbySetupProps } from "../lobbySetup";
import { SUDOKU_MISTAKE_CHOICES, loadSudokuOptions, sanitizeSudokuOptions, saveSudokuOptions } from "./options";

const parseOptions = (raw: Record<string, unknown>): SudokuOptions | null =>
  SUDOKU_DIFFICULTIES.includes(raw.difficulty as SudokuDifficulty) ? sanitizeSudokuOptions(raw) : null;

/* Lobby card for the selected sudoku game: difficulty, mistakes, hints, how
   the race ends and the timer as chips; the host edits them in the card's sheet. */
export const SudokuLobbySetup = (props: LobbySetupProps) => {
  const t = useT();
  const [options, setOptions] = useLobbyOptions<SudokuOptions>("sudoku", parseOptions, loadSudokuOptions);
  const patch = (part: Partial<SudokuOptions>) => {
    const next = { ...options, ...part };
    saveSudokuOptions(next);
    setOptions(next);
  };
  const mistakeLabel = (n: number) => (n === 0 ? t("sudoku.setup.unlimited") : String(n));

  return (
    <LobbySetupCard
      {...props}
      gameId="sudoku"
      options={options}
      sheetTitle={t("sudoku.setup.sheet")}
      chips={
        <>
          <Chip className="su-lobby__difficulty">{t(`sudoku.difficulty.${options.difficulty}`)}</Chip>
          <Chip>{`${t("sudoku.setup.mistakes")} ${mistakeLabel(options.mistakeLimit)}`}</Chip>
          <Chip>{fmt(t("sudoku.hint"), { n: options.hints })}</Chip>
          <RaceFinishChip finish={options.finish} />
          {options.showTimer ? <Chip icon="clock">{t("sudoku.setup.timer")}</Chip> : null}
        </>
      }
    >
      <SetupGroup label={t("sudoku.setup.difficulty")}>
        <Segmented<SudokuDifficulty>
          label={t("sudoku.setup.difficulty")}
          options={SUDOKU_DIFFICULTIES.map((d) => ({ value: d, label: t(`sudoku.difficulty.${d}`) }))}
          value={options.difficulty}
          onChange={(difficulty) => patch({ difficulty })}
        />
      </SetupGroup>
      <RaceFinishBlock game="sudoku" value={options.finish} onChange={(finish) => patch({ finish })} />
      <SetupGroup label={t("sudoku.setup.mistakes")}>
        <Segmented<string>
          label={t("sudoku.setup.mistakes")}
          options={SUDOKU_MISTAKE_CHOICES.map((n) => ({ value: String(n), label: mistakeLabel(n) }))}
          value={String(options.mistakeLimit)}
          onChange={(value) => patch({ mistakeLimit: Number(value) })}
        />
      </SetupGroup>
      <SetupLine label={t("sudoku.setup.hints")}>
        <Stepper
          label={t("sudoku.setup.hints")}
          value={options.hints}
          min={0}
          max={SUDOKU_HINTS_MAX}
          onChange={(hints) => patch({ hints })}
          decreaseLabel={t("stepper.decrease")}
          increaseLabel={t("stepper.increase")}
        />
      </SetupLine>
      <SetupLine label={t("sudoku.setup.timer")}>
        <Toggle
          label={t("sudoku.setup.timer")}
          checked={options.showTimer}
          onChange={(showTimer) => patch({ showTimer })}
          onLabel={t("toggle.on")}
          offLabel={t("toggle.off")}
        />
      </SetupLine>
    </LobbySetupCard>
  );
};

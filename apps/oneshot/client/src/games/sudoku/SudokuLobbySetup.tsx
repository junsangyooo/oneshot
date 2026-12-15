import { useState } from "react";
import type { SudokuDifficulty, SudokuOptions } from "@oneshot/shared";
import { SUDOKU_DIFFICULTIES, SUDOKU_HINTS_MAX } from "@oneshot/shared";
import { fmt, useT } from "../../i18n";
import { Button, Chip, Icon, Segmented, Sheet, Stepper, Toggle } from "../../ui/kit";
import { useAutoOpen, useLobbyOptions, useLobbySync } from "../chess/duel";
import type { LobbySetupProps } from "../chess/duel";
import { RaceFinishBlock, RaceFinishChip } from "../frame/RaceFinishSetup";
import { SUDOKU_MISTAKE_CHOICES, loadSudokuOptions, sanitizeSudokuOptions, saveSudokuOptions } from "./options";

const parseOptions = (raw: Record<string, unknown>): SudokuOptions | null =>
  SUDOKU_DIFFICULTIES.includes(raw.difficulty as SudokuDifficulty) ? sanitizeSudokuOptions(raw) : null;

/* Lobby card for the selected sudoku game: the current options as chips, and
   (host) a sheet to change them. The options live in the room state — every
   change is sent with `room:selectGame`, the only place the server takes
   them — so guests see the same chips read-only. */
export const SudokuLobbySetup = ({ readOnly = false, autoOpen, onAutoOpened }: LobbySetupProps) => {
  const t = useT();
  const [options, setOptions] = useLobbyOptions<SudokuOptions>("sudoku", parseOptions, loadSudokuOptions);
  const [open, setOpen] = useState(false);
  useLobbySync("sudoku", options, readOnly);
  useAutoOpen({ autoOpen, readOnly, onAutoOpened }, () => setOpen(true));

  const patch = (part: Partial<SudokuOptions>) => {
    const next = { ...options, ...part };
    saveSudokuOptions(next);
    setOptions(next);
  };
  const mistakeLabel = (n: number) => (n === 0 ? t("sudoku.setup.unlimited") : String(n));

  return (
    <section className="su-lobby">
      <div className="su-lobby__head">
        <h2 className="su-lobby__title">
          <Icon name="gear" />
          <span>{t("frame.setup.title")}</span>
        </h2>
        {readOnly ? null : (
          <Button size="sm" className="su-lobby__edit" onClick={() => setOpen(true)}>
            {t("sudoku.setup.edit")}
          </Button>
        )}
      </div>
      <div className="su-lobby__chips">
        <Chip className="su-lobby__difficulty">{t(`sudoku.difficulty.${options.difficulty}`)}</Chip>
        <Chip>{`${t("sudoku.setup.mistakes")} ${mistakeLabel(options.mistakeLimit)}`}</Chip>
        <Chip>{fmt(t("sudoku.hint"), { n: options.hints })}</Chip>
        <RaceFinishChip finish={options.finish} />
        {options.showTimer ? <Chip icon="clock">{t("sudoku.setup.timer")}</Chip> : null}
      </div>

      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title={t("sudoku.setup.sheet")}
        className="su-setup"
        foot={
          <Button kind="primary" size="lg" block onClick={() => setOpen(false)}>
            {t("action.close")}
          </Button>
        }
      >
        <div className="su-setup__block">
          <span className="su-setup__label">{t("sudoku.setup.difficulty")}</span>
          <Segmented<SudokuDifficulty>
            label={t("sudoku.setup.difficulty")}
            options={SUDOKU_DIFFICULTIES.map((d) => ({ value: d, label: t(`sudoku.difficulty.${d}`) }))}
            value={options.difficulty}
            onChange={(difficulty) => patch({ difficulty })}
          />
        </div>
        <RaceFinishBlock game="sudoku" value={options.finish} onChange={(finish) => patch({ finish })} />
        <div className="su-setup__block">
          <span className="su-setup__label">{t("sudoku.setup.mistakes")}</span>
          <Segmented<string>
            label={t("sudoku.setup.mistakes")}
            options={SUDOKU_MISTAKE_CHOICES.map((n) => ({ value: String(n), label: mistakeLabel(n) }))}
            value={String(options.mistakeLimit)}
            onChange={(value) => patch({ mistakeLimit: Number(value) })}
          />
        </div>
        <div className="su-setup__row">
          <span className="su-setup__label">{t("sudoku.setup.hints")}</span>
          <Stepper
            label={t("sudoku.setup.hints")}
            value={options.hints}
            min={0}
            max={SUDOKU_HINTS_MAX}
            onChange={(hints) => patch({ hints })}
            decreaseLabel={t("stepper.decrease")}
            increaseLabel={t("stepper.increase")}
          />
        </div>
        <div className="su-setup__row">
          <span className="su-setup__label">{t("sudoku.setup.timer")}</span>
          <Toggle
            label={t("sudoku.setup.timer")}
            checked={options.showTimer}
            onChange={(showTimer) => patch({ showTimer })}
            onLabel={t("toggle.on")}
            offLabel={t("toggle.off")}
          />
        </div>
      </Sheet>
    </section>
  );
};

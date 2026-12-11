import { useEffect, useState } from "react";
import type { SudokuDifficulty, SudokuOptions } from "@oneshot/shared";
import { SUDOKU_DIFFICULTIES, SUDOKU_HINTS_MAX } from "@oneshot/shared";
import { useRoomStore } from "../../app/useRoomStore";
import { fmt, useT } from "../../i18n";
import { Button, Chip, Icon, Segmented, Sheet, Stepper, Toggle } from "../../ui/kit";
import { SUDOKU_MISTAKE_CHOICES, loadSudokuOptions, saveSudokuOptions } from "./options";

/* Host-only lobby card for the selected sudoku game: the current options as
   chips, and a sheet to change them. Every change is sent with
   `room:selectGame` (the only place the server takes options), so the puzzle
   the lobby's start button creates already uses them. */
export const SudokuLobbySetup = () => {
  const t = useT();
  const send = useRoomStore((s) => s.send);
  const [options, setOptions] = useState<SudokuOptions>(loadSudokuOptions);
  const [open, setOpen] = useState(false);

  // also on mount: picking the game in the lobby resets the server's options
  useEffect(() => {
    send({ type: "room:selectGame", gameId: "sudoku", options });
    saveSudokuOptions(options);
  }, [options, send]);

  const patch = (part: Partial<SudokuOptions>) => setOptions((prev) => ({ ...prev, ...part }));
  const mistakeLabel = (n: number) => (n === 0 ? t("sudoku.setup.unlimited") : String(n));

  return (
    <section className="su-lobby">
      <div className="su-lobby__head">
        <h2 className="su-lobby__title">
          <Icon name="gear" />
          <span>{t("frame.setup.title")}</span>
        </h2>
        <Button size="sm" className="su-lobby__edit" onClick={() => setOpen(true)}>
          {t("sudoku.setup.edit")}
        </Button>
      </div>
      <div className="su-lobby__chips">
        <Chip className="su-lobby__difficulty">{t(`sudoku.difficulty.${options.difficulty}`)}</Chip>
        <Chip>{`${t("sudoku.setup.mistakes")} ${mistakeLabel(options.mistakeLimit)}`}</Chip>
        <Chip>{fmt(t("sudoku.hint"), { n: options.hints })}</Chip>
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

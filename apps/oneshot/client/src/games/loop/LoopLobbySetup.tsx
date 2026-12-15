import { useState } from "react";
import type { LoopDifficulty, LoopOptions } from "@oneshot/shared";
import { LOOP_DIFFICULTIES, LOOP_SIZES, defaultLoopOptions, isRaceFinish, sanitizeLoopOptions } from "@oneshot/shared";
import { fmt, useT } from "../../i18n";
import { Button, Chip, Icon, Segmented, Sheet } from "../../ui/kit";
import { useAutoOpen, useLobbyOptions, useLobbySync } from "../chess/duel";
import type { LobbySetupProps } from "../chess/duel";
import { RaceFinishBlock, RaceFinishChip } from "../frame/RaceFinishSetup";

const STORAGE_KEY = "oneshot.loop.options";

const loadOptions = (): LoopOptions => {
  try {
    const saved = globalThis.localStorage?.getItem(STORAGE_KEY);
    return sanitizeLoopOptions(saved ? JSON.parse(saved) : null);
  } catch {
    return { ...defaultLoopOptions };
  }
};

const saveOptions = (options: LoopOptions): void => {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(options));
  } catch {
    /* private mode: the choice just is not remembered */
  }
};

const parseOptions = (raw: Record<string, unknown>): LoopOptions | null =>
  LOOP_SIZES.includes(raw.size as number) &&
  LOOP_DIFFICULTIES.includes(raw.difficulty as LoopDifficulty) &&
  isRaceFinish(raw.finish)
    ? sanitizeLoopOptions(raw)
    : null;

/* Lobby card for the selected loop game (same shape as sudoku's, and its
   su-lobby / su-setup styles): size and difficulty as chips; the host edits
   them in a sheet. Options travel with room:selectGame and are read once at
   the start, so guests see the same chips read-only. */
export const LoopLobbySetup = ({ readOnly = false, autoOpen, onAutoOpened }: LobbySetupProps) => {
  const t = useT();
  const [options, setOptions] = useLobbyOptions<LoopOptions>("loop", parseOptions, loadOptions);
  const [open, setOpen] = useState(false);
  useLobbySync("loop", options, readOnly);
  useAutoOpen({ autoOpen, readOnly, onAutoOpened }, () => setOpen(true));

  const patch = (part: Partial<LoopOptions>) => {
    const next = { ...options, ...part };
    saveOptions(next);
    setOptions(next);
  };

  return (
    <section className="su-lobby lp-lobby">
      <div className="su-lobby__head">
        <h2 className="su-lobby__title">
          <Icon name="gear" />
          <span>{t("frame.setup.title")}</span>
        </h2>
        {readOnly ? null : (
          <Button size="sm" className="su-lobby__edit" onClick={() => setOpen(true)}>
            {t("loop.setup.edit")}
          </Button>
        )}
      </div>
      <div className="su-lobby__chips">
        <Chip className="lp-lobby__size">{fmt(t("loop.size"), { n: options.size })}</Chip>
        <Chip className="lp-lobby__difficulty">{t(`loop.difficulty.${options.difficulty}`)}</Chip>
        <RaceFinishChip finish={options.finish} />
      </div>

      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title={t("loop.setup.sheet")}
        className="su-setup"
        foot={
          <Button kind="primary" size="lg" block onClick={() => setOpen(false)}>
            {t("action.close")}
          </Button>
        }
      >
        <div className="su-setup__block">
          <span className="su-setup__label">{t("loop.setup.size")}</span>
          <Segmented<string>
            label={t("loop.setup.size")}
            options={LOOP_SIZES.map((n) => ({ value: String(n), label: fmt(t("loop.size"), { n }) }))}
            value={String(options.size)}
            onChange={(value) => patch({ size: Number(value) })}
          />
        </div>
        <div className="su-setup__block">
          <span className="su-setup__label">{t("loop.setup.difficulty")}</span>
          <Segmented<LoopDifficulty>
            label={t("loop.setup.difficulty")}
            options={LOOP_DIFFICULTIES.map((d) => ({ value: d, label: t(`loop.difficulty.${d}`) }))}
            value={options.difficulty}
            onChange={(difficulty) => patch({ difficulty })}
          />
          <p className="lp-setup__hint">{t(`loop.difficulty.${options.difficulty}.hint`)}</p>
        </div>
        <RaceFinishBlock game="loop" value={options.finish} onChange={(finish) => patch({ finish })} />
      </Sheet>
    </section>
  );
};

import type { RaceFinish } from "@oneshot/shared";
import { RACE_FINISHES } from "@oneshot/shared";
import { useT } from "../../i18n";
import { Chip, Segmented } from "../../ui/kit";

/* Race games (sudoku, loop): when the race ends — shared lobby pieces. The
   block goes in the host's options sheet, the chip on the lobby card. */
export const RaceFinishChip = ({ finish }: { finish: RaceFinish }) => {
  const t = useT();
  return <Chip className="race-finish-chip">{t(`race.chip.${finish}`)}</Chip>;
};

export const RaceFinishBlock = ({
  game,
  value,
  onChange,
}: {
  /** whose "first" hint to show (how the rest are ranked) */
  game: "sudoku" | "loop";
  value: RaceFinish;
  onChange: (finish: RaceFinish) => void;
}) => {
  const t = useT();
  return (
    <div className="su-setup__block race-finish">
      <span className="su-setup__label">{t("race.setup.finish")}</span>
      <Segmented<RaceFinish>
        label={t("race.setup.finish")}
        options={RACE_FINISHES.map((f) => ({ value: f, label: t(`race.finish.${f}`) }))}
        value={value}
        onChange={onChange}
      />
      <p className="lp-setup__hint">{t(value === "all" ? "race.finish.all.hint" : `race.finish.first.hint.${game}`)}</p>
    </div>
  );
};

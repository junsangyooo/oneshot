import type { RaceFinish } from "@oneshot/shared";
import { RACE_FINISHES } from "@oneshot/shared";
import { useT } from "../../i18n";
import { Chip, Segmented } from "../../ui/kit";
import { useElapsedSeconds } from "../../ui/useCountdown";
import { SetupGroup } from "../lobbySetup";
import { useServerSkew } from "./useServerSkew";

/* =========================================================
   Race games (sudoku, loop): everyone solves the same puzzle
   on their own board. The pieces both draw the same way.
   ========================================================= */

/** "12:34" · "1:02:03" */
export const formatElapsed = (ms: number): string => {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  return `${h > 0 ? `${h}:` : ""}${mm}:${String(s).padStart(2, "0")}`;
};

/** Time since the race started (the server's `startedAt`), on this device's
    clock. Re-renders this chip only, once a second. */
export const ElapsedChip = ({ from, className }: { from: number; className?: string }) => {
  const seconds = useElapsedSeconds(from + useServerSkew());
  return (
    <Chip kind="timer" icon="clock" className={className}>
      {formatElapsed(seconds * 1000)}
    </Chip>
  );
};

/* When the race ends — the lobby card's chip and the block in the host's
   options sheet. */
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
    <SetupGroup
      label={t("race.setup.finish")}
      hint={t(value === "all" ? "race.finish.all.hint" : `race.finish.first.hint.${game}`)}
    >
      <Segmented<RaceFinish>
        label={t("race.setup.finish")}
        options={RACE_FINISHES.map((f) => ({ value: f, label: t(`race.finish.${f}`) }))}
        value={value}
        onChange={onChange}
      />
    </SetupGroup>
  );
};

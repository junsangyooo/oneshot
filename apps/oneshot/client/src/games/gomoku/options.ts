import type { GomokuBlackChoice, GomokuOptions, GomokuRule, GomokuTurnSeconds } from "@oneshot/shared";
import { GOMOKU_BLACK_CHOICES, GOMOKU_RULES, GOMOKU_TURN_SECONDS, defaultGomokuOptions } from "@oneshot/shared";

/* The host's gomoku options, kept for the session so a trip through the picker
   keeps them, and sent with room:selectGame (rememberedGomokuOptions). */
let remembered: GomokuOptions = { ...defaultGomokuOptions };

export const rememberedGomokuChoice = (): GomokuOptions => remembered;
export const rememberGomokuChoice = (options: GomokuOptions): void => {
  remembered = options;
};

export const parseGomokuOptions = (raw: Record<string, unknown>): GomokuOptions | null =>
  GOMOKU_RULES.includes(raw.rule as GomokuRule) &&
  GOMOKU_TURN_SECONDS.includes(raw.turnSeconds as GomokuTurnSeconds) &&
  GOMOKU_BLACK_CHOICES.includes(raw.black as GomokuBlackChoice)
    ? { rule: raw.rule as GomokuRule, turnSeconds: raw.turnSeconds as GomokuTurnSeconds, black: raw.black as GomokuBlackChoice }
    : null;

/** what this tab last chose, as room options (room:selectGame carries them) */
export const rememberedGomokuOptions = (): Record<string, unknown> => ({ ...remembered });

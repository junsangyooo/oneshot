export * from "./schema/domain";
export * from "./protocol/errors";
export * from "./protocol/messages";
export * from "./protocol/reconnectToken";
export * from "./josa";
export * from "./games/catalog";
export * from "./games/kinggame";
export * from "./games/kingMissions";
export * from "./games/liar";
export * from "./games/liarCategories";
export * from "./games/upstage";
export * from "./games/upstageRules";
export * from "./games/allout";
export * from "./games/alloutRules";
export * from "./games/dice";
export * from "./games/roulette";
export * from "./games/rummikub";
export * from "./games/chess";
export * from "./games/gomoku";
export * from "./games/sudoku";
export * from "./games/stopwatch";
export * from "./games/loop";
export * from "./games/race";

export const NICKNAME_MIN = 1;
export const NICKNAME_MAX = 16;

// Characters that draw nothing (or flip the line): control codes, zero-width
// joiners/spaces, bidi overrides, BOM, tag characters. Left in a nickname they
// make an invisible player, or two seats that look identical ("qa" / "qa\u200b").
const INVISIBLE = /[\p{Cc}\p{Cf}\u2028\u2029\u115F\u1160\u2800\u3164\uFFA0]|\u034F/gu;

/** The longest prefix of `text` within `max` UTF-16 units that does not split
 * a character (surrogate pair). */
export const clipText = (text: string, max: number): string => {
  let result = "";
  for (const char of text) {
    if (result.length + char.length > max) {
      break;
    }
    result += char;
  }
  return result;
};

/** NFC, invisible characters dropped, whitespace collapsed, cut to
 * NICKNAME_MAX code units WITHOUT splitting a character (an emoji cut in half
 * would arrive as U+FFFD). */
export const normalizeNickname = (raw: string): string => {
  const cleaned = raw.normalize("NFC").replace(/\s+/g, " ").replace(INVISIBLE, "").replace(/ {2,}/g, " ").trim();
  return clipText(cleaned, NICKNAME_MAX).trim();
};

export const isValidNickname = (raw: string): boolean => {
  const nickname = normalizeNickname(raw);
  return nickname.length >= NICKNAME_MIN && nickname.length <= NICKNAME_MAX;
};

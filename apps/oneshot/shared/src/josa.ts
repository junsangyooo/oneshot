// Korean particle (josa) selection.
//
// A particle depends on whether the word before it ends in a final consonant
// (batchim): 민수 → 민수가, 지은 → 지은이, 1번 → 1번이. Every sentence that
// interpolates a name, a number or a label must pick the particle from the
// value — never hardcode one form after a placeholder.

/** Each pair is "after a batchim / after a vowel". */
export type JosaPair = "은/는" | "이/가" | "을/를" | "과/와" | "으로/로" | "이랑/랑" | "아/야" | "이에요/예요";

const JOSA_FORMS: Record<string, JosaPair> = {
  은: "은/는",
  는: "은/는",
  이: "이/가",
  가: "이/가",
  을: "을/를",
  를: "을/를",
  과: "과/와",
  와: "과/와",
  으로: "으로/로",
  로: "으로/로",
  이랑: "이랑/랑",
  랑: "이랑/랑",
  아: "아/야",
  야: "아/야",
};

/* how a digit is read aloud: 0 영 1 일 2 이 3 삼 4 사 5 오 6 육 7 칠 8 팔 9 구 */
const DIGIT_BATCHIM = [true, true, false, true, false, false, true, true, true, false];
const DIGIT_RIEUL = [false, true, false, false, false, false, false, true, true, false];

type Ending = "vowel" | "consonant" | "rieul" | "unknown";

/** How the last pronounced character of `word` ends. Trailing brackets, quotes
 * and punctuation are skipped ("민수(1번)" ends like "번"). */
export const wordEnding = (word: string): Ending => {
  const chars = [...word.replace(/[\s)\]}'"”’.,!?~…]+$/u, "")];
  const last = chars[chars.length - 1];
  if (!last) return "unknown";
  const code = last.codePointAt(0) ?? 0;
  if (code >= 0xac00 && code <= 0xd7a3) {
    const jong = (code - 0xac00) % 28;
    return jong === 0 ? "vowel" : jong === 8 ? "rieul" : "consonant";
  }
  if (last >= "0" && last <= "9") {
    const digit = Number(last);
    return DIGIT_RIEUL[digit] ? "rieul" : DIGIT_BATCHIM[digit] ? "consonant" : "vowel";
  }
  if (/[a-z]/i.test(last)) {
    const lower = last.toLowerCase();
    // read the way Korean speakers say Latin names: Sam 샘, John 존, Bob 밥, Jack 잭 / Alex 알렉스, Mike 마이크
    if (lower === "l") return "rieul";
    return "mnbpkc".includes(lower) || /ng$/i.test(word) ? "consonant" : "vowel";
  }
  return "unknown";
};

/** The right particle of a pair for `word`. Words that cannot be read (emoji,
 * symbols) take the vowel form. */
export const josa = (word: string, pair: JosaPair): string => {
  const [afterBatchim = "", afterVowel = ""] = pair.split("/");
  const ending = wordEnding(word);
  if (pair === "으로/로") return ending === "consonant" ? afterBatchim : afterVowel;
  return ending === "consonant" || ending === "rieul" ? afterBatchim : afterVowel;
};

/** `word` with its particle attached: withJosa("1번", "이/가") → "1번이". */
export const withJosa = (word: string, pair: JosaPair): string => `${word}${josa(word, pair)}`;

const LEADING_JOSA = /^(으로|이랑|은|는|이|가|을|를|과|와|로|랑|아|야)(?=$|[\s,.!?~…·)]|[^가-힣\w])/u;

/** Text that directly follows an inserted word, with its leading particle
 * corrected for that word: fixLeadingJosa("1번", "가 2번을") → "이 2번을".
 * Text that does not start with a particle is returned unchanged. */
export const fixLeadingJosa = (word: string, following: string): string => {
  const match = LEADING_JOSA.exec(following);
  if (!match) return following;
  const found = match[1] ?? "";
  const pair = JOSA_FORMS[found];
  if (!pair) return following;
  return `${josa(word, pair)}${following.slice(found.length)}`;
};

/** Fill `{key}` placeholders.
 * - `{key:이/가}` also appends the particle that fits the value
 *   ("{name:이/가} 왕" → "민수가 왕" / "지은이 왕").
 * - `{key?one|other}` picks a word by count ("{n} {n?player|players}"). */
export const fillTemplate = (template: string, vars: Record<string, string | number>): string =>
  template
    .replace(/\{(\w+)\?([^|{}]*)\|([^{}]*)\}/gu, (whole, key: string, one: string, other: string) =>
      key in vars ? (Number(vars[key]) === 1 ? one : other) : whole,
    )
    .replace(/\{(\w+)(?::([^{}]+))?\}/gu, (whole, key: string, pair: string | undefined) => {
      if (!(key in vars)) return whole;
      const value = String(vars[key]);
      return pair ? withJosa(value, pair as JosaPair) : value;
    });

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { errorText } from "../app/errorText";
import { lookup } from "../i18n";

/* A game module refuses an action with a Korean message plus a stable reason
   key (ErrorDetail). The screen says the reason from `error.detail.<key>` in
   the reader's language — so every key a module can send needs both entries,
   and the Korean one follows the UI voice: noun ending, minimal wording
   ("더 낮은 숫자만 가능"), never 합쇼체/해요체 sentences. */
const GAMES_DIR = join(__dirname, "../../../server/src/games");
// the legality both sides share (alloutRules, upstageRules) refuses with keys too
const SHARED_GAMES_DIR = join(__dirname, "../../../shared/src/games");

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? sourceFiles(join(dir, entry.name))
      : entry.name.endsWith(".ts")
        ? [join(dir, entry.name)]
        : [],
  );

const sources = [
  ...sourceFiles(GAMES_DIR),
  ...sourceFiles(SHARED_GAMES_DIR).filter((file) => file.endsWith("Rules.ts")),
].map((file) => ({ file, text: readFileSync(file, "utf8") }));
const code = (text: string): string =>
  text
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n");

// sentence endings the UI voice does not use: …니다 / …세요 / …어요·예요·해요 / …하세요
const SENTENCE_END = /(니다|세요|[어아여예해워봐]요|죠|군요|네요)[.!?]?$/;

describe("game error reasons (server module → screen)", () => {
  const keys = new Set<string>();
  for (const { text } of sources) {
    for (const match of text.matchAll(/key: "([A-Za-z0-9.-]+)"/g)) keys.add(match[1]!);
    // refuse("메시지", "reason.key") — the helpers in duelOffers / alloutRules
    for (const match of text.matchAll(/refuse\(\s*[`"][^`"]*[`"],\s*"([A-Za-z0-9.-]+)"/g)) keys.add(match[1]!);
  }
  for (const reason of ["double-three", "double-four", "overline"]) keys.add(`gomoku.forbidden.${reason}`);

  it("finds the modules' reason keys", () => {
    expect(keys.size).toBeGreaterThan(40);
  });

  it("every reason key has a ko and an en line; en has no Korean", () => {
    for (const key of keys) {
      const ko = lookup("ko", `error.detail.${key}`);
      const en = lookup("en", `error.detail.${key}`);
      expect(ko, `ko error.detail.${key}`).toBeTypeOf("string");
      expect(en, `en error.detail.${key}`).toBeTypeOf("string");
      expect(en, key).not.toMatch(/[가-힣]/);
    }
  });

  it("Korean reason lines end in noun form", () => {
    for (const key of keys) {
      expect(lookup("ko", `error.detail.${key}`), key).not.toMatch(SENTENCE_END);
    }
  });

  it("no game module answers an action with a sentence-style Korean message", () => {
    const offenders: string[] = [];
    for (const { file, text } of sources) {
      // messages of refused actions: fail("CODE", "…"), refuse("…", key) and { …, message: "…" }
      const patterns = [
        /fail\(\s*"[A-Z_]+",\s*(["`])((?:(?!\1).)*)\1/g,
        /refuse\(\s*(["`])((?:(?!\1).)*)\1/g,
        /message:\s*(["`])((?:(?!\1).)*)\1/g,
      ];
      for (const pattern of patterns) {
        for (const match of code(text).matchAll(pattern)) {
          if (/[가-힣]/.test(match[2]!) && SENTENCE_END.test(match[2]!)) {
            offenders.push(`${file.split("/games/")[1]}: ${match[2]}`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("an English reader gets the reason in English, a Korean reader in noun form", () => {
    const refused = {
      code: "INVALID_ACTION",
      message: "더 낮은 숫자만 가능",
      clientActionId: "a",
      detail: { key: "upstage.needLower" },
    };
    expect(errorText("en", refused)).toBe("Only a lower number");
    expect(errorText("ko", refused)).toBe("더 낮은 숫자만 가능");
    const counted = { ...refused, detail: { key: "upstage.needCount", params: { count: 3 } } };
    expect(errorText("ko", counted)).toBe("3장 필수");
    expect(errorText("en", counted)).toBe("Play exactly 3");
  });
});

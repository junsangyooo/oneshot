import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AVATARS, avatarSrc, EMPTY_SEAT_ID, resolveAvatar } from "./avatars";
import { GAME_THUMB_IDS } from "./games";
import { DEFAULT_THEME, isThemeId, normalizeThemeId, THEMES } from "../theme";
import { fmt, gameRules, gameRulesLink, lookup, topicParticle } from "../i18n";
import { fitReason, gameHowto, listedGames, playersLabel } from "../room/gameInfo";

/* styles of the game frame and of every game already moved onto it */
const GAME_CSS = ["games/frame/frame.css", "games/dice/dice.css", "games/roulette/roulette.css", "games/sudoku/sudoku.css", "games/stopwatch/stopwatch.css", "games/loop/loop.css", "games/secret/secret.css", "games/liar/liar.css", "games/kinggame/kinggame.css", "games/rummikub/rummikub.css", "games/upstage/upstage.css", "games/allout/allout.css", "games/chess/duel.css", "games/chess/chess.css", "games/gomoku/gomoku.css"];

const here = path.dirname(fileURLToPath(import.meta.url));
const css = (file: string) => readFileSync(path.resolve(here, "..", file), "utf8");

describe("game thumbnails", () => {
  const dir = (theme: string) => path.resolve(here, "../../public/themes", theme, "games");
  it("lists exactly the games whose PNG exists in both themes (no 404s, no orphan art)", () => {
    for (const theme of THEMES) {
      const onDisk = readdirSync(dir(theme))
        .filter((file) => file.endsWith(".webp"))
        .map((file) => file.replace(/\.webp$/, ""))
        .sort();
      expect(onDisk).toEqual([...GAME_THUMB_IDS].sort());
      for (const id of GAME_THUMB_IDS) expect(existsSync(path.join(dir(theme), `${id}.webp`))).toBe(true);
    }
  });
});

describe("theme ids", () => {
  it("are pop and arcade, and the previous ids migrate by lightness", () => {
    expect([...THEMES]).toEqual(["pop", "arcade"]);
    expect(normalizeThemeId("cyber")).toBe("arcade");
    expect(normalizeThemeId("cozy")).toBe("pop");
    expect(normalizeThemeId("arcade")).toBe("arcade");
    expect(normalizeThemeId(undefined)).toBe(DEFAULT_THEME);
    expect(normalizeThemeId("nope")).toBe(DEFAULT_THEME);
    expect(isThemeId("cyber")).toBe(false);
  });
});

describe("generated tokens", () => {
  const generated = css("design/tokens.generated.css");
  const block = (theme: string) => {
    const start = generated.indexOf(`[data-theme="${theme}"] {`);
    return generated.slice(start, generated.indexOf("\n}", start));
  };
  const defined = (source: string) => new Set([...source.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]!));

  it("gives both themes the same semantic token names", () => {
    // semantic tokens are the ones that alias a primitive with var()
    const semantic = (theme: string) =>
      [...block(theme).matchAll(/(--[\w-]+)\s*:\s*var\(/g)].map((m) => m[1]!).sort();
    expect(semantic("pop")).toEqual(semantic("arcade"));
    expect(semantic("pop").length).toBeGreaterThan(100);
  });

  it("defines every custom property the kit and hub styles read, in both themes", () => {
    const base = css("design/base.css");
    const used = new Set(
      [css("design/kit.css"), css("app/hub.css"), base, ...GAME_CSS.map(css)]
        .flatMap((source) => [...source.matchAll(/var\((--[\w-]+)/g)])
        .map((m) => m[1]!)
        // frame / game-local custom properties (set in the same file or inline)
        .filter((name) => !/^--(gf|dc|rl|su|rk|up|ao|hk|du|ch|go|lp)-/.test(name)),
    );
    // set by components themselves or carrying a fallback
    const local = new Set(["--thumb-size", "--icon-accent", ...defined(base)]);
    for (const theme of THEMES) {
      const names = defined(block(theme));
      const missing = [...used].filter((name) => !names.has(name) && !local.has(name));
      expect(missing, `${theme} is missing tokens`).toEqual([]);
    }
  });

  it("uses no colour literals in the kit or hub styles", () => {
    for (const file of ["design/kit.css", "app/hub.css", ...GAME_CSS]) {
      expect(css(file).match(/#[0-9a-fA-F]{3,8}\b|rgba?\(/g) ?? [], file).toEqual([]);
    }
  });
});

describe("avatars", () => {
  it("has ten characters and maps every old avatar key onto one of them", () => {
    expect(AVATARS.map((a) => a.id)).toEqual(["01", "02", "03", "04", "05", "06", "07", "08", "09", "10"]);
    const old = ["cyborg", "ninja", "samurai", "assassin", "hawkeye", "alien", "buddhist-nun", "fox", "wolf", "tiger", "bear", "shark", "eagle", "owl", "cat", "rabbit"];
    for (const key of old) expect(AVATARS).toContain(resolveAvatar(key));
    expect(resolveAvatar("cat").id).toBe("02");
    expect(resolveAvatar("07").id).toBe("07");
    // unknown keys are stable, not random
    expect(resolveAvatar("someone-new").id).toBe(resolveAvatar("someone-new").id);
    expect(avatarSrc("cat", "arcade")).toBe("/themes/arcade/avatars/02.webp");
    expect(avatarSrc(EMPTY_SEAT_ID, "pop")).toBe("/themes/pop/avatars/00.webp");
  });
  it("names every character in both languages", () => {
    for (const a of AVATARS) {
      expect(lookup("ko", `avatar.${a.id}`)).toBeTruthy();
      expect(lookup("en", `avatar.${a.id}`)).toBeTruthy();
    }
  });
});

describe("hub copy helpers", () => {
  it("fills placeholders and leaves unknown ones alone", () => {
    expect(fmt("참가자 {n}명", { n: 6 })).toBe("참가자 6명");
    expect(fmt("{a} {b}", { a: "x" })).toBe("x {b}");
  });
  it("picks the Korean topic particle from the final consonant", () => {
    expect(topicParticle("라이어")).toBe("는");
    expect(topicParticle("타일")).toBe("은");
    expect(topicParticle("왕게임")).toBe("은");
    expect(topicParticle("LIAR")).toBe("는");
  });
  it("labels player ranges and explains why a game does not fit", () => {
    expect(playersLabel("ko", { minPlayers: 3, maxPlayers: null })).toBe("3명~");
    expect(playersLabel("ko", { minPlayers: 2, maxPlayers: 8 })).toBe("2~8명");
    expect(playersLabel("en", { minPlayers: 2, maxPlayers: 2 })).toBe("2");
    expect(fitReason("ko", { minPlayers: 3, maxPlayers: null }, 2)).toBe("3명 이상");
    expect(fitReason("en", { minPlayers: 3, maxPlayers: null }, 2)).toBe("3+ players");
    expect(fitReason("ko", { minPlayers: 2, maxPlayers: 8 }, 11)).toBe("8명까지");
    expect(fitReason("ko", { minPlayers: 2, maxPlayers: 8 }, 8)).toBeNull();
  });
  it("ships three how-to lines (ko and en) and full rules for every game with art", () => {
    for (const id of listedGames().map((game) => game.id)) {
      for (const lang of ["ko", "en"] as const) {
        const howto = gameHowto(lang, id);
        expect(howto.lines, `${id} ${lang}`).toHaveLength(3);
        expect(howto.keyLine).toBeGreaterThan(0);
        expect(gameRules(lang, id).length, `${id} ${lang} rules`).toBeGreaterThan(0);
        expect(lookup(lang, `gametime.${id}`)).toBeTruthy();
        // cards carry no one-line style tag any more
        expect(lookup(lang, `gamestyle.${id}`)).toBeUndefined();
      }
    }
  });
  it("chess and renju gomoku point to an outside rules page; the others do not", () => {
    for (const lang of ["ko", "en"] as const) {
      for (const id of listedGames().map((game) => game.id)) {
        const link = gameRulesLink(lang, id);
        if (id === "chess" || id === "gomoku") expect(link?.href, `${id} ${lang}`).toMatch(/^https:\/\//);
        else expect(link, `${id} ${lang}`).toBeNull();
      }
    }
  });
  it("fool-liar's lobby rules are its own, not the plain liar game's", () => {
    for (const lang of ["ko", "en"] as const) {
      const rules = gameRules(lang, "fool-liar");
      expect(rules.length, lang).toBeGreaterThan(0);
      expect(rules[0], lang).toBe(lookup(lang, "foolliar.rules.p1"));
      expect(rules, lang).not.toEqual(gameRules(lang, "liar"));
    }
  });
  it("lists only available games", () => {
    expect(listedGames().every((game) => game.status === "available")).toBe(true);
    expect(listedGames().some((game) => game.id === "arithmetic")).toBe(false);
  });
});

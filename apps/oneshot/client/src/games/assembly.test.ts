import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { gameCatalog } from "@oneshot/shared";
import { gameRules, lookup } from "../i18n";
import { GAME_GLYPHS } from "../ui/icons.generated";
import { GAME_MANIFESTS, manifestOf } from "./manifests";

/* The client side of every game hangs together: one manifest per available
   catalog game, its screen and lazy parts load, its art, copy and styles
   are all there. A new game that misses one fails here, not on a phone. */

const here = path.dirname(fileURLToPath(import.meta.url));
const available = gameCatalog.filter((g) => g.status === "available").map((g) => g.id);
// every games/<dir>/manifest.ts on disk (the list in manifests.ts must take them all)
const manifestFiles = import.meta.glob("./*/manifest.ts");

// the screens' modules read tab storage when they load (identity, options)
const memoryStorage = (): Storage => {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, String(v)),
  };
};
beforeAll(() => {
  if (typeof globalThis.localStorage === "undefined") vi.stubGlobal("localStorage", memoryStorage());
  if (typeof globalThis.sessionStorage === "undefined") vi.stubGlobal("sessionStorage", memoryStorage());
});

describe("game assembly", () => {
  it("lists every available catalog game exactly once, and nothing unknown", () => {
    const ids = GAME_MANIFESTS.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of available) expect(ids, `manifest for ${id}`).toContain(id);
    for (const id of ids) expect(gameCatalog.some((g) => g.id === id), `${id} is in the catalog`).toBe(true);
  });

  it("takes every manifest file on disk into the list", async () => {
    const listed = new Set(GAME_MANIFESTS);
    for (const [file, load] of Object.entries(manifestFiles)) {
      const mod = (await load()) as Record<string, unknown>;
      const exported = Object.values(mod).filter((v) => typeof v === "object" && v !== null && "screen" in v);
      expect(exported.length, `${file} exports a manifest`).toBeGreaterThan(0);
      for (const m of exported) expect(listed.has(m as never), `${file} is listed in manifests.ts`).toBe(true);
    }
  });

  it("loads each game's screen and its other lazy parts", async () => {
    for (const m of GAME_MANIFESTS) {
      expect(typeof (await m.screen()), `${m.id} screen`).toBe("function");
      if (m.resultScreen) expect(typeof (await m.resultScreen()), `${m.id} result screen`).toBe("function");
      if (m.lobbySetup) expect(typeof (await m.lobbySetup()), `${m.id} lobby card`).toBe("function");
      if (m.resultView) expect(typeof (await m.resultView()), `${m.id} result view`).toBe("function");
      if (m.rememberedOptions) expect(typeof m.rememberedOptions()).toBe("object");
    }
  }, 30_000);

  it("says what its screen is about (layout.focus), so the frame sizes the players by it", () => {
    const focuses = ["board", "table", "seats", "stage", "duel"];
    for (const m of GAME_MANIFESTS) expect(focuses, `${m.id} layout.focus`).toContain(m.layout?.focus);
    // the race games keep a solo-size board, the hand games a table
    for (const id of ["sudoku", "loop", "stopwatch"] as const) expect(manifestOf(id)?.layout.focus).toBe("board");
    for (const id of ["upstage", "allout"] as const) expect(manifestOf(id)?.layout.focus).toBe("table");
  });

  it("draws a glyph in both themes and has thumbnails in both", () => {
    for (const id of available) {
      const m = manifestOf(id)!;
      expect(GAME_GLYPHS[id]?.pop?.viewBox, `${id} pop glyph`).toBe("0 0 48 48");
      expect(GAME_GLYPHS[id]?.arcade?.viewBox, `${id} arcade glyph`).toBe("0 0 24 24");
      expect(m.thumb, `${id} thumbnail`).toBe(true);
      for (const theme of ["pop", "arcade"])
        expect(existsSync(path.resolve(here, "../../public/themes", theme, "games", `${id}.webp`)), `${id} ${theme} art`).toBe(true);
    }
  });

  it("has its copy in both languages: hint, three how-to lines, rules", () => {
    for (const id of available) {
      for (const lang of ["ko", "en"] as const) {
        expect(lookup(lang, `game.${id}`), `${lang} game.${id}`).toBeTruthy();
        expect(lookup(lang, `gamehint.${id}`), `${lang} gamehint.${id}`).toBeTruthy();
        expect(lookup(lang, `gametime.${id}`), `${lang} gametime.${id}`).toBeTruthy();
        for (const n of [1, 2, 3]) expect(lookup(lang, `howto.${id}.${n}`), `${lang} howto.${id}.${n}`).toBeTruthy();
        expect(gameRules(lang, id).length, `${lang} ${id} rules`).toBeGreaterThan(0);
      }
    }
  });

  it("imports every stylesheet under games/ from main.tsx", () => {
    const main = readFileSync(path.resolve(here, "../main.tsx"), "utf8");
    const files = (readdirSync(here, { recursive: true }) as string[])
      .filter((file) => file.endsWith(".css"))
      .map((file) => `./games/${file.split(path.sep).join("/")}`);
    for (const file of files) expect(main, `main.tsx imports ${file}`).toContain(`import "${file}";`);
    // and each game folder that has a manifest brings its own stylesheet
    for (const m of GAME_MANIFESTS) {
      const dir = m.id === "fool-liar" ? "liar" : m.id;
      expect(files.some((f) => f.startsWith(`./games/${dir}/`)), `${m.id} has CSS`).toBe(true);
    }
  });
});

/* Game folders stand alone: one game never imports another (shared pieces
   live in frame/, duel/, hand/, secret/ or a top-level games/ file). */
const SHARED_DIRS = new Set(["frame", "duel", "hand", "secret"]);
describe("game folders", () => {
  it("never import another game's folder", () => {
    const dirs = readdirSync(here, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
    const games = dirs.filter((d) => !SHARED_DIRS.has(d));
    const crossings: string[] = [];
    for (const dir of dirs) {
      const files = (readdirSync(path.join(here, dir), { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f));
      for (const file of files) {
        const source = readFileSync(path.join(here, dir, file), "utf8");
        for (const m of source.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
          const spec = m[1]!;
          if (!spec.startsWith(".")) continue;
          const target = path.relative(here, path.resolve(here, dir, path.dirname(file), spec)).split(path.sep);
          const top = target[0]!;
          // a game reaching into another game, or a shared folder reaching into a game
          if (games.includes(top) && top !== dir) crossings.push(`${dir}/${file} → ${spec}`);
        }
      }
    }
    expect(crossings).toEqual([]);
  });
});

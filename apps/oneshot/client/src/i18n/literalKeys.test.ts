import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { lookup } from "./index";

/* Every literal key on screen (t("x.y")) must exist in ko and en: a key that
   was renamed or deleted shows up raw ("status.offline" as a tooltip). Keys
   built at run time are checked in dynamicKeys.test.ts. */
const SRC = fileURLToPath(new URL("..", import.meta.url));
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });

describe("literal i18n keys", () => {
  it("every t(\"…\") key used in the client has a ko and an en string", () => {
    const used = new Map<string, string>();
    for (const file of files(SRC)) {
      for (const match of readFileSync(file, "utf8").matchAll(/\bt\(\s*["']([a-zA-Z0-9_.-]+)["']\s*[,)]/g)) {
        used.set(match[1]!, file.slice(SRC.length));
      }
    }
    expect(used.size).toBeGreaterThan(100);
    for (const lang of ["ko", "en"] as const) {
      const missing = [...used].filter(([key]) => !lookup(lang, key)).map(([key, file]) => `${key} (${file})`);
      expect(missing, `${lang} is missing`).toEqual([]);
    }
  });
});

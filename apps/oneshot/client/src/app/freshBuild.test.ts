import { describe, expect, it, vi } from "vitest";
import { loadNeededChunk } from "./freshBuild";

// C1: only the chunk the current screen needs may reload the page, and only
// after a retry (a blip is not a new build).
describe("loadNeededChunk", () => {
  const noWait = () => Promise.resolve();

  it("loaded at once: no reload", async () => {
    const reload = vi.fn();
    expect(await loadNeededChunk(() => Promise.resolve(true), { reload, wait: noWait })).toBe(true);
    expect(reload).not.toHaveBeenCalled();
  });

  it("one failed fetch then success (network blip): no reload", async () => {
    const reload = vi.fn();
    const results = [false, true];
    const load = vi.fn(() => Promise.resolve(results.shift()!));
    expect(await loadNeededChunk(load, { reload, wait: noWait })).toBe(true);
    expect(load).toHaveBeenCalledTimes(2);
    expect(reload).not.toHaveBeenCalled();
  });

  it("fails twice (the file is gone after a deploy): reloads once", async () => {
    const reload = vi.fn();
    const load = vi.fn(() => Promise.resolve(false));
    expect(await loadNeededChunk(load, { reload, wait: noWait })).toBe(false);
    expect(load).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("no global reload hook", () => {
  it("main.tsx does not reload on vite:preloadError (background preloads / fonts stay silent)", async () => {
    const { readFileSync } = await import("node:fs");
    const main = readFileSync(new URL("../main.tsx", import.meta.url), "utf8");
    expect(main).not.toMatch(/addEventListener\(\s*["']vite:preloadError/);
    const fonts = readFileSync(new URL("../theme/fonts.ts", import.meta.url), "utf8");
    expect(fonts).not.toContain("reloadForFreshBuild");
  });
});

import { chromium, expect, test, webkit } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";
import { closeAll, openSeats, pickGame } from "./helpers/room";

/* Loop(루프) clue digits sit in the middle of their cell — in both themes, in
   Chromium AND WebKit (iPhone Safari), at every size.

   Measured the way a person sees it: from a screenshot of the board, the
   digit's ink box (pixels that differ from the cell's paper) against the
   centre of its four corner dots, at 390×844 @3x. Owner report this locks:
   pop digits sat above centre; arcade on iPhone Safari ≈ 9 px below. The
   corner dots and the cursor are hidden while measuring (they are not the
   digit). Mean |dy| and |dx| over every clue on the board must be ≤ 1 px. */

const SIZES = ["5×5", "7×7", "10×10"] as const;
const THEMES = ["pop", "arcade"] as const;

type Offsets = { n: number; clues: number; dx: number; dy: number; inked: number };

const measure = async (page: Page): Promise<Offsets> => {
  const board = page.locator(".scr--loop .lp-board");
  await expect(board).toBeVisible();
  // the digits are placed after the web font has loaded and been measured
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator(".scr--loop .lp-clue:not(.is-inked)")).toHaveCount(0, { timeout: 5_000 });
  const n = Number(await board.getAttribute("data-n"));
  const box = (await board.boundingBox())!;
  // the dots' own centres, row by row (n+1 per row), before they are hidden
  const dots = await page.locator(".scr--loop .lp-dot").evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }),
  );
  expect(dots.length).toBe((n + 1) * (n + 1));
  const unit = box.width / (n + 1);
  await page.addStyleTag({ content: ".lp-dot, .lp-cursor { visibility: hidden !important; }" });
  const cells = await page.locator(".scr--loop .lp-clue").evaluateAll((els) => els.map((el) => Number(el.getAttribute("data-cell"))));
  // a whole-pixel clip, so the board's own position is known exactly inside it
  const clip = { x: Math.floor(box.x), y: Math.floor(box.y), width: Math.ceil(box.width) + 2, height: Math.ceil(box.height) + 2 };
  const shot = await page.screenshot({ clip });
  const scale = await page.evaluate(() => devicePixelRatio);
  const result = await page.evaluate(
    async ({ png, n, unit, cells, scale, clip, dots }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${png}`;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      const out: Array<{ dx: number; dy: number }> = [];
      for (const cell of cells) {
        const r = Math.floor(cell / n);
        const c = cell % n;
        // the centre of the cell's four corner dots, in the clip
        const corners = [r * (n + 1) + c, r * (n + 1) + c + 1, (r + 1) * (n + 1) + c, (r + 1) * (n + 1) + c + 1].map((i) => dots[i]!);
        const cx = corners.reduce((sum, d) => sum + d.x, 0) / 4 - clip.x;
        const cy = corners.reduce((sum, d) => sum + d.y, 0) / 4 - clip.y;
        const half = unit * 0.42; // inside the dots, clear of the sides
        const x0 = Math.round((cx - half) * scale);
        const y0 = Math.round((cy - half) * scale);
        const size = Math.round(half * 2 * scale);
        // the exact centre in this crop (rounding the crop moves it, not the digit)
        const midX = cx * scale - x0;
        const midY = cy * scale - y0;
        const data = ctx.getImageData(x0, y0, size, size).data;
        const paper = [data[0]!, data[1]!, data[2]!];
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (let y = 0; y < size; y += 1) {
          for (let x = 0; x < size; x += 1) {
            const i = (y * size + x) * 4;
            const diff = Math.abs(data[i]! - paper[0]!) + Math.abs(data[i + 1]! - paper[1]!) + Math.abs(data[i + 2]! - paper[2]!);
            if (diff < 96) continue;
            minX = Math.min(minX, x);
            maxX = Math.max(maxX, x);
            minY = Math.min(minY, y);
            maxY = Math.max(maxY, y);
          }
        }
        if (!Number.isFinite(minX)) continue; // "0" in a light cell still inks; a miss is reported below
        out.push({ dx: ((minX + maxX + 1) / 2 - midX) / scale, dy: ((minY + maxY + 1) / 2 - midY) / scale });
      }
      return out;
    },
    { png: shot.toString("base64"), n, unit, cells, scale, clip, dots },
  );
  const mean = (values: number[]) => values.reduce((s, v) => s + Math.abs(v), 0) / Math.max(1, values.length);
  return { n, clues: cells.length, inked: result.length, dx: mean(result.map((o) => o.dx)), dy: mean(result.map((o) => o.dy)) };
};

const run = async (browser: Browser, engine: string, baseURL: string | undefined) => {
  for (const size of SIZES) {
    const { contexts, pages } = await openSeats(browser, ["호스트"], {
      baseURL,
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
    });
    const host = pages[0]!;
    try {
      await pickGame(host, "루프");
      await host.locator(".ls-card[data-game=loop] .ls-card__edit").click();
      await host.getByRole("radio", { name: size, exact: true }).click();
      await host.getByRole("button", { name: "닫기" }).last().click();
      await host.locator(".lobby-start").click();
      await expect(host.locator(".scr--loop .lp-board")).toBeVisible({ timeout: 10_000 });
      for (const theme of THEMES) {
        // the same seat after a reload (reconnect token): one room per size
        await host.evaluate((t) => localStorage.setItem("oneshot.theme", t), theme);
        await host.reload();
        const o = await measure(host);
        console.log(`LOOP-INK ${engine} ${theme} ${size} clues=${o.clues} |dx|=${o.dx.toFixed(2)} |dy|=${o.dy.toFixed(2)}`);
        expect(o.inked, `${engine} ${theme} ${size}: every clue has ink`).toBe(o.clues);
        expect(o.dy, `${engine} ${theme} ${size}: mean |dy|`).toBeLessThanOrEqual(1);
        expect(o.dx, `${engine} ${theme} ${size}: mean |dx|`).toBeLessThanOrEqual(1);
      }
    } finally {
      await closeAll(contexts);
    }
  }
};

test.describe("loop clue centring", () => {
  // it launches Chromium and WebKit itself: once is enough
  test.setTimeout(180_000);

  for (const [engine, type] of [["chromium", chromium], ["webkit", webkit]] as const) {
    test(`digits sit in the middle of their cell (${engine}, both themes, 5/7/10)`, async ({ baseURL }) => {
      test.skip(test.info().project.name !== "mobile-chrome", "launches both engines itself");
      const browser = await type.launch();
      try {
        await run(browser, engine, baseURL);
      } finally {
        await browser.close();
      }
    });
  }
});

import { expect, test } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";
import { closeAll, joinAsSpectator, openGameMenu, openSeats, pickGame } from "./helpers/room";

/* The play area stays solo-size whatever the head count (games/frame/README.md §3).
   - board games (sudoku, loop, stopwatch): on a phone the others are ONE top-bar
     chip (`.gf-chip`, it opens the all-players sheet); the main play element
     `[data-gf-main]` keeps ≥ 95 % of its one-player size with 2 and 8 players.
   - table games (upstage, allout): on a portrait phone the opponents are one
     44px line (`.gf-players--line`, cells `.gf-seat--mini`, me left out); with 8
     players the table keeps ≥ 200px at 390×664, nothing scrolls, the turn seat
     is visible and every hand count reads.
   - a landscape phone's end-vote band takes its own row (never over the board),
     a WatchView replaces the frame's own player display, and the chip / line are
     the same in both themes and both languages, with a 360px top bar whose
     title gives way first. */

const NAMES = ["호스트", "지영", "민수", "수아", "현우", "서연", "도윤", "건우"];
const PHONES = [
  { width: 390, height: 664 },
  { width: 375, height: 548 },
];

type Box = { w: number; h: number };
const mainBox = (page: Page): Promise<Box> =>
  page.locator("[data-gf-main]").evaluate((el) => {
    const b = el.getBoundingClientRect();
    return { w: Math.round(b.width), h: Math.round(b.height) };
  });

const settle = (page: Page) => page.waitForTimeout(500);

const startSudoku = async (browser: Browser, n: number) => {
  const seated = await openSeats(browser, NAMES.slice(0, n), { viewport: PHONES[0] });
  await pickGame(seated.pages[0]!, "스도쿠");
  await seated.pages[0]!.locator(".lobby-start").click();
  for (const page of seated.pages) await expect(page.locator(".scr--sudoku [data-gf-main]")).toBeVisible({ timeout: 10_000 });
  return seated;
};

/** the main element at each phone size, for the host and (when seated) a guest */
const boxesAt = async (pages: Page[]): Promise<Box[]> => {
  const out: Box[] = [];
  for (const size of PHONES) {
    for (const page of pages) await page.setViewportSize(size);
    await settle(pages[0]!);
    for (const page of pages) out.push(await mainBox(page));
  }
  return out;
};

/** every element in the game screen that scrolls (§8-6; ellipsis is not overflow) */
const scrollers = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".gf, .gf *")]
      .filter((el) => {
        const cs = getComputedStyle(el);
        return /(auto|scroll)/.test(cs.overflowY + cs.overflowX) && (el.scrollHeight - el.clientHeight > 1 || el.scrollWidth - el.clientWidth > 1);
      })
      .map((el) => el.className.toString()),
  );

/** is the element on screen and the one the pointer would hit */
const reachable = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((els) =>
    els.map((el) => {
      const b = el.getBoundingClientRect();
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      return { w: Math.round(b.width), h: Math.round(b.height), hit: !!hit && el.contains(hit) };
    }),
  );

const setLook = async (page: Page, theme: string, lang: string) => {
  await page.evaluate(([t, l]) => {
    localStorage.setItem("oneshot.theme", t!);
    localStorage.setItem("oneshot.lang", l!);
  }, [theme, lang]);
  await page.reload();
  await expect(page.locator(`html[data-theme="${theme}"]`)).toHaveCount(1);
  await expect(page.locator("[data-gf-main]")).toBeVisible({ timeout: 10_000 });
  await settle(page);
};

test.describe("solo-size play area", () => {
  test("sudoku: the board keeps its solo size with 2 and 8 players; the others are one top-bar chip", async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile-chrome", "phone sizes are set per context");
    test.setTimeout(150_000);
    const solo = await startSudoku(browser, 1);
    const base = await boxesAt(solo.pages);
    await expect(solo.pages[0]!.locator(".gf-chip")).toHaveCount(0);
    await closeAll(solo.contexts);

    for (const n of [2, 8]) {
      const { contexts, pages } = await startSudoku(browser, n);
      const [host, guest] = pages as [Page, Page];
      const boxes = await boxesAt([host, guest]);
      boxes.forEach((box, i) => {
        const ref = base[Math.floor(i / 2)]!;
        expect(box.h, `${n} players, case ${i}: board height vs solo ${ref.h}`).toBeGreaterThanOrEqual(Math.floor(ref.h * 0.95));
      });
      for (const page of [host, guest]) {
        await expect(page.locator('.gf[data-players="chip"]')).toHaveCount(1);
        await expect(page.locator(".gf-players, .gf-rail")).toHaveCount(0);
        const chip = page.locator(".gf-top .gf-chip");
        // the label says in words what the faces and badges show: the count, then (one other) their progress
        await expect(chip).toHaveAttribute("aria-label", new RegExp(`^참가자 ${n}명 · 목록 열기`));
        if (n === 2) await expect(chip).toHaveAttribute("aria-label", / · (호스트|지영) \d+\/81$/);
        if (n === 2) expect(await page.locator(".gf-chip__value").evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0); // never "28…"
        await expect(page.locator(".gf-chip__face")).toHaveCount(Math.min(3, n - 1));
        await expect(page.locator(".gf-chip__more")).toHaveCount(n - 1 > 3 ? 1 : 0);
        if (n - 1 > 3) await expect(page.locator(".gf-chip__more")).toHaveText(`+${n - 1 - 3}`);
        const [b] = await reachable(page, ".gf-top .gf-chip");
        expect(b!.h).toBeGreaterThanOrEqual(44);
        expect(b!.hit).toBe(true);
      }
      // one opponent: their progress rides in the chip (mine is in the status line)
      if (n === 2) await expect(guest.locator(".gf-chip--one .gf-chip__value")).toHaveText(/^\d+\/81$/);

      // the chip opens the all-players sheet: everyone with their progress, and
      // the host's seat menu (kick) from there
      await host.locator(".gf-top .gf-chip").click();
      await expect(host.locator(".gf-all .gf-seat")).toHaveCount(n);
      await host.locator(".gf-all .gf-seat.is-pressable").first().click();
      await expect(host.locator(".gf-seatmenu .gf-seatmenu__kick")).toBeVisible();
      await host.locator(".gf-seatmenu .ui-sheet__foot .ui-btn").click();
      await expect(host.locator(".gf-seatmenu")).toHaveCount(0);

      if (n === 2) {
        // a late joiner watches the standings: the frame does not list the players twice
        const { context, page: watcher, problems } = await joinAsSpectator(browser, (await host.locator(".gf-top__code").innerText()).slice(1));
        contexts.push(context);
        await watcher.setViewportSize(PHONES[0]!);
        await expect(watcher.locator(".gf-watch")).toBeVisible();
        await expect(watcher.locator(".gf-players, .gf-rail, .gf-chip")).toHaveCount(0);
        await openGameMenu(watcher);
        await expect(watcher.locator('[role="menuitem"][data-item="players"]')).toBeVisible();
        expect(problems).toEqual([]);

        // landscape phone: the end-vote band has its own row — the board's top row stays pressable
        await host.setViewportSize({ width: 844, height: 390 });
        await openGameMenu(host);
        await host.locator('[role="menuitem"][data-item="endVote"]').click();
        await expect(host.locator(".gf-vote")).toBeVisible();
        await settle(host);
        const covered = await host.locator("[data-gf-main]").evaluate((board) => {
          const b = board.getBoundingClientRect();
          const misses: number[] = [];
          for (let i = 0; i < 9; i += 1) {
            const hit = document.elementFromPoint(b.left + ((i + 0.5) * b.width) / 9, b.top + 4);
            if (!hit || !board.contains(hit)) misses.push(i);
          }
          return misses;
        });
        expect(covered, "top-row cells under something").toEqual([]);
        expect(await scrollers(host)).toEqual([]);
      }
      await closeAll(contexts);
    }
  });

  test("sudoku on a wide screen: two players get the rail, the board stays solo-size", async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chrome", "one project");
    const wide = { width: 1440, height: 900 };
    const solo = await openSeats(browser, NAMES.slice(0, 1), { viewport: wide });
    await pickGame(solo.pages[0]!, "스도쿠");
    await solo.pages[0]!.locator(".lobby-start").click();
    await expect(solo.pages[0]!.locator("[data-gf-main]")).toBeVisible({ timeout: 10_000 });
    await settle(solo.pages[0]!);
    const base = await mainBox(solo.pages[0]!);
    await closeAll(solo.contexts);

    const { contexts, pages } = await openSeats(browser, NAMES.slice(0, 2), { viewport: wide });
    await pickGame(pages[0]!, "스도쿠");
    await pages[0]!.locator(".lobby-start").click();
    for (const page of pages) {
      await expect(page.locator("[data-gf-main]")).toBeVisible({ timeout: 10_000 });
      await expect(page.locator('.gf[data-players="rail"]')).toHaveCount(1);
      await settle(page);
      expect((await mainBox(page)).h).toBeGreaterThanOrEqual(Math.floor(base.h * 0.95));
    }
    await closeAll(contexts);
  });

  test("upstage with 8: one line of opponents, a 200px+ table, nothing scrolls, the turn seat and hand counts show", async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile-chrome", "phone sizes are set per context");
    test.setTimeout(150_000);
    const { contexts, pages } = await openSeats(browser, NAMES, { viewport: PHONES[0] });
    const host = pages[0]!;
    await pickGame(host, "업스테이지");
    await host.locator(".lobby-start").click();
    await host.locator(".up-start").click();
    await expect(host.locator(".up-draw__cell")).toHaveCount(8, { timeout: 10_000 });
    await host.getByRole("button", { name: "이 순서로 시작" }).click();
    for (const page of pages) await expect(page.locator(".scr--upstage [data-gf-main]")).toBeVisible({ timeout: 10_000 });

    // the turn player has the play button; any other seat watches
    let turn: Page | null = null;
    await expect.poll(async () => {
      for (const page of pages) if ((await page.locator(".up-play").count()) > 0) turn = page;
      return turn !== null;
    }).toBe(true);
    const other = pages.find((page) => page !== turn)!;

    for (const size of PHONES) {
      for (const [who, page] of [["turn", turn!], ["other", other]] as const) {
        await page.setViewportSize(size);
        await settle(page);
        await expect(page.locator('.gf[data-players="line"]')).toHaveCount(1);
        // 7 opponents: as many 44px cells as fit, "+n" for the rest, never me
        const cells = await reachable(page, ".gf-players--line .gf-seat--mini");
        const more = await page.locator(".gf-players--line .gf-more").count();
        expect(cells.length + (more ? Number((await page.locator(".gf-players--line .gf-more").innerText()).replace(/\D/g, "")) : 0)).toBe(7);
        for (const cell of cells) {
          expect(cell.w).toBeGreaterThanOrEqual(44);
          expect(cell.h).toBeGreaterThanOrEqual(44);
        }
        await expect(page.locator(".gf-seat.is-me")).toHaveCount(0);
        // every count reads whole ("10장"), not cut
        const counts = await page.locator(".gf-seat--mini .gf-seat__count").evaluateAll((els) =>
          els.map((el) => ({ text: el.textContent ?? "", cut: el.scrollWidth > el.clientWidth + 1 })),
        );
        expect(counts.length).toBe(cells.length);
        for (const c of counts) {
          expect(c.text).toMatch(/^\d+장$/);
          expect(c.cut).toBe(false);
        }
        // the turn seat is in the line for everyone but the turn player
        await expect(page.locator(".gf-players--line .gf-seat.is-turn")).toHaveCount(who === "turn" ? 0 : 1);
        if (who === "other") expect((await reachable(page, ".gf-players--line .gf-seat.is-turn"))[0]!.hit).toBe(true);
        if (size.height === 664) expect((await mainBox(page)).h, `${who} table height`).toBeGreaterThanOrEqual(200);
        expect(await scrollers(page), `${who} ${size.width}x${size.height}`).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      }
    }
    // a mini seat has no visible name: its label says who and what
    await expect(other.locator(".gf-players--line .gf-seat.is-turn")).toHaveAttribute("aria-label", /\d+장 · 차례/);
    await closeAll(contexts);
  });

  test("the chip and the line look the same in both themes and both languages; a 360px top bar gives way with its title", async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile-chrome", "phone sizes are set per context");
    test.setTimeout(150_000);
    const narrow = { width: 360, height: 740 };
    // sudoku with 4: the chip
    const sudoku = await startSudoku(browser, 4);
    const sh = sudoku.pages[0]!;
    await sh.setViewportSize(narrow);
    const chipFacts: string[] = [];
    for (const theme of ["pop", "arcade"])
      for (const lang of ["ko", "en"]) {
        await setLook(sh, theme, lang);
        const bar = await reachable(sh, ".gf-top .gf-chip, .gf-top .ui-iconbtn");
        expect(bar, `${theme} ${lang}`).toHaveLength(4);
        for (const b of bar) {
          expect(b.w).toBeGreaterThanOrEqual(44);
          expect(b.h).toBeGreaterThanOrEqual(44);
          expect(b.hit).toBe(true);
        }
        // the title is the one that gives way (an ellipsis, never pushing the buttons out)
        const title = await sh.locator(".gf-top__title").evaluate((el) => getComputedStyle(el).textOverflow);
        expect(title).toBe("ellipsis");
        expect(await sh.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
        await expect(sh.locator(".gf-top .gf-chip")).toHaveAttribute("aria-label", lang === "ko" ? "참가자 4명 · 목록 열기" : "4 players · open list");
        chipFacts.push(
          JSON.stringify({
            faces: await sh.locator(".gf-chip__face").count(),
            badges: await sh.locator(".gf-chip__badge").count(),
            players: await sh.locator(".gf-players").count(),
          }),
        );
      }
    expect(new Set(chipFacts).size, chipFacts.join(" | ")).toBe(1);
    await closeAll(sudoku.contexts);

    // allout with 3: the line
    const allout = await openSeats(browser, NAMES.slice(0, 3), { viewport: narrow });
    const ah = allout.pages[0]!;
    await pickGame(ah, "올아웃");
    await ah.locator(".lobby-start").click();
    await ah.locator(".ao-start").click();
    await expect(ah.locator(".scr--allout [data-gf-main]")).toBeVisible({ timeout: 10_000 });
    const lineFacts: string[] = [];
    for (const theme of ["pop", "arcade"])
      for (const lang of ["ko", "en"]) {
        await setLook(ah, theme, lang);
        await expect(ah.locator('.gf[data-players="line"]')).toHaveCount(1);
        expect(await ah.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
        lineFacts.push(
          JSON.stringify({
            cells: await ah.locator(".gf-seat--mini").count(),
            counts: await ah.locator(".gf-seat--mini .gf-seat__count").count(),
            me: await ah.locator(".gf-seat.is-me").count(),
            icons: (await reachable(ah, ".gf-top .ui-iconbtn")).filter((b) => b.hit && b.w >= 44).length,
          }),
        );
      }
    expect(new Set(lineFacts).size, lineFacts.join(" | ")).toBe(1);
    expect(JSON.parse(lineFacts[0]!)).toEqual({ cells: 2, counts: 2, me: 0, icons: 3 });
    await closeAll(allout.contexts);
  });
});

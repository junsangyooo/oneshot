import { expect } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";

/* Shared helpers for the room-level journeys (ko locale, default pop theme). */

export const nicknameInput = (page: Page) => page.getByLabel("닉네임", { exact: true });

export const createRoom = async (page: Page, nickname: string): Promise<string> => {
  await page.goto("/");
  await nicknameInput(page).fill(nickname);
  await page.getByRole("button", { name: "방 만들기" }).click();
  await expect(page.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  const code = (await page.locator(".room-code").first().innerText()).trim();
  expect(code).toMatch(/^[A-Z0-9]{4,6}$/);
  return code;
};

export const joinRoom = async (page: Page, code: string, nickname: string): Promise<void> => {
  await page.goto(`/r/${code}`);
  await nicknameInput(page).fill(nickname);
  await page.getByRole("button", { name: "참여", exact: true }).click();
  await expect(page.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
};

export type ContextOptions = Parameters<Browser["newContext"]>[0];

/** a player's browser context, opted out of auto fullscreen (a fullscreen
    page makes setViewportSize fail, AGENTS §8-8) */
export const gameContext = async (browser: Browser, contextOptions: ContextOptions = {}): Promise<BrowserContext> => {
  const context = await browser.newContext(contextOptions);
  await context.addInitScript(() => localStorage.setItem("oneshot.fullscreen", "off"));
  return context;
};

/** one browser context per player, first name creates the room */
export const openSeats = async (browser: Browser, names: string[], contextOptions: ContextOptions = {}) => {
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  for (let i = 0; i < names.length; i += 1) {
    const context = await gameContext(browser, contextOptions);
    contexts.push(context);
    pages.push(await context.newPage());
  }
  const code = await createRoom(pages[0]!, names[0]!);
  for (let i = 1; i < names.length; i += 1) await joinRoom(pages[i]!, code, names[i]!);
  return { contexts, pages, code };
};

export const closeAll = async (contexts: BrowserContext[]): Promise<void> => {
  for (const context of contexts) await context.close();
};

/** games with a lobby options card (their manifest has `lobbySetup`) */
export const LOBBY_SETUP_GAMES = ["스도쿠", "루프", "체스", "오목"];
/** the lobby's wide layout (game list inline, options card in view) starts here */
export const LOBBY_WIDE_PX = 1180;
/** a lobby options sheet (every game: `.ls-sheet`, games/lobbySetup.tsx) */
export const lobbySetupSheet = (page: Page) => page.locator(".ui-sheet.ls-sheet");

/** lobby picker: open the game's detail, then "이 게임 고르기". On a narrow
    screen a game with lobby options opens its options sheet right after the
    pick (the card is under the fold there): that sheet is checked and closed
    unless `keepSetupOpen`. */
export const pickGame = async (host: Page, title: string, { keepSetupOpen = false } = {}): Promise<void> => {
  let picked = false;
  if ((await host.locator(".selected-game__name").innerText()).trim() !== title) {
    const change = host.locator(".selected-game__change");
    if (await change.isVisible()) await change.click();
    await host
      .locator(
        `.picker .ui-gamecard:has(.ui-gamecard__name:text-is("${title}")), .picker .picker-unfit:has(.picker-unfit__name:text-is("${title}"))`,
      )
      .click();
    await host.locator(".detail-pick").click();
    picked = true;
  }
  await expect(host.locator(".selected-game__name")).toHaveText(title);
  if (picked && LOBBY_SETUP_GAMES.includes(title) && (host.viewportSize()?.width ?? LOBBY_WIDE_PX) < LOBBY_WIDE_PX) {
    const sheet = lobbySetupSheet(host);
    await expect(sheet).toBeVisible();
    if (!keepSetupOpen) {
      await sheet.locator(".ui-sheet__foot .ui-btn").click();
      await expect(sheet).toHaveCount(0);
    }
  }
};

/** the lobby / results ⋯ menu (a sheet of `.menu-item[data-item]`) */
export const openRoomMenu = async (page: Page): Promise<void> => {
  await page.getByRole("button", { name: "방 메뉴", exact: true }).click();
  await expect(page.locator(".menu-sheet")).toBeVisible();
};

export const toast = (page: Page) => page.locator(".ui-toast");

/** What another player's seat says. Board games (sudoku, loop, stopwatch) on a
    phone show the others as the top-bar chip: with ONE other player the chip
    carries that player's progress ("푸는 중", "1/2회"); from the tablet up it is
    their seat in the rail / grid. Two-player journeys read either; the chip is
    matched by the player's name in its label, so it is never someone else's. */
export const seatOf = (page: Page, name: string) =>
  page.locator(".gf-top .gf-chip--one").and(page.locator(`[aria-label*="${name}"]`)).or(page.locator(".gf-players .gf-seat, .gf-rail .gf-seat").filter({ hasText: name }));

/** the game frame's ⋯ menu (role=menu, items `[data-item]`) */
export const openGameMenu = async (page: Page): Promise<void> => {
  await page.getByRole("button", { name: "메뉴", exact: true }).click();
  await expect(page.getByRole("menu")).toBeVisible();
};

/** A late joiner while a game is running: the invite link offers
    [관전하며 대기] instead of 참여, and it lands on the game screen as a
    watcher. `problems` collects page errors and console errors from the start. */
export const joinAsSpectator = async (browser: Browser, code: string, nickname = "구경꾼") => {
  const context = await gameContext(browser);
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  await page.goto(`/r/${code}`);
  await nicknameInput(page).fill(nickname);
  await expect(page.getByRole("button", { name: "참여", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "관전하며 대기", exact: true }).click();
  await expect(page.locator('.gf[data-watching="1"]')).toBeVisible({ timeout: 10_000 });
  expect(new URL(page.url()).pathname).toBe(`/r/${code}`);
  return { context, page, problems };
};

/** The watcher contract (AGENTS §4-E-15): the watching root and chip, no
    "나" marker anywhere, no dock, no private zone, no console errors. */
export const expectWatching = async (page: Page, problems: string[]): Promise<void> => {
  await expect(page.locator('.gf[data-watching="1"]')).toBeVisible();
  await expect(page.locator(".gf-spectating")).toBeVisible();
  await expect(page.locator(".is-me")).toHaveCount(0);
  await expect(page.locator(".ui-chip--me")).toHaveCount(0);
  await expect(page.locator(".gf-dock")).toHaveCount(0);
  await expect(page.locator(".gf-private")).toHaveCount(0);
  expect(problems).toEqual([]);
};

/** 1:1 games (chess, gomoku): a request from the wide panel `.du-actions`, else
    the ⋯ menu. 기권 is the frame's forfeit item (room:forfeit). */
export const duelRequest = async (page: Page, kind: "takeback" | "draw" | "resign"): Promise<void> => {
  const id = kind === "resign" ? "forfeit" : kind;
  const panel = page.locator(`.du-actions [data-item="${id}"]`);
  if ((await panel.count()) > 0) {
    await panel.click();
    return;
  }
  await openGameMenu(page);
  await page.locator(`[role="menuitem"][data-item="${id}"]`).click();
};

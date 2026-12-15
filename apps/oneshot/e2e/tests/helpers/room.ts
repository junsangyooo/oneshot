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

/** one browser context per player, first name creates the room */
export const openSeats = async (
  browser: Browser,
  names: string[],
  contextOptions: Parameters<Browser["newContext"]>[0] = {},
) => {
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  for (let i = 0; i < names.length; i += 1) {
    const context = await browser.newContext(contextOptions);
    await context.addInitScript(() => localStorage.setItem("oneshot.fullscreen", "off"));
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

/** games with a lobby options card (GAME_LOBBY_SETUP) */
export const LOBBY_SETUP_GAMES = ["스도쿠", "루프", "체스", "오목"];
/** the lobby's wide layout (game list inline, options card in view) starts here */
export const LOBBY_WIDE_PX = 1180;
/** a lobby options sheet (sudoku / loop: `.su-setup`, chess / gomoku: `.du-setup`) */
export const lobbySetupSheet = (page: Page) => page.locator(".ui-sheet.su-setup, .ui-sheet.du-setup");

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

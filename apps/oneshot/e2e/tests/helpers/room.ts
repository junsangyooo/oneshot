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

/** lobby picker: open the game's detail, then "이 게임 고르기" */
export const pickGame = async (host: Page, title: string): Promise<void> => {
  if ((await host.locator(".selected-game__name").innerText()).trim() !== title) {
    const change = host.locator(".selected-game__change");
    if (await change.isVisible()) await change.click();
    await host
      .locator(
        `.picker .ui-gamecard:has(.ui-gamecard__name:text-is("${title}")), .picker .picker-unfit:has(.picker-unfit__name:text-is("${title}"))`,
      )
      .click();
    await host.locator(".detail-pick").click();
  }
  await expect(host.locator(".selected-game__name")).toHaveText(title);
};

/** the lobby / results ⋯ menu (a sheet of `.menu-item[data-item]`) */
export const openRoomMenu = async (page: Page): Promise<void> => {
  await page.getByRole("button", { name: "방 메뉴", exact: true }).click();
  await expect(page.locator(".menu-sheet")).toBeVisible();
};

export const toast = (page: Page) => page.locator(".ui-toast");

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

/* Enter on the home form must follow intent (HOME.enter): ANY character in the
   code field means JOIN — a short code is a validation error under the field,
   never a room creation. Only a completely empty code field creates a room. */

const nicknameInput = (page: Page) => page.getByLabel("닉네임", { exact: true });
const codeInput = (page: Page) => page.getByLabel("방 코드", { exact: true });
const roomCode = async (page: Page) => (await page.locator(".room-code").first().innerText()).trim();

test("Enter with a room code joins instead of creating", async ({ browser }) => {
  // host creates a room the normal way
  const hostCtx = await browser.newContext();
  const host = await hostCtx.newPage();
  await host.goto("/");
  await nicknameInput(host).fill("호스트");
  await nicknameInput(host).press("Enter"); // empty code → Enter creates
  await expect(host.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  const code = await roomCode(host);
  expect(code).toMatch(/^[A-Z0-9]{4,6}$/);

  // guest types the code and presses Enter → must JOIN that room
  const guestCtx = await browser.newContext();
  const guest = await guestCtx.newPage();
  await guest.goto("/");
  await nicknameInput(guest).fill("지영");
  await codeInput(guest).fill(code);
  await codeInput(guest).press("Enter");
  await expect(guest.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  expect(await roomCode(guest)).toBe(code);
  await expect.poll(() => new URL(guest.url()).pathname).toBe(`/r/${code}`);
  // both seats are in the same room
  await expect(host.locator(".lobby-players .ui-seat")).toHaveCount(2, { timeout: 10_000 });
  await expect(host.getByText("지영")).toBeVisible();

  await hostCtx.close();
  await guestCtx.close();
});

test("Enter with a partial code shows an error under the field and never creates a room", async ({ page }) => {
  await page.goto("/");
  await nicknameInput(page).fill("급한손");
  await codeInput(page).fill("K"); // one character is already "I want to join"
  await codeInput(page).press("Enter");

  await expect(page.locator(".ui-code .ui-field__error")).toHaveText("4자를 모두 넣어 주세요");
  // still on the home screen: no room was created, the address did not move
  await expect(page.locator(".scr--home")).toBeVisible();
  await expect(page.locator(".scr--lobby")).toHaveCount(0);
  expect(new URL(page.url()).pathname).toBe("/");
  // the typed values survive, and focus stays in the code field
  await expect(nicknameInput(page)).toHaveValue("급한손");
  await expect(codeInput(page)).toHaveValue("K");
  await expect(codeInput(page)).toBeFocused();

  // Enter from the nickname field follows the same rule while a code is typed
  await nicknameInput(page).press("Enter");
  await expect(page.locator(".scr--lobby")).toHaveCount(0);
  await expect(page.locator(".ui-code .ui-field__error")).toBeVisible();
});

test("an unknown code is an inline error on the home screen, with the input kept", async ({ page }) => {
  await page.goto("/");
  await nicknameInput(page).fill("고스트");
  await codeInput(page).fill("ZZZZ");
  await page.getByRole("button", { name: "참여", exact: true }).click();

  await expect(page.locator(".ui-code .ui-field__error")).toHaveText("없는 방이에요 · 코드를 확인해 주세요");
  await expect(page.locator(".scr--home")).toBeVisible();
  await expect(codeInput(page)).toHaveValue("ZZZZ");
  await expect(nicknameInput(page)).toHaveValue("고스트");
});

test("invite URL shows the focused join page; creating elsewhere rewrites the address", async ({ browser }) => {
  // host makes room A
  const hostCtx = await browser.newContext();
  const host = await hostCtx.newPage();
  await host.goto("/");
  await nicknameInput(host).fill("호스트");
  await host.getByRole("button", { name: "방 만들기" }).click();
  await expect(host.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  const codeA = await roomCode(host);
  // the host's own URL matches their room
  await expect.poll(() => new URL(host.url()).pathname).toBe(`/r/${codeA}`);

  // visitor opens /r/A → focused JOIN page: code shown, no create button, no code field
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`/r/${codeA}`);
  await expect(page.locator(".scr--join .join-code")).toHaveText(`#${codeA}`);
  await expect(page.getByRole("button", { name: "참여", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "방 만들기" })).toHaveCount(0);
  await expect(page.locator(".ui-code")).toHaveCount(0);
  // the same holds in the other theme (functional parity)
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "arcade"));
  await expect(page.getByRole("button", { name: "방 만들기" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "참여", exact: true })).toBeVisible();
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "pop"));

  // escape hatch → full home → create a NEW room; the URL must follow it
  await page.getByRole("link", { name: /코드가 다른가요/ }).click();
  await nicknameInput(page).fill("나그네");
  await page.getByRole("button", { name: "방 만들기" }).click();
  await expect(page.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  const codeB = await roomCode(page);
  expect(codeB).not.toBe(codeA);
  await expect.poll(() => new URL(page.url()).pathname).toBe(`/r/${codeB}`);

  // and Enter on the join page actually joins (fresh visitor)
  const ctx2 = await browser.newContext();
  const page2 = await ctx2.newPage();
  await page2.goto(`/r/${codeA}`);
  await nicknameInput(page2).fill("큐알");
  await nicknameInput(page2).press("Enter");
  await expect(page2.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  expect(await roomCode(page2)).toBe(codeA);

  await hostCtx.close();
  await ctx.close();
  await ctx2.close();
});

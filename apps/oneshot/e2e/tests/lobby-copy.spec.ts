import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

/* Clipboard invariant: a copy button copies EXACTLY what its label says —
   "코드 복사" the bare code, "링크 복사" the invite URL — wherever it appears
   (lobby, invite sheet). The share button exists only with navigator.share. */

const createRoom = async (page: Page, nickname: string): Promise<string> => {
  await page.goto("/");
  await page.getByLabel("닉네임", { exact: true }).fill(nickname);
  await page.getByRole("button", { name: "방 만들기" }).click();
  await expect(page.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  return (await page.locator(".room-code").first().innerText()).trim();
};
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

test("code button copies the code, link button copies the invite URL", async ({ browser }) => {
  const context = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });
  const page = await context.newPage();
  const code = await createRoom(page, "민수");
  expect(code).toMatch(/^[A-Z0-9]{4,6}$/);
  const link = `${new URL(page.url()).origin}/r/${code}`;

  await page.getByRole("button", { name: "코드 복사" }).click();
  await expect(page.locator(".ui-toast")).toHaveText("코드를 복사했어요"); // feedback
  expect(await clipboard(page)).toBe(code);

  await page.getByRole("button", { name: "링크 복사" }).click();
  await expect(page.locator(".ui-toast")).toHaveText("링크를 복사했어요");
  expect(await clipboard(page)).toBe(link);

  // headless Chromium has no navigator.share → no share button anywhere (no dead button)
  expect(await page.evaluate(() => typeof navigator.share)).toBe("undefined");
  await expect(page.locator(".invite-share")).toHaveCount(0);

  await context.close();
});

test("phone with friends in: QR icon opens the invite sheet with code copy and link copy", async ({ browser }) => {
  const hostCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const host = await hostCtx.newPage();
  const code = await createRoom(host, "호스트");
  const link = `${new URL(host.url()).origin}/r/${code}`;

  const guestCtx = await browser.newContext();
  const guest = await guestCtx.newPage();
  await guest.goto(`/r/${code}`);
  await guest.getByLabel("닉네임", { exact: true }).fill("지영");
  await guest.getByRole("button", { name: "참여", exact: true }).click();
  await expect(guest.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });

  // two players on a phone → the invite collapses to one row: [코드 복사][링크 복사 (share stand-in)][QR]
  await expect(host.locator(".invite-row")).toBeVisible({ timeout: 10_000 });
  await host.locator(".invite-row").getByRole("button", { name: "코드 복사" }).click();
  expect(await clipboard(host)).toBe(code);
  await host.locator(".invite-row").getByRole("button", { name: "링크 복사" }).click();
  expect(await clipboard(host)).toBe(link);

  await host.getByRole("button", { name: "QR 크게 보기" }).click();
  const sheet = host.locator(".invite-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.locator(".room-code")).toHaveText(code);
  await expect(sheet.locator(".qr img")).toBeVisible();
  await sheet.getByRole("button", { name: "코드 복사" }).click();
  expect(await clipboard(host)).toBe(code);
  await sheet.getByRole("button", { name: "링크 복사" }).click();
  expect(await clipboard(host)).toBe(link);

  await host.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);

  await hostCtx.close();
  await guestCtx.close();
});

test("where the OS share sheet exists, share takes the row slot and link copy stays in the invite sheet", async ({ browser }) => {
  const hostCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  // a phone browser with navigator.share: record what the page hands to it
  await hostCtx.addInitScript(() => {
    const w = window as unknown as { __shared: unknown[] };
    w.__shared = [];
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: (data: unknown) => {
        w.__shared.push(data);
        return Promise.resolve();
      },
    });
  });
  const host = await hostCtx.newPage();
  const code = await createRoom(host, "호스트");
  const link = `${new URL(host.url()).origin}/r/${code}`;

  // alone: the hero card offers all three
  await expect(host.locator(".invite-card .invite-share")).toBeVisible();
  await host.locator(".invite-card .invite-share").click();
  expect(await host.evaluate(() => (window as unknown as { __shared: Array<{ url: string }> }).__shared[0]?.url)).toBe(link);

  const guestCtx = await browser.newContext();
  const guest = await guestCtx.newPage();
  await guest.goto(`/r/${code}`);
  await guest.getByLabel("닉네임", { exact: true }).fill("지영");
  await guest.getByRole("button", { name: "참여", exact: true }).click();
  await expect(guest.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });

  // with a friend in: [코드 복사][공유][QR] — no link copy in the row…
  const row = host.locator(".invite-row");
  await expect(row).toBeVisible({ timeout: 10_000 });
  await expect(row.getByRole("button", { name: "공유" })).toBeVisible();
  await expect(row.getByRole("button", { name: "링크 복사" })).toHaveCount(0);
  // …it lives in the invite sheet, and still copies the URL
  await row.getByRole("button", { name: "QR 크게 보기" }).click();
  await host.locator(".invite-sheet").getByRole("button", { name: "링크 복사" }).click();
  expect(await clipboard(host)).toBe(link);

  await hostCtx.close();
  await guestCtx.close();
});

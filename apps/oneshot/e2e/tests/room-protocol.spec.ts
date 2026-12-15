import { expect, test } from "@playwright/test";
import { nicknameInput } from "./helpers/room";

/* A bundle older than the server's room protocol (a deploy while the tab was
   open): the server refuses the join (CLIENT_OUTDATED, close 4010). The client
   reloads into the new build once (at most once a minute, sessionStorage
   `oneshot.chunkReloadAt`); if that does not help, it shows the "새 버전"
   state page with a reload button. Simulated by rewriting the protocol the
   bundle sends on the matchmake request. */

test("an outdated client reloads once, then shows the new-version page", async ({ page }) => {
  await page.route("**/matchmake/**", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as Record<string, unknown>;
    await route.continue({ postData: JSON.stringify({ ...body, protocol: 2 }) });
  });
  await page.goto("/");
  await nicknameInput(page).fill("옛날폰");

  // first refusal: one reload into "the new build"
  await Promise.all([
    page.waitForEvent("framenavigated"),
    page.getByRole("button", { name: "방 만들기" }).click(),
  ]);
  await expect(nicknameInput(page)).toBeVisible({ timeout: 10_000 });
  expect(await page.evaluate(() => sessionStorage.getItem("oneshot.chunkReloadAt"))).toBeTruthy();

  // still refused within the minute: the page says so instead of looping
  await nicknameInput(page).fill("옛날폰");
  await page.getByRole("button", { name: "방 만들기" }).click();
  await expect(page.getByRole("heading", { name: "새 버전 준비됨" })).toBeVisible({ timeout: 10_000 });
  await expect(page.locator(".scr--state")).toHaveAttribute("data-code", "CLIENT_OUTDATED");
  await expect(page.getByRole("button", { name: "새로고침" })).toBeVisible();
});

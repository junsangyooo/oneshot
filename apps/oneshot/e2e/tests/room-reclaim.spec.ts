import { expect, test } from "@playwright/test";
import { createRoom, joinRoom, nicknameInput, toast } from "./helpers/room";

/* Reclaim: someone took my dropped seat by typing my name (resume). My device
   comes back, lands on the taken-over page, and "여기서 이어하기" takes the
   seat back with the token the resume pushed out (join option reclaim: true;
   kept in localStorage `oneshot.reclaimToken`). The device that had resumed
   it lands on the taken-over page, and it cannot take the seat back again
   (a later token never reclaims from an earlier one). */

const takenOver = (page: import("@playwright/test").Page) =>
  page.getByRole("heading", { name: "다른 기기에서 이어하는 중" });

test("the original device takes its seat back from the one that resumed it", async ({ browser }) => {
  const hostContext = await browser.newContext();
  const ownerContext = await browser.newContext();
  const host = await hostContext.newPage();
  const owner = await ownerContext.newPage();
  const code = await createRoom(host, "지은");
  await joinRoom(owner, code, "민수");
  await expect(host.locator(".seat-grid .ui-seat")).toHaveCount(2);

  // the owner's phone drops off; someone else types "민수" and resumes the seat
  await owner.goto("about:blank");
  await expect(host.locator(".seat-grid .ui-seat.is-off")).toHaveCount(1, { timeout: 10_000 });
  const otherContext = await browser.newContext();
  const other = await otherContext.newPage();
  await other.goto(`/r/${code}`);
  await nicknameInput(other).fill("민수");
  await expect(other.locator(".join-resume")).toBeVisible({ timeout: 10_000 });
  await other.locator(".join-resume__go").click();
  await expect(other.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });

  // the owner comes back: told, not let in — but the button can take it back
  await owner.goto(`/r/${code}`);
  await expect(takenOver(owner)).toBeVisible({ timeout: 10_000 });
  expect(await owner.evaluate(() => localStorage.getItem("oneshot.reclaimToken"))).toBeTruthy();
  await owner.getByRole("button", { name: "여기서 이어하기" }).click();

  await expect(owner.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  expect(new URL(owner.url()).pathname).toBe(`/r/${code}`);
  await expect(owner.locator(".ui-seat.is-me")).toContainText("민수");
  expect(await owner.evaluate(() => localStorage.getItem("oneshot.reclaimToken"))).toBeNull();
  // the device that had resumed it is out, and the room was told
  await expect(takenOver(other)).toBeVisible({ timeout: 10_000 });
  await expect(toast(host)).toContainText("민수 원래 기기로 복귀");
  await expect(host.locator(".seat-grid .ui-seat")).toHaveCount(2);
  await expect(host.locator(".seat-grid .ui-seat.is-off")).toHaveCount(0);

  // the later device cannot take it back: still the taken-over page, with why
  await other.getByRole("button", { name: "여기서 이어하기" }).click();
  await expect(toast(other)).toContainText("되찾기 불가");
  await expect(takenOver(other)).toBeVisible();
  await expect(owner.locator(".scr--lobby")).toBeVisible();

  await otherContext.close();
  await ownerContext.close();
  await hostContext.close();
});

/* C2: the taken-over page survives a refresh. The owner's tab holds no seat
   token any more, only the reclaim token — a reload (and opening that room's
   invite link) shows the same page with [여기서 이어하기] again. It never
   reclaims by itself: the device that resumed the seat stays seated until the
   button is pressed. */
test("after a refresh the taken-over page comes back, and only its button reclaims", async ({ browser }) => {
  const hostContext = await browser.newContext();
  const ownerContext = await browser.newContext();
  const host = await hostContext.newPage();
  const owner = await ownerContext.newPage();
  const code = await createRoom(host, "지은");
  await joinRoom(owner, code, "민수");
  await expect(host.locator(".seat-grid .ui-seat")).toHaveCount(2);

  await owner.goto("about:blank");
  await expect(host.locator(".seat-grid .ui-seat.is-off")).toHaveCount(1, { timeout: 10_000 });
  const otherContext = await browser.newContext();
  const other = await otherContext.newPage();
  await other.goto(`/r/${code}`);
  await nicknameInput(other).fill("민수");
  await expect(other.locator(".join-resume")).toBeVisible({ timeout: 10_000 });
  await other.locator(".join-resume__go").click();
  await expect(other.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });

  await owner.goto(`/r/${code}`);
  await expect(takenOver(owner)).toBeVisible({ timeout: 10_000 });
  expect(await owner.evaluate(() => localStorage.getItem("oneshot.reconnectToken"))).toBeNull();

  // refresh: the same page, not the home screen
  await owner.reload();
  await expect(takenOver(owner)).toBeVisible({ timeout: 10_000 });
  await expect(owner.getByRole("button", { name: "여기서 이어하기" })).toBeVisible();
  // that room's invite link: the same page, not its join form
  await owner.goto(`/r/${code}`);
  await expect(takenOver(owner)).toBeVisible({ timeout: 10_000 });
  await expect(nicknameInput(owner)).toHaveCount(0);
  // nothing was taken back on the way
  await owner.waitForTimeout(1000);
  await expect(other.locator(".scr--lobby")).toBeVisible();
  await expect(takenOver(other)).toHaveCount(0);

  await owner.getByRole("button", { name: "여기서 이어하기" }).click();
  await expect(owner.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  await expect(owner.locator(".ui-seat.is-me")).toContainText("민수");
  await expect(takenOver(other)).toBeVisible({ timeout: 10_000 });

  // [홈으로] on the page gives the seat up: a refresh no longer brings the page back
  await other.getByRole("button", { name: "홈으로" }).first().click();
  await expect(other.locator(".scr--home")).toBeVisible({ timeout: 10_000 });
  await other.reload();
  await expect(other.locator(".scr--home")).toBeVisible({ timeout: 10_000 });
  await expect(takenOver(other)).toHaveCount(0);

  await otherContext.close();
  await ownerContext.close();
  await hostContext.close();
});

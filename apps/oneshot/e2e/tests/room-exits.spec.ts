import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { closeAll, createRoom, joinRoom, openRoomMenu, openSeats } from "./helpers/room";

/* Ways out of a room, and where they leave the address bar.

   QA #11: after a kick / a closed room the URL stayed on /r/CODE, so "홈으로"
   landed on that room's join page (a kicked guest was one tap from walking
   back in; a closed room answered "없는 방").
   QA #12: browser Back in the lobby or on the results left the site without
   asking, and everyone else saw a dropped seat. */

const pathOf = (page: Page) => new URL(page.url()).pathname;

test("kicked: the address leaves the room and 홈으로 really goes home", async ({ browser }) => {
  const { contexts, pages } = await openSeats(browser, ["지은", "민수"]);
  const [host, guest] = pages as [Page, Page];

  await host.getByRole("button", { name: "민수 내보내기" }).click();
  await host.getByRole("button", { name: "내보내기", exact: true }).click();

  await expect(guest.getByText("방에서 내보내짐")).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => pathOf(guest)).toBe("/");

  await guest.getByRole("button", { name: "홈으로" }).click();
  await expect(guest.locator(".scr--home")).toBeVisible();
  expect(pathOf(guest)).toBe("/");
  // not the join page of the room that just removed them
  await expect(guest.locator(".scr--join")).toHaveCount(0);

  // a refresh stays home too (no token, no room in the address)
  await guest.reload();
  await expect(guest.locator(".scr--home")).toBeVisible();
  expect(pathOf(guest)).toBe("/");
  await expect(host.locator(".seat-grid .ui-seat")).toHaveCount(1);

  await closeAll(contexts);
});

test("room closed: everyone's address leaves the room and 홈으로 shows home, not 'room not found'", async ({ browser }) => {
  const { contexts, pages } = await openSeats(browser, ["지은", "민수"]);
  const [host, guest] = pages as [Page, Page];

  await openRoomMenu(host);
  await host.locator('.menu-item[data-item="close"]').click();
  await host.getByRole("button", { name: "방 닫기", exact: true }).click();

  await expect(guest.getByRole("heading", { name: "닫힌 방" })).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => pathOf(guest)).toBe("/");
  await expect.poll(() => pathOf(host)).toBe("/");

  await guest.getByRole("button", { name: "홈으로" }).click();
  await expect(guest.locator(".scr--home")).toBeVisible();
  expect(pathOf(guest)).toBe("/");
  await expect(guest.getByText("없는 방")).toHaveCount(0);

  await closeAll(contexts);
});

test("browser Back in the lobby asks before leaving, and staying keeps the seat", async ({ browser }) => {
  const hostContext = await browser.newContext();
  const guestContext = await browser.newContext();
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();
  const code = await createRoom(host, "지은");
  // arrive the way a person does: the site first, then the room (so Back has somewhere to go)
  await guest.goto("/");
  await joinRoom(guest, code, "민수");
  await expect(host.locator(".seat-grid .ui-seat")).toHaveCount(2);

  await guest.goBack();
  await expect(guest.locator(".leave-dialog")).toBeVisible();
  // still in the room, address still the room, nobody saw a drop
  await expect(guest.locator(".scr--lobby")).toBeVisible();
  expect(pathOf(guest)).toBe(`/r/${code}`);
  await expect(host.locator(".seat-grid .ui-seat.is-off")).toHaveCount(0);

  await guest.locator(".leave-dialog__stay").click();
  await expect(guest.locator(".leave-dialog")).toHaveCount(0);
  await expect(guest.locator(".scr--lobby")).toBeVisible();

  // Back again asks again (the guard re-arms) — and leaving this time is a real leave
  await guest.goBack();
  await expect(guest.locator(".leave-dialog")).toBeVisible();
  await guest.locator(".leave-dialog__go").click();
  await expect(guest.locator(".scr--home")).toBeVisible({ timeout: 10_000 });
  expect(pathOf(guest)).toBe("/");
  await expect(host.locator(".seat-grid .ui-seat")).toHaveCount(1);

  await hostContext.close();
  await guestContext.close();
});

test("the host creating a room from home: Back asks too, and the address is the room", async ({ page }) => {
  const code = await createRoom(page, "지은");
  expect(pathOf(page)).toBe(`/r/${code}`);
  await page.goBack();
  await expect(page.locator(".leave-dialog")).toBeVisible();
  await expect(page.locator(".scr--lobby")).toBeVisible();
  expect(pathOf(page)).toBe(`/r/${code}`);
});

test("an invite link wins over the seat this browser remembers; joining there gives the old seat up", async ({ browser }) => {
  // 지은 sits in room A, steps away (tab closed: the seat stays, so does the token)
  const { contexts, pages, code: roomA } = await openSeats(browser, ["지은", "민수"]);
  const [jieun, minsu] = pages as [Page, Page];
  await jieun.goto("about:blank");
  // 하늘 opens room B and sends 지은 its link
  const { contexts: other, pages: [haneul], code: roomB } = await openSeats(browser, ["하늘"]);
  expect(roomB).not.toBe(roomA);

  // the link opens B's join page — not a walk back into A
  await jieun.goto(`/r/${roomB}`);
  await expect(jieun.locator(".scr--join")).toBeVisible({ timeout: 10_000 });
  await jieun.waitForTimeout(1500); // (a boot reconnect to A would have landed by now)
  await expect(jieun.locator(".scr--lobby")).toHaveCount(0);
  expect(pathOf(jieun)).toBe(`/r/${roomB}`);

  await jieun.getByLabel("닉네임", { exact: true }).fill("지은");
  await jieun.getByRole("button", { name: "참여", exact: true }).click();
  await expect(jieun.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  expect(pathOf(jieun)).toBe(`/r/${roomB}`);
  await expect(haneul!.locator(".seat-grid .ui-seat")).toHaveCount(2);
  // one seat per browser: A no longer keeps a disconnected 지은
  await expect(minsu.locator(".seat-grid .ui-seat")).toHaveCount(1, { timeout: 10_000 });

  // and a refresh stays in B
  await jieun.reload();
  await expect(jieun.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  expect(pathOf(jieun)).toBe(`/r/${roomB}`);
  await closeAll([...contexts, ...other]);
});

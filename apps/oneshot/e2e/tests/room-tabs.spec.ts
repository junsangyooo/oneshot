import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { closeAll, openRoomMenu, openSeats } from "./helpers/room";

/* One seat, one tab (QA #2). A second tab of the same browser shares
   localStorage, so it boots with the same reconnect token and takes the seat.
   The first tab used to become a silent zombie: it looked connected, every tap
   was ignored, and once the second tab closed the seat showed "끊김" for good.

   Contract: the first tab lands on the SEAT_TAKEN_OVER state page (URL "/"),
   never grabs the seat back on its own (not even on refresh), and offers
   "여기서 이어하기" to take it back on purpose. Other players never see the
   seat stuck as dropped. */

const takenOver = (page: Page) => page.getByRole("heading", { name: "다른 기기에서 이어하고 있어요" });
const pathOf = (page: Page) => new URL(page.url()).pathname;

test("a second tab takes the seat; the first tab says so and does not fight for it", async ({ browser }) => {
  test.setTimeout(60_000);
  const { contexts, pages, code } = await openSeats(browser, ["지은", "민수"]);
  const [host, first] = pages as [Page, Page];

  // the same person opens the room again in another tab (same storage)
  const second = await contexts[1]!.newPage();
  await second.goto(`/r/${code}`);
  await expect(second.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  await expect(second.locator(".seat-grid .ui-seat.is-me")).toContainText("민수");

  // the first tab is told, and its address no longer names the room
  await expect(takenOver(first)).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => pathOf(first)).toBe("/");

  // the room still has exactly two seats, both connected — no "민수2", no drop
  await expect(host.locator(".seat-grid .ui-seat")).toHaveCount(2);
  await expect(host.locator(".seat-grid .ui-seat.is-off")).toHaveCount(0);

  // the second tab really holds the seat: the server takes its actions
  await openRoomMenu(second);
  await second.locator('.menu-item[data-item="sitout"]').click();
  await openRoomMenu(second);
  await expect(second.locator('.menu-item[data-item="sitout"]')).toHaveAttribute("aria-pressed", "true");
  await second.keyboard.press("Escape");

  // no tug of war: a few relink periods later both tabs are where they were
  await first.waitForTimeout(5000);
  await expect(takenOver(first)).toBeVisible();
  await expect(second.locator(".scr--lobby")).toBeVisible();
  await expect(host.locator(".seat-grid .ui-seat.is-off")).toHaveCount(0);

  // refreshing the first tab does not steal the seat back either
  await first.reload();
  await expect(first.locator(".scr--home")).toBeVisible({ timeout: 10_000 });
  await first.waitForTimeout(1500);
  await expect(second.locator(".scr--lobby")).toBeVisible();
  await expect(takenOver(second)).toHaveCount(0);

  await closeAll(contexts);
});

test("the tab that gave the seat up can take it back on purpose", async ({ browser }) => {
  test.setTimeout(60_000);
  const { contexts, pages, code } = await openSeats(browser, ["지은", "민수"]);
  const [host, first] = pages as [Page, Page];
  const second = await contexts[1]!.newPage();
  await second.goto(`/r/${code}`);
  await expect(second.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  await expect(takenOver(first)).toBeVisible({ timeout: 10_000 });

  // the second tab is closed: the seat really is dropped now …
  await second.close();
  await expect(host.locator(".seat-grid .ui-seat.is-off")).toHaveCount(1, { timeout: 10_000 });

  // … and the first tab, still on its page, gets it back with one deliberate tap
  await first.getByRole("button", { name: "여기서 이어하기" }).click();
  await expect(first.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  await expect(first.locator(".seat-grid .ui-seat.is-me")).toContainText("민수");
  expect(pathOf(first)).toBe(`/r/${code}`);
  await expect(host.locator(".seat-grid .ui-seat.is-off")).toHaveCount(0);
  await expect(host.locator(".seat-grid .ui-seat")).toHaveCount(2);

  await closeAll(contexts);
});

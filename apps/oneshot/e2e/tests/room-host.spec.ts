import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { closeAll, openRoomMenu, openSeats, pickGame, toast } from "./helpers/room";

/* Room ⋯ menu journeys: leaving for good (room:leave) and handing the room
   over (room:transferHost). Contract: `.menu-sheet .menu-item[data-item]`
   (transfer · close · sitout · leave · settings), member picker
   `.transfer-sheet .transfer-item`, leave confirm `.leave-dialog`.
   Requires the servers to be running (E2E_BASE_URL picks the client). */

const items = (page: Page) => page.locator(".menu-sheet .menu-item");

test("a guest leaves for good: home, seat gone, the room is told", async ({ browser }) => {
  const { contexts, pages, code } = await openSeats(browser, ["지은", "민수", "하준"]);
  const [host, guest, third] = pages as [Page, Page, Page];

  // the guest menu has no host-only items
  await openRoomMenu(guest);
  await expect(guest.locator('.menu-item[data-item="leave"]')).toBeVisible();
  await expect(guest.locator('.menu-item[data-item="close"]')).toHaveCount(0);
  await expect(guest.locator('.menu-item[data-item="transfer"]')).toHaveCount(0);
  // a guest leaving changes nothing about who runs the room: no successor line
  await expect(guest.locator('.menu-item[data-item="leave"] .menu-item__sub')).toHaveCount(0);

  await guest.locator('.menu-item[data-item="leave"]').click();
  await expect(guest.locator(".leave-dialog")).toBeVisible();
  // cancel keeps the seat
  await guest.locator(".leave-dialog__stay").click();
  await expect(guest.locator(".scr--lobby")).toBeVisible();
  await expect(host.locator(".seat-grid .ui-seat")).toHaveCount(3);

  await openRoomMenu(guest);
  await guest.locator('.menu-item[data-item="leave"]').click();
  await guest.locator(".leave-dialog__go").click();

  // URL invariant: home is "/", not the room that was just left
  await expect(guest.locator(".scr--home")).toBeVisible({ timeout: 10_000 });
  expect(new URL(guest.url()).pathname).toBe("/");
  // the seat is gone for everyone, and they were told who left
  await expect(host.locator(".seat-grid .ui-seat")).toHaveCount(2);
  await expect(third.locator(".seat-grid .ui-seat")).toHaveCount(2);
  await expect(toast(host)).toContainText("민수");
  await expect(toast(host)).toContainText("퇴장");

  // a reload does not sneak the leaver back in (the token was dropped)
  await guest.reload();
  await expect(guest.locator(".scr--home")).toBeVisible();
  // …but the invite link still works as a fresh join
  await guest.goto(`/r/${code}`);
  await expect(guest.locator(".scr--join")).toBeVisible();

  await closeAll(contexts);
});

test("the host hands the room over, then leaves: the next in line runs it", async ({ browser }) => {
  const { contexts, pages } = await openSeats(browser, ["지은", "민수", "하준"]);
  const [host, second, third] = pages as [Page, Page, Page];

  await expect(host.locator(".lobby-start")).toHaveCount(1);
  await expect(second.locator(".lobby-start")).toHaveCount(0);

  // host menu, in this order: hand over · sit this one out · close · leave (settings live on the gear)
  await openRoomMenu(host);
  await expect(items(host)).toHaveCount(4);
  expect(await items(host).evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.item))).toEqual([
    "transfer",
    "sitout",
    "close",
    "leave",
  ]);
  await host.locator('.menu-item[data-item="transfer"]').click();
  await expect(host.locator(".transfer-sheet .transfer-item")).toHaveCount(2);
  await host.locator(".transfer-sheet .transfer-item", { hasText: "하준" }).click();

  // 하준 runs the room now: the start button and the flag moved
  await expect(third.locator(".lobby-start")).toHaveCount(1, { timeout: 10_000 });
  await expect(host.locator(".lobby-start")).toHaveCount(0);
  await expect(second.locator(".ui-seat.is-host")).toHaveCount(1);
  await expect(second.locator(".ui-seat.is-host")).toContainText("하준");
  await expect(toast(second)).toContainText("하준");
  await expect(toast(third)).toContainText("내가 방장");
  // the old host is a guest again: no hand-over, no close
  await openRoomMenu(host);
  await expect(host.locator('.menu-item[data-item="transfer"]')).toHaveCount(0);
  await expect(host.locator('.menu-item[data-item="close"]')).toHaveCount(0);
  expect(await items(host).evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.item))).toEqual([
    "sitout",
    "leave",
  ]);
  await host.keyboard.press("Escape");

  // the new host leaving says who takes over (next in join order, wrapping: 지은)
  await openRoomMenu(third);
  await expect(third.locator('.menu-item[data-item="leave"] .menu-item__sub')).toHaveText("다음 방장 · 지은");
  await third.locator('.menu-item[data-item="leave"]').click();
  await expect(third.locator(".leave-dialog")).toContainText("다음 방장 · 지은");
  await third.locator(".leave-dialog__go").click();
  await expect(third.locator(".scr--home")).toBeVisible({ timeout: 10_000 });

  await expect(host.locator(".lobby-start")).toHaveCount(1, { timeout: 10_000 });
  await expect(host.locator(".seat-grid .ui-seat")).toHaveCount(2);
  await expect(second.locator(".ui-seat.is-host")).toContainText("지은");

  await closeAll(contexts);
});

test("a locked [한 판 더] says why: a guest left the results, the game needs two", async ({ browser }) => {
  const { contexts, pages } = await openSeats(browser, ["지은", "민수"]);
  const [host, guest] = pages as [Page, Page];
  await pickGame(host, "왕게임");
  await host.locator(".lobby-start").click();
  await host.locator(".gf-choice", { hasText: "자유" }).click();
  await host.locator(".kg-start").click();
  // the host ends the game from the frame menu → everyone on the results
  await host.locator('.gf-top [aria-haspopup="menu"]').click();
  await host.locator('[role="menuitem"][data-item="endGame"]').click();
  await host.getByRole("dialog").getByRole("button", { name: "끝내기", exact: true }).click();
  for (const page of pages) await expect(page.locator(".scr--results")).toBeVisible({ timeout: 10_000 });
  await expect(host.locator(".results-replay")).toBeEnabled();
  await expect(host.locator(".results-lock")).toHaveCount(0);

  await guest.locator(".results-leave").click();
  await guest.getByRole("dialog").locator(".leave-dialog__go, .gf-leave__go").click();
  await expect(guest.locator(".scr--home")).toBeVisible({ timeout: 10_000 });

  // greyed alone it reads as broken: the reason sits right above it
  await expect(host.locator(".results-replay")).toBeDisabled({ timeout: 10_000 });
  await expect(host.locator(".results-lock")).toHaveText("2명 이상 필요 · 1명 더");
  // the other ways on still work
  await host.locator(".results-next").click();
  await expect(host.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });

  await closeAll(contexts);
});

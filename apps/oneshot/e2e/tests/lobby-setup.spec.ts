import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { closeAll, joinRoom, lobbySetupSheet, openSeats, pickGame } from "./helpers/room";

/* A game with lobby options (스도쿠 · 루프 · 체스 · 오목) picked by the host on a
   narrow lobby: its options card sits under the fold there — the owner picked
   스도쿠 after a game, never saw the card and pressed start. The pick now opens
   the card's options sheet, once for that pick, for the host only. On the wide
   lobby (≥ 1180px) the card is in view next to the game list: nothing opens. */

const PHONE = { viewport: { width: 390, height: 844 } };
const WIDE = { viewport: { width: 1280, height: 800 } };

const statusTitle = (page: Page) => page.locator(".gf-status__title");

test("phone: picking a game with options opens its sheet once, for the host only", async ({ browser }) => {
  const { contexts, pages, code } = await openSeats(browser, ["호스트", "지영"], PHONE);
  const [host, guest] = pages as [Page, Page];

  await pickGame(host, "스도쿠", { keepSetupOpen: true });
  const sheet = lobbySetupSheet(host);
  await expect(sheet).toBeVisible();
  await expect(lobbySetupSheet(guest)).toHaveCount(0);
  // a change in the sheet reaches the room (the guest's card follows)…
  await sheet.getByRole("radio", { name: "어려움", exact: true }).click();
  await expect(guest.locator(".su-lobby__difficulty")).toHaveText("어려움");
  // …and once closed it stays closed: room updates do not reopen it
  await sheet.locator(".ui-sheet__foot .ui-btn").click();
  await expect(sheet).toHaveCount(0);
  // a room update (someone walks in) re-renders the lobby: the sheet stays shut
  const late = await browser.newContext(PHONE);
  contexts.push(late);
  await joinRoom(await late.newPage(), code, "민수");
  await expect(host.locator(".lobby-players")).toContainText("민수");
  await host.waitForTimeout(500);
  await expect(sheet).toHaveCount(0);
  await expect(lobbySetupSheet(guest)).toHaveCount(0);

  // a game without lobby options: nothing opens
  await pickGame(host, "주사위");
  await host.waitForTimeout(500);
  await expect(lobbySetupSheet(host)).toHaveCount(0);
  // another game with options: its own sheet, once
  await pickGame(host, "루프", { keepSetupOpen: true });
  await expect(lobbySetupSheet(host)).toBeVisible();
  await expect(lobbySetupSheet(host)).toContainText("크기");
  await lobbySetupSheet(host).locator(".ui-sheet__foot .ui-btn").click();
  await expect(lobbySetupSheet(host)).toHaveCount(0);
  await closeAll(contexts);
});

test("phone: after a game, 게임 변경 → pick 스도쿠 lands on its options, not straight on start", async ({ browser }) => {
  const { contexts, pages } = await openSeats(browser, ["호스트", "지영"], PHONE);
  const [host, guest] = pages as [Page, Page];

  // a one-round dice game to reach the results
  await pickGame(host, "주사위");
  await host.locator(".lobby-start").click();
  await expect(statusTitle(host)).toHaveText("게임 설정", { timeout: 10_000 });
  await host.locator(".gf-dock").getByRole("button", { name: "시작", exact: true }).click();
  for (const page of pages) await page.getByRole("button", { name: "주사위 굴리기" }).click();
  await host.getByRole("button", { name: "최종 결과 보기" }).click({ timeout: 15_000 });
  await expect(host.locator(".scr--results")).toBeVisible({ timeout: 10_000 });

  // 게임 변경: the lobby opens with the picker; the host picks 스도쿠
  await host.locator(".results-next").click();
  await expect(host.locator(".picker-sheet")).toBeVisible({ timeout: 10_000 });
  await host.locator('.picker .ui-gamecard:has(.ui-gamecard__name:text-is("스도쿠"))').click();
  await host.locator(".detail-pick").click();
  await expect(host.locator(".selected-game__name")).toHaveText("스도쿠");
  // the options are in front of the host before the start button is
  await expect(lobbySetupSheet(host)).toBeVisible();
  await expect(lobbySetupSheet(host)).toContainText("난이도");
  await expect(lobbySetupSheet(guest)).toHaveCount(0);
  await closeAll(contexts);
});

test("wide lobby: the options card is in view, picking opens nothing", async ({ browser }) => {
  const { contexts, pages } = await openSeats(browser, ["호스트"], WIDE);
  const [host] = pages as [Page];
  await pickGame(host, "스도쿠");
  await expect(host.locator(".ls-card[data-game=sudoku]")).toBeInViewport();
  await host.waitForTimeout(800);
  await expect(lobbySetupSheet(host)).toHaveCount(0);
  await closeAll(contexts);
});

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { closeAll, createRoom, joinRoom, nicknameInput, openSeats, pickGame } from "./helpers/room";

/* Watching journeys: "sit this one out" + the start lock (startBlock), and a
   late joiner who watches the running game and is dealt in from the next one.
   Contract: `.lobby-lock` (reason + how to fix), `.lobby-sitcount`,
   `.lobby-sitout[aria-pressed]`, frame root `.gf[data-watching="1"]` with the
   `.gf-spectating` chip, no `.gf-dock` / private zone for a watcher. */

test("over the cap: the lock says how many must watch; sitting out unlocks the start", async ({ browser }) => {
  const { contexts, pages } = await openSeats(browser, ["지은", "민수", "하준"]);
  const [host, second, third] = pages as [Page, Page, Page];

  // gomoku seats two: with three in the room the start is locked, with the reason
  await pickGame(host, "오목");
  await expect(host.locator(".lobby-start")).toBeDisabled();
  for (const page of pages) {
    await expect(page.locator(".lobby-lock").first()).toContainText("오목은 2명까지 · 지금 3명");
    await expect(page.locator(".lobby-lock").first()).toContainText("1명이 구경해야 시작돼요");
    await expect(page.locator(".lobby-sitcount")).toHaveText("구경 0 / 1명");
    await expect(page.locator(".lobby-sitout")).toHaveAttribute("aria-pressed", "false");
  }

  // a guest sits out → everyone sees it, and the host may start
  await third.locator(".lobby-sitout").click();
  await expect(third.locator(".lobby-sitout")).toHaveAttribute("aria-pressed", "true");
  await expect(host.locator(".lobby-sitcount")).toHaveText("구경 1 / 1명");
  await expect(host.locator(".lobby-watching")).toHaveText("구경 중 1명");
  await expect(host.locator(".lobby-lock")).toHaveCount(0);
  await expect(host.locator(".lobby-start")).toBeEnabled();

  // …and can change their mind: the lock comes back
  await third.locator(".lobby-sitout").click();
  await expect(host.locator(".lobby-start")).toBeDisabled();
  await third.locator(".lobby-sitout").click();
  await expect(host.locator(".lobby-start")).toBeEnabled();

  await host.locator(".lobby-start").click();
  await expect(host.locator(".scr--gomoku")).toBeVisible({ timeout: 10_000 });

  // the one sitting out watches: the chip, no dock, and nothing to place
  await expect(third.locator('.gf[data-watching="1"]')).toBeVisible({ timeout: 10_000 });
  await expect(third.locator(".gf-spectating")).toBeVisible();
  await expect(third.locator(".gf-dock")).toHaveCount(0);
  await expect(third.locator(".go-board.is-live")).toHaveCount(0);
  // the two who play are not marked as watching
  await expect(host.locator('.gf[data-watching="1"]')).toHaveCount(0);
  await expect(second.locator('.gf[data-watching="1"]')).toHaveCount(0);

  await closeAll(contexts);
});

test("a late joiner watches the running game and is dealt in from the next one", async ({ browser }) => {
  test.setTimeout(90_000);
  const { contexts, pages, code } = await openSeats(browser, ["지은", "민수"]);
  const [host, guest] = pages as [Page, Page];

  await pickGame(host, "주사위");
  await host.locator(".lobby-start").click();
  await host.locator(".scr--dice .gf-dock").getByRole("button", { name: "시작", exact: true }).click();
  const roll = (page: Page) => page.getByRole("button", { name: "주사위 굴리기" });
  await expect(roll(host)).toBeVisible({ timeout: 10_000 });

  // the invite page says the game is running and offers to watch (not "참여")
  const lateContext = await browser.newContext();
  const late = await lateContext.newPage();
  await late.goto(`/r/${code}`);
  await expect(late.locator(".join-preview__room")).toHaveText("지은님의 방");
  await expect(late.locator(".join-preview__phase")).toContainText("주사위");
  await nicknameInput(late).fill("하준");
  await expect(late.getByRole("button", { name: "참여", exact: true })).toHaveCount(0);
  await expect(late.locator(".join-note")).toContainText("다음 게임부터 같이 해요");
  // keyboard path: Enter presses the one primary action
  await nicknameInput(late).press("Enter");

  // straight into the game screen as a watcher: URL == room, no seat, no dock
  await expect(late.locator('.scr--dice.gf[data-watching="1"]')).toBeVisible({ timeout: 10_000 });
  expect(new URL(late.url()).pathname).toBe(`/r/${code}`);
  await expect(late.locator(".gf-spectating")).toBeVisible();
  await expect(late.locator(".scr--dice .dc-cell")).toHaveCount(2);
  await expect(late.locator(".scr--dice .dc-cell.is-me")).toHaveCount(0);
  await expect(roll(late)).toHaveCount(0);
  await expect(late.locator(".gf-dock")).toHaveCount(0);
  // the table is not disturbed: still two cells for the players
  await expect(host.locator(".scr--dice .dc-cell")).toHaveCount(2);

  // finish the one-round game
  await roll(host).click();
  await roll(guest).click();
  await host.getByRole("button", { name: "최종 결과 보기" }).click({ timeout: 15_000 });
  for (const page of [host, guest, late]) {
    await expect(page.locator(".scr--results")).toBeVisible({ timeout: 10_000 });
  }
  // results: the watcher is not ranked; guests read one line and may leave
  await expect(late.locator(".result-row")).toHaveCount(2);
  await expect(late.locator(".result-row.is-me")).toHaveCount(0);
  await expect(late.getByText("방장이 고르는 중")).toBeVisible();
  await expect(late.locator(".results-dock .results-leave")).toBeVisible();

  // one more game: now the late joiner has a seat
  await host.locator(".results-replay").click();
  await host.locator(".scr--dice .gf-dock").getByRole("button", { name: "시작", exact: true }).click({ timeout: 10_000 });
  for (const page of [host, guest, late]) {
    await expect(roll(page)).toBeVisible({ timeout: 10_000 });
    await expect(page.locator(".scr--dice .dc-cell")).toHaveCount(3);
    await expect(page.locator(".scr--dice .dc-cell.is-me")).toHaveCount(1);
    await expect(page.locator('.gf[data-watching="1"]')).toHaveCount(0);
  }

  await lateContext.close();
  await closeAll(contexts);
});

test("the room preview names the host, and a second visitor can still join the lobby", async ({ browser }) => {
  const context = await browser.newContext();
  const host = await context.newPage();
  const code = await createRoom(host, "지은");
  const other = await (await browser.newContext()).newPage();
  await other.goto(`/r/${code}`);
  await expect(other.locator(".join-preview__room")).toHaveText("지은님의 방");
  await expect(other.locator(".join-resume")).toHaveCount(0);
  await joinRoom(other, code, "민수");
  await expect(host.locator(".seat-grid .ui-seat")).toHaveCount(2);
  await other.context().close();
  await context.close();
});

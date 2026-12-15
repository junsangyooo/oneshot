import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { closeAll, joinRoom, openSeats, pickGame } from "./helpers/room";

/* Stopwatch(스톱워치) journeys (ko locale, default pop theme).

   Contract (client/src/games/stopwatch):
   - setup: host-only mode cards (radio "덧셈 …" / "곱셈 …" / "목표 시간 …"),
     target mode adds a target segment ("3초" …) and a clock segment
     ("보임" / "3초 뒤 가림" / "가림"). Start = `.sw-begin`.
   - play: my watch `.sw-watch` with `.sw-clock` — while it runs `.sw-running`
     with two decimals ("1.23"); stopped, three with `.sw-last` = the ms digit;
     `.sw-hidden` while the clock is hidden ("?.??"), runs `.sw-run b`, the one
     button `.sw-press` in the dock (시작 / 정지), the live board `.sw-board .result-row`.
   - everyone plays at once; results are public as soon as a player stops. */

const press = (page: Page) => page.locator(".scr--stopwatch .sw-press");
const statusTitle = (page: Page) => page.locator(".scr--stopwatch .gf-status__title");

const startGame = async (host: Page, pages: Page[]) => {
  await pickGame(host, "스톱워치");
  await host.locator(".lobby-start").click();
  for (const page of pages) await expect(page.locator(".scr--stopwatch")).toBeVisible({ timeout: 10_000 });
};

/** start, wait, stop — returns the time the watch shows afterwards */
const oneRun = async (page: Page, ms: number): Promise<string> => {
  await expect(press(page)).toHaveText("시작");
  await press(page).click();
  await expect(press(page)).toHaveText("정지");
  // running: two decimals only (the ms digit is the score — it shows once stopped)
  await expect(page.locator(".scr--stopwatch .sw-clock .sw-running")).toHaveText(/^\d+\.\d{2}$/);
  await expect(page.locator(".scr--stopwatch .sw-clock .sw-last")).toHaveCount(0);
  await page.waitForTimeout(ms);
  await press(page).click();
  return (await page.locator(".scr--stopwatch .sw-clock").innerText()).trim();
};

test.describe("stopwatch", () => {
  test("sum: the host picks the mode, everyone stops twice, the live board ranks by the digit sum", async ({ browser }) => {
    const { contexts, pages } = await openSeats(browser, ["호스트", "지영"]);
    const [host, guest] = pages as [Page, Page];
    await startGame(host, pages);

    // setup: the guest waits, the host picks 덧셈 (the default) and starts
    await expect(statusTitle(guest)).toHaveText("방장이 설정 중");
    await expect(guest.locator(".sw-begin")).toHaveCount(0);
    await expect(host.getByRole("radio", { name: /덧셈/ })).toHaveAttribute("aria-checked", "true");
    await host.locator(".sw-begin").click();
    for (const page of pages) await expect(statusTitle(page)).toHaveText("측정 1/2");

    // ---- host: two runs; the ms digit of each time is the run's digit ----
    const t1 = await oneRun(host, 250);
    expect(t1).toMatch(/^\d+\.\d{3}$/);
    await expect(host.locator(".sw-run b").first()).toHaveText(t1.slice(-1));
    await expect(statusTitle(host)).toHaveText("측정 2/2");
    await expect(guest.locator(".gf-seat", { hasText: "호스트" })).toContainText("1/2회");
    const t2 = await oneRun(host, 320);
    const hostScore = Number(t1.slice(-1)) + Number(t2.slice(-1));
    await expect(statusTitle(host)).toHaveText(`내 점수 ${hostScore}`);
    await expect(host.locator(".scr--stopwatch .gf-status")).toContainText("1명 측정 중");
    await expect(host.locator(".sw-press")).toHaveCount(0); // nothing left to press
    // the live board is public at once
    const hostRow = guest.locator(".sw-board .result-row", { hasText: "호스트" });
    await expect(hostRow).toContainText(String(hostScore));
    await expect(hostRow).toContainText(`${t1.slice(-1)} + ${t2.slice(-1)}`);

    // ---- guest: two runs with the keyboard (Space) ----
    await guest.locator(".scr--stopwatch .sw-clock").click(); // focus the page, not a button
    await guest.keyboard.press("Space");
    await expect(press(guest)).toHaveText("정지");
    await guest.waitForTimeout(200);
    await guest.keyboard.press("Space");
    await expect(statusTitle(guest)).toHaveText("측정 2/2");
    const g1 = (await guest.locator(".sw-clock").innerText()).trim();
    // the last stop ends the game at once: the clock may already be gone, so
    // the second digit is read back from the results row
    await press(guest).click();
    await expect(press(guest)).toHaveText("정지");
    await guest.waitForTimeout(280);
    await press(guest).click();

    // ---- everyone is done: the results ----
    for (const page of pages) {
      await expect(page.locator(".scr--results")).toBeVisible({ timeout: 10_000 });
      await expect(page.locator(".results-summary")).toContainText("덧셈");
      await expect(page.locator(".result-row", { hasText: "호스트" })).toContainText(`${t1.slice(-1)} + ${t2.slice(-1)}`);
      await expect(page.locator(".result-row", { hasText: "지영" })).toContainText(new RegExp(`${g1.slice(-1)} \\+ \\d`));
    }
    const g2 = /\+ (\d)/.exec(await host.locator(".result-row", { hasText: "지영" }).innerText())![1]!;
    const guestScore = Number(g1.slice(-1)) + Number(g2);
    const winner = hostScore > guestScore ? "호스트" : hostScore < guestScore ? "지영" : null;
    if (winner) await expect(host.locator(".results-headline")).toHaveText(`${winner} 우승!`);

    await closeAll(contexts);
  });

  test("target with a hidden clock: the time is a secret until the stop, the closest wins; a late joiner watches", async ({
    browser,
  }) => {
    const { contexts, pages, code } = await openSeats(browser, ["호스트", "지영"]);
    const [host, guest] = pages as [Page, Page];
    await startGame(host, pages);

    await host.getByRole("radio", { name: /목표 시간/ }).click();
    await host.getByRole("radio", { name: "3초", exact: true }).click();
    await host.getByRole("radio", { name: "가림", exact: true }).click();
    await host.locator(".sw-begin").click();
    for (const page of pages) await expect(page.locator(".sw-target")).toHaveText("목표 3초");

    // a late joiner watches: no watch, no button
    const watcherContext = await browser.newContext();
    await watcherContext.addInitScript(() => localStorage.setItem("oneshot.fullscreen", "off"));
    const watcher = await watcherContext.newPage();
    await watcher.goto(`/r/${code}`);
    await watcher.getByLabel("닉네임", { exact: true }).fill("구경꾼");
    await watcher.getByRole("button", { name: "관전하며 대기" }).click();
    await expect(watcher.locator('.gf[data-watching="1"]')).toBeVisible({ timeout: 10_000 });
    await expect(watcher.locator(".sw-watch, .sw-press")).toHaveCount(0);

    // host: the clock is hidden from the first moment
    await press(host).click();
    await expect(host.locator(".sw-clock .sw-hidden")).toHaveText("?.??");
    await host.waitForTimeout(2900);
    await press(host).click();
    await expect(host.locator(".sw-clock")).toHaveText(/^\d+\.\d{3}$/);
    await expect(statusTitle(host)).toHaveText(/^오차 \d+\.\d{3}초$/);
    await expect(watcher.locator(".sw-board .result-row", { hasText: "호스트" })).toBeVisible();

    // guest stops far too early
    await press(guest).click();
    await guest.waitForTimeout(500);
    await press(guest).click();

    for (const page of [host, guest, watcher]) {
      await expect(page.locator(".scr--results")).toBeVisible({ timeout: 10_000 });
      await expect(page.locator(".results-summary")).toContainText("목표 시간 · 목표 3초");
    }
    await expect(host.locator(".results-headline")).toHaveText("호스트 우승!");
    await expect(host.locator(".result-row", { hasText: "지영" })).toContainText(/오차 2\.\d{3}/);

    await watcherContext.close();
    await closeAll(contexts);
  });

  test("product: a player who never plays is ended by the vote and ranks last as unfinished", async ({ browser }) => {
    const { contexts, pages } = await openSeats(browser, ["호스트", "지영"]);
    const [host, guest] = pages as [Page, Page];
    await startGame(host, pages);
    await host.getByRole("radio", { name: /곱셈/ }).click();
    await host.locator(".sw-begin").click();
    await expect(statusTitle(host)).toHaveText("측정 1/2");

    await oneRun(host, 200);
    await oneRun(host, 200);
    await expect(statusTitle(host)).toHaveText(/^내 점수 \d+$/);
    await expect(guest.locator(".gf-seat", { hasText: "지영" })).toContainText("대기");

    await host.getByRole("button", { name: "메뉴", exact: true }).click();
    await host.locator('[role="menuitem"][data-item="endVote"]').click();
    await expect(guest.locator(".gf-vote")).toBeVisible();
    await guest.locator(".gf-vote__yes").click();
    for (const page of pages) {
      await expect(page.locator(".scr--results")).toBeVisible({ timeout: 10_000 });
      await expect(page.locator(".results-summary")).toContainText("곱셈 · 투표로 종료");
      await expect(page.locator(".result-row", { hasText: "지영" })).toContainText("미완료");
    }
    await expect(host.locator(".results-headline")).toHaveText("호스트 우승!");

    // [한 판 더] goes back to the setup, with the mode remembered
    await host.locator(".results-replay").click();
    await expect(host.locator(".sw-begin")).toBeVisible({ timeout: 10_000 });
    await expect(host.getByRole("radio", { name: /곱셈/ })).toHaveAttribute("aria-checked", "true");

    await closeAll(contexts);
  });
});

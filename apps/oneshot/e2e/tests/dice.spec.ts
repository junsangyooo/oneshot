import { expect, test } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";

/* Dice(주사위) flows (ko locale, default pop theme).
   Requires the dev servers (client :5173 + server :2567) to be running.

   The game runs inside the shared game frame (client/src/games/frame):
   status line `.gf-status__title`, dock `.gf-dock`, ⋯ menu (role=menu),
   end-vote band `.gf-vote`, round result rows `.gf-result .result-row`.
   Players are merged into the stage as a grid of `.dc-cell`. */

const nicknameInput = (page: Page) => page.getByLabel("닉네임", { exact: true });

// Lobby picker contract: open the game's detail from the list (a sheet below
// 1180px, inline above it), then "선택". The room's default game is
// already selected and has no pick button, so there is nothing to do for it.
const pickGame = async (host: Page, title: string): Promise<void> => {
  if ((await host.locator(".selected-game__name").innerText()).trim() !== title) {
    const change = host.locator(".selected-game__change");
    if (await change.isVisible()) await change.click();
    await host
      .locator(
        `.picker .ui-gamecard:has(.ui-gamecard__name:text-is("${title}")), .picker .picker-unfit:has(.picker-unfit__name:text-is("${title}"))`,
      )
      .click();
    await host.locator(".detail-pick").click();
  }
  await expect(host.locator(".selected-game__name")).toHaveText(title);
};

const createRoom = async (page: Page, nickname: string): Promise<string> => {
  await page.goto("/");
  await nicknameInput(page).fill(nickname);
  await page.getByRole("button", { name: "방 만들기" }).click();
  await expect(page.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  const code = (await page.locator(".room-code").first().innerText()).trim();
  expect(code, "the lobby should show the room code").toMatch(/^[A-Z0-9]{4,6}$/);
  return code;
};

const joinRoom = async (page: Page, code: string, nickname: string): Promise<void> => {
  await page.goto(`/r/${code}`);
  await nicknameInput(page).fill(nickname);
  await page.getByRole("button", { name: "참여", exact: true }).click();
  await expect(page.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
};

const openThreeSeats = async (browser: Browser, contextOptions: Parameters<Browser["newContext"]>[0] = {}) => {
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  for (let i = 0; i < 3; i += 1) {
    const context = await browser.newContext(contextOptions);
    contexts.push(context);
    pages.push(await context.newPage());
  }
  const code = await createRoom(pages[0]!, "호스트");
  await joinRoom(pages[1]!, code, "지영");
  await joinRoom(pages[2]!, code, "민수");
  return { contexts, pages, code };
};

/* host: pick the dice module in the lobby and launch it with N rounds */
const startDice = async (host: Page, rounds: number) => {
  await pickGame(host, "주사위");
  await host.locator(".lobby-start").click();
  await expect(statusTitle(host)).toHaveText("게임 설정", { timeout: 10_000 });
  for (let i = 1; i < rounds; i += 1) {
    await host.locator(".scr--dice").getByRole("button", { name: "늘리기" }).click();
  }
  await expect(host.locator(".scr--dice .ui-stepper__value")).toHaveText(String(rounds));
  await host.locator(".scr--dice .gf-dock").getByRole("button", { name: "시작", exact: true }).click();
};

const statusTitle = (page: Page) => page.locator(".scr--dice .gf-status__title");
const rollButton = (page: Page) => page.getByRole("button", { name: "주사위 굴리기" });

const rollAll = async (pages: Page[]) => {
  for (const page of pages) {
    await rollButton(page).click();
  }
};

/* the end-vote entry lives in the frame's ⋯ menu */
const openMenu = async (page: Page) => {
  await page.getByRole("button", { name: "메뉴", exact: true }).click();
  await expect(page.getByRole("menu")).toBeVisible();
};
const endVoteItem = (page: Page) => page.getByRole("menuitem", { name: /끝내기 투표/ });
const closeMenu = async (page: Page) => {
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
};

test("a solo player can start dice alone and finish a game", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await createRoom(page, "혼자");

  await startDice(page, 1);
  await expect(rollButton(page)).toBeVisible({ timeout: 10_000 });
  // alone: no player row, just my cell in the stage
  await expect(page.locator(".scr--dice .dc-cell")).toHaveCount(1);
  await expect(page.locator(".scr--dice .gf-players")).toHaveCount(0);
  await rollButton(page).click();
  await expect(statusTitle(page)).toHaveText("라운드 1 결과", { timeout: 10_000 });
  await page.getByRole("button", { name: "최종 결과 보기" }).click();
  await expect(page.locator(".scr--results")).toBeVisible({ timeout: 10_000 });

  await context.close();
});

test("three players play a full 2-round dice game to the results screen", async ({ browser }) => {
  const { contexts, pages } = await openThreeSeats(browser);
  const [host, guest1] = pages as [Page, Page, Page];

  await startDice(host, 2);
  for (const page of pages) {
    await expect(rollButton(page)).toBeVisible({ timeout: 10_000 });
    // players are merged into the stage: one cell each, mine first
    await expect(page.locator(".scr--dice .dc-cell")).toHaveCount(3);
    await expect(page.locator(".scr--dice .dc-cell").first()).toHaveClass(/is-me/);
    await expect(page.locator(".scr--dice .dc-cell.is-me")).toHaveCount(1);
    await expect(page.locator(".scr--dice .gf-progress")).toContainText("0/3");
  }
  // the end vote is locked during round 1 — and says why
  await openMenu(host);
  await expect(endVoteItem(host)).toBeDisabled();
  await expect(endVoteItem(host)).toContainText("2라운드부터");
  await closeMenu(host);

  await rollAll(pages);
  // the reveal hold keeps the drama: the result must NOT pop in instantly...
  await expect(host.locator(".scr--dice .gf-result")).toHaveCount(0);
  await expect(statusTitle(host)).not.toHaveText("라운드 1 결과");
  // ...but appears once the dice have landed
  await expect(statusTitle(host)).toHaveText("라운드 1 결과", { timeout: 10_000 });
  await expect(host.locator(".gf-result .result-row")).toHaveCount(3);
  // every row carries a rank and that player's sum; exactly one "me"
  await expect(host.locator(".gf-result .result-row__rank")).toHaveCount(3);
  await expect(host.locator(".gf-result .result-row__score")).toHaveCount(3);
  await expect(host.locator(".gf-result .result-row.is-me")).toHaveCount(1);

  // ANYONE can advance — a guest presses next
  await expect(guest1.getByRole("button", { name: "다음 라운드" })).toBeVisible({ timeout: 10_000 });
  await guest1.getByRole("button", { name: "다음 라운드" }).click();

  // round 2: the end vote unlocks for everyone
  for (const page of [host, guest1]) {
    await expect(rollButton(page)).toBeVisible({ timeout: 10_000 });
    await openMenu(page);
    await expect(endVoteItem(page)).toBeEnabled();
    await closeMenu(page);
  }

  await rollAll(pages);
  await expect(statusTitle(host)).toHaveText("라운드 2 결과", { timeout: 10_000 });
  await host.getByRole("button", { name: "최종 결과 보기" }).click();

  for (const page of pages) {
    await expect(page.locator(".scr--results")).toBeVisible({ timeout: 10_000 });
  }
  // no horizontal overflow on any seat (mobile project runs this on Pixel 7)
  for (const page of pages) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  }
  for (const context of contexts) await context.close();
});

test("host end vote from round 2 ends on the results (scores so far), and 한 판 더 keeps the rounds", async ({ browser }) => {
  const { contexts, pages } = await openThreeSeats(browser);
  const [host, guest1, guest2] = pages as [Page, Page, Page];

  await startDice(host, 3);
  await rollAll(pages);
  await expect(host.getByRole("button", { name: "다음 라운드" })).toBeVisible({ timeout: 10_000 });
  await host.getByRole("button", { name: "다음 라운드" }).click();

  await expect(rollButton(host)).toBeVisible({ timeout: 10_000 });
  await openMenu(host);
  await endVoteItem(host).click();

  // proposer auto-voted yes: the band shows the tally against CONNECTED seats
  // and "voted" instead of buttons; guests get agree/reject
  await expect(host.locator(".gf-vote__tally")).toHaveText("끝내기 투표 · 찬성 1/3 · 과반 2", { timeout: 10_000 });
  await expect(host.locator(".gf-vote__voted")).toBeVisible();
  await expect(guest2.getByRole("button", { name: "찬성", exact: true })).toBeVisible({ timeout: 10_000 });

  // the vote is a band, not a modal: the board stays usable while it is open
  const rollReachable = await guest2.evaluate(() => {
    const btn = document.querySelector(".gf-dock .ui-btn--primary");
    if (!btn) return false;
    const r = btn.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && btn.contains(hit);
  });
  expect(rollReachable, "the roll button must stay reachable during a vote").toBe(true);

  await guest1.getByRole("button", { name: "찬성", exact: true }).click();

  // 2/3 majority — round 1 was scored, so nobody is dropped silently into the
  // lobby: everyone sees the standings so far, labelled as a vote ending
  for (const page of pages) {
    await expect(page.locator(".scr--results")).toBeVisible({ timeout: 10_000 });
    // how a throw counted, then that a vote cut the game short
    await expect(page.locator(".results-summary")).toHaveText("두 눈의 합으로 순위 · 투표로 종료");
    await expect(page.locator(".results-rows .result-row")).toHaveCount(3);
  }

  // 한 판 더: the setup opens with the rounds the host chose (3), not the default,
  // and a double tap on [시작] starts once with no error toast
  await host.locator(".results-replay").click();
  await expect(statusTitle(host)).toHaveText("게임 설정", { timeout: 10_000 });
  await expect(host.locator(".scr--dice .ui-stepper__value")).toHaveText("3");
  await host.locator(".scr--dice .gf-dock").getByRole("button", { name: "시작", exact: true }).dblclick();
  await expect(rollButton(host)).toBeVisible({ timeout: 10_000 });
  await host.waitForTimeout(600);
  await expect(host.locator(".ui-toast")).toHaveCount(0);
  for (const context of contexts) await context.close();
});

test("a guest-proposed vote that gets rejected locks re-proposals with a countdown", async ({ browser }) => {
  const { contexts, pages } = await openThreeSeats(browser);
  const [host, guest1, guest2] = pages as [Page, Page, Page];

  await startDice(host, 3);
  await rollAll(pages);
  await expect(guest1.getByRole("button", { name: "다음 라운드" })).toBeVisible({ timeout: 10_000 });
  await guest1.getByRole("button", { name: "다음 라운드" }).click();

  // a GUEST opens the vote (auto-yes), the other two reject it
  await expect(rollButton(guest1)).toBeVisible({ timeout: 10_000 });
  await openMenu(guest1);
  await endVoteItem(guest1).click();
  await expect(host.getByRole("button", { name: "반대", exact: true })).toBeVisible({ timeout: 10_000 });
  await host.getByRole("button", { name: "반대", exact: true }).click();
  await expect(guest2.getByRole("button", { name: "반대", exact: true })).toBeVisible({ timeout: 10_000 });
  await guest2.getByRole("button", { name: "반대", exact: true }).click();

  // rejected → the band is gone and every seat's menu entry is locked with a countdown
  for (const page of pages) {
    await expect(page.locator(".gf-vote")).toHaveCount(0, { timeout: 10_000 });
    await openMenu(page);
    await expect(endVoteItem(page)).toBeDisabled();
    await expect(endVoteItem(page)).toContainText(/\d+초 뒤 다시/);
    await closeMenu(page);
  }
  // and the game itself continues (round 2 keeps rolling)
  await expect(rollButton(host)).toBeVisible({ timeout: 10_000 });

  for (const context of contexts) await context.close();
});

test("a disconnected player is auto-rolled so the round never stalls", async ({ browser }) => {
  const { contexts, pages } = await openThreeSeats(browser);
  const [host, guest1] = pages as [Page, Page, Page];

  await startDice(host, 1);
  await expect(rollButton(host)).toBeVisible({ timeout: 10_000 });

  // third seat drops mid-round
  await contexts[2]!.close();

  await rollButton(host).click();
  await rollButton(guest1).click();

  await expect(statusTitle(host)).toHaveText("라운드 1 결과", { timeout: 15_000 });
  // the auto-rolled row is tagged, and nobody is missing from the ranking
  await expect(host.locator(".gf-result .result-row__tag")).toHaveCount(1);
  await expect(host.locator(".gf-result .result-row")).toHaveCount(3);

  for (const context of contexts.slice(0, 2)) await context.close();
});

/* 합 / 곱: the host picks the scoring in the setup; every value on screen
   follows it, the results say which one it was, and 한 판 더 remembers it. */
test("product mode: the host picks 곱, every throw shows d1 × d2, the results name the mode, 한 판 더 keeps it", async ({
  browser,
}) => {
  const context = await browser.newContext();
  await context.addInitScript(() => localStorage.setItem("oneshot.fullscreen", "off"));
  const page = await context.newPage();
  await createRoom(page, "혼자");
  await pickGame(page, "주사위");
  await page.locator(".lobby-start").click();
  await expect(statusTitle(page)).toHaveText("게임 설정", { timeout: 10_000 });
  // 합 is the default; the setup card has no links (rules = the top bar's ?)
  await expect(page.getByRole("radio", { name: "합 +" })).toHaveAttribute("aria-checked", "true");
  await expect(page.locator(".gf-setup")).not.toContainText("규칙 전체 보기");
  await page.getByRole("radio", { name: "곱 ×" }).click();
  await page.locator(".scr--dice .gf-dock").getByRole("button", { name: "시작", exact: true }).click();

  await expect(page.locator(".gf-top__title")).toHaveText("주사위 · 곱", { timeout: 10_000 });
  await rollButton(page).click();
  await expect(statusTitle(page)).toHaveText("라운드 1 결과", { timeout: 10_000 });
  await expect(page.locator(".scr--dice .gf-status__detail")).toHaveText("곱이 높을수록 위");
  await page.getByRole("button", { name: "최종 결과 보기" }).click();
  await expect(page.locator(".scr--results")).toBeVisible({ timeout: 10_000 });
  await expect(page.locator(".results-summary")).toContainText("두 눈의 곱으로 순위");

  // 한 판 더: the setup comes back with 곱 still picked
  await page.locator(".results-replay").click();
  await expect(statusTitle(page)).toHaveText("게임 설정", { timeout: 10_000 });
  await expect(page.getByRole("radio", { name: "곱 ×" })).toHaveAttribute("aria-checked", "true");
  await context.close();
});

test("product mode: a cell's value is the product of its two dice, on every seat", async ({ browser }) => {
  const { contexts, pages } = await openThreeSeats(browser);
  const [host, guest] = pages as [Page, Page, Page];
  await pickGame(host, "주사위");
  await host.locator(".lobby-start").click();
  await expect(statusTitle(host)).toHaveText("게임 설정", { timeout: 10_000 });
  await host.getByRole("radio", { name: "곱 ×" }).click();
  await host.locator(".scr--dice .gf-dock").getByRole("button", { name: "시작", exact: true }).click();
  // only the host rolls: the round stays open, so the landed cell stays on screen
  await rollButton(host).click();
  for (const page of [host, guest]) {
    const cell = page.locator(".scr--dice .dc-cell", { hasText: "호스트" });
    await expect(cell).toHaveClass(/is-done/, { timeout: 10_000 });
    const read = await cell.evaluate((el) => ({
      dice: [...el.querySelectorAll(".dc-cell__dice .dc-die")].map((d) => d.querySelectorAll(".dc-die__pip").length),
      op: el.querySelector(".dc-cell__op")?.textContent,
      value: Number(el.querySelector(".dc-cell__sum")?.textContent),
    }));
    expect(read.op).toBe("×");
    expect(read.dice).toHaveLength(2);
    expect(read.value).toBe(read.dice[0]! * read.dice[1]!);
    if (page === host) await expect(statusTitle(host)).toHaveText(`나는 ${read.value} · 2명 남음`);
  }
  for (const context of contexts) await context.close();
});

/* The setup card closes like a dialog: the host's ✕ goes back to the lobby
   with the game picker open; guests have no ✕. */
test("setup ✕: the host closes the setup back to the lobby's picker; guests see no ✕", async ({ browser }) => {
  const { contexts, pages } = await openThreeSeats(browser);
  const [host, guest] = pages as [Page, Page, Page];
  await pickGame(host, "주사위");
  await host.locator(".lobby-start").click();
  await expect(statusTitle(host)).toHaveText("게임 설정", { timeout: 10_000 });
  await expect(guest.locator(".scr--dice .gf-setup--guest")).toBeVisible();
  await expect(guest.locator(".gf-setup__close")).toHaveCount(0);
  const close = host.locator(".gf-setup__close");
  await expect(close).toHaveAccessibleName("설정 닫기");
  // a real tap target, not covered by anything
  const box = await close.boundingBox();
  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(box!.height).toBeGreaterThanOrEqual(44);
  await close.click();
  for (const page of pages) await expect(page.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  // the host lands on the picker: inline from 1180px, a sheet below
  await expect(host.locator(".picker").first()).toBeVisible();
  await expect(guest.locator(".picker-sheet")).toHaveCount(0);
  for (const context of contexts) await context.close();
});

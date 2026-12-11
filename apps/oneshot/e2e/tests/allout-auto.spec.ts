import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

/* ALL OUT on the game frame. Drives a real 2-player game with attack-hungry
   bots until one player is attacked while holding no response card, then
   verifies the screen says so (no dead button) and the server resolves it
   WITHOUT any press. Also: the end vote is the frame's non-blocking chip, and
   a hand never leaks to the other seat. */

const nicknameInput = (page: Page) => page.getByLabel("닉네임", { exact: true });

// Lobby picker contract: open the game's detail from the list (a sheet below
// 1180px, inline above it), then "이 게임 고르기". The room's default game is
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
  return (await page.locator(".room-code").first().innerText()).trim();
};

const joinRoom = async (page: Page, code: string, nickname: string): Promise<void> => {
  await page.goto(`/r/${code}`);
  await nicknameInput(page).fill(nickname);
  await page.getByRole("button", { name: "참여", exact: true }).click();
  await expect(page.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
};

// One bot step: resolve local decisions, then play (attacks first) / draw / pass.
const step = async (page: Page): Promise<void> => {
  // colour picker (a local dialog)
  const color = page.locator(".ao-colorbtn");
  if (await color.count()) {
    await color.first().click();
    return;
  }
  // exchange target: the frame's seat-select (2 players confirm directly, so
  // this only shows in bigger rooms)
  if (await page.locator(".ao-cancel").count()) {
    await page
      .locator(".gf-all .gf-seat.is-pressable:not(.is-unpickable), .gf-players .gf-seat.is-pressable:not(.is-unpickable):not(.is-me), .ao-seat .gf-seat.is-pressable:not(.is-unpickable)")
      .first()
      .click();
    return;
  }
  if ((await page.locator(".ao-play").count()) === 0) return; // not my turn: no dock
  if (await page.locator(".ao-table[data-auto]").count()) return; // hands off — the server acts

  const playable = page.locator(".ao-hand button.ao-card:not(.is-dim)");
  if ((await playable.count()) > 0) {
    // prefer attack cards to build pressure
    const attack = playable.filter({ hasText: /\+[247]/ });
    const pick = (await attack.count()) ? attack.first() : playable.first();
    if ((await pick.getAttribute("aria-pressed")) !== "true") await pick.click();
    const play = page.locator(".ao-play");
    if (await play.isEnabled()) {
      await play.click();
      return;
    }
  }
  const pass = page.locator(".ao-pass");
  if ((await pass.count()) && (await pass.isEnabled())) {
    await pass.click();
    return;
  }
  const draw = page.locator(".ao-draw");
  if ((await draw.count()) && (await draw.isEnabled())) await draw.click();
};

const startAllout = async (host: Page, guest: Page, { maxRounds = false } = {}) => {
  const code = await createRoom(host, "민수");
  await joinRoom(guest, code, "지영");
  await pickGame(host, "올아웃");
  await host.locator(".lobby-start").click();
  await expect(host.locator(".scr--allout .gf-setup--host")).toBeVisible({ timeout: 10_000 });
  await expect(guest.locator(".scr--allout .gf-status__title")).toHaveText("방장이 설정 중", { timeout: 10_000 });
  if (maxRounds) {
    // max rounds so the game doesn't end before we hit the auto state
    const more = host.locator(".gf-setrow").first().locator(".ui-stepper button").nth(1);
    for (let i = 0; i < 7; i += 1) await more.click();
  }
  await host.locator(".ao-start").click();
  await expect(host.locator(".ao-hand .ao-card").first()).toBeVisible({ timeout: 10_000 });
  await expect(guest.locator(".ao-hand .ao-card").first()).toBeVisible({ timeout: 10_000 });
};

test("allout auto-take resolves an unanswerable attack without a button", async ({ browser }) => {
  test.setTimeout(240_000);
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const host = await ctxA.newPage();
  const guest = await ctxB.newPage();
  await startAllout(host, guest, { maxRounds: true });

  const pages = [host, guest];
  let autoPage: Page | null = null;

  for (let iter = 0; iter < 400 && !autoPage; iter += 1) {
    for (const p of pages) {
      if (await p.locator('.ao-table[data-auto="take"]').count()) {
        autoPage = p;
        break;
      }
      // if a round ended, advance
      const next = p.locator(".ao-next");
      if (await next.count()) {
        await next.click().catch(() => {});
        continue;
      }
      await step(p).catch(() => {}); // tolerate races; server stays authoritative
    }
    await host.waitForTimeout(150);
  }

  expect(autoPage, "an unanswerable attack should come up within the driven game").not.toBeNull();

  // no dead option: the dock is folded and the status line says why
  await expect(autoPage!.locator(".gf-dock")).toHaveCount(0);
  await expect(autoPage!.locator(".gf-status__title")).toHaveText("막을 카드 없음");
  // hands off: the server takes the cards by itself (state + attack chip clear)
  await expect(autoPage!.locator(".ao-table[data-auto]")).toHaveCount(0, { timeout: 8_000 });
  await expect(autoPage!.locator(".ao-attack")).toHaveCount(0, { timeout: 8_000 });

  await ctxA.close();
  await ctxB.close();
});

test("allout shows the table to both seats and a hand only to its owner", async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chrome", "room budget: one project runs this journey");
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const host = await ctxA.newPage();
  const guest = await ctxB.newPage();
  await startAllout(host, guest);

  const idsOf = (page: Page) =>
    page.locator(".ao-hand .ao-card").evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.card ?? ""));
  const hostIds = await idsOf(host);
  const guestIds = await idsOf(guest);
  expect(hostIds).toHaveLength(7);
  expect(guestIds).toHaveLength(7);
  // SECRET ISOLATION: none of my card ids exists anywhere in the other page
  const leaked = async (page: Page, ids: string[]) =>
    page.evaluate((list) => list.filter((id) => document.querySelector(`[data-card="${id}"]`) != null), ids);
  expect(await leaked(guest, hostIds)).toEqual([]);
  expect(await leaked(host, guestIds)).toEqual([]);

  // the table is public: same top card, the current colour always carries its
  // NAME (never colour alone), and the other seat is only a card count
  const top = await host.locator(".ao-top").getAttribute("data-card");
  await expect(guest.locator(".ao-top")).toHaveAttribute("data-card", top!);
  for (const page of [host, guest]) {
    await expect(page.locator(".ao-color")).toContainText(/지금 색 (빨강|노랑|파랑|초록)/);
    await expect(page.locator(".gf-seat.is-turn")).toHaveCount(1);
    await expect(page.locator(".gf-seat.is-me")).toHaveCount(1);
    await expect(page.locator(".gf-seat:not(.is-me)")).toContainText("7장");
  }

  // exactly one seat has the turn and therefore the dock; the other only watches
  const hostTurn = await host.locator(".ao-play").count();
  const guestTurn = await guest.locator(".ao-play").count();
  expect(hostTurn + guestTurn).toBe(1);
  const active = hostTurn ? host : guest;
  const waiting = hostTurn ? guest : host;
  await expect(waiting.locator(".gf-dock")).toHaveCount(0);
  await expect(waiting.locator(".ao-hand button.ao-card")).toHaveCount(0); // not pressable off-turn

  // my turn: an unplayable card is dimmed (still readable) and a tap says why
  const dim = active.locator(".ao-hand button.ao-card.is-dim");
  if ((await dim.count()) > 0) {
    await dim.first().click({ force: true });
    await expect(dim.first()).toHaveAttribute("aria-pressed", "false");
    await expect(active.locator(".gf-status__detail")).toContainText("만 가능");
  }
  // hand cards never show less than 44px each
  const lefts = await active.locator(".ao-hand .ao-card").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().left));
  for (let i = 1; i < lefts.length; i += 1) expect(lefts[i]! - lefts[i - 1]!).toBeGreaterThanOrEqual(43.5);

  await ctxA.close();
  await ctxB.close();
});

test("allout end-game vote is a non-blocking chip and a majority ends to lobby", async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chrome", "room budget: one project runs this journey");
  test.setTimeout(120_000);
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const host = await ctxA.newPage();
  const guest = await ctxB.newPage();
  await startAllout(host, guest);

  await expect(host.locator(".gf-vote")).toHaveCount(0);
  await host.locator('.gf-top [aria-haspopup="menu"]').click();
  await host.locator('[role="menuitem"][data-item="endVote"]').click();

  // the frame's chip, not a modal — the table stays usable while it is open
  await expect(host.locator(".gf-vote")).toBeVisible();
  await expect(guest.locator(".gf-vote")).toBeVisible({ timeout: 10_000 });
  await expect(host.locator(".ui-scrim")).toHaveCount(0);
  await expect(guest.locator(".ui-scrim")).toHaveCount(0);
  await expect(host.locator(".gf-vote__tally")).toHaveText("끝내기 투표 · 찬성 1/2 · 과반 2");
  await expect(host.locator(".gf-vote .ui-btn")).toHaveCount(0); // proposer already voted
  await expect(guest.locator(".gf-vote .ui-btn")).toHaveCount(2);

  // NON-BLOCKING: the turn holder can still draw while the vote is open — the
  // drawn card lands in their hand, a real server round-trip past the chip
  const pages = [host, guest];
  let turnIdx = -1;
  for (let tries = 0; tries < 40 && turnIdx < 0; tries += 1) {
    for (let i = 0; i < pages.length; i += 1) {
      if (await pages[i]!.locator(".ao-draw").isVisible().catch(() => false)) turnIdx = i;
    }
    if (turnIdx < 0) await host.waitForTimeout(250);
  }
  expect(turnIdx, "one seat must hold the turn").toBeGreaterThanOrEqual(0);
  const actor = pages[turnIdx]!;
  const handBefore = await actor.locator(".ao-hand .ao-card").count();
  await actor.locator(".ao-draw").click({ timeout: 5_000 });
  await expect(actor.locator(".ao-hand .ao-card")).toHaveCount(handBefore + 1, { timeout: 10_000 });
  await expect(actor.locator(".gf-vote")).toBeVisible(); // the vote survived the draw

  // majority (2/2) before any round was scored: back to the lobby — and both
  // are told why (never a silent jump)
  await guest.locator(".gf-vote__yes").click();
  await expect(host.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  await expect(guest.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  await expect(host.locator(".ui-toast")).toHaveText("투표로 게임 종료");
  await expect(guest.locator(".ui-toast")).toHaveText("투표로 게임 종료");

  await ctxA.close();
  await ctxB.close();
});

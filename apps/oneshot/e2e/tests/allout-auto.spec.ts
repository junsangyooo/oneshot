import { expect, test } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";
import { closeAll, expectWatching, joinAsSpectator, openGameMenu, openSeats, pickGame, toast } from "./helpers/room";

/* ALL OUT on the game frame. Drives a real 2-player game with attack-hungry
   bots until one player is attacked while holding no response card, then
   verifies that only [받기] is live (no card raised, 내기 locked), that
   nothing moves on by itself, and that the press takes the cards. Also: the
   end vote is the frame's non-blocking chip, and a hand never leaks to the
   other seat. */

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

  const playable = page.locator(".ao-hand button.ao-card.is-up");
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

const startAllout = async (browser: Browser, { maxRounds = false } = {}) => {
  const seats = await openSeats(browser, ["민수", "지영"]);
  const [host, guest] = seats.pages as [Page, Page];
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
  return { ...seats, host, guest };
};

test("allout: an unanswerable attack leaves only [받기], and nothing moves on by itself", async ({ browser }) => {
  test.setTimeout(240_000);
  const { contexts, host, guest } = await startAllout(browser, { maxRounds: true });

  const pages = [host, guest];
  let autoPage: Page | null = null;

  for (let iter = 0; iter < 400 && !autoPage; iter += 1) {
    for (const p of pages) {
      if (await p.locator('.ao-table[data-only="take"]').count()) {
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

  const page = autoPage!;
  const pending = Number(await page.locator(".ao-table").getAttribute("data-attack"));
  expect(pending).toBeGreaterThan(0);
  // only one move: [n장 받기] is the primary button, 내기 is locked, no card is raised
  const take = page.locator(".ao-draw");
  await expect(take).toBeEnabled();
  await expect(take).toHaveClass(/ui-btn--primary/);
  await expect(take).toHaveText(`${pending}장 받기`);
  await expect(page.locator(".ao-play")).toBeDisabled();
  await expect(page.locator(".ao-hand .ao-card.is-up")).toHaveCount(0);
  await expect(page.locator(".gf-status__title")).toHaveText(`막을 카드 없음 · ${pending}장 받기`);
  // nothing moves on by itself (the old auto-take fired after 2.3 s)
  const before = await page.locator(".ao-hand .ao-card").count();
  await page.waitForTimeout(4_000);
  await expect(page.locator('.ao-table[data-only="take"]')).toHaveCount(1);
  await expect(page.locator(".ao-hand .ao-card")).toHaveCount(before);
  // the press takes them all and hands the turn on
  await take.click();
  await expect(page.locator(".ao-attack")).toHaveCount(0, { timeout: 8_000 });
  // (a short deck can give fewer than the stack)
  await expect.poll(() => page.locator(".ao-hand .ao-card").count(), { timeout: 8_000 }).toBeGreaterThan(before);
  await expect(page.locator(".gf-dock")).toHaveCount(0);

  await closeAll(contexts);
});

test("allout shows the table to both seats and a hand only to its owner", async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chrome", "room budget: one project runs this journey");
  const { contexts, host, guest } = await startAllout(browser);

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

  // the table is public: same top card, always in one of the four colours (a
  // colour-changing card wears the named one) and named in its label; no colour
  // caption under the table; the deck shows its count above the pile
  const top = await host.locator(".ao-top").getAttribute("data-card");
  await expect(guest.locator(".ao-top")).toHaveAttribute("data-card", top!);
  for (const page of [host, guest]) {
    await expect(page.locator(".ao-top")).toHaveAttribute("data-color", /^(red|yellow|blue|green)$/);
    await expect(page.locator(".ao-top")).toHaveAttribute("aria-label", /^(빨강|노랑|파랑|초록) /);
    await expect(page.locator(".ao-color")).toHaveCount(0);
    await expect(page.locator(".ao-deck__n")).toHaveText(/^\d+$/);
    // a phone shows the opponent as one line (me left out — my hand is below);
    // wider screens show both seats
    if ((await page.locator(".gf-players--line").count()) > 0) {
      await expect(page.locator(".gf-seat.is-me")).toHaveCount(0);
      await expect(page.locator(".gf-players--line .gf-seat")).toHaveCount(1);
    } else {
      await expect(page.locator(".gf-seat.is-turn")).toHaveCount(1);
      await expect(page.locator(".gf-seat.is-me")).toHaveCount(1);
    }
    // the hand count: words on a phone's line, a little card around the table
    const ring = page.locator(".ao-seat:has(.gf-seat:not(.is-me)) .ao-seatcards");
    if ((await ring.count()) > 0) {
      await expect(ring).toHaveAttribute("aria-label", "7장");
      await expect(ring).toHaveText("7");
      await expect(page.locator(".ao-seat .gf-seat__sub")).toHaveCount(0); // no "다음 · 7장"
    } else await expect(page.locator(".gf-seat:not(.is-me)")).toContainText("7장");
  }

  // exactly one seat has the turn and therefore the dock; the other only watches
  const hostTurn = await host.locator(".ao-play").count();
  const guestTurn = await guest.locator(".ao-play").count();
  expect(hostTurn + guestTurn).toBe(1);
  const active = hostTurn ? host : guest;
  const waiting = hostTurn ? guest : host;
  await expect(waiting.locator(".gf-dock")).toHaveCount(0);
  await expect(waiting.locator(".ao-hand button.ao-card")).toHaveCount(0); // not pressable off-turn

  // the table says whose turn it is: no status line, the clock sits by the pile
  for (const p of [active, waiting]) {
    await expect(p.locator(".gf-status")).toHaveCount(0);
    await expect(p.locator(".ao-chips .gf-timer")).toBeVisible();
  }

  // my turn: a card that cannot go down stays low and a tap says why
  const low = active.locator(".ao-hand button.ao-card:not(.is-up)");
  if ((await low.count()) > 0) {
    await low.first().click({ force: true });
    await expect(low.first()).toHaveAttribute("aria-pressed", "false");
    await expect(toast(active)).toContainText("만 가능");
  }
  // hand cards never show less than 44px each
  const lefts = await active.locator(".ao-hand .ao-card").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().left));
  for (let i = 1; i < lefts.length; i += 1) expect(lefts[i]! - lefts[i - 1]!).toBeGreaterThanOrEqual(43.5);

  await closeAll(contexts);
});

test("allout end-game vote is a non-blocking chip and a majority ends to lobby", async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chrome", "room budget: one project runs this journey");
  test.setTimeout(120_000);
  const { contexts, host, guest } = await startAllout(browser);

  await expect(host.locator(".gf-vote")).toHaveCount(0);
  await openGameMenu(host);
  await host.locator('[role="menuitem"][data-item="endVote"]').click();

  // the frame's chip, not a modal — the table stays usable while it is open
  await expect(host.locator(".gf-vote")).toBeVisible();
  await expect(guest.locator(".gf-vote")).toBeVisible({ timeout: 10_000 });
  await expect(host.locator(".ui-scrim")).toHaveCount(0);
  await expect(guest.locator(".ui-scrim")).toHaveCount(0);
  // one box per connected seat, like a surrender vote: 1 yes, 1 waiting
  await expect(host.locator(".gf-vote__tally")).toHaveAttribute("aria-label", "끝내기 투표 · 찬성 1 · 반대 0 · 접속 2 · 과반 2");
  await expect(host.locator('.gf-vote__box[data-v="yes"]')).toHaveCount(1);
  await expect(host.locator('.gf-vote__box[data-v="wait"]')).toHaveCount(1);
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

  await closeAll(contexts);
});

test("allout: a late joiner watches the table and sees no hand", async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chrome", "room budget: one project runs this journey");
  const { contexts, host, guest, code } = await startAllout(browser);
  const idsOf = (page: Page) =>
    page.locator(".ao-hand .ao-card").evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.card ?? ""));
  const handIds = [...(await idsOf(host)), ...(await idsOf(guest))];
  expect(handIds).toHaveLength(14);

  const { context, page: watcher, problems } = await joinAsSpectator(browser, code);
  contexts.push(context);
  await expectWatching(watcher, problems);
  // the table is public: the same top card, the named colour, both seats as card counts
  const top = await host.locator(".ao-top").getAttribute("data-card");
  await expect(watcher.locator(".ao-top")).toHaveAttribute("data-card", top!);
  await expect(watcher.locator(".ao-top")).toHaveAttribute("data-color", /^(red|yellow|blue|green)$/);
  await expect(watcher.locator(".gf-seat")).toHaveCount(2);
  await expect(watcher.locator(".gf-seat.is-turn")).toHaveCount(1);
  const counts = watcher.locator(".ao-seatcards");
  if ((await counts.count()) > 0) for (const c of await counts.all()) await expect(c).toHaveAttribute("aria-label", "7장");
  else for (const seat of await watcher.locator(".gf-seat").all()) await expect(seat).toContainText("7장");
  // SECRET ISOLATION: no hand, and none of the players' card ids anywhere in the page
  await expect(watcher.locator(".ao-hand .ao-card")).toHaveCount(0);
  const leaked = await watcher.evaluate(
    (list) => list.filter((id) => document.querySelector(`[data-card="${id}"]`) != null),
    handIds,
  );
  expect(leaked).toEqual([]);
  expect(problems).toEqual([]);

  await closeAll(contexts);
});

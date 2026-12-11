import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

/* Card UX of the two hand games on the game frame: turn gating (off-turn a
   hand is not pressable and there is no dock), readable faces (one value per
   card, skill cards carry their name, the current colour is named), and both
   themes. Requires dev servers (client :5173 + server :2567). */

const nicknameInput = (page: Page) => page.getByLabel("닉네임", { exact: true });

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

test.describe("allout card UX", () => {
  test("turn gating, card faces, named colour, both themes", async ({ browser }) => {
    test.setTimeout(120_000);
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const host = await ctxA.newPage();
    const guest = await ctxB.newPage();

    const code = await createRoom(host, "민수");
    await joinRoom(guest, code, "지영");
    await pickGame(host, "올아웃");
    await host.locator(".lobby-start").click();
    await expect(host.locator(".scr--allout .gf-setup--host")).toBeVisible({ timeout: 10_000 });
    await host.locator(".ao-start").click();

    await expect(host.locator(".ao-hand .ao-card").first()).toBeVisible({ timeout: 10_000 });
    await expect(guest.locator(".ao-hand .ao-card").first()).toBeVisible({ timeout: 10_000 });

    // the current colour is a chip with its NAME on both screens
    for (const page of [host, guest]) {
      await expect(page.locator(".ao-color")).toContainText(/지금 색 (빨강|노랑|파랑|초록)/);
    }

    // exactly one of the two has the turn (= the dock)
    const hostTurn = await host.locator(".ao-play").count();
    const guestTurn = await guest.locator(".ao-play").count();
    expect(hostTurn + guestTurn).toBe(1);
    const active = hostTurn ? host : guest;
    const waiting = hostTurn ? guest : host;

    // (1) NOT my turn → the hand is readable but not pressable, and no dock
    expect(await waiting.locator(".ao-hand .ao-card").count()).toBeGreaterThan(0);
    await expect(waiting.locator(".ao-hand button.ao-card")).toHaveCount(0);
    await expect(waiting.locator(".ao-hand .ao-card.is-dim")).toHaveCount(0);
    await expect(waiting.locator(".gf-dock")).toHaveCount(0);

    // (2) my turn → play is locked until a card is picked; draw is always there
    await expect(active.locator(".ao-play")).toBeDisabled();
    await expect(active.locator(".ao-draw")).toBeEnabled();
    const playable = active.locator(".ao-hand button.ao-card:not(.is-dim)");
    if ((await playable.count()) > 0) {
      // Pin the card by id: once it is picked, same-number cards that were dim
      // become playable companions, so "the first playable card" may now be a
      // different (unpicked) one further left in the hand.
      const cardId = await playable.first().getAttribute("data-card");
      const picked = active.locator(`.ao-hand .ao-card[data-card="${cardId}"]`);
      await picked.click();
      await expect(picked).toHaveClass(/is-sel/);
      await expect(picked).toHaveAttribute("aria-pressed", "true");
      await expect(active.locator(".ao-play")).toBeEnabled();
    }

    // (3) faces: every card says ONE thing — a number / +n, or a pictogram with its name
    const faces = await active.locator(".ao-hand .ao-card").evaluateAll((els) =>
      els.map((el) => ({
        value: el.querySelectorAll(".ao-card__v").length,
        skill: el.querySelectorAll(".ao-pic").length,
        name: el.querySelector(".ao-card__k")?.textContent ?? "",
      })),
    );
    for (const face of faces) {
      expect(face.value + face.skill).toBe(1);
      if (face.skill) expect(face.name).toMatch(/실드|리플렉트|익스체인지|리버스|색변환/);
    }

    // (4) the other theme keeps everything visible
    const other = (await active.evaluate(() => document.documentElement.dataset.theme)) === "pop" ? "arcade" : "pop";
    await active.evaluate((theme) => document.documentElement.setAttribute("data-theme", theme), other);
    await expect(active.locator(".ao-color")).toBeVisible();
    await expect(active.locator(".ao-hand .ao-card").first()).toBeVisible();
    await expect(active.locator(".ao-play")).toBeVisible();

    await ctxA.close();
    await ctxB.close();
  });
});

test.describe("upstage card UX", () => {
  test("turn gating, stacks, legality-gated play button", async ({ browser }) => {
    test.setTimeout(120_000);
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const ctxC = await browser.newContext();
    const host = await ctxA.newPage();
    const guest = await ctxB.newPage();
    const guest2 = await ctxC.newPage();

    const code = await createRoom(host, "민수");
    await joinRoom(guest, code, "지영");
    await joinRoom(guest2, code, "철수"); // upstage needs 3+ players

    await pickGame(host, "업스테이지");
    await expect(host.locator(".lobby-start")).toBeEnabled({ timeout: 10_000 });
    await host.locator(".lobby-start").click();
    await expect(host.locator(".scr--upstage .gf-setup--host")).toBeVisible({ timeout: 10_000 });
    await host.locator(".up-start").click();

    // draw phase → host advances
    await expect(host.getByRole("button", { name: "이 순서로 시작" })).toBeVisible({ timeout: 10_000 });
    await host.getByRole("button", { name: "이 순서로 시작" }).click();

    const pages = [host, guest, guest2];
    for (const p of pages) {
      await expect(p.locator(".up-hand .up-stack").first()).toBeVisible({ timeout: 10_000 });
    }

    const turnFlags = await Promise.all(pages.map((p) => p.locator(".up-play").count()));
    expect(turnFlags.reduce((a, b) => a + b, 0)).toBe(1);
    const active = pages[turnFlags.findIndex((f) => f > 0)]!;
    const waiters = pages.filter((_, i) => turnFlags[i] === 0);

    // (1) NOT my turn → stacks are readable but not pressable, and no dock
    for (const waiting of waiters) {
      expect(await waiting.locator(".up-hand .up-stack").count()).toBeGreaterThan(0);
      await expect(waiting.locator(".up-hand button.up-stack")).toHaveCount(0);
      await expect(waiting.locator(".gf-dock")).toHaveCount(0);
    }
    const waiting = waiters[0]!;

    // (2) my turn, leading → nothing is dimmed; play is locked until a pick
    await expect(active.locator(".up-hand .up-stack.is-dim")).toHaveCount(0);
    await expect(active.locator(".up-play")).toBeDisabled();
    // one stack per number, each ≥ 44px, the count badge matches the stack
    const stacks = await active.locator(".up-hand .up-stack").evaluateAll((els) =>
      els.map((el) => ({
        key: (el as HTMLElement).dataset.stack,
        count: Number((el as HTMLElement).dataset.count),
        badge: el.querySelector(".up-stack__n")?.textContent ?? "",
        w: el.getBoundingClientRect().width,
        h: el.getBoundingClientRect().height,
      })),
    );
    expect(new Set(stacks.map((s) => s.key)).size).toBe(stacks.length);
    for (const s of stacks) {
      expect(s.w).toBeGreaterThanOrEqual(44);
      expect(s.h).toBeGreaterThanOrEqual(44);
      expect(s.badge).toBe(s.count > 1 ? `×${s.count}` : "");
    }
    await active.locator(".up-hand button.up-stack:not(.up-stack--star)").last().click();
    await expect(active.locator(".up-play")).toBeEnabled();

    // (3) play a card; a follower sees the one counter-intuitive hint
    await active.locator(".up-play").click();
    await expect(waiting.locator(".up-pile__cards .up-card").first()).toBeVisible({ timeout: 10_000 });
    await expect(waiting.getByText("낮은 숫자가 강해요")).toBeVisible();

    const other = (await active.evaluate(() => document.documentElement.dataset.theme)) === "pop" ? "arcade" : "pop";
    await active.evaluate((theme) => document.documentElement.setAttribute("data-theme", theme), other);
    await expect(active.locator(".up-hand .up-stack").first()).toBeVisible();

    await ctxA.close();
    await ctxB.close();
    await ctxC.close();
  });
});

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { closeAll, openSeats, pickGame } from "./helpers/room";

/* Card UX of the two hand games on the game frame: turn gating (off-turn a
   hand is not pressable and there is no dock), readable faces (one value per
   card, skill cards are a pictogram with no text, the top card always wears a
   colour), and both themes. Requires dev servers (client :5173 + server :2567). */

test.describe("allout card UX", () => {
  test("turn gating, card faces, named colour, both themes", async ({ browser }) => {
    test.setTimeout(120_000);
    const { contexts, pages } = await openSeats(browser, ["민수", "지영"]);
    const [host, guest] = pages as [Page, Page];
    await pickGame(host, "올아웃");
    await host.locator(".lobby-start").click();
    await expect(host.locator(".scr--allout .gf-setup--host")).toBeVisible({ timeout: 10_000 });
    await host.locator(".ao-start").click();

    await expect(host.locator(".ao-hand .ao-card").first()).toBeVisible({ timeout: 10_000 });
    await expect(guest.locator(".ao-hand .ao-card").first()).toBeVisible({ timeout: 10_000 });

    // the current colour is the top card itself (no caption under the table)
    for (const page of [host, guest]) {
      await expect(page.locator(".ao-top")).toHaveAttribute("data-color", /^(red|yellow|blue|green)$/);
      await expect(page.locator(".ao-color")).toHaveCount(0);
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
    await expect(waiting.locator(".ao-hand .ao-card.is-up")).toHaveCount(0);
    await expect(waiting.locator(".gf-dock")).toHaveCount(0);

    // (2) my turn → play is locked until a card is picked; draw is always there
    await expect(active.locator(".ao-play")).toBeDisabled();
    await expect(active.locator(".ao-draw")).toBeEnabled();
    // what can go down now is raised above the rest, and never covered by the next card
    // (measured once the cards have stopped sliding)
    await active.waitForTimeout(400);
    const playable = active.locator(".ao-hand button.ao-card.is-up");
    const lowered = active.locator(".ao-hand button.ao-card:not(.is-up)");
    if ((await playable.count()) > 0 && (await lowered.count()) > 0) {
      const upTop = (await playable.first().boundingBox())!.y;
      const downTop = (await lowered.first().boundingBox())!.y;
      expect(downTop - upTop).toBeGreaterThan(6);
    }
    const uncovered = await active.locator(".ao-hand .ao-card").evaluateAll((els) =>
      els.slice(0, -1).filter((el, i) => el.classList.contains("is-up") && els[i + 1]!.getBoundingClientRect().left < el.getBoundingClientRect().right).length,
    );
    expect(uncovered).toBe(0);
    if ((await playable.count()) > 0) {
      // Pin the card by id: once it is picked, the raised set becomes it and
      // what can join it, so "the first raised card" may now be another one.
      const cardId = await playable.first().getAttribute("data-card");
      const picked = active.locator(`.ao-hand .ao-card[data-card="${cardId}"]`);
      await picked.click();
      await expect(picked).toHaveClass(/is-sel/);
      await expect(picked).toHaveClass(/is-up/);
      await expect(picked).toHaveAttribute("aria-pressed", "true");
      await expect(active.locator(".ao-play")).toBeEnabled();
    }
    // a carousel: the row itself swipes sideways
    await expect(active.locator(".ao-hand")).toHaveCSS("overflow-x", "auto");

    // (3) faces: every card says ONE thing — a number / +n, or a pictogram with
    // no text on it (the name is in the label)
    const faces = await active.locator(".ao-hand .ao-card").evaluateAll((els) =>
      els.map((el) => ({
        value: el.querySelectorAll(".ao-card__v").length,
        skill: el.querySelectorAll(".ao-pic").length,
        text: el.textContent ?? "",
        name: el.getAttribute("aria-label") ?? "",
      })),
    );
    for (const face of faces) {
      expect(face.value + face.skill).toBe(1);
      if (face.skill) {
        expect(face.text).toBe("");
        expect(face.name).toMatch(/실드|리플렉트|익스체인지|리버스|색변환/);
      }
    }

    // (4) the other theme keeps everything visible
    const other = (await active.evaluate(() => document.documentElement.dataset.theme)) === "pop" ? "arcade" : "pop";
    await active.evaluate((theme) => document.documentElement.setAttribute("data-theme", theme), other);
    await expect(active.locator(".ao-top")).toBeVisible();
    await expect(active.locator(".ao-deck__n")).toBeVisible();
    await expect(active.locator(".ao-hand .ao-card").first()).toBeVisible();
    await expect(active.locator(".ao-play")).toBeVisible();

    await closeAll(contexts);
  });
});

test.describe("upstage card UX", () => {
  test("turn gating, stacks, legality-gated play button", async ({ browser }) => {
    test.setTimeout(120_000);
    // upstage needs 3+ players
    const { contexts, pages } = await openSeats(browser, ["민수", "지영", "철수"]);
    const [host, guest, guest2] = pages as [Page, Page, Page];

    await pickGame(host, "업스테이지");
    await expect(host.locator(".lobby-start")).toBeEnabled({ timeout: 10_000 });
    await host.locator(".lobby-start").click();
    await expect(host.locator(".scr--upstage .gf-setup--host")).toBeVisible({ timeout: 10_000 });
    await host.locator(".up-start").click();

    // draw phase → host advances
    await expect(host.getByRole("button", { name: "이 순서로 시작" })).toBeVisible({ timeout: 10_000 });
    await host.getByRole("button", { name: "이 순서로 시작" }).click();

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
    await expect(waiting.getByText("낮은 숫자가 강함")).toBeVisible();

    const other = (await active.evaluate(() => document.documentElement.dataset.theme)) === "pop" ? "arcade" : "pop";
    await active.evaluate((theme) => document.documentElement.setAttribute("data-theme", theme), other);
    await expect(active.locator(".up-hand .up-stack").first()).toBeVisible();

    await closeAll(contexts);
  });
});

import { expect, test } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";

/* 왕게임 (King Game) on the game frame — locks in the core journey: only the king
   ever sees the mission blanks (secret isolation), subjects hold covered number
   cards nobody else can read, tap / keyboard / drag fill a blank (Escape and a
   miss put the card back), the 3 s reveal hold shows numbers but no names or
   highlights, the crown marks the king only (the host keeps the flag), spicy
   mode puts 19+ in the top bar, and the host can skip a king who dropped.
   Requires the dev servers to be running (E2E_BASE_URL picks the client).
   Runs on desktop-chrome only to stay inside the 30-rooms/min budget. */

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

const gameContext = async (browser: Browser) => {
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => localStorage.setItem("oneshot.fullscreen", "off"));
  return ctx;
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

// Seat three players, pick 왕게임, start it in the given mode, and work out who the
// king is (the deal is random, so every test must discover the role at runtime).
const startKingGame = async (browser: Browser, mode = "순한맛") => {
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  for (let i = 0; i < 3; i += 1) {
    const ctx = await gameContext(browser);
    contexts.push(ctx);
    pages.push(await ctx.newPage());
  }
  const [host, guest1, guest2] = pages as [Page, Page, Page];
  const code = await createRoom(host, "호스트");
  await joinRoom(guest1, code, "지영");
  await joinRoom(guest2, code, "민수");

  await pickGame(host, "왕게임");
  await host.locator(".lobby-start").click();

  // setup is host-only: guests read the rules preview and never see the mode cards
  await expect(host.locator(".scr--king .gf-setup--host")).toBeVisible({ timeout: 10_000 });
  for (const guest of [guest1, guest2]) {
    await expect(guest.locator(".scr--king .gf-setup--guest")).toBeVisible({ timeout: 10_000 });
    await expect(guest.locator(".gf-choice")).toHaveCount(0);
  }

  // no hardcoded default: start is locked until a mode is picked
  await expect(host.locator(".gf-choice.is-on")).toHaveCount(0);
  await expect(host.locator(".kg-start")).toBeDisabled();
  await host.locator(".gf-choice", { hasText: mode }).click();
  await expect(host.locator(".gf-choice.is-on")).toHaveCount(1);
  await host.locator(".kg-start").click();

  const { king, subjects } = await findKing(pages);
  return { contexts, pages, host, king, subjects };
};

const findKing = async (pages: Page[]) => {
  for (const page of pages) {
    await expect(page.locator(".king-composer, .sc-card.is-covered").first()).toBeVisible({ timeout: 10_000 });
  }
  const composers = await Promise.all(pages.map((page) => page.locator(".king-composer").count()));
  expect(composers.reduce((a, b) => a + b, 0), "exactly one seat is the king").toBe(1);
  const kingIndex = composers.findIndex((count) => count > 0);
  return { king: pages[kingIndex]!, subjects: pages.filter((_, i) => i !== kingIndex) };
};

/* a target's number on its seat ("2번"; the wide rail's "2번째" order label is not one) */
const numberBadge = /[0-9]번(?!째)/;

/* A mission may name the same person twice ("{A} … {A}"), which draws that
   blank twice — so blanks are counted by their distinct `data-slot`. */
const blankCount = async (king: Page): Promise<number> =>
  new Set(await king.locator(".king-slot").evaluateAll((els) => els.map((el) => el.getAttribute("data-slot")))).size;
const filledCount = async (king: Page): Promise<number> =>
  new Set(
    await king.locator(".king-slot.is-filled").evaluateAll((els) => els.map((el) => el.getAttribute("data-slot"))),
  ).size;

const fillBlanks = async (king: Page): Promise<number> => {
  const slots = await blankCount(king);
  for (let i = 0; i < slots; i += 1) {
    await expect(king.locator(".kg-reveal")).toBeDisabled(); // never enabled before every blank is filled
    await king.locator(".king-num:not(.is-used)").first().click();
    await expect.poll(() => filledCount(king)).toBe(i + 1);
  }
  return slots;
};

test.describe("왕게임", () => {
  test("only the king sees the blanks; subjects hold distinct covered numbers", async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chrome", "room budget: one project runs the suite");
    const { contexts, pages, king, subjects } = await startKingGame(browser);

    // the crown marks the king and nobody else; the host keeps a flag, not a crown
    for (const page of pages) {
      await expect(page.locator(".gf-seat__pin--crown")).toHaveCount(1);
      await expect(page.locator(".gf-seat.is-turn .gf-seat__pin--crown")).toHaveCount(1);
      await expect(page.locator(".gf-top__round")).toHaveText("턴 1");
      await expect(page.locator(".gf-top .ui-chip--adult")).toHaveCount(0); // 순한맛: no 19+
    }
    // a covered card says it opens (a blank card back read as "nothing to do")
    for (const subject of subjects) await expect(subject.locator(".sc-card.is-covered")).toHaveText("탭해서 보기");
    const hostIsKing = king === pages[0];
    await expect(pages[1]!.locator(".gf-seat__pin--flag")).toHaveCount(hostIsKing ? 0 : 1);

    // the king never holds a number card, subjects never see the blanks or the number cards
    await expect(king.locator(".sc-card--bar")).toHaveText("나는 왕");
    await expect(king.locator(".sc-card.is-covered")).toHaveCount(0);
    await expect(king.locator(".gf-status__title")).toHaveText("내가 왕 · 빈칸에 번호 넣기");
    for (const subject of subjects) {
      await expect(subject.locator(".king-composer")).toHaveCount(0);
      await expect(subject.locator(".king-num")).toHaveCount(0);
      await expect(subject.locator(".king-slot")).toHaveCount(0);
      await expect(subject.locator(".gf-dock")).toHaveCount(0);
      // covered: the number is a card back and is not in the DOM at all
      await expect(subject.locator(".sc-card.is-covered")).toHaveCount(1);
      await expect(subject.locator(".sc-card__value")).toHaveCount(0);
      await expect(subject.getByText(/^[0-9]+번$/)).toHaveCount(0);
    }

    // subjects were dealt DIFFERENT numbers out of {1번, 2번}; opening one card
    // shows it on that screen only
    const numbers: string[] = [];
    for (const subject of subjects) {
      await subject.locator(".sc-card").click();
      numbers.push((await subject.locator(".sc-card__value").innerText()).trim());
    }
    for (const n of numbers) expect(n).toMatch(/^[12]번$/);
    expect(new Set(numbers).size, "subject numbers are unique").toBe(2);
    await expect(subjects[0]!.getByText(numbers[1]!, { exact: true })).toHaveCount(0);
    await expect(subjects[1]!.getByText(numbers[0]!, { exact: true })).toHaveCount(0);
    await expect(king.getByText(/^[12]번$/)).toHaveCount(0);

    // both roles' subject cards are the same card: class list and size
    const shapes = await Promise.all(
      subjects.map((subject) =>
        subject.locator(".sc-card").evaluate((el) => {
          const box = el.getBoundingClientRect();
          return `${[...el.classList].sort().join(" ")} ${Math.round(box.width)}x${Math.round(box.height)}`;
        }),
      ),
    );
    expect(new Set(shapes).size).toBe(1);

    // a 3-player deal exposes exactly the two subject numbers to the king
    await expect(king.locator(".king-num")).toHaveCount(2);

    for (const ctx of contexts) await ctx.close();
  });

  test("tap-assign fills the mission, the reveal holds names for 3 s, next turn re-deals, host skips a dropped king", async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chrome", "room budget: one project runs the suite");
    test.setTimeout(60_000);
    const { contexts, pages, host, king } = await startKingGame(browser);

    // the rolled mission decides its own blank count (1 or 2) — fill them all by tap
    const total = await blankCount(king);
    expect(total).toBeGreaterThanOrEqual(1);
    expect(total).toBeLessThanOrEqual(2);
    // the locked button's reason is on the status line, with the progress chip
    await expect(king.locator(".gf-status__detail")).toHaveText(`빈칸 0/${total}`);
    await expect(king.locator(".gf-progress")).toHaveText(`0/${total}`);
    const slots = await fillBlanks(king);
    await expect(king.locator(".gf-status__detail")).toHaveCount(0);
    await expect(king.locator(".kg-reveal")).toBeEnabled();
    await king.locator(".kg-reveal").click();

    // reveal hold: mission + numbers on every seat, but no names, no seat badges, no highlighted card
    for (const page of pages) {
      await expect(page.locator('.kg-card[data-state="hold"]')).toBeVisible({ timeout: 5_000 });
      await expect(page.locator(".kg-who")).toHaveCount(0);
      await expect(page.locator(".gf-players .gf-seat", { hasText: numberBadge })).toHaveCount(0);
      await expect(page.locator(".sc-card.is-pinned")).toHaveCount(0);
      await expect(page.locator(".gf-status__title")).toContainText("누구?");
      await expect(page.locator(".gf-dock")).toHaveCount(0);
    }

    // after the hold the same reveal lands on every seat, now with the names
    const missions: string[] = [];
    for (const page of pages) {
      await expect(page.locator('.kg-card[data-state="revealed"]')).toBeVisible({ timeout: 10_000 });
      await expect(page.locator(".kg-who__item")).toHaveCount(slots);
      await expect(page.locator(".gf-players .gf-seat", { hasText: numberBadge })).toHaveCount(slots);
      missions.push(await page.locator(".kg-mission").innerText());
      // targets resolve to real seated players, never ghost "—" entries
      expect(await page.locator(".kg-who__name").allInnerTexts()).not.toContain("—");
    }
    expect(new Set(missions).size, "every seat reads the same mission").toBe(1);
    // only the named targets get the highlighted open card
    const pinned = await Promise.all(pages.map((page) => page.locator(".sc-card.is-pinned").count()));
    expect(pinned.reduce((a, b) => a + b, 0)).toBe(slots);

    // the king advances the turn: a fresh deal, exactly one new king
    await king.locator(".kg-next").click();
    for (const page of pages) await expect(page.locator(".gf-top__round")).toHaveText("턴 2", { timeout: 10_000 });
    const second = await findKing(pages);
    for (const subject of second.subjects) await expect(subject.locator(".sc-card.is-covered")).toHaveCount(1);

    // the king drops mid-pick: only the host gets "건너뛰기", and one tap opens the next turn
    if (second.king !== host) {
      const guest = second.subjects.find((page) => page !== host)!;
      await second.king.context().close();
      await expect(host.locator(".kg-skip")).toBeVisible({ timeout: 20_000 });
      await expect(host.locator(".gf-status__title")).toContainText("끊김");
      await expect(guest.locator(".gf-status__title")).toContainText("끊김");
      await expect(guest.locator(".kg-skip")).toHaveCount(0);
      await host.locator(".kg-skip").click();
      await expect(host.locator(".gf-top__round")).toHaveText("턴 3", { timeout: 10_000 });
    }

    for (const ctx of contexts) await ctx.close();
  });

  test("keyboard fills blanks, Escape and a missed drop put the card back, a drag lands, spicy shows 19+", async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chrome", "keyboard is a desktop concern");
    const { contexts, pages, king } = await startKingGame(browser, "매운맛");

    // spicy mode: the 19+ chip sits in every seat's top bar
    for (const page of pages) await expect(page.locator(".gf-top .ui-chip--adult")).toHaveCount(1);

    // (a) focused card + Enter fills the first empty blank (detail-0 click path)
    await king.locator(".king-num").first().focus();
    await king.keyboard.press("Enter");
    await expect(king.locator(".king-slot.is-filled")).toHaveCount(1);
    await expect(king.locator(".king-num.is-used")).toHaveCount(1);

    // a number that is already placed says so instead of doing nothing
    await king.locator(".king-num.is-used").focus();
    await king.keyboard.press("Enter");
    await expect(king.locator(".ui-toast")).toHaveText("이미 넣은 번호");
    await expect(king.locator(".king-slot.is-filled")).toHaveCount(1);

    // (b) a filled blank clears on Enter
    await king.locator(".king-slot.is-filled").focus();
    await king.keyboard.press("Enter");
    await expect(king.locator(".king-slot.is-filled")).toHaveCount(0);
    await expect(king.locator(".king-num.is-used")).toHaveCount(0);

    // ...and an empty blank arms itself on Space, so the next card goes there
    await king.locator(".king-slot").first().focus();
    await king.keyboard.press(" ");
    await expect(king.locator(".king-slot.is-active")).toHaveCount(1);
    await king.locator(".king-num").first().focus();
    await king.keyboard.press("Enter");
    await expect(king.locator(".king-slot.is-filled")).toHaveCount(1);
    await expect(king.locator(".king-slot.is-active")).toHaveCount(0);

    // a refresh mid-pick keeps the blank the king already filled (same deal)
    await king.reload();
    await expect(king.locator(".king-composer")).toBeVisible({ timeout: 10_000 });
    await expect(king.locator(".king-slot.is-filled")).toHaveCount(1);
    await expect(king.locator(".king-num.is-used")).toHaveCount(1);

    // (c) Escape mid-drag removes the ghost and assigns nothing
    const card = king.locator(".king-num:not(.is-used)").first();
    const box = (await card.boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await king.mouse.move(cx, cy);
    await king.mouse.down();
    await king.mouse.move(cx, cy + 90, { steps: 5 });
    await expect(king.locator(".king-drag-ghost")).toBeVisible();
    await expect(king.locator(".king-num.is-dragging")).toHaveCount(1); // the origin keeps a faded trace
    await king.keyboard.press("Escape");
    await expect(king.locator(".king-drag-ghost")).toHaveCount(0);
    await king.mouse.up();
    // the cancelled drag never landed: still exactly the one keyboard-filled blank
    await expect(king.locator(".king-slot.is-filled")).toHaveCount(1);
    await expect(king.locator(".king-num.is-used")).toHaveCount(1);

    // (d) a drop outside every blank flies back to the origin and assigns nothing
    await king.mouse.move(cx, cy);
    await king.mouse.down();
    await king.mouse.move(cx, cy + 90, { steps: 5 });
    await king.mouse.up();
    await expect(king.locator(".king-drag-ghost")).toHaveCount(0);
    await expect(king.locator(".king-slot.is-filled")).toHaveCount(1);
    await expect(king.locator(".king-num.is-dragging")).toHaveCount(0);

    // (e) a drag onto the filled blank replaces its number with the dragged card
    const before = (await king.locator(".king-slot.is-filled").first().innerText()).trim();
    const dragged = (await card.innerText()).trim();
    expect(dragged).not.toBe(before);
    const slotBox = (await king.locator(".king-slot.is-filled").first().boundingBox())!;
    await king.mouse.move(cx, cy);
    await king.mouse.down();
    await king.mouse.move(slotBox.x + slotBox.width / 2, slotBox.y + slotBox.height / 2, { steps: 8 });
    await expect(king.locator(".king-slot.is-hover")).toHaveCount(1);
    await king.mouse.up();
    await expect(king.locator(".king-slot.is-filled").first()).toHaveText(dragged);
    await expect(king.locator(".king-num.is-used")).toHaveCount(1);
    await expect(king.locator(".king-drag-ghost")).toHaveCount(0);

    for (const ctx of contexts) await ctx.close();
  });
});

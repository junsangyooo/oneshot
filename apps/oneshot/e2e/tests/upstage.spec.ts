import { expect, test } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";

/* 업스테이지 (Upstage) on the game frame — locks in the trick-taking core: the
   hand is stacks by number (tap adds one, long-press / Backspace clears), low
   beats high and the server reflects every play/pass, the dealing window looks
   the same for everyone, the penalty tax exchange settles instead of hanging
   the hand, and the end vote is the frame's non-blocking chip.
   Requires the dev servers (client :5173 + server :2567) to be running.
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

// Seat three players and drive 업스테이지 through setup + the draw reveal.
const startUpstage = async (browser: Browser, { penalty }: { penalty: boolean }) => {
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

  await pickGame(host, "업스테이지");
  await host.locator(".lobby-start").click();

  // setup step of the frame: the host gets option rows, guests the status line
  await expect(host.locator(".scr--upstage .gf-setup--host")).toBeVisible({ timeout: 10_000 });
  for (const guest of [guest1, guest2]) {
    await expect(guest.locator(".scr--upstage .gf-status__title")).toHaveText("방장이 설정 중", { timeout: 10_000 });
    await expect(guest.locator(".gf-dock")).toHaveCount(0); // nothing to press for a guest
  }
  if (penalty) {
    const toggle = host.locator('.gf-setrow [role="switch"]');
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
  }
  await host.locator(".up-start").click();

  // hand-1 draw: every seat sees all three flipped cards, then anyone starts
  for (const page of pages) {
    await expect(page.locator(".up-draw__cell")).toHaveCount(3, { timeout: 10_000 });
    await expect(page.locator(".up-draw__cell .up-card")).toHaveCount(3);
    await expect(page.locator(".gf-seat.is-turn")).toHaveCount(0); // nobody's turn yet
  }
  await host.getByRole("button", { name: "이 순서로 시작" }).click();
  return { contexts, pages };
};

// The turn order comes from the random draw, so tests discover whose turn it is:
// only the turn player has the dock's play button.
// `exclude` skips seats that already acted — a just-acted page can keep its dock
// for a beat before the server broadcast lands.
const findTurnPage = async (pages: Page[], exclude: ReadonlySet<number> = new Set()): Promise<number> => {
  for (let tries = 0; tries < 60; tries += 1) {
    for (let i = 0; i < pages.length; i += 1) {
      if (exclude.has(i)) continue;
      if (await pages[i]!.locator(".up-play").isVisible().catch(() => false)) return i;
    }
    await pages[0]!.waitForTimeout(250);
  }
  throw new Error("no seat ever became the turn player");
};

// cards in a page's own hand = the sum of its stacks' counts
const handCount = (page: Page) =>
  page
    .locator(".up-hand .up-stack")
    .evaluateAll((els) => els.reduce((sum, el) => sum + Number((el as HTMLElement).dataset.count ?? 0), 0));
const handCounts = (pages: Page[]) => Promise.all(pages.map(handCount));

const weakestStack = (page: Page) => page.locator(".up-hand button.up-stack:not(.up-stack--star)").last();

const openEndVote = async (page: Page) => {
  await page.locator('.gf-top [aria-haspopup="menu"]').click();
  await page.locator('[role="menuitem"][data-item="endVote"]').click();
};

test.describe("업스테이지", () => {
  test("a full trick: stack taps, low-beats-high play and passes are reflected on every seat", async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chrome", "room budget: one project runs the suite");
    const { contexts, pages } = await startUpstage(browser, { penalty: false });

    // play phase: 3 seats, exactly one lit turn, the whole 80-card deck dealt
    for (const page of pages) {
      await expect(page.locator(".gf-players .gf-seat")).toHaveCount(3, { timeout: 10_000 });
      await expect(page.locator(".gf-seat.is-turn")).toHaveCount(1);
      await expect(page.locator(".gf-seat.is-me")).toHaveCount(1);
      await expect(page.locator(".up-pile__empty")).toBeVisible();
    }
    const before = await handCounts(pages);
    expect(before.reduce((a, b) => a + b, 0), "the full 80-card deck is dealt").toBe(80);

    // SECRET ISOLATION: a seat renders its own hand only — every other seat is a
    // count on the player display, and that count is that seat's real hand size
    for (let i = 0; i < pages.length; i += 1) {
      await expect(pages[i]!.locator(".up-hand")).toHaveCount(1);
      await expect(pages[i]!.locator(".gf-stage .up-card")).toHaveCount(0); // nothing face-up before the lead
      const shown = await pages[i]!
        .locator(".gf-players .gf-seat:not(.is-me)")
        .evaluateAll((els) => els.map((el) => Number(el.textContent?.match(/(\d+)장/)?.[1] ?? -1)).sort());
      expect(shown).toEqual(before.filter((_, j) => j !== i).sort());
    }

    const leadIndex = await findTurnPage(pages);
    const leader = pages[leadIndex]!;
    // only the turn player has a dock; a lead cannot pass, and says so
    for (let i = 0; i < pages.length; i += 1) {
      if (i !== leadIndex) await expect(pages[i]!.locator(".gf-dock")).toHaveCount(0);
    }
    await expect(leader.locator(".up-pass")).toBeDisabled();
    await expect(leader.locator(".up-play")).toBeDisabled();
    await expect(leader.locator(".gf-status__detail")).toHaveText("리드는 패스할 수 없어요");

    // the leader dumps their WEAKEST number (stacks sort strongest-first), so the
    // next seat can surely beat it and the pass below is a real choice.
    // Stack gestures: tap = one more, long-press clears, keyboard mirrors both.
    const stack = weakestStack(leader);
    await stack.click();
    await expect(stack).toHaveAttribute("data-picked", "1");
    const box = (await stack.boundingBox())!;
    await leader.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await leader.mouse.down();
    await expect(stack).toHaveAttribute("data-picked", "0"); // the hold cleared it...
    await leader.mouse.up();
    await leader.waitForTimeout(150);
    await expect(stack).toHaveAttribute("data-picked", "0"); // ...and the release did not re-add
    await stack.focus();
    await leader.keyboard.press("Enter");
    await expect(stack).toHaveAttribute("data-picked", "1");
    await leader.keyboard.press("Backspace");
    await expect(stack).toHaveAttribute("data-picked", "0");
    await leader.keyboard.press("Enter");
    await expect(leader.locator(".up-hand .up-stack.is-sel")).toHaveCount(1);
    await expect(leader.locator(".up-play")).toHaveText("내기 (1장)");
    await leader.locator(".up-play").click();

    // the played card lands on the pile of EVERY seat (server broadcast)...
    for (const page of pages) {
      await expect(page.locator(".up-pile__cards .up-card")).toHaveCount(1, { timeout: 10_000 });
    }
    // ...and really left the leader's hand
    await expect.poll(async () => (await handCounts(pages)).reduce((a, b) => a + b, 0)).toBe(79);
    expect(await handCount(leader)).toBe(before[leadIndex]! - 1);

    // Both followers fold. A weakest-card lead is always beatable (26+ cards
    // can't all be ≥ the table's highest rank), so the server's auto-pass never
    // fires and both passes are real clicked choices.
    const firstIndex = await findTurnPage(pages, new Set([leadIndex]));
    const first = pages[firstIndex]!;
    // follow rule: a stack that is not lower than the table is dimmed, and a tap
    // on it says why instead of picking it
    const dimmed = first.locator(".up-hand button.up-stack.is-dim:not(.up-stack--star)");
    if ((await dimmed.count()) > 0) {
      await dimmed.first().click({ force: true });
      await expect(dimmed.first()).toHaveAttribute("data-picked", "0");
      await expect(first.locator(".gf-status__detail")).toContainText("낮아야 해요");
    }
    await first.locator(".up-pass").click();
    // a pass is server state: the leader's display marks that seat
    await expect(leader.locator(".gf-seat.is-pass")).toHaveCount(1, { timeout: 10_000 });
    const secondIndex = await findTurnPage(pages, new Set([leadIndex, firstIndex]));
    await pages[secondIndex]!.locator(".up-pass").click();

    // everyone passed -> the trick dissolves and the same leader leads again
    for (const page of pages) {
      await expect(page.locator(".up-pile__empty")).toBeVisible({ timeout: 10_000 });
      await expect(page.locator(".gf-seat.is-pass")).toHaveCount(0);
      await expect(page.locator(".gf-seat.is-turn")).toHaveCount(1);
    }
    await expect(leader.locator(".up-play")).toBeVisible({ timeout: 10_000 });

    for (const ctx of contexts) await ctx.close();
  });

  test("the dealing window looks the same for everyone, then the tax exchange settles into play", async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chrome", "room budget: one project runs the suite");
    const { contexts, pages } = await startUpstage(browser, { penalty: true });

    // penalty on: EVERY hand opens with the same "카드 나누는 중" sheet. Only a
    // star-pair holder (at most one seat) gets the two buttons — nobody else can
    // tell from their own screen whether a holder exists.
    for (const page of pages) {
      await expect(page.locator(".up-dealsheet")).toBeVisible({ timeout: 10_000 });
      await expect(page.locator(".gf-status__title")).toHaveText("카드 나누는 중");
      await expect(page.locator(".gf-seat.is-turn, .gf-seat.is-must")).toHaveCount(0);
    }
    const buttons = await Promise.all(pages.map((page) => page.locator(".up-dealsheet button").count()));
    expect(buttons.filter((n) => n > 0).length, "at most one seat holds the declare choice").toBeLessThanOrEqual(1);
    expect(buttons.every((n) => n === 0 || n === 2), "the holder gets exactly two buttons").toBe(true);
    const holder = buttons.findIndex((n) => n === 2);
    if (holder >= 0) await pages[holder]!.getByRole("button", { name: "그냥 진행" }).click();

    // the window always runs its full length, then tax: one receiver owes cards,
    // the others wait on that seat's "해야 함" mark
    const flags = async () =>
      Promise.all(pages.map((page) => page.locator(".up-return").isVisible().catch(() => false)));
    await expect.poll(async () => (await flags()).filter(Boolean).length, { timeout: 15_000 }).toBe(1);
    const receiverFlags = await flags();
    const receiver = pages[receiverFlags.indexOf(true)]!;
    const waiter = pages[receiverFlags.indexOf(false)]!;
    for (const page of pages) {
      await expect(page.locator(".up-dealsheet")).toHaveCount(0);
      await expect(page.locator(".gf-seat.is-turn")).toHaveCount(0);
      await expect(page.locator(".gf-seat.is-must")).toHaveCount(1);
    }
    await expect(waiter.locator(".gf-dock")).toHaveCount(0);

    // 3 players -> the top seat returns exactly 2 cards; fewer keeps the CTA locked
    const returnBtn = receiver.locator(".up-return");
    await expect(receiver.locator(".gf-status__title")).toContainText("(0/2)");
    const stacks = receiver.locator(".up-hand button.up-stack");
    await stacks.nth(0).click();
    await expect(returnBtn).toBeDisabled();
    await expect(receiver.locator(".gf-status__title")).toContainText("(1/2)");
    await stacks.nth(1).click();
    await expect(returnBtn).toBeEnabled();
    await returnBtn.click();

    // the exchange settles: play starts everywhere, no card was lost in transit
    for (const page of pages) {
      await expect(page.locator(".up-pile")).toBeVisible({ timeout: 10_000 });
      await expect(page.locator(".gf-players .gf-seat")).toHaveCount(3);
      await expect(page.locator(".gf-seat.is-turn")).toHaveCount(1);
    }
    const counts = await handCounts(pages);
    expect(counts.reduce((a, b) => a + b, 0), "80 cards survive the tax exchange").toBe(80);

    for (const ctx of contexts) await ctx.close();
  });

  test("a rejected end vote closes everywhere and locks re-proposals with a countdown", async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chrome", "room budget: one project runs the suite");
    const { contexts, pages } = await startUpstage(browser, { penalty: false });
    const [host, guest1, guest2] = pages as [Page, Page, Page];

    await expect(host.locator(".up-pile")).toBeVisible({ timeout: 10_000 });
    await openEndVote(host);

    // the frame's vote chip opens on every seat; the proposer already voted yes
    for (const page of pages) {
      await expect(page.locator(".gf-vote")).toBeVisible({ timeout: 10_000 });
    }
    await expect(host.locator(".gf-vote__voted")).toBeVisible();
    await expect(host.locator(".gf-vote__tally")).toHaveText("끝낼까요? 찬성 1 / 접속 3 · 과반 2");

    // both guests reject -> the vote fails, the chip leaves every seat
    await guest1.locator(".gf-vote__no").click();
    await guest2.locator(".gf-vote__no").click();
    for (const page of pages) {
      await expect(page.locator(".gf-vote")).toHaveCount(0, { timeout: 10_000 });
      // the menu item is locked with a countdown on EVERY seat
      await page.locator('.gf-top [aria-haspopup="menu"]').click();
      const item = page.locator('[role="menuitem"][data-item="endVote"]');
      await expect(item).toBeDisabled();
      await expect(item).toContainText(/\d+초 뒤 다시/);
      await page.keyboard.press("Escape");
      // and the game itself keeps running
      await expect(page.locator(".up-pile")).toBeVisible();
    }

    for (const ctx of contexts) await ctx.close();
  });

  test("the end vote is a non-blocking chip: play continues and a majority ends to lobby", async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chrome", "room budget: one project runs the suite");
    const { contexts, pages } = await startUpstage(browser, { penalty: false });
    const [host, guest1] = pages as [Page, Page];

    await expect(host.locator(".up-pile")).toBeVisible({ timeout: 10_000 });
    await openEndVote(host);

    // a chip in the frame, never a modal — no scrim may cover the table
    for (const page of pages) {
      await expect(page.locator(".gf-vote")).toBeVisible({ timeout: 10_000 });
      await expect(page.locator(".ui-scrim")).toHaveCount(0);
    }
    await expect(host.locator(".gf-vote .ui-btn")).toHaveCount(0); // proposer already voted
    await expect(guest1.locator(".gf-vote .ui-btn")).toHaveCount(2);

    // NON-BLOCKING: the turn player can still lead a card while the vote is open
    const leadIndex = await findTurnPage(pages);
    const leader = pages[leadIndex]!;
    await weakestStack(leader).click();
    await leader.locator(".up-play").click();
    for (const page of pages) {
      await expect(page.locator(".up-pile__cards .up-card")).toHaveCount(1, { timeout: 10_000 });
      await expect(page.locator(".gf-vote")).toBeVisible(); // the vote survived the play
    }

    // one more agree makes the connected majority -> straight back to the lobby
    const agreeSeat = pages.find((_, i) => i !== 0)!;
    await agreeSeat.locator(".gf-vote__yes").click();
    for (const page of pages) {
      await expect(page.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
    }

    for (const ctx of contexts) await ctx.close();
  });

  // Regression: a watcher has no private state, and `mine?.hand ?? []` made a
  // fresh array every render that fed an effect → "Maximum update depth
  // exceeded" and a frozen tab for every spectator of this game.
  test("a late joiner can watch the table (no render loop without a private hand)", async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chrome", "room budget: one project runs the suite");
    const { contexts, pages } = await startUpstage(browser, { penalty: false });
    const [host] = pages as [Page, Page, Page];
    await expect(host.locator(".up-pile")).toBeVisible({ timeout: 10_000 });
    const code = new URL(host.url()).pathname.split("/").pop()!;

    const lateContext = await gameContext(browser);
    const late = await lateContext.newPage();
    const problems: string[] = [];
    late.on("pageerror", (error) => problems.push(error.message));
    late.on("console", (message) => {
      if (message.type() === "error") problems.push(message.text());
    });
    await late.goto(`/r/${code}`);
    await nicknameInput(late).fill("구경꾼");
    await nicknameInput(late).press("Enter");

    await expect(late.locator('.scr--upstage.gf[data-watching="1"]')).toBeVisible({ timeout: 10_000 });
    await expect(late.locator(".gf-spectating")).toBeVisible();
    await expect(late.locator(".up-pile")).toBeVisible();
    await expect(late.locator(".gf-dock")).toHaveCount(0); // nothing to press
    await expect(late.locator(".up-hand .up-stack")).toHaveCount(0); // and no hand to see

    // the table moves on and the watcher's screen follows it — a looping
    // render would have thrown by now and stopped updating
    const leader = pages[await findTurnPage(pages)]!;
    await weakestStack(leader).click();
    await leader.locator(".up-play").click();
    await expect(late.locator(".up-pile__cards .up-card")).toHaveCount(1, { timeout: 10_000 });
    expect(problems.filter((text) => /Maximum update depth|Too many re-renders/.test(text))).toEqual([]);

    await lateContext.close();
    for (const ctx of contexts) await ctx.close();
  });
});

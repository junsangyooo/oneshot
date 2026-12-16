import { expect, test } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";
import { closeAll, expectWatching, joinAsSpectator, openGameMenu, openSeats, pickGame } from "./helpers/room";

/* 라이어 · 바보 라이어 on the game frame — locks in the secret-word deal and the
   one-shot secret card: exactly one seat gets the 라이어 card, citizens share one
   word the liar's screen never shows, the card is a covered back until tapped,
   covers itself after 5 s and whenever the page comes back, and every role
   renders the SAME markup (only the word differs). The host-only end flows
   every seat to the results screen. (No in-app vote: discussion is verbal.)
   Requires the dev servers to be running (E2E_BASE_URL picks the client).
   Runs on desktop-chrome only to stay inside the 30-rooms/min budget. */

// Seat three players, pick the game (exact title — "바보 라이어" is a separate
// game), and configure the 과일 category with the single liar a 3-player room allows.
const startLiar = async (browser: Browser, title = "라이어") => {
  const { contexts, pages, code } = await openSeats(browser, ["호스트", "지영", "민수"]);
  const [host, guest1, guest2] = pages as [Page, Page, Page];

  await pickGame(host, title);
  await host.locator(".lobby-start").click();

  // setup is host-only: guests read the rules preview and never see the options
  await expect(host.locator(".scr--liar .gf-setup--host")).toBeVisible({ timeout: 10_000 });
  for (const guest of [guest1, guest2]) {
    await expect(guest.locator(".scr--liar .gf-setup--guest")).toBeVisible({ timeout: 10_000 });
    await expect(guest.locator(".gf-choice")).toHaveCount(0);
    await expect(guest.locator(".gf-dock")).toHaveCount(0);
  }

  // no hardcoded default: start stays locked (and the status line says why) until a category is picked
  await expect(host.locator(".gf-choice.is-on")).toHaveCount(0);
  await expect(host.locator(".li-start")).toBeDisabled();
  await expect(host.locator(".gf-status__title")).toHaveText("카테고리 선택");
  await host.locator(".gf-choice", { hasText: "과일" }).click();
  await expect(host.locator(".gf-choice.is-on")).toHaveCount(1);
  // 3 players allow exactly one liar: the stepper sits at 1 and cannot move
  await expect(host.locator(".ui-stepper__value")).toHaveText("1");
  await expect(host.locator(".ui-stepper .ui-iconbtn:disabled")).toHaveCount(2);
  await host.locator(".li-start").click();

  for (const page of pages) {
    await expect(page.locator(".li-stage")).toBeVisible({ timeout: 10_000 });
  }
  return { contexts, pages, host, code };
};

/* everything a neighbour could see of a seat, minus the player row (which marks "me") */
const publicMarkup = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector(".gf-main")!.cloneNode(true) as HTMLElement;
    main.querySelectorAll(".gf-players, .sc-card__value, .sc-card__ring").forEach((el) => el.remove());
    return main.innerHTML;
  });
const cardShape = (page: Page) =>
  page.locator(".sc-card").evaluate((el) => {
    const box = el.getBoundingClientRect();
    return `${[...el.classList].sort().join(" ")} ${Math.round(box.width)}x${Math.round(box.height)}`;
  });
const openCard = async (page: Page): Promise<string> => {
  await page.locator(".sc-card.is-covered").click();
  await expect(page.locator(".sc-card.is-open")).toHaveCount(1);
  return (await page.locator(".sc-card__value").innerText()).trim();
};

test.describe("라이어", () => {
  test("exactly one liar; citizens share a word the liar's screen never shows", async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chrome", "room budget: one project runs the suite");
    const { contexts, pages } = await startLiar(browser);

    // the public frame is identical everywhere: category, liar count, speaking order — no words
    for (const page of pages) {
      await expect(page.locator(".li-stage__cat")).toHaveText("과일");
      await expect(page.locator(".li-stage__count")).toHaveText("라이어 1명");
      await expect(page.locator(".gf-status__title")).toHaveText("돌아가며 한마디씩");
      await expect(page.locator(".gf-dock")).toHaveCount(0);
      // seats carry the speaking order (seat order from 1)
      // ("1 호스트" in a row of seats, "호스트 / 1번째" in the wide one-column rail)
      await expect(page.locator(".gf-players .gf-seat")).toHaveText([/1.*호스트|호스트.*1번째/, /2.*지영|지영.*2번째/, /3.*민수|민수.*3번째/]);
      await expect(page.locator(".gf-seat.is-turn")).toHaveCount(0);
      // cards start as a covered back: the secret is not even in the DOM
      await expect(page.locator(".sc-card.is-covered")).toHaveCount(1);
      await expect(page.locator(".sc-card__value")).toHaveCount(0);
      await expect(page.getByText("라이어", { exact: true })).toHaveCount(1); // the top bar title only
    }
    // covered, every role renders byte-identical markup
    const covered = await Promise.all(pages.map(publicMarkup));
    expect(new Set(covered).size, "covered screens are identical across roles").toBe(1);

    // every seat flips its own card and reads its secret word
    const words: string[] = [];
    for (const page of pages) words.push(await openCard(page));

    // the deal: exactly one 라이어 card, two identical citizen words
    const liarSeats = words.map((w, i) => (w === "라이어" ? i : -1)).filter((i) => i >= 0);
    expect(liarSeats, `deal was ${words.join(" / ")}`).toHaveLength(1);
    const citizenWords = words.filter((_, i) => i !== liarSeats[0]);
    expect(citizenWords[0], "citizens share one word").toBe(citizenWords[1]);
    expect(citizenWords[0]).not.toBe("라이어");

    // isolation, asserted negatively: no role-specific class or size anywhere,
    // the open screens differ by the word alone, and the citizens' answer word
    // appears NOWHERE on the liar's screen
    const shapes = await Promise.all(pages.map(cardShape));
    expect(new Set(shapes).size, `card class list + size per seat: ${shapes.join(" | ")}`).toBe(1);
    const opened = await Promise.all(pages.map(publicMarkup));
    expect(new Set(opened).size, "open screens are identical apart from the word").toBe(1);
    for (const page of pages) await expect(page.locator(".is-liar, [class*='liar-card']")).toHaveCount(0);
    const liarPage = pages[liarSeats[0]!]!;
    await expect(liarPage.getByText(citizenWords[0]!)).toHaveCount(0);

    // tapping again re-covers the card (shared-screen safety)
    await liarPage.locator(".sc-card").click();
    await expect(liarPage.locator(".sc-card.is-covered")).toHaveCount(1);
    await expect(liarPage.locator(".sc-card__value")).toHaveCount(0);

    await closeAll(contexts);
  });

  test("the card covers itself after 5 s, when the page comes back, and after a refresh", async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chrome", "room budget: one project runs the suite");
    const { contexts, pages } = await startLiar(browser);
    const page = pages[1]!;

    // open: only the word and a small countdown — no helper sentence
    const word = await openCard(page);
    await expect(page.locator(".sc-card__ring")).toBeVisible();
    expect((await page.locator(".sc-card").innerText()).replace(/\s+/g, " ").trim()).toMatch(
      new RegExp(`^${word} [1-5]$`),
    );
    // still open after 3 s, covered again shortly after 5 s
    await page.waitForTimeout(3000);
    await expect(page.locator(".sc-card.is-open")).toHaveCount(1);
    await expect(page.locator(".sc-card.is-covered")).toHaveCount(1, { timeout: 4000 });
    await expect(page.locator(".gf-main").getByText(word, { exact: true })).toHaveCount(0);

    // coming back to the page (app switch, tab switch) never shows an open card
    await openCard(page);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(page.locator(".sc-card.is-covered")).toHaveCount(1);

    // a refresh keeps the seat and the same word, covered
    await page.reload();
    await expect(page.locator(".li-stage")).toBeVisible({ timeout: 10_000 });
    await expect(page.locator(".sc-card.is-covered")).toHaveCount(1);
    expect(await openCard(page)).toBe(word);

    await closeAll(contexts);
  });

  test("the host-only end flows every seat to the results screen", async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chrome", "room budget: one project runs the suite");
    const { contexts, pages, host } = await startLiar(browser);

    // guests have no end-game control — the round is the host's to close
    for (const page of pages) {
      if (page === host) continue;
      await openGameMenu(page);
      await expect(page.locator('[role="menuitem"][data-item="endGame"]')).toHaveCount(0);
      await page.keyboard.press("Escape");
    }

    await openGameMenu(host);
    await host.locator('[role="menuitem"][data-item="endGame"]').click();
    // ...behind a confirm, so a stray tap can't nuke the round for everyone
    const dialog = host.getByRole("dialog");
    await expect(dialog).toContainText("정답 공개 없음");
    await dialog.getByRole("button", { name: "끝내기", exact: true }).click();

    // every seat lands on the results screen naming the game that just ended
    for (const page of pages) {
      await expect(page.locator(".scr--results")).toBeVisible({ timeout: 10_000 });
      await expect(page.locator(".scr--results .results-game")).toContainText("라이어");
    }

    // 한 판 더: setup opens with the last category still picked — one tap to deal again
    await host.locator(".results-replay").click();
    await expect(host.locator(".scr--liar .gf-setup--host")).toBeVisible({ timeout: 10_000 });
    await expect(host.locator(".gf-choice.is-on")).toHaveText(/과일/);
    await expect(host.locator(".li-start")).toBeEnabled();

    await closeAll(contexts);
  });
});

test("라이어: a late joiner watches the round without a card, a word or a role", async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chrome", "room budget: one project runs the suite");
  const { contexts, pages, code } = await startLiar(browser);
  // every seat looks at its card first (an open card is the likeliest leak)
  const words: string[] = [];
  for (const page of pages) words.push(await openCard(page));
  const citizenWord = words.find((word) => words.filter((w) => w === word).length > 1)!;
  expect(citizenWord, "two citizens share a word").toBeTruthy();

  const { context, page: watcher, problems } = await joinAsSpectator(browser, code);
  contexts.push(context);
  await expectWatching(watcher, problems);
  // the public frame: category and liar count, same as every seat
  await expect(watcher.locator(".li-stage__cat")).toHaveText("과일");
  await expect(watcher.locator(".li-stage__count")).toHaveText("라이어 1명");
  // SECRET ISOLATION: no card at all, and neither word anywhere on the page
  await expect(watcher.locator(".sc-card")).toHaveCount(0);
  for (const word of new Set(words)) {
    if (word === "라이어") continue; // also the game title
    await expect(watcher.getByText(word, { exact: true })).toHaveCount(0);
    expect(await watcher.locator("body").innerText()).not.toContain(word);
  }
  expect(problems).toEqual([]);

  await closeAll(contexts);
});

test.describe("바보 라이어", () => {
  test("the liar gets a decoy word, and no screen can tell the roles apart", async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chrome", "room budget: one project runs the suite");
    const { contexts, pages } = await startLiar(browser, "바보 라이어");

    const covered = await Promise.all(pages.map(publicMarkup));
    expect(new Set(covered).size, "covered screens are identical across roles").toBe(1);

    const words: string[] = [];
    for (const page of pages) words.push(await openCard(page));
    // nobody is told they are the liar: two seats share the answer, one holds a different word
    expect(words).not.toContain("라이어");
    const counts = [...new Set(words)].map((w) => words.filter((x) => x === w).length).sort();
    expect(counts, `deal was ${words.join(" / ")}`).toEqual([1, 2]);

    const shapes = await Promise.all(pages.map(cardShape));
    expect(new Set(shapes).size, `card class list + size per seat: ${shapes.join(" | ")}`).toBe(1);
    const opened = await Promise.all(pages.map(publicMarkup));
    expect(new Set(opened).size, "open screens are identical apart from the word").toBe(1);

    // each word stays on its own screen: the decoy holder never sees the answer and vice versa
    const decoy = words.find((w) => words.filter((x) => x === w).length === 1)!;
    const answer = words.find((w) => w !== decoy)!;
    for (let i = 0; i < pages.length; i += 1) {
      await expect(pages[i]!.getByText(words[i] === decoy ? answer : decoy, { exact: true })).toHaveCount(0);
    }

    await closeAll(contexts);
  });
});

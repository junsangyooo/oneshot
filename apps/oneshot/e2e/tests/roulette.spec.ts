import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { closeAll, expectWatching, joinAsSpectator, openSeats, pickGame } from "./helpers/room";

/* Roulette(룰렛) flows (ko locale, default pop theme).
   Requires the dev servers (client :5173 + server :2567) to be running.

   Roulette is a single, fully automatic round: starting the game spins the
   wheel immediately with NO further button presses, then lands on a winner
   and moves straight to the results screen. These specs assert exactly that
   — no CTA ever appears mid-spin, and the winner resolves within the spin's
   floor duration (see ROULETTE_SPIN_MS, shared/src/games/roulette.ts).

   The game runs inside the shared game frame: status line
   `.gf-status__title`, no dock. Players are the wheel's slices (`.rl-slice`,
   one per player); the winner is named only after the wheel lands
   (`.rl-wheel.is-landed`, `.rl-winner`). */

/* host: pick the roulette module in the lobby and launch it — no in-game
   setup exists (no options at all), so this alone starts the auto-spin. */
const startRoulette = async (host: Page) => {
  await pickGame(host, "룰렛");
  await host.locator(".lobby-start").click();
};

test("a solo player can spin roulette alone and reach the results screen", async ({ browser }) => {
  const { contexts, pages } = await openSeats(browser, ["혼자"]);
  const page = pages[0]!;

  await startRoulette(page);
  // the wheel appears immediately, already spinning — no button to press
  await expect(page.locator(".rl-wheel")).toBeVisible({ timeout: 5_000 });
  await expect(page.locator(".rl-slice")).toHaveCount(1);

  await expect(page.locator(".scr--results")).toBeVisible({ timeout: 10_000 });
  // solo winner is the champion on the results screen
  await expect(page.locator(".result-row.is-first .result-row__nick")).toHaveText("혼자");

  await closeAll(contexts);
});

test("three players auto-spin to a single winner with zero clicks during the round", async ({ browser }) => {
  const { contexts, pages } = await openSeats(browser, ["호스트", "지영", "민수"]);
  const [host] = pages as [Page, Page, Page];

  await startRoulette(host);

  for (const page of pages) {
    await expect(page.locator(".rl-wheel")).toBeVisible({ timeout: 5_000 });
    await expect(page.locator(".rl-slice")).toHaveCount(3);
    // exactly one slice is mine
    await expect(page.locator(".rl-slice.is-me")).toHaveCount(1);
  }

  // there is genuinely no in-game action to take — nothing to press in the
  // stage but the host's seat menu (kick) on the others' rows, and the frame's
  // dock is folded away
  for (const page of pages) {
    await expect(page.locator(".scr--roulette .gf-stage button:not(.gf-seat)")).toHaveCount(0);
    await expect(page.locator(".scr--roulette .gf-stage button.gf-seat")).toHaveCount(page === host ? 2 : 0);
    await expect(page.locator(".scr--roulette .gf-dock")).toHaveCount(0);
  }

  // reveal hold: the winner is already in the state, but nothing names them
  // while the wheel is still turning
  await expect(host.locator(".scr--roulette .gf-status__title")).toHaveText("룰렛 도는 중…");
  await expect(host.locator(".rl-winner")).toHaveCount(0);
  await expect(host.locator(".rl-slice.is-winner")).toHaveCount(0);

  // once it lands: the slice under the pin, the pill and the status line all
  // name the same player
  await expect(host.locator(".rl-wheel.is-landed")).toBeVisible({ timeout: 10_000 });
  const landed = await host.evaluate(() => {
    const svg = document.querySelector(".rl-wheel__svg")!.getBoundingClientRect();
    // a point just inside the rim, straight under the pin
    const hit = document.elementFromPoint(svg.left + svg.width / 2, svg.top + svg.height * 0.16);
    return {
      underPin: hit?.closest(".rl-slice")?.getAttribute("data-player") ?? null,
      winnerSlice: document.querySelector(".rl-slice.is-winner")?.getAttribute("data-player") ?? null,
      pill: document.querySelector(".rl-winner")?.getAttribute("data-player") ?? null,
      pillText: document.querySelector(".rl-winner__text")?.textContent ?? "",
      status: document.querySelector(".gf-status__title")?.textContent ?? "",
    };
  });
  expect(landed.winnerSlice).not.toBeNull();
  expect(landed.underPin, "the pin must rest on the winning slice").toBe(landed.winnerSlice);
  expect(landed.pill).toBe(landed.winnerSlice);

  // resolves to the results screen on its own, within the spin's floor duration
  for (const page of pages) {
    await expect(page.locator(".scr--results")).toBeVisible({ timeout: 10_000 });
  }

  // exactly one champion, and it's one of our three seated players
  const champName = await host.locator(".result-row.is-first .result-row__nick").innerText();
  expect(["호스트", "지영", "민수"]).toContain(champName);
  // and it is the player the wheel announced (the host itself wins as "내가 당첨!")
  if (champName === "호스트") {
    expect(landed.status).toBe("내가 당첨!");
  } else {
    expect(landed.status).toBe(`당첨: ${champName}!`);
    expect(landed.pillText).toBe(`${champName} 당첨!`);
  }

  // no horizontal overflow on any seat (mobile project runs this on Pixel 7)
  for (const page of pages) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  }
  await closeAll(contexts);
});

test("a mid-spin disconnect does not stall the round for the remaining players", async ({ browser }) => {
  const { contexts, pages } = await openSeats(browser, ["호스트", "지영", "민수"]);
  const [host, guest1] = pages as [Page, Page, Page];

  await startRoulette(host);
  await expect(host.locator(".rl-wheel")).toBeVisible({ timeout: 5_000 });

  // third seat drops mid-spin
  await contexts[2]!.close();

  // the remaining two still resolve to a result on their own
  await expect(host.locator(".scr--results")).toBeVisible({ timeout: 10_000 });
  await expect(guest1.locator(".scr--results")).toBeVisible({ timeout: 10_000 });

  for (const context of contexts.slice(0, 2)) await context.close();
});

test("a late joiner watches the spin: the wheel, no slice of their own, nothing to press", async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chrome", "room budget: one project runs this journey");
  const { contexts, pages, code } = await openSeats(browser, ["호스트", "지영", "민수"]);
  const [host] = pages as [Page, Page, Page];
  // the watcher has to land inside the spin (ROULETTE_SPIN_MS, 4.2 s)
  await startRoulette(host);
  await expect(host.locator(".rl-wheel")).toBeVisible({ timeout: 5_000 });
  const { context: lateContext, page: watcher, problems } = await joinAsSpectator(browser, code);
  contexts.push(lateContext);
  await expect(watcher.locator(".rl-wheel")).toBeVisible();
  await expect(watcher.locator(".rl-slice")).toHaveCount(3);
  await expect(watcher.locator(".rl-slice.is-me")).toHaveCount(0);
  await expect(watcher.locator(".scr--roulette .gf-stage button")).toHaveCount(0);
  await expectWatching(watcher, problems);

  // the round resolves for the watcher too, and the results do not rank them
  await expect(watcher.locator(".scr--results")).toBeVisible({ timeout: 10_000 });
  await expect(watcher.locator(".result-row")).toHaveCount(3);
  await expect(watcher.locator(".result-row.is-me")).toHaveCount(0);
  expect(problems).toEqual([]);

  await closeAll(contexts);
});

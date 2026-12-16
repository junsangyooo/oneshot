import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { closeAll, expectWatching, joinAsSpectator, openGameMenu, openSeats, pickGame, seatOf } from "./helpers/room";
import { loopEdgeDots } from "../../shared/src/games/loop";
import { countLoopSolutions } from "../../server/src/games/loop/loopSolver";

/* Loop(루프) journeys (ko locale, default pop theme).

   Contract (client/src/games/loop):
   - lobby: options card `.ls-card[data-game=loop]` (chips `.lp-lobby__size` "5×5",
     `.lp-lobby__difficulty`), host sheet with segments 크기 / 난이도.
   - game: `.scr--loop`, one SVG `.lp-board[data-n]` inside the focusable
     `.lp-boardbox`; numbers `.lp-clue[data-cell]` (`is-met` / `is-over`),
     my marks `.lp-line[data-e]` / `.lp-cross[data-e]`; `.is-done` once solved.
     Dock: `.lp-undo` (되돌리기).
   - input: tap a side cycles line → ✕ → empty; drag dot to dot draws (or
     erases, starting over a line); keyboard arrows move, Shift+arrow draws.
   - race: same puzzle, own boards; seats say "푸는 중" / "n등" / "기권".
   - end mode (lobby sheet 종료 방식): 모두 끝날 때 (default) — whoever is
     done (or gave up, or a spectator) gets the watch view `.gf-watch`: the
     standings, a tap on "<이름> 판 보기" opens that board in `.gf-watch__view`;
     1등이 나올 때 — the first finish ends the game.
   - give up: ⋯ 메뉴 → 기권 → confirm.

   The solution never reaches the client while the game is in play, so the
   test solves the printed puzzle itself (it has exactly one solution). */

const board = (page: Page) => page.locator(".scr--loop .lp-board");
const lines = (page: Page) => page.locator(".scr--loop .lp-line");
const crosses = (page: Page) => page.locator(".scr--loop .lp-cross");
const statusTitle = (page: Page) => page.locator(".scr--loop .gf-status__title");

const readPuzzle = async (page: Page) => {
  const n = Number(await board(page).getAttribute("data-n"));
  const clues = Array<number>(n * n).fill(-1);
  for (const el of await page.locator(".scr--loop .lp-clue").all()) {
    clues[Number(await el.getAttribute("data-cell"))] = Number(await el.textContent());
  }
  const out = { lines: [] as number[] };
  expect(countLoopSolutions(n, clues, 2, out, 5_000_000), "the puzzle has exactly one loop").toBe(1);
  return { n, clues, solution: out.lines };
};

/** board coordinates (cell units, dots at integers) → page pixels */
const pointer = async (page: Page, n: number) => {
  const box = (await board(page).boundingBox())!;
  const unit = box.width / (n + 1);
  return (x: number, y: number) => ({ x: box.x + (x + 0.5) * unit, y: box.y + (y + 0.5) * unit });
};

const dotXY = (n: number, dot: number) => ({ x: dot % (n + 1), y: Math.floor(dot / (n + 1)) });

const tapEdge = async (page: Page, n: number, e: number) => {
  const at = await pointer(page, n);
  const [a, b] = loopEdgeDots(n, e);
  const p = dotXY(n, a);
  const q = dotXY(n, b);
  const { x, y } = at((p.x + q.x) / 2, (p.y + q.y) / 2);
  await page.mouse.click(x, y);
};

const dragDots = async (page: Page, n: number, dots: number[]) => {
  const at = await pointer(page, n);
  const first = at(dotXY(n, dots[0]!).x, dotXY(n, dots[0]!).y);
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  for (const dot of dots.slice(1)) {
    const { x, y } = at(dotXY(n, dot).x, dotXY(n, dot).y);
    await page.mouse.move(x, y, { steps: 4 });
  }
  await page.mouse.up();
};

/** keyboard: walk the cursor dot to `to` (plain arrows), from `from` */
const walk = async (page: Page, n: number, from: number, to: number) => {
  const f = dotXY(n, from);
  const t = dotXY(n, to);
  for (let i = 0; i < Math.abs(t.x - f.x); i += 1) await page.keyboard.press(t.x > f.x ? "ArrowRight" : "ArrowLeft");
  for (let i = 0; i < Math.abs(t.y - f.y); i += 1) await page.keyboard.press(t.y > f.y ? "ArrowDown" : "ArrowUp");
};

const startLoop = async (host: Page, guests: Page[], size: string, finish?: "1등이 나올 때") => {
  await pickGame(host, "루프");
  await expect(host.locator(".ls-card[data-game=loop]")).toBeVisible();
  await expect(host.locator(".ls-card[data-game=loop]")).toContainText("모두 완주");
  await host.locator(".ls-card[data-game=loop] .ls-card__edit").click();
  await host.getByRole("radio", { name: size, exact: true }).click();
  if (finish) await host.getByRole("radio", { name: finish, exact: true }).click();
  await host.getByRole("button", { name: "닫기" }).last().click();
  await expect(host.locator(".lp-lobby__size")).toHaveText(size);
  if (finish) for (const page of [host, ...guests]) await expect(page.locator(".ls-card[data-game=loop]")).toContainText("1등 즉시 종료");
  for (const guest of guests) {
    // guests see the host's choice, read-only
    await expect(guest.locator(".lp-lobby__size")).toHaveText(size);
    await expect(guest.locator(".ls-card[data-game=loop] .ls-card__edit")).toHaveCount(0);
  }
  await host.locator(".lobby-start").click();
  for (const page of [host, ...guests]) await expect(page.locator(".scr--loop")).toBeVisible({ timeout: 10_000 });
};

test.describe("loop", () => {
  test("race: tap cycles, drag draws and erases, undo; the keyboard solves too; finish order ranks", async ({ browser }) => {
    const { contexts, pages } = await openSeats(browser, ["호스트", "지영"]);
    const [host, guest] = pages as [Page, Page];
    try {
      await startLoop(host, [guest], "5×5");
      const { n, clues, solution } = await readPuzzle(host);
      expect(n).toBe(5);
      // the same puzzle on both phones
      expect((await readPuzzle(guest)).clues).toEqual(clues);
      // every clue is placed by its measured ink (centred in its cell in every engine), not the font box
      for (const page of [host, guest]) {
        const total = await page.locator(".scr--loop .lp-clue").count();
        await expect(page.locator(".scr--loop .lp-clue.is-inked")).toHaveCount(total);
      }
      await expect(seatOf(guest, "호스트")).toContainText("푸는 중");

      // ---- tap: line → ✕ → empty ----
      const e0 = solution[0]!;
      await tapEdge(host, n, e0);
      await expect(lines(host)).toHaveCount(1);
      await expect(statusTitle(host)).toHaveText("선 1개");
      await tapEdge(host, n, e0);
      await expect(lines(host)).toHaveCount(0);
      await expect(crosses(host)).toHaveCount(1);
      await tapEdge(host, n, e0);
      await expect(crosses(host)).toHaveCount(0);
      // my lines are mine alone
      await tapEdge(host, n, e0);
      await expect(lines(host)).toHaveCount(1);
      await host.waitForTimeout(400);
      await expect(lines(guest)).toHaveCount(0);

      // ---- undo ----
      await host.locator(".lp-undo").click();
      await expect(lines(host)).toHaveCount(0);

      // ---- drag along the top row draws 3 lines; dragging back over them erases ----
      await dragDots(host, n, [0, 1, 2, 3]);
      await expect(lines(host)).toHaveCount(3);
      await dragDots(host, n, [3, 2, 1, 0]);
      await expect(lines(host)).toHaveCount(0);

      // ---- a reload keeps my board ----
      await tapEdge(host, n, solution[1]!);
      await expect(lines(host)).toHaveCount(1);
      await host.waitForTimeout(400);
      await host.reload();
      await expect(lines(host)).toHaveCount(1, { timeout: 10_000 });

      // ---- the host solves by tapping ----
      for (const e of solution.slice(2)) await tapEdge(host, n, e);
      await tapEdge(host, n, solution[0]!);
      await expect(board(host)).toHaveClass(/is-done/);
      await expect(statusTitle(host)).toHaveText("완성 · 1등");
      // done → the standings, opened on my own finished board
      await expect(host.locator(".gf-watch__view .lp-board")).toHaveClass(/is-done/);
      await expect(guest.locator(".gf-watch")).toHaveCount(0);
      await expect(host.locator(".lp-undo")).toHaveCount(0);
      await expect(seatOf(guest, "호스트")).toContainText("1등");
      // every number is satisfied on a solved board (a 0 never steps back: it starts out "met")
      await expect(host.locator(".lp-clue.is-over")).toHaveCount(0);
      const nonZero = clues.filter((c) => c > 0).length;
      await expect(host.locator(".lp-clue.is-met")).toHaveCount(nonZero);

      // ---- the guest solves by keyboard ----
      await guest.locator(".lp-boardbox").focus();
      let cursor = Math.floor(n / 2) * (n + 1) + Math.floor(n / 2);
      for (const e of solution) {
        const [a, b] = loopEdgeDots(n, e);
        await walk(guest, n, cursor, a);
        await guest.keyboard.press(b === a + 1 ? "Shift+ArrowRight" : "Shift+ArrowDown");
        cursor = b;
      }
      for (const page of [host, guest]) await expect(page.locator(".scr--results")).toBeVisible({ timeout: 10_000 });
      const rows = host.locator(".result-row");
      await expect(rows.nth(0)).toContainText("호스트");
      await expect(rows.nth(1)).toContainText("지영");
      await expect(host.locator(".results-summary")).toContainText("5×5");
    } finally {
      await closeAll(contexts);
    }
  });

  test("a late joiner watches the standings and opens a board live; the vote ends it and the unfinished rank by progress", async ({ browser }) => {
    const { contexts, pages, code } = await openSeats(browser, ["호스트", "지영"]);
    const [host, guest] = pages as [Page, Page];
    try {
      await startLoop(host, [guest], "7×7");
      const { n, solution } = await readPuzzle(host);
      // the host gets half the loop right; the guest draws nothing
      for (const e of solution.slice(0, Math.floor(solution.length / 2))) await tapEdge(host, n, e);
      await expect(lines(host)).toHaveCount(Math.floor(solution.length / 2));

      // a watcher: the shared numbers, no board of their own, no dock
      const { context: watcherContext, page: watcher, problems } = await joinAsSpectator(browser, code, "민수");
      contexts.push(watcherContext);
      await expectWatching(watcher, problems);
      // the standings first; a tap opens that player's board, live
      await expect(watcher.locator(".gf-watch")).toBeVisible();
      await expect(watcher.locator(".gf-watch__view")).toHaveCount(0);
      await expect(watcher.locator(".gf-watch__pick, .gf-watch__railpick")).toHaveCount(2);
      await expect(watcher.locator(".lp-undo")).toHaveCount(0);
      await watcher.getByRole("button", { name: "호스트 판 보기" }).click();
      await expect(watcher.locator(".gf-watch__view .lp-line")).toHaveCount(Math.floor(solution.length / 2));
      await tapEdge(host, n, solution[solution.length - 1]!);
      await expect(watcher.locator(".gf-watch__view .lp-line")).toHaveCount(Math.floor(solution.length / 2) + 1);
      await watcher.getByRole("button", { name: "판 닫기" }).click();
      await expect(watcher.locator(".gf-watch__view")).toHaveCount(0);
      // the players still solving never see the watch view
      await expect(guest.locator(".gf-watch")).toHaveCount(0);

      // the end vote
      await openGameMenu(host);
      await host.locator('[role="menuitem"][data-item="endVote"]').click();
      await expect(guest.locator(".gf-vote")).toBeVisible();
      await guest.locator(".gf-vote__yes").click();
      for (const page of [host, guest]) await expect(page.locator(".scr--results")).toBeVisible({ timeout: 10_000 });
      await expect(host.locator(".results-summary")).toContainText("투표로 종료");
      const rows = host.locator(".result-row");
      await expect(rows.nth(0)).toContainText("호스트");
      await expect(rows.nth(0)).toContainText(/\d+%/);
      await expect(rows.nth(1)).toContainText("지영");
      await expect(rows.nth(1)).toContainText("0%");
      await expect(rows.nth(1)).toContainText("미완성");
    } finally {
      await closeAll(contexts);
    }
  });

  test("wait for everyone: the finisher watches any board; give-ups end it; nobody solving sees another board", async ({ browser }) => {
    const { contexts, pages } = await openSeats(browser, ["호스트", "지영", "민수"]);
    const [host, guest, third] = pages as [Page, Page, Page];
    try {
      await startLoop(host, [guest, third], "5×5");
      const { n, solution } = await readPuzzle(host);
      await tapEdge(guest, n, solution[0]!);
      await tapEdge(guest, n, solution[1]!);
      for (const e of solution) await tapEdge(host, n, e);
      await expect(statusTitle(host)).toHaveText("완성 · 1등");
      await expect(host.locator(".gf-watch__view .lp-board")).toHaveClass(/is-done/);
      await host.getByRole("button", { name: "지영 판 보기" }).click();
      await expect(host.locator(".gf-watch__view .lp-line")).toHaveCount(2);
      for (const page of [guest, third]) await expect(page.locator(".gf-watch")).toHaveCount(0);

      // 지영 gives up: the board locks, the standings open
      await openGameMenu(guest);
      await guest.locator('[role="menuitem"][data-item="forfeit"]').click();
      await expect(guest.getByRole("dialog")).toContainText("기권할까요?");
      await guest.getByRole("dialog").getByRole("button", { name: "기권", exact: true }).click();
      await expect(statusTitle(guest)).toHaveText("기권");
      await expect(guest.locator(".gf-watch")).toBeVisible();
      // the finisher's standings replace the frame's player display (no list twice);
      // everyone is still one ⋯ item away, with what they are doing
      await expect(host.locator(".gf-players, .gf-rail, .gf-chip")).toHaveCount(0);
      await openGameMenu(host);
      await host.locator('[role="menuitem"][data-item="players"]').click();
      await expect(host.locator(".gf-all .gf-seat", { hasText: "지영" })).toContainText("기권");
      await host.locator(".gf-all .ui-sheet__foot .ui-btn").click();
      await expect(host.locator(".gf-all")).toHaveCount(0);
      await expect(third.locator(".gf-watch")).toHaveCount(0);

      // the last solver gives up → the results
      await openGameMenu(third);
      await third.locator('[role="menuitem"][data-item="forfeit"]').click();
      await third.getByRole("dialog").getByRole("button", { name: "기권", exact: true }).click();
      for (const page of pages) await expect(page.locator(".scr--results")).toBeVisible({ timeout: 10_000 });
      const rows = host.locator(".result-row");
      await expect(rows.nth(0)).toContainText("호스트");
      await expect(rows.nth(1)).toContainText("지영");
      await expect(rows.nth(1)).toContainText("기권");
      await expect(rows.nth(2)).toContainText("민수");
    } finally {
      await closeAll(contexts);
    }
  });

  test("first finish ends it: the results come at once, the rest ranked by progress", async ({ browser }) => {
    const { contexts, pages } = await openSeats(browser, ["호스트", "지영"]);
    const [host, guest] = pages as [Page, Page];
    try {
      await startLoop(host, [guest], "5×5", "1등이 나올 때");
      const { n, solution } = await readPuzzle(guest);
      await tapEdge(host, n, solution[0]!);
      for (const e of solution) await tapEdge(guest, n, e);
      for (const page of pages) await expect(page.locator(".scr--results")).toBeVisible({ timeout: 10_000 });
      await expect(host.locator(".results-summary")).toContainText("1등 즉시 종료");
      const rows = host.locator(".result-row");
      await expect(rows.nth(0)).toContainText("지영");
      await expect(rows.nth(1)).toContainText("호스트");
      await expect(rows.nth(1)).toContainText(/\d+%/);
    } finally {
      await closeAll(contexts);
    }
  });
});

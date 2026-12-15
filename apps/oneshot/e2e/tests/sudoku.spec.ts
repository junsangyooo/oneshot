import { expect, test } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { SUDOKU_PEERS, sudokuCandidateMask, sudokuNoteDigits } from "../../shared/src/games/sudoku";
import { pickGame } from "./helpers/room";

/* Sudoku(스도쿠) journeys (ko locale, default pop theme).
   Requires the dev servers (client :5173 + server :2567) to be running.

   Contract (client/src/games/sudoku):
   - lobby: host-only options card `.su-lobby` (chips) + sheet `.su-setup`
   - game: `.scr--sudoku` inside the game frame. Board `.su-board`, 81 cells
     `.su-cell[data-cell=0..80]` (`data-value` once filled; `is-given`
     `is-placed` `is-sel` `is-wrong`), my notes `.su-note[data-n]`,
     pad `.su-key[data-digit]` (`is-struck` `is-done` `is-noted`,
     aria-pressed = armed), `.su-erase`, `.su-hint`, mode radios 숫자 / 메모.
   - status line: "실수 n/N" + progress chip "filled/81" (my own board).
   - race: everyone gets the same puzzle on their OWN board; seats show only
     progress ("n/81" · "n등" · "탈락"); first to finish ranks first.

   The solution never reaches the client while the game is in play, so the
   test solves the puzzle itself from the printed clues (a proper sudoku has
   exactly one solution) and uses that to pick right and wrong digits. */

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

// Games auto-fullscreen on touch devices; a fullscreen window can't be resized.
const gameContext = async (browser: Browser): Promise<BrowserContext> => {
  const context = await browser.newContext();
  await context.addInitScript(() => localStorage.setItem("oneshot.fullscreen", "off"));
  return context;
};

const NAMES = ["호스트", "지영", "민수"];

const openSeats = async (browser: Browser, count: number) => {
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  for (let i = 0; i < count; i += 1) {
    const context = await gameContext(browser);
    contexts.push(context);
    pages.push(await context.newPage());
  }
  const code = await createRoom(pages[0]!, NAMES[0]!);
  for (let i = 1; i < count; i += 1) await joinRoom(pages[i]!, code, NAMES[i]!);
  await pickGame(pages[0]!, "스도쿠");
  // the host's options card is the proof the options were sent with the selection
  await expect(pages[0]!.locator(".su-lobby")).toBeVisible();
  return { contexts, pages, code };
};

const startSudoku = async (pages: Page[]) => {
  await pages[0]!.locator(".lobby-start").click();
  for (const page of pages) {
    await expect(page.locator(".scr--sudoku .su-board")).toBeVisible({ timeout: 10_000 });
    await expect(page.locator(".scr--sudoku .su-cell")).toHaveCount(81);
  }
};

const closeAll = async (contexts: BrowserContext[]) => {
  for (const context of contexts) await context.close();
};

/* ---------- board reading + solving ---------- */

const readBoard = (page: Page): Promise<number[]> =>
  page.locator(".scr--sudoku .su-cell").evaluateAll((els) => els.map((el) => Number((el as HTMLElement).dataset.value ?? 0)));

/** Backtracking over the shared candidate helper: the unique solution of the clues. */
const solve = (clues: number[]): number[] => {
  const grid = [...clues];
  const step = (): boolean => {
    let best = -1;
    let bestDigits: number[] = [];
    for (let i = 0; i < 81; i += 1) {
      if (grid[i] !== 0) continue;
      const digits = sudokuNoteDigits(sudokuCandidateMask(grid, i));
      if (best < 0 || digits.length < bestDigits.length) {
        best = i;
        bestDigits = digits;
      }
    }
    if (best < 0) return true;
    for (const digit of bestDigits) {
      grid[best] = digit;
      if (step()) return true;
    }
    grid[best] = 0;
    return false;
  };
  expect(step(), "the puzzle must be solvable from its clues").toBe(true);
  return grid;
};

/** An empty cell and a digit that is WRONG there but clashes with nothing on
    the board (the client refuses to send a visible clash, so only this kind
    of mistake reaches the server). */
const findWrong = (board: number[], solution: number[], skip: number[] = []): { index: number; value: number } => {
  for (let i = 0; i < 81; i += 1) {
    if (board[i] !== 0 || skip.includes(i)) continue;
    const wrong = sudokuNoteDigits(sudokuCandidateMask(board, i)).find((d) => d !== solution[i]);
    if (wrong) return { index: i, value: wrong };
  }
  throw new Error("no cell with two visible candidates");
};

const cell = (page: Page, index: number) => page.locator(`.scr--sudoku .su-cell[data-cell="${index}"]`);
const key = (page: Page, digit: number) => page.locator(`.scr--sudoku .su-key[data-digit="${digit}"]`);
const statusTitle = (page: Page) => page.locator(".scr--sudoku .gf-status__title");
const progress = (page: Page) => page.locator(".scr--sudoku .gf-progress");
const mode = (page: Page, name: "숫자" | "메모") => page.locator(".scr--sudoku .su-modes").getByRole("radio", { name });

const filledCount = async (page: Page): Promise<number> => (await readBoard(page)).filter((v) => v !== 0).length;

test.describe("sudoku", () => {
  test("own boards: my digit stays mine, others see only progress; notes auto-clear; a wrong attempt costs only me", async ({
    browser,
  }) => {
    const { contexts, pages } = await openSeats(browser, 2);
    const [host, guest] = pages as [Page, Page];
    await startSudoku(pages);

    const clues = await readBoard(host);
    const solution = solve(clues);
    const given = clues.filter((v) => v !== 0).length;
    expect(given, "a 9×9 puzzle has clues and gaps").toBeGreaterThan(16);
    expect(await readBoard(guest), "everyone gets the same puzzle").toEqual(clues);
    await expect(statusTitle(host)).toHaveText("실수 0/3");
    await expect(progress(host)).toHaveText(`${given}/81`);

    // T: the cell both will fill. P: an empty cell in the same row / column /
    // box. Q: an empty cell that shares nothing with T.
    const empties = clues.map((v, i) => (v === 0 ? i : -1)).filter((i) => i >= 0);
    const target = empties.find((i) => (SUDOKU_PEERS[i] ?? []).some((p) => clues[p] === 0))!;
    const value = solution[target]!;
    const peer = (SUDOKU_PEERS[target] ?? []).find((p) => clues[p] === 0)!;
    const far = empties.find((i) => i !== target && !(SUDOKU_PEERS[target] ?? []).includes(i))!;
    const other = value === 9 ? 1 : value + 1;

    // ---- host pencils notes: {value, other} on P, {value} on Q ----
    await mode(host, "메모").click();
    await cell(host, peer).click();
    await key(host, value).click();
    await key(host, other).click();
    await expect(cell(host, peer).locator(`.su-note[data-n="${value}"]`)).toHaveCount(1);
    await expect(cell(host, peer).locator(`.su-note[data-n="${other}"]`)).toHaveCount(1);
    await expect(key(host, value)).toHaveClass(/is-noted/);
    await cell(host, far).click();
    await key(host, value).click();
    await expect(cell(host, far).locator(`.su-note[data-n="${value}"]`)).toHaveCount(1);
    await expect(cell(host, peer)).not.toHaveAttribute("data-value", /.+/);
    await expect(progress(host)).toHaveText(`${given}/81`);

    // ---- notes are private: the guest's page carries none of them ----
    await guest.waitForTimeout(400);
    await expect(guest.locator(".scr--sudoku .su-note[data-n]")).toHaveCount(0);

    // ---- the guest places the correct digit on T: only on the guest's board ----
    await cell(guest, target).click();
    await expect(cell(guest, target)).toHaveClass(/is-sel/);
    await key(guest, value).click();
    await expect(cell(guest, target)).toHaveAttribute("data-value", String(value));
    await expect(cell(guest, target)).toHaveClass(/is-placed/);
    await expect(progress(guest)).toHaveText(`${given + 1}/81`);
    // the host's board is untouched — they see only the guest's progress on the seat
    await expect(host.locator(".gf-seat", { hasText: "지영" })).toContainText(`${given + 1}/81`);
    await expect(cell(host, target)).not.toHaveAttribute("data-value", /.+/);
    await expect(progress(host)).toHaveText(`${given}/81`);
    expect(await readBoard(host), "nobody else's digits reach my board").toEqual(clues);
    // …and the guest's placement did not clear the host's notes
    await expect(cell(host, peer).locator(`.su-note[data-n="${value}"]`)).toHaveCount(1);

    // ---- the host places T on their own board: their notes in T's units clear ----
    await mode(host, "숫자").click();
    await cell(host, target).click();
    await key(host, value).click();
    await expect(cell(host, target)).toHaveAttribute("data-value", String(value));
    await expect(cell(host, peer).locator(`.su-note[data-n="${value}"]:not(.is-out)`)).toHaveCount(0);
    await expect(cell(host, peer).locator(`.su-note[data-n="${other}"]`)).toHaveCount(1);
    await expect(cell(host, far).locator(`.su-note[data-n="${value}"]:not(.is-out)`)).toHaveCount(1);
    await expect(cell(host, peer).locator(".su-note.is-out")).toHaveCount(0, { timeout: 3_000 });

    // ---- a wrong attempt: the cell stays empty, only MY counter moves ----
    const wrong = findWrong(await readBoard(host), solution);
    await cell(host, wrong.index).click();
    await key(host, wrong.value).click();
    await expect(statusTitle(host)).toHaveText("실수 1/3");
    await expect(statusTitle(guest)).toHaveText("실수 0/3");
    await expect(cell(host, wrong.index)).not.toHaveClass(/is-wrong/, { timeout: 3_000 });
    await expect(cell(host, wrong.index)).not.toHaveAttribute("data-value", /.+/);
    await expect(progress(host)).toHaveText(`${given + 1}/81`);
    // the proven-wrong digit is struck out on MY pad for that cell only
    await expect(key(host, wrong.value)).toHaveClass(/is-struck/);
    await expect(key(host, wrong.value)).toBeDisabled();
    await cell(guest, wrong.index).click();
    await expect(key(guest, wrong.value)).not.toHaveClass(/is-struck/);

    await closeAll(contexts);
  });

  test("keyboard path: arrows, digits, Shift+digit and N for notes, Backspace, digit-first, H", async ({ browser }) => {
    const { contexts, pages } = await openSeats(browser, 1);
    const page = pages[0]!;
    await startSudoku(pages);
    const clues = await readBoard(page);
    const solution = solve(clues);
    const given = clues.filter((v) => v !== 0).length;

    const selected = async (): Promise<number> =>
      Number(await page.locator(".scr--sudoku .su-cell.is-sel").getAttribute("data-cell"));
    /* walk the selection to `index` with the arrow keys only */
    const walkTo = async (index: number) => {
      await page.keyboard.press("ArrowRight");
      await expect(page.locator(".scr--sudoku .su-cell.is-sel")).toHaveCount(1);
      for (let guard = 0; guard < 40; guard += 1) {
        const at = await selected();
        if (at === index) return;
        const dRow = Math.floor(index / 9) - Math.floor(at / 9);
        const dCol = (index % 9) - (at % 9);
        await page.keyboard.press(dRow > 0 ? "ArrowDown" : dRow < 0 ? "ArrowUp" : dCol > 0 ? "ArrowRight" : "ArrowLeft");
      }
      throw new Error("arrow keys never reached the cell");
    };

    // the first arrow press starts from the middle of the board
    await expect(page.locator(".scr--sudoku .su-cell.is-sel")).toHaveCount(0);
    await page.keyboard.press("ArrowDown");
    expect(await selected()).toBe(40);

    // ---- place with a digit key ----
    const empties = clues.map((v, i) => (v === 0 ? i : -1)).filter((i) => i >= 0);
    const first = empties[0]!;
    await walkTo(first);
    await page.keyboard.press(`Digit${solution[first]}`);
    await expect(cell(page, first)).toHaveAttribute("data-value", String(solution[first]));
    await expect(progress(page)).toHaveText(`${given + 1}/81`);

    // ---- notes: Shift+digit in digit mode; M = note mode, N = digit mode ----
    const board = await readBoard(page);
    const noteCell = board.findIndex((v) => v === 0);
    await walkTo(noteCell);
    await page.keyboard.press("Shift+Digit4");
    await expect(cell(page, noteCell).locator('.su-note[data-n="4"]')).toHaveCount(1);
    // the selected cell's digit lights up inside the notes too (same-number highlight)
    const four = (await readBoard(page)).findIndex((v) => v === 4);
    if (four >= 0) {
      await walkTo(four);
      await expect(cell(page, noteCell).locator('.su-note.is-hot[data-n="4"]')).toHaveCount(1);
      await walkTo(noteCell);
      await expect(page.locator(".scr--sudoku .su-note.is-hot")).toHaveCount(0);
    }
    await expect(mode(page, "숫자")).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("KeyM");
    await expect(mode(page, "메모")).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("KeyM"); // M again keeps note mode (it is not a toggle)
    await expect(mode(page, "메모")).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Digit7");
    await expect(cell(page, noteCell).locator('.su-note[data-n="7"]')).toHaveCount(1);
    await page.keyboard.press("Digit7");
    await expect(cell(page, noteCell).locator('.su-note[data-n="7"]')).toHaveCount(0);
    await expect(cell(page, noteCell)).not.toHaveAttribute("data-value", /.+/);
    // Backspace erases the cell's notes
    await page.keyboard.press("Backspace");
    await expect(cell(page, noteCell).locator(".su-note[data-n]")).toHaveCount(0);
    await page.keyboard.press("KeyN");
    await expect(mode(page, "숫자")).toHaveAttribute("aria-checked", "true");
    await expect(statusTitle(page)).toHaveText("실수 0/3");

    // ---- digit-first: no cell selected → the digit is armed, cells take it ----
    await page.keyboard.press("Escape");
    await expect(page.locator(".scr--sudoku .su-cell.is-sel")).toHaveCount(0);
    const now = await readBoard(page);
    const next = now.findIndex((v) => v === 0);
    const digit = solution[next]!;
    await page.keyboard.press(`Digit${digit}`);
    await expect(key(page, digit)).toHaveAttribute("aria-pressed", "true");
    // every cell that already holds the armed digit is highlighted
    await expect(page.locator(".scr--sudoku .su-cell.is-same")).toHaveCount(now.filter((v) => v === digit).length);
    await cell(page, next).click();
    await expect(cell(page, next)).toHaveAttribute("data-value", String(digit));
    await expect(progress(page)).toHaveText(`${given + 2}/81`);
    await page.keyboard.press("Escape");
    await expect(key(page, digit)).toHaveAttribute("aria-pressed", "false");

    // ---- a filled cell keeps my place: tap it, press a digit (that arms the
    // digit and lets go of the selection), then an arrow moves on from THAT
    // cell — it used to jump to the centre ----
    const latest = await readBoard(page);
    const filled = latest.findIndex((v, i) => v !== 0 && i % 9 < 8 && Math.floor(i / 9) < 8 && i !== 40 && i + 1 !== 40);
    const armable = solution.find((d, i) => latest[i] === 0)!;
    await cell(page, filled).click();
    await expect(cell(page, filled)).toHaveClass(/is-sel/);
    await page.keyboard.press(`Digit${armable}`);
    await expect(key(page, armable)).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".scr--sudoku .su-cell.is-sel")).toHaveCount(0);
    await page.keyboard.press("ArrowRight");
    expect(await selected()).toBe(filled + 1);
    await expect(key(page, armable)).toHaveAttribute("aria-pressed", "false");
    // Esc lets go of the selection too, not of the place
    await page.keyboard.press("Escape");
    await expect(page.locator(".scr--sudoku .su-cell.is-sel")).toHaveCount(0);
    await page.keyboard.press("ArrowDown");
    expect(await selected()).toBe(filled + 1 + 9);

    // ---- H spends one of my hints on a cell ----
    await expect(page.locator(".scr--sudoku .su-hint")).toHaveText("힌트 3");
    await page.keyboard.press("KeyH");
    await expect(page.locator(".scr--sudoku .su-hint")).toHaveText("힌트 2");
    await expect(progress(page)).toHaveText(`${given + 3}/81`);
    expect(await filledCount(page)).toBe(given + 3);
    await expect(statusTitle(page)).toHaveText("실수 0/3");

    await closeAll(contexts);
  });

  test("lobby options reach the game; the mistake limit knocks one out; the last solver finishing ends it with a ranking", async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const { contexts, pages } = await openSeats(browser, 2);
    const [host, guest] = pages as [Page, Page];

    // the guest reads the options card but cannot change it
    await expect(guest.locator(".su-lobby")).toBeVisible();
    await expect(guest.locator(".su-lobby__edit")).toHaveCount(0);
    await host.locator(".su-lobby__edit").click();
    const sheet = host.locator(".su-setup");
    await sheet.getByRole("radio", { name: "쉬움" }).click();
    await sheet.getByRole("radio", { name: "5", exact: true }).click();
    await sheet.getByRole("button", { name: "줄이기" }).click();
    await sheet.locator(".ui-sheet__foot .ui-btn").click();
    await expect(host.locator(".su-lobby__difficulty")).toHaveText("쉬움");
    await expect(guest.locator(".su-lobby__difficulty")).toHaveText("쉬움");
    await expect(guest.locator(".su-lobby__chips")).toContainText(/실수.*5/);

    await startSudoku(pages);
    for (const page of pages) {
      await expect(page.locator(".scr--sudoku .gf-top__title")).toHaveText("스도쿠 · 쉬움");
      await expect(statusTitle(page)).toHaveText("실수 0/5");
      await expect(page.locator(".scr--sudoku .su-hint")).toHaveText("힌트 2");
    }

    const clues = await readBoard(host);
    const solution = solve(clues);
    const given = clues.filter((v) => v !== 0).length;

    // ---- one correct cell for the host, then five distinct mistakes: out ----
    const first = clues.findIndex((v) => v === 0);
    await cell(host, first).click();
    await key(host, solution[first]!).click();
    await expect(cell(host, first)).toHaveAttribute("data-value", String(solution[first]));
    const used: number[] = [];
    for (let n = 1; n <= 5; n += 1) {
      const wrong = findWrong(await readBoard(host), solution, used);
      used.push(wrong.index);
      await cell(host, wrong.index).click();
      await key(host, wrong.value).click();
      if (n < 5) await expect(statusTitle(host)).toHaveText(`실수 ${n}/5`);
    }
    await expect(statusTitle(host)).toHaveText("탈락");
    await expect(host.locator(".scr--sudoku .gf-status")).toContainText("1명 푸는 중");
    await expect(guest.locator(".gf-seat", { hasText: "호스트" })).toContainText("탈락");
    // knocked out: the pad is gone, the standings open on my own frozen board
    await expect(host.locator(".scr--sudoku .su-key")).toHaveCount(0);
    await expect(host.locator(".gf-watch__view .su-board--watch")).toBeVisible();
    await expect(guest.locator(".gf-watch")).toHaveCount(0);
    // the guest's board, live: one more digit shows up on the host's screen
    await host.getByRole("button", { name: "지영 판 보기" }).click();
    const watched = host.locator(".gf-watch__view .su-cell[data-value]");
    const before = await watched.count();
    // the guest plays on
    await expect(statusTitle(guest)).toHaveText("실수 0/5");
    await expect(guest.locator(".scr--sudoku")).toBeVisible();

    // ---- the guest solves the whole board (digit keys) → the game ends ----
    const todo = clues.map((v, i) => (v === 0 ? i : -1)).filter((i) => i >= 0);
    await cell(guest, todo[0]!).click();
    await guest.keyboard.press(`Digit${solution[todo[0]!]}`);
    await expect(watched).toHaveCount(before + 1);
    for (const [n, i] of todo.entries()) {
      if (n === 0) continue;
      await cell(guest, i).click();
      await guest.keyboard.press(`Digit${solution[i]}`);
      // the last digit ends the game: the board gives way to the results
      if (n < todo.length - 1) await expect(cell(guest, i)).toHaveAttribute("data-value", String(solution[i]));
      if (n === todo.length - 2) await expect(statusTitle(guest)).toHaveText("실수 0/5");
    }

    // the room moves to the results: the finisher wins, the knocked-out player is below
    for (const page of pages) {
      await expect(page.locator(".scr--results")).toBeVisible({ timeout: 10_000 });
      await expect(page.locator(".results-headline")).toHaveText("지영 우승!");
      await expect(page.locator(".results-summary")).toContainText("쉬움");
      await expect(page.locator(".result-row", { hasText: "지영" })).toContainText(/\d+:\d\d/);
      await expect(page.locator(".result-row", { hasText: "호스트" })).toContainText("탈락");
      await expect(page.locator(".result-row", { hasText: "호스트" })).toContainText("실수 5");
    }
    const rows = await host.locator(".result-row").allInnerTexts();
    expect(rows[0]).toContain("지영");
    expect(given).toBeGreaterThan(16);

    await closeAll(contexts);
  });

  test("no accidental mistakes: double tap, one-shot armed digit; stop vote ranks by cells filled", async ({
    browser,
  }) => {
    const { contexts, pages } = await openSeats(browser, 2);
    const [host, guest] = pages as [Page, Page];
    await startSudoku(pages);
    const clues = await readBoard(host);
    const solution = solve(clues);
    const empties = clues.map((v, i) => (v === 0 ? i : -1)).filter((i) => i >= 0);
    const armedKeys = (page: Page) => page.locator('.scr--sudoku .su-key[aria-pressed="true"]');

    // ---- a double tap keeps the cell selected, so the digit goes into it ----
    const a = empties[0]!;
    await cell(host, a).dblclick();
    await expect(cell(host, a)).toHaveClass(/is-sel/);
    await key(host, solution[a]!).click();
    await expect(cell(host, a)).toHaveAttribute("data-value", String(solution[a]));
    await expect(armedKeys(host)).toHaveCount(0);

    // ---- an armed digit says so and has a way out ----
    await host.keyboard.press("Escape");
    const b = empties[1]!;
    await key(host, solution[b]!).click();
    await expect(armedKeys(host)).toHaveCount(1);
    const disarm = host.locator(".scr--sudoku .su-disarm");
    await expect(disarm).toHaveText(`${solution[b]} 취소`);
    await disarm.click();
    await expect(armedKeys(host)).toHaveCount(0);
    await expect(host.locator(".scr--sudoku .su-disarm")).toHaveCount(0);

    // ---- one shot: it goes into ONE cell, the next tap only selects ----
    await key(host, solution[b]!).click();
    await cell(host, b).click();
    await expect(cell(host, b)).toHaveAttribute("data-value", String(solution[b]));
    await expect(armedKeys(host)).toHaveCount(0);
    const c = empties[2]!;
    await cell(host, c).click();
    await expect(cell(host, c)).toHaveClass(/is-sel/);
    await expect(cell(host, c)).not.toHaveAttribute("data-value", /.+/);
    await expect(statusTitle(host)).toHaveText("실수 0/3");

    // ---- a puzzle nobody wants to finish: anyone calls the vote, the board stays usable ----
    await host.getByRole("button", { name: "메뉴", exact: true }).click();
    await host.locator('[role="menuitem"][data-item="endVote"]').click();
    await expect(guest.locator(".gf-vote")).toBeVisible();
    const d = empties[3]!;
    await cell(guest, d).click();
    await expect(cell(guest, d)).toHaveClass(/is-sel/);
    await guest.locator(".gf-vote__yes").click();
    // stopped early: whoever filled more ranks first
    for (const page of pages) {
      await expect(page.locator(".scr--results")).toBeVisible({ timeout: 10_000 });
      await expect(page.locator(".results-headline")).toHaveText("호스트 우승!");
      await expect(page.locator(".results-summary")).toContainText("투표로 종료");
      await expect(page.locator(".result-row", { hasText: "호스트" })).toContainText(`${clues.filter((v) => v !== 0).length + 2}/81`);
    }

    // ---- "한 판 더": straight into a new board, without an error toast ----
    await host.locator(".results-replay").click();
    for (const page of pages) await expect(page.locator(".scr--sudoku .su-board")).toBeVisible({ timeout: 10_000 });
    await host.waitForTimeout(600);
    await expect(host.locator(".ui-toast")).toHaveCount(0);

    await closeAll(contexts);
  });

  test("the board is a square that fits every size without scrolling, and the pad stays reachable", async ({ browser }) => {
    const { contexts, pages } = await openSeats(browser, 1);
    const page = pages[0]!;
    await startSudoku(pages);

    const measure = () =>
      page.evaluate(() => {
        const board = document.querySelector(".su-board")!.getBoundingClientRect();
        const reachable = (selector: string) =>
          [...document.querySelectorAll(selector)].every((el) => {
            const r = el.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return hit !== null && el.contains(hit);
          });
        const scrollers = [...document.querySelectorAll(".scr--sudoku, .scr--sudoku *")].filter((el) => {
          const style = getComputedStyle(el);
          const scrolls = (v: string) => v === "auto" || v === "scroll";
          return (
            (scrolls(style.overflowY) && el.scrollHeight - el.clientHeight > 1) ||
            (scrolls(style.overflowX) && el.scrollWidth - el.clientWidth > 1)
          );
        }).length;
        const minKey = Math.min(
          ...[...document.querySelectorAll(".su-key, .su-erase, .su-hint, .su-modes .ui-seg__opt")].map((el) => {
            const r = el.getBoundingClientRect();
            return Math.min(r.width, r.height);
          }),
        );
        return {
          width: board.width,
          height: board.height,
          inside: board.left >= 0 && board.top >= 0 && board.right <= innerWidth + 0.5 && board.bottom <= innerHeight + 0.5,
          pageOverflow:
            document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight,
          scrollers,
          cells: reachable(".su-cell"),
          pad: reachable(".su-key, .su-erase, .su-hint"),
          minKey,
        };
      });

    const sides: Record<string, number> = {};
    for (const [name, width, height] of [
      ["phone", 390, 844],
      ["landscape", 568, 320],
      ["tablet", 820, 1180],
      ["wide", 1440, 900],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(page.locator(".gf")).toHaveAttribute("data-band", name);
      await page.waitForTimeout(150);
      const m = await measure();
      expect(Math.abs(m.width - m.height), `${name}: the board is square`).toBeLessThan(1.5);
      expect(m.inside, `${name}: the board is inside the viewport`).toBe(true);
      expect(m.pageOverflow, `${name}: the page does not overflow`).toBe(false);
      expect(m.scrollers, `${name}: nothing scrolls`).toBe(0);
      expect(m.cells, `${name}: every cell can be tapped`).toBe(true);
      expect(m.pad, `${name}: every pad key can be tapped`).toBe(true);
      expect(m.minKey, `${name}: pad keys are touch-sized`).toBeGreaterThanOrEqual(44);
      sides[name] = m.width;
    }
    // "as large as the viewport allows": it uses the short side it is given
    expect(sides.phone!).toBeGreaterThan(330);
    expect(sides.landscape!).toBeGreaterThan(230);
    expect(sides.tablet!).toBeGreaterThan(sides.phone!);
    expect(sides.wide!).toBeGreaterThan(600);

    await closeAll(contexts);
  });
});

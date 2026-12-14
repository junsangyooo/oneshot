import { expect, test } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import { closeAll, createRoom, joinRoom, nicknameInput, openSeats, pickGame, toast } from "./helpers/room";

/* Resume (seat takeover) and the host's nudge / skip.
   Contract: join page `.join-resume` (+ `.join-resume__go` primary, `.join-go`
   secondary), state page heading for SEAT_TAKEN_OVER, frame status line
   `.gf-wait` (offline clock) → `.gf-nudge` / `.gf-skip`, seat menu
   `.gf-seatmenu__nudge` / `.gf-seatmenu__skip` (disabled with a countdown). */

test("resume on another device: same seat, and the old device lands on the taken-over page", async ({ browser }) => {
  const hostContext = await browser.newContext();
  const oldContext = await browser.newContext();
  const host = await hostContext.newPage();
  const oldDevice = await oldContext.newPage();
  const code = await createRoom(host, "지은");
  await joinRoom(oldDevice, code, "민수");
  await expect(host.locator(".seat-grid .ui-seat")).toHaveCount(2);

  // the old device drops off (tab closed / phone asleep): the seat stays, offline
  await oldDevice.goto("about:blank");
  await expect(host.locator(".seat-grid .ui-seat.is-off")).toHaveCount(1, { timeout: 10_000 });

  // another device types the same name: it is offered the seat
  const newContext = await browser.newContext();
  const newDevice = await newContext.newPage();
  await newDevice.goto(`/r/${code}`);
  await nicknameInput(newDevice).fill("하준");
  await expect(newDevice.locator(".join-resume")).toHaveCount(0);
  await nicknameInput(newDevice).fill("민수");
  await expect(newDevice.locator(".join-resume")).toBeVisible({ timeout: 10_000 });
  await expect(newDevice.locator(".join-resume")).toContainText("민수님인가요?");
  // resume is the primary action; joining fresh is the secondary one and says what it means
  await expect(newDevice.locator(".join-resume__go")).toHaveText("이어하기");
  await expect(newDevice.locator(".join-go")).toHaveText("새로 참여");
  await expect(newDevice.locator(".join-hint")).toHaveText("새로 참여하면 이름은 민수2");
  // keyboard path: Enter = resume (the primary), not a fresh "민수2"
  await nicknameInput(newDevice).press("Enter");

  await expect(newDevice.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  expect(new URL(newDevice.url()).pathname).toBe(`/r/${code}`);
  // still two seats, the same name, back online — and the room was told
  await expect(host.locator(".seat-grid .ui-seat")).toHaveCount(2);
  await expect(host.locator(".seat-grid .ui-seat.is-off")).toHaveCount(0);
  await expect(host.locator(".seat-grid")).not.toContainText("민수2");
  await expect(toast(host)).toContainText("다른 기기에서 접속");
  await expect(newDevice.locator(".ui-seat.is-me")).toContainText("민수");

  // the old device comes back with its old token: it is told, not let in
  await oldDevice.goto(`/r/${code}`);
  await expect(oldDevice.getByRole("heading", { name: "다른 기기에서 이어하는 중" })).toBeVisible({ timeout: 10_000 });
  // the machine code stays off the screen (page root attribute only)
  await expect(oldDevice.locator(".scr--state")).toHaveAttribute("data-code", "SEAT_TAKEN_OVER");
  await expect(oldDevice.locator(".state-code")).toHaveCount(0);
  await expect(host.locator(".seat-grid .ui-seat")).toHaveCount(2);
  // its token is void: a reload offers a normal join, never the seat
  await oldDevice.getByRole("button", { name: "홈으로" }).click();
  await expect(oldDevice.locator(".scr--home, .scr--join").first()).toBeVisible();

  await newContext.close();
  await oldContext.close();
  await hostContext.close();
});

test("joining fresh with a dropped seat's name sits a second person down", async ({ browser }) => {
  const { contexts, pages, code } = await openSeats(browser, ["지은", "민수"]);
  const [host, old] = pages as [Page, Page];
  await old.goto("about:blank");
  await expect(host.locator(".seat-grid .ui-seat.is-off")).toHaveCount(1, { timeout: 10_000 });

  const fresh = await (await browser.newContext()).newPage();
  await fresh.goto(`/r/${code}`);
  await nicknameInput(fresh).fill("민수");
  await expect(fresh.locator(".join-resume")).toBeVisible({ timeout: 10_000 });
  await fresh.locator(".join-go").click();
  await expect(fresh.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  await expect(host.locator(".seat-grid .ui-seat")).toHaveCount(3);
  await expect(fresh.locator(".ui-seat.is-me")).toContainText("민수2");

  await fresh.context().close();
  await closeAll(contexts);
});

/* all out with no turn timer: the host may skip a dropped player after 10s,
   and nudge (then skip) an idle one after 60s */
const startUntimedAllout = async (pages: Page[]) => {
  const host = pages[0]!;
  await pickGame(host, "올아웃");
  await host.locator(".lobby-start").click();
  await expect(host.locator(".scr--allout .gf-setup--host")).toBeVisible({ timeout: 10_000 });
  await host.locator(".scr--allout").getByRole("radio", { name: "무제한", exact: true }).click();
  await host.locator(".ao-start").click();
  for (const page of pages) await expect(page.locator(".ao-hand .ao-card").first()).toBeVisible({ timeout: 10_000 });
};

/** make it a guest's turn: while the host holds the turn, the host draws.
    "A guest's turn" is read off the status line ("민수 차례"), never off a
    missing dock: the dock is also folded away for the 2s the server takes to
    auto-pass an unplayable drawn card, while the turn is still the host's. */
const GUEST_TURN = /^(민수|하준) 차례$/;
const untilGuestTurn = async (host: Page): Promise<void> => {
  const title = host.locator(".gf-status__title");
  for (let i = 0; i < 20; i += 1) {
    if (GUEST_TURN.test((await title.innerText()).trim())) return;
    const pass = host.locator(".ao-pass");
    const draw = host.locator(".ao-draw");
    if ((await pass.count()) && (await pass.isEnabled())) await pass.click();
    else if ((await draw.count()) && (await draw.isEnabled())) await draw.click();
    await host.waitForTimeout(500);
  }
  await expect(title).toHaveText(GUEST_TURN, { timeout: 10_000 });
};

test("host skips a dropped player once the 10s grace has passed", async ({ browser }) => {
  test.setTimeout(90_000);
  const { contexts, pages } = await openSeats(browser, ["지은", "민수", "하준"]);
  const [host] = pages as [Page, Page, Page];
  await startUntimedAllout(pages);
  await untilGuestTurn(host);

  // exactly one turn marker, and it is not the host
  await expect(host.locator(".gf-seat.is-turn, .ao-seat .is-turn")).toHaveCount(1);
  const actorName = (await host.locator(".gf-status__title").innerText()).trim();
  const actor = pages.find((_, i) => i > 0 && actorName.includes(["지은", "민수", "하준"][i]!))!;
  expect(actor, `the status line names the actor: ${actorName}`).toBeTruthy();
  const name = actor === pages[1] ? "민수" : "하준";

  // no skip while the actor is simply thinking
  await expect(host.locator(".gf-skip")).toHaveCount(0);
  await expect(host.locator(".gf-wait")).toHaveCount(0);

  // the actor drops: the host sees who, a running offline clock, and no skip yet
  await actor.goto("about:blank");
  await expect(host.locator(".gf-status__title")).toHaveText(`${name} 끊김`, { timeout: 10_000 });
  await expect(host.locator(".gf-wait")).toContainText("끊김 0:0");
  await expect(host.locator(".gf-skip")).toHaveCount(0);
  // a guest never gets the host's controls
  const bystander = pages.find((p, i) => i > 0 && p !== actor)!;
  await expect(bystander.locator(".gf-wait, .gf-skip, .gf-nudge")).toHaveCount(0);

  // after the grace the clock turns into the skip button, and it works
  await expect(host.locator(".gf-skip")).toBeVisible({ timeout: 15_000 });
  await host.locator(".gf-skip").click();
  await expect(host.locator(".gf-status__title")).not.toHaveText(`${name} 끊김`, { timeout: 10_000 });
  await expect(toast(bystander)).toContainText("건너뜀");

  await closeAll(contexts);
});

test("host nudges an idle player after 60s: only that player is buzzed", async ({ browser }) => {
  test.setTimeout(150_000);
  // a phone: the seats are the frame's own display, so the host can open the seat menu
  const { contexts, pages } = await openSeats(browser, ["지은", "민수"], { viewport: { width: 390, height: 844 } });
  const [host, guest] = pages as [Page, Page];
  await startUntimedAllout(pages);
  await untilGuestTurn(host);
  await expect(host.locator(".ao-play")).toHaveCount(0);

  // before the grace: nothing in the status line; the seat menu shows both
  // actions locked with their countdown
  await expect(host.locator(".gf-nudge, .gf-skip")).toHaveCount(0);
  await host.locator('.gf-seat.is-pressable:not(.is-me)').first().click();
  await expect(host.locator(".gf-seatmenu__nudge")).toBeDisabled();
  await expect(host.locator(".gf-seatmenu__skip")).toBeDisabled();
  await expect(host.locator(".gf-seatmenu__skip")).toContainText(/건너뛰기 · 0:\d\d/);
  await host.locator(".gf-seatmenu").getByRole("button", { name: "닫기" }).last().click();

  await expect(host.locator(".gf-nudge")).toBeVisible({ timeout: 75_000 });
  await expect(host.locator(".gf-status__title")).toHaveText("민수 응답 없음");
  await host.locator(".gf-nudge").click();
  await expect(toast(guest)).toHaveText("내 차례 · 방장이 기다리는 중", { timeout: 10_000 });
  await expect(toast(host)).toHaveCount(0);
  // still the guest's turn — a nudge moves nothing
  await expect(guest.locator(".ao-play, .ao-draw").first()).toBeVisible();

  await closeAll(contexts);
});

/* A socket that drops while the page stays open (Wi-Fi blip, train tunnel).
   Every socket is kept so the test can drop one with an abnormal close code;
   going offline first makes the store's 2 s relink attempts fail meanwhile.
   (`context.setOffline` alone does not close an open websocket.) */
const keepSockets = (context: BrowserContext) =>
  context.addInitScript(() => {
    const Native = window.WebSocket;
    const kept: WebSocket[] = [];
    (window as unknown as { __sockets: WebSocket[] }).__sockets = kept;
    window.WebSocket = class extends Native {
      constructor(...args: ConstructorParameters<typeof WebSocket>) {
        super(...args);
        kept.push(this);
      }
    } as typeof WebSocket;
  });
const dropLink = async (context: BrowserContext, page: Page) => {
  await context.setOffline(true);
  await page.evaluate(() => {
    for (const ws of (window as unknown as { __sockets: WebSocket[] }).__sockets) if (ws.readyState <= 1) ws.close(3999);
  });
};

test("a dropped link in the lobby says so, locks the start, and 'go home' keeps the seat", async ({ browser }) => {
  test.setTimeout(60_000);
  const hostContext = await browser.newContext();
  const guestContext = await browser.newContext();
  await keepSockets(hostContext);
  await keepSockets(guestContext);
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();
  const code = await createRoom(host, "지은");
  await joinRoom(guest, code, "민수");
  await pickGame(host, "왕게임");
  await expect(host.locator(".lobby-start")).toBeEnabled();

  // the host's link drops: the top bar says so and the start cannot be pressed
  // (before, the button stayed live and a press went nowhere)
  await dropLink(hostContext, host);
  await expect(host.locator(".hub-reconnect")).toContainText("다시 연결 중");
  await expect(host.locator(".lobby-start")).toBeDisabled();
  await hostContext.setOffline(false);
  await expect(host.locator(".hub-reconnect")).toHaveCount(0, { timeout: 15_000 });
  await expect(host.locator(".lobby-start")).toBeEnabled({ timeout: 10_000 });

  // the guest's link drops and they stop waiting: home, but the seat stays
  await dropLink(guestContext, guest);
  await expect(guest.locator(".hub-reconnect")).toBeVisible();
  await guest.locator(".hub-reconnect__home").click();
  await expect(guest.locator(".scr--home")).toBeVisible();
  expect(new URL(guest.url()).pathname).toBe("/");
  await guestContext.setOffline(false);
  await expect(host.locator(".seat-grid .ui-seat")).toHaveCount(2);
  await expect(host.locator(".seat-grid .ui-seat.is-off")).toHaveCount(1, { timeout: 10_000 });

  // same name from the invite link → resume (Enter = the primary), same seat
  await guest.goto(`/r/${code}`);
  await nicknameInput(guest).fill("민수");
  await expect(guest.locator(".join-resume")).toBeVisible();
  await nicknameInput(guest).press("Enter");
  await expect(guest.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  expect(new URL(guest.url()).pathname).toBe(`/r/${code}`);
  await expect(host.locator(".seat-grid .ui-seat")).toHaveCount(2);
  await expect(host.locator(".seat-grid .ui-seat.is-off")).toHaveCount(0, { timeout: 10_000 });
  await expect(host.locator(".seat-grid")).not.toContainText("민수2");

  await closeAll([hostContext, guestContext]);
});

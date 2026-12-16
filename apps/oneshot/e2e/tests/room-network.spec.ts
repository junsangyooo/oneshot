import { expect, test } from "@playwright/test";
import type { Browser, BrowserContext, Page, WebSocketRoute } from "@playwright/test";
import { closeAll, createRoom, gameContext, joinRoom, openGameMenu, pickGame, toast } from "./helpers/room";

/* Getting the seat back, and giving it up, when the link goes away (§9-8b):
   - a server restart (close 4105) whose room is gone → the "room ended" page;
   - a matchmaker that never answers → the banner gives up within 35 s;
   - [방 나가기] while the link is down → home now, the room hears it later;
   - [한 판 더] is one message.
   The socket is driven through routeWebSocket: `drop()` closes it the way a
   restart / a lost network does, without touching the shared test server. */

const PHONE = { viewport: { width: 390, height: 844 } };

type Link = {
  /** close this page's socket (both ends) with `code` */
  drop: (code?: number) => void;
  /** frames this page sent since `mark()` */
  sentSince: (mark: number) => string[];
  mark: () => number;
};

/** proxy every socket of the context, keeping the latest one by the hand */
const wireLink = async (context: BrowserContext): Promise<Link> => {
  const frames: string[] = [];
  let latest: { page: WebSocketRoute; server: WebSocketRoute } | null = null;
  await context.routeWebSocket(/.*/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      frames.push(typeof message === "string" ? message : message.toString("latin1"));
      server.send(message);
    });
    server.onMessage((message) => ws.send(message));
    latest = { page: ws, server };
  });
  /* colyseus.js first tries `new WebSocket(url, {headers, protocols})` (Node)
     and falls back when the browser throws on it. Playwright's routed socket
     only fails later, so make it throw at once, like a browser. */
  await context.addInitScript(() => {
    const Routed = window.WebSocket;
    const Strict = function (url: string | URL, protocols?: string | string[]) {
      if (protocols !== undefined && typeof protocols !== "string" && !Array.isArray(protocols)) {
        throw new SyntaxError("protocols must be a string or a list");
      }
      return new Routed(url, protocols);
    } as unknown as typeof WebSocket;
    Object.assign(Strict, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
    (Strict as { prototype: WebSocket }).prototype = Routed.prototype;
    window.WebSocket = Strict;
  });
  return {
    drop: (code = 4999) => {
      const link = latest;
      if (!link) throw new Error("no socket yet");
      void link.server.close();
      void link.page.close({ code, reason: "" });
    },
    mark: () => frames.length,
    sentSince: (mark) => frames.slice(mark),
  };
};

/** one context per player, each socket wired before it connects; the first name creates the room */
const openLinked = async (browser: Browser, names: string[]) => {
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  const links: Link[] = [];
  let code = "";
  for (const name of names) {
    const context = await gameContext(browser, PHONE);
    links.push(await wireLink(context));
    contexts.push(context);
    const page = await context.newPage();
    if (pages.length === 0) code = await createRoom(page, name);
    else await joinRoom(page, code, name);
    pages.push(page);
  }
  return { contexts, pages, links };
};

const matchmake = "**/matchmake/**";

test("N1 a server restart that took the room with it ends on the 'room ended' page", async ({ browser }) => {
  const { contexts, pages, links } = await openLinked(browser, ["지은"]);
  const [host] = pages as [Page];
  const link = links[0]!;
  const oldCode = new URL(host.url()).pathname.split("/").pop();

  // after the restart the room is not there: every way back finds no room
  await host.route(matchmake, async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.continue();
    const body = JSON.parse(request.postData() ?? "{}") as Record<string, unknown>;
    await route.continue({ postData: JSON.stringify({ ...body, roomCode: "QQQQ" }) });
  });
  link.drop(4105); // CLOSE_CODES.serverRestart

  await expect(host.getByRole("heading", { name: "끝난 방" })).toBeVisible({ timeout: 15_000 });
  expect(new URL(host.url()).pathname).toBe("/");
  // [새 방 만들기] → a new room right away, under the same name (the server is back)
  await host.unroute(matchmake);
  await host.getByRole("button", { name: "새 방 만들기" }).click();
  await expect(host.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  const newCode = (await host.locator(".room-code").first().innerText()).trim();
  expect(newCode).not.toBe(oldCode);
  expect(new URL(host.url()).pathname).toBe(`/r/${newCode}`);
  await expect(host.locator(".scr--lobby")).toContainText("지은");
  await closeAll(contexts);
});

test("N2 a matchmaker that never answers: the banner gives up within 35 s, one attempt at a time", async ({ browser }) => {
  test.setTimeout(90_000);
  const { contexts, pages, links } = await openLinked(browser, ["지은"]);
  const [host] = pages as [Page];
  const link = links[0]!;

  // the matchmaker takes every request and never answers it
  const asked: number[] = [];
  await host.route(matchmake, (route) => {
    if (route.request().method() === "POST") asked.push(Date.now());
    // never fulfilled: the client's own timeout has to cut it off
  });
  const dropped = Date.now();
  link.drop();
  await expect(host.locator(".hub-reconnect")).toBeVisible({ timeout: 5000 });

  await expect(host.getByRole("heading", { name: "다시 연결 실패" })).toBeVisible({ timeout: 35_000 });
  const tookMs = Date.now() - dropped;
  expect(tookMs).toBeLessThan(35_000);
  expect(tookMs).toBeGreaterThan(25_000);
  // 8 s cut-off + 2 s pause: a handful of attempts, never a pile of them
  expect(asked.length).toBeGreaterThanOrEqual(1);
  expect(asked.length).toBeLessThanOrEqual(4);
  for (let i = 1; i < asked.length; i += 1) expect(asked[i]! - asked[i - 1]!).toBeGreaterThan(8_000);
  await closeAll(contexts);
});

test("N7 [방 나가기] while the link is down: home at once, the room hears it when the link is back", async ({ browser }) => {
  test.setTimeout(90_000);
  const { contexts, pages, links } = await openLinked(browser, ["지은", "민수", "하준"]);
  const [host, guest] = pages as [Page, Page, Page];
  await pickGame(host, "왕게임");
  await host.locator(".lobby-start").click();
  for (const page of pages) await expect(page.locator(".scr--king .gf-setup")).toBeVisible({ timeout: 10_000 });
  await expect(host.locator(".gf")).toHaveAttribute("data-count", "3");

  // the guest asks to leave; the link dies before the answer
  await openGameMenu(guest);
  await guest.locator('.gf-menu__item[data-item="leave"]').click();
  await expect(guest.locator(".gf-leave__go")).toBeVisible();
  await guest.route(matchmake, (route) => route.abort());
  links[1]!.drop();
  await expect(guest.locator(".gf-reconnect")).toBeVisible({ timeout: 5000 });
  await guest.locator(".gf-leave__go").click();

  // home now, the address too; the room has not heard it yet
  await expect(guest.locator(".scr--home")).toBeVisible({ timeout: 5000 });
  expect(new URL(guest.url()).pathname).toBe("/");
  expect(await guest.evaluate(() => localStorage.getItem("oneshot.pendingLeave"))).toBeTruthy();
  await expect(host.locator(".gf")).toHaveAttribute("data-count", "3");

  // the link is back: the next boot tells the room, which hears only "left"
  await guest.unroute(matchmake);
  await guest.reload();
  await expect(guest.locator(".scr--home")).toBeVisible();
  await expect(host.locator(".gf")).toHaveAttribute("data-count", "2", { timeout: 10_000 });
  await expect(toast(host)).toContainText("민수");
  await expect(toast(host)).toContainText("퇴장");
  await expect.poll(() => guest.evaluate(() => localStorage.getItem("oneshot.pendingLeave"))).toBeNull();
  // and the leaver is not seated again
  await expect(guest.locator(".scr--lobby, .gf")).toHaveCount(0);
  await closeAll(contexts);
});

test("[한 판 더] is one message: the server goes back and starts the same game", async ({ browser }) => {
  test.setTimeout(90_000);
  const { contexts, pages, links } = await openLinked(browser, ["지은", "민수"]);
  const [host, guest] = pages as [Page, Page];
  // roulette has no setup and ends by itself
  await pickGame(host, "룰렛");
  await host.locator(".lobby-start").click();
  for (const page of pages) await expect(page.locator(".scr--results")).toBeVisible({ timeout: 20_000 });

  const mark = links[0]!.mark();
  await host.locator(".results-replay").click();
  for (const page of [host, guest]) await expect(page.locator(".gf")).toBeVisible({ timeout: 10_000 });
  const sent = links[0]!.sentSince(mark);
  expect(sent.filter((frame) => frame.includes("room:replay"))).toHaveLength(1);
  expect(sent.filter((frame) => frame.includes("room:returnToLobby") || frame.includes("room:startGame"))).toHaveLength(0);
  await closeAll(contexts);
});

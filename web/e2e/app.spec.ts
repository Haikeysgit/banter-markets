import { expect, test, type Browser, type Page } from "@playwright/test";

// Against the real app with a fake chain and fixtures (server/src/e2e). Handles are unique per test.
let n = 0;
const handle = (p: string) => `${p}${Date.now() % 100000}${n++}`;

/** Sign up with a demo wallet and land on Home. */
async function signUp(page: Page, h: string, next?: string) {
  await page.goto(next ? `/start?next=${encodeURIComponent(next)}` : "/start");
  await page.getByLabel("Handle").fill(h);
  await page.getByRole("button", { name: "Try with a demo wallet instead" }).click();
  await page.getByRole("button", { name: "Let's go" }).click();
}

async function newUser(browser: Browser, prefix: string, next?: string) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const h = handle(prefix);
  await signUp(page, h, next);
  return { page, h };
}

/** Create a circle and return its invite link and chat URL. */
async function newCircle(page: Page, name: string) {
  await page.goto("/circles?new=1");
  await page.getByLabel("Circle name").fill(name);
  await page.getByRole("button", { name: "Create circle" }).click();
  const link = (await page.locator(".addr-box").textContent())!.trim();
  await page.getByRole("button", { name: "Open circle" }).click();
  await expect(page).toHaveURL(/\/c\//);
  return { link, url: page.url() };
}

async function say(page: Page, text: string) {
  const box = page.getByRole("textbox", { name: "Message" });
  await box.fill(text);
  await box.press("Escape");
  await page.getByRole("button", { name: "Send" }).click();
}

/** Ask BanterAI for a market and open it on-chain. */
async function liveMarket(page: Page, claim = "@BanterAI Saka will score") {
  await say(page, claim);
  await page.getByRole("button", { name: "Create market" }).click();
  await expect(page.locator(".card.mk:not(.draft)").last()).toBeVisible();
}

test("invite_link_joins_circle", async ({ browser }) => {
  const a = await newUser(browser, "ada");
  const { link } = await newCircle(a.page, "Yaba Ballers");
  const path = new URL(link).pathname;
  // A friend opens the link signed out: sign up first, then straight into the circle.
  const b = await newUser(browser, "tunde", path);
  await expect(b.page).toHaveURL(/\/c\//);
  await expect(b.page.locator(".bar h1")).toHaveText("Yaba Ballers");
  await expect(b.page.locator(".bar p")).toContainText("2 members");
});

test("two_users_see_odds_update_within_3s", async ({ browser }) => {
  const a = await newUser(browser, "ada");
  const { link, url } = await newCircle(a.page, "Odds Watch");
  const b = await newUser(browser, "tunde", new URL(link).pathname);
  await a.page.goto(url);
  await liveMarket(a.page);
  const bChance = b.page.locator(".card.mk:not(.draft) .chance b").last();
  await expect(bChance).toHaveText("50%");
  // Ada bets the maximum on YES; Tunde's screen moves within 3 seconds.
  await a.page.getByRole("button", { name: /^Yes/ }).last().click();
  await a.page.getByLabel("Amount in dollars").fill("500");
  await a.page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(a.page.getByText("You're in.")).toBeVisible();
  await expect(bChance).not.toHaveText("50%", { timeout: 3000 });
  await expect(b.page.getByText(new RegExp(`@${a.h} took YES`))).toBeVisible({ timeout: 3000 });
});

test("bet_sheet_shows_locked_payout_equal_to_event_shares", async ({ browser }) => {
  const a = await newUser(browser, "ada");
  await newCircle(a.page, "Payout Check");
  await liveMarket(a.page);
  await a.page.getByRole("button", { name: /^Yes/ }).last().click();
  await a.page.getByLabel("Amount in dollars").fill("10");
  await expect(a.page.locator(".win b")).toHaveText(/^\$\d+\.\d\d$/); // the live quote has arrived
  const quoted = (await a.page.locator(".win b").textContent())!.trim();
  expect(quoted).toMatch(/^\$\d+\.\d\d$/);
  await a.page.getByRole("button", { name: "Confirm", exact: true }).click();
  // The payout the sheet promised is the one locked on-chain and the one the card shows.
  await expect(a.page.getByText(`Payout locked: ${quoted} if YES.`)).toBeVisible();
  await a.page.getByRole("button", { name: "Back to chat" }).click();
  await expect(a.page.locator(".mine").last()).toContainText(`YES $10.00 · pays ${quoted}`);
});

test("a_dropped_connection_never_charges_twice", async ({ browser }) => {
  const a = await newUser(browser, "ada");
  await newCircle(a.page, "Bad Network");
  await liveMarket(a.page);
  // The first bet reaches the server, but its answer never comes back to the phone.
  let sends = 0;
  await a.page.route("**/api/bets/submit", async (r) => {
    if (sends++ > 0) return r.continue();
    await r.fetch();
    await r.abort("connectionreset");
  });
  await a.page.getByRole("button", { name: /^Yes/ }).last().click();
  await expect(a.page.locator(".win b")).toHaveText(/^\$\d+\.\d\d$/);
  await a.page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(a.page.getByText("You're in.")).toBeVisible({ timeout: 15_000 });
  expect(sends).toBe(2);
  await a.page.getByRole("button", { name: "Back to chat" }).click();
  await expect(a.page.locator(".mine").last()).toContainText("YES $10.00");
  await a.page.goto("/");
  await expect(a.page.getByText("$990.00").first()).toBeVisible();
});

test("create_race_shows_one_card", async ({ browser }) => {
  const a = await newUser(browser, "ada");
  const { link, url } = await newCircle(a.page, "Race Day");
  const b = await newUser(browser, "tunde", new URL(link).pathname);
  await a.page.goto(url);
  await say(a.page, "@BanterAI Saka will score");
  await expect(b.page.getByRole("button", { name: "Create market" })).toBeVisible();
  await expect(a.page.getByRole("button", { name: "Create market" })).toBeVisible();
  // Both tap Create at once: one market opens, and both see the same live card.
  await Promise.all([a.page.getByRole("button", { name: "Create market" }).click(), b.page.getByRole("button", { name: "Create market" }).click()]);
  for (const p of [a.page, b.page]) {
    await expect(p.locator(".card.mk:not(.draft)")).toHaveCount(1);
    await expect(p.locator(".card.mk.draft")).toHaveCount(0);
  }
  await expect(a.page.locator(".bar p")).toContainText("1 live market");
});

test("balance_eye_hides_all_balance_figures", async ({ browser }) => {
  const a = await newUser(browser, "ada");
  await expect(a.page.locator(".bal-val")).toHaveText("$1,000.00");
  await a.page.getByRole("button", { name: "Hide balance" }).click();
  await expect(a.page.locator(".bal-val")).toHaveText("••••••");
  await a.page.reload(); // remembered on this device
  await expect(a.page.locator(".bal-val")).toHaveText("••••••");
  await newCircle(a.page, "Eye Test");
  await liveMarket(a.page);
  await a.page.getByRole("button", { name: /^Yes/ }).last().click();
  await expect(a.page.locator(".facts").getByText("••••••")).toBeVisible(); // balance after
  await expect(a.page.getByText("$990.00")).toHaveCount(0);
});

test("amount_input_rejects_malformed", async ({ browser }) => {
  const a = await newUser(browser, "ada");
  await newCircle(a.page, "Typo Lads");
  await liveMarket(a.page);
  await a.page.getByRole("button", { name: /^Yes/ }).last().click();
  const amount = a.page.getByLabel("Amount in dollars");
  const confirm = a.page.getByRole("button", { name: "Confirm", exact: true });
  for (const bad of ["1,000", "10abc", "-5", "10.555", "0"]) {
    await amount.fill(bad);
    await expect(confirm, bad).toBeDisabled();
    await expect(a.page.locator(".sheet.on .err")).toBeVisible();
  }
  await amount.fill("600");
  await expect(a.page.locator(".sheet.on .err")).toHaveText("The most you can put on one market is $500.00.");
  await amount.fill("12.50");
  await expect(confirm).toBeEnabled();
});

test("passkey_sign_up_bet_and_sign_back_in", async ({ browser }) => {
  // A virtual authenticator stands in for the phone's secure hardware.
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  const h = handle("pk");
  await page.goto("/start");
  await page.getByLabel("Handle").fill(h);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Let's go" }).click();
  await expect(page.locator(".hello")).toContainText(`@${h}`);
  // Bet, signed by the passkey.
  await newCircle(page, "Passkey FC");
  await liveMarket(page);
  await page.getByRole("button", { name: /^Yes/ }).last().click();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(page.getByText("You're in.")).toBeVisible();
  // Log out, then back in with the same passkey: the server checks the signature for real.
  await page.goto("/profile");
  await page.getByRole("button", { name: "Log out" }).first().click();
  await page.locator(".sheet.on").getByRole("button", { name: "Log out" }).click();
  await expect(page).toHaveURL("http://localhost:5174/");
  await page.goto("/start?mode=signin");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/home/);
  await expect(page.locator(".hello")).toContainText(`@${h}`);

  // Trying the demo on the same phone never takes over the real account: Log in still means the passkey.
  const logOut = async () => {
    await page.goto("/profile");
    await page.getByRole("button", { name: "Log out" }).first().click();
    await page.locator(".sheet.on").getByRole("button", { name: "Log out" }).click();
    await expect(page).toHaveURL("http://localhost:5174/");
  };
  await logOut();
  await page.getByRole("button", { name: "Try the demo" }).click();
  await expect(page).toHaveURL(/\/c\//, { timeout: 30_000 });
  await logOut();
  await page.getByRole("link", { name: "Log in" }).click();
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.locator(".hello")).toContainText(`@${h}`);
  // The demo account isn't lost either: it has its own button.
  await logOut();
  await page.goto("/start?mode=signin");
  await page.getByRole("button", { name: "Go back to the demo account" }).click();
  await expect(page.locator(".hello")).toContainText("@guest_");
  // Phones that tried the demo before this was fixed have its key saved in the passkey's place.
  await logOut();
  await page.evaluate(() => {
    localStorage.setItem("banter.wallet", localStorage.getItem("banter.demo")!);
    localStorage.removeItem("banter.demo");
  });
  await page.goto("/start?mode=signin");
  if (process.env.SHOT_LOGIN) await page.setViewportSize({ width: 390, height: 844 }), await page.screenshot({ path: process.env.SHOT_LOGIN });
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.locator(".hello")).toContainText(`@${h}`);
});

test("shared_link_lets_a_friend_bet_without_joining_the_circle", async ({ browser }) => {
  const a = await newUser(browser, "ada");
  const { url } = await newCircle(a.page, "Share Lads");
  await liveMarket(a.page);
  await expect(a.page.getByRole("button", { name: /Share this market/ })).toBeVisible(); // only the creator sees it
  const marketId = await a.page.locator(".card.mk:not(.draft)").last().getAttribute("data-market");
  const { url: link } = await (await a.page.request.post(`/api/markets/${marketId}/share`)).json();
  const path = new URL(link).pathname;

  // A friend outside the circle opens the link signed out: sees the market, picks YES, signs up, comes back.
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(path);
  await expect(page.locator(".card.mk .mk-q")).toHaveText("Will Bukayo Saka score against Chelsea?");
  await page.getByRole("button", { name: /^Yes/ }).click();
  await expect(page).toHaveURL(/\/start\?next=/);
  await page.getByLabel("Handle").fill(handle("kemi"));
  await page.getByRole("button", { name: "Try with a demo wallet instead" }).click();
  await page.getByRole("button", { name: "Let's go" }).click();
  await expect(page).toHaveURL(new RegExp(path));
  await page.getByRole("button", { name: /^Yes/ }).click();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(page.getByText("You're in.")).toBeVisible();
  // Still not in the circle.
  await page.goto(url);
  await expect(page.getByText("You're not in this circle.")).toBeVisible();
});

test("newest_message_stays_above_the_message_box", async ({ browser }) => {
  const a = await newUser(browser, "ada");
  await newCircle(a.page, "Scrollers");
  for (let i = 0; i < 16; i++) {
    await say(a.page, `line ${i}`);
    await expect(a.page.getByText(`line ${i}`, { exact: true })).toBeVisible();
  }
  const bottom = async (s: string) => (await a.page.locator(s).last().boundingBox())!;
  await expect
    .poll(async () => {
      const m = await bottom(".msg.me");
      return m.y + m.height <= (await bottom(".composer")).y;
    })
    .toBe(true);
});

test("an_old_payout_is_never_shown_for_a_new_amount", async ({ browser }) => {
  const a = await newUser(browser, "ada");
  await newCircle(a.page, "Quoters");
  await liveMarket(a.page);
  await a.page.locator(".card.mk .yes").last().click();
  const payout = a.page.locator(".win b");
  const confirm = a.page.getByRole("button", { name: "Confirm", exact: true });
  await expect(payout).toContainText("$");
  await expect(confirm).toBeEnabled();
  // The next price is slow to arrive: the $10 payout must not stand in for $100.
  await a.page.route("**/quote?*", async (r) => {
    await new Promise((d) => setTimeout(d, 1_500));
    await r.continue();
  });
  await a.page.getByLabel("Amount in dollars").fill("100");
  await expect(payout).toHaveText("…", { timeout: 500 });
  await expect(confirm).toBeDisabled({ timeout: 500 });
  await expect(payout).toContainText("$1", { timeout: 5_000 });
  await expect(confirm).toBeEnabled();
});

test("group_info_scrolls_and_puts_you_and_the_owner_first", async ({ browser }) => {
  // 2026-12-22: with 19 members the list ran off the screen and couldn't be scrolled.
  const a = await newUser(browser, "owner");
  const { link, url } = await newCircle(a.page, "Big Circle");
  const code = new URL(link).pathname.split("/").pop();
  for (let i = 0; i < 11; i++) {
    const b = await newUser(browser, `m${i}`);
    await expect(b.page).toHaveURL(/\/home/); // signed up
    expect((await b.page.request.post(`/api/circles/join`, { data: { inviteCode: code } })).ok()).toBe(true);
    await b.page.context().close();
  }
  await a.page.setViewportSize({ width: 390, height: 640 });
  await a.page.goto(url);
  await a.page.getByRole("button", { name: "Group info" }).last().click();
  const panel = a.page.getByRole("dialog", { name: "Group info" });
  const rows = panel.locator(".gi-list li");
  await expect(rows).toHaveCount(8);
  await expect(rows.first()).toContainText("You");
  await expect(rows.first()).toContainText("Owner");
  await panel.getByRole("button", { name: "View all (4 more)" }).click();
  await expect(rows).toHaveCount(12);
  // The last thing in the panel can be reached, and the panel never outgrows the screen.
  await panel.getByRole("button", { name: "Leave group" }).scrollIntoViewIfNeeded();
  await expect(panel.getByRole("button", { name: "Leave group" })).toBeInViewport();
  expect((await panel.boundingBox())!.height).toBeLessThanOrEqual(640);
  // Search, then remove someone, with a confirmation.
  await panel.getByRole("button", { name: "Search" }).click();
  await panel.getByLabel("Search members").fill("m10");
  await expect(rows).toHaveCount(1);
  await rows.first().getByRole("button", { name: /^Remove/ }).click();
  await a.page.keyboard.press("Escape"); // closes the question, not the panel
  await expect(panel).toBeVisible();
  await rows.first().getByRole("button", { name: /^Remove/ }).click();
  await a.page.getByRole("button", { name: "Remove", exact: true }).last().click();
  await expect(panel.locator(".gi-hero")).toContainText("11 members");
});

test("log_out_sits_at_the_bottom_on_a_phone", async ({ browser }) => {
  const a = await newUser(browser, "ada");
  await expect(a.page).toHaveURL(/\/home/);
  await a.page.setViewportSize({ width: 440, height: 956 });
  await a.page.goto("/profile");
  const end = a.page.locator(".pf-end");
  const gap = async () => (await a.page.locator(".tabs").boundingBox())!.y - ((await end.boundingBox())!.y + (await end.boundingBox())!.height);
  await expect(end).toBeVisible();
  expect(await gap()).toBeGreaterThanOrEqual(0); // never under the tabs
  expect(await gap()).toBeLessThan(60); // and not floating in the middle
  // On a short phone it follows the content and can still be reached.
  await a.page.setViewportSize({ width: 360, height: 560 });
  await a.page.getByRole("button", { name: "Log out" }).first().scrollIntoViewIfNeeded();
  await a.page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  expect(await gap()).toBeGreaterThanOrEqual(0);
});

test("home_screen_card_shows_on_phones_once", async ({ browser }) => {
  const phone = async (userAgent: string) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, userAgent });
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
    await page.goto("/start");
    await page.getByLabel("Handle").fill(handle("pk"));
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Let's go" }).click();
    await expect(page).toHaveURL(/\/home/);
    return page;
  };
  const page = await phone("Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1");
  const card = page.locator(".install");
  await expect(card).toContainText("Add to Home Screen");
  await card.getByRole("button", { name: "Not now" }).click();
  await expect(card).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".bal")).toBeVisible();
  await expect(card).toHaveCount(0); // asked once, never again

  // A laptop never sees it, and the pieces a phone needs to install are really served.
  const laptop = await newUser(browser, "ada");
  await expect(laptop.page.locator(".bal")).toBeVisible();
  await expect(laptop.page.locator(".install")).toHaveCount(0);
  const manifest = await (await laptop.page.request.get("/manifest.webmanifest")).json();
  for (const i of manifest.icons) expect((await laptop.page.request.get(i.src)).headers()["content-type"]).toBe("image/png");
});

test("a_bet_on_home_shows_yes_and_no_without_scrolling", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await signUp(page, handle("ada"));
  await expect(page).toHaveURL(/home/);
  // Three circles above it, and the longest card we make: season-long, settled from one source.
  const circle = (n: number) => ({ id: `c${n}`, name: `Circle ${n}`, inviteCode: "x", ownerId: "o", isDemo: false, agentListens: true, members: 4, liveMarkets: 1, lastMessage: null });
  const none = { paidIn: "0", payout: "0" };
  const market = {
    id: "m1", creatorId: null, shared: false, circleId: null, question: "Will Manchester United be relegated from the Premier League?", kind: "season", ruleText: "YES if they finish in the bottom 3.", sourceMode: "single",
    closeAt: new Date(Date.now() + 150 * 86_400_000).toISOString(), status: "open", liquidity: "1", p0Bps: 5600, createdTx: null, season: { league: "Premier League", label: "2026-27" }, art: { badges: [{ name: "Manchester United" }] },
    yesBps: 5600, pot: "0", whoIsIn: [], betCount: 0, recentBets: [], mine: { yes: { paidIn: "500000000", payout: "890000000" }, no: none },
  };
  await page.route("**/api/circles", (r) => r.fulfill({ json: { circles: [1, 2, 3].map(circle) } }));
  await page.route("**/api/me/bets", (r) => r.fulfill({ json: { markets: [market] } }));
  await page.reload();
  const no = page.locator('[data-market="m1"]').getByRole("button", { name: /^No/ });
  await expect(no).toBeVisible();
  await page.waitForTimeout(500);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  const [button, bar] = [(await no.boundingBox())!, (await page.locator("nav").filter({ hasText: "Matchday" }).last().boundingBox())!];
  expect(button.y + button.height).toBeLessThanOrEqual(bar.y);
  await expect(page.locator('[data-market="m1"]')).toContainText("Single source"); // still said before anyone bets
});

test("no_text_box_makes_an_iphone_zoom_in", async ({ browser }) => {
  // Safari on iPhone zooms the whole page when a focused text box is under 16px.
  const ctx = await browser.newContext({ viewport: { width: 390, height: 664 } });
  const page = await ctx.newPage();
  const small = () => page.locator("input:visible").evaluateAll((els) => els.filter((e) => parseFloat(getComputedStyle(e).fontSize) < 16).map((e) => e.getAttribute("aria-label") ?? e.getAttribute("placeholder")));
  await signUp(page, handle("ada"));
  await expect(page).toHaveURL(/home/);
  await page.getByRole("button", { name: "Withdraw" }).click();
  await expect(page.getByLabel("Amount to withdraw")).toBeVisible();
  expect(await small()).toEqual([]);
  await page.goto("/circles?new=1");
  await expect(page.getByLabel("Circle name")).toBeVisible();
  expect(await small()).toEqual([]);
  await newCircle(page, "Zoomers");
  expect(await small()).toEqual([]);
  await page.getByRole("button", { name: "Group info" }).last().click();
  await page.getByRole("button", { name: "Search" }).click();
  expect(await small()).toEqual([]);
});

test("chat_stays_put_while_you_type_and_read", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 664 } });
  const page = await ctx.newPage();
  await signUp(page, handle("ada"));
  const { link } = await newCircle(page, "Steady");
  const friend = await newUser(browser, "bola", new URL(link).pathname);
  await expect(friend.page).toHaveURL(/\/c\//);
  for (let i = 0; i < 14; i++) {
    await say(page, `line ${i}`);
    await expect(page.getByText(`line ${i}`, { exact: true })).toBeVisible();
  }
  const box = async (s: string) => (await page.locator(s).last().boundingBox())!;
  const settled = (height: number) =>
    expect
      .poll(async () => {
        const [composer, newest] = [await box(".composer"), await box(".msg.me")];
        return { sits: Math.round(composer.y + composer.height) === height, clear: newest.y + newest.height <= composer.y, page: await page.evaluate(() => [window.scrollY, document.documentElement.scrollWidth]) };
      })
      .toEqual({ sits: true, clear: true, page: [0, 390] });
  await settled(664);
  // The keyboard opens: the header stays, the newest message rises with the box, nothing spills over.
  await page.getByRole("textbox", { name: "Message" }).click();
  await page.setViewportSize({ width: 390, height: 360 });
  await settled(360);
  expect((await box(".bar")).y).toBe(0);
  // Sending keeps the keyboard up: the box keeps its focus.
  await page.getByRole("textbox", { name: "Message" }).fill("still typing");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("textbox", { name: "Message" })).toBeFocused();
  await expect(page.getByRole("textbox", { name: "Message" })).toHaveValue("");
  await settled(360);
  // Reading older messages: a friend's new one doesn't drag you down, and one tap takes you there.
  await page.getByText("line 0", { exact: true }).scrollIntoViewIfNeeded();
  await say(friend.page, "are you there?");
  await expect(page.getByRole("button", { name: "Newest messages" })).toBeVisible();
  await expect(page.getByText("are you there?")).toBeAttached();
  await expect(page.getByText("line 0", { exact: true })).toBeInViewport();
  await page.getByRole("button", { name: "Newest messages" }).click();
  await expect(page.getByText("are you there?")).toBeInViewport();
});

test("an_iphone_keyboard_covers_the_page_and_the_chat_still_fits", async ({ browser }) => {
  // iPhones (Safari, Chrome and home-screen apps alike) keep the page's height, shrink only the visible
  // part, and may slide it down. Stand in for that here.
  const ctx = await browser.newContext({ viewport: { width: 390, height: 664 } });
  await ctx.addInitScript(() => {
    const vv = Object.assign(new EventTarget(), { width: 390, height: 664, offsetTop: 0, scale: 1 });
    Object.defineProperty(window, "visualViewport", { value: vv });
    (window as unknown as { keyboard: (h: number, top: number) => void }).keyboard = (h, top) => (Object.assign(vv, { height: h, offsetTop: top }), vv.dispatchEvent(new Event("resize")));
  });
  const page = await ctx.newPage();
  await signUp(page, handle("ada"));
  await newCircle(page, "iPhones");
  for (let i = 0; i < 12; i++) {
    await say(page, `line ${i}`);
    await expect(page.getByText(`line ${i}`, { exact: true })).toBeVisible();
  }
  const edges = async () => {
    const [bar, composer, newest] = await Promise.all([".bar", ".composer", ".msg.me"].map(async (q) => (await page.locator(q).last().boundingBox())!));
    return { top: Math.round(bar.y), bottom: Math.round(composer.y + composer.height), clear: newest.y + newest.height <= composer.y };
  };
  const keyboard = (h: number, top: number) => page.evaluate(([a, b]) => (window as unknown as { keyboard: (h: number, top: number) => void }).keyboard(a, b), [h, top]);
  await expect.poll(edges).toEqual({ top: 0, bottom: 664, clear: true });
  await keyboard(330, 0);
  await expect.poll(edges).toEqual({ top: 0, bottom: 330, clear: true });
  await keyboard(330, 90); // pushed down by the browser: the whole chat moves with what you can see
  await expect.poll(edges).toEqual({ top: 90, bottom: 420, clear: true });
  await keyboard(664, 0);
  await expect.poll(edges).toEqual({ top: 0, bottom: 664, clear: true });
});

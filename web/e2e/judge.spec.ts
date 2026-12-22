import { expect, test } from "@playwright/test";

// AC1: from the landing page, a first-time judge reaches a paid-out replay market in 120 seconds.
test("judge_path_under_120s", async ({ browser }) => {
  test.setTimeout(150_000);
  const started = Date.now();
  const page = await (await browser.newContext()).newPage();
  await page.goto("/");
  await page.getByRole("button", { name: "Try the demo" }).click();

  // Straight into the demo circle: labeled, with friends, chat and live markets.
  await expect(page).toHaveURL(/\/c\//, { timeout: 30_000 });
  await expect(page.locator(".bar h1")).toContainText("Yaba Ballers");
  await expect(page.locator(".bar .tag.demo")).toHaveText("Demo");
  await expect(page.locator(".card.mk:not(.draft)")).toHaveCount(3, { timeout: 15_000 });

  // Replay a real past match, bet on it, watch it settle and pay.
  await page.getByRole("button", { name: "See a bet settle in 1 min" }).click();
  const replay = page.locator(".card.mk", { hasText: "Historical replay" });
  await expect(replay).toBeVisible({ timeout: 15_000 });
  await replay.getByRole("button", { name: /^Yes/ }).click();
  await page.getByLabel("Amount in dollars").fill("20");
  await page.getByRole("button", { name: "Confirm bet" }).click();
  await expect(page.getByText("You're in.")).toBeVisible();
  await page.getByRole("button", { name: "Back to chat" }).click();

  // Settled from the recorded result, then paid (or not) on-chain.
  await expect(replay.locator(".mk-status")).toHaveText(/Settled (YES|NO)/, { timeout: 90_000 });
  await expect(replay.locator(".mine")).toHaveText(/You called it: paid \$\d|Not this time\. You lost \$\d/, { timeout: 15_000 });
  expect(Date.now() - started).toBeLessThan(120_000);

  // BanterAI said what was happening, in order, and somebody was paid.
  await expect(page.locator(".chat")).toContainText(/Betting is closed\..*It finished .+ \d+-\d+ .+ Paid out: @/s, { timeout: 15_000 });

  // The circle's own table: whoever was right is on top, and never someone in the red.
  await page.getByRole("button", { name: "Circle table" }).click();
  const table = page.getByRole("dialog", { name: "Yaba Ballers table" });
  await expect(table.locator(".tb-lead")).toContainText(/(@\w+_demo|You're on top).*1 of 1 right.*\+\$\d/s);
  await page.keyboard.press("Escape");

  // Public markets of several kinds are waiting on Matchday.
  await page.getByRole("link", { name: "Matchday" }).first().click();
  await expect(page.locator(".card.mk")).toHaveCount(4);
  // Nothing from the circle shows in the public table.
  await page.getByRole("button", { name: "Table" }).click();
  await expect(page.getByRole("dialog", { name: "Matchday table" })).toContainText("Top spot is open");
  await expect(page.getByRole("dialog", { name: "Matchday table" }).locator(".tb-list")).toHaveCount(0);
  await page.keyboard.press("Escape");

  // The judge's own record is on their profile.
  await page.getByRole("link", { name: "Profile" }).first().click();
  await expect(page.locator(".pf-rec")).toContainText(/Calls right\s*[01] of 1/);
});

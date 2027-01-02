import { expect, type Page, test } from "@playwright/test";

// Start the app first with `npm run demo`.
const password = "correct horse battery";
const unique = () => Math.random().toString(36).slice(2, 12);
/** On Vercel, short links share the website's address. */
const SHORT_LINKS = process.env.SHORT_LINKS_ORIGIN ?? "http://localhost:3000";

async function register(page: Page): Promise<string> {
  const email = `e2e-${unique()}@example.com`;
  await page.goto("/register");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Your links" })).toBeVisible();
  return email;
}

test("a link from creation to analytics and deletion", async ({ page, request }) => {
  await register(page);
  const alias = `sale-${unique()}`;
  await page.getByLabel("Long address").fill("https://example.com/first");
  await page.getByText("Options").click();
  await page.getByLabel("Custom ending").fill(alias);
  await page.getByRole("button", { name: "Shorten" }).click();
  await expect(page.getByText("Your link is ready")).toBeVisible();

  const visit = () => request.get(`${SHORT_LINKS}/${alias}`, { maxRedirects: 0 });
  expect((await visit()).headers().location).toBe("https://example.com/first");
  await visit();

  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByText("Paused", { exact: true })).toBeVisible();
  expect((await visit()).status()).toBe(404);
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByText("Paused", { exact: true })).toBeHidden();

  await page.getByRole("link", { name: "Details" }).click();
  await page.getByLabel("Leads to").fill("https://example.com/second");
  const saved = page.waitForResponse((response) => response.request().method() === "PATCH");
  await page.getByRole("button", { name: "Save changes" }).click();
  expect((await saved).status()).toBe(200);
  expect((await visit()).headers().location).toBe("https://example.com/second");

  // Clicks travel through Redis and the worker before they appear here.
  await expect(async () => {
    await page.reload();
    await expect(page.locator(".big")).toHaveText("3", { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });

  await page.getByRole("link", { name: "All links" }).click();
  await page.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("button", { name: "Delete link" }).click();
  await expect(page.getByText("No links yet")).toBeVisible();
  expect((await visit()).status()).toBe(410);
});

test("the login survives a reload and ends in every tab after logging out", async ({ page, context }) => {
  const email = await register(page);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Your links" })).toBeVisible();

  // Several tabs refresh the same session at once.
  const tabs = await Promise.all(Array.from({ length: 4 }, () => context.newPage()));
  await Promise.all(tabs.map((tab) => tab.goto("/links")));
  for (const tab of tabs) await expect(tab.getByRole("heading", { name: "Your links" })).toBeVisible();

  const [refreshCookie] = await context.cookies("http://localhost:3001/api/v1/auth");
  expect(refreshCookie).toMatchObject({ httpOnly: true, sameSite: "Strict" });
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("eyJ");

  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page).toHaveURL(/\/login/);
  await tabs[0]!.reload();
  await expect(tabs[0]!).toHaveURL(/\/login/);

  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("a wrong password");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByText("Wrong email or password")).toBeVisible();
});

test("a taken ending and a dangerous address show clear messages", async ({ page }) => {
  await register(page);
  const create = async (address: string, alias: string) => {
    await page.getByLabel("Long address").fill(address);
    await page.getByLabel("Custom ending").fill(alias);
    await page.getByRole("button", { name: "Shorten" }).click();
  };
  await page.getByText("Options").click();
  const alias = `dup-${unique()}`;
  await create("https://example.com/", alias);
  await expect(page.getByText("Your link is ready")).toBeVisible();
  await create("https://example.com/", alias);
  await expect(page.getByText("This alias is already in use")).toBeVisible();
  await create("javascript:alert(1)", "evil-link");
  await expect(page.getByText("Must be a valid http or https URL")).toBeVisible();
});

test("the login page never forwards to another website", async ({ page }) => {
  const email = await register(page);
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto("/login?next=//evil.example/");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL("http://localhost:3001/links");
});

test("Scale Lab reacts to its controls without an account", async ({ page }) => {
  await page.goto("/scale-lab");
  await expect(page.getByText("Everything here is simulated")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Adding node 4" })).toBeVisible();
  await page.getByLabel("Database nodes").fill("6");
  await expect(page.getByRole("heading", { name: "Adding node 6" })).toBeVisible();
  await page.getByLabel("Copies of each shard").fill("1");
  await expect(page.getByText(/of the links stop working/)).toBeVisible();
});

test("the theme follows the device until the person chooses one", async ({ page }) => {
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const light = "rgb(255, 255, 255)";
  const dark = "rgb(18, 18, 17)";
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/login");
  expect(await background()).toBe(dark);
  await page.emulateMedia({ colorScheme: "light" });
  expect(await background()).toBe(light);

  await page.getByLabel("Theme").selectOption("dark");
  expect(await background()).toBe(dark);
  await page.reload();
  expect(await background()).toBe(dark);
  await expect(page.getByLabel("Theme")).toHaveValue("dark");

  await page.getByLabel("Theme").selectOption("device");
  expect(await background()).toBe(light);
});

for (const width of [390, 1280]) {
  test(`no sideways scrolling at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await register(page);
    await page.getByLabel("Long address").fill(`https://example.com/${"long-path/".repeat(30)}`);
    await page.getByRole("button", { name: "Shorten" }).click();
    await expect(page.getByText("Your link is ready")).toBeVisible();
    for (const path of ["/", "/links", "/analytics", "/scale-lab"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      expect(overflow, path).toBeLessThanOrEqual(0);
    }
  });
}

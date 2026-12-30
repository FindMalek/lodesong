import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const callFrom = (page: Page) => (path: string, init?: { method?: string; body?: string }) =>
  page.evaluate(
    async ([url, options]) => (await fetch(url, { ...options, headers: { "x-lodesong": "1", "content-type": "application/json" } })).json(),
    [path, init ?? {}] as const,
  );

// Mixes are made from the library index and six full listens of one artist (plays only say which artists you like).
async function playOneArtist(page: Page): Promise<void> {
  const call = callFrom(page);
  await call("/api/index", { method: "POST" });
  await expect.poll(async () => (await call("/api/index")).building, { timeout: 20_000 }).toBe(false);
  const random = await call("/rest/getRandomSongs?size=6&f=json");
  const song = (random["subsonic-response"].randomSongs.song as { id: string }[])[0];
  for (let i = 0; i < 6; i++)
    await call("/api/history", {
      method: "POST",
      body: JSON.stringify({ song, started: Date.now() - (i + 1) * 3_600_000, listened: 200, finished: true }),
    });
}

test("mix covers are dithered and drift, and hold one frame under reduced motion", async ({ page, signedIn }) => {
  await playOneArtist(page);
  const cover = () => page.getByRole("list", { name: "made for you" }).locator("canvas").nth(1);
  const snapshot = () => cover().evaluate((element: HTMLCanvasElement) => element.toDataURL());
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signedIn.goto("/");
  await expect(cover()).toBeAttached();
  const inked = await cover().evaluate((element: HTMLCanvasElement) => {
    const pixels = element.getContext("2d")?.getImageData(0, 0, element.width, element.height).data ?? [];
    let on = 0;
    for (let index = 3; index < pixels.length; index += 4) if (pixels[index]) on += 1;
    return on / (pixels.length / 4);
  });
  expect(inked).toBeGreaterThan(0.05);
  expect(inked).toBeLessThan(0.7);
  const still = await snapshot();
  await page.waitForTimeout(1_200);
  expect(await snapshot()).toBe(still);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect.poll(snapshot, { timeout: 10_000 }).not.toBe(still);
  const moved = await snapshot();
  await expect.poll(snapshot, { timeout: 10_000 }).not.toBe(moved);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(snapshot, { timeout: 10_000 }).toBe(still);
});

test("songs you play become daily mixes on home, saved as navidrome playlists too", async ({ page, signedIn }) => {
  const call = callFrom(page);
  await playOneArtist(page);
  await signedIn.goto("/");
  const mixes = page.getByRole("list", { name: "made for you" });
  await expect(mixes.getByRole("button", { name: "play daily mix 1" })).toBeVisible();
  await expect
    .poll(async () => {
      const playlists = await call("/rest/getPlaylists?f=json");
      return (playlists["subsonic-response"].playlists.playlist as { name: string }[]).some((item) => item.name === "daily mix 1");
    })
    .toBe(true);

  await expect(mixes.getByRole("listitem").first().getByRole("button", { name: "play daily mix 1" })).toBeAttached();

  // The card opens the mix as a playlist; the play button on it plays.
  await page.reload();
  const sidebar = page.getByRole("navigation", { name: "sidebar" });
  await expect(mixes.getByRole("link", { name: "daily mix 1" })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: "Favorites", exact: true })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: /^(daily mix|daylist|discover weekly)/ })).toHaveCount(0);
  await mixes.getByRole("link", { name: "daily mix 1" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("daily mix 1");
  await page.goBack();
  await mixes.getByRole("link", { name: "daily mix 1" }).hover();
  await mixes.getByRole("button", { name: "play daily mix 1" }).click();
  await expect(page.getByRole("contentinfo").getByRole("button", { name: "pause" })).toBeVisible();
});

test.describe(() => {
  // page.route doesn't see requests the service worker makes.
  test.use({ serviceWorkers: "block" });
  test("home holds the made for you space with a skeleton while the mixes load, then fills it without moving the page", async ({
    page,
    signedIn,
  }) => {
    await playOneArtist(page);
    await page.setViewportSize({ width: 420, height: 900 });
    const mixes = page.getByRole("list", { name: "made for you" });
    await signedIn.goto("/");
    await expect(mixes.getByRole("button", { name: "play daily mix 1" })).toBeAttached();
    await page.route("**/api/rpc/mixes", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      await route.continue();
    });
    await page.evaluate(() => indexedDB.deleteDatabase("keyval-store"));
    await page.reload();
    const section = page.locator("section", { has: page.getByRole("heading", { name: "made for you" }) });
    const below = page
      .locator("section")
      .filter({ hasNot: page.getByRole("heading", { name: "made for you" }) })
      .first();
    await expect(page.getByTestId("mixes-skeleton")).toBeVisible();
    const held = { section: await section.boundingBox(), below: await below.boundingBox() };
    await expect(mixes).toBeVisible();
    const filled = { section: await section.boundingBox(), below: await below.boundingBox() };
    expect(filled.section?.height).toBeGreaterThan(0);
    expect(Math.abs((filled.section?.height ?? 0) - (held.section?.height ?? 0))).toBeLessThanOrEqual(2);
    expect(filled.below?.y).toBe(held.below?.y);
    expect(await mixes.evaluate((list) => list.scrollWidth - list.clientWidth)).toBe(0);
    const tops = await mixes.getByRole("listitem").evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top));
    expect(new Set(tops).size).toBeGreaterThan(1);
  });
});

test("daily mixes come back within two seconds on a cold cache", async ({ page, signedIn }) => {
  await playOneArtist(page);
  const call = callFrom(page);
  const started = Date.now();
  const result = await call("/api/rpc/mixes", {
    method: "POST",
    body: JSON.stringify({ json: { zone: "UTC" } }),
  });
  expect(Date.now() - started).toBeLessThan(2_000);
  expect(JSON.stringify(result)).toContain("daily-1");
  await signedIn.goto("/");
  await expect(page.getByRole("list", { name: "made for you" }).getByRole("button", { name: "play daily mix 1" })).toBeAttached();
});

test("with only mixes and no playlists of your own, the sidebar still shows your folders", async ({ browser, context, signedIn }) => {
  await signedIn.goto("/");
  const fresh = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    storageState: await context.storageState(),
    serviceWorkers: "block",
  });
  const page = await fresh.newPage();
  await page.addInitScript(() => localStorage.setItem("keep-player:onboarded", "test"));
  const mix = { id: "mix-1", name: "daily mix 1", comment: "by some artists · daily mix 1 by lodesong", songCount: 1, duration: 60 };
  await page.route("**/rest/getPlaylists*", (route) =>
    route.fulfill({ json: { "subsonic-response": { status: "ok", version: "1.16.1", playlists: { playlist: [mix] } } } }),
  );
  await page.route("**/api/folders", (route) =>
    route.fulfill({ json: { folders: [{ id: "f1", parentId: null, name: "Chill", coverVersion: null }], items: [] } }),
  );
  await page.goto("/");
  const sidebar = page.getByRole("navigation", { name: "sidebar" });
  await expect(sidebar.getByRole("button", { name: "Chill", exact: true })).toBeVisible();
  await expect(sidebar.getByText("daily mix 1")).toHaveCount(0);
  await fresh.close();
});

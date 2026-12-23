import type { Page } from "@playwright/test";
import { DeviceHub } from "../apps/api/src/devices";
import { expect, fakeMediaClock, signIn, test } from "./fixtures";

// Two tabs of one account joined through the real DeviceHub, as the server does with ONE_SESSION on.
const hub = new DeviceHub();

async function join(page: Page, account = "e2e:volume", asleep = () => false, lag = () => 0): Promise<void> {
  await page.addInitScript(fakeMediaClock);
  await page.route("**/auth/session", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), oneSession: true } });
  });
  await page.routeWebSocket("**/api/devices**", (ws) => {
    const url = new URL(ws.url());
    const peer = {
      id: url.searchParams.get("id") ?? "",
      name: url.searchParams.get("name") ?? "",
      session: "e2e",
      send: (message: string) => {
        if (!asleep()) setTimeout(() => ws.send(message), lag());
      },
      close: () => ws.close(),
    };
    hub.join(account, peer);
    ws.onMessage((message) => {
      if (!asleep()) hub.handle(account, peer, String(message));
    });
    ws.onClose(() => hub.leave(account, peer));
  });
}

const volumeOf = async (page: Page): Promise<number> =>
  Number.parseInt((await page.getByRole("contentinfo").locator("input[aria-label=Volume]").getAttribute("aria-valuetext")) ?? "", 10);

test("the slider of a device that isn't playing sets the volume of the one that is", async ({ page, context }) => {
  await join(page);
  await signIn(page);
  await page.goto("/album/al-26");
  await page.getByRole("button", { name: "play", exact: true }).first().click();
  await expect(page.getByRole("contentinfo").getByRole("button", { name: "pause" })).toBeVisible();
  const here = await volumeOf(page);

  const other = await context.newPage();
  await join(other);
  if (process.env.SCHEME) await other.emulateMedia({ colorScheme: process.env.SCHEME as "light" | "dark" });
  await other.goto("/");
  await expect(other.getByRole("button", { name: /^devices, playing on / })).toBeVisible({ timeout: 10_000 });
  // The other tab's slider shows what the playing one has, and its own volume is not what it shows.
  await expect.poll(() => volumeOf(other)).toBe(here);

  const thumb = other.getByRole("contentinfo").locator("input[aria-label=Volume]");
  await thumb.focus();
  for (let i = 0; i < 6; i++) await thumb.press("ArrowLeft");
  const final = await volumeOf(other);
  expect(final).toBeLessThan(here);
  await expect.poll(() => volumeOf(page)).toBe(final);
  await expect.poll(() => volumeOf(other)).toBe(final);

  if (process.env.SHOT) {
    await other.getByRole("contentinfo").screenshot({ path: `${process.env.SHOT}.png` });
  }

  // Mute follows too, in both directions.
  await other.getByRole("contentinfo").getByRole("button", { name: "Mute" }).click();
  await expect(page.getByRole("contentinfo").getByRole("button", { name: "Unmute" })).toBeVisible();
  await page.getByRole("contentinfo").getByRole("button", { name: "Unmute" }).click();
  await expect(other.getByRole("contentinfo").getByRole("button", { name: "Mute" })).toBeVisible();
});

test("play lands here when the device that had the song is asleep", async ({ page, context }) => {
  let asleep = false;
  await join(page, "e2e:asleep", () => asleep);
  await signIn(page);
  await page.goto("/album/al-26");
  await page.getByRole("button", { name: "play", exact: true }).first().click();

  const other = await context.newPage();
  await join(other, "e2e:asleep");
  await other.goto("/");
  await expect(other.getByRole("button", { name: /^devices, playing on / })).toBeVisible({ timeout: 10_000 });
  await page.getByRole("contentinfo").getByRole("button", { name: "pause" }).click();
  await expect(other.getByRole("contentinfo").getByRole("button", { name: "play", exact: true })).toBeVisible();
  asleep = true;
  await other.getByRole("contentinfo").getByRole("button", { name: "play", exact: true }).click();
  await expect(other.getByRole("button", { name: /^devices, playing on / })).toBeHidden({ timeout: 10_000 });
  await expect(other.getByRole("contentinfo").getByRole("button", { name: "pause" })).toBeVisible();
});

test("a pause pressed while the song is on its way here wins", async ({ page, context }) => {
  let asleep = false;
  let lag = 0;
  await join(page, "e2e:on-its-way", () => asleep);
  await signIn(page);
  await page.goto("/album/al-26");
  await page.getByRole("button", { name: "play", exact: true }).first().click();
  const other = await context.newPage();
  await join(
    other,
    "e2e:on-its-way",
    () => false,
    () => lag,
  );
  await other.goto("/");
  await expect(other.getByRole("button", { name: /^devices, playing on / })).toBeVisible({ timeout: 10_000 });
  await page.getByRole("contentinfo").getByRole("button", { name: "pause" }).click();
  await expect(other.getByRole("contentinfo").getByRole("button", { name: "play", exact: true })).toBeVisible();
  asleep = true;
  lag = 3000;
  const there = other.getByRole("contentinfo");
  await there.getByRole("button", { name: "play", exact: true }).click();
  await other.waitForTimeout(4000);
  await there.getByRole("button", { name: "pause" }).click();
  await expect(other.getByRole("button", { name: /^devices, playing on / })).toBeHidden({ timeout: 10_000 });
  await other.waitForTimeout(500);
  await expect(there.getByRole("button", { name: "play", exact: true })).toBeVisible();
});

test("a pause lands here, paused, when the device that was playing fell asleep", async ({ page, context }) => {
  let asleep = false;
  await join(page, "e2e:fell-asleep", () => asleep);
  await signIn(page);
  await page.goto("/album/al-26");
  await page.getByRole("button", { name: "play", exact: true }).first().click();
  const other = await context.newPage();
  await join(other, "e2e:fell-asleep");
  await other.goto("/");
  await expect(other.getByRole("button", { name: /^devices, playing on / })).toBeVisible({ timeout: 10_000 });
  const there = other.getByRole("contentinfo");
  await expect(there.getByRole("button", { name: "pause" })).toBeVisible();
  asleep = true;
  await there.getByRole("button", { name: "pause" }).click();
  await expect(other.getByRole("button", { name: /^devices, playing on / })).toBeHidden({ timeout: 10_000 });
  await expect(there.getByRole("button", { name: "play", exact: true })).toBeVisible();
});

test("a device that answers but starts slowly keeps the song", async ({ page, context }) => {
  const account = "e2e:slow";
  await page.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = async function () {
      if ((window as unknown as { __slow?: boolean }).__slow) await new Promise((resolve) => setTimeout(resolve, 5000));
      return play.call(this);
    };
  });
  await join(page, account);
  await signIn(page);
  await page.goto("/album/al-26");
  await page.getByRole("button", { name: "play", exact: true }).first().click();
  const other = await context.newPage();
  await join(other, account);
  await other.goto("/");
  await expect(other.getByRole("button", { name: /^devices, playing on / })).toBeVisible({ timeout: 10_000 });
  await page.getByRole("contentinfo").getByRole("button", { name: "pause" }).click();
  await page.evaluate(() => {
    (window as unknown as { __slow: boolean }).__slow = true;
  });
  await other.getByRole("contentinfo").getByRole("button", { name: "play", exact: true }).click();
  await other.waitForTimeout(1500);
  await expect(other.getByRole("contentinfo").getByRole("button", { name: "pause" })).toBeVisible();
  await expect(page.getByRole("contentinfo").getByRole("button", { name: "pause" })).toBeVisible({ timeout: 9000 });
  await expect(other.getByRole("button", { name: /^devices, playing on / })).toBeVisible();
});

test("a pause on the playing device right after a remote play stays a pause", async ({ page, context }) => {
  const account = "e2e:pause";
  await join(page, account);
  await signIn(page);
  await page.goto("/album/al-26");
  await page.getByRole("button", { name: "play", exact: true }).first().click();
  const other = await context.newPage();
  await join(other, account);
  await other.goto("/");
  await expect(other.getByRole("button", { name: /^devices, playing on / })).toBeVisible({ timeout: 10_000 });
  const here = page.getByRole("contentinfo");
  await here.getByRole("button", { name: "pause" }).click();
  await other.getByRole("contentinfo").getByRole("button", { name: "play", exact: true }).click();
  await here.getByRole("button", { name: "pause" }).click();
  await page.waitForTimeout(11_000);
  await expect(other.getByRole("button", { name: /^devices, playing on / })).toBeVisible();
  await expect(here.getByRole("button", { name: "play", exact: true })).toBeVisible();
});

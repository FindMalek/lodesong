import type { Page } from "@playwright/test";
import { keepNative, nativeBridge, outputLevel, outputStates, sinkCalls, songsOf, tapOutput, unsizeStream, useQuality } from "./audio";
import { expect, test } from "./fixtures";

// The macOS island, menu bar and media keys start playback through `window.keepNative` with no tap behind it.
test.use({ hasTouch: true });

const AUDIBLE = 0.04;
const SLOW = 15_000;
const bar = (page: Page) => page.getByRole("contentinfo");

const NEUTRAL = "#neutral-tap";

const addNeutral = (page: Page): Promise<void> =>
  page.evaluate((selector) => {
    const square = document.createElement("div");
    square.id = selector.slice(1);
    square.setAttribute("style", "position:fixed;right:0;bottom:0;width:24px;height:24px;z-index:2147483647");
    document.body.append(square);
  }, NEUTRAL);

/** A queue with a song, paused, in a document that has had no tap yet. */
async function pausedAfterReload(page: Page): Promise<void> {
  await page.goto("/album/al-3");
  await page.getByRole("button", { name: "play", exact: true }).first().click();
  await expect.poll(() => outputLevel(page), { timeout: SLOW }).toBeGreaterThan(AUDIBLE);
  await bar(page).getByRole("button", { name: "pause" }).click();
  await page.reload();
  await expect(bar(page).getByRole("button", { name: "play" })).toBeVisible();
  expect(await outputStates(page)).toEqual([]);
  await addNeutral(page);
}

const TAPS: [string, (page: Page) => Promise<void>][] = [
  ["a click", (page) => page.locator(NEUTRAL).click()],
  ["a key press", (page) => page.keyboard.press("Shift")],
  [
    "a touch",
    async (page) => {
      // Without this the tap also fires a click, which would unlock on its own.
      await page.evaluate(() => document.addEventListener("touchend", (event) => event.preventDefault(), { passive: false }));
      await page.locator(NEUTRAL).tap();
    },
  ],
];

for (const [name, tap] of TAPS) {
  test(`playback started without a tap stays silent, then plays on ${name}`, async ({ page, signedIn }) => {
    await tapOutput(page, { gate: true });
    await nativeBridge(page);
    await pausedAfterReload(signedIn);
    await keepNative(page, "play");
    await expect.poll(() => outputStates(page), { timeout: SLOW }).toEqual(["suspended"]);
    expect(await outputLevel(page)).toBeLessThan(AUDIBLE);
    await tap(page);
    await expect.poll(() => outputStates(page), { timeout: SLOW }).toEqual(["running"]);
    await expect.poll(() => outputLevel(page), { timeout: SLOW }).toBeGreaterThan(AUDIBLE);
  });
}

test("a tap before any playback creates the context, so a later tapless start is audible", async ({ page, signedIn }) => {
  await tapOutput(page, { gate: true });
  await nativeBridge(page);
  await pausedAfterReload(signedIn);
  await page.locator(NEUTRAL).click();
  await expect.poll(() => outputStates(page), { timeout: SLOW }).toEqual(["running"]);
  await keepNative(page, "play");
  await expect.poll(() => outputStates(page), { timeout: SLOW }).toEqual(["running"]);
  await expect.poll(() => outputLevel(page), { timeout: SLOW }).toBeGreaterThan(AUDIBLE);
});

test("the unlock still works when the page stops the click from bubbling", async ({ page, signedIn }) => {
  await tapOutput(page, { gate: true });
  await nativeBridge(page);
  await pausedAfterReload(signedIn);
  await page.evaluate(() => document.body.addEventListener("click", (event) => event.stopPropagation()));
  await keepNative(page, "play");
  await expect.poll(() => outputStates(page), { timeout: SLOW }).toEqual(["suspended"]);
  await page.locator(NEUTRAL).click();
  await expect.poll(() => outputStates(page), { timeout: SLOW }).toEqual(["running"]);
  await expect.poll(() => outputLevel(page), { timeout: SLOW }).toBeGreaterThan(AUDIBLE);
});

test("playback started without a tap does not break engines that allow autoplay", async ({ page, signedIn }) => {
  await tapOutput(page);
  await nativeBridge(page);
  await pausedAfterReload(signedIn);
  await keepNative(page, "play");
  await expect.poll(async () => (await outputStates(page)).length, { timeout: SLOW }).toBeGreaterThan(0);
  await page.keyboard.press("Shift");
  await expect.poll(() => outputStates(page), { timeout: SLOW }).toEqual(["running"]);
  await expect.poll(() => outputLevel(page), { timeout: SLOW }).toBeGreaterThan(AUDIBLE);
});

test("iOS is told this page plays audio, so the silent switch does not mute it", async ({ page, signedIn }) => {
  await tapOutput(page);
  await page.addInitScript(() => Object.defineProperty(navigator, "audioSession", { value: { type: "auto" }, configurable: true }));
  await signedIn.goto("/album/al-3");
  const session = (): Promise<string> =>
    page.evaluate(() => (navigator as unknown as { audioSession: { type: string } }).audioSession.type);
  expect(await session()).toBe("auto");
  await page.getByRole("button", { name: "play", exact: true }).first().click();
  await expect.poll(session, { timeout: SLOW }).toBe("playback");
});

test.describe("output device", () => {
  test.skip(({ browserName }) => browserName === "webkit", "WebKit has no AudioContext.setSinkId");

  test("setSinkId is called with the default device on start", async ({ page, signedIn }) => {
    await tapOutput(page, { sink: "spy" });
    await signedIn.goto("/album/al-3");
    await page.getByRole("button", { name: "play", exact: true }).first().click();
    await expect.poll(() => outputStates(page), { timeout: SLOW }).toEqual(["running"]);
    await expect.poll(() => outputLevel(page), { timeout: SLOW }).toBeGreaterThan(AUDIBLE);
    const calls = await sinkCalls(page);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((id) => id === "")).toBe(true);
  });

  test("an output device that is gone falls back to the default and keeps playing", async ({ page, signedIn }) => {
    await tapOutput(page, { sink: "spy" });
    await page.addInitScript(() => {
      const gone = { kind: "audiooutput", deviceId: "nonexistent", label: "gone speakers", groupId: "g" };
      MediaDevices.prototype.enumerateDevices = async () => [gone as MediaDeviceInfo];
    });
    await signedIn.goto("/album/al-3");
    await page.getByRole("button", { name: "play", exact: true }).first().click();
    await expect.poll(() => outputLevel(page), { timeout: SLOW }).toBeGreaterThan(AUDIBLE);
    await bar(page).getByRole("button", { name: "more controls" }).click();
    await page.getByRole("menuitem", { name: "output device" }).click();
    await page.getByRole("menuitemradio", { name: "gone speakers" }).click();
    await expect.poll(() => sinkCalls(page), { timeout: SLOW }).toContain("nonexistent");
    await expect(page.getByRole("menuitemradio", { name: "gone speakers" })).not.toBeChecked();
    await expect.poll(() => outputStates(page), { timeout: SLOW }).toEqual(["running"]);
    await expect.poll(async () => (await sinkCalls(page)).slice(-2), { timeout: SLOW }).toEqual(["nonexistent", ""]);
    await expect.poll(() => outputLevel(page), { timeout: SLOW }).toBeGreaterThan(AUDIBLE);
  });
});

/** `__hang()` leaves every audio context as macOS sometimes does after sleep: suspended, with a `resume()` that never settles. */
async function hangable(page: Page): Promise<void> {
  await tapOutput(page);
  await nativeBridge(page);
  await page.addInitScript(() => {
    // Read in the page: WebKit doesn't show Playwright a `keepalive` request.
    const reports: string[] = [];
    const send = window.fetch;
    window.fetch = Object.assign((...args: Parameters<typeof fetch>) => {
      if (args[0] === "/api/diagnostics") reports.push(JSON.parse(String(args[1]?.body)).message);
      return send(...args);
    }, send);
    (window as unknown as { __reports: string[] }).__reports = reports;
    const contexts: AudioContext[] = [];
    const Native = window.AudioContext;
    window.AudioContext = class extends Native {
      constructor(options?: AudioContextOptions) {
        super(options);
        contexts.push(this);
      }
    };
    (window as unknown as { __hang: () => Promise<unknown> }).__hang = () =>
      Promise.all(
        contexts.map((context) => {
          context.resume = () => new Promise(() => undefined);
          return context.suspend();
        }),
      );
  });
}

test("play after a pause gets sound back when the audio context never resumes", async ({ page, signedIn }) => {
  await hangable(page);
  await signedIn.goto("/album/al-3");
  await page.getByRole("button", { name: "play", exact: true }).first().click();
  await expect.poll(() => outputLevel(page), { timeout: SLOW }).toBeGreaterThan(AUDIBLE);
  await bar(page).getByRole("button", { name: "pause" }).click();
  await page.evaluate(() => (window as unknown as { __hang: () => Promise<unknown> }).__hang());
  await expect.poll(() => outputStates(page)).toEqual(["suspended"]);
  await keepNative(page, "play");
  await expect.poll(() => outputStates(page), { timeout: SLOW }).toEqual(["closed", "running"]);
  await expect.poll(() => outputLevel(page), { timeout: SLOW }).toBeGreaterThan(AUDIBLE);
  expect(await page.evaluate(() => (window as unknown as { __reports: string[] }).__reports)).toContain("playback stuck: context, rebuilt");
});

test("the first play gets sound back when the audio context died before it", async ({ page, signedIn }) => {
  await hangable(page);
  await signedIn.goto("/album/al-3");
  await addNeutral(page);
  await page.locator(NEUTRAL).click();
  await expect.poll(() => outputStates(page), { timeout: SLOW }).toEqual(["running"]);
  await page.waitForTimeout(500);
  await page.evaluate(() => (window as unknown as { __hang: () => Promise<unknown> }).__hang());
  await page.getByRole("button", { name: "play", exact: true }).first().click();
  await expect.poll(() => outputStates(page), { timeout: SLOW }).toEqual(["closed", "running"]);
  await expect.poll(() => outputLevel(page), { timeout: SLOW }).toBeGreaterThan(AUDIBLE);
});

test("a song that is still downloading gets sound back too", async ({ page, signedIn, browserName }) => {
  test.skip(browserName !== "webkit", "only WebKit downloads a stream of unknown length");
  const songs = await songsOf("al-30");
  const third = songs[2] as string;
  await unsizeStream(third, true, 120);
  try {
    await hangable(page);
    await page.route("**/rest/stream**", (route) =>
      route.continue({
        headers: { ...route.request().headers(), "user-agent": "Mozilla/5.0 AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36" },
      }),
    );
    await useQuality(page, "opus-192");
    await signedIn.goto("/album/al-30");
    await page.getByRole("button", { name: "play", exact: true }).first().click();
    await expect.poll(() => outputLevel(page), { timeout: SLOW }).toBeGreaterThan(AUDIBLE);
    await bar(page).getByRole("button", { name: "pause" }).click();
    await page.evaluate(() => (window as unknown as { __hang: () => Promise<unknown> }).__hang());
    await bar(page).getByRole("button", { name: "next" }).click();
    await bar(page).getByRole("button", { name: "next" }).click();
    await expect.poll(() => outputStates(page), { timeout: 25_000 }).toEqual(["closed", "running"]);
    await expect.poll(() => outputLevel(page), { timeout: SLOW }).toBeGreaterThan(AUDIBLE);
  } finally {
    await unsizeStream(third, false);
  }
});

test("a play the browser refuses is left alone: no repair, no report, and the next tap plays", async ({ page, signedIn }) => {
  await tapOutput(page);
  await page.addInitScript(() => {
    const seen = { refuse: false, reports: [] as string[] };
    (window as unknown as { __seen: typeof seen }).__seen = seen;
    const send = window.fetch;
    window.fetch = Object.assign((...args: Parameters<typeof fetch>) => {
      if (args[0] === "/api/diagnostics") seen.reports.push(JSON.parse(String(args[1]?.body)).message);
      return send(...args);
    }, send);
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      return seen.refuse ? Promise.reject(new DOMException("no gesture", "NotAllowedError")) : play.call(this);
    };
  });
  const refuse = (on: boolean) =>
    page.evaluate((value) => {
      (window as unknown as { __seen: { refuse: boolean } }).__seen.refuse = value;
    }, on);
  await signedIn.goto("/album/al-3");
  await page.getByRole("button", { name: "play", exact: true }).first().click();
  await expect.poll(() => outputLevel(page), { timeout: SLOW }).toBeGreaterThan(AUDIBLE);
  await bar(page).getByRole("button", { name: "pause" }).click();
  await refuse(true);
  await bar(page).getByRole("button", { name: "play", exact: true }).click();
  await page.waitForTimeout(4000);
  expect(await outputStates(page)).toEqual(["running"]);
  expect(await page.evaluate(() => (window as unknown as { __seen: { reports: string[] } }).__seen.reports)).toEqual(["play refused"]);
  await refuse(false);
  await bar(page).getByRole("button", { name: "play", exact: true }).click();
  await expect.poll(() => outputLevel(page), { timeout: SLOW }).toBeGreaterThan(AUDIBLE);
});

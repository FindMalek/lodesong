import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Moment } from "@lodesong/shared/moments";
import { momentDate, momentDay, momentDays, momentFull, momentTime } from "./moment-days";

const zone = process.env.TZ;
beforeAll(() => {
  process.env.TZ = "UTC";
});
afterAll(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

const moment = (id: number, song: string, created: string, zone: string | null = "UTC"): Moment => ({
  id,
  song: { id: song },
  at: 10,
  note: "",
  created: Date.parse(created),
  zone,
});

test("saving a song again leaves its older moments on their own day", () => {
  const days = momentDays([
    moment(4, "eden", "2026-12-30T23:41:00Z"),
    moment(3, "other", "2026-12-27T18:30:00Z"),
    moment(2, "eden", "2026-12-27T01:15:00Z"),
    moment(1, "eden", "2026-12-27T01:12:00Z"),
  ]);
  expect(days.map(({ day, sittings }) => [day, sittings.map((sitting) => sitting.map(({ id }) => id))])).toEqual([
    ["2026-12-30", [[4]]],
    ["2026-12-27", [[1, 2], [3]]],
  ]);
});

test("a moment keeps the day and hour of the place it was saved in", () => {
  const away = moment(1, "eden", "2026-12-26T19:27:00Z", "Asia/Kathmandu");
  const now = Date.parse("2026-12-30T12:00:00Z");
  expect(momentDays([away])[0]?.day).toBe("2026-12-27");
  expect(momentTime(away)).toBe("01:12");
  expect(momentFull(away, now)).toBe("sunday 27 december 2026, 01:12 kathmandu time · 3 days ago");
  expect(momentFull({ ...away, zone: "Africa/Abidjan" }, now)).not.toContain(" time");
});

test("days read today and yesterday, and the year only shows when it isn't this one", () => {
  const now = Date.parse("2026-12-30T12:00:00Z");
  expect(momentDay(moment(1, "eden", "2026-12-30T11:00:00Z", null), now)).toBe("today");
  expect(momentDay(moment(1, "eden", "2026-12-29T11:00:00Z", null), now)).toBe("yesterday");
  expect(momentDate(moment(1, "eden", "2026-12-27T11:00:00Z"), now)).not.toContain("2026");
  expect(momentDate(moment(1, "eden", "2025-12-27T11:00:00Z"), now)).toContain("2025");
});

test("a zone the browser doesn't know falls back to yours", () => {
  const created = "2026-12-27T11:00:00Z";
  expect(momentFull(moment(1, "eden", created, "Nowhere/Land"))).toBe(momentFull(moment(1, "eden", created, null)));
});

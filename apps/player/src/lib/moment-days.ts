import type { Moment } from "@lodesong/shared/moments";
import { plural } from "./format";

const DAY = 86_400_000;

export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string | null, options: Intl.DateTimeFormatOptions, locale: string): Intl.DateTimeFormat {
  const key = JSON.stringify([zone, new Date().getTimezoneOffset(), options, locale]);
  const known = formatters.get(key);
  if (known) return known;
  let made: Intl.DateTimeFormat;
  try {
    made = new Intl.DateTimeFormat(locale, { ...options, timeZone: zone ?? undefined });
  } catch {
    // A zone this browser doesn't know.
    made = new Intl.DateTimeFormat(locale, options);
  }
  formatters.set(key, made);
  return made;
}

const format = (moment: Moment, options: Intl.DateTimeFormatOptions, locale = "en-GB") =>
  formatter(moment.zone, options, locale).format(moment.created);

const isoDay = (moment: Moment) => format(moment, { year: "numeric", month: "2-digit", day: "2-digit" }, "sv-SE");

const today = (now: number) => isoDay({ created: now, zone: null } as Moment);

const daysAgo = (moment: Moment, now: number) => Math.round((Date.parse(today(now)) - Date.parse(isoDay(moment))) / DAY);

const yearIfOther = (moment: Moment, now: number) => (isoDay(moment).slice(0, 4) === today(now).slice(0, 4) ? undefined : "numeric");

export const momentTime = (moment: Moment) => format(moment, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

const dayText = (moment: Moment, options: Intl.DateTimeFormatOptions) => format(moment, options).replace(",", "").toLowerCase();

export function momentDay(moment: Moment, now = Date.now()): string {
  const ago = daysAgo(moment, now);
  if (ago === 0) return "today";
  if (ago === 1) return "yesterday";
  return dayText(moment, { weekday: "short", day: "numeric", month: "short", year: yearIfOther(moment, now) });
}

export const momentDate = (moment: Moment, now = Date.now()) =>
  `${format(moment, { day: "numeric", month: "short", year: yearIfOther(moment, now) }).toLowerCase()}, ${momentTime(moment)}`;

function agoLabel(days: number): string {
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 60) return `${days} days ago`;
  if (days < 730) return `${plural(Math.floor((days + 1) / 30.44), "month")} ago`;
  return `${plural(Math.floor((days + 1) / 365.25), "year")} ago`;
}

/** "sunday 27 december 2026, 01:12 · 3 days ago", and where when that isn't the zone you are in now. */
export function momentFull(moment: Moment, now = Date.now()): string {
  const day = dayText(moment, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const elsewhere = momentDate(moment, now) !== momentDate({ ...moment, zone: null }, now);
  const away = elsewhere ? ` ${moment.zone?.split("/").at(-1)?.replaceAll("_", " ").toLowerCase()} time` : "";
  return `${day}, ${momentTime(moment)}${away} · ${agoLabel(daysAgo(moment, now))}`;
}

export interface MomentDay {
  day: string;
  sittings: Moment[][];
}

export const oldestFirst = (moments: Moment[]) => [...moments].sort((a, b) => a.created - b.created || a.id - b.id);

/** Newest day first, each day in the order it went. A day is the one it was where you saved the moment. */
export function momentDays(moments: Moment[]): MomentDay[] {
  const days = new Map<string, Moment[][]>();
  for (const moment of oldestFirst(moments)) {
    const day = isoDay(moment);
    const sittings = days.get(day) ?? [];
    days.set(day, sittings);
    const last = sittings.at(-1);
    if (last?.[0]?.song.id === moment.song.id) last.push(moment);
    else sittings.push([moment]);
  }
  return [...days].map(([day, sittings]) => ({ day, sittings })).sort((a, b) => (a.day < b.day ? 1 : -1));
}

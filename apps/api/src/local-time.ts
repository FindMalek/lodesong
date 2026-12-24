const DAY = 86_400_000;

const clocks = new Map<string, Intl.DateTimeFormat>();

function clock(zone: string): Intl.DateTimeFormat {
  const known = clocks.get(zone);
  if (known) return known;
  const made = new Intl.DateTimeFormat("sv-SE", { timeZone: zone, dateStyle: "short", timeStyle: "medium" });
  clocks.set(zone, made);
  return made;
}

export const serverZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function isZone(zone: string): boolean {
  try {
    clock(zone);
    return true;
  } catch {
    return false;
  }
}

/** The day (counted from 1970-01-01) and hour on a clock in `zone`. */
export function localTime(zone: string, at: number): { day: number; hour: number } {
  // Swedish dates are ISO ones: "2026-12-24 04:31:48".
  const wall = Date.parse(`${clock(zone).format(at).replace(" ", "T")}Z`);
  return { day: Math.floor(wall / DAY), hour: new Date(wall).getUTCHours() };
}

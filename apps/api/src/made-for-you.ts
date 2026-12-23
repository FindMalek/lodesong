export const FRESH_FINDS = "fresh finds";

const NAMES = new Set([
  "discover weekly",
  "release radar",
  "on this day",
  "daylist",
  FRESH_FINDS,
  "focus mix",
  "late night mix",
  "energy mix",
]);

/** The playlists lodesong saves by itself: a song in one of these wasn't put there by anybody. */
export const isMadeForYou = (name: string): boolean => NAMES.has(name) || /^daily mix [1-6]$/.test(name) || name.endsWith(" · weekly");

export const FRESH_FINDS = "fresh finds";

export const DAILY_MIX = /^daily mix [1-6]$/;

/** The playlists lodesong puts songs on trial in. */
export const holdsTrials = (name: string): boolean => name === FRESH_FINDS || DAILY_MIX.test(name);

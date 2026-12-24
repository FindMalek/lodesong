export const FRESH_FINDS = "fresh finds";

/** The playlists lodesong puts songs on trial in, rewritten in place by name. Being in any other one keeps a song. */
export const holdsTrials = (name: string): boolean => name === FRESH_FINDS || /^daily mix [1-6]$/.test(name);

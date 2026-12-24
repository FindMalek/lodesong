import type { Database } from "bun:sqlite";
import { normalize } from "@lodesong/shared/normalize";
import { VIBES } from "@lodesong/shared/vibes";
import { sample } from "./mix-pool";
import { artistNames, blend, fromStored, keyOf, type Listening, type Mix, remember, remembered, seeded } from "./mixes";

type Kind = "genre" | "mood" | "decade";

const PLACES: Kind[] = ["genre", "mood", "genre", "decade", "genre", "mood"];
const SIZE = 40;
const LEAST_SONGS = 50;
const LEAST_KNOWN = 20;
const LEAST_ARTISTS = 3;
const REST_DAYS = 2;
const REST_COUNTS_TO = 14;
const PLAYED_ARTISTS = 12;
const UNHEARD_ARTISTS = 6;
const HEAD = 15;
const DECADES = [1950, 1960, 1970, 1980, 1990, 2000, 2010, 2020];
const NOT_GENRES = new Set(["other", "unknown", "misc", "music", "various", "genre"]);
const MORE_GENRES: Record<string, string[]> = {
  melancholy: ["gothic", "doom metal", "emo", "dream pop"],
  chill: ["dream pop", "trip hop"],
};

export interface Theme {
  kind: Kind;
  name: string;
  from: Listening;
  played: string[];
  unheard: string[];
  plays: number;
}

const WORDS = VIBES.flatMap(({ label, genres }) =>
  [...genres, ...(MORE_GENRES[label] ?? [])].map((word) => ({ label, word: normalize(word) })),
);

/** The longest match wins, so "dream pop" is dreamy and not happy like "pop". */
export function moodsOf(genre: string): string[] {
  const text = ` ${normalize(genre)} `;
  const matches = WORDS.filter(({ word }) => text.includes(` ${word} `));
  const longest = Math.max(...matches.map(({ word }) => word.length));
  return [...new Set(matches.filter(({ word }) => word.length === longest).map(({ label }) => label))];
}

function theme(l: Listening, kind: Kind, name: string, artists: string[], from = l): Theme[] {
  const isKnown = (artist: string) => (from.byArtist.get(artist) ?? []).filter((song) => l.playedKeys.has(keyOf(song))).length;
  const known = new Map(artists.map((artist) => [artist, isKnown(artist)]));
  const played = artists
    .filter((artist) => known.get(artist))
    .sort((a, b) => (l.counts.get(b) ?? 0) - (l.counts.get(a) ?? 0) || a.localeCompare(b));
  const songs = artists.reduce((sum, artist) => sum + (from.byArtist.get(artist)?.length ?? 0), 0);
  const knownSongs = [...known.values()].reduce((sum, count) => sum + count, 0);
  if (songs < LEAST_SONGS || played.length < LEAST_ARTISTS || knownSongs < LEAST_KNOWN) return [];
  return [
    {
      kind,
      name,
      from,
      played,
      unheard: artists.filter((artist) => !known.get(artist)).sort(),
      plays: played.reduce((sum, artist) => sum + (l.counts.get(artist) ?? 0), 0),
    },
  ];
}

export function themesOf(l: Listening): Theme[] {
  const genres = new Map<string, string[]>();
  const moods = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, name: string, artist: string) => {
    const artists = map.get(name);
    if (artists) artists.push(artist);
    else map.set(name, [artist]);
  };
  for (const artist of l.byArtist.keys()) {
    // A slash would make a folder of the playlist's name.
    const names = new Set([...(l.genres.get(artist) ?? [])].map((genre) => genre.replace(/\s*\/\s*/g, " ").trim()));
    for (const name of names) if (name && !NOT_GENRES.has(name)) add(genres, name, artist);
    for (const mood of new Set([...names].flatMap(moodsOf))) add(moods, mood, artist);
  }
  const decade = (start: number) => {
    const byArtist = new Map(
      [...l.byArtist]
        .map(([artist, songs]) => [artist, songs.filter((song) => Math.floor(Number(song.year) / 10) * 10 === start)] as const)
        .filter(([, songs]) => songs.length),
    );
    return theme(l, "decade", `${String(start).slice(2)}s`, [...byArtist.keys()], { ...l, byArtist });
  };
  return [
    ...[...genres].flatMap(([name, artists]) => theme(l, "genre", name, artists)),
    ...[...moods].flatMap(([name, artists]) => theme(l, "mood", name, artists)),
    ...DECADES.flatMap(decade),
  ];
}

const titleOf = (name: string) => `${name} mix`;

/** What you play most leads, what hasn't been on for a while catches up, and no two of a day share most of their artists. */
function choose(themes: Theme[], account: string, day: number, shown: Map<string, number>): Theme[] {
  const waited = (item: Theme) => day - (shown.get(titleOf(item.name)) ?? 0);
  const ranked = themes
    .filter((item) => waited(item) > REST_DAYS)
    .map((item) => ({
      item,
      score:
        Math.min(waited(item), REST_COUNTS_TO) * Math.sqrt(item.plays) * (0.5 + seeded(`${account}:${day}:${item.kind}:${item.name}`)()),
    }))
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.item);
  const chosen: Theme[] = [];
  for (const kind of PLACES) {
    const next = ranked.find((item) => {
      if (item.kind !== kind || chosen.some((other) => other.name === item.name)) return false;
      const head = new Set(item.played.slice(0, HEAD));
      return chosen.every((other) => {
        const theirs = other.played.slice(0, HEAD);
        return theirs.filter((artist) => head.has(artist)).length <= Math.max(head.size, theirs.length) / 2;
      });
    });
    if (next) chosen.push(next);
  }
  return chosen;
}

export function themeMixes(db: Database, l: Listening, themes: Theme[], account: string, day: number, today: Mix[], keep: boolean): Mix[] {
  const stored = remembered(db, account, day, day, "theme-");
  if (stored.length) return fromStored(l, stored);
  const before = remembered(db, account, day - REST_COUNTS_TO, day - 1, "theme-");
  const shown = new Map<string, number>();
  for (const row of before) shown.set(row.name, Math.max(shown.get(row.name) ?? 0, row.day));
  const avoid = new Map<string, number>();
  for (const row of before) for (const key of row.keys) avoid.set(key, Math.max(avoid.get(key) ?? 0, row.day));
  const used = new Set(today.flatMap((mix) => mix.songs.map(keyOf)));
  const mixes = choose(themes, account, day, shown).map((item, index): Mix => {
    const name = titleOf(item.name);
    const random = seeded(`${account}:${day}:${name}`);
    const artists = [...sample(item.played, PLAYED_ARTISTS, random), ...sample(item.unheard, UNHEARD_ARTISTS, random)];
    const chosen = new Set(artists);
    const songs = blend(item.from, artists, SIZE, random, {
      used,
      avoid,
      reserve: [...item.played, ...item.unheard].filter((artist) => !chosen.has(artist)),
    });
    for (const song of songs) used.add(keyOf(song));
    return { id: `theme-${index + 1}`, name, description: `${artistNames(l, artists)} and more`, songs };
  });
  const made = mixes.filter((mix) => mix.songs.length);
  if (keep && made.length) remember(db, account, day, "theme-", made);
  return made;
}

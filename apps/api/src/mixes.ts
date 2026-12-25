import type { Database } from "bun:sqlite";
import { normalize } from "@lodesong/shared/normalize";
import { accountKey } from "./account-name";
import { type Features, featuresFor } from "./audiomuse";
import { createFindTables, findsVersion, markMixed, pausedReason, trials } from "./fresh-finds";
import { localTime } from "./local-time";
import { FRESH_FINDS } from "./made-for-you";
import { discoveryLane, FAMILIAR_WINDOW_DAYS, familiarShare, LEAST_FAMILIAR } from "./mix-discovery";
import { ARTIST_CAP, artistFamilies, closest, type Family, roundRobin, sample, todaysArtists } from "./mix-pool";
import { rankByTaste, type Signal } from "./mix-scoring";
import { listFollows, syncAutoFollows } from "./releases";
import { genresOf, type StatsSong as Song } from "./stats";
import { moodsOf, type Theme, themeMixes, themesOf } from "./theme-mixes";

const DAY = 86_400_000;
export const WINDOW_DAYS = 90;
const MIXES = 6;
const PER_MIX = 50;
const MIN_PLAYS = 5;
const SESSION_MS = 2 * 3_600_000;
const KEEP_DAYS = 14;
const KNOWN_REST_DAYS = 7;
const LEAST_REST_DAYS = 2;
const UNHEARD_ARTISTS = 15;
const FRESH_A_DAY = 2;
/** Early enough to be heard: people rarely reach the end of a mix. */
const FRESH_SPOT = 4;
const DISCOVER_SIZE = 30;
const DISCOVER_KNOWN = 0.6;
const DAYLIST_SIZE = 40;
const DAYLIST_AVOIDS_DAYS = 1;
const DAYLIST_ARTISTS = 6;
const DAYLIST_GENRE_ARTISTS = 10;
const DAYLIST_GENRES = 8;
const DAYLIST_GENRE_RESTS = 2;
const SAME_WEEKDAY = 3;
const SETTLED_PLAYS = 150;
const DAYLIST_MOODS = new Set(["melancholy", "chill", "happy"]);
const RADAR_DAYS = 30;
const RADAR_SIZE = 40;
const ON_THIS_DAY_SPREAD = 3;

export interface Mix {
  id: string;
  name: string;
  description: string;
  songs: Song[];
}

const SLOTS = [
  ["morning", 5, 12],
  ["afternoon", 12, 17],
  ["evening", 17, 22],
  ["night", 22, 29],
] as const;
export type Slot = (typeof SLOTS)[number][0];

export function slotOf(hour: number): Slot {
  const h = hour < NIGHT_ENDS ? hour + 24 : hour;
  return SLOTS.find(([, from, to]) => h >= from && h < to)?.[0] ?? "night";
}

const NIGHT_ENDS = 5;
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
/** Day 0 (1970-01-01) was a Thursday. */
const weekdayOf = (day: number) => (day + 4) % 7;
/** The last Friday on or before `day`: Discover Weekly turns over then. */
const lastFriday = (day: number) => day - ((weekdayOf(day) - 5 + 7) % 7);

/** Seeded, so a day's mixes are the same on every device and every reload. */
export function seeded(seed: string): () => number {
  let h = 2166136261;
  for (const char of seed) h = Math.imul(h ^ char.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

export function shuffle<T>(items: T[], random: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j] as T, copy[i] as T];
  }
  return copy;
}

export const keyOf = (song: { artist?: string; title?: string }) => `${normalize(song.artist ?? "")}\u0000${normalize(song.title ?? "")}`;

export interface Listening {
  plays: { song: Song; started: number }[];
  byArtist: Map<string, Song[]>;
  counts: Map<string, number>;
  playedKeys: Set<string>;
  together: Map<string, Map<string, number>>;
  signals: Map<string, Signal>;
  liked: Set<string>;
  sounds: Map<string, { song: Song; key: string; features: Features }[]>;
  genres: Map<string, Set<string>>;
  familiar: number;
  /** Songs on trial fetched for this account. No other mix knows them. */
  fresh: { song: Song; near: string; mixed: number | null }[];
  now: number;
}

/**
 * Plays are matched by artist and title, not id: Navidrome gives a song a new id when its file moves,
 * and genre tags are too often missing to group by.
 */
export function listening(db: Database, server: string, account: string, now: number, likedIds: Set<string> = new Set()): Listening | null {
  const rows = db
    .query<{ song: string; started: number; skipped: number }, [string, number, number]>(
      "select song, started, skipped from plays where account = ? and started >= ? and started < ? order by started",
    )
    .all(account, now - WINDOW_DAYS * DAY, now + DAY)
    .map((row) => ({ song: JSON.parse(row.song) as Song, started: row.started, skipped: row.skipped === 1 }));
  const plays = rows.filter((row) => !row.skipped);
  if (!plays.length) return null;
  const never = neverIds(db, account);
  const library = db
    .query<{ data: string }, [string]>("select data from idx_items where server = ? and kind = 'song'")
    .all(server)
    .map((row) => JSON.parse(row.data) as Song);
  const onTrial = new Set(trials(db, server, now).map((find) => find.song_id as string));
  const landing = landingKeys(db);
  const neverKeys = new Set(library.filter((song) => never.has(song.id)).map(keyOf));
  const liked = new Set(library.filter((song) => likedIds.has(song.id)).map(keyOf));
  const added = (song: Song) => Date.parse(typeof song.created === "string" ? song.created : "") || 0;
  const newest = new Map<string, Song>();
  for (const song of library) {
    const key = keyOf(song);
    if (!song.artist || neverKeys.has(key) || onTrial.has(song.id) || landing.has(key)) continue;
    const kept = newest.get(key);
    if (!kept || added(song) > added(kept)) newest.set(key, song);
  }
  const byArtist = new Map<string, Song[]>();
  const sounds = new Map<string, { song: Song; key: string; features: Features }[]>();
  const analysed = featuresFor(db, server);
  for (const song of newest.values()) {
    const artist = normalize(song.artist ?? "");
    const features = analysed.get(song.id);
    if (features) {
      const entries = sounds.get(artist);
      const entry = { song, key: keyOf(song), features };
      if (entries) entries.push(entry);
      else sounds.set(artist, [entry]);
    }
    const songs = byArtist.get(artist);
    if (songs) songs.push(song);
    else byArtist.set(artist, [song]);
  }
  const counts = new Map<string, number>();
  const playedKeys = new Set<string>();
  const together = new Map<string, Map<string, number>>();
  const signals = new Map<string, Signal>();
  const recent = new Map<string, number>();
  for (const row of rows) {
    const key = keyOf(row.song);
    const signal = signals.get(key) ?? { plays: 0, skips: 0, last: 0 };
    if (row.skipped) signal.skips++;
    else {
      signal.plays++;
      signal.last = Math.max(signal.last, row.started);
    }
    signals.set(key, signal);
  }
  for (const [index, play] of plays.entries()) {
    if (!play.song.artist) continue;
    const artist = normalize(play.song.artist);
    counts.set(artist, (counts.get(artist) ?? 0) + 1);
    const key = keyOf(play.song);
    playedKeys.add(key);
    if (play.started >= now - FAMILIAR_WINDOW_DAYS * DAY) recent.set(key, (recent.get(key) ?? 0) + 1);
    for (let j = index + 1; j < plays.length; j++) {
      const next = plays[j];
      if (!next || next.started - play.started > SESSION_MS) break;
      const other = next.song.artist ? normalize(next.song.artist) : "";
      if (!other || other === artist) continue;
      for (const [a, b] of [
        [artist, other],
        [other, artist],
      ] as const) {
        const row = together.get(a) ?? new Map<string, number>();
        row.set(b, (row.get(b) ?? 0) + 1);
        together.set(a, row);
      }
    }
  }
  return {
    plays,
    byArtist,
    counts,
    playedKeys,
    together,
    signals,
    liked,
    sounds,
    genres: genresByArtist(db, byArtist),
    familiar: familiarShare(recent),
    fresh: freshSongs(db, server, account, now, neverKeys),
    now,
  };
}

const neverIds = (db: Database, account: string): Set<string> =>
  new Set(
    db
      .query<{ account: string; id: string }, []>("select account, song_id as id from song_prefs where never = 1 order by song_id")
      .all()
      .filter((pref) => accountKey(pref.account) === accountKey(account))
      .map((pref) => pref.id),
  );

function freshSongs(db: Database, server: string, account: string, now: number, never = new Set<string>()): Listening["fresh"] {
  const theirs = trials(db, server, now).filter((find) => find.state === "trial" && find.account === account);
  // The index tables exist only once the index has run.
  if (!theirs.length) return [];
  const ids = neverIds(db, account);
  const read = db.query<{ data: string }, [string, string]>("select data from idx_items where server = ? and kind = 'song' and id = ?");
  return theirs.flatMap((find) => {
    const row = read.get(server, find.song_id as string);
    const song = row && (JSON.parse(row.data) as Song);
    return song && !ids.has(song.id) && !never.has(keyOf(song)) ? [{ song, near: find.near, mixed: find.mixed }] : [];
  });
}

/** Songs asked for whose id isn't known yet: in the index minutes before they are on trial, and a mix saved then would keep them. */
const landingKeys = (db: Database): Set<string> =>
  new Set(
    db.query<{ artist: string; title: string }, []>("select artist, title from fetched_songs where state = 'asked'").all().map(keyOf),
  );

function genresByArtist(db: Database, byArtist: Map<string, Song[]>): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (artist: string, genre: string) => {
    const genres = out.get(artist) ?? new Set<string>();
    out.set(artist, genres.add(genre.toLowerCase()));
  };
  for (const [artist, songs] of byArtist) for (const song of songs) for (const genre of genresOf(song)) add(artist, genre);
  // Made by the genre lookup, which is off without MusicBrainz.
  if (db.query("select 1 from sqlite_master where name = 'artist_genres'").get())
    for (const row of db.query<{ key: string; genres: string }, []>("select key, genres from artist_genres").all())
      if (byArtist.has(row.key)) for (const genre of parseKeys(row.genres)) add(row.key, genre);
  return out;
}

/** Song keys to keep away from, and the day each was last in a mix. */
type Avoid = Map<string, number>;

interface BlendOptions {
  avoid?: Avoid;
  used?: Set<string>;
  lane?: { day: number; unheard: string[]; others: Set<string> };
  reserve?: string[];
}

export function blend(
  l: Listening,
  artists: string[],
  size: number,
  random: () => number,
  { avoid = new Map(), used = new Set(), lane, reserve = [] }: BlendOptions = {},
): Song[] {
  const queues = (wanted: (key: string) => boolean, from = artists) =>
    from.map((artist) =>
      rankByTaste(
        (l.byArtist.get(artist) ?? []).filter((song) => {
          const key = keyOf(song);
          return !used.has(key) && !avoid.has(key) && wanted(key);
        }),
        keyOf,
        l,
        random,
      ),
    );
  const longestAgo = (wanted: (key: string) => boolean, from: string[], count: number) =>
    from
      .flatMap((artist) => l.byArtist.get(artist) ?? [])
      .map((song) => ({ song, key: keyOf(song), order: random() }))
      .filter(({ key }) => avoid.has(key) && !used.has(key) && wanted(key))
      .sort((a, b) => (avoid.get(a.key) ?? 0) - (avoid.get(b.key) ?? 0) || a.order - b.order)
      .slice(0, Math.max(count, 0))
      .map((entry) => entry.song);
  const unknown = queues((key) => !l.playedKeys.has(key));
  const cap = Math.ceil(size * ARTIST_CAP);
  const taken = artists.map(() => 0);
  const isKnown = (key: string) => l.playedKeys.has(key);
  const known = queues(isKnown);
  const artistOf = (song: Song) => normalize(song.artist ?? "");
  const perArtist = (songs: Song[]) => {
    const by = new Map<string, number>();
    for (const song of songs) by.set(artistOf(song), (by.get(artistOf(song)) ?? 0) + 1);
    return by;
  };
  const pushCapped = (into: Song[], from: Song[], count: number) => {
    const by = perArtist(into);
    const until = into.length + count;
    for (const song of from) {
      if (into.length >= until) break;
      const n = by.get(artistOf(song)) ?? 0;
      if (n >= cap) continue;
      by.set(artistOf(song), n + 1);
      into.push(song);
    }
  };
  const familiar = roundRobin(known, Math.round(size * l.familiar), cap, taken);
  if (lane) {
    const wants = Math.round(size * l.familiar) - familiar.length;
    const resting = longestAgo(isKnown, artists, Infinity);
    const relatives = queues(isKnown, shuffle(reserve, random));
    familiar.push(...roundRobin(relatives, Math.min(wants, resting.length), cap, []));
    const rested = resting.filter((song) => (avoid.get(keyOf(song)) ?? 0) <= lane.day - LEAST_REST_DAYS);
    pushCapped(familiar, rested, Math.round(size * LEAST_FAMILIAR) - familiar.length);
    const by = perArtist(familiar);
    for (const [index, artist] of artists.entries()) taken[index] = by.get(artist) ?? 0;
  }
  const found = lane
    ? discoveryLane(l, artists, size - familiar.length, cap, keyOf, { avoid, used, ...lane, had: perArtist(familiar) }, random)
    : [];
  const fresh = roundRobin(unknown, size - familiar.length - found.length, cap, taken);
  const picked = [...familiar, ...found, ...fresh];
  const fill = (queue: Song[][], limit: number) => picked.push(...roundRobin(queue, size - picked.length, limit, taken));
  fill(known, cap);
  if (picked.length < size && reserve.length) {
    const have = new Set(picked.map(keyOf));
    const by = perArtist(picked);
    const rest = shuffle(reserve, random);
    const extra = queues((key) => !have.has(key), rest);
    picked.push(
      ...roundRobin(
        extra,
        size - picked.length,
        cap,
        rest.map((artist) => by.get(artist) ?? 0),
      ),
    );
  }
  if (lane) {
    const have = new Set(picked.map(keyOf));
    const back = longestAgo(
      (key) => !have.has(key) && (avoid.get(key) ?? 0) <= lane.day - LEAST_REST_DAYS,
      [...artists, ...reserve],
      Infinity,
    );
    pushCapped(picked, back, size - picked.length);
  }
  fill(unknown, Infinity);
  fill(known, Infinity);
  const have = new Set(picked.map(keyOf));
  const rest = queues((key) => !have.has(key), reserve);
  for (const song of roundRobin(rest, size - picked.length, Infinity, [])) {
    have.add(keyOf(song));
    picked.push(song);
  }
  picked.push(...longestAgo((key) => !have.has(key), [...artists, ...reserve], size - picked.length));
  return shuffle(picked, random);
}

export const artistNames = (l: Listening, artists: string[]) =>
  artists
    .slice(0, 3)
    .map((artist) => l.byArtist.get(artist)?.[0]?.artist ?? artist)
    .join(", ");

export const artistsOf = (db: Database, server: string): string[] =>
  db
    .query<{ artist: string }, [string]>(
      "select distinct json_extract(data, '$.artist') as artist from idx_items where server = ? and kind = 'song' and json_extract(data, '$.artist') != ''",
    )
    .all(server)
    .map((row) => row.artist);

export function createMixTables(db: Database): void {
  createFindTables(db);
  db.run(`create table if not exists mix_days (
    account text not null,
    day integer not null,
    id text not null,
    description text not null,
    keys text not null,
    primary key (account, day, id)
  )`);
  if (!db.query("select 1 from pragma_table_info('mix_days') where name = 'name'").get())
    db.run("alter table mix_days add column name text not null default ''");
}

interface Stored {
  day: number;
  id: string;
  name: string;
  description: string;
  keys: string[];
}

export function remembered(db: Database, account: string, from: number, to: number, kind: string): Stored[] {
  return db
    .query<Omit<Stored, "keys"> & { keys: string }, [string, number, number, string]>(
      "select day, id, name, description, keys from mix_days where account = ? and day >= ? and day <= ? and id like ? order by id",
    )
    .all(account, from, to, `${kind}%`)
    .map((row) => ({ ...row, keys: parseKeys(row.keys) }));
}

function parseKeys(text: string): string[] {
  try {
    const keys: unknown = JSON.parse(text);
    return Array.isArray(keys) ? keys.filter((key): key is string => typeof key === "string") : [];
  } catch {
    return [];
  }
}

export function remember(db: Database, account: string, day: number, kind: string, mixes: Mix[]): void {
  db.transaction(() => {
    db.query("delete from mix_days where account = ? and (day < ? or (day = ? and id like ?))").run(
      account,
      day - KEEP_DAYS,
      day,
      `${kind}%`,
    );
    for (const mix of mixes)
      db.query("insert or replace into mix_days (account, day, id, name, description, keys) values (?, ?, ?, ?, ?, ?)").run(
        account,
        day,
        mix.id,
        mix.name,
        mix.description,
        JSON.stringify([...new Set(mix.songs.map(keyOf))]),
      );
  })();
}

/** Made the first time it is asked for that day, then the same until the day is over: what was saved to navidrome is what home shows. */
function once(db: Database, l: Listening, account: string, day: number, id: string, keep: boolean, make: () => Mix | null): Mix | null {
  if (!keep) return make();
  const stored = remembered(db, account, day, day, id).filter((row) => row.id === id);
  const [kept] = fromStored(l, stored);
  if (kept) return kept;
  const made = make();
  if (made) remember(db, account, day, id, [{ ...made, id }]);
  return made;
}

function heardInMixes(db: Database, account: string, from: number, to: number): Avoid {
  const heard: Avoid = new Map();
  for (const row of remembered(db, account, from, to, "daily-"))
    for (const key of row.keys) heard.set(key, Math.max(heard.get(key) ?? 0, row.day));
  return heard;
}

/** The artists you play most, reshuffled a little each week so the six mixes aren't always the same six. */
function seedsFor(l: Listening, account: string, day: number): string[] {
  const week = Math.floor((day + 3) / 7);
  return [...l.counts.entries()]
    .filter(([artist, n]) => n >= MIN_PLAYS && l.byArtist.has(artist))
    .sort((a, b) => b[1] - a[1])
    .map(([artist, n]) => ({ artist, score: Math.sqrt(n) * (0.5 + seeded(`${account}:seed:${week}:${artist}`)()) }))
    .sort((a, b) => b.score - a.score)
    .map((item) => item.artist);
}

export function fromStored(
  l: Listening,
  rows: Pick<Stored, "id" | "name" | "description" | "keys">[],
  fresh: Listening["fresh"] = [],
): Mix[] {
  const library = new Map<string, Song>();
  for (const songs of l.byArtist.values()) for (const song of songs) if (!library.has(keyOf(song))) library.set(keyOf(song), song);
  for (const { song } of fresh) library.set(keyOf(song), song);
  return rows
    .map((row) => ({
      id: row.id,
      name: row.name || row.id.replace("daily-", "daily mix "),
      description: row.description,
      songs: row.keys.map((key) => library.get(key)).filter((song): song is Song => Boolean(song)),
    }))
    .filter((mix) => mix.songs.length > 0);
}

/** Swaps a new song into up to two of the day's mixes, each next to the artist that led to it. A song gets one day only. */
function slipIn(l: Listening, families: Family[], mixes: Mix[], day: number): string[] {
  const waiting = l.fresh.filter((find) => find.mixed === null || find.mixed === day);
  const taken = new Set<number>();
  const ids: string[] = [];
  for (const { song, near } of waiting) {
    if (ids.length === FRESH_A_DAY || taken.size === mixes.length) break;
    const free = mixes.map((_, index) => index).filter((index) => !taken.has(index));
    const home = free.find((index) => families[index]?.seed === near || families[index]?.played.includes(near)) ?? (free[0] as number);
    const songs = mixes[home]?.songs;
    if (!songs?.length) continue;
    songs[Math.min(FRESH_SPOT, songs.length - 1)] = song;
    taken.add(home);
    ids.push(song.id);
  }
  return ids;
}

function freshFinds(db: Database, fresh: Listening["fresh"]): Mix | null {
  if (!fresh.length) return null;
  const paused = pausedReason(db);
  return {
    id: "fresh-finds",
    name: FRESH_FINDS,
    description: paused
      ? `new to your library. nothing leaves for now: ${paused}`
      : "new to your library. like a song or add it to a playlist to keep it, the others leave a week after lodesong first showed them",
    songs: fresh.map((find) => find.song),
  };
}

function daily(db: Database, l: Listening, account: string, day: number, keep = true): Mix[] {
  const stored = fromStored(l, remembered(db, account, day, day, "daily-"), l.fresh);
  if (stored.length >= MIXES) return stored;
  const avoid = heardInMixes(db, account, day - KEEP_DAYS, day - 1);
  for (const [key, last] of avoid) if (l.playedKeys.has(key) && last < day - KNOWN_REST_DAYS) avoid.delete(key);
  const around = new Set<string>();
  const seeds: string[] = [];
  for (const seed of seedsFor(l, account, day)) {
    if (seeds.length === MIXES) break;
    if (around.has(seed)) continue;
    for (const artist of [seed, ...closest(l, seed)]) around.add(artist);
    seeds.push(seed);
  }
  const families = artistFamilies(l, seeds, (artist) => Number(Bun.hash.crc32(`${account}:${day}:${artist}`)));
  const used = new Set<string>();
  const strangers = new Set<string>();
  const mixes = families.map((family, index): Mix => {
    const random = seeded(`${account}:${day}:${family.seed}`);
    const artists = todaysArtists(family, random);
    const others = new Set([
      ...strangers,
      ...families.filter((other) => other !== family).flatMap((other) => [other.seed, ...other.played, ...other.unheard]),
    ]);
    const inToday = new Set(artists);
    const songs = blend(l, artists, PER_MIX, random, {
      reserve: [...family.played, ...family.unheard].filter((artist) => !inToday.has(artist)),
      avoid,
      used,
      lane: { day, unheard: sample(family.unheard, UNHEARD_ARTISTS, random), others },
    });
    for (const song of songs) {
      used.add(keyOf(song));
      strangers.add(normalize(song.artist ?? ""));
    }
    return { id: `daily-${index + 1}`, name: `daily mix ${index + 1}`, description: artistNames(l, artists), songs };
  });
  if (stored.length >= mixes.length) return stored;
  markMixed(db, account, slipIn(l, families, mixes, day), day);
  if (keep) remember(db, account, day, "daily-", mixes);
  return fromStored(
    l,
    mixes.map((mix) => ({ ...mix, keys: [...new Set(mix.songs.map(keyOf))] })),
    l.fresh,
  );
}

function discover(l: Listening, account: string, friday: number, boosted: Set<string>): Mix | null {
  const random = seeded(`${account}:discover:${friday}`);
  const unplayed = (artist: string) => (l.byArtist.get(artist) ?? []).filter((song) => !l.playedKeys.has(keyOf(song)));
  const liked = [...l.counts.entries()]
    .sort((a, b) => Number(boosted.has(b[0])) - Number(boosted.has(a[0])) || b[1] - a[1])
    .map(([artist]) => artist);
  const known: Song[] = [];
  // Round-robin over your artists, best first, so one big discography doesn't take every slot.
  const queues = liked.map((artist) => shuffle(unplayed(artist), random)).filter((queue) => queue.length);
  const knownSize = Math.round(DISCOVER_SIZE * DISCOVER_KNOWN);
  for (let round = 0; known.length < knownSize && queues.some((queue) => queue.length > round); round++)
    for (const queue of queues) {
      const song = queue[round];
      if (song && known.length < knownSize) known.push(song);
    }
  const strangers = [...l.byArtist.keys()].filter((artist) => !l.counts.has(artist));
  const fresh = shuffle(strangers, random)
    .map((artist) => shuffle(l.byArtist.get(artist) ?? [], random)[0])
    .filter((song): song is Song => Boolean(song))
    .slice(0, DISCOVER_SIZE - known.length);
  const songs = shuffle([...known, ...fresh], random);
  if (!songs.length) return null;
  return {
    id: "discover-weekly",
    name: "discover weekly",
    description: "songs you own and never played, picked for you every friday",
    songs,
  };
}

function releaseRadar(db: Database, l: Listening, account: string, now: number): Mix | null {
  const since = now - RADAR_DAYS * DAY;
  const followed = new Set(listFollows(db, account).map((follow) => normalize(follow.name)));
  const fresh = [...l.byArtist.entries()]
    .filter(([artist]) => followed.has(artist))
    .flatMap(([, songs]) => songs)
    .map((song) => ({ song, added: Date.parse(typeof song.created === "string" ? song.created : "") }))
    .filter((item) => item.added >= since)
    .sort((a, b) => b.added - a.added || (Number(a.song.track) || 0) - (Number(b.song.track) || 0))
    .slice(0, RADAR_SIZE)
    .map((item) => item.song);
  if (!fresh.length) return null;
  const artists = [...new Set(fresh.map((song) => normalize(song.artist ?? "")))];
  return {
    id: "release-radar",
    name: "release radar",
    description: `new from artists you follow: ${artistNames(l, artists)}`,
    songs: fresh,
  };
}

function onThisDay(db: Database, l: Listening, account: string, now: number): Mix | null {
  const center = now - 365 * DAY;
  const rows = db
    .query<{ song: string }, [string, number, number]>(
      "select song from plays where account = ? and skipped = 0 and started >= ? and started < ?",
    )
    .all(account, center - ON_THIS_DAY_SPREAD * DAY, center + ON_THIS_DAY_SPREAD * DAY);
  if (!rows.length) return null;
  const library = new Map<string, Song>();
  for (const songs of l.byArtist.values()) for (const song of songs) library.set(keyOf(song), song);
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = keyOf(JSON.parse(row.song) as Song);
    if (library.has(key)) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const songs = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 50)
    .map(([key]) => library.get(key) as Song);
  if (!songs.length) return null;
  const date = new Date(center).toLocaleDateString("en", { month: "long", day: "numeric" }).toLowerCase();
  return { id: "on-this-day", name: "on this day", description: `what you played around ${date} last year`, songs };
}

function daylist(
  db: Database,
  l: Listening,
  themes: Theme[],
  account: string,
  { day, slot, zone }: { day: number; slot: Slot; zone: string },
  today: Mix[],
): Mix | null {
  const weekday = weekdayOf(day);
  const atThisTime = new Map<string, number>();
  const anytime = new Map<string, number>();
  for (const play of l.plays) {
    if (!play.song.artist) continue;
    const artist = normalize(play.song.artist);
    const local = localTime(zone, play.started);
    if (!l.byArtist.has(artist)) continue;
    const weight = weekdayOf(eveningOf(local)) === weekday ? SAME_WEEKDAY : 1;
    anytime.set(artist, (anytime.get(artist) ?? 0) + weight);
    if (slotOf(local.hour) === slot) atThisTime.set(artist, (atThisTime.get(artist) ?? 0) + weight);
  }
  const counts = atThisTime.size ? atThisTime : anytime;
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([artist]) => artist);
  if (!ranked.length) return null;
  const random = seeded(`${account}:${day}:${slot}`);
  const lately = remembered(db, account, day - DAYLIST_GENRE_RESTS, day, "daylist-").map((row) => row.name);
  const genres = themes
    .filter((theme) => theme.kind === "genre" && !lately.some((name) => name.includes(` ${theme.name} `)))
    .map((theme) => ({
      theme,
      artists: ranked.filter((artist) => theme.played.includes(artist)),
      plays: theme.played.reduce((sum, artist) => sum + (counts.get(artist) ?? 0), 0),
    }))
    .filter((entry) => entry.artists.length > 1)
    .sort((a, b) => b.plays - a.plays || a.theme.name.localeCompare(b.theme.name))
    .slice(0, DAYLIST_GENRES)
    .map((entry) => ({ ...entry, score: Math.sqrt(entry.plays) * (0.5 + random()) }))
    .sort((a, b) => b.score - a.score);
  const genre = genres[0];
  const artists = genre ? sample(genre.artists, DAYLIST_GENRE_ARTISTS, random) : ranked.slice(0, DAYLIST_ARTISTS);
  const reserve = genre ? [...new Set([...genre.artists, ...genre.theme.played, ...genre.theme.unheard])] : [];
  const avoid = heardInMixes(db, account, day - DAYLIST_AVOIDS_DAYS, day);
  for (const mix of today) for (const song of mix.songs) avoid.set(keyOf(song), day);
  for (const key of l.liked) avoid.delete(key);
  const songs = blend(l, artists, DAYLIST_SIZE, random, { avoid, reserve: reserve.filter((artist) => !artists.includes(artist)) });
  const mood = genre && moodsOf(genre.theme.name).find((label) => DAYLIST_MOODS.has(label) && !genre.theme.name.includes(label));
  const when = `${WEEKDAYS[weekday]} ${slot}`;
  return {
    id: "daylist",
    name: `daylist · ${[mood, genre?.theme.name, when].filter(Boolean).join(" ")}`,
    description: `${when}: ${artistNames(l, artists)}`,
    songs,
  };
}

/** After midnight it is still the night of the day before. */
const eveningOf = ({ day, hour }: { day: number; hour: number }) => (hour < NIGHT_ENDS ? day - 1 : day);

/** `day` and `hour` are the listener's own (`localTime`). A null `liked` is a likes list that couldn't be read: nothing made then is kept. */
export function madeForYou(
  db: Database,
  server: string,
  account: string,
  { day, hour, zone }: { day: number; hour: number; zone: string },
  now = Date.now(),
  boosted: Set<string> = new Set(),
  liked: Set<string> | null = new Set(),
): Mix[] {
  const l = listening(db, server, account, now, liked ?? new Set());
  if (!l) {
    const finds = freshFinds(db, freshSongs(db, server, account, now));
    return finds ? [finds] : [];
  }
  // The radar follows who you follow, auto-follows included, so they must be current before it is built.
  syncAutoFollows(db, account, now);
  const today = daily(db, l, account, day, liked !== null);
  const themes = themesOf(l);
  // With few plays every new one still changes a lot, so the rest is made again each time.
  const settled = liked !== null && (today.length === MIXES || l.plays.length >= SETTLED_PLAYS);
  const friday = lastFriday(day);
  const slot = slotOf(hour);
  const night = eveningOf({ day, hour });
  const list = once(db, l, account, night, `daylist-${slot}`, settled, () =>
    daylist(db, l, themes, account, { day: night, slot, zone }, today),
  );
  const found = once(db, l, account, friday, "discover-weekly", settled, () => discover(l, account, friday, boosted));
  return [
    list && { ...list, id: "daylist" },
    ...themeMixes(db, l, themes, account, day, today, liked !== null),
    freshFinds(db, l.fresh),
    found,
    releaseRadar(db, l, account, now),
    once(db, l, account, day, "on-this-day", settled, () => onThisDay(db, l, account, now)),
    ...today,
  ].filter((mix): mix is Mix => mix !== null);
}

/** Whether today's six daily mixes are made: from then on a play changes nothing until the next turn. */
export const isSettled = (db: Database, account: string, day: number): boolean =>
  remembered(db, account, day, day, "daily-").length === MIXES;

export const playsVersion = (db: Database, account: string): string => {
  const plays = db
    .query<{ count: number; last: number | null }, [string]>("select count(*) as count, max(rowid) as last from plays where account = ?")
    .get(account);
  return `${plays?.count}:${plays?.last}`;
};

export function mixesVersion(db: Database, server: string, account: string): string {
  // The index tables exist only once the index has run.
  const synced = (() => {
    try {
      return db.query<{ value: string }, [string]>("select value from meta where key = ?").get(`index-last-sync:${server}`)?.value ?? "";
    } catch {
      return "";
    }
  })();
  const never = [...neverIds(db, account)].join(",");
  const follows = listFollows(db, account)
    .map((follow) => follow.name)
    .join(",");
  return Bun.hash(`${synced}:${never}:${follows}:${findsVersion(db, account)}:${pausedReason(db) ?? ""}`).toString(36);
}

export function dailyMixes(
  db: Database,
  server: string,
  account: string,
  day: number,
  now = Date.now(),
  liked: Set<string> | null = new Set(),
): Mix[] {
  const l = listening(db, server, account, now, liked ?? new Set());
  return l ? daily(db, l, account, day, liked !== null) : [];
}

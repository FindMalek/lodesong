import type { Listening } from "./mixes";

const POOL_ARTISTS = 15;
const FAMILY_ARTISTS = 45;
const CLOSER_FIRST = 3;
const HOP_FANOUT = 5;
const HOP_DECAY = 0.5;
const REST_WEIGHT = 0.05;
export const ARTIST_CAP = 0.2;

function nextTo(l: Listening, artist: string): [string, number][] {
  const row = [...(l.together.get(artist) ?? new Map<string, number>()).entries()]
    .filter(([other]) => l.byArtist.has(other))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, HOP_FANOUT);
  const best = row[0]?.[1] ?? 1;
  return row.map(([other, count]) => [other, count / best]);
}

export const closest = (l: Listening, artist: string): string[] => nextTo(l, artist).map(([other]) => other);

function around(l: Listening, seed: string): Map<string, number> {
  const weights = new Map<string, number>();
  const add = (artist: string, weight: number) => weights.set(artist, (weights.get(artist) ?? 0) + weight);
  const near = nextTo(l, seed);
  for (const [artist, weight] of near) add(artist, weight);
  for (const [artist, weight] of near) for (const [other, share] of nextTo(l, artist)) add(other, weight * share * HOP_DECAY);
  const row = [...(l.together.get(seed) ?? [])];
  const most = Math.max(...row.map(([, count]) => count));
  for (const [artist, count] of row) if (!weights.has(artist)) add(artist, (REST_WEIGHT * count) / most);
  weights.delete(seed);
  return weights;
}

/** Shared genres, 0 to 1: a rare one weighs more. */
function genreLikeness(l: Listening): (a: string, b: string) => number {
  const spread = new Map<string, number>();
  for (const genres of l.genres.values()) for (const genre of genres) spread.set(genre, (spread.get(genre) ?? 0) + 1);
  const weigh = (genres: Iterable<string>) => {
    let sum = 0;
    for (const genre of genres) sum += Math.log(1 + l.genres.size / (spread.get(genre) ?? 1));
    return sum;
  };
  return (a, b) => {
    const [mine, theirs] = [l.genres.get(a), l.genres.get(b)];
    if (!mine || !theirs) return 0;
    const shared = [...mine].filter((genre) => theirs.has(genre));
    return shared.length ? weigh(shared) / weigh(new Set([...mine, ...theirs])) : 0;
  };
}

export interface Family {
  seed: string;
  played: string[];
  unheard: string[];
}

/** The seed with the fewest songs so far claims the closest artist left: none is in two mixes, and none is left with a handful. */
export function artistFamilies(l: Listening, seeds: string[], order: (artist: string) => number = () => 0): Family[] {
  const likeness = genreLikeness(l);
  const claimed = new Set(seeds);
  const wishes = seeds.map((seed) => {
    const near = around(l, seed);
    const scored = [...l.byArtist.keys()]
      .map((artist) => ({ artist, score: (near.get(artist) ?? 0) + likeness(seed, artist) }))
      .filter((entry) => entry.score > 0 && !claimed.has(entry.artist))
      .sort((a, b) => b.score - a.score || order(a.artist) - order(b.artist) || a.artist.localeCompare(b.artist));
    return [scored.filter((entry) => l.counts.has(entry.artist)), scored.filter((entry) => !l.counts.has(entry.artist))].map((list) =>
      list.map((entry) => entry.artist),
    ) as [string[], string[]];
  });
  const families = seeds.map((seed): Family => ({ seed, played: [], unheard: [] }));
  const songs = seeds.map((seed) => l.byArtist.get(seed)?.length ?? 0);
  for (const [side, kind] of [
    [0, "played"],
    [1, "unheard"],
  ] as const) {
    const open = new Set(families.keys());
    while (open.size) {
      const index = [...open].reduce((least, other) => ((songs[other] ?? 0) < (songs[least] ?? 0) ? other : least));
      const wish = wishes[index]?.[side] ?? [];
      while (wish.length && claimed.has(wish[0] as string)) wish.shift();
      const artist = wish.shift();
      const family = families[index]?.[kind];
      if (artist === undefined || !family || family.length >= FAMILY_ARTISTS) {
        open.delete(index);
        continue;
      }
      claimed.add(artist);
      family.push(artist);
      songs[index] = (songs[index] ?? 0) + (l.byArtist.get(artist)?.length ?? 0);
    }
  }
  return families;
}

export function sample(artists: string[], size: number, random: () => number): string[] {
  if (artists.length <= size) return artists;
  const drawn = new Set(
    artists
      .map((artist, rank) => ({ artist, key: random() ** (1 + (CLOSER_FIRST * rank) / artists.length) }))
      .sort((a, b) => b.key - a.key)
      .slice(0, size)
      .map((entry) => entry.artist),
  );
  return artists.filter((artist) => drawn.has(artist));
}

export const todaysArtists = (family: Family, random: () => number): string[] => [
  family.seed,
  ...sample(family.played, POOL_ARTISTS - 1, random),
];

/** One song from each queue in turn, so no artist takes a run of slots; an artist past `cap` waits for the top-up. */
export function roundRobin<T>(queues: T[][], size: number, cap: number, taken: number[]): T[] {
  const out: T[] = [];
  for (let moved = true; moved && out.length < size; ) {
    moved = false;
    for (const [index, queue] of queues.entries()) {
      if (out.length >= size) break;
      if ((taken[index] ?? 0) >= cap) continue;
      const song = queue.shift();
      if (song === undefined) continue;
      out.push(song);
      taken[index] = (taken[index] ?? 0) + 1;
      moved = true;
    }
  }
  return out;
}

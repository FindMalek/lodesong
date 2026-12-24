import { expect, test } from "bun:test";
import { artistFamilies, sample } from "./mix-pool";
import { type Listening, seeded } from "./mixes";

const listeningOf = (rows: Record<string, [string, number][]>, library: string[]): Listening => ({
  plays: [],
  byArtist: new Map(library.map((artist) => [artist, []])),
  counts: new Map(library.map((artist) => [artist, 1])),
  playedKeys: new Set(),
  together: new Map(Object.entries(rows).map(([artist, row]) => [artist, new Map(row)])),
  signals: new Map(),
  liked: new Set(),
  sounds: new Map(),
  genres: new Map(),
  fresh: [],
  familiar: 0.6,
  now: 0,
});
const around = (l: Listening) => artistFamilies(l, ["s"])[0]?.played;

test("equal weights are broken alphabetically, and artists missing from the library never take a slot", () => {
  const l = listeningOf(
    {
      s: [
        ["z", 1],
        ["y", 1],
        ["x", 1],
        ["w", 1],
        ["v", 1],
        ["u", 1],
        ["t", 1],
        ["ghost", 9],
      ],
    },
    ["s", "t", "u", "v", "w", "x", "y", "z"],
  );
  expect(around(l)).toEqual(["t", "u", "v", "w", "x", "y", "z"]);
});

test("the second ring comes after the first, alphabetically when weights tie", () => {
  const near = ["n1", "n2", "n3", "n4", "n5"];
  const far = (n: string) => ["f", "e", "d", "c"].map((k): [string, number] => [`${"zyxwv"[near.indexOf(n)]}${k}`, 1]);
  const rows = Object.fromEntries([["s", near.map((n): [string, number] => [n, 1])], ...near.map((n) => [n, far(n)])]);
  const library = ["s", ...near, ...near.flatMap((n) => far(n).map(([name]) => name))];
  const family = around(listeningOf(rows, library)) ?? [];
  expect(family.slice(0, 5)).toEqual(["n1", "n2", "n3", "n4", "n5"]);
  expect(family.slice(5, 14)).toEqual(["vc", "vd", "ve", "vf", "wc", "wd", "we", "wf", "xc"]);
});

test("an artist next to a close one outranks a weakly linked close one", () => {
  const l = listeningOf(
    {
      s: [
        ["strong", 10],
        ["weak", 1],
      ],
      strong: [["friend", 10]],
    },
    ["s", "strong", "weak", "friend"],
  );
  expect(around(l)).toEqual(["strong", "friend", "weak"]);
});

test("mixes share no artist: each claims the closest one left, by company or by genre", () => {
  const l = listeningOf(
    {
      s: [
        ["hub", 10],
        ["a", 1],
      ],
      t: [["hub", 10]],
    },
    ["s", "t", "hub", "a", "folk", "metal"],
  );
  l.genres = new Map(
    Object.entries({ s: ["folk"], folk: ["folk", "jazz"], t: ["metal"], metal: ["metal"] }).map(([k, v]) => [k, new Set(v)]),
  );
  l.counts.delete("metal");
  expect(artistFamilies(l, ["s", "t"])).toEqual([
    { seed: "s", played: ["hub", "folk", "a"], unheard: [] },
    { seed: "t", played: [], unheard: ["metal"] },
  ]);
});

test("a day's cast is drawn from the whole family, and kept in order", () => {
  const family = Array.from({ length: 40 }, (_, i) => `a${String(i).padStart(2, "0")}`);
  const casts = ["x", "y"].map((seed) => sample(family, 14, seeded(seed)));
  expect(casts.map((cast) => cast.length)).toEqual([14, 14]);
  expect(casts[0]).not.toEqual(casts[1]);
  expect(casts[0]).toEqual([...(casts[0] ?? [])].sort());
});

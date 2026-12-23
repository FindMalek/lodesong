import { expect, test } from "bun:test";
import { openLibraryDb } from "./db";
import { createFindTables } from "./fresh-finds";
import { recordPlay } from "./history";
import { holdsTrials } from "./made-for-you";
import { blend, dailyMixes, keyOf, type Listening, listening, madeForYou, mixesVersion, nearToday, seeded } from "./mixes";
import { changeSong } from "./prefs";
import { setFollow } from "./releases";
import { createIndexTables } from "./search-index";

const NOW = Date.UTC(2026, 9, 24, 12);
const DAY_MS = 86_400_000;
const song = (id: string, artist: string, title: string) => ({ id, artist, title });

test("plays count by artist and title even when the song's id changed, and artists played together share a mix", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  const library = [
    song("a1", "Hurt", "Rapture"),
    song("a2", "Hurt", "Falls Apart"),
    song("b1", "Tool", "Sober"),
    song("c1", "Abba", "SOS"),
  ];
  for (const item of library)
    db.query(
      "insert into idx_items (server, kind, id, folder, name, norm, plays, data, generation) values ('s', 'song', ?, '1', 'n', 'n', 0, ?, 1)",
    ).run(item.id, JSON.stringify(item));
  // Played under ids that no longer exist (the files moved since), each Hurt play followed by Tool.
  for (let i = 0; i < 6; i++) {
    const at = NOW - (i + 1) * DAY_MS;
    recordPlay(db, "s:u", "", { song: song(`old-${i}`, "Hurt", "Rapture"), started: at, listened: 200, finished: true });
    recordPlay(db, "s:u", "", { song: song(`old-t${i}`, "Tool", "Sober"), started: at + 600_000, listened: 200, finished: true });
  }

  const mixes = dailyMixes(db, "s", "s:u", 20_000, NOW);
  expect(mixes).toHaveLength(1);
  const mix = mixes[0];
  expect(mix?.description.split(", ").sort()).toEqual(["Hurt", "Tool"]);
  expect(mix?.songs.map((item) => item.id).sort()).toEqual(["a1", "a2", "b1"]);
  expect(dailyMixes(db, "s", "s:u", 20_000, NOW)).toEqual(mixes);
});

test("discover weekly is only songs you never played; the daylist follows what you play at that hour", async () => {
  const { madeForYou } = await import("./mixes");
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  const library = [
    song("a1", "Hurt", "Rapture"),
    song("a2", "Hurt", "Falls Apart"),
    song("n1", "Abba", "SOS"),
    song("m1", "Mitski", "Nobody"),
  ];
  for (const item of library)
    db.query(
      "insert into idx_items (server, kind, id, folder, name, norm, plays, data, generation) values ('s', 'song', ?, '1', 'n', 'n', 0, ?, 1)",
    ).run(item.id, JSON.stringify(item));
  // Hurt every morning (08:00 UTC), Mitski every night (23:00 UTC).
  const midnight = Date.UTC(2026, 9, 24);
  for (let i = 1; i <= 6; i++) {
    recordPlay(db, "s:u", "", {
      song: song("x", "Hurt", "Rapture"),
      started: midnight - i * DAY_MS + 8 * 3_600_000,
      listened: 200,
      finished: true,
    });
    recordPlay(db, "s:u", "", {
      song: song("y", "Mitski", "Nobody"),
      started: midnight - i * DAY_MS + 23 * 3_600_000,
      listened: 200,
      finished: true,
    });
  }
  const at = (hour: number) => madeForYou(db, "s", "s:u", { day: 20_385, hour, tzMinutes: 0 }, NOW);
  const discover = at(9).find((mix) => mix.id === "discover-weekly");
  expect(discover?.songs.map((item) => item.id).sort()).toEqual(["a2", "n1"]);
  expect(at(9).find((mix) => mix.id === "daylist")?.description).toContain("morning: Hurt");
  expect(at(23).find((mix) => mix.id === "daylist")?.description).toContain("night: Mitski");
});

test("release radar is new songs by artists you follow; on this day is what you played a year ago", async () => {
  const { madeForYou, listening } = await import("./mixes");
  const { moodMixes } = await import("./mood-mixes");
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  const fresh = new Date(NOW - 5 * DAY_MS).toISOString();
  const old = new Date(NOW - 200 * DAY_MS).toISOString();
  const library = [
    { ...song("h1", "Hurt", "Rapture"), created: old },
    { ...song("h2", "Hurt", "New One"), created: fresh },
    { ...song("z1", "Zola", "Brand New"), created: fresh },
  ];
  for (const item of library)
    db.query(
      "insert into idx_items (server, kind, id, folder, name, norm, plays, data, generation) values ('s', 'song', ?, '1', 'n', 'n', 0, ?, 1)",
    ).run(item.id, JSON.stringify(item));
  recordPlay(db, "s:u", "", { song: song("x", "Hurt", "Rapture"), started: NOW - DAY_MS, listened: 200, finished: true });
  recordPlay(db, "s:u", "", { song: song("y", "Hurt", "Rapture"), started: NOW - 366 * DAY_MS, listened: 200, finished: true });

  setFollow(db, "s:u", "Hurt", "followed");
  const mixes = madeForYou(db, "s", "s:u", { day: 20_385, hour: 12, tzMinutes: 0 }, NOW);
  // Zola is new too, but you don't follow Zola.
  expect(mixes.find((mix) => mix.id === "release-radar")?.songs.map((item) => item.id)).toEqual(["h2"]);
  expect(mixes.find((mix) => mix.id === "on-this-day")?.songs.map((item) => item.id)).toEqual(["h1"]);

  let calls = 0;
  const groq = (async () => {
    calls++;
    return Response.json({ choices: [{ message: { content: JSON.stringify({ focus: ["Hurt", "Not Mine"] }) } }] });
  }) as unknown as typeof fetch;
  const settings = { key: "k", model: "m", url: "http://groq" };
  for (const [id, artist] of [
    ["a1", "Abba"],
    ["t1", "Tool"],
  ] as const) {
    db.query(
      "insert into idx_items (server, kind, id, folder, name, norm, plays, data, generation) values ('s', 'song', ?, '1', 'n', 'n', 0, ?, 1)",
    ).run(id, JSON.stringify({ ...song(id, artist, "x"), created: old }));
    recordPlay(db, "s:u", "", { song: song(id, artist, "x"), started: NOW - 2 * DAY_MS, listened: 200, finished: true });
  }
  const l = listening(db, "s", "s:u", NOW);
  const first = await moodMixes(db, settings, "s:u", 20_385, l, groq);
  expect(first.map((mix) => mix.name)).toEqual(["focus mix"]);
  expect(first[0]?.songs.every((item) => item.artist === "Hurt")).toBe(true);
  await moodMixes(db, settings, "s:u", 20_386, l, groq);
  expect(calls).toBe(1);
});

test("the cache key for made for you changes with a play or a never pref, and only then", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  const version = () => mixesVersion(db, "s", "s:u");
  const before = version();
  expect(version()).toBe(before);
  recordPlay(db, "s:u", "", { song: song("a1", "Hurt", "Rapture"), started: NOW, listened: 200, finished: true });
  const played = version();
  expect(played).not.toBe(before);
  recordPlay(db, "s:other", "", { song: song("a1", "Hurt", "Rapture"), started: NOW, listened: 200, finished: true });
  expect(version()).toBe(played);
  changeSong(db, "s:u", "a1", { never: true });
  expect(version()).not.toBe(played);
});

test("a day's daily mix is kept all day, and the next days steer away from it", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  for (let i = 0; i < 130; i++) {
    const item = song(`h${i}`, "Hurt", `Song ${i}`);
    db.query(
      "insert into idx_items (server, kind, id, folder, name, norm, plays, data, generation) values ('s', 'song', ?, '1', 'n', 'n', 0, ?, 1)",
    ).run(item.id, JSON.stringify(item));
  }
  for (let i = 0; i < 6; i++)
    recordPlay(db, "s:u", "", { song: song("x", "Hurt", "Song 0"), started: NOW - (i + 1) * DAY_MS, listened: 200, finished: true });

  const first = dailyMixes(db, "s", "s:u", 20_000, NOW)[0]?.songs.map((item) => item.id) ?? [];
  expect(first).toHaveLength(50);
  recordPlay(db, "s:u", "", { song: song("y", "Hurt", "Song 1"), started: NOW, listened: 200, finished: true });
  expect(dailyMixes(db, "s", "s:u", 20_000, NOW)[0]?.songs.map((item) => item.id)).toEqual(first);

  const next = dailyMixes(db, "s", "s:u", 20_001, NOW)[0]?.songs.map((item) => item.id) ?? [];
  expect(next).toHaveLength(50);
  expect(next.filter((id) => first.includes(id)).every((id) => id === "h0" || id === "h1")).toBe(true);
});

const index = (db: ReturnType<typeof openLibraryDb>, items: { id: string; artist: string; title: string; created?: string }[]) => {
  for (const item of items)
    db.query(
      "insert into idx_items (server, kind, id, folder, name, norm, plays, data, generation) values ('s', 'song', ?, '1', 'n', 'n', 0, ?, 1)",
    ).run(item.id, JSON.stringify(item));
};
const playsOf = (db: ReturnType<typeof openLibraryDb>, account: string, artist: string, title: string) => {
  for (let i = 0; i < 6; i++)
    recordPlay(db, account, "", { song: song("x", artist, title), started: NOW - (i + 1) * DAY_MS, listened: 200, finished: true });
};
const idsOn = (db: ReturnType<typeof openLibraryDb>, account: string, day: number) =>
  dailyMixes(db, "s", account, day, NOW)[0]?.songs.map((item) => item.id) ?? [];

test("seeds rotate through your top artists week to week", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  for (let a = 0; a < 20; a++) {
    index(db, [{ id: `a${a}`, artist: `Artist ${a}`, title: "x" }]);
    for (let i = 0; i < 8; i++)
      recordPlay(db, "s:u", "", {
        song: song("p", `Artist ${a}`, "x"),
        started: NOW - (a * 8 + i + 1) * 3 * 3_600_000,
        listened: 200,
        finished: true,
      });
  }
  const seeds = new Set<string>();
  for (let week = 0; week < 6; week++) for (const mix of dailyMixes(db, "s", "s:u", 20_000 + week * 7, NOW)) seeds.add(mix.description);
  expect(seeds.size).toBeGreaterThan(6);
});

test("accounts don't see each other's mixes, and cleaning one account leaves the other", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  index(db, [song("h", "Hurt", "x"), song("t", "Tool", "y")]);
  playsOf(db, "s:u", "Hurt", "x");
  playsOf(db, "s:v", "Tool", "y");
  dailyMixes(db, "s", "s:u", 20_000, NOW);
  expect(dailyMixes(db, "s", "s:v", 20_000, NOW)[0]?.description).toBe("Tool");
  dailyMixes(db, "s", "s:v", 20_100, NOW);
  expect(db.query("select count(*) as n from mix_days where account = 's:u'").get()).toEqual({ n: 1 });
});

test("mixes older than 14 days are cleaned, and a song only comes back once the others have had their turn", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  index(
    db,
    Array.from({ length: 220 }, (_, i) => song(`h${i}`, "Hurt", `Song ${i}`)),
  );
  playsOf(db, "s:u", "Hurt", "Song 0");
  const days = [0, 1, 2, 3, 4].map((offset) => idsOn(db, "s:u", 20_000 + offset));
  const unheard = days.slice(0, 4).flatMap((ids) => ids.filter((id) => id !== "h0"));
  expect(new Set(unheard).size).toBe(unheard.length);
  // 20 unheard ones are left; the rest are the ones from longest ago.
  const back = days.slice(0, 4).map((ids) => days[4]?.filter((id) => id !== "h0" && ids.includes(id)).length);
  expect(back[0]).toBeGreaterThan(25);
  expect(back.slice(1)).toEqual([0, 0, 0]);
  const rows = (day: number) => db.query("select count(*) as n from mix_days where day = ?").get(day);
  idsOn(db, "s:u", 20_014);
  expect(rows(20_000)).toEqual({ n: 1 });
  idsOn(db, "s:u", 20_015);
  expect(rows(20_000)).toEqual({ n: 0 });
});

test("songs you know come back once rested, before a mix runs out of them, and never the day after", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  index(
    db,
    Array.from({ length: 900 }, (_, i) => song(`h${i}`, `Artist ${i % 6}`, `Song ${i}`)),
  );
  for (let i = 0; i < 60; i++) playsOf(db, "s:u", `Artist ${i % 6}`, `Song ${i}`);
  const days = Array.from({ length: 8 }, (_, i) => idsOn(db, "s:u", 20_000 + i).filter((id) => Number(id.slice(1)) < 60));
  for (const ids of days) expect(ids.length).toBeGreaterThanOrEqual(15);
  for (const [i, ids] of days.entries()) expect(ids.filter((id) => days[i - 1]?.includes(id))).toEqual([]);
});

test("six mixes from artists all played together share no song and no artist", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  const artists = Array.from({ length: 60 }, (_, i) => `Artist ${i}`);
  songsOf(db, artists, 20);
  for (let i = 0; i < 6; i++) heard(db, "s:u", artists, 1, i);
  const mixes = dailyMixes(db, "s", "s:u", 20_000, NOW);
  const songs = mixes.flatMap((mix) => mix.songs.map((item) => item.id));
  expect(new Set(songs).size).toBe(songs.length);
  const cast = mixes.flatMap((mix) => mix.description.split(", "));
  expect(new Set(cast).size).toBe(cast.length);
});

test("a small library still gets a full mix on the next day", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  index(
    db,
    Array.from({ length: 60 }, (_, i) => song(`h${i}`, "Hurt", `Song ${i}`)),
  );
  playsOf(db, "s:u", "Hurt", "Song 0");
  idsOn(db, "s:u", 20_000);
  expect(idsOn(db, "s:u", 20_001)).toHaveLength(50);
});

test("a day far from the server's is pulled back, so it can't wipe or flood the history", () => {
  const today = Math.floor(NOW / DAY_MS);
  expect(nearToday(today + 1, NOW)).toBe(today + 1);
  expect(nearToday(9_000_000_000, NOW)).toBe(today);
  expect(nearToday(-5, NOW)).toBe(today);
});

test("the same song under two ids shows once, and a repeat of the day's mix is identical", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  index(db, [song("alb", "Hurt", "Rapture"), song("cmp", "Hurt", "Rapture"), song("o", "Hurt", "Other")]);
  playsOf(db, "s:u", "Hurt", "Other");
  const first = idsOn(db, "s:u", 20_000);
  expect(new Set(first).size).toBe(first.length);
  expect(idsOn(db, "s:u", 20_000)).toEqual(first);
});

test("stored mixes whose songs are gone aren't served empty", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  index(db, [song("h", "Hurt", "x")]);
  playsOf(db, "s:u", "Hurt", "x");
  expect(dailyMixes(db, "s", "s:u", 20_000, NOW)).toHaveLength(1);
  db.run("delete from idx_items");
  expect(dailyMixes(db, "s", "s:u", 20_000, NOW)).toEqual([]);
});

test("a short list made early in the day grows when more artists qualify", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  index(db, [song("h", "Hurt", "x"), song("t", "Tool", "y")]);
  playsOf(db, "s:u", "Hurt", "x");
  expect(dailyMixes(db, "s", "s:u", 20_000, NOW)).toHaveLength(1);
  const gap = NOW - 30 * DAY_MS;
  for (let i = 0; i < 6; i++)
    recordPlay(db, "s:u", "", { song: song("y", "Tool", "y"), started: gap - i * 3 * 3_600_000, listened: 200, finished: true });
  expect(dailyMixes(db, "s", "s:u", 20_000, NOW).length).toBeGreaterThan(1);
});

test("a day that regenerates after songs vanish stays the same on the next calls", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  const artists = ["A", "B", "C", "D", "E", "F", "G"];
  index(
    db,
    artists.map((artist) => song(`${artist}1`, artist, "x")),
  );
  artists.forEach((artist, n) => {
    for (let i = 0; i < 6; i++)
      recordPlay(db, "s:u", "", {
        song: song("p", artist, "x"),
        started: NOW - (n * 6 + i + 1) * 3 * 3_600_000,
        listened: 200,
        finished: true,
      });
  });
  const names = () => dailyMixes(db, "s", "s:u", 20_000, NOW).map((mix) => mix.description);
  const first = names();
  expect(first).toHaveLength(6);
  const gone = first.slice(0, 2);
  for (const artist of gone) db.run("delete from idx_items where id = ?", [`${artist}1`]);
  const after = names();
  expect(after).toHaveLength(5);
  expect(new Set(after).size).toBe(after.length);
  expect(names()).toEqual(after);
  expect(names()).toEqual(after);
});

test("a corrupt stored row is skipped instead of failing the mixes", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  index(db, [song("h", "Hurt", "x")]);
  playsOf(db, "s:u", "Hurt", "x");
  dailyMixes(db, "s", "s:u", 20_000, NOW);
  db.run("update mix_days set keys = 'oops'");
  expect(dailyMixes(db, "s", "s:u", 20_000, NOW)).toHaveLength(1);
});

const songsOf = (db: ReturnType<typeof openLibraryDb>, artists: string[], count: number) =>
  index(
    db,
    artists.flatMap((artist) => Array.from({ length: count }, (_, i) => song(`${artist}-${i}`, artist, `${artist} ${i}`))),
  );
const heard = (db: ReturnType<typeof openLibraryDb>, account: string, artists: string[], times: number, title = 0) => {
  for (let i = 0; i < times; i++) {
    const before = db.query<{ n: number }, [string]>("select count(*) as n from plays where account = ?").get(account)?.n ?? 0;
    artists.forEach((artist, n) => {
      recordPlay(db, account, "", {
        song: song("p", artist, `${artist} ${title}`),
        started: NOW - (before + 1) * 3 * 3_600_000 + n * 600_000,
        listened: 200,
        finished: true,
      });
    });
  }
};
const artistsIn = (mix?: { songs: { artist?: string }[] }) => [...new Set(mix?.songs.map((item) => item.artist))].sort();
const playedArtists = (mix?: { songs: { artist?: string; title?: string }[] }) =>
  artistsIn({ songs: mix?.songs.filter((item) => item.title === `${item.artist} 0`) ?? [] });
const firstMix = (db: ReturnType<typeof openLibraryDb>, account = "s:u") => dailyMixes(db, "s", account, 20_000, NOW)[0];

test("artists next to the artists next to a seed join its mix at a lower weight", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  songsOf(db, ["Seed", "Nina", "Nova", "Ada"], 12);
  heard(db, "s:u", ["Seed"], 80);
  heard(db, "s:u", ["Seed", "Nina"], 10);
  heard(db, "s:u", ["Seed", "Nova"], 8);
  heard(db, "s:u", ["Nina", "Ada"], 4);
  const mix = firstMix(db);
  expect(mix?.description).toBe("Seed, Nina, Nova");
  expect(artistsIn(mix)).toEqual(["Ada", "Nina", "Nova", "Seed"]);
});

test("a mix draws on at most 15 artists", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  const near = Array.from({ length: 5 }, (_, i) => `Near ${i}`);
  const far = near.map((_, i) => Array.from({ length: 5 }, (_, k) => `Far ${i}-${k}`));
  songsOf(db, ["Seed", ...near, ...far.flat()], 10);
  heard(db, "s:u", ["Seed"], 80);
  near.forEach((name, i) => {
    heard(db, "s:u", ["Seed", name], 6);
    for (const other of far[i] ?? []) heard(db, "s:u", [name, other], 3);
  });
  expect(playedArtists(firstMix(db))).toHaveLength(15);
});

test("without genre tags a mix still draws on everyone played next to its seed, and no artist fills it", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  const friends = Array.from({ length: 30 }, (_, i) => `Friend ${i}`);
  songsOf(db, ["Seed"], 200);
  songsOf(db, friends, 20);
  heard(db, "s:u", ["Seed"], 80);
  friends.forEach((name, i) => {
    heard(db, "s:u", ["Seed", name], i < 5 ? 4 : 1);
  });
  for (let day = 0; day < 8; day++) {
    const songs = dailyMixes(db, "s", "s:u", 20_000 + day, NOW)[0]?.songs ?? [];
    expect(songs).toHaveLength(50);
    for (const artist of ["Seed", ...friends]) expect(songs.filter((item) => item.artist === artist).length).toBeLessThanOrEqual(10);
  }
});

test("known songs that come back count towards their artist's fifth", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  const artists = ["A", "B", "C", "D", "E", "F"];
  songsOf(db, artists, 200);
  const avoid = new Map<string, number>();
  for (const artist of artists)
    for (let i = 0; i < 10; i++) {
      playsOf(db, "s:u", artist, `${artist} ${i}`);
      avoid.set(keyOf({ artist, title: `${artist} ${i}` }), artist < "C" ? 1 : 9);
    }
  const songs = blend(
    listening(db, "s", "s:u", NOW) as Listening,
    artists.map((artist) => artist.toLowerCase()),
    50,
    seeded("x"),
    {
      avoid,
      lane: { day: 10, unheard: [], others: new Set() },
    },
  );
  for (const artist of artists) expect(songs.filter((item) => item.artist === artist).length).toBeLessThanOrEqual(10);
});

test("songs of yesterday's mix stay out of today's while there are others", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  const artists = ["A", "B", "C", "D", "E", "F"];
  songsOf(db, artists, 40);
  const avoid = new Map<string, number>();
  for (const artist of artists)
    for (let i = 0; i < 20; i++) {
      if (i < 10) playsOf(db, "s:u", artist, `${artist} ${i}`);
      avoid.set(keyOf({ artist, title: `${artist} ${i}` }), 9);
    }
  const songs = blend(
    listening(db, "s", "s:u", NOW) as Listening,
    artists.map((artist) => artist.toLowerCase()),
    50,
    seeded("x"),
    { avoid, lane: { day: 10, unheard: [], others: new Set() } },
  );
  expect(songs).toHaveLength(50);
  expect(songs.filter((item) => avoid.has(keyOf(item)))).toEqual([]);
});

test("one artist's songs are counted together, wherever in the mix they come from", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  const artists = ["A", "B", "C", "D", "E"];
  songsOf(db, [...artists, "Relative"], 60);
  const avoid = new Map<string, number>();
  for (const artist of artists) {
    heard(db, "s:u", [artist, "Relative"], 1);
    for (let i = 0; i < 10; i++) {
      playsOf(db, "s:u", artist, `${artist} ${i}`);
      avoid.set(keyOf({ artist, title: `${artist} ${i}` }), 9);
    }
  }
  for (let i = 0; i < 20; i++) playsOf(db, "s:u", "Relative", `Relative ${i}`);
  const songs = blend(
    listening(db, "s", "s:u", NOW) as Listening,
    artists.map((artist) => artist.toLowerCase()),
    50,
    seeded("x"),
    { avoid, reserve: ["relative"], lane: { day: 10, unheard: [], others: new Set() } },
  );
  expect(songs).toHaveLength(50);
  expect(songs.filter((item) => item.artist === "Relative").length).toBeLessThanOrEqual(10);
});

test("a mix is filled up from the rest of its family when today's artists run out", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  songsOf(db, ["A"], 5);
  songsOf(db, ["Relative"], 60);
  heard(db, "s:u", ["A", "Relative"], 1);
  const l = listening(db, "s", "s:u", NOW) as Listening;
  const lane = { day: 10, unheard: [], others: new Set<string>() };
  expect(blend(l, ["a"], 50, seeded("x"), { reserve: ["relative"], lane })).toHaveLength(50);
});

test("the daylist stays off the songs of the daily mixes while there are others", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  songsOf(db, ["Seed"], 200);
  heard(db, "s:u", ["Seed"], 80);
  const slot = { day: 20_000, hour: new Date(NOW).getUTCHours(), tzMinutes: 0 };
  for (const liked of [null, new Set<string>()]) {
    const made = madeForYou(db, "s", "s:u", slot, NOW, new Set(), liked);
    const daylist = made.find((mix) => mix.id === "daylist")?.songs ?? [];
    const mixed = new Set(made.filter((mix) => mix.id.startsWith("daily-")).flatMap((mix) => mix.songs.map(keyOf)));
    expect(daylist.length).toBeGreaterThan(20);
    expect(daylist.filter((item) => mixed.has(keyOf(item)))).toEqual([]);
  }
});

test("a song you never played stays away for more than a week when the library is big enough", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  index(
    db,
    Array.from({ length: 420 }, (_, i) => song(`h${i}`, "Hurt", `Song ${i}`)),
  );
  playsOf(db, "s:u", "Hurt", "Song 0");
  const unheard = Array.from({ length: 8 }, (_, i) => idsOn(db, "s:u", 20_000 + i).filter((id) => id !== "h0")).flat();
  expect(new Set(unheard).size).toBe(unheard.length);
});

test("one artist takes at most a fifth of a mix while others have songs left", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  const near = ["N1", "N2", "N3", "N4"];
  songsOf(db, ["Seed"], 60);
  songsOf(db, near, 30);
  for (let i = 0; i < 60; i++) heard(db, "s:u", ["Seed"], 1, i);
  heard(db, "s:u", ["Seed", ...near], 6);
  const mix = firstMix(db);
  expect(mix?.songs).toHaveLength(50);
  const count = (artist: string) => mix?.songs.filter((item) => item.artist === artist).length;
  expect([count("Seed"), count("N1"), count("N2"), count("N3"), count("N4")]).toEqual([10, 10, 10, 10, 10]);
});

test("groups of artists played together still make a mix each, even when one link joins them", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  const groups = [0, 1, 2].map((g) => Array.from({ length: 5 }, (_, k) => `G${g}A${k}`));
  songsOf(db, groups.flat(), 12);
  for (const group of groups) heard(db, "s:u", group, 6);
  heard(db, "s:u", ["G0A0", "G1A0"], 1);
  heard(db, "s:u", ["G1A1", "G2A1"], 1);
  const mixes = dailyMixes(db, "s", "s:u", 20_000, NOW);
  expect(mixes).toHaveLength(3);
  expect(mixes.every((mix) => artistsIn(mix).length >= 5)).toBe(true);
});

test("a song under two ids doesn't take two of the fifty slots", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  songsOf(db, ["Hurt"], 60);
  index(
    db,
    Array.from({ length: 30 }, (_, i) => song(`copy-${i}`, "Hurt", `Hurt ${i}`)),
  );
  heard(db, "s:u", ["Hurt"], 6);
  const titles = firstMix(db)?.songs.map((item) => item.title) ?? [];
  expect(titles).toHaveLength(50);
  expect(new Set(titles).size).toBe(50);
});

test("a stored day replays the same after a never pref and after the index changes", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  songsOf(db, ["Hurt", "Tool"], 40);
  heard(db, "s:u", ["Hurt", "Tool"], 6);
  const ids = () => idsOn(db, "s:u", 20_000);
  const first = ids();
  const dropped = first[0] ?? "";
  changeSong(db, "s:u", dropped, { never: true });
  const afterNever = ids();
  expect(afterNever).toEqual(first.filter((id) => id !== dropped));
  expect([ids(), ids()]).toEqual([afterNever, afterNever]);
  index(db, [song("late", "Hurt", "Late One")]);
  expect([ids(), ids(), ids()]).toEqual([afterNever, afterNever, afterNever]);
});

const listen = (db: ReturnType<typeof openLibraryDb>, account: string, title: string, times: number, daysAgo = 20, finished = true) => {
  for (let i = 0; i < times; i++)
    recordPlay(db, account, "", {
      song: song("p", "Hurt", title),
      started: NOW - daysAgo * DAY_MS - i * 60_000,
      listened: finished ? 200 : 5,
      finished,
    });
};
const hurt = (db: ReturnType<typeof openLibraryDb>, count: number) =>
  index(
    db,
    Array.from({ length: count }, (_, i) => song(`Hurt-${i}`, "Hurt", `Hurt ${i}`)),
  );
const titlesOn = (db: ReturnType<typeof openLibraryDb>, account = "s:u", liked = new Set<string>()) =>
  new Set(dailyMixes(db, "s", account, 20_000, NOW, liked)[0]?.songs.map((item) => item.title));
const inMix = (mix: Set<string | undefined>, from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => `Hurt ${from + i}`).filter((t) => mix.has(t));

test("songs you replayed come before songs you played once", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  hurt(db, 100);
  for (let i = 0; i < 100; i++) listen(db, "s:u", `Hurt ${i}`, i < 50 ? 6 : 1);
  expect(inMix(titlesOn(db), 0, 50)).toHaveLength(50);
});

test("at the same recency, a like outweighs a hundred replays", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  hurt(db, 100);
  db.transaction(() => {
    for (let i = 0; i < 100; i++) listen(db, "s:u", `Hurt ${i}`, i < 50 ? 1 : 100);
  })();
  const liked = new Set(Array.from({ length: 50 }, (_, i) => `Hurt-${i}`));
  expect(inMix(titlesOn(db, "s:u", liked), 0, 50)).toHaveLength(50);
}, 30_000);

test("songs you skip sink, but one skip doesn't sink a song you replay", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  hurt(db, 100);
  for (let i = 0; i < 100; i++) listen(db, "s:u", `Hurt ${i}`, 1);
  for (let i = 0; i < 50; i++) listen(db, "s:u", `Hurt ${i}`, 3, 10, false);
  expect(inMix(titlesOn(db), 50, 100)).toHaveLength(50);

  const loved = openLibraryDb(":memory:");
  createIndexTables(loved);
  hurt(loved, 100);
  for (let i = 0; i < 100; i++) listen(loved, "s:u", `Hurt ${i}`, i < 50 ? 40 : 1);
  for (let i = 0; i < 50; i++) listen(loved, "s:u", `Hurt ${i}`, 1, 10, false);
  expect(inMix(titlesOn(loved), 0, 50)).toHaveLength(50);
});

test("a liked song you keep skipping and never finish sinks", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  hurt(db, 101);
  listen(db, "s:u", "Hurt 100", 6);
  for (let i = 0; i < 50; i++) listen(db, "s:u", `Hurt ${i}`, 5, 10, false);
  const liked = new Set(Array.from({ length: 50 }, (_, i) => `Hurt-${i}`));
  expect(inMix(titlesOn(db, "s:u", liked), 0, 50)).toHaveLength(0);
});

test("songs left alone for a while come up before ones you just played", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  hurt(db, 100);
  for (let i = 0; i < 100; i++) listen(db, "s:u", `Hurt ${i}`, 1, i < 50 ? 60 : 14);
  expect(inMix(titlesOn(db), 0, 50)).toHaveLength(50);
});

test("a recently played like still beats a song left alone", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  hurt(db, 100);
  for (let i = 0; i < 100; i++) listen(db, "s:u", `Hurt ${i}`, 1, i < 50 ? 3 : 60);
  const liked = new Set(Array.from({ length: 50 }, (_, i) => `Hurt-${i}`));
  expect(inMix(titlesOn(db, "s:u", liked), 0, 50)).toHaveLength(50);
});

test("one account's skips are its own, and songs with the same taste differ between accounts", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  hurt(db, 100);
  for (const account of ["s:u", "s:v", "s:w"]) for (let i = 0; i < 100; i++) listen(db, account, `Hurt ${i}`, 1);
  for (let i = 0; i < 50; i++) listen(db, "s:u", `Hurt ${i}`, 3, 10, false);
  expect(inMix(titlesOn(db, "s:u"), 50, 100)).toHaveLength(50);
  const [v, w] = [titlesOn(db, "s:v"), titlesOn(db, "s:w")];
  expect(inMix(v, 0, 50).length).toBeGreaterThan(0);
  expect([...v].sort()).not.toEqual([...w].sort());
});

const SIX = ["A", "B", "C", "D", "E", "F"];
const knownIn = (mix?: { songs: { title?: string }[] }) => mix?.songs.filter((item) => Number(item.title?.split(" ")[1]) < 12).length;

test("someone who never repeats gets mostly songs they haven't played", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  songsOf(db, SIX, 24);
  for (let i = 0; i < 12; i++) heard(db, "s:u", SIX, 1, i);
  expect(knownIn(firstMix(db))).toBe(20);
});

test("someone who plays the same songs over and over gets mostly songs they know", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  songsOf(db, SIX, 24);
  for (let i = 0; i < 12; i++) heard(db, "s:u", SIX, 10, i);
  expect(knownIn(firstMix(db))).toBe(38);
});

const withOutsiders = (db: ReturnType<typeof openLibraryDb>) => {
  const near = ["N1", "N2", "N3", "N4", "N5"];
  songsOf(db, ["Seed", ...near, "Outer1", "Outer2"], 100);
  for (let i = 0; i < 10; i++) heard(db, "s:u", ["Seed", ...near], 1, i);
  heard(db, "s:u", ["N1", "Outer1"], 1, 90);
  heard(db, "s:u", ["N1", "Outer2"], 1, 91);
  for (let i = 10; i < 90; i++) heard(db, "s:u", ["Seed"], 1, i);
};
const byArtist = <T extends { artist?: string }>(mix: { songs: T[] } | undefined, prefix: string) =>
  mix?.songs.filter((item) => item.artist?.startsWith(prefix)) ?? [];

test("half of what's new in a mix is songs you never played by artists played next to it", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  withOutsiders(db);
  const mix = firstMix(db);
  expect(mix?.songs).toHaveLength(50);
  const outer = byArtist(mix, "Outer");
  expect(outer).toHaveLength(15);
  expect(outer.some((item) => ["Outer1 90", "Outer2 91"].includes(item.title ?? ""))).toBe(false);
});

const sounds = (db: ReturnType<typeof openLibraryDb>, ids: string[], level: number) => {
  for (const id of ids)
    db.query(
      "insert into song_features (server, song_id, bpm, key, energy, valence, danceability, updated) values ('s', ?, 120, 'C major', ?, ?, ?, 0)",
    ).run(id, level, level, level);
};
const withSounds = (db: ReturnType<typeof openLibraryDb>, account: string) => {
  const near = ["N1", "N2", "N3", "N4", "N5"];
  for (let i = 0; i < 10; i++) heard(db, account, ["Seed", ...near], 1, i);
  for (let i = 10; i < 90; i++) heard(db, account, ["Seed"], 1, i);
};
test("when audiomuse has analysed the library the new songs are the ones that sound like the mix", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  const near = ["N1", "N2", "N3", "N4", "N5"];
  songsOf(db, ["Seed", ...near], 100);
  songsOf(db, ["Close1", "Close2", "Close3", "Close4"], 5);
  songsOf(db, ["Distant1", "Distant2", "Distant3", "Distant4"], 10);
  sounds(
    db,
    [...Array.from({ length: 100 }, (_, i) => `Seed-${i}`), ...near.flatMap((n) => Array.from({ length: 100 }, (_, i) => `${n}-${i}`))],
    0.9,
  );
  sounds(
    db,
    ["Close1", "Close2", "Close3", "Close4"].flatMap((n) => Array.from({ length: 5 }, (_, i) => `${n}-${i}`)),
    0.9,
  );
  sounds(
    db,
    ["Distant1", "Distant2", "Distant3", "Distant4"].flatMap((n) => Array.from({ length: 10 }, (_, i) => `${n}-${i}`)),
    0.6,
  );
  withSounds(db, "s:u");
  const mix = firstMix(db);
  expect(byArtist(mix, "Close")).toHaveLength(15);
  expect(byArtist(mix, "Distant")).toHaveLength(0);
});

test("the sound-alike songs rotate between accounts", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  const near = ["N1", "N2", "N3", "N4", "N5"];
  songsOf(db, ["Seed", ...near], 100);
  songsOf(db, ["Close1", "Close2", "Close3", "Close4"], 10);
  sounds(
    db,
    [
      ...Array.from({ length: 100 }, (_, i) => `Seed-${i}`),
      ...["Close1", "Close2", "Close3", "Close4"].flatMap((n) => Array.from({ length: 10 }, (_, i) => `${n}-${i}`)),
    ],
    0.9,
  );
  const picks = ["s:u", "s:v", "s:w"].map((account) => {
    withSounds(db, account);
    return (dailyMixes(db, "s", account, 20_000, NOW)[0]?.songs ?? [])
      .filter((item) => item.artist?.startsWith("Close"))
      .map((item) => item.id)
      .sort()
      .join();
  });
  expect(new Set(picks).size).toBeGreaterThan(1);
});

test("a stored day with a discovery lane replays the same after likes and analysis change", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  withOutsiders(db);
  const ids = (liked = new Set<string>()) => dailyMixes(db, "s", "s:u", 20_000, NOW, liked)[0]?.songs.map((item) => item.id);
  const first = ids();
  sounds(
    db,
    ["Seed", "N1", "Outer1", "Outer2"].flatMap((n) => Array.from({ length: 100 }, (_, i) => `${n}-${i}`)),
    0.5,
  );
  expect([ids(new Set(["Outer1-3"])), ids(), ids()]).toEqual([first, first, first]);
});

test("a song set to never after the day is stored leaves it without a refill, and the day replays that way", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  withOutsiders(db);
  const ids = () => dailyMixes(db, "s", "s:u", 20_000, NOW)[0]?.songs.map((item) => item.id) ?? [];
  const first = ids();
  const gone = first.find((id) => id.startsWith("Outer")) as string;
  changeSong(db, "s:u", gone, { never: true });
  const after = ids();
  expect(after).toEqual(first.filter((id) => id !== gone));
  expect([ids(), ids()]).toEqual([after, after]);
});

test("songs set to never stay out of the discovery lane, whether it is found by sound or by company", () => {
  for (const analysed of [false, true]) {
    const db = openLibraryDb(":memory:");
    createIndexTables(db);
    withOutsiders(db);
    if (analysed)
      sounds(
        db,
        ["Seed", "N1", "Outer1", "Outer2"].flatMap((n) => Array.from({ length: 100 }, (_, i) => `${n}-${i}`)),
        0.5,
      );
    for (let i = 0; i < 50; i++) changeSong(db, "s:u", `Outer1-${i}`, { never: true });
    const outer = [...byArtist(firstMix(db), "Outer")];
    expect(outer.length).toBeGreaterThan(0);
    expect(outer.some((item) => Number(item.title?.split(" ")[1]) < 50 && item.artist === "Outer1")).toBe(false);
  }
});

test("a mix still fills when every song of its neighbours was played", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  songsOf(db, SIX, 12);
  for (let i = 0; i < 12; i++) heard(db, "s:u", SIX, 1, i);
  expect(firstMix(db)?.songs).toHaveLength(50);
});

test("skips never count as plays: not in what you played, your top artists, a song's last play or the daylist", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  index(db, [song("h1", "Hurt", "Rapture"), song("s1", "Skipper", "Nope")]);
  const morning = Date.UTC(2026, 9, 24, 8);
  for (let i = 1; i <= 3; i++)
    recordPlay(db, "s:u", "", { song: song("h1", "Hurt", "Rapture"), started: morning - i * DAY_MS, listened: 200, finished: true });
  for (let i = 1; i <= 5; i++)
    recordPlay(db, "s:u", "", {
      song: song("s1", "Skipper", "Nope"),
      started: morning - i * DAY_MS + 60_000,
      listened: 5,
      finished: false,
    });
  const l = listening(db, "s", "s:u", NOW);
  expect(l?.plays).toHaveLength(3);
  expect(l?.counts.has("skipper")).toBe(false);
  expect(l?.playedKeys.has(keyOf(song("s1", "Skipper", "Nope")))).toBe(false);
  expect(l?.signals.get(keyOf(song("s1", "Skipper", "Nope")))).toEqual({ plays: 0, skips: 5, last: 0 });
  const daylist = madeForYou(db, "s", "s:u", { day: 20_000, hour: 8, tzMinutes: 0 }, NOW).find((mix) => mix.id === "daylist");
  expect(daylist?.description).toContain("Hurt");
  expect(daylist?.description).not.toContain("Skipper");
});

test("only the last 30 days say how much you repeat", () => {
  const share = (daysAgo: number) => {
    const db = openLibraryDb(":memory:");
    createIndexTables(db);
    hurt(db, 3);
    for (let i = 0; i < 3; i++) listen(db, "s:u", `Hurt ${i}`, 10, daysAgo);
    return listening(db, "s", "s:u", NOW)?.familiar;
  };
  expect(share(40)).toBe(0.4);
  expect(share(5)).toBeCloseTo(0.4 + 0.45 * 0.8);
});

test("one skip dents a liked song but doesn't sink it below songs you never touched", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  hurt(db, 100);
  for (let i = 90; i < 100; i++) listen(db, "s:u", `Hurt ${i}`, 2);
  for (let i = 0; i < 50; i++) listen(db, "s:u", `Hurt ${i}`, 1, 10, false);
  const liked = new Set(Array.from({ length: 50 }, (_, i) => `Hurt-${i}`));
  expect(inMix(titlesOn(db, "s:u", liked), 0, 50)).toHaveLength(40);
});

test("a day made while the likes are unknown isn't kept, and one made with them replays", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  hurt(db, 100);
  for (let i = 0; i < 100; i++) listen(db, "s:u", `Hurt ${i}`, 1);
  const kept = () => db.query<{ n: number }, []>("select count(*) as n from mix_days").get()?.n;
  const unknown = () => new Set(dailyMixes(db, "s", "s:u", 20_000, NOW, null)[0]?.songs.map((item) => item.title));
  expect(unknown().size).toBe(50);
  expect(kept()).toBe(0);
  const liked = new Set(Array.from({ length: 50 }, (_, i) => `Hurt-${i}`));
  expect(inMix(titlesOn(db, "s:u", liked), 0, 50)).toHaveLength(50);
  expect(kept()).toBeGreaterThan(0);
  expect(inMix(unknown(), 0, 50)).toHaveLength(50);
  expect(inMix(titlesOn(db), 0, 50)).toHaveLength(50);
});

test("an artist that is a seed's fifth neighbour doesn't start a second mix around the same artists", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  const near = ["N1", "N2", "N3", "N4", "N5"];
  songsOf(db, ["Seed", ...near], 12);
  heard(db, "s:u", ["Seed"], 20);
  for (const [i, name] of near.entries()) heard(db, "s:u", ["Seed", name], 9 - i);
  const mixes = dailyMixes(db, "s", "s:u", 20_000, NOW);
  expect(mixes).toHaveLength(1);
  expect(artistsIn(mixes[0])).toEqual(["N1", "N2", "N3", "N4", "N5", "Seed"]);
});

test("a seed's neighbours without songs in the library don't take its slots", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  const near = ["N1", "N2", "N3", "N4", "N5"];
  songsOf(db, ["Seed", ...near], 12);
  heard(db, "s:u", ["Seed"], 80);
  heard(db, "s:u", ["Seed", "Ghost"], 30);
  for (const name of near) heard(db, "s:u", ["Seed", name], 6);
  expect(artistsIn(firstMix(db))).toEqual(["N1", "N2", "N3", "N4", "N5", "Seed"]);
});

test("a one-artist library still fills the mix from songs you have played", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  songsOf(db, ["Hurt"], 60);
  for (let i = 0; i < 60; i++) heard(db, "s:u", ["Hurt"], 1, i);
  expect(firstMix(db)?.songs).toHaveLength(50);
});

test("release radar shows the newest copy of a song, whichever id comes first", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  const created = (days: number) => new Date(NOW - days * DAY_MS).toISOString();
  index(db, [
    { ...song("a-old", "Hurt", "Rapture"), created: created(400) },
    { ...song("b-new", "Hurt", "Rapture"), created: created(2) },
    song("p", "Hurt", "Played"),
  ]);
  playsOf(db, "s:u", "Hurt", "Played");
  setFollow(db, "s:u", "Hurt", "followed");
  const radar = madeForYou(db, "s", "s:u", { day: 20_385, hour: 12, tzMinutes: 0 }, NOW).find((mix) => mix.id === "release-radar");
  expect(radar?.songs.map((item) => item.id)).toEqual(["b-new"]);
});

test("a song set to never stays out under every id it has", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  songsOf(db, ["Hurt"], 3);
  index(
    db,
    Array.from({ length: 3 }, (_, i) => song(`copy-${i}`, "Hurt", `Hurt ${i}`)),
  );
  heard(db, "s:u", ["Hurt"], 6);
  changeSong(db, "s:u", "Hurt-0", { never: true });
  const titles = dailyMixes(db, "s", "s:u", 20_001, NOW)[0]?.songs.map((item) => item.title);
  expect(titles?.sort()).toEqual(["Hurt 1", "Hurt 2"]);
});

test("release radar needs a follow: none for a light listener, none once unfollowed, and a follow changes the mixes version", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  const created = new Date(NOW - 2 * DAY_MS).toISOString();
  index(db, [
    { ...song("n", "Hurt", "New"), created },
    { ...song("p", "Hurt", "Played"), created: new Date(NOW - 300 * DAY_MS).toISOString() },
  ]);
  // One play is not enough to be auto-followed.
  recordPlay(db, "s:u", "", { song: song("p", "Hurt", "Played"), started: NOW - DAY_MS, listened: 200, finished: true });
  const radar = () => madeForYou(db, "s", "s:u", { day: 20_385, hour: 12, tzMinutes: 0 }, NOW).find((mix) => mix.id === "release-radar");
  expect(radar()).toBeUndefined();

  const before = mixesVersion(db, "s", "s:u");
  setFollow(db, "s:u", "Hurt", "followed");
  expect(mixesVersion(db, "s", "s:u")).not.toBe(before);
  expect(radar()?.songs.map((item) => item.id)).toEqual(["n"]);

  setFollow(db, "s:u", "Hurt", "unfollowed");
  expect(radar()).toBeUndefined();
});

test("release radar follows an artist you play often without you following them yourself", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  index(db, [{ ...song("n", "Hurt", "New"), created: new Date(NOW - DAY_MS).toISOString() }]);
  playsOf(db, "s:u", "Hurt", "Played");
  const mixes = madeForYou(db, "s", "s:u", { day: 20_385, hour: 12, tzMinutes: 0 }, NOW);
  expect(mixes.find((mix) => mix.id === "release-radar")?.songs.map((item) => item.id)).toEqual(["n"]);
});

test("a song on trial is in fresh finds and in one daily mix on one day, near what led to it, and in no other mix", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  const artists = Array.from({ length: 40 }, (_, i) => `Artist ${i}`);
  songsOf(db, artists, 20);
  for (let i = 0; i < 6; i++) heard(db, "s:u", artists, 1, i);
  index(
    db,
    ["n1", "n2", "n3", "n4", "n5"].map((id) => song(id, `New ${id}`, id)),
  );
  const fetched = (id: string, account: string, state: string) =>
    db.run(
      `insert into fetched_songs (key, account, artist, title, near, input, song_id, state, landed, checked)
       values ('${id}', '${account}', '', '', 'artist 3', '', '${id}', '${state}', 1, ${NOW})`,
    );
  fetched("n1", "s:u", "trial");
  fetched("n2", "s:other", "trial");
  fetched("n3", "s:u", "gone");
  fetched("n4", "s:u", "leaving");
  const on = (day: number, liked: Set<string> | null = new Set()) =>
    madeForYou(db, "s", "s:u", { day, hour: 9, tzMinutes: 0 }, NOW, new Set(), liked);
  const holding = (mixes: ReturnType<typeof on>, id: string) => mixes.filter((mix) => mix.songs.some((item) => item.id === id));
  const first = on(20_000);
  const [home, finds] = holding(first, "n1");
  expect(home?.id).toMatch(/^daily-/);
  expect(home?.songs).toHaveLength(50);
  expect(finds?.id).toBe("fresh-finds");
  expect(holding(first, "n1")).toHaveLength(2);
  expect(holding(first, "n2")).toEqual([]);
  expect(holding(first, "n3")).toEqual([]);
  expect(holding(first, "n4")).toEqual([]);
  expect(on(20_000).map((mix) => mix.songs)).toEqual(first.map((mix) => mix.songs));
  expect(holding(on(20_001), "n1").map((mix) => mix.id)).toEqual(["fresh-finds"]);
  fetched("n5", "s:u", "trial");
  expect(holding(on(20_002, null), "n5")).toHaveLength(2);
  expect(holding(on(20_003), "n5").map((mix) => mix.id)).toEqual(["fresh-finds"]);
  for (const mix of holding(first, "n1")) expect(holdsTrials(mix.name)).toBe(true);
});

test("a new song is in no mix while its id isn't known yet, though it is in the index", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  index(db, [{ ...song("n", "Hurt", "New"), created: new Date(NOW - DAY_MS).toISOString() }]);
  playsOf(db, "s:u", "Hurt", "Played");
  const holding = () =>
    madeForYou(db, "s", "s:u", { day: 20_385, hour: 12, tzMinutes: 0 }, NOW).filter((mix) => mix.songs.some((item) => item.id === "n"));
  expect(holding().map((mix) => mix.id)).toContain("release-radar");
  db.run(`insert into fetched_songs (key, account, artist, title, near, input, state)
    values ('hurt|new', 's:u', 'Hurt', 'New', 'hurt', '', 'asked')`);
  expect(holding()).toEqual([]);
});

test("someone who played nothing lately still gets the songs fetched for them", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  createFindTables(db);
  index(db, [song("n", "X", "Hit")]);
  db.run(`insert into fetched_songs (key, account, artist, title, near, input, song_id, state)
    values ('x|hit', 's:u', 'X', 'Hit', 'x', '', 'n', 'trial')`);
  const mixes = madeForYou(db, "s", "s:u", { day: 20_385, hour: 12, tzMinutes: 0 }, NOW);
  expect(mixes.map((mix) => [mix.id, mix.songs.map((item) => item.id)])).toEqual([["fresh-finds", ["n"]]]);
});

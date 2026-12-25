import { expect, test } from "bun:test";
import { openLibraryDb } from "./db";
import { recordPlay } from "./history";
import { keyOf, listening, madeForYou } from "./mixes";
import { createIndexTables } from "./search-index";
import { moodsOf } from "./theme-mixes";

const DAY_MS = 86_400_000;
const NOW = 20_000 * DAY_MS + 9 * 3_600_000;
const GENRES = ["gothic rock", "trip hop", "jazz", "house", "punk", "folk", "soul", "techno"];
const YEARS = [1984, 1995, 2004, 2015];

function library() {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  const add = db.query(
    "insert into idx_items (server, kind, id, folder, name, norm, plays, data, generation) values ('s', 'song', ?, '1', 'n', 'n', 0, ?, 1)",
  );
  for (const [g, genre] of GENRES.entries())
    for (let a = 0; a < 6; a++)
      for (let i = 0; i < 24; i++) {
        const id = `${g}-${a}-${i}`;
        const song = { id, artist: `Artist ${g}${a}`, title: `Song ${id}`, genre, year: YEARS[i % YEARS.length] };
        add.run(id, JSON.stringify(song));
        if (a < 4 && i < 8)
          recordPlay(db, "s:u", "", {
            song,
            started: NOW - (1 + ((g * 7 + a + i) % 28)) * DAY_MS - g * 3 * 3_600_000,
            listened: 200,
            finished: true,
          });
      }
  return db;
}

const at = (day: number, hour = 9) => ({ day, hour, zone: "UTC" });
const themesOn = (db: ReturnType<typeof library>, day: number) =>
  madeForYou(db, "s", "s:u", at(day), NOW).filter((mix) => mix.id.startsWith("theme-"));

test("the longest genre word decides the mood", () => {
  expect(moodsOf("dream pop").sort()).toEqual(["chill", "melancholy"]);
  expect(moodsOf("gothic rock")).toEqual(["melancholy"]);
  expect(moodsOf("spoken word")).toEqual([]);
});

test("a day has mixes by genre, mood and decade that rest two days, share no song, and stay the same all day", () => {
  const db = library();
  const days = [0, 1, 2, 3, 4, 5, 6].map((offset) => themesOn(db, 20_000 + offset));
  const names = days.map((mixes) => mixes.map((mix) => mix.name));
  expect(names[0]?.length).toBeGreaterThanOrEqual(4);
  for (const [index, today] of names.entries())
    for (const name of today) expect([...(names[index + 1] ?? []), ...(names[index + 2] ?? [])]).not.toContain(name);
  expect(new Set(names.flat()).size).toBeGreaterThan(10);
  for (const mixes of days) {
    const keys = mixes.flatMap((mix) => mix.songs.map(keyOf));
    expect(new Set(keys).size).toBe(keys.length);
  }
  const last = days.at(-1);
  recordPlay(db, "s:u", "", {
    song: { id: "0-0-0", artist: "Artist 00", title: "Song 0-0-0" },
    started: NOW,
    listened: 200,
    finished: true,
  });
  expect(themesOn(db, 20_006)).toEqual(last as NonNullable<typeof last>);
});

test("a decade's mix only has songs of that decade", () => {
  const db = library();
  const decades = [0, 1, 2, 3].flatMap((offset) => themesOn(db, 20_000 + offset)).filter((mix) => /^\d0s mix$/.test(mix.name));
  expect(decades.length).toBeGreaterThan(1);
  for (const mix of decades) for (const song of mix.songs) expect(`${String(song.year).slice(2, 3)}0s mix`).toBe(mix.name);
});

test("the daylist is named after the genre you play then, and the night lasts past midnight", () => {
  const db = library();
  const daylist = (day: number, hour: number) => madeForYou(db, "s", "s:u", at(day, hour), NOW).find((mix) => mix.id === "daylist");
  const evening = daylist(20_000, 23);
  expect(evening?.name).toMatch(/^daylist · .+ \w+day night$/);
  expect(GENRES.some((genre) => evening?.name.includes(genre))).toBe(true);
  expect(daylist(20_001, 2)).toEqual(evening as NonNullable<typeof evening>);
  expect(daylist(20_001, 9)?.name).not.toBe(evening?.name);
});

test("a song on trial is in no mix by theme", () => {
  const db = library();
  db.run(
    `insert into fetched_songs (key, account, artist, title, near, input, song_id, state, landed, checked)
     values ('x', 's:u', '', '', 'artist 00', '', '0-0-9', 'trial', 1, ${NOW})`,
  );
  expect(listening(db, "s", "s:u", NOW)?.fresh).toHaveLength(1);
  for (let day = 0; day < 6; day++)
    for (const mix of madeForYou(db, "s", "s:u", at(20_000 + day), NOW))
      if (mix.id !== "fresh-finds" && !mix.id.startsWith("daily-")) expect(mix.songs.map((song) => song.id)).not.toContain("0-0-9");
});

test("three artists who share genre, mood and decade make one theme, not three", () => {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  for (let a = 0; a < 3; a++)
    for (let i = 0; i < 90; i++) {
      const song = { id: `${a}-${i}`, artist: `Artist ${a}`, title: `Song ${a} ${i}`, genre: "gothic rock", year: 1984 };
      db.query(
        "insert into idx_items (server, kind, id, folder, name, norm, plays, data, generation) values ('s', 'song', ?, '1', 'n', 'n', 0, ?, 1)",
      ).run(song.id, JSON.stringify(song));
      if (i < 10) recordPlay(db, "s:u", "", { song, started: NOW - (i + 1) * DAY_MS, listened: 200, finished: true });
    }
  expect(themesOn(db, 20_000)).toHaveLength(1);
});

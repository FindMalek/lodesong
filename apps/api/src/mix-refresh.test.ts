import { afterEach, expect, test } from "bun:test";
import { isOurs, signed } from "@lodesong/shared/made-mixes";
import { openLibraryDb } from "./db";
import { recordPlay } from "./history";
import { localTime, zoneNamed } from "./local-time";
import { MixRefresh } from "./mix-refresh";
import { changeSong } from "./prefs";
import { createIndexTables } from "./search-index";

const HOUR = 3_600_000;
const DAY_MS = 24 * HOUR;
/** A Sunday in Paris, 08:00 there and 06:00 UTC. */
const NOW = Date.UTC(2026, 6, 5, 6);

interface FakePlaylist {
  id: string;
  name: string;
  owner: string;
  comment: string;
  created: string;
  changed: string;
  readonly?: boolean;
  validUntil?: string;
  songs: string[];
}

const servers: { stop(close: boolean): unknown }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

function setup(artists = 12, playlists: Partial<FakePlaylist>[] = []) {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  for (let a = 0; a < artists; a++)
    for (let i = 0; i < 30; i++) {
      const song = { id: `${a}-${i}`, artist: `Artist ${a}`, title: `Song ${a} ${i}`, genre: a % 2 ? "jazz" : "techno", year: 1995 };
      db.query(
        "insert into idx_items (server, kind, id, folder, name, norm, plays, data, generation) values ('s', 'song', ?, '1', 'n', 'n', 0, ?, 1)",
      ).run(song.id, JSON.stringify(song));
      if (i < 10) recordPlay(db, "s:Demo", "", { song, started: NOW - (i * artists + a + 1) * 8 * HOUR, listened: 200, finished: true });
    }
  const lists: FakePlaylist[] = playlists.map((item, index) => ({
    id: `old-${index}`,
    name: "",
    owner: "demo",
    comment: "",
    created: new Date(NOW - 30 * DAY_MS).toISOString(),
    changed: new Date(NOW - 30 * DAY_MS).toISOString(),
    songs: ["mine"],
    ...item,
  }));
  const writes: string[] = [];
  const failing = new Set<string>();
  const during: { write?: () => void; list?: () => void } = {};
  let made = 0;
  const navidrome = Bun.serve({
    port: 0,
    fetch: (request) => {
      const url = new URL(request.url);
      const call = url.pathname.replace("/rest/", "");
      const get = (name: string) => url.searchParams.get(name);
      const ok = (body: object = {}) => Response.json({ "subsonic-response": { status: "ok", ...body } });
      if (failing.has("all") || failing.has(call)) return new Response("down", { status: 500 });
      if (call === "getStarred2") return ok({ starred2: {} });
      if (call === "getPlaylists") {
        const listed = lists.map(({ songs: _, ...rest }) => rest);
        during.list?.();
        return ok({ playlists: { playlist: listed } });
      }
      if (call === "getPlaylist") return ok({ playlist: lists.find((item) => item.id === get("id")) });
      during.write?.();
      writes.push(`${call} ${get("playlistId") ?? get("id") ?? get("name")}`);
      const existing = lists.find((item) => item.id === (get("playlistId") ?? get("id")));
      if (call === "createPlaylist") {
        const songs = url.searchParams.getAll("songId");
        if (existing) return Object.assign(existing, { songs }) && ok({ playlist: { id: existing.id } });
        const id = `new-${++made}`;
        const time = new Date(NOW).toISOString();
        lists.push({ id, name: get("name") ?? "", owner: "demo", comment: "", created: time, changed: time, songs });
        return failing.has("answer") ? new Response("late", { status: 504 }) : ok({ playlist: { id } });
      }
      if (call === "updatePlaylist" && existing) Object.assign(existing, { name: get("name"), comment: get("comment") });
      if (call === "deletePlaylist" && existing) lists.splice(lists.indexOf(existing), 1);
      return ok();
    },
  });
  servers.push(navidrome);
  const signedIn = { yes: true };
  const refresh = new MixRefresh({
    db,
    upstreams: [{ id: "s", url: `http://127.0.0.1:${navidrome.port}` }],
    accounts: () => ["s:demo", "s:Demo"],
    credentials: () => (signedIn.yes ? { user: "demo", token: "t", salt: "s" } : null),
  });
  db.run("insert into meta (key, value) values ('mixes-zone:s:demo', 'Europe/Paris')");
  const named = (name: string) => lists.filter((item) => item.name === name);
  return { db, refresh, lists, writes, failing, during, signedIn, named };
}

test("local time follows the zone and its summer time", () => {
  expect(localTime("Europe/Paris", Date.UTC(2026, 9, 24, 22, 30))).toEqual({ day: Date.UTC(2026, 9, 25) / DAY_MS, hour: 0 });
  expect(localTime("Europe/Paris", Date.UTC(2026, 9, 25, 22, 30))).toEqual({ day: Date.UTC(2026, 9, 25) / DAY_MS, hour: 23 });
});

test("the mixes are saved, signed, and turn over at the listener's midnight without anyone opening lodesong", async () => {
  const { refresh, lists, writes, named } = setup();
  await refresh.tick(NOW);
  expect(named("daily mix 6")).toHaveLength(1);
  expect(lists.every(isOurs)).toBe(true);
  expect(new Set(lists.map((item) => item.name)).size).toBe(lists.length);
  const { id, songs: before } = structuredClone(named("daily mix 1")[0] as FakePlaylist);

  writes.length = 0;
  await refresh.tick(NOW + HOUR);
  expect(writes).toEqual([]);

  await refresh.tick(Date.UTC(2026, 6, 5, 21, 59));
  expect(named("daily mix 1")[0]?.songs).toEqual(before);
  await refresh.tick(Date.UTC(2026, 6, 5, 22, 1));
  expect(named("daily mix 1")[0]?.songs).not.toEqual(before);
  expect(named("daily mix 1")[0]?.id).toBe(id);
});

test("home shows what was saved, with the playlist of each, also when two ask at once", async () => {
  const { refresh, lists } = setup();
  const [first, second] = await Promise.all([refresh.row("s:demo", "Europe/Paris", NOW), refresh.row("s:Demo", "Europe/Paris", NOW)]);
  expect(first).toEqual(second as NonNullable<typeof second>);
  expect(first).toHaveLength(lists.length);
  expect(first[0]?.id).toBe("daylist");
  for (const mix of first) {
    const playlist = lists.find((item) => item.id === mix.playlist);
    expect(playlist?.name).toBe(mix.name);
    expect(playlist?.songs).toEqual(mix.songs.map((song) => song.id));
  }
});

test.each([["updatePlaylist"], ["answer"]])("a playlist whose %s was lost is finished later, not made twice", async (lost) => {
  const { refresh, lists, failing, named } = setup();
  failing.add(lost);
  await refresh.tick(NOW);
  await refresh.tick(NOW);
  failing.clear();
  await refresh.tick(NOW);
  expect(named("daily mix 1")).toHaveLength(1);
  expect(lists.every(isOurs)).toBe(true);
});

test("navidrome being away, or nobody signed in, changes nothing and is made up for later", async () => {
  const { refresh, lists, failing, signedIn, named } = setup();
  await refresh.tick(NOW);
  const saved = structuredClone(lists);
  failing.add("all");
  await refresh.tick(NOW + DAY_MS);
  failing.clear();
  signedIn.yes = false;
  await refresh.tick(NOW + DAY_MS);
  expect(lists).toEqual(saved);
  signedIn.yes = true;
  await refresh.tick(NOW + DAY_MS);
  expect(named("daily mix 1")[0]?.songs).not.toEqual(saved.find((item) => item.name === "daily mix 1")?.songs);
});

test("mixes from before are taken over, the newest of two, and nothing unsigned is ever written over or removed", async () => {
  const theirs: Partial<FakePlaylist>[] = [
    { id: "own-name", name: "daily mix 2", comment: "my running songs" },
    { id: "own-empty", name: "jazz mix" },
    { id: "own-finds", name: "fresh finds", comment: "from the market" },
    { id: "own-weekly", name: "night drive · weekly", comment: "neon and slow" },
    { id: "older", name: "daily mix 1", comment: "Artist 1, Artist 2", changed: new Date(NOW - 40 * DAY_MS).toISOString() },
    { id: "odd", name: "constructor", comment: "x" },
    { id: "smart-2", name: "daily mix 6", validUntil: "2027-01-01T00:00:00Z", comment: signed("Artist 5", "daily mix 6") },
    { id: "renamed", name: "keep this", comment: signed("Artist 3", "daily mix 3") },
    { id: "someone", name: "daily mix 4", owner: "other", comment: signed("Artist 4", "daily mix 4") },
    { id: "smart", name: "daily mix 5", readonly: true, comment: signed("Artist 5", "daily mix 5") },
  ];
  const { refresh, lists, writes } = setup(12, [
    ...theirs,
    { id: "newer", name: "daily mix 1", comment: "Artist 1, Artist 2, Artist 3" },
    { id: "daylist", name: "daylist", comment: "monday morning: Artist 1" },
    { id: "unused", name: "gone mix", comment: signed("Artist 1 and more", "gone mix") },
    { id: "unused-2", name: "gone too mix", comment: signed("Artist 1 and more", "gone too mix") },
    { id: "unused-3", name: "on this day", comment: signed("what you played around july 5 last year", "on this day") },
  ]);
  await refresh.tick(NOW);
  for (const { id } of theirs) {
    expect(lists.find((item) => item.id === id)?.songs).toEqual(["mine"]);
    expect(writes.filter((write) => write.endsWith(` ${id}`))).toEqual([]);
  }
  expect(lists.find((item) => item.id === "newer")?.songs.length).toBeGreaterThan(20);
  expect(lists.find((item) => item.id === "daylist")?.name).toStartWith("daylist · ");
  expect(lists.some((item) => item.id === "unused-3")).toBe(false);
  expect(
    lists.filter((item) => item.id.startsWith("unused")).every((item) => item.name !== "gone mix" && item.name !== "gone too mix"),
  ).toBe(true);
});

test("a song marked never while the playlists are written leaves them at the next look", async () => {
  const { db, refresh, lists, during } = setup();
  const never = { id: "" };
  during.write = () => {
    never.id ||= (db.query("select json_extract(keys, '$[0]') as key from mix_days where id = 'daily-6'").get() as { key: string }).key
      .split("\u0000")[1]
      ?.replace("song ", "")
      .replace(" ", "-") as string;
    changeSong(db, "s:Demo", never.id, { never: true });
  };
  await refresh.tick(NOW);
  const holding = () => lists.filter((item) => item.songs.includes(never.id)).length;
  expect(holding()).toBeGreaterThan(0);
  during.write = undefined;
  await refresh.tick(NOW);
  expect(holding()).toBe(0);
});

test("a zone has one name however it is spelled, and an unknown one has none", () => {
  expect(zoneNamed("eUrOpE/pArIs")).toBe("Europe/Paris");
  expect(zoneNamed("Not/AZone")).toBeNull();
  expect(zoneNamed("")).toBeNull();
});

test("a mix a person renamed is theirs, and gets a successor", async () => {
  const { refresh, writes, named } = setup();
  await refresh.tick(NOW);
  const mine = named("daily mix 1")[0] as FakePlaylist;
  Object.assign(mine, { name: "for the road", songs: ["mine"] });
  writes.length = 0;
  await refresh.tick(NOW + DAY_MS);
  expect(writes.filter((write) => write.endsWith(` ${mine.id}`))).toEqual([]);
  expect(named("daily mix 1")).toHaveLength(1);
});

test("the daylist turns with the part of the day, in the zone home was last opened in", async () => {
  const { refresh, lists } = setup();
  const daylist = () => lists.find((item) => item.name.startsWith("daylist"));
  await refresh.tick(NOW);
  const first = structuredClone(daylist());
  expect(first?.name).toEndWith(" morning");
  await refresh.tick(NOW + 5 * HOUR);
  expect(daylist()?.name).toEndWith(" afternoon");
  await refresh.row("s:demo", "Asia/Tokyo", NOW + 5 * HOUR);
  expect(daylist()?.name).toEndWith(" evening");
  expect(daylist()?.id).toBe(first?.id as string);
});

test("an index that is empty for a moment removes nothing", async () => {
  const { db, refresh, lists } = setup();
  await refresh.tick(NOW);
  const count = lists.length;
  db.run("delete from idx_items");
  await refresh.tick(NOW + DAY_MS);
  expect(lists).toHaveLength(count);
});

test("new songs are saved for someone who never played anything here", async () => {
  const { db, refresh, lists } = setup();
  db.run("delete from plays");
  db.run(
    `insert into fetched_songs (key, account, artist, title, near, input, song_id, state, landed, checked)
     values ('x', 's:demo', '', '', '', '', '0-0', 'trial', 1, ${NOW})`,
  );
  await refresh.tick(NOW);
  expect(lists.map(({ name, songs }) => ({ name, songs }))).toEqual([{ name: "fresh finds", songs: ["0-0"] }]);
  expect(lists.every(isOurs)).toBe(true);
});

test("a person's own playlist without a description stays theirs when an answer is lost", async () => {
  const { refresh, lists, failing } = setup(12, [{ id: "own", name: "daily mix 1" }]);
  failing.add("createPlaylist");
  await refresh.tick(NOW);
  failing.clear();
  await refresh.tick(NOW);
  expect(lists.find((item) => item.id === "own")).toMatchObject({ comment: "", songs: ["mine"] });
  expect(lists.filter((item) => item.name === "daily mix 1")).toHaveLength(2);
});

test("a playlist someone makes under a mix's name while navidrome fails stays theirs", async () => {
  const { refresh, lists, failing, named } = setup();
  failing.add("createPlaylist");
  await refresh.tick(NOW);
  failing.clear();
  const time = new Date(NOW + HOUR).toISOString();
  lists.push({ id: "own", name: "daily mix 1", owner: "demo", comment: "", created: time, changed: time, songs: ["mine"] });
  await refresh.tick(NOW);
  expect(lists.find((item) => item.id === "own")).toMatchObject({ comment: "", songs: ["mine"] });
  expect(named("daily mix 1")).toHaveLength(2);
});

test("a playlist renamed while the mixes are being saved is neither written over nor removed", async () => {
  const { refresh, lists, during } = setup();
  await refresh.tick(NOW);
  const mine = lists.find((item) => item.name === "daily mix 1") as FakePlaylist;
  const dropped = { ...mine, id: "dropped", name: "old mix", comment: signed("x", "old mix"), songs: ["mine"] };
  lists.push(dropped);
  const songs = mine.songs;
  during.list = () => {
    mine.name = "road trip";
    dropped.name = "keep me";
  };
  await refresh.tick(NOW + DAY_MS);
  await refresh.tick(NOW + DAY_MS);
  expect(lists.find((item) => item.id === mine.id)).toMatchObject({ name: "road trip", songs });
  expect(lists.find((item) => item.id === "dropped")).toMatchObject({ name: "keep me", songs: ["mine"] });
});

test("home plays the songs navidrome has when only half of a save got through", async () => {
  const { refresh, lists, failing } = setup();
  await refresh.tick(NOW);
  failing.add("updatePlaylist");
  for (const mix of await refresh.row("s:demo", undefined, NOW + DAY_MS))
    expect(lists.find((item) => item.id === mix.playlist)).toMatchObject({ name: mix.name, songs: mix.songs.map((song) => song.id) });
});

test("marking every song never empties the row and removes the playlists, an empty index doesn't", async () => {
  const { db, refresh, lists } = setup(3);
  await refresh.tick(NOW);
  expect(lists.length).toBeGreaterThan(0);
  const items = db.query<Record<string, string | number>, []>("select * from idx_items").all();
  db.run("delete from idx_items");
  await refresh.tick(NOW + DAY_MS);
  expect(lists.length).toBeGreaterThan(0);
  const add = db.query(
    "insert into idx_items (server, kind, id, folder, name, norm, plays, data, generation) values ('s', 'song', ?, '1', 'n', 'n', 0, ?, 1)",
  );
  for (const item of items) {
    add.run(item.id as string, item.data as string);
    changeSong(db, "s:Demo", item.id as string, { never: true });
  }
  await refresh.tick(NOW + DAY_MS);
  expect(lists).toEqual([]);
  expect(await refresh.row("s:demo", undefined, NOW + DAY_MS)).toEqual([]);
});

test("plays under a spelling that is signed out still count, and one with an impossible date doesn't stop the mixes", async () => {
  const { db, refresh, lists } = setup();
  db.run("update plays set account = 's:DEMO'");
  const song = { id: "0-0", artist: "Artist 0", title: "Song 0 0" };
  recordPlay(db, "s:DEMO", "", { song, started: 8_640_000_000_000_001, listened: 200, finished: true });
  await refresh.tick(NOW);
  expect(lists.some((item) => item.name === "daily mix 1")).toBe(true);
});

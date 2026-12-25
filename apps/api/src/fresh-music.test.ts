import { afterEach, expect, test } from "bun:test";
import { signed } from "@lodesong/shared/made-mixes";
import { openLibraryDb } from "./db";
import { Deezer } from "./deezer";
import { type Find, freeze, markShown, pausedReason, setPaused } from "./fresh-finds";
import { FreshMusic } from "./fresh-music";
import { recordPlay } from "./history";
import { LyterionTrials } from "./lyterion-trials";
import { createIndexTables } from "./search-index";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 23, 12);
const NEW = "new-1";
const CREDENTIALS = { user: "u", token: "t", salt: "s" };

interface Person {
  starred?: string[];
  albums?: string[];
  ratings?: Record<string, number>;
  playlists?: { name: string; comment?: string; songs: string[]; validUntil?: string }[];
  fails?: string;
}

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

function navidrome(people: Record<string, Person>) {
  const server = Bun.serve({
    port: 0,
    fetch: (request) => {
      const url = new URL(request.url);
      const endpoint = url.pathname.split("/").at(-1) ?? "";
      const person = people[url.searchParams.get("u") ?? ""];
      const id = url.searchParams.get("id") ?? "";
      if (!person || person.fails === endpoint) return new Response("no", { status: 500 });
      const answers: Record<string, unknown> = {
        getStarred2: { starred2: { album: person.albums?.map((album) => ({ id: album })) } },
        getSong: {
          song: { id, albumId: `al-${id}`, starred: person.starred?.includes(id) ? "2026" : undefined, userRating: person.ratings?.[id] },
        },
        getPlaylists: { playlists: { playlist: person.playlists?.map((list, i) => ({ id: String(i), ...list })) } },
        getPlaylist: { playlist: { entry: person.playlists?.[Number(id)]?.songs.map((song) => ({ id: song })) } },
      };
      return Response.json({ "subsonic-response": { status: "ok", ...(answers[endpoint] as object) } });
    },
  });
  stops.push(() => server.stop(true));
  return `http://127.0.0.1:${server.port}`;
}

const DEEZER: Record<string, unknown[]> = {
  "/search/artist": [{ id: 1, name: "Hurt" }],
  "/artist/1/related": ["Hurt", "Owned", "Unfollowed", ...Array.from({ length: 12 }, (_, i) => `Stranger ${i}`)].map((name, i) => ({
    id: 10 + i,
    name,
  })),
};
const deezer = new Deezer((async (input: string) => {
  const { pathname } = new URL(input);
  const top = /^\/artist\/(\d+)\/top$/.exec(pathname)?.[1];
  const name = (DEEZER["/artist/1/related"] as { id: number; name: string }[]).find((artist) => artist.id === Number(top))?.name;
  const data = name
    ? [
        { id: 900 + Number(top), title: "Hit (Live)", artist: { name } },
        { id: 100 + Number(top), title: "Hit", artist: { name } },
      ]
    : (DEEZER[pathname] ?? []);
  return Response.json({ data });
}) as unknown as typeof fetch);

function setup(
  people: Record<string, Person>,
  { signedIn = Object.keys(people), busyEvery = 0, active = [] as string[], ignored = [] as string[], lyterionFails = false } = {},
) {
  const db = openLibraryDb(":memory:");
  createIndexTables(db);
  for (const [artist, title] of [
    ["Hurt", "One"],
    ["Owned", "Two"],
  ])
    db.query(
      "insert into idx_items (server, kind, id, folder, name, norm, plays, data, generation) values ('s', 'song', ?, '1', 'n', 'n', 0, ?, 1)",
    ).run(title as string, JSON.stringify({ id: title, artist, title }));
  recordPlay(db, "s:u", "", { song: { id: "One", artist: "Hurt", title: "One" }, started: NOW - DAY, listened: 200, finished: true });
  const calls: string[] = [];
  const files = new Map<string, string>();
  const removed: string[] = [];
  const sinces: number[] = [];
  let asked = 0;
  const lyterion = (async (url: string, init: RequestInit) => {
    const path = url.split("/player/")[1] as string;
    const body = JSON.parse(String(init.body)) as { input?: string; recordingId?: string; checked?: string[]; since?: number };
    const id = body.recordingId ?? "";
    calls.push(`${path} ${body.input ?? id}`);
    if (path === "trial") {
      if (busyEvery && ++asked % busyEvery) return new Response("busy", { status: 412 });
      const made = `wish-trial-${files.size + 1}`;
      files.set(made, `new-${files.size + 1}`);
      return Response.json({ recordingId: made });
    }
    if (path === "wishlist/status")
      return Response.json(files.has(id) ? { status: "placed", songId: files.get(id) } : { status: "gone", stage: "gone" });
    if (path === "trial/remove") {
      if (lyterionFails) return new Response("", { status: 500 });
      sinces.push(body.since ?? 0);
      const unchecked = active.filter((user) => !body.checked?.includes(user));
      if (unchecked.length) return Response.json({ asked: false, unchecked });
      files.delete(id);
      removed.push(id);
    }
    return Response.json({ kept: true, asked: true });
  }) as unknown as typeof fetch;
  const music = new FreshMusic({
    db,
    upstreams: [{ id: "s", url: navidrome(people) }] as never,
    deezer,
    trials: new LyterionTrials({ url: "http://lyterion", token: "t" }, lyterion),
    admins: () => ["s:u"],
    accounts: () => signedIn.map((user) => `s:${user}`),
    ignored,
    credentials: (_, user) => (signedIn.includes(user) ? { ...CREDENTIALS, user } : null),
  });
  const finds = () => db.query<Find, []>("select * from fetched_songs order by rowid").all();
  const did = (path: string) => calls.filter((call) => call.startsWith(`${path} `)).map((call) => call.split(" ")[1]);
  return { db, music, finds, did, removed, sinces };
}

/** One song on trial, offered on the first day, with the next look a week later. */
async function aWeekLater(
  people: Record<string, Person>,
  {
    signedIn = Object.keys(people),
    offered = true,
    after = 7 * DAY,
    active,
  }: { signedIn?: string[]; offered?: boolean; after?: number; active?: string[] } = {},
) {
  const made = setup(people, { signedIn, active });
  made.db.run(`insert into fetched_songs (key, account, artist, title, near, input, recording_id, song_id, state, landed)
    values ('x|hit', 's:u', 'X', 'Hit', 'hurt', '', 'wish-trial-1', '${NEW}', 'asked', ${NOW})`);
  made.db.run(`insert into meta (key, value) values ('fresh-music-planned:s:u', '${NOW + 30 * DAY}')`);
  return { ...made, offered, after };
}

async function verdict(
  people: Record<string, Person>,
  options: {
    signedIn?: string[];
    offered?: boolean;
    after?: number;
    active?: string[];
    before?: (db: ReturnType<typeof openLibraryDb>) => void;
  } = {},
) {
  const { db, music, finds, removed, offered, after } = await aWeekLater(people, options);
  const trials = (music as unknown as { deps: { trials: LyterionTrials } }).deps.trials;
  trials.status = async () => ({ status: "placed", songId: NEW });
  await music.tick(NOW);
  if (offered) markShown(db, "s:u", [NEW], NOW);
  options.before?.(db);
  await music.tick(NOW + after);
  return removed.length ? "removed" : finds()[0]?.state === "kept" ? "kept" : "waits";
}

test("a song nobody kept leaves a week after it was offered, even though lodesong's own playlists hold it", async () => {
  const playlists = ["fresh finds", "daily mix 1"].map((name) => ({ name, songs: [NEW] }));
  expect(await verdict({ u: { playlists } })).toBe("removed");
  expect(await verdict({ u: { playlists: [{ name: "recent", songs: [NEW], validUntil: "2026" }] } })).toBe("removed");
});

test("a like, a liked album, a good rating, a playlist or a moment keeps it, whoever's it is", async () => {
  expect(await verdict({ u: { starred: [NEW] } })).toBe("kept");
  expect(await verdict({ u: { albums: [`al-${NEW}`] } })).toBe("kept");
  expect(await verdict({ u: { ratings: { [NEW]: 4 } } })).toBe("kept");
  expect(await verdict({ u: { playlists: [{ name: "daily mix 1 favourites", songs: [NEW] }] } })).toBe("kept");
  for (const name of ["roadtrip · weekly", "focus mix", "Daily Mix 1"])
    expect(await verdict({ u: { playlists: [{ name, songs: [NEW] }] } })).toBe("kept");
  expect(await verdict({ u: {}, other: { starred: [NEW] } })).toBe("kept");
  const moment = (db: ReturnType<typeof openLibraryDb>) =>
    db.run(`insert into moments (account, song_id, song, at, created) values ('s:u', '${NEW}', '{}', 1, 1)`);
  expect(await verdict({ u: {} }, { before: moment })).toBe("kept");
  const elsewhere = (db: ReturnType<typeof openLibraryDb>) =>
    db.run(`insert into moments (account, song_id, song, at, created) values ('t:u', '${NEW}', '{}', 1, 1)`);
  expect(await verdict({ u: {} }, { before: elsewhere })).toBe("removed");
});

test("nothing leaves while anybody's likes or playlists can't be read, before its week is over, or before it was offered", async () => {
  for (const fails of ["getStarred2", "getSong", "getPlaylists", "getPlaylist"])
    expect(
      await verdict({ u: { playlists: [{ name: "mine", songs: [] }] }, other: { fails, playlists: [{ name: "x", songs: [] }] } }),
    ).toBe("waits");
  expect(await verdict({ u: {} }, { active: ["u", "partner"] })).toBe("waits");
  expect(await verdict({ u: {} }, { active: ["u"] })).toBe("removed");
  expect(await verdict({ u: {} }, { before: freeze })).toBe("waits");
  expect(await verdict({ u: {} }, { signedIn: [] })).toBe("waits");
  expect(await verdict({ u: {} }, { after: 6 * DAY })).toBe("waits");
  expect(await verdict({ u: {} }, { offered: false, after: 60 * DAY })).toBe("waits");
});

test("a playlist lodesong made doesn't keep a song, one renamed by a person does", async () => {
  const comment = signed("new from artists you follow: Hurt", "release radar");
  expect(await verdict({ u: { playlists: [{ name: "release radar", comment, songs: [NEW] }] } })).toBe("removed");
  expect(await verdict({ u: { playlists: [{ name: "keepers", comment, songs: [NEW] }] } })).toBe("kept");
});

test("a like counts even when the same person's playlists can't be read", async () => {
  for (const fails of ["getPlaylists", "getPlaylist"])
    expect(await verdict({ u: { starred: [NEW], fails, playlists: [{ name: "x", songs: [] }] } })).toBe("kept");
});

test("a like still keeps a song while somebody else's can't be read", async () => {
  expect(await verdict({ u: { starred: [NEW] }, other: { fails: "getStarred2" } })).toBe("kept");
});

test("a batch arrives one song at a time through a busy lyterion, by artists that aren't owned or unfollowed", async () => {
  const { db, music, finds, did } = setup({ u: {} }, { busyEvery: 3 });
  for (let i = 0; i < 8; i++)
    recordPlay(db, "s:u", "", {
      song: { id: `p${i}`, artist: `Played ${i}`, title: "x" },
      started: NOW - DAY,
      listened: 200,
      finished: true,
    });
  DEEZER["/search/artist"] = Array.from({ length: 8 }, (_, i) => ({ id: 1, name: `Played ${i}` }));
  db.run("insert into followed_artists (account, key, name, status) values ('s:u', 'unfollowed', 'Unfollowed', 'unfollowed')");
  for (let i = 0; i < 20; i++) await music.tick(NOW + i * 600_000);
  expect(finds()).toHaveLength(6);
  expect(finds().every((find) => find.artist.startsWith("Stranger") && find.title === "Hit" && find.state === "trial")).toBe(true);
  expect(new Set(finds().map((find) => find.artist)).size).toBe(6);
  expect(finds().every((find) => find.landed !== null)).toBe(true);
  expect(did("trial")).toHaveLength(18);
  await music.tick(NOW + 2 * DAY);
  expect(finds()).toHaveLength(6);
  await music.tick(NOW + 4 * DAY);
  expect(finds()).toHaveLength(12);
});

test("an older lyterion without trials gets nothing for good", async () => {
  const { db, music, finds } = setup({ u: {} });
  const trials = (music as unknown as { deps: { trials: LyterionTrials } }).deps.trials;
  const old = new LyterionTrials(
    { url: "http://old", token: "t" },
    (async () => new Response("", { status: 404 })) as unknown as typeof fetch,
  );
  trials.add = (input) => old.add(input);
  DEEZER["/search/artist"] = [{ id: 1, name: "Hurt" }];
  await music.tick(NOW);
  expect(finds().map((find) => find.state)).toEqual(["wanted"]);
  db.close();
});

const onTrial = (db: ReturnType<typeof openLibraryDb>) => {
  db.run(`insert into fetched_songs (key, account, artist, title, near, input, recording_id, song_id, state, landed, shown)
    values ('x|hit', 's:u', 'X', 'Hit', 'hurt', '', 'wish-trial-1', '${NEW}', 'trial', ${NOW - 9 * DAY}, ${NOW - 8 * DAY})`);
  db.run(`insert into meta (key, value) values ('fresh-music-planned:s:u', '${NOW + 30 * DAY}')`);
};
const always = (music: FreshMusic) => {
  (music as unknown as { deps: { trials: LyterionTrials } }).deps.trials.status = async () => ({ status: "placed", songId: NEW });
};

test("a song whose week is over stays when somebody can't be read, and lyterion is asked about everyone since it was fetched", async () => {
  const people: Record<string, Person> = { u: {}, other: { fails: "getPlaylists" } };
  const { db, music, removed, sinces } = setup(people);
  onTrial(db);
  always(music);
  await music.tick(NOW);
  expect(removed).toEqual([]);
  expect(pausedReason(db)).toMatch(/couldn't be read/);
  markShown(db, "s:u", [NEW], NOW);
  people.other = {};
  await music.tick(NOW + DAY);
  expect(removed).toEqual(["wish-trial-1"]);
  expect(sinces).toEqual([NOW - 10 * DAY]);
  expect(pausedReason(db)).toBeNull();
});

test("a service account can be left out, and a removal lyterion refuses says so", async () => {
  const indexer = setup({ u: {} }, { active: ["u", "indexer"], ignored: ["indexer"] });
  onTrial(indexer.db);
  always(indexer.music);
  await indexer.music.tick(NOW);
  expect(indexer.removed).toEqual(["wish-trial-1"]);
  expect(indexer.finds()[0]?.state).toBe("leaving");
  const unreadable = setup({ u: {}, indexer: { fails: "getStarred2" } }, { ignored: ["Indexer"] });
  onTrial(unreadable.db);
  always(unreadable.music);
  await unreadable.music.tick(NOW);
  expect(unreadable.removed).toEqual(["wish-trial-1"]);
  const broken = setup({ u: {} }, { lyterionFails: true });
  onTrial(broken.db);
  always(broken.music);
  await broken.music.tick(NOW);
  expect(pausedReason(broken.db)).toMatch(/lyterion/);
});

test("nothing is counted as offered while removals are held back", () => {
  const { db } = setup({ u: {} });
  onTrial(db);
  freeze(db);
  markShown(db, "s:u", [NEW], NOW);
  expect(db.query("select shown from fetched_songs").get()).toEqual({ shown: null });
  const switchedOff = (state: string) => {
    db.run("update fetched_songs set state = ?", [state]);
    freeze(db);
    return db.query<{ state: string }, []>("select state from fetched_songs").get()?.state;
  };
  expect(["leaving", "keeping"].map(switchedOff)).toEqual(["trial", "keeping"]);
});

test("a pause ends once everybody can be read again, even with a song navidrome doesn't know", async () => {
  const people: Record<string, Person> = { u: { fails: "getSong" }, other: { fails: "getStarred2" } };
  const { db, music, removed } = setup(people);
  onTrial(db);
  always(music);
  await music.tick(NOW);
  expect(pausedReason(db)).toMatch(/couldn't be read/);
  people.other = {};
  await music.tick(NOW + DAY);
  expect(pausedReason(db)).toBeNull();
  expect(removed).toEqual([]);
});

test("a song lyterion has no answer for doesn't make every pass a full one", async () => {
  const { db, music } = setup({ u: {} });
  onTrial(db);
  let asked = 0;
  (music as unknown as { deps: { trials: LyterionTrials } }).deps.trials.status = async () => {
    asked++;
    return { status: "working" };
  };
  await music.tick(NOW);
  await music.tick(NOW + 10 * 60_000);
  expect(asked).toBe(1);
});

test("new releases by followed artists come first, not ones already asked for or still to come", async () => {
  const { db, music, finds } = setup({ u: {} });
  const release = (id: string, title: string, date: string, handed: number | null) =>
    db
      .query("insert into release_groups (id, mbid, title, kind, date, seen, handed) values (?, 'm', ?, 'Single', ?, ?, ?)")
      .run(id, title, date, NOW, handed);
  db.run("insert into followed_artists (key, account, name, status) values ('followed', 's:u', 'Followed', 'pinned')");
  db.run(`insert into artist_mbids (key, name, mbid, checked) values ('followed', 'Followed', 'm', ${NOW})`);
  const on = (days: number) => new Date(NOW + days * DAY).toISOString().slice(0, 10);
  release("1", "Out", on(-5), null);
  release("2", "Handed", on(-5), NOW);
  release("3", "Later", on(20), null);
  DEEZER["/search"] = [
    { id: 498, title: "Out", artist: { name: "Followed Tribute" }, album: { title: "Out" } },
    { id: 499, title: "Older", artist: { name: "Followed" }, album: { title: "Best Of" } },
    ...["Out", "Handed", "Later"].map((title, i) => ({ id: 500 + i, title, artist: { name: "Followed" }, album: { title } })),
  ];
  await music.tick(NOW);
  delete DEEZER["/search"];
  expect(
    finds()
      .filter((find) => find.near === "followed")
      .map((find) => `${find.artist}: ${find.title}`),
  ).toEqual(["Followed: Out"]);
});

test("a song being removed comes back when the likes can't all be read, and a like then keeps it", async () => {
  const people: Record<string, Person> = { u: {} };
  const { db, music, finds, removed } = setup(people);
  onTrial(db);
  always(music);
  const state = () => [removed.length, finds()[0]?.state];
  await music.tick(NOW);
  expect(state()).toEqual([1, "leaving"]);
  (music as unknown as { deps: { accounts: () => string[] } }).deps.accounts = () => ["s:u", "s:signed-out"];
  await music.tick(NOW + DAY);
  expect(state()).toEqual([1, "trial"]);
  people.u = { starred: [NEW] };
  await music.tick(NOW + 2 * DAY);
  expect(state()).toEqual([1, "kept"]);
});

test("a like lyterion couldn't be told about keeps the song, also when it is gone by the next look", async () => {
  const people: Record<string, Person> = { u: { starred: [NEW] } };
  const { db, music, finds, removed } = setup(people);
  onTrial(db);
  always(music);
  const { trials } = (music as unknown as { deps: { trials: LyterionTrials } }).deps;
  const keep = trials.keep.bind(trials);
  trials.keep = async () => false;
  await music.tick(NOW);
  expect(finds()[0]?.state).toBe("keeping");
  people.u = {};
  trials.keep = keep;
  await music.tick(NOW + DAY);
  expect([removed.length, finds()[0]?.state]).toEqual([0, "kept"]);
});

test("a restart keeps the reason nothing is removed, but not that it was switched off", () => {
  const { db, music } = setup({ u: {} });
  const restarted = () => {
    music.start();
    music.stop();
    return pausedReason(db);
  };
  setPaused(db, "somebody is signed out");
  expect(restarted()).toBe("somebody is signed out");
  freeze(db);
  expect(restarted()).toBeNull();
});

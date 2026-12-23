import { afterEach, expect, test } from "bun:test";
import { openLibraryDb } from "./db";
import { Deezer } from "./deezer";
import { type Find, freeze, markShown } from "./fresh-finds";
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
  playlists?: { name: string; songs: string[]; validUntil?: string }[];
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

function setup(people: Record<string, Person>, { signedIn = Object.keys(people), busyEvery = 0, active = [] as string[] } = {}) {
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
  let asked = 0;
  const lyterion = (async (url: string, init: RequestInit) => {
    const path = url.split("/player/")[1] as string;
    const body = JSON.parse(String(init.body)) as { input?: string; recordingId?: string; checked?: string[] };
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
    credentials: (_, user) => (signedIn.includes(user) ? { ...CREDENTIALS, user } : null),
  });
  const finds = () => db.query<Find, []>("select * from fetched_songs order by rowid").all();
  const did = (path: string) => calls.filter((call) => call.startsWith(`${path} `)).map((call) => call.split(" ")[1]);
  return { db, music, finds, did, removed };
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
    values ('x|hit', 's:u', 'X', 'Hit', 'hurt', '', 'wish-trial-1', '${NEW}', 'asked', null)`);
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
  const playlists = ["fresh finds", "daily mix 1", "focus mix"].map((name) => ({ name, songs: [NEW] }));
  expect(await verdict({ u: { playlists } })).toBe("removed");
  expect(await verdict({ u: { playlists: [{ name: "recent", songs: [NEW], validUntil: "2026" }] } })).toBe("removed");
});

test("a like, a liked album, a good rating, a playlist or a moment keeps it, whoever's it is", async () => {
  expect(await verdict({ u: { starred: [NEW] } })).toBe("kept");
  expect(await verdict({ u: { albums: [`al-${NEW}`] } })).toBe("kept");
  expect(await verdict({ u: { ratings: { [NEW]: 4 } } })).toBe("kept");
  expect(await verdict({ u: { playlists: [{ name: "daily mix 1 favourites", songs: [NEW] }] } })).toBe("kept");
  expect(await verdict({ u: {}, other: { starred: [NEW] } })).toBe("kept");
  const moment = (db: ReturnType<typeof openLibraryDb>) =>
    db.run(`insert into moments (account, song_id, song, at, created) values ('s:u', '${NEW}', '{}', 1, 1)`);
  expect(await verdict({ u: {} }, { before: moment })).toBe("kept");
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

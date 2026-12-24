import type { Database } from "bun:sqlite";
import { isOurs, signed } from "@lodesong/shared/made-mixes";
import { accountName } from "./account-name";
import type { Upstream } from "./config";
import { DAILY_MIX, FRESH_FINDS } from "./made-for-you";
import type { Mix } from "./mixes";
import type { StatsSong as Song } from "./stats";
import { type Credentials, subsonic } from "./subsonic";

interface Listed {
  id: string;
  name: string;
  owner?: string;
  comment?: string;
  created?: string;
  changed?: string;
  readonly?: boolean;
  validUntil?: string;
}

interface Row {
  id: string;
  playlist: string | null;
  asked: number;
  saved: string | null;
}

export type SavedMix = Mix & { playlist: string };

export function createMadeTables(db: Database): void {
  db.run(`create table if not exists made_mixes (
    account text not null,
    id text not null,
    place integer not null default 0,
    name text not null default '',
    description text not null default '',
    songs text not null default '[]',
    playlist text,
    asked integer not null,
    saved text,
    primary key (account, id)
  )`);
}

/** What lodesong wrote as the comment before it signed its playlists. */
const OLD_COMMENTS = new Map(
  Object.entries({
    "discover weekly": /^songs you own and never played, picked for you every friday$/,
    "release radar": /^new from artists you follow: /,
    "on this day": /^what you played around /,
    daylist: /^(sun|mon|tues|wednes|thurs|fri|satur)day (morning|afternoon|evening|night): /,
    [FRESH_FINDS]: /^new to your library/,
    "focus mix": /^steady and unobtrusive, for getting things done$/,
    "late night mix": /^slow and close, for after dark$/,
    "energy mix": /^loud and quick, to get you moving$/,
  }),
);
const FIXED = new Set(["discover weekly", "release radar", "on this day", FRESH_FINDS]);

/** Which of the mixes a playlist's name stands for; themes change name every day and share one answer. */
function kindOf(name: string): string {
  if (name === "daylist" || name.startsWith("daylist · ")) return "daylist";
  return FIXED.has(name) || DAILY_MIX.test(name) ? name : "theme";
}

function onlyNames(text: string, names: string[]): boolean {
  return names.some((name) => text === name || (text.startsWith(`${name}, `) && onlyNames(text.slice(name.length + 2), names)));
}

function madeBefore(playlist: Listed, artists: string[]): boolean {
  const comment = playlist.comment ?? "";
  return DAILY_MIX.test(playlist.name) ? onlyNames(comment, artists) : Boolean(OLD_COMMENTS.get(playlist.name)?.test(comment));
}

const touched = (playlist: Listed) => Date.parse(playlist.changed ?? "") || 0;

function claim(mixes: Mix[], rows: Map<string, Row>, mine: Listed[], artists: string[]): Map<string, Listed> {
  const claimed = new Map<string, Listed>();
  const free = new Map(mine.map((playlist) => [playlist.id, playlist]));
  const take = (mix: Mix, playlist: Listed | undefined) => {
    if (!playlist) return;
    claimed.set(mix.id, playlist);
    free.delete(playlist.id);
  };
  for (const mix of mixes) {
    const row = rows.get(mix.id);
    const known = row?.playlist ? free.get(row.playlist) : undefined;
    if (known && (isOurs(known) || (!row?.saved && !known.comment))) take(mix, known);
  }
  for (const mix of mixes) {
    if (claimed.has(mix.id)) continue;
    const row = rows.get(mix.id);
    const answerLost = (playlist: Listed) =>
      Boolean(row && !row.playlist && playlist.name === mix.name && !playlist.comment && Date.parse(playlist.created ?? "") >= row.asked);
    const candidates = [...free.values()].filter(
      (playlist) =>
        (kindOf(playlist.name) === kindOf(mix.name) && (isOurs(playlist) || madeBefore(playlist, artists))) || answerLost(playlist),
    );
    take(mix, candidates.sort((a, b) => touched(b) - touched(a))[0]);
  }
  return claimed;
}

/** An unsigned playlist is never removed, and only written over when its name and comment are both what lodesong used to write. */
export async function savePlaylists(
  db: Database,
  upstream: Upstream,
  credentials: Credentials,
  key: string,
  mixes: Mix[],
  artists: string[],
  now = Date.now(),
): Promise<boolean> {
  const listed = await subsonic<{ playlists?: { playlist?: Listed[] } }>(upstream, credentials, "getPlaylists");
  if (!listed?.playlists) return false;
  const mine = (listed.playlists.playlist ?? []).filter(
    (playlist) => accountName(playlist.owner ?? "") === accountName(credentials.user) && !playlist.readonly && !playlist.validUntil,
  );
  const rows = new Map(
    db
      .query<Row, [string]>("select id, playlist, asked, saved from made_mixes where account = ?")
      .all(key)
      .map((row) => [row.id, row]),
  );
  const claimed = claim(mixes, rows, mine, artists);
  const link = db.query(
    `insert into made_mixes (account, id, playlist, asked) values (?, ?, ?, ?)
     on conflict (account, id) do update set playlist = excluded.playlist, asked = excluded.asked, saved = null`,
  );
  let complete = true;
  for (const [place, mix] of mixes.entries()) {
    const songId = mix.songs.map((song) => song.id);
    const saved = Bun.hash(JSON.stringify([mix.name, mix.description, songId])).toString(36);
    const playlist = claimed.get(mix.id);
    const row = rows.get(mix.id);
    if (!playlist || row?.playlist !== playlist.id || row.saved !== saved) {
      let id = playlist?.id;
      if (id) {
        if (!(await subsonic(upstream, credentials, "createPlaylist", { playlistId: id, songId }))) {
          complete = false;
          continue;
        }
      } else {
        link.run(key, mix.id, null, Math.floor(now / 1000) * 1000);
        const reply = await subsonic<{ playlist?: { id?: string } }>(upstream, credentials, "createPlaylist", { name: mix.name, songId });
        id = reply?.playlist?.id;
        if (!id) {
          complete = false;
          continue;
        }
      }
      // Before the comment: a playlist whose comment call fails is found by this id, not made a second time.
      if (row?.playlist !== id) link.run(key, mix.id, id, now);
      const comment = signed(mix.description, mix.name);
      if (!(await subsonic(upstream, credentials, "updatePlaylist", { playlistId: id, name: mix.name, comment }))) {
        complete = false;
        continue;
      }
      db.query("update made_mixes set name = ?, description = ?, songs = ?, saved = ? where account = ? and id = ?").run(
        mix.name,
        mix.description,
        JSON.stringify(songId),
        saved,
        key,
        mix.id,
      );
    }
    db.query("update made_mixes set place = ? where account = ? and id = ?").run(place, key, mix.id);
  }
  if (!complete) return false;
  const used = new Set([...claimed.values()].map((playlist) => playlist.id));
  for (const playlist of mine)
    if (isOurs(playlist) && !used.has(playlist.id) && !(await subsonic(upstream, credentials, "deletePlaylist", { id: playlist.id })))
      complete = false;
  const wanted = new Set(mixes.map((mix) => mix.id));
  for (const id of rows.keys()) if (!wanted.has(id)) db.query("delete from made_mixes where account = ? and id = ?").run(key, id);
  return complete;
}

export function savedMixes(db: Database, server: string, key: string): SavedMix[] {
  const read = db.query<{ data: string }, [string, string]>("select data from idx_items where server = ? and kind = 'song' and id = ?");
  return db
    .query<{ id: string; name: string; description: string; songs: string; playlist: string }, [string]>(
      "select id, name, description, songs, playlist from made_mixes where account = ? and saved is not null and playlist is not null order by place",
    )
    .all(key)
    .map((row) => ({
      ...row,
      songs: (JSON.parse(row.songs) as string[]).flatMap((id) => {
        const song = read.get(server, id);
        return song ? [JSON.parse(song.data) as Song] : [];
      }),
    }))
    .filter((mix) => mix.songs.length > 0);
}

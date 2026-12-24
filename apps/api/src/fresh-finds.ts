import type { Database } from "bun:sqlite";

type FindState = "wanted" | "asked" | "trial" | "leaving" | "keeping" | "kept" | "gone";

export interface Find {
  key: string;
  account: string;
  artist: string;
  title: string;
  near: string;
  input: string;
  recording_id: string | null;
  song_id: string | null;
  state: FindState;
  landed: number | null;
  shown: number | null;
  mixed: number | null;
  checked: number;
}

export function createFindTables(db: Database): void {
  db.run(`create table if not exists fetched_songs (
    key text primary key,
    account text not null,
    artist text not null,
    title text not null,
    near text not null,
    input text not null,
    recording_id text,
    song_id text,
    state text not null default 'wanted',
    landed integer,
    shown integer,
    mixed integer,
    checked integer not null default 0
  )`);
  db.run("create table if not exists meta (key text primary key, value text not null)");
}

const LEAVING_MS = 2 * 86_400_000;

/** Songs on trial on a server, whoever they were fetched for, and the ones removed (`leaving` until Lyterion says `gone`) that the index still lists. */
export const trials = (db: Database, server: string, now: number): Find[] =>
  db
    .query<Find, [number]>(
      "select * from fetched_songs where song_id is not null and (state in ('trial', 'leaving') or (state = 'gone' and checked > ?)) order by landed desc, key",
    )
    .all(now - LEAVING_MS)
    .filter((find) => find.account.startsWith(`${server}:`));

/** The week a song has starts the first time it is offered, not when it lands: someone away for a month misses nothing. */
export function markShown(db: Database, account: string, songIds: string[], now: number): void {
  if (pausedReason(db)) return;
  const mark = db.query("update fetched_songs set shown = ? where account = ? and song_id = ? and state = 'trial' and shown is null");
  for (const id of songIds) mark.run(now, account, id);
}

export function markMixed(db: Database, account: string, songIds: string[], day: number): void {
  const mark = db.query("update fetched_songs set mixed = ? where account = ? and song_id = ?");
  for (const id of songIds) mark.run(day, account, id);
}

export const findsVersion = (db: Database, account: string): string =>
  db
    .query<{ ids: string | null }, [string]>("select group_concat(song_id || state) as ids from fetched_songs where account = ?")
    .get(account)?.ids ?? "";

const PAUSED = "fresh-music-paused";
const OFF = "`FRESH_MUSIC` is off";

export const pausedReason = (db: Database): string | null =>
  db.query<{ value: string }, [string]>("select value from meta where key = ?").get(PAUSED)?.value || null;

/** `FRESH_MUSIC` is off: the songs on trial stay, and get a whole week again if it is switched back on. */
export function freeze(db: Database): void {
  createFindTables(db);
  db.run("update fetched_songs set shown = null, state = 'trial' where state in ('trial', 'leaving')");
  setPaused(db, OFF);
}

export function unfreeze(db: Database): void {
  if (pausedReason(db) === OFF) setPaused(db, "");
}

export const setPaused = (db: Database, reason: string): void => {
  db.query("insert or replace into meta (key, value) values (?, ?)").run(PAUSED, reason);
};

import type { Database } from "bun:sqlite";
import type { Moment } from "@lodesong/shared/moments";

// Subsonic bookmarks keep one position per song, so moments live here, per account.

export function createMomentTables(db: Database): void {
  db.run(`create table if not exists moments (
    id integer primary key,
    account text not null,
    song_id text not null,
    song text not null,
    at real not null,
    note text not null default '',
    created integer not null,
    zone text
  )`);
  if (!db.query("select 1 from pragma_table_info('moments') where name = 'zone'").get()) db.run("alter table moments add column zone text");
  db.run("create index if not exists moments_by_account on moments (account, song_id)");
}

interface Row {
  id: number;
  song: string;
  at: number;
  note: string;
  created: number;
  zone: string | null;
}

const toMoment = (row: Row): Moment => ({ ...row, song: JSON.parse(row.song) });

export function listMoments(db: Database, account: string, songId?: string): Moment[] {
  return songId
    ? db
        .query<Row, [string, string]>("select id, song, at, note, created, zone from moments where account = ? and song_id = ? order by at")
        .all(account, songId)
        .map(toMoment)
    : db
        .query<Row, [string]>("select id, song, at, note, created, zone from moments where account = ? order by created desc, id desc")
        .all(account)
        .map(toMoment);
}

export function addMoment(
  db: Database,
  account: string,
  moment: Pick<Moment, "song" | "at" | "note"> & { created?: number; zone?: string | null },
  now = Date.now(),
): Moment {
  const { song, at, note, created = now, zone = null } = moment;
  // The save time as id: sqlite would hand a deleted moment's id to the next one, and undo would mix them up.
  const row = db
    .query<Row, [number, string, string, string, number, string, number, string | null]>(
      `insert into moments (id, account, song_id, song, at, note, created, zone)
       values (max(?, (select coalesce(max(id), 0) + 1 from moments)), ?, ?, ?, ?, ?, ?, ?)
       returning id, song, at, note, created, zone`,
    )
    .get(
      now,
      account,
      song.id,
      JSON.stringify(song),
      Math.max(0, Math.round(at * 10) / 10),
      note.slice(0, 200),
      Math.min(created, now),
      zone,
    ) as Row;
  return toMoment(row);
}

export function updateMoment(db: Database, account: string, id: number, note: string): boolean {
  return db.query("update moments set note = ? where id = ? and account = ?").run(note.slice(0, 200), id, account).changes > 0;
}

export function deleteMoment(db: Database, account: string, id: number): boolean {
  return db.query("delete from moments where id = ? and account = ?").run(id, account).changes > 0;
}

export function momentNotes(db: Database, account: string): Map<string, string[]> {
  const notes = new Map<string, string[]>();
  for (const row of db
    .query<{ song_id: string; note: string }, [string]>("select song_id, note from moments where account = ?")
    .all(account))
    notes.set(row.song_id, [...(notes.get(row.song_id) ?? []), row.note]);
  return notes;
}

import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { openLibraryDb } from "./db";
import { addMoment, createMomentTables, deleteMoment, listMoments, momentNotes, updateMoment } from "./moments";

test("moments: many per song, per account, edited and deleted only by their owner", () => {
  const db = openLibraryDb(":memory:");
  const song = { id: "s1", title: "One" };
  const drop = addMoment(db, "a:me", { song, at: 151.26, note: "the drop" }, 1);
  addMoment(db, "a:me", { song, at: 30, note: "" }, 2);
  addMoment(db, "a:other", { song, at: 10, note: "theirs" }, 3);
  expect(drop).toMatchObject({ at: 151.3, note: "the drop", song: { id: "s1" } });
  expect(listMoments(db, "a:me", "s1").map((moment) => moment.at)).toEqual([30, 151.3]);
  expect(listMoments(db, "a:me").map((moment) => moment.created)).toEqual([2, 1]);
  expect(updateMoment(db, "a:other", drop.id, "stolen")).toBe(false);
  expect(updateMoment(db, "a:me", drop.id, "the real drop")).toBe(true);
  expect(momentNotes(db, "a:me").get("s1")).toEqual(expect.arrayContaining(["the real drop", ""]));
  expect(deleteMoment(db, "a:other", drop.id)).toBe(false);
  expect(deleteMoment(db, "a:me", drop.id)).toBe(true);
  expect(listMoments(db, "a:me")).toHaveLength(1);
});

test("moments: a database from before zones keeps its dates, and a redone save keeps its own", () => {
  const db = new Database(":memory:", { strict: true });
  db.run(
    "create table moments (id integer primary key, account text not null, song_id text not null, song text not null, at real not null, note text not null default '', created integer not null)",
  );
  db.run(`insert into moments (account, song_id, song, at, created) values ('a:me', 's1', '{"id":"s1"}', 5, 100)`);
  createMomentTables(db);
  createMomentTables(db);
  const song = { id: "s1" };
  addMoment(db, "a:me", { song, at: 6, note: "", created: 50, zone: "Asia/Bangkok" }, 200);
  addMoment(db, "a:me", { song, at: 7, note: "", created: 999 }, 200);
  expect(listMoments(db, "a:me").map(({ created, zone }) => [created, zone])).toEqual([
    [200, null],
    [100, null],
    [50, "Asia/Bangkok"],
  ]);
});

test("moments: a deleted moment's id is never given to the next one", () => {
  const db = openLibraryDb(":memory:");
  const song = { id: "s1" };
  const first = addMoment(db, "a:me", { song, at: 1, note: "" }, 1000);
  expect(addMoment(db, "a:me", { song, at: 2, note: "" }, 1000).id).not.toBe(first.id);
  const newest = addMoment(db, "a:me", { song, at: 3, note: "" }, 2000);
  deleteMoment(db, "a:me", newest.id);
  expect(addMoment(db, "a:me", { song, at: 4, note: "" }, 2001).id).not.toBe(newest.id);
});

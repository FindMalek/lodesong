import type { Database } from "bun:sqlite";
import { normalize } from "@lodesong/shared/normalize";
import type { Upstream } from "./config";
import type { Deezer, DeezerTrack } from "./deezer";
import { createFindTables, type Find, setPaused, unfreeze } from "./fresh-finds";
import { type Verdict, wantedBy } from "./keepers";
import type { LyterionTrials } from "./lyterion-trials";
import { seeded } from "./mixes";
import { newReleases } from "./releases";
import type { Credentials } from "./subsonic";
import { job } from "./tracing";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const TICK_MS = 10 * 60_000;
const PLAN_EVERY_MS = 3.5 * DAY;
const PER_PLAN = 6;
const MAX_OPEN = 18;
const FROM_RELEASES = 3;
const RELEASES_ASKED = 10;
const TRIAL_MS = 7 * DAY;
const CHECK_EVERY_MS = 6 * HOUR;
const SEEDS = 12;

export interface FreshMusicDeps {
  db: Database;
  upstreams: Upstream[];
  deezer: Deezer;
  trials: LyterionTrials;
  admins: () => string[];
  accounts: () => string[];
  credentials: (server: string, user: string) => Credentials | null;
  /** Navidrome accounts nobody listens with. */
  ignored: string[];
}

const split = (account: string): [string, string] => {
  const at = account.indexOf(":");
  return [account.slice(0, at), account.slice(at + 1)];
};
const keyOf = (artist: string, title: string) => `${normalize(artist)}|${normalize(title)}`;

/** Fetches a few new songs twice a week, and a week after they were first offered takes back the ones nobody kept. */
export class FreshMusic {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;

  constructor(private readonly deps: FreshMusicDeps) {
    createFindTables(deps.db);
  }

  start(): void {
    unfreeze(this.deps.db);
    this.timer = setInterval(() => void job("fresh music", () => this.tick()), TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  async tick(now = Date.now()): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.settleAsked(now);
      await this.settleTrials(now);
      for (const account of this.deps.admins()) await this.plan(account, now);
      await this.handOver(now);
    } finally {
      this.running = false;
    }
  }

  private finds(state: string): Find[] {
    return this.deps.db.query<Find, [string]>("select * from fetched_songs where state = ? order by rowid").all(state);
  }

  private set(key: string, values: Partial<Find>): void {
    const columns = Object.keys(values) as (keyof Find)[];
    this.deps.db
      .query(`update fetched_songs set ${columns.map((column) => `${column} = ?`).join(", ")} where key = ?`)
      .run(...columns.map((column) => values[column] ?? null), key);
  }

  private async settleAsked(now: number): Promise<void> {
    for (const find of this.finds("asked")) {
      const status = find.recording_id ? await this.deps.trials.status(find.recording_id) : { status: "gone" as const };
      if (!status || status.status === "working") continue;
      if (status.status !== "placed") this.set(find.key, { state: "gone" });
      else if (status.songId) this.set(find.key, { state: "trial", song_id: status.songId });
    }
  }

  private async settleTrials(now: number): Promise<void> {
    const all = [...this.finds("trial"), ...this.finds("leaving"), ...this.finds("keeping")];
    // All together, so what one pass finds in the way is the whole reason, and a later pass clears it.
    if (!all.some((find) => now - find.checked >= CHECK_EVERY_MS)) return;
    for (const find of all) this.set(find.key, { checked: now });
    const byServer = Map.groupBy(all, (find) => split(find.account)[0]);
    const reasons: string[] = [];
    for (const [server, finds] of byServer) {
      const open: Find[] = [];
      for (const find of finds) {
        const status = await this.deps.trials.status(find.recording_id ?? "");
        if (status?.status === "gone") this.set(find.key, { state: "gone" });
        else if (find.state === "keeping") await this.keep(find);
        // The id is read again each time: a better copy of the song can have replaced the file.
        else if (status?.status === "placed" && status.songId) open.push({ ...find, song_id: status.songId });
      }
      if (!open.length) continue;
      const { wanted, unread, checked, paused } = await this.wanted(server, open);
      let reason = paused;
      for (const find of open) {
        this.set(find.key, { song_id: find.song_id, state: "trial" });
        const recording = find.recording_id as string;
        const song = find.song_id as string;
        if (wanted.has(song)) {
          await this.keep(find);
        } else if (!reason && !unread.has(song) && find.shown !== null && now - find.shown >= TRIAL_MS) {
          const { asked, unchecked } = await this.deps.trials.remove(
            recording,
            [...checked, ...this.deps.ignored],
            (find.landed ?? DAY) - DAY,
          );
          if (unchecked.length)
            reason = `${unchecked.join(", ")} used navidrome since a song came, and their likes can't be read until they sign in here`;
          else if (asked) this.set(find.key, { state: "leaving" });
          else reason = "lyterion couldn't remove a song";
        }
      }
      if (reason) reasons.push(reason);
    }
    setPaused(this.deps.db, reasons.join("; "));
    if (reasons.length) console.warn("fresh music: nothing is removed for now, see fresh finds");
  }

  /** Written down before Lyterion is told: it can be away, and the like gone again by the next look. */
  private async keep(find: Find): Promise<void> {
    this.set(find.key, { state: "keeping" });
    if (await this.deps.trials.keep(find.recording_id as string)) this.set(find.key, { state: "kept" });
  }

  /** Keeps what it could read even when `paused`, so a like is never lost to someone else's being unreadable. */
  private async wanted(server: string, finds: Find[]): Promise<Omit<Verdict, "complete"> & { checked: string[]; paused: string }> {
    const { db } = this.deps;
    const wanted = new Set<string>();
    const unread = new Set<string>();
    const checked: string[] = [];
    let paused = "";
    const upstream = this.deps.upstreams.find((item) => item.id === server);
    if (!upstream) return { wanted, unread, checked, paused: "its server isn't set up any more" };
    const songs = finds.map((find) => find.song_id as string);
    for (const account of new Set([...this.deps.accounts(), ...finds.map((find) => find.account)])) {
      const [on, user] = split(account);
      if (on !== server) continue;
      const theirFind = finds.some((find) => find.account === account);
      if (!theirFind && this.deps.ignored.some((name) => name.toLowerCase() === user.toLowerCase())) continue;
      const credentials = this.deps.credentials(server, user);
      const theirs = credentials && (await wantedBy(upstream, credentials, songs));
      if (!theirs) {
        paused = `${user} is signed out, so their likes can't be read`;
        continue;
      }
      if (theirs.complete) checked.push(user);
      else paused = "navidrome's likes and playlists couldn't be read";
      for (const id of theirs.wanted) wanted.add(id);
      for (const id of theirs.unread) unread.add(id);
    }
    const noted = db.query<{ account: string; song_id: string }, []>("select distinct account, song_id from moments").all();
    for (const row of noted) if (split(row.account)[0] === server && songs.includes(row.song_id)) wanted.add(row.song_id);
    return { wanted, unread, checked, paused };
  }

  private async plan(account: string, now: number): Promise<void> {
    const { db } = this.deps;
    const key = `fresh-music-planned:${account}`;
    const last = Number(db.query<{ value: string }, [string]>("select value from meta where key = ?").get(key)?.value ?? 0);
    if (now - last < PLAN_EVERY_MS) return;
    const open =
      db
        .query<{ n: number }, [string]>(
          "select count(*) as n from fetched_songs where account = ? and state in ('wanted', 'asked', 'trial', 'leaving')",
        )
        .get(account)?.n ?? 0;
    const room = Math.min(PER_PLAN, MAX_OPEN - open);
    if (room <= 0) return;
    const picks = await this.pick(account, room, now);
    db.transaction(() => {
      for (const { track, near } of picks)
        db.query("insert or ignore into fetched_songs (key, account, artist, title, near, input) values (?, ?, ?, ?, ?, ?)").run(
          keyOf(track.artist, track.title),
          account,
          track.artist,
          track.title,
          near,
          `https://www.deezer.com/track/${track.id}`,
        );
      db.query("insert or replace into meta (key, value) values (?, ?)").run(
        key,
        String(picks.length ? now : now - PLAN_EVERY_MS + CHECK_EVERY_MS),
      );
    })();
  }

  private async pick(account: string, room: number, now: number): Promise<{ track: DeezerTrack; near: string }[]> {
    const { db, deezer } = this.deps;
    const [server] = split(account);
    const owned = new Set<string>();
    const artists = new Set<string>();
    for (const row of db
      .query<{ artist: string | null; title: string | null }, [string]>(
        "select json_extract(data, '$.artist') as artist, json_extract(data, '$.title') as title from idx_items where server = ? and kind = 'song'",
      )
      .all(server)) {
      artists.add(normalize(row.artist ?? ""));
      owned.add(keyOf(row.artist ?? "", row.title ?? ""));
    }
    if (!owned.size) return [];
    for (const row of db.query<{ key: string }, []>("select key from fetched_songs").all()) {
      owned.add(row.key);
      artists.add(row.key.split("|")[0] as string);
    }
    for (const row of db
      .query<{ key: string }, [string]>("select key from followed_artists where account = ? and status = 'unfollowed'")
      .all(account))
      artists.add(row.key);
    const picks: { track: DeezerTrack; near: string }[] = [];
    const add = (track: DeezerTrack, near: string) => {
      owned.add(keyOf(track.artist, track.title));
      artists.add(normalize(track.artist));
      picks.push({ track, near });
    };

    const random = seeded(`${account}:${now}`);
    const shuffled = newReleases(db, account, now)
      .filter((release) => !release.requested && Date.parse(release.date) <= now)
      .map((release) => ({ ...release, order: random() }))
      .sort((a, b) => a.order - b.order);
    for (const release of shuffled.slice(0, RELEASES_ASKED)) {
      if (picks.length >= Math.min(FROM_RELEASES, room)) break;
      const track = await deezer.fromRelease(release.artist, release.title);
      if (track && !owned.has(keyOf(track.artist, track.title))) add(track, normalize(release.artist));
    }

    const seeds = db
      .query<{ artist: string; n: number }, [string, number]>(
        `select json_extract(song, '$.artist') as artist, count(*) as n from plays
         where account = ? and skipped = 0 and started >= ? and json_extract(song, '$.artist') is not null group by artist`,
      )
      .all(account, now - 90 * DAY)
      .map((row) => ({ ...row, order: random() ** (1 / Math.sqrt(row.n)) }))
      .sort((a, b) => b.order - a.order)
      .slice(0, SEEDS);
    for (const seed of seeds) {
      if (picks.length >= room) break;
      const strangers = (await deezer.related(seed.artist)).filter((artist) => !artists.has(normalize(artist.name)));
      const stranger = strangers[Math.floor(random() * Math.min(strangers.length, 8))];
      const track = stranger && (await deezer.top(stranger))[0];
      if (track && !owned.has(keyOf(track.artist, track.title))) add(track, normalize(seed.artist));
    }
    return picks;
  }

  // Lyterion works on a single wish and turns the rest away.
  private async handOver(now: number): Promise<void> {
    const [next] = this.finds("wanted");
    if (!next) return;
    const answer = await this.deps.trials.add(next.input);
    if (answer === "refused") this.set(next.key, { state: "gone" });
    else if (answer) this.set(next.key, { state: "asked", recording_id: answer.recordingId, landed: now });
  }
}

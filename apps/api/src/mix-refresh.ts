import type { Database } from "bun:sqlite";
import { accountKey, splitAccount } from "./account-name";
import type { ArtistGenres } from "./artist-genres";
import type { Upstream } from "./config";
import { findsVersion } from "./fresh-finds";
import { likedIds } from "./likes";
import { localTime, serverZone, zoneNamed } from "./local-time";
import { createMadeTables, type SavedMix, savedMixes, savePlaylists } from "./mix-playlists";
import { artistsOf, createMixTables, isSettled, madeForYou, mixesVersion, playsVersion, slotOf, WINDOW_DAYS } from "./mixes";
import { artistsWithReleases, releasesVersion } from "./releases";
import { type Credentials, subsonic } from "./subsonic";
import { job } from "./tracing";

const FIRST_MS = 30_000;
const TICK_MS = 5 * 60_000;
const ROW_WAIT_MS = 2_000;
// Raise it when `madeForYou` changes the order: the saved row keeps the old one until its stamp changes.
const ORDER_VERSION = 1;

interface MixRefreshDeps {
  db: Database;
  upstreams: Upstream[];
  accounts: () => string[];
  credentials: (server: string, user: string) => Credentials | null;
  genres?: ArtistGenres | null;
}

/** Makes everyone's mixes when their day or part of the day turns, and saves them to Navidrome, with nobody having to open lodesong. */
export class MixRefresh {
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly runs = new Map<string, Promise<boolean>>();
  private readonly troubled = new Set<string>();

  constructor(private readonly deps: MixRefreshDeps) {
    createMixTables(deps.db);
    createMadeTables(deps.db);
  }

  start(): void {
    setTimeout(() => void job("mixes", () => this.tick()), FIRST_MS).unref();
    this.timer = setInterval(() => void job("mixes", () => this.tick()), TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  async tick(now = Date.now()): Promise<void> {
    for (const account of new Set(this.deps.accounts().map((name) => this.listener(name)))) await this.refresh(account, now);
  }

  async row(account: string, zone: string | undefined, now = Date.now()): Promise<SavedMix[]> {
    const key = accountKey(account);
    const known = zoneNamed(zone ?? "");
    if (known) this.write(`mixes-zone:${key}`, known);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ROW_WAIT_MS);
    });
    await Promise.race([this.refresh(this.listener(account), now), late]).finally(() => clearTimeout(timer));
    return savedMixes(this.deps.db, splitAccount(account)[0], key);
  }

  /** `Alice` and `alice` are one Navidrome login: the spelling that played last has the history, signed in or not. */
  private listener(account: string): string {
    const key = accountKey(account);
    return (
      this.deps.db
        .query<{ account: string }, []>("select account from plays group by account order by max(started) desc")
        .all()
        .find((row) => accountKey(row.account) === key)?.account ?? account
    );
  }

  refresh(account: string, now = Date.now()): Promise<boolean> {
    const key = accountKey(account);
    const running = this.runs.get(key);
    if (running) return running;
    const run = this.make(account, key, now)
      .catch((error: unknown) => {
        this.trouble(key, error instanceof Error ? error.message : String(error));
        return false;
      })
      .finally(() => this.runs.delete(key));
    this.runs.set(key, run);
    return run;
  }

  private async make(account: string, key: string, now: number): Promise<boolean> {
    const { db, upstreams, credentials, genres } = this.deps;
    const [server, user] = splitAccount(account);
    const upstream = upstreams.find((item) => item.id === server);
    const played = db
      .query<{ last: number | null }, [string]>("select max(started) as last from plays where account = ?")
      .get(account)?.last;
    if (!upstream || (!played && !findsVersion(db, account))) return false;
    const zone = this.read(`mixes-zone:${key}`) ?? serverZone();
    const { day, hour } = localTime(zone, now);
    const stamp = () =>
      [
        ORDER_VERSION,
        day,
        slotOf(hour),
        mixesVersion(db, server, account),
        releasesVersion(db, account),
        isSettled(db, account, day) ? "" : playsVersion(db, account),
      ].join("|");
    const before = stamp();
    if (this.read(`mixes-made:${key}`) === before) return true;
    const login = credentials(server, user);
    if (!login) return this.trouble(key, "signed out, their mixes wait for the next sign-in");
    const starred = await subsonic<{ starred2?: unknown }>(upstream, login, "getStarred2");
    if (!starred) return this.trouble(key, "navidrome didn't give their likes");
    const mixes = madeForYou(
      db,
      server,
      account,
      { day, hour, zone },
      now,
      artistsWithReleases(db, account, now),
      likedIds(starred.starred2),
    );
    // Taken before the slow part: a change while the playlists are written must not count as in them.
    const made = stamp();
    const indexed = db.query("select 1 from idx_items where server = ? and kind = 'song' limit 1").get(server);
    const away = played && played < now - WINDOW_DAYS * 86_400_000;
    if (!indexed || (!mixes.length && away)) return false;
    if (!(await savePlaylists(db, upstream, login, key, mixes, artistsOf(db, server))))
      return this.trouble(key, "navidrome didn't save every mix");
    this.troubled.delete(key);
    this.write(`mixes-made:${key}`, made);
    genres?.report(server, null);
    return true;
  }

  private trouble(key: string, reason: string): false {
    if (!this.troubled.has(key)) console.warn(`mixes: ${reason}`);
    this.troubled.add(key);
    return false;
  }

  private read(key: string): string | null {
    return this.deps.db.query<{ value: string }, [string]>("select value from meta where key = ?").get(key)?.value ?? null;
  }

  private write(key: string, value: string): void {
    this.deps.db.query("insert or replace into meta (key, value) values (?, ?)").run(key, value);
  }
}

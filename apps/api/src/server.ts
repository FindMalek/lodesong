import { join } from "node:path";
import { MAX_DEVICE_MESSAGE_BYTES } from "@lodesong/shared/devices";
import { LEVELS_WORKLET_SOURCE } from "@lodesong/shared/levels-worklet";
import { accountName } from "./account-name";
import { createApi } from "./api";
import { ArtistGenres } from "./artist-genres";
import { syncFeatures } from "./audiomuse";
import { LyricsBackfill, serviceAccount } from "./backfill";
import { createCache } from "./cache";
import { compressed } from "./compress";
import { config, type Upstream } from "./config";
import { CoverCache } from "./covers";
import { createCspReporter } from "./csp-report";
import { openLibraryDb } from "./db";
import { Deezer } from "./deezer";
import { DeviceHub } from "./devices";
import { FollowSync } from "./follow-sync";
import { font } from "./fonts";
import { freeze } from "./fresh-finds";
import { FreshMusic } from "./fresh-music";
import { HealthCheck, UpdateCheck, VERSION } from "./health";
import { LrcWriter } from "./lrc-writer";
import { LyricsService } from "./lyrics";
import { LyterionTrials } from "./lyterion-trials";
import { Metrics, queueDepth } from "./metrics";
import { MixRefresh } from "./mix-refresh";
import type { ShareKind } from "./og";
import { pwaRoutes } from "./pwa";
import { LoginLimiter } from "./rate-limit";
import { lyterionHandOff, MusicBrainz, ReleaseWatch } from "./releases";
import { IndexSync } from "./search-index";
import { REMOTE_AGENT, SessionStore } from "./sessions";
import { createClientReporter, Telemetry } from "./telemetry";
import { job, startTracing, Tracer, tracedRoutes } from "./tracing";
import { MAX_UPLOAD_BYTES } from "./upload";

// Dead-code eliminated per build: the executable only contains the static server, dev only the bundler route.
const { webRoutes, pageWith } = process.env.NODE_ENV === "production" ? await import("./static") : await import("./dev");

// First, so all three keep the untraced `fetch` and everything created below gets the traced one.
const telemetry = new Telemetry({ ...config.diagnostics, release: VERSION });
telemetry.install();
if (config.diagnostics.on && config.diagnostics.o2) {
  const services: [string, string | null | undefined][] = [
    ...config.upstreams.map((upstream): [string, string] => ["navidrome", upstream.url]),
    ["lyterion", config.lyterion?.url],
    ["lrclib", config.lrclibUrl],
    ["musicbrainz", config.musicbrainzUrl],
    ["groq", config.groq?.url],
    ["audiomuse", config.audiomuseUrl],
  ];
  new Metrics({ ...config.diagnostics.o2, release: VERSION }).start();
  startTracing(
    new Tracer({ ...config.diagnostics.o2, release: VERSION }),
    services.filter((service): service is [string, string] => !!service[1]),
  );
}

const idleSeconds = config.sessionIdleDays * 86_400;
const sessions = new SessionStore(join(config.dataDir, "sessions.db"), config.sessionSecret, idleSeconds * 1000);
setInterval(() => sessions.purgeIdle(), 3_600_000).unref();

const library = openLibraryDb(join(config.dataDir, "library.db"));
const lyrics = new LyricsService(library, config.lrclibUrl);
const indexCredentials = (upstream: Upstream) =>
  serviceAccount(sessions, upstream, { user: config.indexUser, password: config.indexPassword });
const indexes = new Map(config.upstreams.map((upstream) => [upstream.id, new IndexSync(library, upstream, indexCredentials(upstream))]));
for (const index of indexes.values()) index.start();
if (config.demoSeed && config.indexUser && config.indexPassword) {
  const [first] = config.upstreams;
  const { indexUser, indexPassword } = config;
  if (first) void import("./demo-seed").then((demo) => demo.seedDemoHistory(library, first, indexUser, indexPassword));
}
const { audiomuseUrl } = config;
if (audiomuseUrl) {
  const pull = () => {
    for (const upstream of config.upstreams)
      void job("audiomuse sync", () => syncFeatures(library, upstream.id, audiomuseUrl)).catch(() => null);
  };
  setTimeout(pull, 60_000).unref();
  setInterval(pull, 6 * 3_600_000).unref();
}
const lrc = config.lrcDir ? new LrcWriter(library, config.lrcDir) : null;
if (lrc) lyrics.onLrclib = (server, song, text) => lrc.write(server, song, text);
const backfills = new Map(
  config.lyricsBackfill && config.lrclibUrl
    ? config.upstreams.map((upstream) => [upstream.id, new LyricsBackfill(library, lyrics, upstream, indexCredentials(upstream))])
    : [],
);
for (const backfill of backfills.values()) backfill.start();
const musicbrainz = config.musicbrainzUrl ? new MusicBrainz(config.musicbrainzUrl) : null;
const artistGenres = musicbrainz ? new ArtistGenres(library, musicbrainz) : null;
const releases = musicbrainz
  ? new ReleaseWatch(library, musicbrainz, {
      autoGet: config.releasesAutoGet && !config.freshMusic,
      handOff: config.lyterion ? lyterionHandOff(config.lyterion) : null,
    })
  : null;
releases?.start();
const indexAccount = (server: string) =>
  config.indexUser && config.upstreams[0]?.id === server ? indexCredentials(config.upstreams[0])() : null;
const listeners = {
  accounts: () => [
    ...sessions.accounts(),
    ...config.upstreams.flatMap(({ id }) => (indexAccount(id) ? [`${id}:${config.indexUser}`] : [])),
  ],
  credentials: (server: string, user: string, except?: string) =>
    sessions.credentials(server, user, except) ?? (accountName(user) === accountName(config.indexUser ?? "") ? indexAccount(server) : null),
};
if (config.freshMusic && config.lyterion && !config.publicDemo)
  new FreshMusic({
    db: library,
    upstreams: config.upstreams,
    deezer: new Deezer(),
    trials: new LyterionTrials(config.lyterion),
    admins: () => sessions.adminAccounts(),
    ...listeners,
    ignored: config.freshMusicIgnore,
  }).start();
else freeze(library);
const followSync = config.lyterion ? new FollowSync(library, config.lyterion, () => sessions.adminAccounts()) : null;
followSync?.start();
// Seeded demos and previews share one Navidrome account and would rename each other's playlists.
const mixRefresh =
  config.publicDemo || config.demoSeed
    ? null
    : new MixRefresh({
        db: library,
        upstreams: config.upstreams,
        accounts: listeners.accounts,
        credentials: (server, user) => listeners.credentials(server, user, REMOTE_AGENT),
        genres: artistGenres,
      });
mixRefresh?.start();
const covers = new CoverCache(join(config.dataDir, "covers"), config.coverCacheMb * 1024 * 1024);
queueDepth("cover_misses", () => covers.inFlight);
queueDepth("lyrics_backfill", () => [...backfills.values()].reduce((total, backfill) => total + backfill.queued, 0));
const api = createApi({
  upstreams: config.upstreams,
  covers,
  lyrics,
  indexes,
  library,
  sessions,
  shareSecret: config.sessionSecret,
  publicUrl: config.publicUrl,
  purgeShares: config.purgeShares,
  limiter: new LoginLimiter(),
  idleSeconds,
  trustProxy: config.trustProxy,
  publicDemo: config.publicDemo,
  demoAccount: config.demoAccount,
  framed: config.frameAncestors.length > 0,
  updates: new UpdateCheck(config.updateCheck),
  backfills,
  lrc,
  uploadDir: config.uploadDir,
  lyterion: config.lyterion,
  releases,
  musicbrainz,
  artistGenres,
  followSync,
  mixRefresh,
  devices: config.oneSession && !config.publicDemo ? new DeviceHub() : null,
  groq: config.groq,
  audiomuseUrl: config.audiomuseUrl,
  feedback: config.feedback,
  cache: createCache(config.redisUrl),
});
const health = new HealthCheck(config.upstreams, undefined, config.demoAccount !== null);

const cspReport = createCspReporter();
const clientReport = createClientReporter(telemetry);

// The player's own links, so a pasted one unfurls. Dev serves the bundler's page as is.
const shareRoutes = pageWith
  ? Object.fromEntries(
      (["album", "artist", "playlist", "song"] as ShareKind[]).map((kind) => [
        `/${kind}/:id`,
        async (request: Request & { params: { id: string } }) => pageWith(await api.shareHead(request, kind)),
      ]),
    )
  : {};

const server = Bun.serve({
  port: config.port,
  development: process.env.NODE_ENV !== "production",
  // Long streams must not be cut by the idle timeout.
  idleTimeout: 0,
  // Uploads are one file per request; a long hi-res track is over Bun's 128 MB default.
  maxRequestBodySize: MAX_UPLOAD_BYTES,
  websocket: { ...api.sockets, maxPayloadLength: MAX_DEVICE_MESSAGE_BYTES },
  routes: tracedRoutes(
    compressed({
      "/healthz": () => new Response("ok"),
      "/worklets/levels.js": () =>
        new Response(LEVELS_WORKLET_SOURCE, { headers: { "content-type": "text/javascript", "cache-control": "public, max-age=86400" } }),
      "/og.jpg": api.genericCard,
      "/og/:kind/:file": api.ogImage,
      "/api/share": { GET: api.shareList, POST: api.shareCreate },
      "/api/share/:id": { DELETE: api.shareRemove },
      "/api/csp-report": { POST: cspReport },
      "/api/diagnostics": { POST: clientReport },
      "/api/health": { GET: () => health.response() },
      "/api/rpc/*": api.rpc,
      "/api/folders/:id/cover": { GET: api.folderPicture },
      "/api/playlists/:id/cover": { GET: api.playlistPicture },
      "/api": api.http,
      "/api/*": api.http,
      "/auth/login": { POST: api.login },
      "/auth/demo": { POST: api.demoLogin },
      "/auth/logout": { POST: api.logout },
      "/auth/session": { GET: api.current },
      "/auth/sessions": { GET: api.listSessions },
      "/auth/sessions/:id": { DELETE: api.revokeSession },
      "/auth/api-token": { POST: api.apiToken },
      "/rest/*": api.proxy,
      "/cover/:id/:size": api.cover,
      "/release-cover/:id": api.releaseCover,
      "/api/album-tracks/:id": { GET: api.albumTracks },
      "/api/listen": { POST: api.listenCreate },
      "/api/listen/:code": { GET: api.listenSocket },
      "/api/devices": { GET: api.devicesSocket },
      "/api/remote/token": { POST: api.remoteToken },
      "/api/ai/playlist": { POST: api.aiPlaylist },
      "/api/feedback": { POST: api.sendFeedback },
      "/api/remote/now": { GET: api.remoteNow },
      "/api/remote/:action": { POST: api.remoteAction },
      "/api/lyrics/coverage": { GET: api.lyricsCoverage },
      "/api/doctor": { GET: api.doctor },
      "/api/lyrics/missing": { GET: api.lyricsMissing },
      "/api/lyrics/refetch": { POST: api.lyricsRefetch },
      "/api/lyrics/written": { DELETE: api.lyricsWritten },
      "/api/upload": { GET: api.upload, PUT: api.upload },
      "/api/upload/metadata": { POST: api.uploadMetadata, PUT: api.uploadMetadata },
      "/api/lyterion": { GET: api.lyterionSummary },
      "/api/wishlist/:step": { POST: api.wishlist },
      "/api/lyrics/:songId": { GET: api.songLyrics },
      "/api/index": { GET: api.searchIndex, POST: api.searchIndex },
      "/api/search": { GET: api.searchLibrary },
      "/api/audiomuse": { GET: api.audiomuse },
      "/api/audiomuse/sync": { POST: api.audiomuse },
      "/api/audiomuse/shuffle": { POST: api.audiomuse },
      "/api/audiomuse/features": { POST: api.audiomuse },
      "/api/audiomuse/similar/:id": { GET: api.audiomuse },
      "/api/import/match": { POST: api.importMatch },
      "/api/search/lyrics": { GET: api.searchLyrics },
      "/fonts/:name": font,
      ...pwaRoutes,
      ...shareRoutes,
      ...webRoutes,
    }),
  ),
});

if (config.purgeShares) console.warn("SHARE_PURGE is on: every shared link was deleted. Turn it off again.");
if (process.env.NODE_ENV === "production" && !config.publicUrl)
  console.warn("PUBLIC_URL is not set: link previews point at whatever address each request arrived on. Set it to your public address.");
void api.warmCards().catch(() => undefined);
const retire = () => {
  const dropped = api.retireShares();
  if (dropped) console.log(`dropped ${dropped} shared link${dropped === 1 ? "" : "s"} whose owner stopped signing in`);
};
retire();
setInterval(retire, 3_600_000).unref();

console.log(`lodesong ${VERSION} on :${server.port} → ${config.upstreams.map((upstream) => `${upstream.id} ${upstream.url}`).join(", ")}`);

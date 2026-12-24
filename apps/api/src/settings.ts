// Parsed and checked at boot; also the source of `docs/configuration.md` (`bun scripts/config-docs.ts`).
import { publicOrigin } from "./public-url";

/** Only ever from config, never from a request. */
export interface Upstream {
  id: string;
  url: string;
}

interface Setting {
  name: string;
  /** Shown in the docs; also the value used when the variable is unset. */
  fallback: string;
  description: string;
}

const SETTINGS = [
  {
    name: "NAVIDROME_URL",
    fallback: "http://navidrome:4533",
    description: "Your Navidrome (or any OpenSubsonic server), as this container reaches it. Usually the internal Docker address.",
  },
  {
    name: "NAVIDROME_SERVERS",
    fallback: "",
    description:
      "Several servers to choose from at sign-in, as `id=url` pairs separated by commas (`home=http://navidrome:4533,friend=https://music.example.com`). Replaces `NAVIDROME_URL`. The browser can only ever pick from this list.",
  },
  { name: "PORT", fallback: "8080", description: "Port the server listens on." },
  {
    name: "DATA_DIR",
    fallback: "./data",
    description:
      "Where sessions, the search and lyrics index, history and the cover cache live. Mount a volume here (`/data` in the image).",
  },
  {
    name: "SESSION_SECRET",
    fallback: "",
    description: "Encrypts stored Navidrome credentials. Unset: a random one is generated once and kept in `DATA_DIR`.",
  },
  { name: "SESSION_IDLE_DAYS", fallback: "30", description: "A browser that isn't used for this long is signed out." },
  { name: "COVER_CACHE_MB", fallback: "1024", description: "Disk for resized covers; least recently used are deleted first." },
  {
    name: "LRCLIB_URL",
    fallback: "https://lrclib.net",
    description: "Where lyrics Navidrome doesn't have are looked up. Empty turns LRCLIB off.",
  },
  {
    name: "LYRICS_BACKFILL",
    fallback: "on",
    description: "`on`: walk the library in the background (about one song a second) to fetch lyrics nobody opened yet. `off` to disable.",
  },
  {
    name: "LYRICS_WRITE_LRC",
    fallback: "off",
    description:
      '`on`: lyrics found on LRCLIB are also saved as `<track>.lrc` next to the audio file, so other clients get them. Needs `MUSIC_DIR` and Navidrome\'s "Report Real Path". Never overwrites; undo from the lyrics page.',
  },
  {
    name: "LYTERION_URL",
    fallback: "",
    description:
      "Lyterion's API, as this container reaches it, to show what of your Spotify library is in Navidrome on the import page, and the artists you follow on Spotify to follow here, daily (admins). Empty: the import page asks for a Spotify export file instead and nothing is synced.",
  },
  {
    name: "LYTERION_TOKEN",
    fallback: "",
    description: "The `LYTERION_PLAYER_TOKEN` set on Lyterion. Needed with `LYTERION_URL`.",
  },
  {
    name: "DIAGNOSTICS",
    fallback: "on",
    description:
      "`on`: errors and logs from this server and the player, and this server's traces, are sent to your own GlitchTip and O2 when those are set. `off`: nothing leaves, whatever else is set. Never sent: song titles, addresses, tokens or cookies.",
  },
  {
    name: "GLITCHTIP_DSN",
    fallback: "",
    description: "Your GlitchTip (or Sentry) project DSN. Empty: errors aren't reported.",
  },
  {
    name: "O2_URL",
    fallback: "",
    description:
      "Your OpenObserve address, to ship logs, traces and metrics to. Traces: one per request (named by route) and per background job, with a span for each outgoing call, as OTLP/HTTP to `/api/<org>/v1/traces`; log lines and GlitchTip events carry the `trace_id`. Metrics: every 15 s to `/api/<org>/v1/metrics`: request, upstream call, job and cover miss durations by outcome, cache hits, queue depths and memory, labelled by fixed names only. A dashboard to import is in `docs/openobserve/`. Empty: nothing is shipped.",
  },
  { name: "O2_LOG_LEVEL", fallback: "warn", description: "The lowest log level shipped to O2: `info`, `warn` or `error`." },
  { name: "O2_ORG", fallback: "default", description: "The OpenObserve organization." },
  { name: "O2_STREAM", fallback: "lodesong", description: "The OpenObserve stream the logs go to." },
  { name: "O2_USER", fallback: "", description: "OpenObserve user (basic auth). Needed with `O2_URL`." },
  { name: "O2_PASSWORD", fallback: "", description: "OpenObserve password or ingest token. Needed with `O2_URL`." },
  {
    name: "UMAMI_URL",
    fallback: "",
    description:
      "Your Umami address: the player page loads its `script.js` and counts page views there (no cookies, query strings and hashes left out). Needs `UMAMI_WEBSITE_ID`. Empty: no analytics.",
  },
  { name: "UMAMI_WEBSITE_ID", fallback: "", description: "The Umami website id. Needed with `UMAMI_URL`." },
  {
    name: "MUSICBRAINZ_URL",
    fallback: "https://musicbrainz.org",
    description:
      "Where new releases by the artists you follow are looked up, once a week (artist names only, one request a second), and the genres of artists whose files have none, for the mixes by genre and mood. Empty turns both off.",
  },
  {
    name: "RELEASES_AUTO_GET",
    fallback: "off",
    description:
      "`on`: with Lyterion set up, new releases by followed artists are handed to it on their own (at most ten a week). `off`: they are only listed, and **get it** on a release hands that one over.",
  },
  {
    name: "FRESH_MUSIC",
    fallback: "off",
    description:
      "`on`: with Lyterion set up, about twelve new songs a week are fetched for each admin (new releases by followed artists, and artists like the ones they play, looked up on Deezer by artist name). They show in **fresh finds** and once in a daily mix, and a week later the ones nobody liked, rated or put in a playlist are removed again. Replaces `RELEASES_AUTO_GET`, and needs a single Navidrome. See [mixes](mixes.md#fresh-finds).",
  },
  {
    name: "FRESH_MUSIC_IGNORE",
    fallback: "",
    description:
      "Navidrome accounts nobody listens with (a dashboard, a scrobbler), comma separated. Their likes don't count for `FRESH_MUSIC`; without this, one that never signs in here holds back every removal.",
  },
  {
    name: "GROQ_API_KEY",
    fallback: "",
    description:
      'Turns on playlists from a prompt ("rainy sunday, slow, warm"): Groq picks artists from your library and the player builds the list from songs you own. Also fills missing or garbled tags of uploads for review (needs `UPLOAD_DIR`). Kept server-side. Empty: off.',
  },
  { name: "GROQ_MODEL", fallback: "openai/gpt-oss-120b", description: "The Groq model for playlists from a prompt and for upload tags." },
  { name: "GROQ_URL", fallback: "https://api.groq.com/openai/v1", description: "Groq's API, or any OpenAI-compatible one." },
  {
    name: "AUDIOMUSE_URL",
    fallback: "",
    description:
      "AudioMuse-AI, as this container reaches it: song features (tempo, key, energy, mood) are copied into the index for `bpm:` / `energy:` / `mood:` search filters, smart shuffle and sonic neighbours. Empty: off, everything else works as is.",
  },
  {
    name: "FEEDBACK_GITHUB_TOKEN",
    fallback: "",
    description:
      'A GitHub token that may open issues and write contents on `FEEDBACK_REPO`: turns on "send feedback" in the user menu, filed as an issue (screenshots go to a `feedback` branch). Empty: off.',
  },
  { name: "FEEDBACK_REPO", fallback: "", description: "Where feedback goes, as `owner/repo`. Needed with `FEEDBACK_GITHUB_TOKEN`." },
  {
    name: "ONE_SESSION",
    fallback: "on",
    description:
      "`on`: all of an account's open players share one playback session, like Spotify Connect: one plays, the others are remotes, and the device picker moves playback. `off`: every tab plays on its own.",
  },
  {
    name: "UPLOAD_DIR",
    fallback: "",
    description:
      "Where music uploaded from the player lands (admins only), mounted writable. An import inbox (beets, Lyterion) or Navidrome's music folder. Empty turns uploads off.",
  },
  {
    name: "MUSIC_DIR",
    fallback: "",
    description: "Navidrome's music folder mounted writable here, for `LYRICS_WRITE_LRC`. Unused otherwise.",
  },
  {
    name: "INDEX_USER",
    fallback: "",
    description: "Navidrome account for background jobs (search index, lyrics backfill). Unset: the admin who signed in most recently.",
  },
  { name: "INDEX_PASSWORD", fallback: "", description: "Password for `INDEX_USER`." },
  {
    name: "DEMO_SEED",
    fallback: "off",
    description:
      "`on`: fill `INDEX_USER`'s history with months of generated listening, once (for demos and previews, see docs/previews.md). Needs `INDEX_USER`.",
  },
  {
    name: "PUBLIC_DEMO",
    fallback: "off",
    description:
      "`on`: a public demo (docs/public-demo.md). Visitors are signed in as `DEMO_USER` by themselves (no login form). Nobody is an admin here, API and terminal tokens can't be made, and playlists can't be deleted.",
  },
  {
    name: "DEMO_USER",
    fallback: "",
    description:
      "With `PUBLIC_DEMO=on`: the account every visitor is signed in as, with no login form. Use a throwaway account (never an admin or your own): anyone who opens the site gets it. Unset: the demo shows the normal login.",
  },
  { name: "DEMO_PASSWORD", fallback: "", description: "Password for `DEMO_USER`. It stays on the server." },
  {
    name: "FRAME_ANCESTORS",
    fallback: "",
    description:
      "Public demo only (needs `PUBLIC_DEMO=on`): the sites allowed to show the player in an iframe, as origins separated by spaces (`https://example.com https://*.example.com`). Each is `https://host[:port]`, `https://*.host` for its subdomains, or `http://localhost[:port]` / `http://127.0.0.1[:port]` for local testing. Set, the page sends `frame-ancestors` with this list instead of `X-Frame-Options: DENY`, and on HTTPS the session cookie becomes `SameSite=None; Partitioned` so the demo can sign in inside the iframe. Empty: no site may frame the player.",
  },
  {
    name: "REDIS_URL",
    fallback: "",
    description:
      "`redis://…`: keep computed answers (made for you) in Redis, shared by several instances. Unset: in memory, which is all one instance needs.",
  },
  {
    name: "TRUST_PROXY",
    fallback: "false",
    description: "`true` behind a reverse proxy: client IPs come from `X-Real-IP` / `X-Forwarded-For` (login rate limits).",
  },
  {
    name: "PUBLIC_URL",
    fallback: "",
    description:
      "The address people reach the player at, e.g. `https://music.example.com`. Link previews (`og:image`, `og:url`) point there. Unset: taken from the request, and from the proxy's `X-Forwarded-*` headers when `TRUST_PROXY` is on.",
  },
  {
    name: "SHARE_PURGE",
    fallback: "off",
    description: "`on` deletes every shared link at start, e.g. after an owner's account is removed. Turn it off again after one restart.",
  },
  {
    name: "UPDATE_CHECK",
    fallback: "off",
    description:
      "`on`: admins see when a newer release is out (one request to GitHub a day). The other outside calls are lyrics lookups (`LRCLIB_URL`), new releases (`MUSICBRAINZ_URL`) and Groq when `GROQ_API_KEY` is set.",
  },
] as const satisfies readonly Setting[];

type Env = Record<string, string | undefined>;

export interface Config {
  diagnostics: {
    on: boolean;
    dsn: string;
    level: "info" | "warn" | "error";
    o2: { url: string; org: string; stream: string; auth: string } | null;
  };
  port: number;
  dataDir: string;
  upstreams: Upstream[];
  /** Null when unset: the caller generates and keeps one. */
  sessionSecret: string | null;
  sessionIdleDays: number;
  coverCacheMb: number;
  lrclibUrl: string;
  lyricsBackfill: boolean;
  oneSession: boolean;
  feedback: { token: string; repo: string } | null;
  groq: { key: string; model: string; url: string } | null;
  lrcDir: string | null;
  uploadDir: string | null;
  lyterion: { url: string; token: string } | null;
  musicbrainzUrl: string;
  releasesAutoGet: boolean;
  freshMusic: boolean;
  freshMusicIgnore: string[];
  audiomuseUrl: string | null;
  indexUser: string | undefined;
  indexPassword: string | undefined;
  demoSeed: boolean;
  publicDemo: boolean;
  /** Set only on a public demo that signs everyone in: `PUBLIC_DEMO=on` plus its own `DEMO_USER`. Never the index account. */
  demoAccount: { user: string; password: string } | null;
  /** Origins that may frame the public demo; empty: nobody may. */
  frameAncestors: string[];
  redisUrl?: string;
  trustProxy: boolean;
  publicUrl: string | null;
  purgeShares: boolean;
  updateCheck: boolean;
  umami: { url: string; websiteId: string } | null;
}

const fallback = (name: (typeof SETTINGS)[number]["name"]) => SETTINGS.find((setting) => setting.name === name)?.fallback ?? "";
const isUrl = (value: string) => /^https?:\/\/[^\s/]+/.test(value);

/** A CSP `frame-ancestors` source this server accepts: an https origin (`*.` for its subdomains), or plain http on loopback. */
function isFrameAncestor(value: string): boolean {
  const match = /^(https?):\/\/(\*\.)?([a-z\d-]+(?:\.[a-z\d-]+)*)(?::(\d{1,5}))?$/.exec(value);
  if (!match) return false;
  const [, scheme, wildcard, host = "", port] = match;
  if (port && Number(port) > 65_535) return false;
  if (scheme === "http") return !wildcard && (host === "localhost" || host === "127.0.0.1");
  // `https://*.com` would let every .com site in.
  return !wildcard || host.includes(".");
}

export function readConfig(env: Env): { config: Config; errors: string[] } {
  const errors: string[] = [];
  const get = (name: (typeof SETTINGS)[number]["name"]) => (env[name] ?? fallback(name)).trim();
  const number = (name: (typeof SETTINGS)[number]["name"], min: number, max = Number.MAX_SAFE_INTEGER) => {
    const value = Number(get(name));
    if (!Number.isInteger(value) || value < min || value > max)
      errors.push(`${name} must be a whole number from ${min} to ${max}, got "${get(name)}"`);
    return value;
  };
  const flag = (name: (typeof SETTINGS)[number]["name"], on: string[], off: string[]) => {
    const value = get(name).toLowerCase();
    if (![...on, ...off].includes(value)) errors.push(`${name} must be one of ${[...on, ...off].join(", ")}, got "${get(name)}"`);
    return on.includes(value);
  };

  const upstreams: Upstream[] = [];
  const servers = get("NAVIDROME_SERVERS");
  if (servers) {
    for (const entry of servers
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)) {
      const at = entry.indexOf("=");
      const id = at > 0 ? entry.slice(0, at).trim() : "";
      const url = entry
        .slice(at + 1)
        .trim()
        .replace(/\/+$/, "");
      if (!/^[\w-]+$/.test(id) || !isUrl(url)) errors.push(`NAVIDROME_SERVERS: "${entry}" isn't id=http(s)://host`);
      else if (upstreams.some((upstream) => upstream.id === id)) errors.push(`NAVIDROME_SERVERS: "${id}" is listed twice`);
      else upstreams.push({ id, url });
    }
  } else {
    const url = get("NAVIDROME_URL").replace(/\/+$/, "");
    if (!isUrl(url)) errors.push(`NAVIDROME_URL must be http(s)://host[:port], got "${url}"`);
    upstreams.push({ id: "default", url });
  }

  const lrclibUrl = get("LRCLIB_URL").replace(/\/+$/, "");
  if (lrclibUrl && !isUrl(lrclibUrl)) errors.push(`LRCLIB_URL must be http(s)://host or empty, got "${lrclibUrl}"`);
  const writeLrc = flag("LYRICS_WRITE_LRC", ["on"], ["off"]);
  const musicDir = get("MUSIC_DIR").replace(/(.)\/+$/, "$1");
  if (writeLrc && !musicDir.startsWith("/")) errors.push(`LYRICS_WRITE_LRC=on needs MUSIC_DIR, an absolute path, got "${musicDir}"`);
  const uploadDir = get("UPLOAD_DIR").replace(/(.)\/+$/, "$1");
  if (uploadDir && !uploadDir.startsWith("/")) errors.push(`UPLOAD_DIR must be an absolute path or empty, got "${uploadDir}"`);
  const musicbrainzUrl = get("MUSICBRAINZ_URL").replace(/\/+$/, "");
  if (musicbrainzUrl && !isUrl(musicbrainzUrl)) errors.push(`MUSICBRAINZ_URL must be http(s)://host or empty, got "${musicbrainzUrl}"`);
  const lyterionUrl = get("LYTERION_URL").replace(/\/+$/, "");
  const lyterionToken = get("LYTERION_TOKEN");
  if (lyterionUrl && !isUrl(lyterionUrl)) errors.push(`LYTERION_URL must be http(s)://host or empty, got "${lyterionUrl}"`);
  const audiomuseUrl = get("AUDIOMUSE_URL").replace(/\/+$/, "");
  if (audiomuseUrl && !isUrl(audiomuseUrl)) errors.push(`AUDIOMUSE_URL must be http(s)://host or empty, got "${audiomuseUrl}"`);
  const publicUrl = get("PUBLIC_URL").replace(/\/+$/, "");
  const origin = publicUrl ? publicOrigin(publicUrl) : null;
  if (publicUrl && !origin) errors.push(`PUBLIC_URL must be http(s)://host[:port] with no login, path or query, got "${publicUrl}"`);
  if (!!lyterionUrl !== !!lyterionToken) errors.push("LYTERION_URL and LYTERION_TOKEN go together: set both or neither");
  if (!!get("FEEDBACK_GITHUB_TOKEN") !== !!get("FEEDBACK_REPO"))
    errors.push("FEEDBACK_GITHUB_TOKEN and FEEDBACK_REPO go together: set both or neither");
  if (get("FEEDBACK_REPO") && !/^[\w.-]+\/[\w.-]+$/.test(get("FEEDBACK_REPO")))
    errors.push(`FEEDBACK_REPO must be owner/repo, got "${get("FEEDBACK_REPO")}"`);
  const indexUser = get("INDEX_USER") || undefined;
  const indexPassword = get("INDEX_PASSWORD") || undefined;
  if (!!indexUser !== !!indexPassword) errors.push("INDEX_USER and INDEX_PASSWORD go together: set both or neither");

  const demoSeed = flag("DEMO_SEED", ["on"], ["off"]);
  if (demoSeed && !indexUser) errors.push("DEMO_SEED=on needs INDEX_USER and INDEX_PASSWORD: the history is seeded for that account");

  const demoUser = get("DEMO_USER") || undefined;
  const demoPassword = get("DEMO_PASSWORD") || undefined;
  if (!!demoUser !== !!demoPassword) errors.push("DEMO_USER and DEMO_PASSWORD go together: set both or neither");
  const publicDemo = flag("PUBLIC_DEMO", ["on"], ["off"]);
  if (demoUser && !publicDemo) errors.push("DEMO_USER needs PUBLIC_DEMO=on: it signs every visitor in");
  const frameAncestors = get("FRAME_ANCESTORS").toLowerCase().split(/\s+/).filter(Boolean);
  for (const entry of frameAncestors.filter((entry) => !isFrameAncestor(entry)))
    errors.push(`FRAME_ANCESTORS: "${entry}" isn't https://host[:port], https://*.host or http://localhost[:port]`);
  if (frameAncestors.length && !publicDemo) errors.push("FRAME_ANCESTORS needs PUBLIC_DEMO=on: it lets other sites show the player");

  const umamiUrl = get("UMAMI_URL").replace(/\/+$/, "");
  const umamiWebsiteId = get("UMAMI_WEBSITE_ID");
  if (!!umamiUrl !== !!umamiWebsiteId) errors.push("UMAMI_URL and UMAMI_WEBSITE_ID go together: set both or neither");
  if (umamiUrl && !/^https?:\/\/[^\s"'<>]+$/.test(umamiUrl)) errors.push(`UMAMI_URL must be http(s)://host or empty, got "${umamiUrl}"`);
  if (umamiWebsiteId && !/^[\w-]+$/.test(umamiWebsiteId))
    errors.push(`UMAMI_WEBSITE_ID must be an Umami website id, got "${umamiWebsiteId}"`);

  const logLevel = get("O2_LOG_LEVEL").toLowerCase();
  if (logLevel !== "info" && logLevel !== "warn" && logLevel !== "error")
    errors.push(`O2_LOG_LEVEL must be one of info, warn, error, got "${get("O2_LOG_LEVEL")}"`);

  const freshMusic = flag("FRESH_MUSIC", ["on"], ["off"]);
  if (freshMusic && upstreams.length > 1) errors.push("FRESH_MUSIC=on needs a single Navidrome: Lyterion fetches songs into one library");

  const config: Config = {
    port: number("PORT", 1, 65_535),
    dataDir: get("DATA_DIR"),
    upstreams,
    sessionSecret: get("SESSION_SECRET") || null,
    sessionIdleDays: number("SESSION_IDLE_DAYS", 1, 3650),
    coverCacheMb: number("COVER_CACHE_MB", 16),
    lrclibUrl,
    lyricsBackfill: flag("LYRICS_BACKFILL", ["on"], ["off"]),
    oneSession: flag("ONE_SESSION", ["on"], ["off"]),
    feedback:
      get("FEEDBACK_GITHUB_TOKEN") && get("FEEDBACK_REPO") ? { token: get("FEEDBACK_GITHUB_TOKEN"), repo: get("FEEDBACK_REPO") } : null,
    groq: get("GROQ_API_KEY") ? { key: get("GROQ_API_KEY"), model: get("GROQ_MODEL"), url: get("GROQ_URL").replace(/\/+$/, "") } : null,
    lrcDir: writeLrc ? musicDir : null,
    uploadDir: uploadDir || null,
    lyterion: lyterionUrl && lyterionToken ? { url: lyterionUrl, token: lyterionToken } : null,
    musicbrainzUrl,
    releasesAutoGet: flag("RELEASES_AUTO_GET", ["on"], ["off"]),
    freshMusic,
    freshMusicIgnore: (get("FRESH_MUSIC_IGNORE") ?? "")
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean),
    audiomuseUrl: audiomuseUrl || null,
    indexUser,
    indexPassword,
    demoSeed,
    publicDemo,
    demoAccount: publicDemo && demoUser && demoPassword ? { user: demoUser, password: demoPassword } : null,
    frameAncestors,
    redisUrl: get("REDIS_URL") || undefined,
    publicUrl: origin,
    purgeShares: flag("SHARE_PURGE", ["on"], ["off"]),
    trustProxy: flag("TRUST_PROXY", ["1", "true", "yes", "on"], ["0", "false", "no", "off", ""]),
    updateCheck: flag("UPDATE_CHECK", ["on"], ["off"]),
    umami: umamiUrl && umamiWebsiteId ? { url: umamiUrl, websiteId: umamiWebsiteId } : null,
    diagnostics: {
      on: flag("DIAGNOSTICS", ["on"], ["off"]),
      dsn: get("GLITCHTIP_DSN"),
      level: logLevel as Config["diagnostics"]["level"],
      o2:
        get("O2_URL") && get("O2_USER") && get("O2_PASSWORD")
          ? {
              url: get("O2_URL").replace(/\/+$/, ""),
              org: get("O2_ORG"),
              stream: get("O2_STREAM"),
              auth: `Basic ${btoa(`${get("O2_USER")}:${get("O2_PASSWORD")}`)}`,
            }
          : null,
    },
  };
  return { config, errors };
}

export function configDocs(): string {
  const cell = (text: string) => text.replaceAll("|", "\\|");
  const rows = SETTINGS.map(
    (setting) => `| \`${setting.name}\` | ${setting.fallback ? `\`${cell(setting.fallback)}\`` : "—"} | ${cell(setting.description)} |`,
  );
  return [
    "# Configuration",
    "",
    "Everything is an environment variable. Only `NAVIDROME_URL` usually needs setting. A bad value stops the server at",
    "boot with a message naming the variable.",
    "",
    "<!-- generated by `bun scripts/config-docs.ts` from apps/api/src/settings.ts; don't edit by hand -->",
    "",
    "| variable | default | what |",
    "|---|---|---|",
    ...rows,
    "",
  ].join("\n");
}

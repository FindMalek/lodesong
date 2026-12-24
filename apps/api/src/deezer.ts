import { normalize } from "@lodesong/shared/normalize";

const API = "https://api.deezer.com";
const TIMEOUT_MS = 10_000;
const OTHER_VERSION = /\b(live|remix|karaoke|instrumental|sped up|slowed|nightcore|cover)\b/i;

export interface DeezerTrack {
  id: number;
  title: string;
  artist: string;
  album: string;
}

interface RawTrack {
  id?: unknown;
  title?: unknown;
  artist?: { name?: unknown };
  album?: { title?: unknown };
}

export class Deezer {
  constructor(private readonly fetcher: typeof fetch = fetch) {}

  private async list<T>(path: string): Promise<T[] | null> {
    const response = await this.fetcher(`${API}${path}`, { signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => null);
    if (!response?.ok) return null;
    const body = (await response.json().catch(() => null)) as { data?: unknown } | null;
    return Array.isArray(body?.data) ? (body.data as T[]) : null;
  }

  private async tracks(path: string): Promise<DeezerTrack[]> {
    return ((await this.list<RawTrack>(path)) ?? []).flatMap(({ id, title, artist, album }) =>
      typeof id === "number" && typeof title === "string" && typeof artist?.name === "string" && !OTHER_VERSION.test(title)
        ? [{ id, title, artist: artist.name, album: typeof album?.title === "string" ? album.title : "" }]
        : [],
    );
  }

  async related(artist: string): Promise<{ id: number; name: string }[]> {
    const found = (await this.list<{ id: number; name: string }>(`/search/artist?q=${encodeURIComponent(artist)}&limit=5`)) ?? [];
    const match = found.find((item) => normalize(String(item.name)) === normalize(artist));
    if (!match) return [];
    return ((await this.list<{ id: number; name: string }>(`/artist/${match.id}/related?limit=25`)) ?? []).filter(
      (item) => typeof item.id === "number" && typeof item.name === "string",
    );
  }

  async top({ id, name }: { id: number; name: string }): Promise<DeezerTrack[]> {
    return (await this.tracks(`/artist/${id}/top?limit=10`)).filter((track) => normalize(track.artist) === normalize(name));
  }

  /** A song from that release, the most played first: exact artist, and the release as its album or its own title. */
  async fromRelease(artist: string, release: string): Promise<DeezerTrack | null> {
    const wanted = normalize(release);
    const found = await this.tracks(`/search?q=${encodeURIComponent(`${artist} ${release}`)}&limit=25&order=RANKING`);
    return (
      found.find(
        (track) => normalize(track.artist) === normalize(artist) && [track.album, track.title].some((title) => normalize(title) === wanted),
      ) ?? null
    );
  }
}

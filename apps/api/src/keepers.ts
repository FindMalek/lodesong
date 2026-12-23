import type { Upstream } from "./config";
import { isMadeForYou } from "./made-for-you";
import { type Credentials, subsonic } from "./subsonic";

const KEEP_RATING = 4;

interface RawPlaylist {
  id?: unknown;
  name?: unknown;
  validUntil?: unknown;
}

export interface Verdict {
  wanted: Set<string>;

  unread: Set<string>;
}

/**
 * Which of `songs` somebody wants to keep: liked, on a liked album, rated 4 or 5, or in a playlist they made.
 * A song Navidrome gives no answer for is `unread`. Null when the likes or a playlist couldn't be read. Nothing here is cached or cut short, since a miss would remove a song.
 */
export async function wantedBy(upstream: Upstream, credentials: Credentials, songs: string[]): Promise<Verdict | null> {
  const [starred, listed] = await Promise.all([
    subsonic<{ starred2?: { album?: { id: string }[] } }>(upstream, credentials, "getStarred2"),
    subsonic<{ playlists?: { playlist?: RawPlaylist[] } }>(upstream, credentials, "getPlaylists"),
  ]);
  if (!starred?.starred2 || !listed?.playlists) return null;
  const albums = new Set((starred.starred2.album ?? []).map((album) => album.id));
  const wanted = new Set<string>();
  const unread = new Set<string>();
  for (const id of songs) {
    const found = await subsonic<{ song?: { starred?: string; userRating?: number; albumId?: string } }>(upstream, credentials, "getSong", {
      id,
    });
    if (!found?.song) {
      unread.add(id);
      continue;
    }
    const { starred: liked, userRating, albumId } = found.song;
    if (liked || (userRating ?? 0) >= KEEP_RATING || (albumId && albums.has(albumId))) wanted.add(id);
  }
  for (const playlist of listed.playlists.playlist ?? []) {
    if (typeof playlist.id !== "string" || typeof playlist.name !== "string") return null;
    // `validUntil` is a smart playlist: its rules picked the song, not a person.
    if (isMadeForYou(playlist.name) || playlist.validUntil) continue;
    const found = await subsonic<{ playlist?: { entry?: { id?: unknown }[] } }>(upstream, credentials, "getPlaylist", { id: playlist.id });
    if (!found?.playlist) return null;
    for (const entry of found.playlist.entry ?? []) if (typeof entry.id === "string" && songs.includes(entry.id)) wanted.add(entry.id);
  }
  return { wanted, unread };
}

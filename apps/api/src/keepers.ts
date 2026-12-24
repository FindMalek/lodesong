import { isOurs, isPending } from "@lodesong/shared/made-mixes";
import type { Upstream } from "./config";
import { holdsTrials } from "./made-for-you";
import { type Credentials, subsonic } from "./subsonic";

const KEEP_RATING = 4;

interface RawPlaylist {
  id?: unknown;
  name?: unknown;
  comment?: unknown;
  validUntil?: unknown;
}

export interface Verdict {
  wanted: Set<string>;
  unread: Set<string>;
  complete: boolean;
}

/**
 * Which of `songs` somebody wants to keep: liked, on a liked album, rated 4 or 5, or in a playlist they made.
 * A song Navidrome gives no answer for is `unread`; not `complete` when the likes or a playlist couldn't be read. Nothing here is cached or cut short, since a miss would remove a song.
 */
export async function wantedBy(upstream: Upstream, credentials: Credentials, songs: string[]): Promise<Verdict> {
  const [starred, listed] = await Promise.all([
    subsonic<{ starred2?: { album?: { id: string }[] } }>(upstream, credentials, "getStarred2"),
    subsonic<{ playlists?: { playlist?: RawPlaylist[] } }>(upstream, credentials, "getPlaylists"),
  ]);
  const wanted = new Set<string>();
  const unread = new Set<string>();
  let complete = Boolean(starred?.starred2 && listed?.playlists);
  if (!starred?.starred2 && !listed?.playlists) return { wanted, unread, complete };
  const albums = new Set((starred?.starred2?.album ?? []).map((album) => album.id));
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
  for (const playlist of listed?.playlists?.playlist ?? []) {
    if (typeof playlist.id !== "string" || typeof playlist.name !== "string") {
      complete = false;
      continue;
    }
    // `validUntil` is a smart playlist: its rules picked the song, not a person.
    const comment = typeof playlist.comment === "string" ? playlist.comment : null;
    if (holdsTrials(playlist.name) || isPending(playlist.name) || isOurs({ name: playlist.name, comment }) || playlist.validUntil) continue;
    const found = await subsonic<{ playlist?: { entry?: { id?: unknown }[] } }>(upstream, credentials, "getPlaylist", { id: playlist.id });
    if (!found?.playlist) complete = false;
    for (const entry of found?.playlist?.entry ?? []) if (typeof entry.id === "string" && songs.includes(entry.id)) wanted.add(entry.id);
  }
  return { wanted, unread, complete };
}

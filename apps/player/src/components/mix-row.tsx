import type { Mix as SavedMix } from "@lodesong/shared/library";
import { isOurs, isPending, signed } from "@lodesong/shared/made-mixes";
import { Alert, AlertAction, AlertTitle } from "@lodesong/ui/components/alert";
import { Button } from "@lodesong/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { PlayIcon } from "lucide-react";
import { useEffect } from "react";
import { Aura } from "@/components/aura";
import { Dither } from "@/components/dither";
import { Section } from "@/components/library";
import { Link } from "@/components/link";
import { MixRowSkeleton } from "@/components/skeletons";
import { player } from "@/lib/player";
import { queries, queryClient } from "@/lib/queries";
import { rpc } from "@/lib/rpc";
import { getUser } from "@/lib/subsonic";
import type { Playlist, Song } from "@/lib/types";

type Mix = SavedMix & { songs: Song[] };

const REFRESH_MS = 5 * 60_000;
const SEEN_KEY = "keep-player:mixes-seen";

function mixesSeen(): number {
  try {
    return Number(localStorage.getItem(SEEN_KEY)) || 0;
  } catch {
    return 0;
  }
}

/** Once each: a playlist deleted here must not come back into the list by itself. */
const listed = new Set<string>();

/** The server made these after the list was read. A refetch could undo a delete still waiting out its undo. */
function listNew(mixes: Mix[]): void {
  const fresh = mixes.filter((mix) => mix.playlist && !listed.has(`${mix.playlist}:${mix.name}`));
  if (!fresh.length) return;
  queryClient.setQueryData(queries.playlists().queryKey, (current?: Playlist[]) => {
    if (!current) return current;
    const byId = new Map(current.map((playlist) => [playlist.id, playlist]));
    for (const mix of fresh) {
      const id = mix.playlist as string;
      const known = byId.get(id);
      listed.add(`${id}:${mix.name}`);
      if (known && !isOurs(known) && !isPending(known)) continue;
      byId.set(id, {
        ...(known ?? { id, owner: getUser() ?? undefined }),
        name: mix.name,
        comment: signed(mix.description, mix.name),
        songCount: mix.songs.length,
        duration: mix.songs.reduce((total, song) => total + (song.duration ?? 0), 0),
      });
    }
    return [...byId.values()];
  });
}

export function MixRow() {
  const mixes = useQuery(
    rpc.mixes.queryOptions({
      input: { zone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      staleTime: (query) => (query.state.data?.mixes.length ? REFRESH_MS : 0),
      refetchOnWindowFocus: (query) => Boolean(query.state.data?.mixes.length),
      refetchInterval: REFRESH_MS,
      placeholderData: (previous) => previous,
    }),
  );
  const data = mixes.data?.mixes as Mix[] | undefined;
  const day = mixes.data?.day;
  const playlists = useQuery({ ...queries.playlists(), refetchOnMount: false }).data;
  const ready = Boolean(playlists);
  useEffect(() => {
    if (ready && data) listNew(data);
  }, [data, ready]);
  useEffect(() => {
    if (!mixes.isSuccess) return;
    try {
      localStorage.setItem(SEEN_KEY, String(data?.length ?? 0));
    } catch {
      return;
    }
  }, [mixes.isSuccess, data?.length]);
  if (mixes.isPending) {
    const seen = mixesSeen();
    return seen ? <MixRowSkeleton count={seen} /> : null;
  }
  if (mixes.isError && !data)
    return (
      <Section title="made for you">
        <Alert variant="destructive">
          <AlertTitle className="font-mono">couldn't load made for you</AlertTitle>
          <AlertAction>
            <Button size="xs" variant="outline" onClick={() => void mixes.refetch()}>
              retry
            </Button>
          </AlertAction>
        </Alert>
      </Section>
    );
  if (!data?.length) return null;
  return (
    <Section title="made for you">
      <ul aria-label="made for you" className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-3">
        {data.map((mix) => {
          const linked = !playlists || playlists.some((item) => item.id === mix.playlist && isOurs(item));
          const href = mix.playlist && linked ? `/playlist/${mix.playlist}` : undefined;
          const cover = (
            <span className="relative block aspect-square w-full overflow-hidden border">
              <Aura id={`${mix.id}-${day}`} songs={mix.songs} className="size-full" />
              <Dither id={`${mix.id}-${day}`} className="absolute inset-0 size-full" />
              <span className="absolute inset-0 flex items-end p-2 font-medium font-mono text-sm">
                <span className="bg-background px-1">{mix.name}</span>
              </span>
            </span>
          );
          return (
            <li key={mix.id} className="group/mix relative flex flex-col gap-1">
              {href ? (
                <Link href={href} aria-label={mix.name}>
                  {cover}
                </Link>
              ) : (
                cover
              )}
              <Button
                size="icon-sm"
                aria-label={`play ${mix.name}`}
                className="absolute top-2 right-2 opacity-0 focus-visible:opacity-100 group-hover/mix:opacity-100"
                onClick={() => player.play(mix.songs, 0, { source: { kind: "playlist", name: mix.name, href } })}
              >
                <PlayIcon className="fill-current" />
              </Button>
              <span className="line-clamp-2 h-8 text-muted-foreground text-xs" title={mix.description}>
                {mix.description}
              </span>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

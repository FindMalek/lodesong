import type { Moment } from "@lodesong/shared/moments";
import { Button } from "@lodesong/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { LinkIcon, PlayIcon, Trash2Icon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Cover } from "@/components/cover";
import { EditableText } from "@/components/editable-text";
import { Hint } from "@/components/hint";
import { Content, EmptyState, PageHeader, Section } from "@/components/library";
import { Link } from "@/components/link";
import { TrackListSkeleton } from "@/components/skeletons";
import { clock, plural } from "@/lib/format";
import { momentDate, momentDay, momentDays, momentFull, momentTime, oldestFirst } from "@/lib/moment-days";
import { momentLink, momentsQuery, playReel, removeMoment, setMomentNote } from "@/lib/moments";
import { notify } from "@/lib/notify";
import { player } from "@/lib/player";
import { replace } from "@/lib/router";
import { api } from "@/lib/subsonic";
import type { Song } from "@/lib/types";

function MomentRow({ moment, dated = false }: { moment: Moment; dated?: boolean }) {
  const song = moment.song as unknown as Song;
  return (
    <li className="group flex flex-wrap items-center gap-x-2 py-0.5 sm:flex-nowrap">
      <Hint label={momentFull(moment)}>
        <time dateTime={new Date(moment.created).toISOString()} className="shrink-0 font-mono text-meta text-muted-foreground tabular-nums">
          {dated ? momentDate(moment) : momentTime(moment)}
        </time>
      </Hint>
      <Hint label={`play from ${clock(moment.at)}`}>
        <Button
          variant="ghost"
          size="xs"
          className="w-14 justify-start font-mono tabular-nums"
          aria-label={`play ${song.title} from ${clock(moment.at)}, saved ${momentFull(moment)}`}
          onClick={() =>
            player.play([song], 0, { startAt: moment.at, source: { kind: "moments", name: "your moments", href: "/moments" } })
          }
        >
          <PlayIcon />
          {clock(moment.at)}
        </Button>
      </Hint>
      <div className="min-w-0 max-sm:order-last max-sm:basis-full sm:flex-1">
        <EditableText
          value={moment.note}
          editable
          label={`note for the moment at ${clock(moment.at)}, saved ${momentDate(moment)}`}
          placeholder="add a note"
          className="text-sm"
          onSave={(note) => void setMomentNote(moment.id, note)}
        />
      </div>
      <div className="ml-auto flex gap-1 opacity-0 transition-opacity pointer-coarse:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100">
        <Hint label="copy a link to this moment">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="copy link"
            onClick={() =>
              void navigator.clipboard.writeText(momentLink(song.id, moment.at)).then(
                () => notify({ message: "link copied" }),
                () => notify({ kind: "error", message: "couldn't copy the link" }),
              )
            }
          >
            <LinkIcon />
          </Button>
        </Hint>
        <Hint label="delete this moment">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`delete the moment at ${clock(moment.at)}, saved ${momentDate(moment)}`}
            onClick={() => void removeMoment(moment)}
          >
            <Trash2Icon />
          </Button>
        </Hint>
      </div>
    </li>
  );
}

/** Back-to-back moments of one song; `others` are the ones you saved on it at any other time. */
function Sitting({ moments, others }: { moments: Moment[]; others: Moment[] }) {
  const [open, setOpen] = useState(false);
  const song = (moments[0] as Moment).song as unknown as Song;
  return (
    <div className="flex gap-4">
      <Link
        href={song.albumId ? `/album/${encodeURIComponent(song.albumId)}` : "/moments"}
        className="shrink-0"
        aria-label={song.album ?? song.title}
      >
        <Cover id={song.coverArt} size={48} alt="" />
      </Link>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-3">
          <h3 className="truncate text-sm">
            {song.title}
            {song.artist && <span className="text-muted-foreground"> · {song.artist}</span>}
          </h3>
          {others.length > 0 && (
            <Button
              variant="link"
              size="xs"
              className="h-auto shrink-0 p-0 font-mono text-muted-foreground"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              {open ? "hide the others" : `${others.length} more ${others.length === 1 ? "moment" : "moments"}`}
            </Button>
          )}
        </div>
        <ul>
          {moments.map((moment) => (
            <MomentRow key={moment.id} moment={moment} />
          ))}
        </ul>
        {open && others.length > 0 && (
          <ul aria-label={`other moments in ${song.title}`} className="mt-1 border-l pl-3">
            {others.map((moment) => (
              <MomentRow key={moment.id} moment={moment} dated />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** `g m`: every moment you saved, day by day (newest first); play them all, oldest first, as a highlight reel. */
export function MomentsPage() {
  const { data, isPending, isError } = useQuery(momentsQuery());
  const days = useMemo(() => momentDays(data ?? []), [data]);
  const reel = useMemo(() => oldestFirst(data ?? []), [data]);
  const bySong = useMemo(() => {
    const songs = new Map<string, Moment[]>();
    for (const moment of reel) songs.set(moment.song.id, [...(songs.get(moment.song.id) ?? []), moment]);
    return songs;
  }, [reel]);

  return (
    <>
      <PageHeader title="moments" meta={data ? `${plural(data.length, "moment")} in ${plural(bySong.size, "song")}` : undefined}>
        <Button variant="outline" size="sm" disabled={!reel.length} onClick={() => playReel(reel)}>
          <PlayIcon />
          play the highlight reel
        </Button>
      </PageHeader>
      {days.length === 0 && (
        <Content>
          {isError ? (
            <EmptyState>couldn't load your moments</EmptyState>
          ) : isPending ? (
            <TrackListSkeleton count={6} />
          ) : (
            <EmptyState>press b while a song plays to save the moment · each one plays 30 s in the highlight reel</EmptyState>
          )}
        </Content>
      )}
      {days.map(({ day, sittings }) => (
        <Section key={day} title={momentDay(sittings[0]?.[0] as Moment)}>
          <div className="flex flex-col gap-3 pb-2">
            {sittings.map((moments) => (
              <Sitting
                key={moments[0]?.id}
                moments={moments}
                others={(bySong.get(moments[0]?.song.id as string) ?? []).filter((moment) => !moments.includes(moment))}
              />
            ))}
          </div>
        </Section>
      ))}
    </>
  );
}

/** `/song/:id?t=151`: plays the song from 2:31 and shows its album. */
export function SongLink({ id }: { id: string }) {
  useEffect(() => {
    const t = Number(new URLSearchParams(location.search).get("t")) || 0;
    let cancelled = false;
    void api<{ song: Song }>("getSong", { id })
      .then(({ song }) => {
        if (cancelled) return;
        player.play([song], 0, { startAt: Math.max(0, t), source: { kind: "link", name: "a shared link", href: `/song/${id}` } });
        replace(song.albumId ? `/album/${encodeURIComponent(song.albumId)}` : "/");
      })
      .catch(() => {
        if (!cancelled) notify({ kind: "error", message: "couldn't find that song" });
      });
    return () => {
      cancelled = true;
    };
  }, [id]);
  return <TrackListSkeleton count={8} />;
}

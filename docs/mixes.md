# Mixes and playlists made for you

Everything here is made from **your** library and what you play in lodesong, and saved as ordinary Navidrome
playlists, so your phone and every other Subsonic app have them too. The server makes and saves them by itself when your
day or your part of the day turns, whether lodesong is open or not ([how](#kept-up-to-date-by-the-server)).

## Made for you (home)

| | what | changes |
|---|---|---|
| **daily mix 1–6** | each starts from an artist you play a lot and gathers a family around it: the artists you play closest to it (within two hours), the ones next to those, everyone else you play next to it, and artists who share its genres. The one with the fewest songs so far chooses next, and no artist belongs to two families, and no song is in two mixes on one day. Each day a mix is built around up to 15 artists of its family, a different cast every time, with a few more of the family when those run out of songs. Songs go in turns, one artist after another, and no artist takes more than a fifth unless nothing else is left. Within an artist, songs you liked in navidrome or replay come first, songs you often skip sink (a single skip barely counts), and songs you haven't heard in a while come before ones you just played. A star added later counts from tomorrow, and while navidrome doesn't answer the mixes stay as they are. The aim is 40% to 85% songs you have played, fewer on days when too few of them are rested: the more you replay the same songs over the last 30 days the more (five plays of one song count at most). Half of the rest is a discovery lane of songs you never played by artists outside the mix: artists you never played who share its genres, in turns with the ones you play next to it, or, once [AudioMuse-AI](configuration.md) has analysed the library, the songs that sound closest to the mix among all your artists (songs you skipped are left out, ones you liked count as a little closer, and where only part of the library is analysed the others fill the rest) | every day at your midnight, and the same all day on every device. A song you know rests a week and one you never played rests two, as far as your library allows: when there are too few rested songs you know to make up 40% of a mix, the ones heard longest ago come back first, but not the day after unless nothing else is left. A library of a few hundred songs gets shorter mixes rather than the same song in two of them; the artists they start from rotate each week |
| **six mixes by genre, mood and decade** | three genres, two moods and a decade you play, like "jazz mix", "chill mix" or "90s mix": 40 songs each, by up to 12 artists you play and 6 you never did. What you play most comes up most, and what hasn't been on for a while catches up. Two mixes of a day never share a song, and hardly any artists. Genres come from your files and [MusicBrainz](https://musicbrainz.org); a genre, mood or decade needs 50 songs, 20 of them played, by at least three artists you play | every day; the same one rests at least two days |
| **discover weekly** | 30 songs you own and never played: most by artists you play (the ones you play most count most, and artists you follow with a new release come first), the rest by artists you've never played | every Friday |
| **daylist** | a genre you tend to play at this time on this day of the week, and its name says so ("daylist · melancholy gothic rock thursday morning"), plus songs by artists of that genre you haven't played; songs go in turns, and no artist takes more than a fifth unless nothing else is left; likes count here too; apart from the ones you like, it stays off the songs in today's and yesterday's daily mixes while there are others | morning, afternoon, evening, night |
| **fresh finds** | with `FRESH_MUSIC=on`: the new songs fetched for you that are on trial ([below](#fresh-finds)) | twice a week |
| **release radar** | songs added to your library in the last month by artists you follow (auto-follow needs three plays in 90 days), newest first | as songs arrive |
| **on this day** | what you played around this date a year ago, most played first | every day |

All but fresh finds need some listening history first (a few days of plays). A card opens its playlist; the play button on a card
starts it. They are only on home, not among the playlists in the sidebar, until you rename one. Plays are matched to the library by artist and title, so a tagger moving files doesn't lose your history. A song that exists under two ids counts once (the newest copy), and "never play" on one of them covers both.

While you have few plays, every new one still changes the row. From then on it stays the same until the next turn, so home and your playlists always match.
Songs marked "never in shuffle or radio" are left out. A song marked never leaves today's mixes at once and the gap stays until tomorrow's.

### Kept up to date by the server

Every five minutes the server looks whether someone's day or part of the day turned, their library changed, or they marked
a song never. If so it makes the mixes again and writes the ones that changed into the same Navidrome playlists. Midnight is
that of the time zone you last opened lodesong in (`TZ` of the server before that). It needs your login for this, so it stops
when nobody opened lodesong for `SESSION_IDLE_DAYS`, unless you are the `INDEX_USER` (on the first server, if you have more).

Each of these playlists has a description that ends with its name and "by lodesong". That signature is how lodesong
knows its own: it only ever rewrites and removes playlists that carry it, and ones
it is still making (called "lodesong is making this …" for a moment). **Rename one, or change its description, and it is yours**: it stays as it is, and
a new one is made next to it. Songs you add to one without renaming it are gone at the next turn, and a mix you delete
comes back. After 90 days without a play here the last mixes stay as they are, until a new song lands in fresh finds. A mix from an older version is taken over when its name and description are the ones lodesong gave it;
any other playlist, whatever its name, is left alone. That includes the "… · weekly" ones, which are no longer made: delete them if you don't want them.

## New from artists you follow

The artists you play most (the top 15 of the last 90 days) are followed for you. Once a week lodesong asks
[MusicBrainz](https://musicbrainz.org) for their new albums, EPs and singles (live albums, compilations and the like
are left out), and the top of home lists the ones from the last three months that aren't in your library yet, as cards with
the type, the release date, a link and a mark for the ones you haven't seen. Only artist names leave your server, one request a second with a lodesong user agent,
and answers are kept, so a release is looked up once. Cards show the cover from [Cover Art Archive](https://coverartarchive.org)
(by release id, through your server, kept on disk); a release without one keeps its initials.

**following** (or `/following` in the sidebar) is a page: search for an artist (typos are fine, it's the same search as
the rest of the app, and a name that isn't in your library can be followed by name), see everyone you follow and sort
them (pinned first, a-z, newest release), **pin** one so it stays when you stop playing them, or **unfollow** one for
good (an unfollowed artist isn't followed automatically again). New songs from the artists you follow go into the
[release radar](#made-for-you) mix. Following an artist looks them up right away. The artist has to be an exact
match on MusicBrainz; when two artists share a name, none is picked.

Without [Lyterion](lyterion.md#new-releases) this is a list. With it, **get it** on a release on home hands it over (admins),
and `RELEASES_AUTO_GET=on` does so for every new release on its own (off while `FRESH_MUSIC` is on). `MUSICBRAINZ_URL` empty turns all of it off.

## Fresh finds

With [Lyterion](lyterion.md) and `FRESH_MUSIC=on`, lodesong brings in about twelve songs a week you don't have, six at a
time, for each admin: up to three from new releases by artists you follow, the rest a popular song each by artists close
to the ones you play. Artist names, and the titles of new releases, are looked up on [Deezer](https://www.deezer.com) for that; nothing else leaves your server.
No more than 18 wait for a verdict at once.

They are in the **fresh finds** mix, and each slips into one daily mix on one day (two a day at most). No other mix plays them.

- **Keep one**: like it or its album, rate it 4 or 5, put it in a playlist, or note a moment on it. From then on it is an
  ordinary song in your library, for good, also if you take the like away later.
- **Do nothing** and it is removed a week after it first showed on your home, so a holiday costs you nothing.

Only songs fetched this way can ever be removed. The likes and playlists of everyone signed in count. If one of them can't be
read, or someone else used Navidrome since a song came (with another app, or signed out here), nothing is removed and
fresh finds says who has to sign in. An account nobody listens with (a dashboard, a scrobbler) goes in
`FRESH_MUSIC_IGNORE`. Any playlist keeps a song, except the ones lodesong makes, smart playlists, and any other called
`fresh finds` or `daily mix 1` to `6`. A removed song stays in `lyterion/.removed` in your music folder
for 30 days, in case you want it back.
Switching `FRESH_MUSIC` off leaves the songs on trial where they are; switched on again, each gets a whole week.

## Playlists from a prompt

New playlist (`⌘N`, or the `+` next to playlists) → **describe it**: "rainy sunday, slow, warm, no vocals", "90s
hip hop for a run", "music for focusing". Needs `GROQ_API_KEY` on the server.

1. Groq gets your request and a list of your artists: name, how many songs, their years and genres, and how often you
   play them. It answers with artists from that list, an era if you asked for one, and a size. It never names songs.
2. The server keeps only artists that are really in your library and builds the list from songs you own, one artist at
   a time, about half you play and half you don't.
3. You see the name, how many songs and which artists; **again** makes another, **create** saves it.

`GROQ_MODEL` picks the model (default `openai/gpt-oss-120b`), `GROQ_URL` any OpenAI-compatible API instead of Groq.

## Recap

Stats → **recap**: this month or this year as a reel. Minutes listened, your top artist and top song (with the next
four), the album on repeat, your sound, when you listen (a morning listener, a night owl), your biggest day, what was
new to you, your longest streak, and at the end your top songs, played back or saved as a playlist. ← → or tap the
sides to go through it; **save image** makes a 1080×1920 card to share.

## Radio

Start a radio from a song or an artist; 👎 drops a song from that station and keeps its artist away after two.

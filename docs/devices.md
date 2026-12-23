# Devices

## One session across devices

Every open lodesong of yours (a tab, another browser, another computer) joins one playback session, like Spotify
Connect. One of them plays; the others are remotes.

- **Press play anywhere** and that device takes over: the one that was playing stops, the rest follow it.
- **Remotes** show the same song, queue and progress. Play, pause, next, previous, seeking, volume, picking a
  song, "play next" and "add to queue" all go to the device that plays.
- **Volume** on a remote sets the volume of the device that plays, not its own; the slider and mute button follow that
  device, and this device's own volume comes back when it stops being a remote.
- **The device picker** (speaker icon in the player bar, shown once there are two devices) lists them with the playing
  one checked; pick one to move playback there, from where it was. "playing on chrome on mac" shows next to the
  controls while another device plays.
- Remotes don't count plays, scrobble or show the old "continue from your other browser" offer, so nothing is counted
  twice.
- **Play or pause that nobody answers** within three seconds (the playing device fell asleep but is still connected)
  happens on the device where you pressed it, from that spot.
- A device that drops (a laptop closing) leaves the session paused where it was; any device picks it up.

It is per account and needs nothing set up. `ONE_SESSION=off` on the server goes back to every tab playing on its own
([configuration](configuration.md)). The server passes the session over a WebSocket, so a reverse proxy in front must
allow WebSockets ([deploy](deploy/README.md#reverse-proxies)).

### Protocol

Messages over `/api/devices` are JSON. A remote sends `{ t: "command", command }`; the server forwards it only to the
playing device. The playing device sends `{ t: "state", state }` and the others receive it.

| command | fields |
|---|---|
| `toggle` | `playing` (boolean) |
| `next` · `previous` | none |
| `seek` | `to` (seconds) |
| `volume` | `volume` (0 to 1), `muted` (optional boolean) |
| `play` · `add` | songs (see `packages/shared/src/devices.ts`) |

`state` is `{ songs, position, playing, volume?, muted? }`. `volume` (0 to 1) and `muted` are optional, so an older
device that doesn't send them still works. A value out of range or of the wrong type drops the whole message, and any
extra field is stripped.

A remote sends at most one `volume` command per 100 ms while its slider is dragged (the first at once, then the latest
value). The playing device publishes a volume change to the other devices after 300 ms without a new one, so dragging
its own slider doesn't resend the queue on every step.

**The iPhone app** ([ios](ios.md)) is a full member while it runs: it plays what is moved to it, and it can be a remote
for the others.

- The device button on now playing lists the other lodesong devices that are online, plus AirPlay and Bluetooth. With
  none online it is the plain AirPlay button.
- While another device plays, now playing and the mini player show its song, position and "Playing on …". Play,
  pause, next, previous, seeking, the volume slider, picking a song, "play next" and "add to queue" go to that device.
  Reordering, removing or clearing queued songs, shuffle and repeat are off, as no command exists for them. The sleep
  timer and infinite play belong to the playing phone, so a remote has them off too.
- As a remote it plays, scrobbles, logs and saves nothing. Its lock screen shows no song, and nothing the system does
  (the lock screen, headphones, a car, a call ending) reaches the other device or starts the phone over it. That holds
  while the app is in the background too, until you open it again. Its volume buttons stay its own.
- If the playing device disappears, or the phone loses the connection, the phone's own queue and history stay. The
  other device's queue is offered ("On another device"); with the same queue only the spot moves, and a phone with
  nothing queued takes it, paused.
- Signing out, switching account or server and offline mode leave the session at once. So does going to the background
  while not playing (a remote stays one, without the connection); opening the app joins again.
- As a target it takes everything but volume, which iOS keeps to its buttons, so other devices can't move its slider.

**Other apps** on a phone use Navidrome directly (Arpeggi, Substreamer, Symfonium…). Those can't be remote
controlled; the queue hands off through Navidrome instead: [sync](sync.md).

## Stream quality

Settings → playback → **stream quality** picks what this browser asks Navidrome for. It is kept per device, not synced.

| | plays |
|---|---|
| **auto** (the default) | songs kept on this device (**keep offline**, or already in the offline cache) as they are; every other song as Opus 192 (MP3 320 in a browser that can't play Opus) |
| **original** | the file as it is, never transcoded |
| **mp3 320** | an MP3 at up to 320 kbps |
| **opus 192** | Opus at up to 192 kbps |
| **opus 96** | Opus at up to 96 kbps, for a slow or metered connection |

A transcode is about a fifth of a FLAC's size, so a song starts sooner away from home. Navidrome does the converting;
it keeps a cache of converted songs (`ND_TRANSCODINGCACHESIZE`, 100 MB unless you raise it), so a song played again
doesn't wait for ffmpeg.

Only the original file can come from the offline cache, so **auto** and the transcodes don't precache the next songs.
Choose **original** to keep that, or use **keep offline** on an album or playlist: those songs play from the cache, as they are.
A song the browser can't play (ALAC in Firefox, say) is retried as an MP3 320 transcode whatever you picked.

Subsonic apps like Arpeggi ask Navidrome directly, not lodesong. If an app has no quality setting, give its player a
transcoding profile and a maximum bit rate in Navidrome's players list; that applies unless the app asks for the
original format.

## Now playing in your terminal

A line above the prompt of Claude Code or OpenCode: the song, the artist, the progress, the device, the synced lyric
line, and ⏮ ⏸ ⏭ for whichever player of yours is playing. A song playing in another Subsonic app (your phone) shows
too, without the buttons.

1. In lodesong: settings → sync → **now playing in your terminal** → connect. It shows one line,
   `/lodesong connect https://your-player <token>`, once.
2. **Claude Code**:

   ```text
   /plugin marketplace add FindMalek/lodesong
   /plugin install lodesong-now-playing@lodesong
   ```

   then paste the line from step 1. `/lodesong` plays or pauses, `/lodesong next`, `/lodesong prev`,
   `/lodesong off` disconnects.
3. **OpenCode** (2.x): point `~/.config/opencode/cli.json` at the plugin folder of a lodesong clone, with the URL and
   the token from step 1 as options:

   ```json
   {
     "plugins": [
       {
         "package": "/path/to/lodesong/integrations/opencode",
         "options": { "url": "https://your-player", "token": "<token>" }
       }
     ]
   }
   ```

   `/music`, `/music next`, `/music prev`.

The token is a sign-in of its own: it shows under settings → account → sessions as "terminal · now playing", and
signing it out there disconnects the terminal. It can only read what's playing and play, pause or skip.

The endpoints, for anything else that wants them (a status bar, a stream deck), all with
`Authorization: Bearer <token>`:

| | |
|---|---|
| `GET /api/remote/now` | `{ song, position, playing, device, line, controllable }` |
| `POST /api/remote/toggle` · `next` · `previous` | to the playing device; `409` when none of yours plays |

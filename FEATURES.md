# Features

A summary of what the app does. Details are in `devdocs/` (start with [architecture.md](devdocs/architecture.md)).

## Audio CD playback

- Plays audio CDs on macOS, Windows and Linux. A pure-Rust reader (`cd-da-reader`, MIT) reads the drive.
- Gapless: the disc plays as one stream, and each chunk is scheduled by exact sample count.
- Starts in about a second, with a 5 s prebuffer. A rolling 30 s buffer keeps memory at about 10 MB whatever the track length.
- Play/pause, previous (restarts the track if more than 3 s in), next and seek. Next and seek are instant when the audio is already buffered.
- Double-click or press Enter on a track to play from that track to the end of the disc.
- Notices when a disc is inserted, swapped or ejected, including during a pause.
- Unreadable sectors play as silence, with a warning. Data tracks are dimmed and skipped.
- Short fades on pause and resume.
- Recovers after sleep or an output device change, or asks you to press Play.
- Optional autoplay when a disc is ready.

See [cd-player.md](devdocs/cd-player.md), [cd-bridge.md](devdocs/cd-bridge.md), [web-audio-handler.md](devdocs/web-audio-handler.md), [disc-watcher.md](devdocs/disc-watcher.md).

## Disc metadata

- Looks up album, artist, year, track names and cover on MusicBrainz, using a disc ID computed from the TOC.
- Fetches the highest-quality front cover from the Cover Art Archive.
- Caches both in IndexedDB. A cached thumbnail is upgraded to the original later.
- Compilations get an extra Artist column.
- Unknown discs show "Track 1", "Track 2" and say why.
- Lookups can be turned off in settings, so nothing is sent.

See [musicbrainz.md](devdocs/musicbrainz.md).

## Audio files and MP3/data CDs

- Drop audio files on the window: mp3, m4a, mp4, aac, flac, ogg, oga, wav, aif, aiff, caf and mka.
- Rust decodes them with symphonia. They play gaplessly through the same audio engine as CDs.
- Mounted data or MP3 CDs load on their own. Top-level M3U, M3U8 or PLS playlists set the order; otherwise files play in natural path order.
- Titles, artists, albums and track numbers come from tags, read one file at a time so the drive doesn't seek back and forth.
- The last MP3 disc's tags and track lengths are remembered, so putting it back (or reopening the app) shows the full track list straight away.
- Pausing releases the file so the disc can be ejected.
- Files that can't be played show as toast notifications.

See [file-player.md](devdocs/file-player.md), [file-decoder.md](devdocs/file-decoder.md), [file-drop.md](devdocs/file-drop.md), [file-metadata.md](devdocs/file-metadata.md), [volume-watcher.md](devdocs/volume-watcher.md), [notifications.md](devdocs/notifications.md).

## Window and UI

- The visualiser fills the window behind a frosted-glass track list and controls bar.
- The album header shows the cover, album, artist and year. Text shrinks to fit and changes with a wipe.
- Click the cover to open it full size. It morphs in with a view transition.
- The playlist button hides the track list, leaving the visualiser and controls.
- Fullscreen shows only the visualiser. Escape leaves fullscreen.
- On macOS the title bar is hidden and the window is dragged by the visualiser.
- Follows the system theme or a chosen one, with no white flash at start-up.
- On narrow windows (45rem or less) the controls stack.

See [ui.md](devdocs/ui.md), [app-controls.md](devdocs/app-controls.md), [disc-spinner.md](devdocs/disc-spinner.md).

## Visualisers

- MilkDrop presets via butterchurn (WebGL2), from a short list, or Random.
- Includes "Relative dimensions", a preset written for this app.
- The picture is delayed to match what you hear, including on Bluetooth.
- Large windows render at reduced resolution.
- Can be turned off in settings.

See [visualisers.md](devdocs/visualisers.md).

## Cover theming

- Picks one or two colours from the cover and sets them as the UI accent.
- The colours are saved, so the app opens already tinted.

See [cover-theme.md](devdocs/cover-theme.md).

## System media controls

- Shows the current track in the OS Now Playing display (macOS menu bar).
- Media keys control playback.

See [now-playing.md](devdocs/now-playing.md).

## Last.fm

- Log in from settings to send "now playing" and scrobbles (tracks over 30 s, after half the track or 4 minutes).
- Only the MD5 hash of the password is saved.
- Needs MusicBrainz metadata, so dropped files are not scrobbled.

See [last-fm.md](devdocs/last-fm.md).

## Settings

- A separate window with General, Visualisations, Last.fm and About sections.
- Saved to `localStorage` and synced live between windows.
- About shows the app icon, version, build date and dependency credits.

See [settings.md](devdocs/settings.md), [about.md](devdocs/about.md).

## Build and release

- Universal macOS build, signed, with optional step-by-step notarisation.
- Linux (`.deb`, `.rpm`, `.AppImage`) and Windows (NSIS) builds for x64 and arm64, built in Docker from macOS.
- `npm run icons` builds the app icons, including the macOS 26 Icon Composer icon.

See [docker-build.md](devdocs/docker-build.md), [app-icons.md](devdocs/app-icons.md), `DEVELOPING.md`.

## Not supported yet

- Stop, repeat and shuffle.
- Choosing between several matching MusicBrainz releases.
- A custom `User-Agent` for MusicBrainz.
- Saving or reordering file playlists.
- Cover art for files.
- Retrying failed scrobbles.
- Linux is untested on real drives. Windows has been tried with one drive and an audio CD (reading, CD-Text, drive speed), but not eject or data/MP3 discs.

# Now Playing Store

> **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).

One shared record of what is playing, whichever player plays it (audio CD or files). JS only; no Rust.

## Why it exists

- The OS media controls, Last.fm and the page's controls bar each used to read the players themselves, and Last.fm only read `CDPlayer`, so MP3 discs and dropped files were never scrobbled.
- Now each player sets the store, and everything that shows what is playing reads it.

## Files

- `src/lib/nowPlaying/nowPlaying.svelte.ts`: `NowPlayingStore`, the shared `nowPlaying` instance, and the types `NowPlayingTrack`, `NowPlayingPlayback`, `NowPlayingFeed`.
- `src/lib/nowPlaying/nowPlaying.svelte.test.ts`.

## API

- `nowPlaying.track`: `NowPlayingTrack` or `null`. `key`, `title`, `artist`, `album`, `year`, `coverUrl`, `trackNumber` (0 when unknown), `isIdentified`.
- `nowPlaying.playback`: `status` (a `PlayerStatus`; an idle file player is `ready`), `positionSeconds`, `durationSeconds`, `canNext`.
- `set(feed)`: makes a player's feed the one showing.
- `clear(source)`: empties the store, but only if `source` is the one showing.

## Who sets it

- `CDPlayer`: sets it when an audio disc goes in and when a run starts. Clears it when the disc is removed and on `destroy()`.
- `FilePlayer`: sets it in `loadDisc()` and when a run starts. Clears it in `clear()` (an MP3 disc ejected) and `destroy()`.
- Both take a `nowPlaying` option; tests pass their own `NowPlayingStore`.

## Who reads it

- `NowPlaying` ([now-playing.md](now-playing.md)): OS media controls.
- `LastFmScrobbler` ([last-fm.md](last-fm.md)).
- `+page.svelte`: the controls bar's track, position, duration and Next.

## Behaviour

- `key` is the file's full path, or `cd:<track number>` for a disc track.
- `isIdentified` is true only when the title and artist are real metadata:
  - CD: MusicBrainz or CD-Text names the track and gives an artist. "Track N" is never identified.
  - Files: the file has a title tag and an artist tag. A file titled by its name is never identified.
- A feed's `readTrack()` and `readPlayback()` run inside `$derived`, split so the track isn't worked out again on every frame.
- `set()` and `clear()` write `Source set` and `Source cleared` to the debug log under `now-playing`.

# AppControls

> **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).

The controls bar of the player, shown below the track list as one presentational component. It holds no player logic: the page passes in values and callbacks.

## Files

- `src/lib/components/AppControls/AppControls.svelte`: renders a `<header>` with `AlbumHeader` (cover, album, artist, year), `TransportControls`, `SeekBar`, and the playlist button, `VolumeControl` ([volume-control.md](volume-control.md)) and settings button.
- `src/lib/components/AppControls/AppControls.stories.svelte`: stories (`Interactive`, `No disc`, `Compact without a disc`, `Reading disc`, `Paused mid-track`, `Last track`, `Playing files`).

## API

- Display props: `metadata`, `message`, `busy`, `coverOpen`, `track`, `coverless`, `playing`, `transportDisabled`, `canPrevious`, `canNext`, `positionSeconds`, `durationSeconds`, `seekDisabled`, `playlistToggleable` (default `true`; false hides the playlist button), `playPauseOnly` (default `false`; marks album art, seek bar, previous/next and window buttons `inert` so only play/pause is interactive). The page sets `playlistToggleable` when the playlist has 2 or more rows, never shows the track list below that, and sets `transportDisabled` and `seekDisabled` when there is no disc or the playlist is empty.
- `track` is `{ title, artist, year? }` for disc tracks and files. The header shows the title, then whichever of artist and year are known, joined with " · ". A track's missing artist or year falls back to the disc's. Files with no title tag are titled by file name.
- Bindable: `playlistVisible` (default `true`). The playlist button flips it; the page shows or hides the track list from it.
- Bindable: `volume` (0 to 1, default 1), changed by `VolumeControl`. `PlayerView` passes it through; the page binds it to `settings.volume`.
- Callbacks: `onopencover`, `onprevious`, `onplaypause`, `onnext`, `onseek(seconds)`, `onsettings`. All are optional and default to no-ops.

## Behaviour

- The component has no background of its own. The page wraps it in `.controls-bar`, which is the frosted bottom of the window: edge to edge, a thin layer of `--glass-colour` (`--akui-bg`) over a `backdrop-filter` that blurs and darkens or lightens the visualiser (see [ui.md](ui.md)) and a 1px top border of `--akui-fg` at 10%.
- `AlbumHeader` stays mounted across discs (no wipe), so the cover's space slides in and out as the source changes and the text slides across with it. The `Interactive` story has buttons for each case.
- Layout: a grid. Row one is the seek bar, whose time labels are 4.5rem wide and centred, the width of the cover below; row two is album | transport (centred) | playlist, volume and settings buttons (right). At 45rem or narrower the transport stays centred on its own row, with the album and buttons on the row below.
- Compact: when `transportDisabled` and `seekDisabled` are both set (no disc, reading one, or nothing playable), the seek row and its gap shrink to nothing (`grid-template-rows` 1fr → 0fr over 0.2s) while the seek bar fades out, so the bar is only as tall as the buttons. A stopped disc keeps the full height. Reduced motion drops the height animation; the fade stays. The `Compact without a disc` story toggles a disc in and out.

## Limits

- The narrow layout uses a viewport media query, so it can't be shown by narrowing a container in Storybook.
- The `Interactive` story uses a fake clock, not a real player.

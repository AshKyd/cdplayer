<script lang="ts">
  import { Button } from "svelte-akui";
  import AlbumHeader from "../AlbumHeader/AlbumHeader.svelte";
  import SeekBar from "../SeekBar/SeekBar.svelte";
  import TransportControls from "../TransportControls/TransportControls.svelte";
  import VolumeControl from "../VolumeControl/VolumeControl.svelte";
  import type { DiscMetadata } from "../../metadata/types";

  interface Props {
    /** The disc's album, artist and cover. `null` when there is no disc, it is being read, it isn't known, or files are playing. */
    metadata: DiscMetadata | null;
    /** Shown in place of the album name when there is no `metadata`. */
    message?: string;
    /** Shows a spinner in the cover while the disc is being read. */
    busy?: boolean;
    /** True while the cover is shown full size elsewhere. */
    coverOpen?: boolean;
    /** The track being played, shown in place of the album's title, with its artist and year when known. */
    track?: { title: string; artist: string; year?: string } | null;
    /** The source has no cover art (audio files), so the cover's space is dropped. */
    coverless?: boolean;
    /** Whether audio is active (shows Pause) rather than stopped or paused (shows Play). */
    playing?: boolean;
    /** The transport can't start anything: no disc, no playable track or no files. */
    transportDisabled?: boolean;
    /** Whether there is a track to go back to or restart. */
    canPrevious?: boolean;
    /** Whether a track is queued after the current one. */
    canNext?: boolean;
    /** Seconds into the current track. */
    positionSeconds?: number;
    /** Length of the current track in seconds. */
    durationSeconds?: number;
    /** The seek bar can't be used: nothing to show, or nothing playing. */
    seekDisabled?: boolean;
    /** Identifies the current track, so the seek bar jumps to the start without animating when it changes. */
    trackKey?: unknown;
    /** Whether the playlist is shown. The playlist button flips it. */
    playlistVisible?: boolean;
    /** The playlist button is offered. A playlist of one item has nothing to hide. */
    playlistToggleable?: boolean;
    /** Output volume, 0 to 1. The volume button and its slider change it. */
    volume?: number;
    /** Keeps only the play/pause button interactive; album art, seek bar and other buttons stay visible but inert. */
    playPauseOnly?: boolean;
    /** Offers the eject button: paused or stopped, with a disc in the drive. */
    canEject?: boolean;
    /** The eject has been asked for and the drive hasn't answered yet. */
    ejecting?: boolean;
    onopencover?: () => void;
    onprevious?: () => void;
    onplaypause?: () => void;
    onnext?: () => void;
    oneject?: () => void;
    /** Called with the chosen time when the seek thumb is released. */
    onseek?: (seconds: number) => void;
    onsettings?: () => void;
  }

  const noop = () => {};

  let {
    metadata,
    message = "",
    busy = false,
    coverOpen = false,
    track = null,
    coverless = false,
    playing = false,
    transportDisabled = false,
    canPrevious = false,
    canNext = false,
    positionSeconds = 0,
    durationSeconds = 0,
    seekDisabled = false,
    trackKey = null,
    playlistVisible = $bindable(true),
    playlistToggleable = true,
    volume = $bindable(1),
    playPauseOnly = false,
    canEject = false,
    ejecting = false,
    onopencover,
    onprevious = noop,
    onplaypause = noop,
    onnext = noop,
    oneject = noop,
    onseek = noop,
    onsettings = noop,
  }: Props = $props();

  /**
   * Nothing playable and no seek bar to show (no disc, reading one, or a disc with no audio tracks):
   * the seek row's empty space is collapsed so the bar is only as tall as the buttons.
   */
  const compact = $derived(transportDisabled && seekDisabled);
</script>

<header class:compact>
  <!-- Always shown, and kept across discs, so the cover's space can slide in and out as the source changes. -->
  <div class="album" inert={playPauseOnly}>
    <AlbumHeader {metadata} {message} {busy} {coverOpen} {track} {coverless} {onopencover} />
  </div>
  <div class="transport">
    <TransportControls
      {playing}
      disabled={transportDisabled}
      {canPrevious}
      {canNext}
      {playPauseOnly}
      {canEject}
      {ejecting}
      {onprevious}
      {onplaypause}
      {onnext}
      {oneject}
    />
  </div>
  <div class="window-buttons" inert={playPauseOnly}>
    {#if playlistToggleable}
      <Button
        variant="ghost"
        icon="music-note-list"
        iconPosition="only"
        aria-label={playlistVisible ? "Hide playlist" : "Show playlist"}
        title={playlistVisible ? "Hide playlist" : "Show playlist"}
        onclick={() => (playlistVisible = !playlistVisible)}
      />
    {/if}
    <VolumeControl bind:volume />
    <Button variant="ghost" icon="gear" iconPosition="only" aria-label="Settings" title="Settings" onclick={onsettings} />
  </div>
  <div class="seek" inert={playPauseOnly}>
    <div class="seek-inner">
      <SeekBar {positionSeconds} {durationSeconds} disabled={seekDisabled} {trackKey} {onseek} />
    </div>
  </div>
</header>

<style>
  /* Equal flexible side columns keep the transport buttons in the exact centre whatever the album text length. */
  header {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
    grid-template-areas:
      "seek seek seek"
      "album transport buttons";
    gap: 0.5rem 1.5rem;
    align-items: center;
    padding-block: 1rem;
    transition: row-gap 0.2s;
  }

  /* ---- Compact: no seek row ---- */
  /* The seek row shrinks to nothing (and its gap with it) while the seek bar fades out, so the bar slides down to just the buttons. */
  header.compact {
    row-gap: 0;
  }

  .album {
    grid-area: album;
    min-width: 0;
    max-width: 20rem;
  }

  .transport {
    grid-area: transport;
  }

  .window-buttons {
    grid-area: buttons;
    justify-self: end;
    display: flex;
    gap: 0.125rem;
  }

  /* A one-row grid so the row's height can animate between its content height (1fr) and nothing (0fr). */
  .seek {
    grid-area: seek;
    display: grid;
    grid-template-rows: 1fr;
    min-width: 0;
    transition: grid-template-rows 0.2s;
  }

  header.compact .seek {
    grid-template-rows: 0fr;
  }

  /* min-height: 0 lets the row reach 0fr; the hidden seek bar overflows it invisibly. */
  .seek-inner {
    display: flex;
    min-width: 0;
    min-height: 0;
  }

  /* The height change is movement; the seek bar's own fade stays. */
  @media (prefers-reduced-motion: reduce) {
    header,
    .seek {
      transition: none;
    }
  }

  /* Narrow: the transport keeps the middle column, so it stays centred; the album and buttons share the row below. */
  @media (max-width: 45rem) {
    header {
      grid-template-areas:
        "seek seek seek"
        ". transport ."
        "album album buttons";
    }

    .album {
      max-width: none;
    }
  }
</style>

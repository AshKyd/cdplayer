<script lang="ts">
  import type { Snippet } from "svelte";
  import AppControls from "../AppControls/AppControls.svelte";
  import CoverViewer from "../CoverViewer/CoverViewer.svelte";
  import TrackTable from "../TrackTable/TrackTable.svelte";
  import type { TrackRow } from "../TrackTable/trackRows";
  import Visualiser from "../Visualiser/Visualiser.svelte";
  import type { DiscMetadata } from "../../metadata/types";
  import { riseFade } from "../../transitions/riseFade";
  import { withViewTransition } from "../../transitions/withViewTransition";
  import { DEFAULT_VISUALISER_ID, type VisualiserId } from "../../visualisers/visualiserCatalogue";

  interface Props {
    /** The disc's album, artist and cover. `null` when there is no disc, it is being read, or files are playing. */
    metadata: DiscMetadata | null;
    /** Shown in place of the album name when there is no `metadata`. */
    message?: string;
    /** Shows a spinner in the cover while the disc is being read. */
    busy?: boolean;
    /** The track being played, shown in place of the album's title. */
    track?: { title: string; artist: string; year?: string } | null;
    /** The source has no cover art (audio files), so the cover's space is dropped. */
    coverless?: boolean;
    /** Track rows to show in the playlist table. */
    rows?: TrackRow[];
    /** Names the track list (a disc, a playlist). A new value resets the table's selection and scroll position. */
    listKey?: string;
    /** 1-based row number of the current track. */
    currentTrackNumber?: number | null;
    /** Whether audio is sounding (shows pause button and drives the visualiser). */
    playing?: boolean;
    /** Disables transport buttons when nothing can be played. */
    transportDisabled?: boolean;
    /** Whether there is a previous track or restart point. */
    canPrevious?: boolean;
    /** Whether another track follows the current one. */
    canNext?: boolean;
    /** Current playback position in seconds. */
    positionSeconds?: number;
    /** Length of the current track in seconds. */
    durationSeconds?: number;
    /** Disables the seek bar when nothing is active. */
    seekDisabled?: boolean;
    /** Allows showing the playlist section when there are 2 or more rows. */
    showPlaylist?: boolean;
    /** Whether the playlist drawer is expanded. */
    playlistVisible?: boolean;
    /** Output volume, 0 to 1, set by the volume control. */
    volume?: number;
    /** Whether the full-size cover viewer is open. */
    coverOpen?: boolean;
    /** Renders the butterchurn visualiser behind the player chrome. */
    visualiserEnabled?: boolean;
    /** Butterchurn preset name or `"random"`. */
    visualiserId?: VisualiserId;
    /** Hides all player chrome so only the visualiser fills the frame (fullscreen mode). */
    visualiserOnly?: boolean;
    /** When true, the host renders the visualiser behind this frame, so PlayerView stays transparent and skips its own canvas. */
    externalVisualiser?: boolean;
    /** Fills `target` with unsigned 8-bit PCM waveform samples (128 = silence). */
    readWaveform?: (target: Uint8Array<ArrayBuffer>) => boolean;
    /** Sizes the player to its parent container instead of the full viewport, for embedded previews. */
    contained?: boolean;
    /**
     * Who draws the title bar. `mac`: the overlay title bar, with room left for the traffic lights. `windows`: no
     * native title bar; room is left for `windowControls`, drawn in the top right corner. Both make bare parts of
     * the page drag the window. `native` (default): the OS title bar sits above the page.
     */
    titlebar?: "mac" | "windows" | "native";
    /** The window buttons, drawn top right for `titlebar="windows"` or top left for `titlebar="mac"`. Hidden in visualiser-only mode. */
    windowControls?: Snippet;
    /** Keeps only the play/pause button interactive; all other player controls stay visible but inert. */
    playPauseOnly?: boolean;
    /** Offers the eject button: paused or stopped, with a disc in the drive. */
    canEject?: boolean;
    /** The eject has been asked for and the drive hasn't answered yet. */
    ejecting?: boolean;
    /** Status banners and toasts, floating above the controls bar over the visualiser and playlist. */
    notices?: Snippet;
    /** Optional overlay rendered above the player chrome inside the frame. */
    overlay?: Snippet;
    onplayrow?: (row: TrackRow) => void;
    onprevious?: () => void;
    onplaypause?: () => void;
    onnext?: () => void;
    oneject?: () => void;
    onseek?: (seconds: number) => void;
    onsettings?: () => void;
  }

  const noop = () => {};
  const silentWaveform = () => false;

  let {
    metadata,
    message = "",
    busy = false,
    track = null,
    coverless = false,
    rows = [],
    listKey = "",
    currentTrackNumber = null,
    playing = false,
    transportDisabled = false,
    canPrevious = false,
    canNext = false,
    positionSeconds = 0,
    durationSeconds = 0,
    seekDisabled = false,
    showPlaylist = true,
    playlistVisible = $bindable(true),
    volume = $bindable(1),
    coverOpen = $bindable(false),
    visualiserEnabled = true,
    visualiserId = DEFAULT_VISUALISER_ID,
    visualiserOnly = false,
    externalVisualiser = false,
    readWaveform = silentWaveform,
    contained = false,
    titlebar = "native",
    windowControls,
    playPauseOnly = false,
    canEject = false,
    ejecting = false,
    notices,
    overlay,
    onplayrow = noop,
    onprevious = noop,
    onplaypause = noop,
    onnext = noop,
    oneject = noop,
    onseek = noop,
    onsettings = noop,
  }: Props = $props();

  /** A list of one track has nothing to choose between, so it is never shown (and has no toggle to hide it). */
  const hasPlaylist = $derived(rows.length >= 2);

  /** The cover morphs between the header and the full-size view. */
  const setCoverOpen = (open: boolean) => withViewTransition(() => (coverOpen = open));
</script>

<div
  class="player-frame"
  class:contained
  class:transparent={externalVisualiser && visualiserEnabled}
>
  {#if !externalVisualiser && (visualiserEnabled || visualiserOnly)}
    <!-- Keyed so choosing another visualiser starts a fresh canvas. -->
    {#key visualiserId}
      <Visualiser {visualiserId} {readWaveform} {playing} {contained} />
    {/key}
  {/if}

  {#if coverOpen && metadata?.coverUrl}
    <CoverViewer
      coverUrl={metadata.coverUrl}
      alt="Cover of {metadata.album}"
      {contained}
      onclose={() => setCoverOpen(false)}
    />
  {/if}

  <!--
    In the standalone desktop window, `<main>` is the document landmark and, without a native title bar, drags the
    window by any bare area. When embedded (`contained`), a `<div>` avoids nesting a second `<main>` inside the host page.
  -->
  <svelte:element
    this={contained ? "div" : "main"}
    class="player-chrome"
    class:contained
    class:hidden={visualiserOnly}
    class:mac={titlebar === "mac"}
    class:windows={titlebar === "windows"}
    data-tauri-drag-region={titlebar === "native" ? undefined : ""}
  >
    {#if showPlaylist && hasPlaylist && playlistVisible}
      <section class="playlist-panel" transition:riseFade>
        <TrackTable {rows} {listKey} {currentTrackNumber} {playing} onplay={onplayrow} />
      </section>
    {/if}

    <!-- Below the playlist, so it stays at the bottom edge of the window. -->
    <div class="controls-bar" class:plain={!visualiserEnabled}>
      <!-- Floats just above the bar (and so the scrubber), over the visualiser and playlist, without moving them. -->
      {#if notices}
        <div class="notices">{@render notices()}</div>
      {/if}
      <AppControls
        {metadata}
        {message}
        {busy}
        {coverOpen}
        {track}
        {coverless}
        {playing}
        {transportDisabled}
        {canPrevious}
        {canNext}
        {positionSeconds}
        {durationSeconds}
        {seekDisabled}
        trackKey={currentTrackNumber}
        bind:playlistVisible
        bind:volume
        playlistToggleable={hasPlaylist}
        {playPauseOnly}
        {canEject}
        {ejecting}
        onopencover={() => setCoverOpen(true)}
        {onprevious}
        {onplaypause}
        {onnext}
        {oneject}
        {onseek}
        {onsettings}
      />
    </div>
  </svelte:element>

  {@render overlay?.()}

  <!-- Last, so the buttons stay on top of the full-size cover too, like a native title bar. -->
  {#if (titlebar === "windows" || titlebar === "mac") && windowControls && !visualiserOnly}
    <div class={["window-controls", titlebar]} class:over-visualiser={visualiserEnabled}>
      {@render windowControls()}
    </div>
  {/if}
</div>

<style>
  /*
   * Frosted glass over the visualiser. The glass takes its colour from the visualiser, not the album: the
   * backdrop filter darkens (dark mode) or lightens (light mode) the visualiser and boosts its saturation, and a
   * thin layer of the theme background on top keeps the text readable.
   *
   * This is done in `backdrop-filter`, not `mix-blend-mode`: a blend only sees what is in its own stacking
   * context, and the glass sits in several (`.player-chrome`'s `z-index`, the glass's own `backdrop-filter`, the
   * playlist's `will-change`), so a blended layer never reaches the visualiser.
   */
  .player-frame {
    position: relative;
    --glass-panel-tint: 40%;
    --glass-bar-tint: 30%;
    --glass-backdrop-filter: brightness(0.6) saturate(1.5) blur(12px);
    /* The colour of both glass panes (the playlist and the controls bar). */
    --glass-colour: var(--akui-bg);
    /* Fades with the theme. Only animates where `themeTransition.css` registers `--glass-colour`. */
    transition: --glass-colour 0.6s ease;
  }

  /*
   * Butterchurn always draws on black. `contrast(0.4)` lifts its blacks towards mid grey before `brightness`
   * lightens the lot, so the glass reads as a pastel of the visualiser rather than grey over black.
   */
  :global([data-theme="light"]) .player-frame {
    --glass-panel-tint: 55%;
    --glass-bar-tint: 50%;
    --glass-backdrop-filter: contrast(0.4) brightness(2.2) saturate(1.8) blur(16px);
    /* A very faint hint of the album (accent) hue over the visualiser's colour; akui's own background has 0.004. */
    --glass-colour: oklch(0.99 0.02 var(--akui-hue, 263));
  }

  .player-frame.contained {
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: var(--akui-bg);
  }

  .player-frame.transparent {
    background: transparent;
  }

  .player-chrome {
    /* The space around the playlist: its sides, the gap to the controls bar below, and the top. */
    --chrome-spacing: 1rem;
    /* Above the background visualiser. */
    position: relative;
    z-index: 1;
    display: flex;
    flex-direction: column;
    /* Keeps the controls on the bottom edge when there is no track list. */
    justify-content: flex-end;
    gap: var(--chrome-spacing);
    height: 100vh;
    /* No bottom padding: the controls bar runs to the window's bottom edge. */
    padding: var(--chrome-spacing) var(--chrome-spacing) 0;
  }

  .player-chrome.contained {
    height: 100%;
  }

  /*
   * Leaves room for the traffic lights, which sit over the page when the title bar is an overlay, plus a little
   * extra so the playlist doesn't crowd them (issue #3).
   */
  .player-chrome.mac {
    padding-top: 2.25rem;
  }

  /* Leaves room for the 32px caption buttons, which sit over the page in the top right corner. */
  .player-chrome.windows {
    padding-top: calc(32px + 0.25rem);
  }

  .window-controls {
    position: absolute;
    /* Above the full-size cover (`CoverViewer`, 10). */
    z-index: 11;
  }

  .window-controls.windows {
    top: 0;
    right: 0;
  }

  .window-controls.mac {
    top: 0.65rem;
    left: 0.85rem;
  }

  /* The strip above the playlist shows the bare visualiser, which is drawn on black in either theme. */
  .window-controls.over-visualiser {
    --window-controls-fg: #fff;
  }

  /* The bottom of the window is frosted glass, edge to edge, with a faint line along its top. */
  .controls-bar {
    /* Anchors `.notices` above it. */
    position: relative;
    /* Cancels chrome's side padding so the bar spans the window; its own padding keeps the controls in line with the playlist. */
    margin-inline: calc(-1 * var(--chrome-spacing));
    padding-inline: var(--chrome-spacing);
    background: color-mix(in oklch, var(--glass-colour) var(--glass-bar-tint), transparent);
    backdrop-filter: var(--glass-backdrop-filter);
    border-top: 1px solid color-mix(in srgb, var(--akui-fg) 10%, transparent);
    /* A soft halo in the bar's own colour (inherited by all its text) lifts the text off bright parts of the visualiser showing through the glass. */
    text-shadow: 0 0 3px color-mix(in oklch, var(--glass-colour) 70%, transparent);
  }

  /*
   * Centred across the window, newest nearest the bar, so a problem is hard to miss. Empty space lets clicks
   * through to the playlist; the cards themselves take them. Above the playlist panel, which has its own layer.
   */
  .notices {
    position: absolute;
    left: 50%;
    bottom: calc(100% + 0.75rem);
    translate: -50% 0;
    z-index: 2;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    width: min(22rem, calc(100% - 2rem));
    pointer-events: none;
    text-shadow: none;
  }

  .notices > :global(*) {
    pointer-events: auto;
  }

  /*
   * A banner's tint is see-through (pink at 10–15% for an error), made for the page, not for floating over the
   * playlist. Laid over a solid card colour with a shadow, like akui's toast cards, so the rows don't show through.
   */
  .notices > :global(.akui-infobox) {
    background: linear-gradient(var(--box-bg), var(--box-bg)), var(--akui-bg-input);
    box-shadow:
      inset 0 1px 0 rgba(255, 255, 255, 0.15),
      var(--akui-shadow-m, 0 4px 12px rgba(0, 0, 0, 0.15));
  }

  /* Nothing is behind the bar without the visualiser, so drop the glass and its top line to blend with the page. */
  .controls-bar.plain {
    background: none;
    backdrop-filter: none;
    border-top: none;
    text-shadow: none;
  }

  /* Visualiser-only mode: hide all page chrome, keeping the player mounted so playback continues. */
  .player-chrome.hidden {
    display: none;
  }

  .playlist-panel {
    flex: 1;
    min-height: 0;
    /* Frosted glass: blurs the visualiser behind the table, with a tint so the text stays readable. */
    background: color-mix(in oklch, var(--glass-colour) var(--glass-panel-tint), transparent);
    backdrop-filter: var(--glass-backdrop-filter);
    border-radius: var(--akui-radius-m);
    /* Space above the first row, now that the table header is hidden. */
    padding-top: 0.75rem;
    /* Gets its own layer before the transition starts, so the first animated frame isn't spent promoting it. */
    will-change: transform, opacity;
  }
</style>

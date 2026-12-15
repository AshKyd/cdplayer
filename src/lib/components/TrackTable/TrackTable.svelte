<script lang="ts">
  import { fade } from "svelte/transition";
  import { DetailsTable, Icon, type DetailsTableColumn } from "svelte-akui";
  import type { TrackRow } from "./trackRows";

  interface Props {
    /** One row per track, in order. */
    rows: TrackRow[];
    /** Names the list (a disc, a playlist). A new value redraws the table, clearing its selection and scroll position. */
    listKey: string;
    /** Number of the track being played, marked in the first column. */
    currentTrackNumber: number | null;
    /** Whether that track is playing (a speaker) rather than paused. */
    playing: boolean;
    /** Called when a playable row is double-clicked, or Enter is pressed on it. */
    onplay: (row: TrackRow) => void;
  }

  let { rows, listKey, currentTrackNumber, playing, onplay }: Props = $props();

  /** An unknown disc or untagged files have no artists; an empty column would only take width from the title. */
  const hasArtists = $derived(rows.some(({ artist }) => artist));

  // With `autoFit`, columns without a `width` fit their content; `fitFlex` columns share the spare width.
  const columns = $derived<DetailsTableColumn<TrackRow>[]>([
    { key: "number", label: "#", align: "right", cell: numberCell, hideInList: true },
    { key: "title", label: "Title", fitFlex: 2, cell: titleCell },
    ...(hasArtists ? [{ key: "artist", label: "Artist", fitFlex: 1 }] : []),
    { key: "duration", label: "Time", align: "right", cell: durationCell },
  ]);

  /** The row last clicked; the library reports clicks per row, and a double-click is two of them. */
  let clickedRow: TrackRow | null = null;

  const playRow = (row: TrackRow | null) => {
    if (row?.playable) onplay(row);
  };

  const handleRowClick = (row: TrackRow, event: MouseEvent | KeyboardEvent) => {
    clickedRow = row;
    if (event instanceof KeyboardEvent && event.key === "Enter") playRow(row);
  };

  const handleDoubleClick = (event: MouseEvent) => {
    // Only rows play; a double-click on the header (or a resize handle) does nothing.
    if (!(event.target as HTMLElement).closest(".akui-details-row")) return;
    playRow(clickedRow);
  };
</script>

{#snippet numberCell(row: TrackRow)}
  <!-- Grid wrapper centres the icon; the slot is always reserved so numbers don't shift when the icon appears. -->
  <span class="number-cell">
    <span class="marker">
      {#if row.number === currentTrackNumber}
        <span class="marker-icon" transition:fade={{ duration: 150 }}>
          <Icon name={playing ? "volume-up-fill" : "pause-fill"} alt={playing ? "Playing" : "Paused"} />
        </span>
      {/if}
    </span>
    {@render boldWidthText(String(row.number))}
  </span>
{/snippet}

{#snippet durationCell(row: TrackRow)}
  {@render boldWidthText(row.duration)}
{/snippet}

<!--
  The table sizes fitted columns once, from the rows as first drawn, and doesn't re-measure when the
  current track (drawn bold) changes. A hidden bold copy makes every row as wide as its bold version,
  so a short column like Time never clips when its row becomes current.
-->
{#snippet boldWidthText(text: string)}
  <span class="bold-width"><span>{text}</span><span class="bold-ghost" aria-hidden="true">{text}</span></span>
{/snippet}

{#snippet titleCell(row: TrackRow)}
  <!-- The number has its own column in the table layout; the narrow list layout hides that column, so the title carries it. -->
  <span class="title-number">{row.number}.</span>
  {row.title}
{/snippet}

<!-- A double-click on a row plays it; the keyboard equivalent (Enter) is handled by the table. -->
<div class="tracks" role="presentation" ondblclick={handleDoubleClick}>
  <!--
    Keyed on the list, not `rows`: `rows` is a new array whenever a name fills in (an MP3 disc's tags arrive one file
    at a time), and redrawing on each would jump the scroll back to the top. A new disc still starts fresh.
  -->
  {#key listKey}
    <DetailsTable
      {rows}
      {columns}
      autoFit
      border={false}
      showLines={false}
      listLabels={false}
      titleKey="title"
      rowKey={(row) => row.key}
      rowClass={(row) => [row.number === currentTrackNumber && "current", !row.playable && "data-track"].filter(Boolean).join(" ")}
      onrowclick={handleRowClick}
      aria-label="Tracks"
    />
  {/key}
</div>

<style>
  .tracks {
    height: 100%;
    min-height: 0;
    /*
     * The table is borderless and square, so this clips the last rows to the panel's rounded bottom corners.
     * The top stays square: the header is hidden and the panel's top padding keeps the first row clear of
     * the rounded top, so rounding it here would only cut the corners off the first row's highlight.
     */
    overflow: hidden;
    border-radius: 0 0 var(--akui-radius-m) var(--akui-radius-m);
  }

  .number-cell {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
  }

  /* Both copies sit in one grid cell, so the cell takes the wider (bold) width. */
  .bold-width {
    display: inline-grid;
    justify-items: end;
    font-variant-numeric: tabular-nums;
  }

  .bold-width > * {
    grid-area: 1 / 1;
  }

  .bold-ghost {
    font-weight: 600;
    visibility: hidden;
  }

  .title-number {
    display: none;
    font-variant-numeric: tabular-nums;
    opacity: 0.7;
  }

  .tracks :global(.akui-details-table.list .title-number) {
    display: inline;
  }

  .marker {
    display: grid;
    place-items: center;
    width: 1.25rem;
    height: 1.25rem;
  }

  .marker-icon {
    display: grid;
    place-items: center;
  }

  /* The column names are obvious, and nothing sorts, so the header (and the narrow layout's sort menu) is hidden. */
  .tracks :global(.akui-details-head) {
    display: none;
  }

  /*
   * Windows fonts look heavier than macOS, so lighten it up.
   */
  :global(body.platform-windows) .tracks {
    font-weight: 350;
  }

  .tracks :global(.akui-details-row.current) {
    font-weight: 600;
  }

  .tracks :global(.akui-details-row.data-track) {
    opacity: 0.55;
  }
</style>

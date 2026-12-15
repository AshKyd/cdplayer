<script lang="ts">
  import { Button } from "svelte-akui";

  interface Props {
    /** Whether audio is active (shows Pause) rather than stopped or paused (shows Play). */
    playing: boolean;
    /** Nothing to play: there is no disc. */
    disabled: boolean;
    /** Whether there is a track to go back to or restart. */
    canPrevious: boolean;
    /** Whether a track is queued after the current one. */
    canNext: boolean;
    /** Keeps only the play/pause button interactive; previous and next stay visible but inert. */
    playPauseOnly?: boolean;
    /** Offers the eject button: paused or stopped, with a disc in the drive. */
    canEject?: boolean;
    /** The eject has been asked for and the drive hasn't answered yet. */
    ejecting?: boolean;
    onprevious: () => void;
    onplaypause: () => void;
    onnext: () => void;
    oneject?: () => void;
  }

  let {
    playing,
    disabled,
    canPrevious,
    canNext,
    playPauseOnly = false,
    canEject = false,
    ejecting = false,
    onprevious,
    onplaypause,
    onnext,
    oneject = () => {},
  }: Props = $props();

  const isNextShown = $derived(!disabled && canNext);
</script>

<!-- Unusable buttons fade out but keep their space, so the others don't move. Hidden also drops them from the tab order. -->
<div class="controls" role="group" aria-label="Playback">
  <span class="slot" class:hidden={disabled || !canPrevious} inert={playPauseOnly}>
    <Button
      variant="ghost"
      icon="skip-backward-fill"
      iconPosition="only"
      aria-label="Previous track"
      title="Previous track"
      disabled={disabled || !canPrevious}
      onclick={onprevious}
    />
  </span>
  <span class="slot" class:hidden={disabled}>
    <Button
      variant="accent"
      radius="full"
      size="large"
      icon={playing ? "pause-fill" : "play-fill"}
      iconPosition="only"
      aria-label={playing ? "Pause" : "Play"}
      title={playing ? "Pause" : "Play"}
      {disabled}
      onclick={onplaypause}
    />
  </span>
  <!--
    Eject sits right of Next, or in Next's place when there is no next track, so it is always beside the last
    usable button. It is positioned outside the flow, so Play stays centred whether it shows or not.
  -->
  <span class="next-and-eject">
    <span class="slot" class:hidden={!isNextShown} inert={playPauseOnly}>
      <Button
        variant="ghost"
        icon="skip-forward-fill"
        iconPosition="only"
        aria-label="Next track"
        title="Next track"
        disabled={!isNextShown}
        onclick={onnext}
      />
    </span>
    <span class="slot eject" class:hidden={!canEject} class:beside-next={isNextShown} inert={playPauseOnly}>
      <Button
        variant="ghost"
        icon="eject-fill"
        iconPosition="only"
        aria-label="Eject disc"
        title="Eject disc"
        disabled={!canEject || ejecting}
        onclick={oneject}
      />
    </span>
  </span>
</div>

<style>
  .controls {
    display: flex;
    gap: 0.25rem;
    align-items: center;
  }

  .slot {
    display: inline-flex;
    transition:
      opacity 0.2s,
      visibility 0.2s;
  }

  .next-and-eject {
    position: relative;
    display: inline-flex;
  }

  /* Over Next's (hidden) space by default; one button further right when Next shows. */
  .eject {
    position: absolute;
    inset-block: 0;
    left: 0;
  }

  .eject.beside-next {
    left: calc(100% + 0.25rem);
  }

  /*
   * Bootstrap's eject glyph is a solid shape 12.5 units tall in its 16-unit box, where the skip glyphs are 9, so it
   * looks much bigger. Scaled to roughly the skip glyphs' height, and moved down 0.75 units (4.7%) because the
   * glyph sits above the box's centre.
   */
  .eject :global(.akui-icon svg) {
    transform: translateY(4.7%) scale(0.72);
  }

  .slot.hidden {
    opacity: 0;
    visibility: hidden;
  }

  @media (prefers-reduced-motion: reduce) {
    .slot {
      transition: none;
    }
  }
</style>

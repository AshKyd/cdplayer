<!--
  The volume button's icon: a speaker with up to three sound waves, or a cross when muted.
  Paths are taken apart from bootstrap-icons' `volume-up` and `volume-mute` (MIT), so the speaker is drawn once and
  never moves; only the waves and the cross change beside it.
-->
<script lang="ts">
  import { quadOut } from "svelte/easing";
  import type { TransitionConfig } from "svelte/transition";
  import { volumeWaveOpacity } from "../volumeSteps";

  interface Props {
    /** Output volume, 0 (muted) to 1 (full). */
    volume: number;
  }

  let { volume }: Props = $props();

  /** Sound waves, smallest (nearest the speaker) first. Each one fades in across its own third of the volume range. */
  const WAVE_PATHS = [
    "M10.025 8a4.5 4.5 0 0 1-1.318 3.182L8 10.475A3.5 3.5 0 0 0 9.025 8c0-.966-.392-1.841-1.025-2.475l.707-.707A4.5 4.5 0 0 1 10.025 8",
    "M10.121 12.596A6.48 6.48 0 0 0 12.025 8a6.48 6.48 0 0 0-1.904-4.596l-.707.707A5.48 5.48 0 0 1 11.025 8a5.48 5.48 0 0 1-1.61 3.89z",
    "M11.536 14.01A8.47 8.47 0 0 0 14.026 8a8.47 8.47 0 0 0-2.49-6.01l-.708.707A7.48 7.48 0 0 1 13.025 8c0 2.071-.84 3.946-2.197 5.303z",
  ];

  const SPEAKER_PATH =
    "M7 4a.5.5 0 0 0-.812-.39L3.825 5.5H1.5A.5.5 0 0 0 1 6v4a.5.5 0 0 0 .5.5h2.325l2.363 1.89A.5.5 0 0 0 7 12zM4.312 6.39 6 5.04v5.92L4.312 9.61A.5.5 0 0 0 4 9.5H2v-3h2a.5.5 0 0 0 .312-.11";

  const MUTE_CROSS_PATH =
    "M13.854 5.646a.5.5 0 0 1 0 .708L12.207 8l1.647 1.646a.5.5 0 0 1-.708.708L11.5 8.707l-1.646 1.647a.5.5 0 0 1-.708-.708L10.793 8 9.146 6.354a.5.5 0 1 1 .708-.708L11.5 7.293l1.646-1.647a.5.5 0 0 1 .708 0";

  /**
   * The mute cross grows in from 30% as it fades, and shrinks back as it goes. Slower and gentler than Svelte's
   * `scale`, whose growth was over too quickly to see. A small zoom inside the icon, so it ignores reduced motion.
   */
  const zoomFade = (_node: Element): TransitionConfig => ({
    duration: 250,
    easing: quadOut,
    css: (progress) => `opacity: ${progress}; transform: scale(${0.3 + 0.7 * progress})`,
  });
</script>

<!--
  The viewBox is cropped from bootstrap's 16×16 to the drawing (x 1–14, y 2–14), so the icon fills its box like the
  other control icons do. Its centre is the drawing's centre with all three waves, as bootstrap's `volume-up` was.
-->
<svg class="volume-icon" viewBox="0.85 1.33 13.33 13.33" fill="currentColor" aria-hidden="true">
  <path d={SPEAKER_PATH} />
  <!-- No transition: the opacity follows the volume, so dragging the slider fades the waves in step with it. -->
  {#each WAVE_PATHS as wavePath, index (wavePath)}
    <path d={wavePath} opacity={volumeWaveOpacity(volume, index)} />
  {/each}
  {#if volume <= 0}
    <path class="mute-cross" d={MUTE_CROSS_PATH} transition:zoomFade />
  {/if}
</svg>

<style>
  .volume-icon {
    width: 1em;
    height: 1em;
    flex-shrink: 0;
  }

  /* Scales from the cross's own centre, not the SVG's origin. */
  .mute-cross {
    transform-box: fill-box;
    transform-origin: center;
  }
</style>

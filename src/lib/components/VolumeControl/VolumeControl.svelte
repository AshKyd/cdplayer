<script lang="ts">
  import type { Attachment } from "svelte/attachments";
  import { on } from "svelte/events";
  import { Button, Slider } from "svelte-akui";
  import "../../styles/bareSliderTrack.css";
  import { clampVolume, volumeAfterWheel, volumeIconName, type VolumeWheel } from "./volumeSteps";

  interface Props {
    /** Output volume, 0 (silent) to 1 (full). Scrolling over the button or slider changes it. */
    volume?: number;
  }

  let { volume = $bindable(1) }: Props = $props();

  /** The vertical slider is showing, or opening. */
  let open = $state(false);
  /** The slider is playing its close animation; it stays mounted until that ends. */
  let closing = $state(false);

  const show = () => {
    open = true;
    closing = false;
  };

  const close = () => {
    if (!open) return;
    open = false;
    closing = true;
  };

  const percent = $derived(Math.round(volume * 100));

  /** The button and popover together; a press inside it doesn't close the popover. */
  let control: HTMLElement | undefined;

  // ── Scroll to change ───────────────────────────────────────────────────────
  // Svelte adds `onwheel` as a passive listener, which can't stop the page scrolling, so it is added here.

  const scrollToChangeVolume: Attachment<HTMLElement> = (element) => {
    control = element;
    return on(
      element,
      "wheel",
      (event) => {
        event.preventDefault();
        volume = volumeAfterWheel(volume, event as WheelEvent & VolumeWheel);
      },
      { passive: false },
    );
  };

  // ── Open and close ─────────────────────────────────────────────────────────
  // Opening moves focus to the slider so the arrow keys work. It closes on Escape, a press anywhere else,
  // focus moving out of the control (Tab), or the window losing focus. The window listeners use the capture
  // phase, so a component that stops propagation (the track table, a drag region) can't keep it open.

  const isOutside = (target: EventTarget | null) => !(target instanceof Node && control?.contains(target));

  /** Runs while the popover is mounted (including its close animation, when `close()` does nothing more). */
  const focusAndWatchForClose: Attachment<HTMLElement> = (popover) => {
    popover.querySelector("input")?.focus();
    const stops = [
      on(window, "pointerdown", (event) => isOutside(event.target) && close(), { capture: true }),
      on(
        window,
        "keydown",
        (event) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          close();
          control?.querySelector("button")?.focus();
        },
        { capture: true },
      ),
      on(window, "blur", close),
      // `relatedTarget` is null for a click on bare page or a window switch; those are caught above.
      on(control ?? popover, "focusout", (event) => event.relatedTarget && isOutside(event.relatedTarget) && close()),
    ];
    return () => stops.forEach((stop) => stop());
  };
</script>

<div class="volume" {@attach scrollToChangeVolume}>
  <Button
    variant="ghost"
    icon={volumeIconName(volume)}
    iconPosition="only"
    aria-label="Volume {percent}%"
    aria-expanded={open}
    onclick={() => (open ? close() : show())}
  />
  {#if open || closing}
    <!-- The close animation ends by unmounting it. Bubbled animations from inside (the slider) are ignored. -->
    <div
      class="popover"
      class:closing
      {@attach focusAndWatchForClose}
      onanimationend={(event) => {
        if (event.target === event.currentTarget && closing) closing = false;
      }}
    >
      <!--
        akui's slider is horizontal only, so it is turned on its side. Pointer and keyboard input follow the rotation.
        Styled like the seek bar: unfilled (an empty track showing only its glow) with a rectangular scrubber.
      -->
      <div class="rotated bare-slider-track">
        <Slider
          min={0}
          max={100}
          step={1}
          value={percent}
          colour="none"
          afterColour="none"
          thumbShape="rect"
          label="Volume"
          valueText="{percent}%"
          oninput={(event) => (volume = clampVolume(Number(event.currentTarget.value) / 100))}
        />
      </div>
    </div>
  {/if}
</div>

<style>
  .volume {
    position: relative;
    display: flex;
  }

  /*
   * The volume icons are drawn small in their box (the speaker is 9 of 16 units tall, the gear fills all 16), so they
   * read smaller than their neighbours. One scale for all three keeps the speaker the same size as the volume changes.
   */
  .volume > :global(.akui-btn .akui-icon) {
    scale: 1.2;
  }

  /*
   * `volume-up` and `volume-mute` draw the speaker at x 1–7 of 16, but `volume-down` centres itself and draws it at
   * 3–9. Moving it 2 units left keeps the speaker still as the volume changes; only the waves or cross change beside it.
   */
  .volume > :global(.akui-btn .bi-volume-down) {
    translate: -12.5% 0;
  }

  /* Opens upwards: the controls sit on the bottom edge of the window. */
  .popover {
    --slider-length: 7rem;
    position: absolute;
    bottom: calc(100% + 0.5rem);
    left: 50%;
    z-index: 10;
    width: 2.5rem;
    padding-block: 0.75rem;
    translate: -50% 0;
    /* Light mode is nearly opaque, so the darkened track keeps its contrast against what's behind. */
    background: color-mix(in srgb, var(--akui-bg) 92%, transparent);
    /* Blurs what shows through, so the slider stays legible over the visualiser. */
    backdrop-filter: blur(24px);
    border: 1px solid color-mix(in srgb, var(--akui-fg) 10%, transparent);
    border-radius: var(--akui-radius-m);
    /* A one-pixel lift only: a soft spread looked heavy next to the flat controls. */
    box-shadow: 0 1px 1px rgb(0 0 0 / 0.12);
    /* Grows out of the button below, and shrinks back into it. */
    transform-origin: bottom center;
    animation: volume-popover-open 0.15s ease-out both;
  }

  /* Dark mode lets more of the visualiser through; the accent-tinted track still shows on it. */
  :global([data-theme="dark"]) .popover {
    background: color-mix(in srgb, var(--akui-bg) 70%, transparent);
  }

  .popover.closing {
    animation: volume-popover-close 0.12s ease-in both;
    pointer-events: none;
  }

  @keyframes volume-popover-open {
    from {
      opacity: 0;
      scale: 0.85;
    }
  }

  @keyframes volume-popover-close {
    to {
      opacity: 0;
      scale: 0.85;
    }
  }

  /* Reduced motion keeps the fade and drops the zoom. akui's own switch sets `data-reduced-motion`. */
  @keyframes volume-popover-fade-in {
    from {
      opacity: 0;
    }
  }

  @keyframes volume-popover-fade-out {
    to {
      opacity: 0;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .popover {
      animation-name: volume-popover-fade-in;
    }

    .popover.closing {
      animation-name: volume-popover-fade-out;
    }
  }

  :global(html[data-reduced-motion="true"]) .popover {
    animation-name: volume-popover-fade-in;
  }

  :global(html[data-reduced-motion="true"]) .popover.closing {
    animation-name: volume-popover-fade-out;
  }

  /* Holds the slider's length as height, so the rotated slider has room. */
  .rotated {
    position: relative;
    width: 100%;
    height: var(--slider-length);
  }

  .rotated > :global(.akui-slider) {
    position: absolute;
    top: 50%;
    left: 50%;
    width: var(--slider-length);
    transform: translate(-50%, -50%) rotate(-90deg);
  }
</style>

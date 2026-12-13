<script lang="ts">
  import type { Attachment } from "svelte/attachments";
  import { trackSnapOverlay } from "../../window/snapOverlay";
  import type { WindowControlsApi } from "../../window/windowControls";

  interface Props {
    /** Minimises, maximises and closes the window. `tauriWindowControls()` in the app; a fake in stories. */
    api: WindowControlsApi;
    /** Puts the native Snap Layouts overlay over the maximise button (Windows 11). */
    snapLayouts?: boolean;
  }

  let { api, snapLayouts = true }: Props = $props();

  let maximized = $state(false);
  /** Windows dims the caption buttons of a window that isn't in front. */
  let focused = $state(document.hasFocus());
  /** Hover and press on the maximise button as the overlay reports them; it swallows the pointer, so CSS can't see them. */
  let overlayHover = $state(false);
  let overlayPressed = $state(false);

  $effect(() => {
    const stop = api.watchMaximized((value) => (maximized = value)).catch((error) => {
      console.error(JSON.stringify({ message: "Could not watch maximized", error: String(error) }));
      return () => {};
    });
    return () => void stop.then((unwatch) => unwatch());
  });

  const snapOverlay: Attachment<HTMLElement> = (element) => {
    if (!snapLayouts) return;
    const stop = trackSnapOverlay(element, {
      bridge: api.snapOverlay,
      handlers: {
        enter: () => (overlayHover = true),
        leave: () => {
          overlayHover = false;
          overlayPressed = false;
        },
        press: () => (overlayPressed = true),
        click: () => {
          overlayPressed = false;
          void api.toggleMaximize();
        },
      },
    });
    return () => {
      stop();
      overlayHover = false;
      overlayPressed = false;
    };
  };
</script>

<svelte:window onfocus={() => (focused = true)} onblur={() => (focused = false)} />

<!--
  Windows 11 caption buttons, 46 × 32. Not tab stops, like the native ones; Alt+F4 and Win+arrows still work.
  The glyphs are SVG rather than Segoe Fluent Icons so stories look the same on every platform.
-->
<div class={["window-controls", !focused && "inactive"]}>
  <button type="button" tabindex="-1" aria-label="Minimise" title="Minimise" onclick={() => void api.minimize()}>
    <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M0 5.5h10" /></svg>
  </button>
  <button
    type="button"
    tabindex="-1"
    aria-label={maximized ? "Restore" : "Maximise"}
    title={maximized ? "Restore" : "Maximise"}
    class={[overlayHover && "hover", overlayPressed && "pressed"]}
    onclick={() => void api.toggleMaximize()}
    {@attach snapOverlay}
  >
    {#if maximized}
      <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 2.5V.5h7v7h-2M.5 2.5h7v7h-7z" /></svg>
    {:else}
      <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M.5.5h9v9h-9z" /></svg>
    {/if}
  </button>
  <button type="button" tabindex="-1" aria-label="Close" title="Close" class="close" onclick={() => void api.close()}>
    <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M.5.5l9 9M9.5.5l-9 9" /></svg>
  </button>
</div>

<style>
  .window-controls {
    /* The glyph colour. Set `--window-controls-fg` when the buttons sit over something other than the theme's background. */
    --fg: var(--window-controls-fg, var(--akui-fg));
    display: flex;
    height: 32px;
  }

  button {
    display: grid;
    place-items: center;
    width: 46px;
    height: 100%;
    padding: 0;
    border: none;
    border-radius: 0;
    background: transparent;
    color: var(--fg);
    /* Windows' caption buttons react straight away, with no fade in. */
    transition: background-color 0.1s ease-out;
  }

  svg {
    width: 10px;
    height: 10px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1px;
    /* Keeps the 1px lines crisp at 100% and 150% scaling. */
    shape-rendering: crispEdges;
    vector-effect: non-scaling-stroke;
  }

  button:hover,
  button.hover {
    background: color-mix(in srgb, var(--fg) 9%, transparent);
  }

  button:active,
  button.pressed {
    background: color-mix(in srgb, var(--fg) 6%, transparent);
    color: color-mix(in srgb, var(--fg) 70%, transparent);
  }

  /* Windows' own close red, with a white glyph, whatever the theme. */
  button.close:hover {
    background: #c42b1c;
    color: #fff;
  }

  button.close:active {
    background: color-mix(in srgb, #c42b1c 90%, transparent);
    color: color-mix(in srgb, #fff 70%, transparent);
  }

  .inactive button:not(:hover, .hover) {
    color: color-mix(in srgb, var(--fg) 45%, transparent);
  }
</style>

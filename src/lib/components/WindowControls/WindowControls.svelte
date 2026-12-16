<script lang="ts">
  import type { Attachment } from "svelte/attachments";
  import { trackSnapOverlay } from "../../window/snapOverlay";
  import type { WindowControlsApi } from "../../window/windowControlsTypes";

  interface Props {
    /** Which OS style to draw. Defaults to `"windows"` (the app uses native traffic lights on macOS). */
    platform?: "windows" | "mac";
    /** Minimises, maximises and closes the window. Omit for a decorative preview (e.g. website embeds). */
    api?: WindowControlsApi;
    /** Puts the native Snap Layouts overlay over the maximise button (Windows 11). */
    snapLayouts?: boolean;
  }

  let { platform = "windows", api, snapLayouts = true }: Props = $props();

  let maximized = $state(false);
  /** Real desktop windows dim their controls when unfocused; decorative previews stay active. */
  let focused = $state(typeof document === "undefined" ? true : document.hasFocus());
  /** Hover and press on the maximise button as the overlay reports them; it swallows the pointer, so CSS can't see them. */
  let overlayHover = $state(false);
  let overlayPressed = $state(false);

  const inactive = $derived(Boolean(api) && !focused);

  $effect(() => {
    if (!api) return;
    const stop = api.watchMaximized((value) => (maximized = value)).catch((error) => {
      console.error(JSON.stringify({ message: "Could not watch maximized", error: String(error) }));
      return () => {};
    });
    return () => void stop.then((unwatch) => unwatch());
  });

  const snapOverlay: Attachment<HTMLElement> = (element) => {
    if (!api || platform !== "windows" || !snapLayouts) return;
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

{#if platform === "mac"}
  <!-- macOS traffic lights (close, minimise, zoom). Interactive when `api` is provided, decorative otherwise. -->
  <div
    class={["mac-controls", inactive && "inactive", !api && "decorative"]}
    aria-hidden={!api ? true : undefined}
  >
    {#if api}
      <button type="button" tabindex="-1" class="traffic-light close" aria-label="Close" title="Close" onclick={() => void api.close()}>
        <svg viewBox="0 0 8 8" aria-hidden="true"><path d="M1.75 1.75l4.5 4.5M6.25 1.75l-4.5 4.5" /></svg>
      </button>
      <button type="button" tabindex="-1" class="traffic-light minimise" aria-label="Minimise" title="Minimise" onclick={() => void api.minimize()}>
        <svg viewBox="0 0 8 8" aria-hidden="true"><path d="M1.5 4h5" /></svg>
      </button>
      <button type="button" tabindex="-1" class="traffic-light zoom" aria-label={maximized ? "Restore" : "Zoom"} title={maximized ? "Restore" : "Zoom"} onclick={() => void api.toggleMaximize()}>
        <svg viewBox="0 0 8 8" aria-hidden="true"><path d="M2 5.5V2.5h3M6 2.5v3H3" /></svg>
      </button>
    {:else}
      <span class="traffic-light close"></span>
      <span class="traffic-light minimise"></span>
      <span class="traffic-light zoom"></span>
    {/if}
  </div>
{:else}
  <!--
    Windows 11 caption buttons, 46 × 32. Not tab stops, like the native ones; Alt+F4 and Win+arrows still work.
    The glyphs are SVG rather than Segoe Fluent Icons so stories and embeds look the same on every platform.
  -->
  <div
    class={["window-controls", inactive && "inactive", !api && "decorative"]}
    aria-hidden={!api ? true : undefined}
  >
    {#if api}
      <button type="button" tabindex="-1" class="win-btn" aria-label="Minimise" title="Minimise" onclick={() => void api.minimize()}>
        <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M0 5.5h10" /></svg>
      </button>
      <button
        type="button"
        tabindex="-1"
        aria-label={maximized ? "Restore" : "Maximise"}
        title={maximized ? "Restore" : "Maximise"}
        class={["win-btn", overlayHover && "hover", overlayPressed && "pressed"]}
        onclick={() => void api.toggleMaximize()}
        {@attach snapOverlay}
      >
        {#if maximized}
          <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 2.5V.5h7v7h-2M.5 2.5h7v7h-7z" /></svg>
        {:else}
          <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M.5.5h9v9h-9z" /></svg>
        {/if}
      </button>
      <button type="button" tabindex="-1" aria-label="Close" title="Close" class="win-btn close" onclick={() => void api.close()}>
        <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M.5.5l9 9M9.5.5l-9 9" /></svg>
      </button>
    {:else}
      <span class="win-btn">
        <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M0 5.5h10" /></svg>
      </span>
      <span class="win-btn">
        <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M.5.5h9v9h-9z" /></svg>
      </span>
      <span class="win-btn close">
        <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M.5.5l9 9M9.5.5l-9 9" /></svg>
      </span>
    {/if}
  </div>
{/if}

<style>
  .decorative {
    pointer-events: none;
  }

  /* ---- macOS traffic lights ---- */

  .mac-controls {
    display: flex;
    align-items: center;
    gap: 0.45rem;
  }

  .traffic-light {
    display: grid;
    place-items: center;
    width: 0.72rem;
    height: 0.72rem;
    padding: 0;
    border: none;
    border-radius: 50%;
    box-shadow: inset 0 0 0 0.5px rgb(0 0 0 / 0.25);
    transition: background-color 0.1s ease-out;
  }

  .traffic-light.close {
    background: #ff5f57;
    color: #4d0000;
  }

  .traffic-light.minimise {
    background: #febc2e;
    color: #995700;
  }

  .traffic-light.zoom {
    background: #28c840;
    color: #006500;
  }

  .traffic-light svg {
    width: 0.45rem;
    height: 0.45rem;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.4px;
    stroke-linecap: round;
    stroke-linejoin: round;
    opacity: 0;
    transition: opacity 0.08s ease-out;
  }

  .mac-controls:not(.decorative):hover .traffic-light svg {
    opacity: 0.8;
  }

  .mac-controls.inactive:not(:hover) .traffic-light {
    background: color-mix(in srgb, var(--window-controls-fg, var(--akui-fg)) 28%, transparent);
    box-shadow: inset 0 0 0 0.5px color-mix(in srgb, var(--window-controls-fg, var(--akui-fg)) 18%, transparent);
  }

  /* ---- Windows 11 caption buttons ---- */

  .window-controls {
    /* The glyph colour. Set `--window-controls-fg` when the buttons sit over something other than the theme's background. */
    --fg: var(--window-controls-fg, var(--akui-fg));
    display: flex;
    height: 32px;
  }

  .win-btn {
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

  .win-btn svg {
    width: 10px;
    height: 10px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1px;
    /* Keeps the 1px lines crisp at 100% and 150% scaling. */
    shape-rendering: crispEdges;
    vector-effect: non-scaling-stroke;
  }

  button.win-btn:hover,
  button.win-btn.hover {
    background: color-mix(in srgb, var(--fg) 9%, transparent);
  }

  button.win-btn:active,
  button.win-btn.pressed {
    background: color-mix(in srgb, var(--fg) 6%, transparent);
    color: color-mix(in srgb, var(--fg) 70%, transparent);
  }

  /* Windows' own close red, with a white glyph, whatever the theme. */
  button.win-btn.close:hover {
    background: #c42b1c;
    color: #fff;
  }

  button.win-btn.close:active {
    background: color-mix(in srgb, #c42b1c 90%, transparent);
    color: color-mix(in srgb, #fff 70%, transparent);
  }

  .window-controls.inactive button.win-btn:not(:hover, .hover) {
    color: color-mix(in srgb, var(--fg) 45%, transparent);
  }
</style>

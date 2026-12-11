<script lang="ts">
  import { NotificationArea } from "svelte-akui";
  import type { Notifications } from "$lib/notifications/notifications.svelte";
  import { fadeOut } from "./fadeOut";

  interface Props {
    /** The toasts to show. Removed from here only after their fade out ends. */
    notifications: Notifications;
    /** Accessible name for the region landmark. */
    label: string;
    /** A window corner, or `inline` to sit in the page where it is placed. */
    position: "bottom-right" | "bottom-left" | "top-right" | "top-left" | "inline";
  }

  let { notifications, label, position }: Props = $props();

  /** Holds akui's `NotificationArea`, so a toast's card is looked up in this area only: two areas can share ids. */
  let wrapper = $state<HTMLElement>();

  /** Toasts already fading out. A second dismiss (× during a timeout, say) must not start another fade. */
  const leaving = new Set<string>();

  // ── Fade out, then remove ──
  // akui removes a card from the DOM as soon as it leaves `items`, so the fade runs first.
  const dismissAfterFade = (id: string) => {
    if (leaving.has(id)) return;
    leaving.add(id);
    const card = wrapper?.querySelector(`[data-notification-id="${CSS.escape(id)}"]`);
    void fadeOut(card).then(() => {
      leaving.delete(id);
      notifications.dismiss(id);
    });
  };
</script>

<div class="fading-notifications" bind:this={wrapper}>
  <NotificationArea items={notifications.items} onDismiss={dismissAfterFade} {position} {label} />
</div>

<style>
  /* No box of its own: the area inside is fixed to a corner, or laid out by the parent when inline. */
  .fading-notifications {
    display: contents;
  }

  /* Fade in. Opacity only, so it stays on with reduced motion. Length matches NOTIFICATION_FADE_MS. */
  .fading-notifications :global(.akui-notification) {
    animation: notification-fade-in 200ms ease-out;
  }

  /* ── × matches the action button ──
     akui draws the × as a 24px square with a glass highlight along its top on hover and focus, and the action
     ("Download") as a 28px ghost `Button` with neither. Side by side the × looks lower and out of place, so it
     takes the ghost `Button`'s size, hover tint and press instead. */
  .fading-notifications :global(.akui-infobox-trailing) {
    height: 1.75rem;
  }

  .fading-notifications :global(.akui-infobox-close) {
    width: 1.75rem;
    height: 1.75rem;
    border: none;
    box-shadow: none;
  }

  .fading-notifications :global(.akui-infobox-close:hover),
  .fading-notifications :global(.akui-infobox-close:focus-visible) {
    background: var(--akui-bg-hover);
    box-shadow: none;
  }

  .fading-notifications :global(.akui-infobox-close:focus-visible) {
    outline: 3px solid var(--akui-bg-accent);
    outline-offset: 2px;
  }

  .fading-notifications :global(.akui-infobox-close:active) {
    background: var(--akui-bg-hover);
    box-shadow: none;
    transform: translateY(1px);
  }

  @keyframes notification-fade-in {
    from {
      opacity: 0;
    }
  }
</style>

/** How long a toast takes to fade in or out. Matches the fade-in in `FadingNotificationArea.svelte`. */
export const NOTIFICATION_FADE_MS = 200;

/**
 * Fades an element to transparent. Resolves once the fade ends, or straight away when there is no element.
 * A cancelled fade (the element was removed first) counts as finished, since the toast is gone either way.
 */
export const fadeOut = (element: Element | null | undefined, durationMs = NOTIFICATION_FADE_MS): Promise<void> => {
  if (!element) return Promise.resolve();
  return element
    .animate([{ opacity: 1 }, { opacity: 0 }], { duration: durationMs, easing: "ease-in", fill: "forwards" })
    .finished.then(
      () => undefined,
      () => undefined,
    );
};

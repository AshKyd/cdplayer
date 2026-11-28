import type { NotificationItem } from "svelte-akui";

/** Something worth telling the user about, which doesn't stop the app. */
export interface Problem {
  variant: "error" | "warning";
  title: string;
  message: string;
  /** Toasts of one kind. While one with this key is showing, more with the same key are dropped. */
  key?: string;
}

/** Any toast: a `Problem`, or news such as an update, optionally with one action button. */
export interface Notice {
  variant: "error" | "warning" | "info";
  /** Bold heading. Leave it out for a one-line toast. */
  title?: string;
  message: string;
  actionLabel?: string;
  /** Runs when the action button is pressed. The toast closes once it resolves. */
  onAction?: () => void | Promise<void>;
  /** Runs once when the toast is removed: ×, Escape, the action button, or timing out (akui reports them all the same way). */
  onDismiss?: () => void;
  /** Toasts of one kind. While one with this key is showing, more with the same key are dropped. */
  key?: string;
}

/** How long a toast stays: long enough to read, short enough not to pile up. */
const TOAST_SECONDS = 10;

/** A list of toasts for one `NotificationArea`, oldest first. */
export class Notifications {
  items = $state<NotificationItem[]>([]);
  #counter = 0;
  /** `onDismiss` callbacks by toast id. Kept out of `items`, which is passed to akui as is. */
  #dismissHandlers = new Map<string, () => void>();
  /** `key`s by toast id, for the toasts that have one. */
  #keys = new Map<string, string>();

  /**
   * Adds a toast. One with a `key` that is already showing is dropped: an unreadable disc fails every file left
   * in the playlist in quick succession, and one toast says it as well as a stack of them.
   */
  notify({ variant, title, message, actionLabel, onAction, onDismiss, key }: Notice): void {
    if (key !== undefined && [...this.#keys.values()].includes(key)) return;

    const id = `notification-${++this.#counter}`;
    if (onDismiss) this.#dismissHandlers.set(id, onDismiss);
    if (key !== undefined) this.#keys.set(id, key);
    this.items.push({
      id,
      variant,
      title,
      message,
      actionLabel,
      onAction,
      dismissible: true,
      timeout: TOAST_SECONDS * 1000,
    });
  }

  dismiss(id: string): void {
    this.items = this.items.filter((item) => item.id !== id);
    const onDismiss = this.#dismissHandlers.get(id);
    this.#dismissHandlers.delete(id);
    this.#keys.delete(id);
    onDismiss?.();
  }
}

/** Problems, shown bottom right. */
export const notifications = new Notifications();

/** The "Update available" toast, shown top right, away from the problem toasts. */
export const updateNotifications = new Notifications();

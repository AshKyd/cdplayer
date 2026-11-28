import type { Notice } from "$lib/notifications/notifications.svelte";
import { checkForUpdate } from "./checkForUpdate";

interface Options {
  /** `settings.checkForUpdatesOnLaunch`. When false, nothing is fetched. */
  enabled: boolean;
  currentVersion: string;
  /** `settings.dismissedUpdateVersion`: a release whose toast has already been shown and closed. */
  dismissedVersion: string;
  /** Saves a closed toast's version, e.g. into `settings.dismissedUpdateVersion`. */
  rememberDismissedVersion: (version: string) => void;
  /** Shows the toast, e.g. `updateNotifications.notify`. */
  notify: (notice: Notice) => void;
  /** Opens the release page in the system browser, e.g. the opener plugin's `openUrl`. */
  openReleasePage: (url: string) => void | Promise<void>;
  /** Tests pass a fake. */
  check?: typeof checkForUpdate;
}

interface UpdateNoticeOptions {
  onDownload: () => void | Promise<void>;
  onDismiss?: () => void;
}

/**
 * The "New version available" toast: one line, a "Download" button and the ×. The version number is left out
 * on purpose to keep it short; `latestVersion` is only used to remember the dismissal.
 * Shared by the launch check and the dev preview so they look the same.
 */
export const updateNotice = ({ onDownload, onDismiss }: UpdateNoticeOptions): Notice => ({
  variant: "info",
  message: "New version available",
  actionLabel: "Download",
  onAction: onDownload,
  onDismiss,
});

/**
 * The launch-time check. Only a found update is shown: being up to date is the normal case, and a failed
 * check (offline, rate limited) isn't worth interrupting playback for, so both are only logged.
 *
 * The toast times out like any other. However it closes (×, "Download" or the timeout), that version is
 * remembered and never shown on launch again; a newer release shows a fresh toast. akui reports a timeout
 * the same way as the ×, so "seen once" is the rule rather than "closed by hand".
 */
export const notifyUpdateOnLaunch = async ({
  enabled,
  currentVersion,
  dismissedVersion,
  rememberDismissedVersion,
  notify,
  openReleasePage,
  check = checkForUpdate,
}: Options): Promise<void> => {
  if (!enabled) return;
  const result = await check({ currentVersion });

  if (result.status === "error") {
    console.warn(JSON.stringify({ message: "Update check failed", error: result.error }));
    return;
  }
  if (result.status !== "update-available") return;
  if (result.latestVersion === dismissedVersion) return;

  notify(
    updateNotice({
      onDownload: () => openReleasePage(result.releaseUrl),
      onDismiss: () => rememberDismissedVersion(result.latestVersion),
    }),
  );
};

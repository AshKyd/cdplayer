<script lang="ts">
  import { onMount } from "svelte";
  import FadingNotificationArea from "$lib/components/FadingNotificationArea/FadingNotificationArea.svelte";
  import { Notifications } from "$lib/notifications/notifications.svelte";
  import type { checkForUpdate } from "$lib/updates/checkForUpdate";
  import { notifyUpdateOnLaunch } from "$lib/updates/notifyUpdateOnLaunch";

  interface Props {
    /** `settings.checkForUpdatesOnLaunch`. When false, nothing is fetched. */
    enabled: boolean;
    /** The running app's version, e.g. `APP_VERSION`. */
    currentVersion: string;
    /** `settings.dismissedUpdateVersion`: a release whose toast has already been shown and closed. */
    dismissedVersion: string;
    /** Saves a closed toast's version, e.g. into `settings.dismissedUpdateVersion`. */
    rememberDismissedVersion: (version: string) => void;
    /** Opens the release page in the system browser, e.g. the opener plugin's `openUrl`. */
    openReleasePage: (url: string) => void | Promise<void>;
    /** Stories and tests pass a fake, so no request reaches GitHub. */
    check?: typeof checkForUpdate;
  }

  let { enabled, currentVersion, dismissedVersion, rememberDismissedVersion, openReleasePage, check }: Props = $props();

  /** Its own list, top right, so the update toast never stacks with the problem toasts bottom right. */
  const updateNotifications = new Notifications();

  // ── Launch check ──
  // Runs once per mount. The props are read here only, so changing a setting later doesn't check again.
  onMount(() => {
    void notifyUpdateOnLaunch({
      enabled,
      currentVersion,
      dismissedVersion,
      rememberDismissedVersion,
      notify: (notice) => updateNotifications.notify(notice),
      openReleasePage,
      check,
    });
  });
</script>

<FadingNotificationArea notifications={updateNotifications} position="top-right" label="Updates" />

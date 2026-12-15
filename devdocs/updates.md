# Updates

> **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).

Checks GitHub for a newer release than the running version. It only tells the user; it doesn't download or install anything. No Rust.

## Files

- `src/lib/updates/checkForUpdate.ts`: `checkForUpdate()`, `parseVersion()`, `compareVersions()`, `isNewerVersion()`, `RELEASES_REPOSITORY`, `DOWNLOAD_PAGE_URL`.
- `src/lib/updates/UpdateCheck.svelte.ts`: `UpdateCheck`, the reactive state (`result`, `isChecking`, `run()`) used by the component. Each run takes at least 1.2 s (`MINIMUM_CHECK_MS`) so the "Check now" spinner doesn't just flicker.
- `src/lib/updates/notifyUpdateOnLaunch.ts`: the launch check, `notifyUpdateOnLaunch()`, and the toast's content, `updateNotice()`.
- `src/lib/components/UpdateNotification/UpdateNotification.svelte`: runs the launch check on mount and shows its toast in its own `FadingNotificationArea`, top right. Rendered by `src/routes/+page.svelte`.
- `src/lib/components/UpdateNotification/UpdateNotification.stories.svelte`: the toast over `PlayerView`, using a fake `check`.
- `src/lib/components/UpdateSettings/UpdateSettings.svelte`: the status line, "Check now" / "Download" button, and the "Check for updates on launch" checkbox. Shown in the "About" section.

## API

- `checkForUpdate({ currentVersion, repository, fetcher })`: resolves to `{ status: "update-available", latestVersion, releaseUrl, releaseName }`, `{ status: "up-to-date", latestVersion }` or `{ status: "error", error }`. Never throws.
- `notifyUpdateOnLaunch({ enabled, currentVersion, dismissedVersion, rememberDismissedVersion, notify, openReleasePage, check })`: does nothing when `enabled` is false.
- `<UpdateNotification enabled currentVersion dismissedVersion rememberDismissedVersion openReleasePage check? />`: passes its props to `notifyUpdateOnLaunch` once, on mount. Changing them later doesn't check again.

## Behaviour

- Fetches `https://api.github.com/repos/AshKyd/cdplayer/releases/latest` with the webview's `fetch`. GitHub's API allows any origin, and the app sets no CSP, so no Tauri permission or HTTP plugin is needed.
- `/releases/latest` skips drafts and pre-releases. A 404 (no releases yet) counts as up to date.
- Tags are read loosely (`1.2.3`, `v1.2.3`, `app-v1.2.3`, `1.2.3-beta.1`). Numbers are compared as numbers; a pre-release is older than its release.
- `currentVersion` is `APP_VERSION` (the `package.json` version).
- Opening "About" always checks, and always shows the result.
- Text shown to the user doesn't mention GitHub.
- The launch check runs only in the main window, when `checkForUpdatesOnLaunch` is on (the default). It shows a one-line "New version available" toast (`updateNotice()`, no title or version number) with a "Download" button and ×, top right, in `UpdateNotification`'s own `Notifications` list and `FadingNotificationArea`, which fades it in and out. Up to date and errors are only logged.
- The toast closes after 10 s, from the ×, Escape, or "Download". Any close saves the version to `dismissedUpdateVersion`, and the launch check never shows that version again. A newer release gets a new toast. akui reports a timeout the same way as the ×, so a toast that timed out also counts.
- "Download" opens `DOWNLOAD_PAGE_URL` (`https://cdplayer.app/download`), not the GitHub release page, in the system browser with the opener plugin (`opener:default` allows https URLs).

## Limits

- GitHub allows 60 unauthenticated requests an hour per IP; past that the check reports an error.
- Adding a CSP to `tauri.conf.json` would need `connect-src https://api.github.com`.

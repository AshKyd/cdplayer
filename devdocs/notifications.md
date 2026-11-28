# Notifications

Toasts in the bottom right corner, for problems that shouldn't stop the app. Built on the akui `NotificationArea`.

## Files

- `src/lib/notifications/notifications.svelte.ts`: the `notifications` store and the `Problem` and `Notice` types.
- `src/routes/+page.svelte`: renders `NotificationArea` from `notifications.items`.

## API

- `notifications.notify({ variant, title, message, actionLabel, onAction, onDismiss, key })`: adds a toast. `variant` is `error`, `warning` or `info`. `title` is optional. `actionLabel` and `onAction` are optional and add one button; the toast closes after the action. `onDismiss` runs once when the toast is removed (×, Escape, action, or timeout). `key` is optional: while a toast with that key is showing, new ones with the same key are dropped.
- `notifications.dismiss(id)`: removes one. The `NotificationArea` calls it from the × button and when a toast times out.
- `notifications.items`: the toasts, oldest first (`$state`).

## Behaviour

- Each toast lasts 10 s, which is above akui's 5 s minimum. Every toast has a × button.
- `notifications` (problems) shows bottom right. `updateNotifications` (the update toast) is a second `Notifications` store with its own `NotificationArea`, top right.
- Used by `FilePlayer` (its `onProblem` option): a file that can't be played ("Couldn't play {name}") and a file with damaged audio, once per file. They use the keys `FILE_ERROR_KEY` and `DAMAGED_FILE_KEY`, so only one of each shows at a time: a disc that can't be read fails every file left in the playlist, and that shows one toast, not one per file.
- Used by `notifyUpdateOnLaunch` for "Update available", with a "Download" button ([updates.md](updates.md)).
- CD playback errors still use the page's `InfoBox` banner ("Playback stopped"), since they stop the player.

## Limits

- Only the main window shows them; the settings window is a separate page with its own store.
- Not saved: a toast that times out is gone.

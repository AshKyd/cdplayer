# Notifications

> **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).

Toasts above the controls bar, for problems that shouldn't stop the app. Built on the akui `NotificationArea`.

## Files

- `src/lib/notifications/notifications.svelte.ts`: the `notifications` store and the `Problem` and `Notice` types.
- `src/routes/+page.svelte`: renders a `FadingNotificationArea` for `notifications` in `PlayerView`'s `notices`, and `UpdateNotification` ([updates.md](updates.md)).
- `src/lib/components/FadingNotificationArea/FadingNotificationArea.svelte`: wraps akui's `NotificationArea` so toasts fade in and out (200 ms, opacity only, kept with reduced motion). Takes a `Notifications` store, `position` (a window corner, or `inline`) and `label`.
- `src/lib/components/FadingNotificationArea/fadeOut.ts`: `fadeOut(element)`, the fade out, and `NOTIFICATION_FADE_MS`.

## API

- `notifications.notify({ variant, title, message, actionLabel, onAction, onDismiss, key })`: adds a toast. `variant` is `error`, `warning` or `info`. `title` is optional. `actionLabel` and `onAction` are optional and add one button; the toast closes after the action. `onDismiss` runs once when the toast is removed (×, Escape, action, or timeout). `key` is optional: while a toast with that key is showing, new ones with the same key are dropped.
- `notifications.dismiss(id)`: removes one. The `NotificationArea` calls it from the × button and when a toast times out.
- `notifications.items`: the toasts, oldest first (`$state`).

## Behaviour

- Each toast lasts 10 s, which is above akui's 5 s minimum. Every toast has a × button.
- `notifications` (problems) shows `inline` in `PlayerView`'s `notices` stack, which floats just above the controls bar (and the scrubber), centred over the visualiser and playlist, below the page's `InfoBox` banners. The update toast shows top right, from a second `Notifications` list owned by `UpdateNotification`, with its own `FadingNotificationArea`.
- `FadingNotificationArea` fades a toast in with a CSS animation. akui removes a card as soon as it leaves `items`, so on dismiss it first fades the card out (Web Animations API), then calls `dismiss(id)`. A second dismiss during the fade is ignored.
- Used by `FilePlayer` (its `onProblem` option): a file that can't be played ("Couldn't play {name}") and a file with damaged audio, once per file. They use the keys `FILE_ERROR_KEY` and `DAMAGED_FILE_KEY`, so only one of each shows at a time: a disc that can't be read fails every file left in the playlist, and that shows one toast, not one per file.
- Used by `UpdateNotification` (through `notifyUpdateOnLaunch`) for "Update available", with a "Download" button ([updates.md](updates.md)).
- CD playback errors use an `InfoBox` banner ("Playback stopped") in the same stack. It stays until the next play, or until its × (`CDPlayer.dismissError()`).

## Limits

- Only the main window shows them; the settings window is a separate page with its own store.
- Not saved: a toast that times out is gone.

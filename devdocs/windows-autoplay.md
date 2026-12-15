# Windows AutoPlay

> **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).

> **Status: not implemented.** Nothing on this page exists in the app yet. It is a guide for a future change: what Windows offers, what we would need to add, and what still needs checking. Update this page when the work is done.

## Purpose
When a user inserts an audio CD, Windows shows an AutoPlay prompt ("Choose what to do with audio CDs") or runs the action they chose before. The goal is for "Play audio CD — CD Player" to appear in that list, so choosing it starts our app (or brings it to the front) and plays the disc.

## How Windows AutoPlay works for CDs
- `autorun.inf` is not involved. That file lives on a data disc and is written by whoever made the disc. Audio CDs have no file system, so there is nothing to read.
- Windows looks at the disc's content and raises an **event**. The ones that matter to us:
  - `PlayCDAudioOnArrival`: an audio CD (Red Book).
  - `MusicFilesOnArrival`: a data disc with music files (our MP3 CD support, see [volume-watcher.md](volume-watcher.md)).
  - `MixedContentOnArrival`: a disc with mixed content. Possibly enhanced CDs; to check.
- Apps register **handlers** in the registry and list them under the events they handle. Windows then shows them in the prompt and in Settings → Bluetooth & devices → AutoPlay.
- Apps cannot make themselves the default. The user picks it, and Windows stores the choice per user under `HKCU\...\AutoplayHandlers\EventHandlersDefaultSelection\<event>`. We must not write that key.

On the dev machine (Windows 11, 2026-12-15) the audio CD default is `MSOpenFolder` (open in Explorer), and no Microsoft handler is registered for `PlayCDAudioOnArrival` at all, so there is no built-in player competing for the slot.

## Registration (what the installer would write)
Microsoft documents a handler that launches a program through a ProgID and verb. Shape, with names to be decided:

```text
HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\AutoplayHandlers\Handlers\CDPlayerPlayCDAudio
    Action        = "Play audio CD"
    Provider      = "CD Player"
    DefaultIcon   = "C:\...\cdplayer.exe,0"
    InvokeProgID  = "CDPlayer.AutoPlay"
    InvokeVerb    = "play"

HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\AutoplayHandlers\EventHandlers\PlayCDAudioOnArrival
    CDPlayerPlayCDAudio = ""            (value name is the handler; data empty)

HKLM\SOFTWARE\Classes\CDPlayer.AutoPlay\shell\play\command
    (Default)     = "\"C:\...\cdplayer.exe\" --autoplay \"%1\""
```

- `%1` should be the drive root, e.g. `D:\`. Confirm on real hardware.
- A second handler (e.g. `CDPlayerPlayMusicFiles` under `MusicFilesOnArrival`) would cover MP3 discs the same way.
- The alternative to ProgID/verb is a COM `DropTarget` handler (`IDropTarget`). It needs a COM server in Rust and is not worth it for us.

### Installer
- Tauri's bundle targets are `"all"`, so Windows builds both NSIS and MSI. Both would need the keys:
  - NSIS: `bundle.windows.nsis.installerHooks` with `NSIS_HOOK_POSTINSTALL` / `NSIS_HOOK_PREUNINSTALL` writing and deleting the keys.
  - WiX/MSI: a fragment added through `bundle.windows.wix.fragmentPaths` and `componentRefs`.
- Uninstall must remove every key it added.
- **HKLM vs HKCU:** Microsoft's docs use HKLM, which needs an elevated (per-machine) install. Tauri's NSIS installer defaults to per-user. Whether Windows reads handlers from `HKCU\...\AutoplayHandlers\Handlers` and `EventHandlers` is unverified; test it before choosing. If it does not, the NSIS install mode has to change to per-machine, or AutoPlay is MSI-only.
- No Rust command is needed to register. Registering from the app at runtime is possible but would need admin for HKLM and would leave keys behind on uninstall, so the installer is the right place.

## Launch path (what the app would do)
1. Windows runs `cdplayer.exe --autoplay D:\`.
2. **App already running:** `tauri-plugin-single-instance` already hands the second launch's arguments to the running copy and focuses the window ([single-instance.md](single-instance.md)). It currently only logs them. It would instead emit an event (e.g. `autoplay-disc` with the drive) to the main window.
3. **App not running:** Rust reads the same argument at startup and JS asks for it once with a thin command (e.g. `get_launch_drive`), or Rust emits the event after the window loads.
4. JS decides what to do, following "keep it a JS app": tell `CDPlayer` to check the disc now (`DiscWatcher.checkNow()`) and start playing when the TOC arrives, unless something is already playing (decision to make: interrupt or not).

Rust's part stays thin: parse `--autoplay <drive>`, forward it. No new drive code.

## Logging
- Rust: `[autoplay] launched with drive …` on startup and on a second launch.
- JS: `createLogger("autoplay")` for the event received, the drive, and what was decided (played, ignored because already playing, drive not found).
- Installer actions are not in the debug log; check with `reg query` when debugging.

## Limits and open questions
- `DiscWatcher` only reads the first drive with an audio CD ([disc-watcher.md](disc-watcher.md)). With two drives, the AutoPlay drive may not be the one we play. Passing the drive through to `get_toc` would fix that.
- While the app is open, `DiscWatcher` already notices the disc, and AutoPlay may still show its prompt or open Explorer. A running app can suppress AutoPlay with the `QueryCancelAutoPlay` window message; that needs a window-procedure hook in Rust. Probably not worth it unless users complain.
- AutoPlay can be off system-wide (`DisableAutoplay`) or by policy. Nothing we can do about that, and we shouldn't try.
- The user has to pick our handler once in the prompt or in Settings. We can only point them there (e.g. a line in Settings → About).
- To check on real hardware: the exact `%1` value, USB vs internal drives, the per-user (HKCU) question above, and enhanced/mixed CDs.

## References
- [How to Register a Handler for a Device Event](https://learn.microsoft.com/en-us/windows/win32/shell/how-to-register-a-handler-for-a-device-event)
- [How to Register an Event Handler](https://learn.microsoft.com/en-us/windows/win32/shell/how-to-register-an-event-handler)
- [How to Use AutoPlay Events in Running Applications](https://learn.microsoft.com/en-us/windows/win32/shell/how-to-use-autoplay-events-in-running-applications) (`QueryCancelAutoPlay`)

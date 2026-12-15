# Single instance

> **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).

## Purpose
Only one copy of the app runs. Launching it again, from the Start menu, a shortcut or (later) Windows AutoPlay, brings the open window to the front instead of starting a second player that would fight over the drive.

## Files
- `src-tauri/src/lib.rs`: registers `tauri-plugin-single-instance` and `focus_main_window`.
- `src-tauri/Cargo.toml`: the plugin, desktop targets only.

## Behaviour
- The plugin is registered first on the builder, as the plugin requires.
- When a second copy starts, it hands its arguments and working directory to the running one and exits. The running copy logs them (`[single-instance] second launch`) and unminimises, shows and focuses the `main` window.
- The arguments are logged but not used yet. A future AutoPlay handler would pass the disc's drive here and forward it to JS ([windows-autoplay.md](windows-autoplay.md), not implemented).

## Limits
- Desktop only (`#[cfg(desktop)]`).
- If the main window can't be found or focused, it's logged as a warning and nothing else happens.

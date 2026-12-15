# About

> **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).

The "About" section of the settings window: app icon, name, version, build date, the update check (`UpdateSettings`, see [updates.md](updates.md)), the "Show debug log" button (`DebugLogSettings`, see [debug-log.md](debug-log.md)), and one paragraph crediting the direct dependencies. No Rust.

## Files

- `src/lib/components/AboutSettings/AboutSettings.svelte`: the section.
- `src/lib/about/attributions.ts`: `ATTRIBUTIONS` (package names and copyright holders) and `attributionParagraph()`.
- `src/lib/about/buildInfo.ts`: `APP_NAME`, `APP_VERSION`, `BUILD_DATE`.
- `static/app-icon.png`: the icon shown on the page, a 256 px copy of `src-tauri/icon-sources/default.png` (`sips -Z 256 src-tauri/icon-sources/default.png --out static/app-icon.png`). Re-make it when the icon changes. The bundled app icons are made separately ([app-icons.md](app-icons.md)).

## Behaviour

- `APP_VERSION` is the `package.json` version and `BUILD_DATE` is when the Vite build started, both set by `define` in `vite.config.js`.
- Only direct dependencies are credited (`package.json`, `src-tauri/Cargo.toml`), including `devDependencies` that are bundled into the app (`svelte`, `@sveltejs/kit`). `svelte-akui` is left out. Packages from one project share an entry.
- Holders come from each package's LICENSE file, or the `Cargo.toml` authors where there is no notice. Edit `ATTRIBUTIONS` when a dependency is added or removed.

## Limits

- No licence names or texts are shown.
- `cargo deny check licenses` (in `src-tauri`) is still the check for the whole tree.

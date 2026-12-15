# App icons

> **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).

`npm run icons` builds the bundled icons in `src-tauri/icons` from two source images. Commit the result; builds (including the Docker ones) use the committed files.

## Files

- `src-tauri/icon-sources/default.png`: every platform's icons (Windows `.ico`, Linux and Windows Store `.png`s).
- `src-tauri/icon-sources/macos.png`: the macOS icons, drawn edge to edge (the art fills the whole image).
- `src-tauri/icons/AppIcon.icon`: generated Icon Composer icon for macOS 26+.
- `src-tauri/icons/Assets.car`: `AppIcon.icon` compiled by `actool`.
- `src-tauri/tauri.macos.conf.json`: macOS-only `bundle.icon` list, which adds `Assets.car`. Tauri merges it over `tauri.conf.json` on macOS builds only.
- `scripts/appIcons/appIcons.ts`: the script. `scripts/appIcons/appIconsUtils.ts`: paths, `centreOnTransparentCanvas`, `iconComposerManifest` and `actoolArgs`.

## Behaviour

- Each source runs through `tauri icon` into a temporary folder. Only top-level files are copied to `src-tauri/icons`, so Tauri's `android` and `ios` folders are not added.
- macOS 26+ uses `Assets.car`. The bundler copies it into the app and sets `CFBundleIconName` (`AppIcon`). The system scales the art to fill and crops it to the squircle. The script writes `icon.json` with one image layer, scaled so any source size fills the 1024 pt canvas.
- The script compiles `Assets.car` itself (`xcrun actool`, same flags as the Tauri bundler) and retries up to `actoolAttempts` times. If the `.icon` were listed in `bundle.icon` instead, the bundler would run `actool` during every build, and `actool` sometimes fails at random ("Bad file descriptor"), which stops the build partway.
- Older macOS uses `icon.icns` (`CFBundleIconFile`). It is drawn as-is, so the script centres the art at Apple's grid ratio (824 px body in 1024 px) first. It runs after `default.png`, so its `icon.icns` wins.
- Either source can be missing; the icons it would make are left as they are.

## Checking a build

- `src-tauri/target/<target>/release/bundle/macos/CD Player.app/Contents/Resources` should hold `Assets.car` and `icon.icns`.
- `plutil -p <app>/Contents/Info.plist | grep -i icon` should show `CFBundleIconName => AppIcon`.
- Finder and the Dock cache icons. Open the new `.app` from its build folder, or move it to `/Applications` again, to see a change.

## Limits

- Sources must be square PNGs. Use 1024×1024; smaller ones look soft.
- `npm run icons` needs Xcode 26+ (`xcrun actool --version` 26 or higher) for `Assets.car`. Builds don't need it, since they copy the committed file.
- The `.icon` has no Liquid Glass layers. For those, edit `AppIcon.icon` in Icon Composer, then compile it without regenerating it.
- The About page shows `static/app-icon.png`, a copy of the source made by hand, not these images ([about.md](about.md)).

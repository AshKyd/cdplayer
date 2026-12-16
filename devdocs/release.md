# Release

> **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).

npm scripts that bump the version, build macOS and Windows, gather the bundles and make a draft GitHub release. Step-by-step instructions are in `RELEASING.md`.

## Files

- `scripts/release/release.ts`: the steps `bump`, `check`, `sync-version`, `collect` and `publish`.
- `scripts/release/releaseUtils.ts`: pure helpers (requested version, version sync, asset names, checksums, release notes, preflight checks), tested in `releaseUtils.test.ts`.
- `scripts/shared/runCommand.ts`: `runCommand()`, shared with `notariseMac.ts`.
- `.npmrc`: the release commit message for `npm version`.

## Scripts

- `npm run release:bump -- <version>`: `release.ts bump`, which checks the version with `parseRequestedVersion()` and runs `npm version <version>`. The version must be exact (`1.2.3` or `1.2.3-beta.1`, a leading `v` is dropped) and newer than the current one; `patch`, `minor` and `major` are refused. `npm version`'s `preversion` script runs `release.ts check`, `npm test` and `cargo deny check licenses`. Its `version` script runs `release.ts sync-version` and stages `Cargo.toml` and `Cargo.lock`. npm then commits (`chore: release v<version>`) and tags `v<version>`.
- `npm run release:build`: `build:mac`, `notarise:mac` (upload only), then `build:windows`. The Windows build runs while Apple notarises. Linux (`build:linux`) is run by hand if wanted.
- `npm run release:collect`: `notarise:mac:staple`, then `release.ts collect`. Missing macOS or Windows bundles stop it; missing Linux bundles are reported but don't.
- `npm run release:publish`: `release.ts publish`.

## Behaviour

- The version lives in `package.json`. `tauri.conf.json` has `"version": "../package.json"`, so Tauri reads it from there. `Cargo.toml` and `Cargo.lock` are kept in step by `sync-version`.
- `check` fails on uncommitted changes, a branch other than `main`, or `gh` not logged in.
- `collect` and `publish` fail unless HEAD is the `v<version>` tag, so the bundles match the tag.
- `collect` takes the `.dmg` from `src-tauri/target/universal-apple-darwin/release/bundle/dmg` and the bundles from `build-out/<platform>/<format>/`. Only files with this version in their name are used, because `build-out` keeps older builds.
- Assets are renamed `cdplayer_<version>_<platform><ending>`, for example `cdplayer_0.2.0_linux-arm64.AppImage` or `cdplayer_0.2.0_windows-x64-setup.exe`. Platforms: `macos-universal`, `linux-arm64`, `linux-x64`, `windows-x64`, `windows-arm64`.
- `collect` fails if a platform in `requiredReleasePlatforms` (`macos-universal`, `windows-x64`, `windows-arm64`) is missing (unless `--partial`) or the `.dmg` isn't stapled (`xcrun stapler validate`). It clears `release/v<version>` first.
- Release notes list `feat:` commits under "Features" and `bug:` commits under "Fixes", since the previous `v*` tag. Other types are left out. With no previous tag, the notes say "First release.".
- Every release ends with `releaseNotesFooter`: a horizontal rule (`---`), then a link to https://cdplayer.app/download for the most up to date version. `withDownloadFooter()` adds it at `collect` and again at `publish`, so hand edits to `notes.md` can't drop it. Keep any other text above the rule: the website removes the last horizontal rule and everything after it.
- `publish` pushes `main` and the tag in one atomic push, then runs `gh release create --draft --verify-tag` with the notes and every file in `assets`.
- The release is a draft. It is published by hand on GitHub. `checkForUpdate` ([updates.md](updates.md)) ignores drafts.

## Limits

- Runs on macOS only, like the builds ([docker-build.md](docker-build.md)).
- Windows and Linux bundles are unsigned.
- No auto-update feed (`latest.json`) is made.

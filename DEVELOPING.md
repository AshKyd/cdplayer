# Developing

Running, checking and building the app. For the design, see `devdocs/architecture.md`. Release builds for every platform run from macOS; details are in `devdocs/docker-build.md`.

## Requirements

- macOS with Node 25+ and Rust (via `rustup`; see below).
- Docker, for the Linux and Windows builds only.
- Or, to build Windows natively on a Windows PC: Node 25+, Rust via `rustup` (the default `stable-x86_64-pc-windows-msvc` toolchain), and Visual Studio Build Tools with the "Desktop development with C++" workload. WebView2 ships with Windows 11.
- Dependencies:
  ```bash
  npm ci
  ```

## Rust setup

Use `rustup`, not Homebrew's `rust`. Homebrew's compiler ignores targets added with `rustup`, and the universal macOS build fails with `can't find crate for core`.

1. Remove any Homebrew Rust:
   ```bash
   brew uninstall rust
   ```
2. Install `rustup`:
   ```bash
   curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
   ```
3. Open a new terminal, or load it into the current one:
   ```bash
   . "$HOME/.cargo/env"
   ```
4. Add the macOS targets (needed for the universal build):
   ```bash
   rustup target add aarch64-apple-darwin x86_64-apple-darwin
   ```
5. Check that `rustc` comes from `~/.cargo/bin` and both targets are listed:
   ```bash
   which rustc
   ```
   ```bash
   rustup target list --installed
   ```

## Run the app

Debug build, with the UI hot-reloading from the Vite dev server:

```bash
npm run tauri dev
```

Release build of the Rust side, with the UI still hot-reloading:

```bash
npm run preview:mac
```

- It is `tauri dev --release`. Rust runs at release speed (decoding, feeding the visualiser), so use it to check performance.
- Svelte edits reload in place. Rust changes rebuild and restart the app.
- It does not make a `.app`, so the Dock icon and bundle settings are not the real ones. Use `npm run build:mac` to check those.

`npm run preview` is Vite's web preview only. It has no Tauri, so no drive access.

To test with a real disc on Linux or Windows, use a VM with USB passthrough.

## Checks

- `npm run check`: `svelte-check` types.
- `npm test`: JS tests (vitest) and Rust tests.
- `npm run storybook`: component stories on port 6006.

## App icons

Put the sources in `src-tauri/icon-sources` (1024×1024 PNGs): `default.png` for every platform, `macos.png` for macOS only (art to the edges; macOS crops it to the squircle). `npm run icons` needs Xcode 26+ to compile the macOS 26 icon (`Assets.car`). Then run:

```bash
npm run icons
```

and commit `src-tauri/icons`. See `devdocs/app-icons.md`.

## Build

### Build everything

```bash
npm run build:platforms
```

Runs the builds below in order and stops at the first failure. The macOS build is not notarised.

### Build one platform

- `npm run build:mac`: universal (arm64 + x86_64) macOS bundle, signed, not notarised. Output is in `src-tauri/target/universal-apple-darwin/release/bundle`. See "Notarising a release".
- `npm run docker:linux-arm64`: `.deb`, `.rpm`, `.AppImage` in `build-out/linux-arm64`.
- `npm run docker:linux-x64`: the same in `build-out/linux-x64`. Runs emulated on Apple Silicon, so it is slow.
- `npm run docker:windows`: NSIS `.exe` installers in `build-out/windows-x64` and `build-out/windows-arm64`.
- `npm run build:windows`: on a Windows PC, an x64 NSIS `.exe` installer, built natively without Docker. Output is in `src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis`. The first run lets Tauri download NSIS.

To build only some Windows targets:

```bash
WINDOWS_TARGETS=aarch64-pc-windows-msvc npm run docker:windows
```

### Build notes

- If a Docker build dies with `signal: 9, SIGKILL`, the Docker VM ran out of memory. Give Docker Desktop more RAM (8 GB or more; Settings > Resources). Builds use 2 parallel Cargo jobs by default. Change it with `CARGO_BUILD_JOBS=1 npm run docker:linux-arm64`.
- `build:mac` sets `CI=true` so the `.dmg` step skips its Finder AppleScript styling, which fails on recent macOS (`Finder got an error ... (-10006)`). The `.dmg` has no custom window layout.
- Windows and Linux have no universal package. Each architecture gets its own.
- The first Docker run builds the image and downloads the Windows SDK. This takes several minutes. Later runs reuse cached volumes.
- Windows installers are NSIS only and unsigned. Linux packages are unsigned.

## macOS signing and notarisation

`build:mac` signs the app with `Developer ID Application: Ash Kyd (P5839NX2N5)` (`bundle.macOS.signingIdentity` in `src-tauri/tauri.conf.json`). This cert and its private key must be in your login keychain. Check with:

```bash
security find-identity -v -p codesigning
```

`build:mac` signs but never notarises, so test builds don't wait on Apple. Gatekeeper blocks an un-notarised build that is downloaded onto another Mac. Notarise a release separately (below).

Notarising reads these from `.env`:

- `APPLE_ID`: your Apple Account email.
- `APPLE_PASSWORD`: an app-specific password, not your account password. Make one at account.apple.com > Sign-In and Security > App-Specific Passwords.
- `APPLE_TEAM_ID`: `P5839NX2N5`.

Copy `.env.example` to `.env` and fill these in. `.env` is gitignored.

### Notarising a release

1. Build signed:
   ```bash
   npm run build:mac
   ```
2. Upload the newest `.dmg` (in `src-tauri/target/universal-apple-darwin/release/bundle/dmg`):
   ```bash
   npm run notarise:mac
   ```
   It returns once the upload finishes. The submission id is saved to `notarisation.json` in the same folder.
3. Check Apple's answer. If the status is `Invalid`, it also prints the issues:
   ```bash
   npm run notarise:mac:status
   ```
4. Once the status is `Accepted`, attach the ticket to the `.dmg`:
   ```bash
   npm run notarise:mac:staple
   ```

Notarising the `.dmg` also covers the `.app` inside it. Hand out the stapled `.dmg`, not the `.app`.

To build and notarise in one go, waiting for Apple (can take hours), use `npm run build:mac:notarise` instead. Check its `.app` with:

```bash
spctl -a -vv "src-tauri/target/universal-apple-darwin/release/bundle/macos/CD Player.app"
```

It should print `accepted` and `source=Notarized Developer ID`.

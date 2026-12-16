# Docker build

> **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).

`npm run build:platforms` builds every platform and architecture from macOS. Linux and Windows build in containers; macOS builds on the host.

Step-by-step instructions are in `DEVELOPING.md`.

## Files

- `docker/build/linux.Dockerfile`: Ubuntu 22.04 + Node 25 (from nodejs.org, checked against `SHASUMS256.txt`) + Rust + Tauri's Linux deps, plus CMake and Ninja for the bundled libopus (`opusic-sys`). Removes the gdk-pixbuf TIFF loader (see Limits). Runs as a `node` user it creates.
- `docker/build/windows.Dockerfile`: `node:25-trixie` (Debian 13) + Rust + NSIS, LLVM and `cargo-xwin`, plus CMake and Ninja. Runs as the `node` user.
- `docker/build/build.sh`: runs `npm ci` (only if the lockfile changed), the Tauri build, then copies the bundles to `/out`. Before each build, `clear_build_folders` deletes Tauri's bundle folder (in the target volume) and the build's `build-out` folder, so no old bundles are left behind. For Linux it first runs two checks: `check_glibc_floor` fails the build if the binary needs a glibc newer than `MAX_GLIBC` (default 2.35), read with `objdump -p`; `check_appimage_licences` fails it if an AppImage contains `libjbig`, `libtiff` or the TIFF loader.
- `docker-compose.build.yml`: services `build-linux-arm64` (`cdplayer-build:linux-arm64`), `build-linux-x64` (`cdplayer-build:linux-x64`) and `build-windows` (`cdplayer-build:windows`), each with its Dockerfile and `platform`.
- `scripts/dockerBuild/dockerBuild.ts <service>...`: builds each service's image with buildx (`--platform`, `--file`, `--load`), once per image tag, then runs the services with `docker compose run --rm`. Compose never builds the images itself: without the buildx plugin it uses Docker's classic builder, which always builds for the host, so x64 came out arm64. `pickBuildxCommand()` uses `BUILDX_PATH`, else the `docker buildx` plugin, else Homebrew's `docker-buildx` run on its own. Pure helpers are in `dockerBuildUtils.ts`.
- `scripts/notariseMac/notariseMac.ts`: notarises the macOS `.dmg` in steps (`submit`, `status`, `staple`) without waiting on Apple. Pure helpers are in `notariseMacUtils.ts`. Commands run through `scripts/shared/runCommand.ts`.
- Releases build on these scripts: see [release.md](release.md).

## Scripts

- `npm run build:mac`: one universal (arm64 + x86_64) macOS bundle, on the host, signed but not notarised. Needs `rustup target add aarch64-apple-darwin x86_64-apple-darwin`. Its `prebuild:mac` hook stops it on any OS but macOS (`scripts/shared/requireMacos.ts`), then deletes `src-tauri/target/universal-apple-darwin/release/bundle` (`scripts/shared/clearFolders.ts`) so no old bundles are left behind; `build:mac:notarise` has the same hook. It clears the `APPLE_*` notarisation variables (`env -u`) so Tauri skips notarising even if they are set in the shell.
- `npm run build:mac:notarise`: the same, then Tauri notarises and waits for Apple. Loads `.env` with `node --env-file-if-exists`, then runs the Tauri CLI.
- `npm run notarise:mac`, `notarise:mac:status`, `notarise:mac:staple`: upload the newest `.dmg` without `--wait`, check Apple's result (with the notary log if rejected), then staple. The submission id is kept in `notarisation.json` next to the `.dmg`.
- `npm run build:linux`: `dockerBuild.ts build-linux-arm64 build-linux-x64`: `.deb`, `.rpm`, `.AppImage` in `build-out/linux-arm64` and `build-out/linux-x64`. Run one service with `node scripts/dockerBuild/dockerBuild.ts <service>`.
- `npm run build:windows`: `dockerBuild.ts build-windows`: NSIS `.exe` in `build-out/windows-x64` and `build-out/windows-arm64`. There is no native Windows build script; on a Windows PC run `npm run tauri build` directly.
- `npm run build:platforms`: `build:mac`, `build:linux`, `build:windows`, in that order.
- `WINDOWS_TARGETS=aarch64-pc-windows-msvc npm run build:windows` builds only the listed targets.

## Behaviour

- Only macOS has a universal bundle. Windows and Linux get one package per architecture.
- The project is bind-mounted at `/app`. Each service has its own named volumes for `node_modules`, the Cargo target dir (`/cache/target`) and the Cargo registry, because they hold native binaries. The Windows SDK cache (`xwin`) is also a volume. The host's macOS `node_modules` and `src-tauri/target` are untouched.
- Linux bundles are built natively per architecture, because Tauri links the system webkit2gtk. On Apple Silicon, `linux-x64` runs emulated and is slow.
- Under x64 emulation an AppImage only runs if bytes 8–10 (its `AI\x02` marker) are zero. Tauri zeroes them in linuxdeploy but not in `linuxdeploy-plugin-appimage`, so `linux.Dockerfile` puts a zeroed copy in `~/.cache/tauri`, where Tauri uses it instead of downloading one. `check_appimage_licences` extracts a zeroed copy of the finished AppImage. The shipped AppImage keeps its marker.
- Linux builds on Ubuntu 22.04 for compatibility. A Linux binary needs the glibc it was built against or newer, and 22.04's glibc 2.35 is the oldest with WebKitGTK 4.1. The packages run on Ubuntu 22.04+, Debian 12+ and Fedora 36+. WebKitGTK 4.1, GTK 3 and libsoup 3 keep their sonames, so newer distros work too. The AppImage ships 22.04's WebKitGTK (see [webview-support.md](webview-support.md)).
- The Linux target volumes are named `target_jammy_*` so objects built on the old Debian 13 image are not reused.
- Windows stays on Debian 13: its output doesn't use the container's glibc, and `cargo-xwin` wants a recent clang and lld.
- Windows is cross-compiled with `cargo-xwin` (MSVC targets) in the arm64 container. The first run downloads the Windows SDK.

## Limits

- Windows output is NSIS only (no MSI) and is not signed. `src-tauri/tauri.windows.conf.json` sets `bundle.targets` to `["nsis"]`, so a plain `tauri build` on Windows skips MSI too. `cargo-xwin` cross-compiling is experimental in Tauri.
- On `aarch64-pc-windows-msvc`, `src-tauri/Cargo.toml` turns on `opusic-sys`'s `no-simd`, so libopus is plain C without NEON. Its NEON code does not build there with clang-cl: the CPU detection uses MSVC's `__emit`, and with detection off its CMake never declares the NEON functions.
- The AppImage bundles WebKitGTK, GTK and their dependencies (mostly LGPL; licence files are in `usr/share/doc`). linuxdeploy's gtk plugin copies every gdk-pixbuf loader in the build image, and Tauri gives no way to exclude libraries. The TIFF loader needs libtiff, which needs libjbig (GPL-2.0+), so the Dockerfile deletes the loader. The app shows no TIFF images.
- macOS is signed with the Developer ID Application cert from the keychain (`bundle.macOS.signingIdentity`). It is notarised only by `build:mac:notarise` or the `notarise:mac` steps, never by `build:mac` or `build:platforms`. See `DEVELOPING.md`.
- Builds only. Testing against a real disc needs a VM with USB passthrough.

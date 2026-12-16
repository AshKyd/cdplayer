#!/bin/sh
# Usage: build.sh linux|windows
# Builds the mounted /app project and copies the bundles to /out/<platform>-<arch>.
set -eu

platform="${1:?usage: build.sh linux|windows}"
cd /app

# Reinstall only when the lockfile changed (node_modules lives in a named volume)
[ node_modules/.package-lock.json -nt package-lock.json ] || npm ci --no-audit --no-fund

# Short arch name used in output folders
arch_name() {
  case "$1" in
    x86_64*) echo x64 ;;
    aarch64*) echo arm64 ;;
    *) echo "$1" ;;
  esac
}

# Deletes a build's bundle folder (kept in the target volume) and its build-out folder before it builds,
# so neither holds bundles from an earlier version or a failed run.
clear_build_folders() {
  echo "Clearing $1 and build-out/$2"
  rm -rf "$1" "/out/$2"
}

copy_bundles() {
  mkdir -p "/out/$2"
  cp -R "$1"/. "/out/$2/"
  echo "Bundles copied to build-out/$2"
}

# Fails the build if an AppImage bundles a GPL library. The Dockerfile removes the gdk-pixbuf TIFF loader
# so libtiff and its GPL dependency libjbig are not bundled; this catches them coming back.
check_appimage_licences() {
  for appimage in "$1"/appimage/*.AppImage; do
    extract_dir="$(mktemp -d)"
    # Extract a copy with the AppImage marker zeroed, so it also runs under x64 emulation (see linux.Dockerfile)
    cp "$appimage" "$extract_dir/check.AppImage"
    dd if=/dev/zero of="$extract_dir/check.AppImage" bs=1 count=3 seek=8 conv=notrunc status=none
    (cd "$extract_dir" && ./check.AppImage --appimage-extract >/dev/null)
    gpl_libraries="$(find "$extract_dir/squashfs-root" -name 'libjbig*' -o -name 'libtiff*' -o -name 'libpixbufloader-tiff*')"
    rm -rf "$extract_dir"
    if [ -n "$gpl_libraries" ]; then
      echo "GPL libraries bundled in $appimage:" >&2
      echo "$gpl_libraries" | sed 's#.*/squashfs-root/#  #' >&2
      exit 1
    fi
  done
}

# Fails the build if the binary needs a glibc newer than MAX_GLIBC. A Linux binary won't start on a system with an
# older glibc than it asks for, so this sets the oldest distro we support (2.35: Ubuntu 22.04, Debian 12).
# It reads the binary's version references, which are what the loader checks, including optional symbols.
check_glibc_floor() {
  max_glibc="${MAX_GLIBC:-2.35}"
  needed_glibc="$(objdump -p "$1" | grep -oE 'GLIBC_[0-9]+(\.[0-9]+)+' | sed 's/GLIBC_//' | sort -uV | tail -1)"
  echo "$1 needs glibc $needed_glibc (allowed: $max_glibc)"
  if [ "$(printf '%s\n%s\n' "$needed_glibc" "$max_glibc" | sort -V | tail -1)" != "$max_glibc" ]; then
    echo "$1 needs glibc $needed_glibc, newer than $max_glibc. Build on an older base or drop the dependency." >&2
    exit 1
  fi
}

case "$platform" in
  linux)
    bundle_dir="$CARGO_TARGET_DIR/release/bundle"
    out_name="linux-$(arch_name "$(uname -m)")"
    clear_build_folders "$bundle_dir" "$out_name"
    npm run tauri build -- --bundles deb,rpm,appimage
    check_glibc_floor "$CARGO_TARGET_DIR/release/cdplayer"
    check_appimage_licences "$bundle_dir"
    copy_bundles "$bundle_dir" "$out_name"
    ;;
  windows)
    # Windows has no universal installer, so each target gets its own NSIS .exe
    for target in ${WINDOWS_TARGETS:-x86_64-pc-windows-msvc aarch64-pc-windows-msvc}; do
      bundle_dir="$CARGO_TARGET_DIR/$target/release/bundle"
      out_name="windows-$(arch_name "$target")"
      clear_build_folders "$bundle_dir" "$out_name"
      npm run tauri build -- --runner cargo-xwin --target "$target" --bundles nsis
      copy_bundles "$bundle_dir" "$out_name"
    done
    ;;
  *)
    echo "unknown platform: $platform" >&2
    exit 1
    ;;
esac

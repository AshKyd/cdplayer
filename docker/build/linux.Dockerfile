# Linux build image: builds the .deb, .rpm and AppImage for the architecture it runs on.
# Built by scripts/dockerBuild/dockerBuild.ts with buildx and `--platform`, which picks the architecture.
#
# Ubuntu 22.04 because a Linux binary needs the glibc it was built against or newer. 22.04 has glibc 2.35, the
# oldest with WebKitGTK 4.1, so the packages run on Ubuntu 22.04+, Debian 12+ and Fedora 36+. build.sh fails the
# build if the binary needs more (MAX_GLIBC). Its WebKitGTK (2.50, about Safari 26.0) is the one the AppImage ships.
FROM ubuntu:22.04

ENV DEBIAN_FRONTEND=noninteractive

# Tauri's Linux deps. cmake and Ninja build the bundled libopus (opusic-sys).
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential curl wget file git ca-certificates xz-utils pkg-config \
    libwebkit2gtk-4.1-dev libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev \
    cmake ninja-build \
  && rm -rf /var/lib/apt/lists/*

# Keep GPL code out of the AppImage. linuxdeploy's gtk plugin bundles every gdk-pixbuf loader installed here,
# and the TIFF loader pulls in libtiff, which pulls in libjbig (jbigkit, GPL-2.0+). The app never shows TIFFs,
# so drop the loader and rebuild the loader cache. build.sh checks the AppImage for these libraries.
RUN pixbuf_dir="$(pkg-config --variable=gdk_pixbuf_binarydir gdk-pixbuf-2.0)" \
  && rm "$pixbuf_dir/loaders/libpixbufloader-tiff.so" \
  && "$pixbuf_dir/../gdk-pixbuf-query-loaders" --update-cache

# Node from nodejs.org, as Ubuntu has no Node 25 and there is no official Node image on 22.04.
# The download is checked against the release's SHASUMS256.txt.
ARG NODE_MAJOR=25
RUN node_arch="$(dpkg --print-architecture | sed 's/amd64/x64/')" \
  && release_url="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x" \
  && cd /tmp \
  && curl -fsSLO "$release_url/SHASUMS256.txt" \
  && tarball="$(grep -oE "node-v[0-9.]+-linux-${node_arch}\.tar\.xz" SHASUMS256.txt | head -1)" \
  && curl -fsSLO "$release_url/$tarball" \
  && grep " $tarball\$" SHASUMS256.txt | sha256sum -c - \
  && tar -xJf "$tarball" -C /usr/local --strip-components=1 --no-same-owner \
  && rm "$tarball" SHASUMS256.txt \
  && node --version

# Everything below runs as an unprivileged `node` user, as in the Windows image. Cache directories are created
# here so the named volumes mounted over them inherit this ownership.
RUN useradd --create-home --uid 1000 node \
  && mkdir -p /app/node_modules /out /cache/target /home/node/.cargo/registry \
  && chown -R node:node /app /out /cache /home/node
USER node

ENV CARGO_HOME=/home/node/.cargo \
    RUSTUP_HOME=/home/node/.rustup \
    PATH=/home/node/.cargo/bin:$PATH \
    CARGO_TARGET_DIR=/cache/target \
    # AppImage tooling can't use FUSE inside a container
    APPIMAGE_EXTRACT_AND_RUN=1 \
    # linuxdeploy's bundled strip fails on newer toolchains' binaries
    NO_STRIP=true

RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal

# Let the AppImage tools run under x64 emulation on arm64 (Colima). An AppImage marks itself with `AI\x02` at byte 8,
# but the kernel's emulation entry only matches x64 programs whose bytes 8-15 are zero. Without a match the plugin
# runs as a shell script and exits 2. Tauri zeroes those bytes in linuxdeploy, not in the AppImage plugin it
# downloads, but it only downloads the plugin if ~/.cache/tauri has none, so put a zeroed copy there.
RUN tools_arch="$(uname -m)" \
  && plugin=/home/node/.cache/tauri/linuxdeploy-plugin-appimage.AppImage \
  && mkdir -p "$(dirname "$plugin")" \
  && curl -fsSL -o "$plugin" \
    "https://github.com/linuxdeploy/linuxdeploy-plugin-appimage/releases/download/continuous/linuxdeploy-plugin-appimage-${tools_arch}.AppImage" \
  && dd if=/dev/zero of="$plugin" bs=1 count=3 seek=8 conv=notrunc status=none \
  && chmod +x "$plugin"

COPY --chown=node:node build.sh /usr/local/bin/build.sh
RUN chmod +x /usr/local/bin/build.sh

WORKDIR /app
ENTRYPOINT ["build.sh"]

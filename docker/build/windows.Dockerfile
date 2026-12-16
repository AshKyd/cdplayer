# Windows build image: cross-compiles the Windows NSIS installers with cargo-xwin. Runs on arm64.
# Built by scripts/dockerBuild/dockerBuild.ts with buildx and `--platform`, which picks the architecture.
# Debian 13 rather than the Linux image's Ubuntu 22.04: Windows output doesn't depend on glibc, and cargo-xwin
# wants a recent clang and lld.
FROM node:25-trixie

ENV DEBIAN_FRONTEND=noninteractive

# NSIS + LLVM for cross-compiling the Windows installer. The Linux webview packages are kept from when this
# image also built Linux; they may not be needed for Windows.
# cmake builds the bundled libopus (opusic-sys); cargo-xwin drives it with the Ninja generator.
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential curl wget file git ca-certificates xz-utils \
    libwebkit2gtk-4.1-dev libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev \
    nsis clang lld llvm \
    cmake ninja-build \
  && rm -rf /var/lib/apt/lists/*

# Everything below runs as the unprivileged `node` user. Cache directories are created
# here so the named volumes mounted over them inherit this ownership.
RUN mkdir -p /app/node_modules /out /cache/target /cache/xwin /home/node/.cargo/registry \
  && chown -R node:node /app /out /cache /home/node
USER node

ENV CARGO_HOME=/home/node/.cargo \
    RUSTUP_HOME=/home/node/.rustup \
    PATH=/home/node/.cargo/bin:$PATH \
    CARGO_TARGET_DIR=/cache/target \
    XWIN_CACHE_DIR=/cache/xwin

RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal \
  && rustup target add x86_64-pc-windows-msvc aarch64-pc-windows-msvc \
  && cargo install --locked cargo-xwin

COPY --chown=node:node build.sh /usr/local/bin/build.sh
RUN chmod +x /usr/local/bin/build.sh

WORKDIR /app
ENTRYPOINT ["build.sh"]

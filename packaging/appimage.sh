#!/usr/bin/env bash
# One file that runs on almost any Linux. Run packaging/build.sh first. Needs Node, patchelf and the GStreamer plugins.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")/.."
ver="$(sed -n 's/^version = "\(.*\)"/\1/p' src-tauri/Cargo.toml | head -1)"
export CARGO_TARGET_DIR="$PWD/target-public" APPIMAGE_EXTRACT_AND_RUN=1 NO_STRIP=true TAURI_LINUX_AYATANA_APPINDICATOR=true
# the Python version of yt-dlp (needs the python3 every desktop Linux has)
curl -fsSL -o target-public/yt-dlp https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp
chmod 755 target-public/yt-dlp
rm -rf target-public/release/bundle/appimage
npx -y @tauri-apps/cli@2 bundle --verbose --bundles appimage --config packaging/appimage.conf.json
mkdir -p dist
cp target-public/release/bundle/appimage/*.AppImage "dist/RI-Music-$ver-x86_64.AppImage"

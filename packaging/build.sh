#!/usr/bin/env bash
# Makes the files for a GitHub release in dist/: a .deb and a .tar.gz.
# Nothing private goes in: no Spotify id, and folder names of this computer are replaced.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")/.."
root="$PWD"; export CFLAGS="-ffile-prefix-map=$HOME=/build" CXXFLAGS="-ffile-prefix-map=$HOME=/build"; ver="$(sed -n 's/^version = "\(.*\)"/\1/p' src-tauri/Cargo.toml | head -1)"
export RI_SPOTIFY_CLIENT_ID="" RUSTFLAGS="--remap-path-prefix=$HOME=/build --remap-path-prefix=$root=/build/ri-music"
(cd src-tauri && CARGO_TARGET_DIR="$root/target-public" cargo build --release)
bin=target-public/release/ri-music
# (on GitHub the folder names are GitHub's own, so there is nothing to hide there)
if [ -z "${CI:-}" ] && grep -qaF "$HOME" "$bin"; then echo "The program still contains a private folder name. Stopping."; exit 1; fi
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT; mkdir -p dist

desktop() { sed -e "s|\"@DIR@/ri-music.sh\"|$1|g" ri-music.desktop.in; }

# the oldest system library the program runs with = the one of the computer building it
glibc="$(getconf GNU_LIBC_VERSION | cut -d' ' -f2)"

# .deb (Debian, Ubuntu, Mint, Pop!_OS)
d="$work/deb"; doc="$d/usr/share/doc/ri-music"
mkdir -p "$d/DEBIAN" "$d/usr/bin" "$d/usr/lib/ri-music" "$d/usr/share/applications" "$doc"
install -m755 "$bin" "$d/usr/lib/ri-music/ri-music"
printf '#!/bin/sh\n[ -n "$RI_SAFE_RENDER" ] && export WEBKIT_DISABLE_DMABUF_RENDERER=1\ncd /usr/lib/ri-music && exec ./ri-music "$@"\n' > "$d/usr/bin/ri-music"; chmod 755 "$d/usr/bin/ri-music"
desktop ri-music > "$d/usr/share/applications/ri-music.desktop"
for s in 64 128 256; do install -Dm644 "assets/ri-$s.png" "$d/usr/share/icons/hicolor/${s}x$s/apps/ri-music.png"; done
cp LICENSE NOTICE "$doc/"; cp NOTICE "$doc/copyright"
cat > "$d/DEBIAN/control" <<C
Package: ri-music
Version: $ver
Architecture: amd64
Maintainer: Ri <156712526+OmarHawash-Ri@users.noreply.github.com>
Installed-Size: $(du -sk "$d/usr" | cut -f1)
Depends: libc6 (>= $glibc), libgtk-3-0t64 | libgtk-3-0, libwebkit2gtk-4.1-0, libayatana-appindicator3-1, gstreamer1.0-plugins-good, gstreamer1.0-plugins-bad, gstreamer1.0-libav, python3, xdg-utils
Recommends: yt-dlp, pulseaudio-utils, libnotify-bin
Section: sound
Priority: optional
Homepage: https://github.com/OmarHawash-Ri/RI-Music
Description: Light, glassy music player for Linux
 Songs, videos, synced lyrics, live radio and mods in one window.
C
find "$d" -type d -exec chmod 755 {} +; find "$doc" "$d/usr/share/applications" "$d/DEBIAN" -type f -exec chmod 644 {} +
dpkg-deb --root-owner-group --build "$d" "dist/ri-music_${ver}_amd64.deb" >/dev/null

# .tar.gz (every other Linux): unpack and run ./install.sh, or just ./ri-music.sh
n="ri-music-$ver-linux-x86_64"; t="$work/$n"; mkdir -p "$t"
install -m755 "$bin" "$t/ri-music"; cp LICENSE NOTICE README.md "$t/"; cp assets/ri-256.png "$t/ri-music.png"
printf '#!/usr/bin/env bash\ncd "$(dirname "$(readlink -f "$0")")"\n[ -n "${RI_SAFE_RENDER:-}" ] && export WEBKIT_DISABLE_DMABUF_RENDERER=1\nexec ./ri-music "$@"\n' > "$t/ri-music.sh"
desktop '"@DIR@/ri-music.sh"' > "$t/ri-music.desktop.in"
cat > "$t/install.sh" <<'I'
#!/usr/bin/env bash
# Adds RI Music to your app menu. Keep this folder: the app runs from here.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
data="${XDG_DATA_HOME:-$HOME/.local/share}"
mkdir -p "$data/applications" "$data/icons/hicolor/256x256/apps"
cp ri-music.png "$data/icons/hicolor/256x256/apps/ri-music.png"
sed "s|@DIR@|$PWD|g" ri-music.desktop.in > "$data/applications/ri-music.desktop"
echo "Done. RI Music is in your app menu."
I
chmod 755 "$t/ri-music.sh" "$t/install.sh"
tar -C "$work" --owner=0 --group=0 --numeric-owner -czf "dist/$n.tar.gz" "$n"
(cd dist && sha256sum "ri-music_${ver}_amd64.deb" "$n.tar.gz" > SHA256SUMS && cat SHA256SUMS)

#!/usr/bin/env bash
# One-time setup: puts yt-dlp inside this folder (nothing system-wide) and adds RI Music to your app menu.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
command -v cargo >/dev/null || { echo "Rust is missing. Get it from https://rustup.rs and run this again."; exit 1; }
command -v python3 >/dev/null || { echo "python3 is missing."; exit 1; }
mkdir -p bin
python3 -m pip install --quiet --upgrade --target bin/pylib "yt-dlp[default]"
printf '#!/usr/bin/env bash\nPYTHONPATH="$(dirname "$(readlink -f "$0")")/pylib" exec python3 -m yt_dlp "$@"\n' > bin/yt-dlp
chmod +x bin/yt-dlp ri-music.sh
data="${XDG_DATA_HOME:-$HOME/.local/share}"
mkdir -p "$data/applications" "$data/icons/hicolor/256x256/apps"
cp assets/ri-256.png "$data/icons/hicolor/256x256/apps/ri-music.png"
sed "s|@DIR@|$PWD|g" ri-music.desktop.in > "$data/applications/ri-music.desktop"
echo "Done. Start RI Music from your app menu or with ./ri-music.sh (the first start builds it, which takes some minutes)."

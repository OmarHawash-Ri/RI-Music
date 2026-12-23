#!/usr/bin/env bash
# Launch RI Music. Uses the optimized release build; builds it on first run.
cd "$(dirname "$(readlink -f "$0")")"
export CARGO_TARGET_DIR="$PWD/target"
# GPU drawing is on by default (much lower CPU/fan). If the window ever shows up blank, run: RI_SAFE_RENDER=1 ri-music
[ -n "$RI_SAFE_RENDER" ] && export WEBKIT_DISABLE_DMABUF_RENDERER=1
if [ ! -x target/release/ri-music ] || [ -n "$(find ui src-tauri/src -newer target/release/ri-music -type f 2>/dev/null | head -1)" ]; then
  (cd src-tauri && cargo build --release) || exit 1
fi
exec ./target/release/ri-music

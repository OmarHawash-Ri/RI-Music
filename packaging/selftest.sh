#!/usr/bin/env bash
# Starts the app on a screen nobody sees and checks its own self-test. Usage: selftest.sh <command> [args]
set -euo pipefail
tmp="$(mktemp -d)"
export XDG_DATA_HOME="$tmp/data" XDG_CACHE_HOME="$tmp/cache" XDG_RUNTIME_DIR="$tmp/run" RI_SELFTEST=uifix
mkdir -m 700 "$XDG_RUNTIME_DIR"
timeout 180 dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" "$@" || true
log="$XDG_DATA_HOME/app.ri.music/ri.log"
grep -v "idle O" "$log" || true
grep -q "uifix test: PASS equalizer" "$log"

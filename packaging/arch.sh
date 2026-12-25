#!/usr/bin/env bash
# .pkg.tar.zst for Arch. Run on Arch as root (needs base-devel).
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")/.."
ver="$(sed -n 's/^version = "\(.*\)"/\1/p' src-tauri/Cargo.toml | head -1)"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
sed "s/^pkgver=.*/pkgver=$ver/" packaging/PKGBUILD > "$work/PKGBUILD"
cp dist/*.deb "$work/ri-music.deb"
# makepkg refuses to run as root
id builder >/dev/null 2>&1 || useradd -m builder
chown -R builder "$work"
(cd "$work" && runuser -u builder -- makepkg --nodeps)
cp "$work"/*.pkg.tar.zst dist/

#!/usr/bin/env bash
# .rpm for Fedora and openSUSE, made from the .deb in dist/. Run on Fedora (needs rpm-build and dpkg).
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")/.."
ver="$(sed -n 's/^version = "\(.*\)"/\1/p' src-tauri/Cargo.toml | head -1)"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
dpkg-deb -x dist/*.deb "$work/root"
# the libraries the program is linked to are found by rpm itself; their names differ between distros
cat > "$work/ri-music.spec" <<S
Name:       ri-music
Version:    $ver
Release:    1
Summary:    Light, glassy music player for Linux
License:    GPL-3.0-only
URL:        https://github.com/OmarHawash-Ri/RI-Music
Requires:   libayatana-appindicator3.so.1()(64bit)
Requires:   python3
Requires:   xdg-utils
Recommends: yt-dlp
Recommends: gstreamer1-plugins-good
Recommends: gstreamer1-plugins-bad-free
Recommends: gstreamer1-plugin-libav
Recommends: gstreamer-plugins-good
Recommends: gstreamer-plugins-bad
Recommends: gstreamer-plugins-libav
%global debug_package %{nil}
%global __strip /bin/true

%description
Songs, videos, synced lyrics, live radio and mods in one window.

%install
cp -a $work/root/. %{buildroot}/

%files
/usr/bin/ri-music
/usr/lib/ri-music
/usr/share/applications/ri-music.desktop
/usr/share/icons/hicolor/*/apps/ri-music.png
/usr/share/doc/ri-music
S
rpmbuild -bb --define "_topdir $work/rpm" "$work/ri-music.spec"
cp "$work"/rpm/RPMS/x86_64/*.rpm dist/

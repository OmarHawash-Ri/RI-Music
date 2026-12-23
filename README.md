# RI Music

A light, glassy music player for Linux. Songs, videos, lyrics and live radio in one window.

- Plays from YouTube Music, YouTube, SoundCloud, local files, Navidrome / Subsonic, Jellyfin and Plex
- Shows your Spotify playlists and liked songs, and plays them
- Synced lyrics, equalizer, crossfade, gapless playback, downloads
- Keeps the songs you play on disk, so they start at once the next time
- Thousands of live radio stations
- **Mods:** slowed + reverb, nightcore, 8D, lo-fi, karaoke, looks, and [your own](docs/MODS.md)

## Install

You need Linux with [Rust](https://rustup.rs), Python 3 with pip, and WebKitGTK 4.1.

```bash
# Debian / Ubuntu
sudo apt install build-essential pkg-config libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-libav python3-pip
# Fedora
sudo dnf install gcc pkgconf webkit2gtk4.1-devel libayatana-appindicator-gtk3-devel librsvg2-devel gstreamer1-plugins-good gstreamer1-plugins-bad-free gstreamer1-plugin-libav python3-pip
# Arch
sudo pacman -S --needed base-devel webkit2gtk-4.1 libayatana-appindicator librsvg gst-plugins-good gst-plugins-bad gst-libav python-pip
```

Then, in this folder:

```bash
bash setup.sh
./ri-music.sh
```

The first start builds the app and takes some minutes. If the window stays blank, try `RI_SAFE_RENDER=1 ./ri-music.sh`.

## Spotify

Make a free app on [developer.spotify.com](https://developer.spotify.com/dashboard) with the redirect address that Settings shows, and paste its Client ID in **Settings > Sources & accounts**. To build your id in, set `RI_SPOTIFY_CLIENT_ID` while building.

## How it is put together

| Where | What |
| --- | --- |
| `ui/` | the screen: plain HTML, CSS and JavaScript, no build step |
| `ui/app.js` | player, queue, lyrics, recovery when a stream fails |
| `ui/mods.js`, `mods/` | mods and the two examples |
| `src-tauri/src/main.rs` | commands, search, accounts, local player server |
| `src-tauri/src/yt.rs` | fast YouTube lookups and downloads |
| `src-tauri/src/store.rs` | songs on disk, preparing what comes next |
| `widget/` | KDE Plasma lyrics widgets |

Tests: `cd src-tauri && cargo test --release`. Your library, settings and log (`ri.log`) are in `~/.local/share/app.ri.music`.

## Thanks

Ideas from OpenTubeX, ytm-rs, Spotifast, YesPlayMusic, Pear Desktop, OpenRadio, Sonora and ReChord. Built on Tauri, librespot and yt-dlp. Lyrics from LRCLIB, radio from Radio Browser, skips from SponsorBlock.

RI Music is a personal project and is not connected to YouTube, Spotify or SoundCloud. Follow their terms and the law where you live.

## License

You may use, change and share RI Music under the [GNU GPL 3.0](LICENSE). In short:

- **Say you used it:** keep the line "Based on RI Music by Ri" in your README or About page ([NOTICE](NOTICE)).
- **Share alike:** if you share your version, share its code under the same license.

<div align="center">

<img src="assets/ri-128.png" width="96" alt="RI Music logo">

# RI Music

**A light, glassy music player for Linux and Windows.**<br>Songs, videos, synced lyrics, live radio and mods in one window.

[**Download**](https://github.com/OmarHawash-Ri/RI-Music/releases/latest) · [Website](https://omarhawash-ri.github.io/RI-Music/) · [What it can do](#what-it-can-do) · [How it works](#how-it-works) · [Make a mod](docs/MODS.md)

<img src="docs/images/demo.gif" width="860" alt="Playing a song, opening the player with moving lyrics and switching on a mod">

</div>

## A look inside

| Home | Now playing, with lyrics that follow the song |
| :---: | :---: |
| <img src="docs/images/home.webp" alt="Home screen with records you played before"> | <img src="docs/images/player.webp" alt="Player with a turning record and synced lyrics"> |
| **Your library as record spines** | **Live radio from all over the world** |
| <img src="docs/images/library.webp" alt="Playlists shown like record spines on a shelf"> | <img src="docs/images/radio.webp" alt="Radio stations and countries"> |
| **Mods: change the sound and the look** | **Equalizer and sound settings** |
| <img src="docs/images/mods.webp" alt="The Mods page in Settings"> | <img src="docs/images/audio.webp" alt="Equalizer with ten bands"> |
| **The Noir mod** | **Terminal + Old TV + Neon together** |
| <img src="docs/images/noir.webp" alt="Player in black and white"> | <img src="docs/images/retro.webp" alt="Player with scan lines and a typewriter font"> |

<sub>The songs, artists, covers and stations in these pictures are made up for the demo.</sub>

## What it can do

- **Many sources:** YouTube Music, YouTube, SoundCloud, local files, Navidrome / Subsonic, Jellyfin and Plex. Your Spotify playlists and liked songs show up too.
- **Quick:** a new song starts in about a second. A song you played before starts from disk almost at once.
- **Keeps going:** if a stream breaks or the internet drops, the song continues from the same second.
- **Easy on your laptop:** about 0.1% of a processor core when idle. **Light mode** (no blur, nothing spins) turns on by itself on small computers, and you can switch it on anywhere.
- **Lyrics** that follow the song, from LRCLIB and YouTube Music.
- **Sound:** 10-band equalizer, crossfade, gapless playback, skip silence, volume levelling.
- **Radio:** thousands of live stations, by genre or country.
- **Mods:** slowed + reverb, nightcore, 8D, lo-fi, karaoke, seven looks, and [your own](docs/MODS.md).
- **Downloads,** a mini player, media keys, scrobbling, and lyrics widgets for KDE Plasma.

## How it works

```mermaid
flowchart LR
    A([You click a song]) --> B{Already<br>on disk?}
    B -- yes --> P([It plays at once])
    B -- no --> C[Find the stream] --> D[Play it while<br>saving it to disk] --> P
    P --> N[Get the next<br>songs ready]
    P -. stream breaks .-> R[Get a new stream,<br>same second] -.-> P
```

The screen is plain HTML, CSS and JavaScript. A small Rust program behind it finds the songs, saves them and hands them to the player. There is no server of ours in between: the app talks to the music services straight from your computer.

## Download

Get the newest version from [**Releases**](https://github.com/OmarHawash-Ri/RI-Music/releases/latest). It needs a 64-bit PC with Windows 10 or 11, or a recent Linux: Ubuntu 24.04, Debian 13, Fedora 40 or newer.

**Windows (beta):** download the `windows-x64.zip`, unpack it and run `ri-music.exe`. Windows may warn that the file is not signed: choose *More info*, then *Run anyway*. It has not had daily use yet, so please open an issue if something is wrong.

**Ubuntu, Debian, Mint, Pop!_OS:** download the `.deb`, then

```bash
sudo apt install ./ri-music_*_amd64.deb
```

**Other Linux:** download the `.tar.gz`, unpack it, and run `./install.sh` inside to add it to your app menu. You need WebKitGTK 4.1, libayatana-appindicator, the GStreamer plugins and `yt-dlp` from your package manager (names for Fedora and Arch are below).

If the window stays blank, start it with `RI_SAFE_RENDER=1 ri-music`.

## Build it yourself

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
| `packaging/build.sh` | makes the `.deb` and `.tar.gz` for a release |

Tests: `cd src-tauri && cargo test --release`. Your library, settings and log (`ri.log`) are in `~/.local/share/app.ri.music`.

## Thanks

Ideas from OpenTubeX, ytm-rs, Spotifast, YesPlayMusic, Pear Desktop, OpenRadio, Sonora and ReChord. Built on Tauri, librespot and yt-dlp. Lyrics from LRCLIB, radio from Radio Browser, skips from SponsorBlock.

RI Music is a personal project and is not connected to YouTube, Spotify or SoundCloud. Follow their terms and the law where you live.

## License

You may use, change and share RI Music under the [GNU GPL 3.0](LICENSE). In short:

- **Say you used it:** keep the line "Based on RI Music by Ri" in your README or About page ([NOTICE](NOTICE)).
- **Share alike:** if you share your version, share its code under the same license.

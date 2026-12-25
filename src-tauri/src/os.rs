// Everything that is different on Linux and Windows, in one place.
use crate::*;
use std::fs::File;

/* ---------- starting other programs ---------- */
// On Windows a helper program would flash a black window each time; this keeps it hidden.
pub fn cmd(program: &str) -> Command {
    #[allow(unused_mut)] let mut c = Command::new(program);
    #[cfg(windows)] { use std::os::windows::process::CommandExt; c.creation_flags(0x0800_0000); }
    // the AppImage points Python and libraries at its own folder; programs of your computer must not see that
    #[cfg(not(windows))] if std::env::var_os("APPIMAGE").is_some() { c.env_remove("PYTHONHOME").env_remove("PYTHONPATH").env_remove("LD_LIBRARY_PATH"); }
    c
}
// a web address in your browser, or a folder in your file manager
#[cfg(not(windows))]
pub fn open(what: &str) -> bool { ["xdg-open", "brave-browser", "brave"].iter().any(|c| cmd(c).arg(what).spawn().is_ok()) }
#[cfg(windows)]
pub fn open(what: &str) -> bool { if what.starts_with("http") { cmd("rundll32").args(["url.dll,FileProtocolHandler", what]).spawn().is_ok() } else { cmd("explorer").arg(what).spawn().is_ok() } }

/* ---------- reading and writing in the middle of a file ---------- */
#[cfg(unix)]
pub fn read_at(f: &File, buf: &mut [u8], pos: u64) -> std::io::Result<()> { std::os::unix::fs::FileExt::read_exact_at(f, buf, pos) }
#[cfg(unix)]
pub fn write_at(f: &File, buf: &[u8], pos: u64) -> std::io::Result<()> { std::os::unix::fs::FileExt::write_all_at(f, buf, pos) }
#[cfg(windows)]
pub fn read_at(f: &File, mut buf: &mut [u8], mut pos: u64) -> std::io::Result<()> {
    while !buf.is_empty() { let n = std::os::windows::fs::FileExt::seek_read(f, buf, pos)?; if n == 0 { return Err(std::io::ErrorKind::UnexpectedEof.into()); } buf = &mut buf[n..]; pos += n as u64; } Ok(())
}
#[cfg(windows)]
pub fn write_at(f: &File, mut buf: &[u8], mut pos: u64) -> std::io::Result<()> {
    while !buf.is_empty() { let n = std::os::windows::fs::FileExt::seek_write(f, buf, pos)?; if n == 0 { return Err(std::io::ErrorKind::WriteZero.into()); } buf = &buf[n..]; pos += n as u64; } Ok(())
}
// how much room a file really takes (a half-fetched song has its full length long before it has its data)
#[cfg(unix)]
pub fn on_disk(m: &fs::Metadata) -> u64 { std::os::unix::fs::MetadataExt::blocks(m) * 512 }
#[cfg(windows)]
pub fn on_disk(m: &fs::Metadata) -> u64 { m.len() }
// is a song file without a block list certainly complete? Windows cannot tell, so there it is fetched again
pub fn surely_whole(m: &fs::Metadata, total: u64) -> bool { cfg!(unix) && on_disk(m) >= total }

/* ---------- folders ---------- */
pub fn home() -> PathBuf { PathBuf::from(std::env::var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).unwrap_or_else(|_| std::env::temp_dir().to_string_lossy().into())) }
#[cfg(not(windows))]
pub fn data() -> PathBuf { home().join(".local/share/app.ri.music") }
#[cfg(windows)]
pub fn data() -> PathBuf { std::env::var("APPDATA").map(PathBuf::from).unwrap_or_else(|_| home().join("AppData/Roaming")).join("app.ri.music") }
// pictures and web data the built-in browser keeps
#[cfg(not(windows))]
pub fn web_cache() -> Vec<PathBuf> { ["WebKitCache", "CacheStorage"].iter().map(|c| data().join(c)).collect() }
#[cfg(windows)]
pub fn web_cache() -> Vec<PathBuf> {
    let d = std::env::var("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(|_| home().join("AppData/Local")).join("app.ri.music/EBWebView/Default"); ["Cache", "Code Cache", "GPUCache"].iter().map(|c| d.join(c)).collect()
}

/* ---------- start with the computer ---------- */
#[cfg(not(windows))]
mod auto {
    use super::*;
    fn file() -> PathBuf { home().join(".config/autostart/ri-music.desktop") }
    pub fn get() -> bool { file().exists() }
    pub fn set(on: bool) -> Result<(), String> {
        let f = file(); if !on { let _ = fs::remove_file(&f); return Ok(()); }
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        // prefer the launcher script: next to the program, or next to the build (that one rebuilds when the source changed)
        let launcher = exe.ancestors().skip(1).take(3).map(|d| d.join("ri-music.sh")).find(|p| p.exists()).unwrap_or(exe);
        let launcher = if launcher.starts_with("/usr/lib/ri-music") { PathBuf::from("/usr/bin/ri-music") } else { launcher };
        // inside an AppImage the program lives in a temporary folder: start the .AppImage file itself
        let launcher = std::env::var_os("APPIMAGE").map(PathBuf::from).unwrap_or(launcher);
        if let Some(d) = f.parent() { fs::create_dir_all(d).map_err(|e| e.to_string())?; }
        fs::write(&f, format!("[Desktop Entry]\nType=Application\nName=RI Music\nExec=\"{}\"\nIcon=ri-music\nTerminal=false\nX-GNOME-Autostart-enabled=true\nX-KDE-autostart-after=panel\n", launcher.display())).map_err(|e| e.to_string())
    }
}
#[cfg(windows)]
mod auto {
    use super::*;
    const KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    pub fn get() -> bool { cmd("reg").args(["query", KEY, "/v", "RI Music"]).output().map(|o| o.status.success()).unwrap_or(false) }
    pub fn set(on: bool) -> Result<(), String> {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?; let mut c = cmd("reg");
        if on { c.args(["add", KEY, "/v", "RI Music", "/t", "REG_SZ", "/f", "/d"]).arg(format!("\"{}\"", exe.display())); } else { c.args(["delete", KEY, "/v", "RI Music", "/f"]); }
        if c.output().map(|o| o.status.success()).unwrap_or(false) || (!on && !get()) { Ok(()) } else { Err("Windows did not allow it".into()) }
    }
}
pub use auto::{get as autostart_on, set as autostart};

/* ---------- Discord on this computer ---------- */
#[cfg(unix)]
pub type Discord = std::os::unix::net::UnixStream;
#[cfg(unix)]
pub fn discord() -> Vec<Discord> {
    let Ok(rt) = std::env::var("XDG_RUNTIME_DIR") else { return vec![] };
    ["", "app/com.discordapp.Discord/", "snap.discord/", "app/com.discordapp.DiscordCanary/"].iter().flat_map(|b| (0..10).map(move |i| (b, i))).filter_map(|(b, i)| Discord::connect(format!("{rt}/{b}discord-ipc-{i}")).ok())
        .inspect(|s| { let _ = s.set_read_timeout(Some(Duration::from_secs(2))); let _ = s.set_write_timeout(Some(Duration::from_secs(2))); }).collect()
}
#[cfg(windows)]
pub type Discord = File;
#[cfg(windows)]
pub fn discord() -> Vec<Discord> { (0..10).filter_map(|i| fs::OpenOptions::new().read(true).write(true).open(format!(r"\\.\pipe\discord-ipc-{i}")).ok()).collect() }

/* ---------- a small message outside the window ---------- */
#[cfg(not(windows))]
pub fn notify(title: &str, body: &str) { let _ = cmd("notify-send").args(["-a", "RI Music", "-i", "ri-music", "-t", "4000", title, body]).spawn(); }
#[cfg(windows)]
pub fn notify(_title: &str, _body: &str) {}                           // Windows shows the song itself in its media controls

/* ---------- closing ---------- */
// WebKit's web process can hit a Mesa heap bug in its own exit cleanup (and KDE then shows a crash report). Stopping our children first lets the app close silently.
#[cfg(not(windows))]
pub fn stop_children() { let _ = cmd("pkill").args(["-9", "-P", &std::process::id().to_string()]).status(); }
#[cfg(windows)]
pub fn stop_children() {}

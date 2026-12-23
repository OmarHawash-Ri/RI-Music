// Spotify direct streaming. Same method as spotifast: librespot logs in with your Spotify Premium account, asks Spotify for the
// song's audio file by its Spotify id (no YouTube search, no yt-dlp), and decrypts it. Here the decrypted Ogg Vorbis file is
// handed to the player through the local proxy (/sp?id=...) with byte ranges, so seeking, the equalizer and crossfade still work.
use librespot_audio::{AudioDecrypt, AudioFile};
use librespot_core::{authentication::Credentials, cache::Cache, config::SessionConfig, session::Session, SpotifyId, SpotifyUri};
use librespot_metadata::audio::{AudioFileFormat, AudioItem};
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

const OGG_HEADER_END: u64 = 0xa7;                                   // Spotify puts a 167-byte header before the Ogg stream
const CLIENT_ID: &str = "65b708073fc0480ea92a077233ca87bd";          // Spotify's own desktop client, the one librespot streams with
const REDIRECT: &str = "http://127.0.0.1:8898/login";
static DIR: OnceLock<PathBuf> = OnceLock::new();
static SESSION: Mutex<Option<Session>> = Mutex::new(None);
static LOGIN_BUSY: Mutex<bool> = Mutex::new(false);

static REFUSED_UNTIL: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
fn unix() -> u64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) }
pub fn init(dir: PathBuf) {
    let _ = std::fs::create_dir_all(&dir);
    if let Ok(t) = std::fs::read_to_string(dir.join("key-refused")) { REFUSED_UNTIL.store(t.trim().parse().unwrap_or(0), std::sync::atomic::Ordering::Relaxed); }
    let _ = DIR.set(dir);
}
// Spotify refuses audio keys for some accounts every time (long random usernames); remember that so no song waits on it again
fn note_refused(hours: u64) { let until = unix() + hours * 3600; REFUSED_UNTIL.store(until, std::sync::atomic::Ordering::Relaxed); if let Some(d) = DIR.get() { let _ = std::fs::write(d.join("key-refused"), until.to_string()); } }
pub fn refused() -> bool { unix() < REFUSED_UNTIL.load(std::sync::atomic::Ordering::Relaxed) }
fn cache() -> Result<Cache, String> { let d = DIR.get().ok_or("not ready")?; Cache::new(Some(d.join("spotify-direct")), None, None, None).map_err(|e| e.to_string()) }
pub fn signed_in() -> bool { cache().ok().and_then(|c| c.credentials()).is_some() }
pub fn sign_out() { *SESSION.lock().unwrap() = None; if let Some(d) = DIR.get() { let _ = std::fs::remove_dir_all(d.join("spotify-direct")); } }

async fn connect(creds: Credentials) -> Result<Session, String> {
    let s = Session::new(SessionConfig::default(), Some(cache()?));
    s.connect(creds, true).await.map_err(|e| e.to_string())?;       // true = remember the login for next time
    *SESSION.lock().unwrap() = Some(s.clone()); Ok(s)
}
async fn session() -> Result<Session, String> {
    if let Some(s) = SESSION.lock().unwrap().clone() { if !s.is_invalid() { return Ok(s); } }
    let creds = cache()?.credentials().ok_or("Spotify direct is not signed in")?;
    connect(creds).await
}
// One browser sign-in with your Spotify account (Premium streams 320 kbps); afterwards it stays signed in.
pub async fn login() -> Result<(), String> {
    { let mut b = LOGIN_BUSY.lock().unwrap(); if *b { return Err("sign-in already open in your browser".into()); } *b = true; }
    let r = async {
        let tok = tauri::async_runtime::spawn_blocking(|| {
            librespot_oauth::OAuthClientBuilder::new(CLIENT_ID, REDIRECT, vec!["streaming"]).open_in_browser().build().map_err(|e| e.to_string())?.get_access_token().map_err(|e| e.to_string())
        }).await.map_err(|e| e.to_string())??;
        let r = connect(Credentials::with_access_token(tok.access_token)).await.map(|_| ());
        if r.is_ok() { REFUSED_UNTIL.store(0, std::sync::atomic::Ordering::Relaxed); if let Some(d) = DIR.get() { let _ = std::fs::remove_file(d.join("key-refused")); } }   // signed in anew: give it a fresh chance
        r
    }.await;
    *LOGIN_BUSY.lock().unwrap() = false; r
}
pub async fn warm() { if !refused() { let _ = session().await; } }                      // connect ahead of the first click

pub struct Track { r: AudioDecrypt<AudioFile>, pub len: u64, pub bitrate: u32, pos: u64 }
impl Read for Track { fn read(&mut self, b: &mut [u8]) -> std::io::Result<usize> { let n = self.r.read(b)?; self.pos += n as u64; Ok(n) } }
impl Track {
    // stream position counted from the start of the Ogg data
    pub fn seek_to(&mut self, p: u64) -> std::io::Result<()> { self.r.seek(SeekFrom::Start(p + OGG_HEADER_END))?; self.pos = p; Ok(()) }
}
static KEYS: Mutex<Vec<(String, librespot_core::FileId, librespot_core::audio_key::AudioKey, u32)>> = Mutex::new(Vec::new());   // file + key per song: later byte-range requests skip the lookups
pub async fn open(id: &str) -> Result<Track, String> {
    if unix() < REFUSED_UNTIL.load(std::sync::atomic::Ordering::Relaxed) { return Err("audio key refused earlier (Spotify does not allow this account to stream directly)".into()); }
    match tokio::time::timeout(std::time::Duration::from_secs(5), open_inner(id)).await {
        Ok(Ok(t)) => Ok(t),
        Ok(Err(e)) => { if e.to_lowercase().contains("audio key") { note_refused(24 * 7); } Err(e) }
        Err(_) => { note_refused(24); Err("audio key request timed out (audio key refused)".into()) }
    }
}
async fn open_inner(id: &str) -> Result<Track, String> {
    let s = session().await?;
    let hit = KEYS.lock().unwrap().iter().find(|k| k.0 == id).map(|k| (k.1, k.2, k.3));
    if let Some((file_id, key, kbps)) = hit {
        let file = AudioFile::open(&s, file_id, (kbps as usize) * 1000 / 8).await.map_err(|e| e.to_string())?;
        let len = file.get_stream_loader_controller().map_err(|e| e.to_string())?.len() as u64;
        let mut t = Track { r: AudioDecrypt::new(Some(key), file), len: len.saturating_sub(OGG_HEADER_END), bitrate: kbps, pos: 0 };
        t.seek_to(0).map_err(|e| e.to_string())?; return Ok(t);
    }
    let uri = SpotifyUri::from_uri(&format!("spotify:track:{id}")).map_err(|e| e.to_string())?;
    let mut item = AudioItem::get_file(&s, uri.clone()).await.map_err(|e| e.to_string())?;
    if let Err(e) = &item.availability { return Err(format!("Spotify says this song is unavailable ({e})")); }
    if item.files.is_empty() {                                      // this version has no files: Spotify lists other versions of the same song
        if let Some(alts) = item.alternatives.clone() {
            for alt in alts.0 { if let Ok(i) = AudioItem::get_file(&s, alt).await { if i.availability.is_ok() && !i.files.is_empty() { item = i; break; } } }
        }
    }
    let (fmt, file_id, kbps) = [(AudioFileFormat::OGG_VORBIS_320, 320u32), (AudioFileFormat::OGG_VORBIS_160, 160), (AudioFileFormat::OGG_VORBIS_96, 96)]
        .into_iter().find_map(|(f, k)| item.files.get(&f).map(|id| (f, *id, k))).ok_or_else(|| format!("no Ogg Vorbis file; Spotify offers {:?}", item.files.keys().collect::<Vec<_>>()))?;
    let _ = fmt;
    let bps = (kbps as usize) * 1000 / 8;
    let file = AudioFile::open(&s, file_id, bps).await.map_err(|e| e.to_string())?;
    let len = file.get_stream_loader_controller().map_err(|e| e.to_string())?.len() as u64;
    let key = s.audio_key().request(SpotifyId::from_base62(&item.track_id.to_id()).map_err(|e| e.to_string())?, file_id).await.map_err(|e| e.to_string())?;
    { let mut k = KEYS.lock().unwrap(); if k.len() > 40 { k.remove(0); } k.push((id.to_string(), file_id, key.clone(), kbps)); }
    let mut t = Track { r: AudioDecrypt::new(Some(key), file), len: len.saturating_sub(OGG_HEADER_END), bitrate: kbps, pos: 0 };
    t.seek_to(0).map_err(|e| e.to_string())?; Ok(t)
}

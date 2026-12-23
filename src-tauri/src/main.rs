mod spotdirect;
mod store;
mod yt;
mod mods;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{fs, io::{Read, Seek, SeekFrom, Write}, net::{TcpListener, TcpStream}, sync::{Mutex, OnceLock}, os::unix::net::UnixStream, path::PathBuf, process::Command, time::{Duration, Instant, SystemTime, UNIX_EPOCH}};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use sha2::{Digest, Sha256};
use tauri::{Emitter, Manager};

// A thread that failed while holding a lock must not take the rest of the app down with it: keep using the data.
fn lk<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> { m.lock().unwrap_or_else(|e| e.into_inner()) }
// one line in ri.log
fn flog(msg: &str) { if let Some(d) = HELPER_DIR.get() { if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(d.join("ri.log")) { let _ = writeln!(f, "[{}] {msg}", now()); } } }
// Written beside the old file and then swapped in, so a crash or power cut in the middle leaves the old file whole
fn write_atomic(p: &std::path::Path, data: &[u8]) -> std::io::Result<()> {
    static N: AtomicU64 = AtomicU64::new(0);
    let mut name = p.file_name().unwrap_or_default().to_os_string(); name.push(format!(".{}.tmp", N.fetch_add(1, Ordering::Relaxed))); let tmp = p.with_file_name(name);
    let r = fs::File::create(&tmp).and_then(|mut f| { f.write_all(data)?; f.sync_data() }).and_then(|_| fs::rename(&tmp, p));
    if r.is_err() { let _ = fs::remove_file(&tmp); } r
}

#[derive(Serialize, Deserialize, Clone, Default)]
struct Track {
    id: String,
    title: String,
    artist: String,
    duration: f64,
    thumb: String,
    source: String,
    url: String,
}

fn ytdlp() -> String {
    // prefer a copy shipped next to the app, fall back to system yt-dlp
    for p in ["bin/yt-dlp", "../bin/yt-dlp", "../../bin/yt-dlp"] {
        if std::path::Path::new(p).exists() { return p.to_string(); }
    }
    "yt-dlp".to_string()
}

fn parse_entries(stdout: &[u8], source: &str) -> Vec<Track> {
    let mut out = vec![];
    for line in String::from_utf8_lossy(stdout).lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        let id = v["id"].as_str().unwrap_or("").to_string();
        if id.is_empty() { continue; }
        let s = |k: &str| v[k].as_str().unwrap_or("").to_string();
        let mut artist = s("artist");
        if artist.is_empty() { artist = s("uploader"); }
        if artist.is_empty() { artist = s("channel"); }
        let topic = source == "youtube" && artist.ends_with(" - Topic");
        let artist = artist.trim_end_matches(" - Topic").to_string();
        let url = {
            let u = s("url");
            if u.starts_with("http") { u } else if source == "youtube" { format!("https://www.youtube.com/watch?v={id}") } else { s("webpage_url") }
        };
        let mut thumb = if source == "youtube" { format!("https://i.ytimg.com/vi/{id}/mqdefault.jpg") } else { String::new() };
        if thumb.is_empty() {
            thumb = v["thumbnails"].as_array().and_then(|a| a.last()).and_then(|t| t["url"].as_str()).unwrap_or("").to_string();
        }
        if topic { out.push(Track { id: format!("ytm:{id}"), title: s("title"), artist, duration: v["duration"].as_f64().unwrap_or(0.0), thumb, source: "ytmusic".into(), url: format!("https://music.youtube.com/watch?v={id}") }); continue; }
        out.push(Track { id: format!("{source}:{id}"), title: s("title"), artist, duration: v["duration"].as_f64().unwrap_or(0.0), thumb, source: source.into(), url });
    }
    out
}

fn run_search(prefix: &str, q: &str, n: u32, source: &str) -> Vec<Track> {
    let term = format!("{prefix}{n}:{q}");
    Command::new(ytdlp())
        .args(["--flat-playlist", "--no-warnings", "--ignore-errors", "-j", &term])
        .output().map(|o| parse_entries(&o.stdout, source)).unwrap_or_default()
}

const UA: &str = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
fn rlog(app: &tauri::AppHandle, msg: &str) {
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(state_path(app).with_file_name("ri.log")) { let _ = writeln!(f, "[{}] {msg}", now()); }
}
fn parse_dur(s: &str) -> f64 { s.split(':').filter_map(|x| x.trim().parse::<f64>().ok()).fold(0.0, |a, b| a * 60.0 + b) }

// YouTube Music's own search, songs only: real songs with artist, album art and length.
// One keep-alive connection pool for all YouTube API calls (search, player, visitor id): a new TLS handshake per call costs 150-250 ms
fn api_agent() -> ureq::Agent { static A: OnceLock<ureq::Agent> = OnceLock::new(); A.get_or_init(|| ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(6)).timeout(Duration::from_secs(10)).max_idle_connections_per_host(16).build()).clone() }
fn ytm_search(q: &str) -> Vec<Track> {
    let body = serde_json::json!({ "context": { "client": { "clientName": "WEB_REMIX", "clientVersion": "1.20250115.01.00", "hl": "en", "gl": "US" } }, "query": q, "params": "EgWKAQIIAUICCAFqDBAOEAoQAxAEEAkQBQ==" });
    let Ok(r) = api_agent().post("https://music.youtube.com/youtubei/v1/search?prettyPrint=false").set("Origin", "https://music.youtube.com").set("User-Agent", UA).send_json(body) else { return vec![] };
    let Ok(v) = r.into_json::<Value>() else { return vec![] };
    let mut out = vec![];
    let secs = v["contents"]["tabbedSearchResultsRenderer"]["tabs"][0]["tabRenderer"]["content"]["sectionListRenderer"]["contents"].as_array().cloned().unwrap_or_default();
    for sec in secs {
        for it in sec["musicShelfRenderer"]["contents"].as_array().cloned().unwrap_or_default() {
            let li = &it["musicResponsiveListItemRenderer"];
            let Some(vid) = li["playlistItemData"]["videoId"].as_str() else { continue };
            let title = li["flexColumns"][0]["musicResponsiveListItemFlexColumnRenderer"]["text"]["runs"][0]["text"].as_str().unwrap_or("");
            let runs = li["flexColumns"][1]["musicResponsiveListItemFlexColumnRenderer"]["text"]["runs"].as_array().cloned().unwrap_or_default();
            let mut segs: Vec<String> = vec![String::new()];
            for r in runs { let t = r["text"].as_str().unwrap_or(""); if t.trim() == "•" { segs.push(String::new()); } else { segs.last_mut().unwrap().push_str(t); } }
            let dur = segs.last().filter(|x| x.contains(':')).map(|x| parse_dur(x)).unwrap_or(0.0);
            let thumb = li["thumbnail"]["musicThumbnailRenderer"]["thumbnail"]["thumbnails"].as_array().and_then(|a| a.last()).and_then(|t| t["url"].as_str()).unwrap_or("");
            if title.is_empty() { continue; }
            out.push(Track { id: format!("ytm:{vid}"), title: title.into(), artist: segs[0].trim().to_string(), duration: dur, thumb: if thumb.is_empty() { format!("https://i.ytimg.com/vi/{vid}/mqdefault.jpg") } else { thumb.into() }, source: "ytmusic".into(), url: format!("https://music.youtube.com/watch?v={vid}") });
        }
    }
    out
}

// Which of these YouTube videos does YouTube Music itself treat as music? Its player answer carries a musicVideoType (OMV official video,
// ATV album track, UGC fan upload...) only for music; ordinary videos (wrestling, talks, vlogs) have none. Returns one type string per id ("" = not music).
#[tauri::command]
async fn yt_music_types(ids: Vec<String>) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ids: Vec<String> = ids.into_iter().take(80).collect();
        let out = Mutex::new(vec![String::new(); ids.len()]); let next = std::sync::atomic::AtomicUsize::new(0);
        std::thread::scope(|sc| { for _ in 0..6 { sc.spawn(|| loop {
            let i = next.fetch_add(1, Ordering::Relaxed); if i >= ids.len() { break; }
            let body = serde_json::json!({ "context": { "client": { "clientName": "WEB_REMIX", "clientVersion": "1.20250115.01.00", "hl": "en", "gl": "US" } }, "videoId": ids[i], "contentCheckOk": true, "racyCheckOk": true });
            let r = ureq::post("https://music.youtube.com/youtubei/v1/player?prettyPrint=false").set("Origin", "https://music.youtube.com").set("User-Agent", UA).timeout(Duration::from_secs(8)).send_json(body).ok().and_then(|r| r.into_json::<Value>().ok());
            if let Some(v) = r { if let Some(t) = v["videoDetails"]["musicVideoType"].as_str() { out.lock().unwrap_or_else(|e| e.into_inner())[i] = t.to_string(); } else if v["playabilityStatus"].is_null() { out.lock().unwrap_or_else(|e| e.into_inner())[i] = "?".into(); } }
            else { out.lock().unwrap_or_else(|e| e.into_inner())[i] = "?".into(); }     // request failed: unknown, the caller keeps its earlier answer
        }); } });
        Ok(out.into_inner().unwrap())
    }).await.map_err(|e| e.to_string())?
}
// Best YouTube Music song entry for "Artist Title": most overlap with the words we asked for (cached, so repeats are free).
static MATCHES: OnceLock<Mutex<std::collections::HashMap<String, Option<Track>>>> = OnceLock::new();
// Finds the YouTube Music song for a "Artist Title" query. `dur` (seconds, 0 = unknown) is the real song length from Spotify:
// a result that is much longer or shorter is a different recording (live, remix, extended, wrong song) and loses to the right one.
fn ytm_match(q: &str, dur: f64) -> Option<Track> {
    let cache = MATCHES.get_or_init(|| Mutex::new(match_load()));
    let key = format!("{q}|{}", dur.round() as i64);
    if let Some(r) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(&key) { return r.clone(); }
    let mut results = ytm_search(q);
    if results.len() < 3 { results.extend(ytm_search(&format!("{q} song"))); }
    let want = norm_words(q);
    const ALT: [&str; 16] = ["live", "cover", "remix", "karaoke", "instrumental", "slowed", "sped", "reverb", "nightcore", "mashup", "acoustic", "version", "extended", "edit", "tribute", "8d"];
    let score = |t: &Track| {
        let have = norm_words(&format!("{} {}", t.artist, t.title));
        let mut sc = if want.is_empty() { 0.0 } else { want.iter().filter(|w| have.contains(w)).count() as f64 / want.len() as f64 };
        if dur > 0.0 && t.duration > 0.0 { let d = (t.duration - dur).abs(); sc -= if d <= 3.0 { -0.3 } else if d <= 8.0 { 0.0 } else if d <= 20.0 { 0.5 } else { 1.2 }; }
        for w in ALT { if have.iter().any(|h| h == w) && !want.iter().any(|x| x == w) { sc -= 0.45; } }
        sc
    };
    let best = results.iter().take(10).cloned().max_by(|a, b| score(a).partial_cmp(&score(b)).unwrap_or(std::cmp::Ordering::Equal)).or_else(|| results.first().cloned());
    { let mut c = cache.lock().unwrap_or_else(|e| e.into_inner()); c.insert(key, best.clone()); if c.len() % 15 == 0 { match_save(&c); } }
    best
}
// song matches are remembered on disk (a match never changes), so a click on a Spotify song skips the YouTube Music search
fn match_file() -> Option<PathBuf> { HELPER_DIR.get().map(|d| d.join("matches.json")) }
fn match_load() -> std::collections::HashMap<String, Option<Track>> { match_file().and_then(|p| fs::read_to_string(p).ok()).and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default() }
fn match_save(c: &std::collections::HashMap<String, Option<Track>>) { if let Some(p) = match_file() { if let Ok(t) = serde_json::to_string(c) { let _ = write_atomic(&p, t.as_bytes()); } } }
// ---- Fast YouTube stream lookup (idea from ytm-rs, which mirrors yt-dlp's "visionos" client) ----
// One call to YouTube's player API as the visionOS app returns plain stream addresses: no JavaScript challenge, no search page.
// About 0.25 s instead of the 3-5 s yt-dlp needs. Anything unexpected returns Err and the yt-dlp helper takes over.
const IT_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
fn yt_video_id(u: &str) -> Option<String> {
    if !(u.contains("youtube.com/") || u.contains("youtu.be/")) { return None; }
    let id = if let Some(i) = u.find("v=") { &u[i + 2..] } else if let Some(i) = u.find("youtu.be/") { &u[i + 9..] } else { return None };
    let id: String = id.chars().take(11).collect(); if id.len() == 11 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') { Some(id) } else { None }
}
// ---- be gentle with YouTube ----
// Too many anonymous lookups in a burst make YouTube answer LOGIN_REQUIRED (a bot check) for every song for a while. So background lookups are paced
// (about 3 a second at most), and the moment that answer shows up they stop completely for 10 minutes; only a song you actually asked for still goes through.
static API_COOLDOWN_UNTIL: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static API_NEXT: Mutex<Option<Instant>> = Mutex::new(None);
static API_BUDGET: Mutex<Vec<u64>> = Mutex::new(Vec::new());          // when each background lookup of the last 10 minutes happened
fn api_cooling() -> bool { now() < API_COOLDOWN_UNTIL.load(Ordering::Relaxed) }
fn api_budget_len() -> usize { let n = now(); let mut b = API_BUDGET.lock().unwrap_or_else(|e| e.into_inner()); b.retain(|t| n - *t < 600); b.len() }
fn api_budget_ok() -> bool { let n = now(); let mut b = API_BUDGET.lock().unwrap_or_else(|e| e.into_inner()); b.retain(|t| n - *t < 600); if b.len() >= 120 { return false; } b.push(n); true }
fn api_pace() {
    let slot = { let mut g = API_NEXT.lock().unwrap_or_else(|e| e.into_inner()); let n = Instant::now(); let slot = g.filter(|t| *t > n).unwrap_or(n); *g = Some(slot + Duration::from_millis(650)); slot };
    let n = Instant::now(); if slot > n { std::thread::sleep(slot - n); }
}
// "ytsearch1:Artist Title audio#d=213" -> (query, 213.0)
fn split_dur(u: &str) -> (&str, f64) { match u.rsplit_once("#d=") { Some((a, d)) => (a, d.parse().unwrap_or(0.0)), None => (u, 0.0) } }
// What the matcher already knows for this song (nothing is searched)
fn ytm_match_cached(q: &str, dur: f64) -> Option<Track> {
    let cache = MATCHES.get_or_init(|| Mutex::new(match_load()));
    cache.lock().unwrap_or_else(|e| e.into_inner()).get(&format!("{q}|{}", dur.round() as i64)).cloned().flatten()
}
// Matches many songs at once (6 in parallel) so clicking one later only has the stream lookup left to do.
#[tauri::command]
async fn match_tracks(queries: Vec<String>, durations: Option<Vec<f64>>) -> Result<Vec<Value>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let qs: Vec<String> = queries.into_iter().take(60).collect();
        let out = Mutex::new(vec![Value::Null; qs.len()]); let next = std::sync::atomic::AtomicUsize::new(0);
        std::thread::scope(|sc| { for _ in 0..6 { sc.spawn(|| loop {
            let i = next.fetch_add(1, Ordering::Relaxed); if i >= qs.len() { break; }
            yield_to_urgent();
            let dur = durations.as_ref().and_then(|d| d.get(i)).copied().unwrap_or(0.0);
            if let Some(t) = ytm_match(&qs[i], dur) { out.lock().unwrap_or_else(|e| e.into_inner())[i] = serde_json::json!({ "url": t.url, "thumb": t.thumb, "duration": t.duration, "title": t.title, "artist": t.artist }); }
        }); } });
        if let Some(c) = MATCHES.get() { match_save(&c.lock().unwrap_or_else(|e| e.into_inner())); }
        Ok(out.into_inner().unwrap())
    }).await.map_err(|e| e.to_string())?
}

// Music mode: YouTube Music songs + SoundCloud. Video mode: YouTube videos only.
#[tauri::command]
async fn search(query: String, mode: Option<String>) -> Result<Vec<Track>, String> {
    if mode.as_deref() == Some("video") {
        return tauri::async_runtime::spawn_blocking(move || { let r = yt::search_videos(&query); if r.is_empty() { run_search("ytsearch", &query, 24, "youtube") } else { r } }).await.map_err(|e| e.to_string());
    }
    let (q1, q2) = (query.clone(), query.clone());
    let ym = tauri::async_runtime::spawn_blocking(move || { let r = ytm_search(&q1); if r.is_empty() { run_search("ytsearch", &q1, 14, "youtube") } else { r } });
    let sc = tauri::async_runtime::spawn_blocking(move || yt::search_soundcloud(&q2).unwrap_or_else(|| run_search("scsearch", &q2, 8, "soundcloud")));
    let songs = ym.await.map_err(|e| e.to_string())?;
    // the YouTube Music songs are here: SoundCloud gets a moment more, it never holds the results back (unless there is nothing else to show)
    let wait = Duration::from_millis(if songs.is_empty() { 15000 } else { 800 });
    let sc = tokio::time::timeout(wait, sc).await.ok().and_then(|r| r.ok()).unwrap_or_default();
    let mut merged = vec![]; let mut s = sc.into_iter();
    for (i, t) in songs.into_iter().enumerate() { merged.push(t); if i % 3 == 2 { if let Some(x) = s.next() { merged.push(x); } } }
    merged.extend(s);
    Ok(merged)
}

// ---- stream resolver: one long-lived yt-dlp session (keeps YouTube's player warm), CLI as a fallback
use std::sync::mpsc::{channel, Sender};
use std::sync::atomic::{AtomicU64, Ordering};
use std::collections::HashMap;
type Reply = Result<(String, String), String>;
// Started when something needs it and stopped after 10 quiet minutes (it holds a whole Python + yt-dlp in memory). The number tells one run from the next.
static HELPER: Mutex<Option<(u64, std::process::ChildStdin)>> = Mutex::new(None);
static HELPER_START: Mutex<()> = Mutex::new(());
static HELPER_USED: AtomicU64 = AtomicU64::new(0);
fn helper_rest() { if now().saturating_sub(HELPER_USED.load(Ordering::Relaxed)) > 600 && lk(pending()).is_empty() { *lk(&HELPER) = None; } }   // its input closes: it finishes and exits
static PENDING: OnceLock<Mutex<HashMap<u64, Sender<Reply>>>> = OnceLock::new();
static NEXT_ID: AtomicU64 = AtomicU64::new(1);
static HELPER_DIR: OnceLock<PathBuf> = OnceLock::new();
fn pending() -> &'static Mutex<HashMap<u64, Sender<Reply>>> { PENDING.get_or_init(|| Mutex::new(HashMap::new())) }
const HELPER_PY: &str = r#"
import sys, json, threading, urllib.error
from concurrent.futures import ThreadPoolExecutor
import yt_dlp
F = "bestaudio[protocol^=http][ext=m4a]/bestaudio[protocol^=http]/bestaudio"
tl = threading.local(); lock = threading.Lock()
import os, time
CK = os.environ.get('RI_COOKIES', ''); BLOCKED = [0]
def ydl(fmt, ck=False):
    d = getattr(tl, 'd', None)
    if d is None: d = tl.d = {}
    key = (fmt, ck)
    if key not in d:
        o = {'quiet': True, 'no_warnings': True, 'format': fmt, 'noplaylist': True, 'skip_download': True, 'socket_timeout': 15, 'js_runtimes': {'node': {}}}
        if ck: o['cookiefile'] = CK
        d[key] = yt_dlp.YoutubeDL(o)
    return d[key]
UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'
import urllib.request
def probe(u):
    try:
        urllib.request.urlopen(urllib.request.Request(u, headers={'Range': 'bytes=0-1', 'User-Agent': UA}), timeout=6).close(); return True
    except urllib.error.HTTPError as e: return e.code not in (401, 403, 404, 410)
    except Exception: return True
# YouTube answers some audio formats with 403 (and changes which ones from day to day). One extraction already lists them all:
# rank them for the wanted quality, test the best few at the same time and hand back the first that really serves audio.
def pick(info, fmt):
    if fmt and fmt.isdigit(): return None   # one exact format was asked for: hand back that one
    try:
        fs = [f for f in info.get('formats') or [] if f.get('url') and f.get('vcodec') == 'none' and f.get('acodec') not in (None, 'none') and str(f.get('protocol', '')).startswith('http') and 'googlevideo' in f['url']]
        if not fs: return None
        low = bool(fmt) and fmt.startswith('worstaudio'); opus = bool(fmt) and not low
        def key(f):
            a = f.get('abr') or 0; m4a = f.get('ext') == 'm4a'; op = 'opus' in str(f.get('acodec'))
            if low: return (a, 0)
            if opus: return (-(op), -a)
            return (-(m4a and a > 100), -a)
        fs.sort(key=key); fs = fs[:6]
        with ThreadPoolExecutor(len(fs)) as ex: ok = list(ex.map(lambda f: probe(f['url']), fs))
        for f, g in zip(fs, ok):
            if g: return f['url']
        return 'refused'
    except Exception: return None
def work(req):
    try:
        fmt = req.get('fmt') or F
        have = bool(CK) and os.path.exists(CK)
        try:
            if have and (req.get('ck') or time.time() < BLOCKED[0]): raise Exception('not a bot (skipped: anonymous requests are being refused right now)')   # ck: the app already knows YouTube is refusing anonymous lookups
            info = ydl(fmt).extract_info(req['url'], download=False)
        except Exception as e:
            # YouTube sometimes answers "not a bot" to anonymous requests: go signed-in, and keep doing so for 10 minutes instead of failing first every time
            if 'not a bot' in str(e) and have:
                BLOCKED[0] = time.time() + 600
                info = ydl(fmt, True).extract_info(req['url'], download=False)
            else: raise
        if info.get('entries'): info = list(info['entries'])[0]
        out = {'id': req['id'], 'url': info['url'], 'page': info.get('webpage_url') or ''}
        best = pick(info, req.get('fmt'))
        if best == 'refused': out = {'id': req['id'], 'error': 'refused-403'}
        elif best: out['url'] = best
    except Exception as e:
        out = {'id': req['id'], 'error': str(e)[:300]}
    with lock:
        sys.stdout.write(json.dumps(out) + '\n'); sys.stdout.flush()
pool = ThreadPoolExecutor(6)
for line in sys.stdin:
    line = line.strip()
    if line: pool.submit(work, json.loads(line))
"#;
fn helper_start() -> bool {
    let _one = lk(&HELPER_START); if lk(&HELPER).is_some() { return true; }
    static RUN: AtomicU64 = AtomicU64::new(1); let run = RUN.fetch_add(1, Ordering::Relaxed);
    let Some(dir) = HELPER_DIR.get() else { return false };
    let script = dir.join("resolver.py"); if fs::write(&script, HELPER_PY).is_err() { return false; }
    let lib = ["bin/pylib", "../bin/pylib", "../../bin/pylib"].iter().map(std::path::Path::new).find(|p| p.exists()).and_then(|p| fs::canonicalize(p).ok());
    let mut cmd = Command::new("python3"); cmd.env("RI_COOKIES", dir.join("youtube-cookies.txt"));
    if let Some(l) = lib { cmd.env("PYTHONPATH", l); }
    let Ok(mut child) = cmd.arg("-u").arg(&script).stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null()).spawn() else { return false };
    let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else { return false };
    *lk(&HELPER) = Some((run, stdin));
    std::thread::spawn(move || {
        use std::io::BufRead;
        for line in std::io::BufReader::new(stdout).lines().map_while(Result::ok) {
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            let Some(id) = v["id"].as_u64() else { continue };
            let reply: Reply = match v["url"].as_str() { Some(u) => Ok((u.to_string(), v["page"].as_str().unwrap_or("").to_string())), None => Err(v["error"].as_str().unwrap_or("could not resolve").to_string()) };
            if let Some(tx) = pending().lock().unwrap_or_else(|e| e.into_inner()).remove(&id) { let _ = tx.send(reply); }
        }
        // helper died: fail everything waiting and let the next call start a new one
        let mine = { let mut g = lk(&HELPER); let m = g.as_ref().map(|h| h.0 == run).unwrap_or(false); if m { *g = None; } m };
        if mine { for (_, tx) in lk(pending()).drain() { let _ = tx.send(Err("resolver stopped".into())); } }
        let _ = child.wait();
    });
    true
}
fn resolve_helper(url: &str, fmt: Option<&str>) -> Reply {
    HELPER_USED.store(now(), Ordering::Relaxed);
    let off = lk(&HELPER).is_none(); if off && !helper_start() { return Err("no helper".into()); }
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed); let (tx, rx) = channel();
    pending().lock().unwrap_or_else(|e| e.into_inner()).insert(id, tx);
    let line = serde_json::json!({ "id": id, "url": url, "fmt": fmt, "ck": api_cooling() }).to_string() + "\n";
    {
        let mut g = HELPER.lock().unwrap_or_else(|e| e.into_inner());
        let ok = match g.as_mut() { Some((_, w)) => w.write_all(line.as_bytes()).is_ok() && w.flush().is_ok(), None => false };
        if !ok { *g = None; pending().lock().unwrap_or_else(|e| e.into_inner()).remove(&id); return Err("helper write failed".into()); }
    }
    match rx.recv_timeout(Duration::from_secs(60)) { Ok(r) => r, Err(_) => { pending().lock().unwrap_or_else(|e| e.into_inner()).remove(&id); Err("timed out".into()) } }
}
fn resolve_cli(url: &str) -> Reply {
    let o = Command::new(ytdlp()).args(["-f", "bestaudio[protocol^=http][ext=m4a]/bestaudio[protocol^=http]/bestaudio", "--js-runtimes", "node", "--no-playlist", "--no-warnings", "--print", "%(webpage_url)s", "-g", url]).output().map_err(|e| e.to_string())?;
    let out = String::from_utf8_lossy(&o.stdout); let mut l = out.lines();
    let (page, u) = (l.next().unwrap_or("").to_string(), l.next().unwrap_or("").to_string());
    if u.is_empty() { Err(String::from_utf8_lossy(&o.stderr).to_string()) } else { Ok((u, page)) }
}
// does this stream address serve audio? (2 bytes asked for; only a clear refusal counts as bad, a network hiccup is left to the player)
fn stream_ok(u: &str) -> bool {
    let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(8)).build();
    match agent.get(u).set("Range", "bytes=0-1").set("User-Agent", UA).call() { Ok(_) => true, Err(ureq::Error::Status(c, _)) => !(c == 401 || c == 403 || c == 404 || c == 410), Err(_) => true }
}
// Direct audio-only URL (no ad breaks, no video bytes), routed through the loopback proxy so the audio graph can read it.
async fn resolve_stream(url: String) -> Result<(String, String), String> { resolve_stream_q(url, None, true, false).await }
// quality: "low" (data saver, ~50-70 kbps Opus), "high" (~160 kbps Opus), anything else = standard (~128 kbps AAC)
static M4A_BAD_UNTIL: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
const OPUS_FMT: &str = "bestaudio[protocol^=http][acodec=opus]/bestaudio[protocol^=http]/bestaudio";
const LOW_FMT: &str = "worstaudio[protocol^=http][acodec=opus]/worstaudio[protocol^=http]/bestaudio";
fn audio_fmt(q: Option<&str>) -> Option<&'static str> {
    match q { Some("low") => Some("worstaudio[protocol^=http][acodec=opus]/worstaudio[protocol^=http]/bestaudio"), Some("high") => Some("bestaudio[protocol^=http][acodec=opus]/bestaudio[protocol^=http][ext=m4a]/bestaudio"), _ => None }
}
// The raw stream address of a page/video: the fast player API first; a song somebody is waiting for may also use yt-dlp (slower, tolerant).
fn resolve_raw_chain(url: &str, quality: Option<&str>, urgent: bool) -> Result<(String, String), String> {
    if let Some(vid) = yt_video_id(url) {
        if urgent || !api_cooling() {
            let t0 = std::time::Instant::now();
            match yt::audio(&vid, quality, None, urgent) {
                Ok(u) => { if let Some(d) = HELPER_DIR.get() { if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(d.join("ri.log")) { let _ = writeln!(f, "[{}] resolved in {} ms via player api, itag {}", now(), t0.elapsed().as_millis(), u.split(['?', '&']).find_map(|p| p.strip_prefix("itag=")).unwrap_or("?")); } }
                    return Ok((u, format!("https://www.youtube.com/watch?v={vid}"))); }
                Err(e) => { if let Some(d) = HELPER_DIR.get() { if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(d.join("ri.log")) { let _ = writeln!(f, "[{}] player api failed ({e}), using yt-dlp", now()); } } }
            }
        }
        // songs nobody is waiting for never use the slow yt-dlp path (it is what would pile up during a bot check)
        if !urgent { return Err("YouTube lookup unavailable for now (cooling down)".into()); }
    }
    let first = audio_fmt(quality);
    let m4a_bad = now() < M4A_BAD_UNTIL.load(Ordering::Relaxed);
    let mut plan: Vec<Option<&'static str>> = vec![if first.is_none() && m4a_bad { Some(OPUS_FMT) } else { first }, Some(OPUS_FMT), Some(LOW_FMT)];
    plan.dedup();
    let mut refused = false; let t_start = std::time::Instant::now();
    for (attempt, fmt) in plan.iter().enumerate() {
        let (u, page) = match resolve_helper(url, *fmt) {
            Ok(r) => r,
            Err(e) if e == "refused-403" => { refused = true; break; }   // every audio format was tested and refused: another extraction would only repeat it
            Err(_) => resolve_cli(url)?,
        };
        if !u.contains("googlevideo.com") || stream_ok(&u) {
            if let Some(d) = HELPER_DIR.get() { if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(d.join("ri.log")) { let _ = writeln!(f, "[{}] resolved in {} ms, itag {}, try {}", now(), t_start.elapsed().as_millis(), u.split(['?', '&']).find_map(|p| p.strip_prefix("itag=")).unwrap_or("?"), attempt + 1); } }
            return Ok((u, page));
        }
        refused = true; if fmt.is_none() { M4A_BAD_UNTIL.store(now() + 600, Ordering::Relaxed); }
        if let Some(d) = HELPER_DIR.get() { if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(d.join("ri.log")) { let _ = writeln!(f, "[{}] stream refused (403) on try {} ({}), trying another format", now(), attempt + 1, if fmt.is_none() { "m4a" } else { "opus" }); } }
    }
    Err(if refused { "YouTube refused this stream (403). Try again in a minute.".to_string() } else { "could not resolve".to_string() })
}
async fn resolve_stream_q(url: String, quality: Option<String>, urgent: bool, nodl: bool) -> Result<(String, String), String> {
    if let Some(d) = url.strip_prefix("direct:") {
        if let Some(p) = d.strip_prefix("file:") { return PORT.get().map(|port| (format!("http://127.0.0.1:{port}/f?p={}", enc(p)), String::new())).ok_or("local player is not ready".to_string()); }
        return Ok((prox(d), String::new()));
    }
    tauri::async_runtime::spawn_blocking(move || {
        if urgent { urgent_mark(5000); } else { yield_to_urgent(); }
        let (base, dur) = split_dur(&url); let mut url = base.to_string(); let mut match_ms = 0u128;
        if let Some(q) = url.strip_prefix("ytsearch1:") {          // "Artist Title audio" from Spotify / imports: use the real song entry (proper audio, lyrics, art)
            let q = q.trim_end_matches(" audio").trim().to_string();
            let tm = std::time::Instant::now(); if let Some(t) = ytm_match(&q, dur) { url = t.url; } match_ms = tm.elapsed().as_millis();
        }
        let qt = store::qtag(quality.as_deref()); let vid = yt_video_id(&url);
        // A song whose start is already on disk plays from there at once: no lookup, nothing to wait for.
        if let Some(v) = &vid { if store::head_ready(v, qt) {
            if let Some(r) = store::local_route(v, qt) { if let Some(d) = HELPER_DIR.get() { if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(d.join("ri.log")) { let _ = writeln!(f, "[{}] ready from disk (match {} ms)", now(), match_ms); } } if urgent && !nodl { store::fill_async(v, qt); } return Ok((r, format!("https://www.youtube.com/watch?v={v}"))); } } }
        let (u, page) = resolve_raw_chain(&url, quality.as_deref(), urgent)?;
        if let Some(v) = &vid { if u.contains("googlevideo.com") {                // YouTube songs are always answered by the local store: it fetches what is missing, refreshes dead addresses and keeps the file
            if store::note_source(v, qt, &u).is_some() { if !nodl { store::kick(v, qt, &u, urgent); } if let Some(r) = store::local_route(v, qt) { return Ok((r, page)); } } } }
        Ok((prox(&u), page))
    }).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn stream_url(_app: tauri::AppHandle, url: String) -> Result<String, String> { resolve_stream(url).await.map(|r| r.0) }
#[tauri::command]
async fn stream_info(url: String, quality: Option<String>, urgent: Option<bool>, nodl: Option<bool>) -> Result<Value, String> { resolve_stream_q(url, quality, urgent.unwrap_or(false), nodl.unwrap_or(false)).await.map(|(u, p)| serde_json::json!({ "url": u, "page": p })) }

// Import a playlist URL (YouTube / YT Music / SoundCloud) or a pasted "Artist - Title" list.
#[tauri::command]
async fn import_playlist(input: String) -> Result<Vec<Track>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let t = input.trim().to_string();
        if t.contains("open.spotify.com/") { return spotify_public(&t).map(|x| x.1); }
        if t.starts_with("http") {
            let src = if t.contains("soundcloud") { "soundcloud" } else { "youtube" };
            let o = Command::new(ytdlp()).args(["--flat-playlist", "--no-warnings", "-j", &t]).output().map_err(|e| e.to_string())?;
            Ok(parse_entries(&o.stdout, src))
        } else {
            let mut out = vec![];
            for line in t.lines().map(str::trim).filter(|l| !l.is_empty()).take(60) {
                if let Some(x) = run_search("ytsearch", line, 1, "youtube").into_iter().next() { out.push(x); }
            }
            Ok(out)
        }
    }).await.map_err(|e| e.to_string())?
}

fn state_path(app: &tauri::AppHandle) -> PathBuf {
    let d = app.path().app_data_dir().unwrap_or_else(|_| PathBuf::from("."));
    let _ = fs::create_dir_all(&d);
    d.join("library.json")
}

#[tauri::command]
fn load_state(app: tauri::AppHandle) -> String {
    let p = state_path(&app); let good = |t: &String| serde_json::from_str::<serde::de::IgnoredAny>(t).is_ok() && t.trim_start().starts_with('{');
    if let Some(t) = fs::read_to_string(&p).ok().filter(good) { let _ = fs::copy(&p, p.with_extension("json.bak")); return t; }
    if p.exists() { let _ = fs::copy(&p, p.with_extension("json.damaged")); flog("library file was damaged: using the copy from the last start"); }
    fs::read_to_string(p.with_extension("json.bak")).ok().filter(good).unwrap_or_else(|| "{}".into())
}

#[tauri::command]
fn save_state(app: tauri::AppHandle, data: String) -> Result<(), String> {
    write_atomic(&state_path(&app), data.as_bytes()).map_err(|e| e.to_string())
}


// ---------------------------------------------------------------- Spotify (PKCE, your own client id)
// Spotify audio is DRM-locked, so RI Music only reads your library from Spotify
// and plays each song as ad-free audio matched on YouTube at play time.
const SP_REDIRECT: &str = "http://127.0.0.1:8989/login";
// Your own "RI Music Desktop" app on developer.spotify.com (read-only scopes, PKCE: no secret is used or stored).
// your own id can be built in with RI_SPOTIFY_CLIENT_ID (see README); without it Settings asks for one
const SP_DEFAULT_ID: &str = match option_env!("RI_SPOTIFY_CLIENT_ID") { Some(s) => s, None => "" };

#[derive(Serialize, Deserialize, Default, Clone)]
struct Sp { client_id: String, access: String, refresh: String, exp: u64 }

fn now() -> u64 { SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) }
fn sp_path(app: &tauri::AppHandle) -> PathBuf { state_path(app).with_file_name("spotify.json") }
fn sp_load(app: &tauri::AppHandle) -> Option<Sp> { serde_json::from_str(&fs::read_to_string(sp_path(app)).ok()?).ok() }
fn sp_save(app: &tauri::AppHandle, s: &Sp) { let _ = fs::write(sp_path(app), serde_json::to_string(s).unwrap_or_default()); }

fn enc(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}
fn dec(s: &str) -> String {
    let b = s.as_bytes(); let mut o = vec![]; let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' { if let Some(v) = s.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok()) { o.push(v); i += 3; continue; } }
        o.push(if b[i] == b'+' { b' ' } else { b[i] }); i += 1;
    }
    String::from_utf8_lossy(&o).into_owned()
}
fn rand_bytes(n: usize) -> Vec<u8> { let mut v = vec![0u8; n]; if let Ok(mut f) = fs::File::open("/dev/urandom") { let _ = f.read_exact(&mut v); } v }

fn token_call(form: &[(&str, &str)]) -> Result<Value, String> {
    ureq::post("https://accounts.spotify.com/api/token").send_form(form).map_err(|e| e.to_string())?.into_json::<Value>().map_err(|e| e.to_string())
}
fn store_tokens(app: &tauri::AppHandle, client_id: &str, v: &Value, old_refresh: &str) -> Result<Sp, String> {
    let access = v["access_token"].as_str().ok_or("Spotify gave no access token")?.to_string();
    let refresh = v["refresh_token"].as_str().unwrap_or(old_refresh).to_string();
    let s = Sp { client_id: client_id.into(), access, refresh, exp: now() + v["expires_in"].as_u64().unwrap_or(3600) };
    sp_save(app, &s); Ok(s)
}
fn sp_token(app: &tauri::AppHandle) -> Result<String, String> {
    let s = sp_load(app).ok_or("Not signed in to Spotify")?;
    if now() + 30 < s.exp { return Ok(s.access); }
    let v = token_call(&[("grant_type", "refresh_token"), ("refresh_token", &s.refresh), ("client_id", &s.client_id)])?;
    Ok(store_tokens(app, &s.client_id, &v, &s.refresh)?.access)
}
fn sp_get(app: &tauri::AppHandle, url: &str) -> Result<Value, String> {
    let t = sp_token(app)?;
    ureq::get(url).set("Authorization", &format!("Bearer {t}")).call().map_err(|e| e.to_string())?.into_json::<Value>().map_err(|e| e.to_string())
}

#[tauri::command]
fn spotify_status(app: tauri::AppHandle) -> Value {
    let s = sp_load(&app);
    serde_json::json!({ "signed_in": s.as_ref().map(|x| !x.refresh.is_empty()).unwrap_or(false), "client_id": s.map(|x| x.client_id).filter(|c| !c.is_empty()).unwrap_or_else(|| SP_DEFAULT_ID.to_string()), "redirect": SP_REDIRECT })
}
#[tauri::command]
fn spotify_logout(app: tauri::AppHandle) { let _ = fs::remove_file(sp_path(&app)); }

// Shared browser sign-in: opens your browser, waits for the redirect back to 127.0.0.1:8989, returns the query.
fn parse_q(req: &str) -> std::collections::HashMap<String, String> {
    let target = req.lines().next().unwrap_or("").split(' ').nth(1).unwrap_or("");
    target.split_once('?').map(|x| x.1).unwrap_or("").split('&').filter_map(|p| p.split_once('=')).map(|(k, v)| (dec(k), dec(v))).collect()
}
fn open_browser(url: &str) { for c in ["xdg-open", "brave-browser", "brave"] { if Command::new(c).arg(url).spawn().is_ok() { return; } } }
const DONE_PAGE: &str = "<html><head><meta charset='utf-8'><title>RI Music</title></head><body style='margin:0;background:#050507;color:#fff;font-family:system-ui,sans-serif;display:grid;place-items:center;height:100vh;text-align:center'><div><div style='font-size:54px'>🎧</div><h2 style='margin:8px 0'>RI Music is connected</h2><p style='color:#999'>You can close this tab and go back to the app.</p></div><script>setTimeout(()=>window.close(),1800)</script></body></html>";
fn oauth_flow(url: &str, state: Option<&str>, key: &str) -> Result<std::collections::HashMap<String, String>, String> {
    let l = TcpListener::bind("127.0.0.1:8989").map_err(|e| format!("Port 8989 is busy: {e}"))?;
    l.set_nonblocking(true).map_err(|e| e.to_string())?;
    open_browser(url);
    let start = Instant::now();
    loop {
        if start.elapsed() > Duration::from_secs(240) { return Err("Sign-in timed out".into()); }
        match l.accept() {
            Ok((mut st, _)) => {
                let _ = st.set_nonblocking(false); let _ = st.set_read_timeout(Some(Duration::from_secs(3)));
                let mut buf = [0u8; 8192]; let n = st.read(&mut buf).unwrap_or(0);
                let m = parse_q(&String::from_utf8_lossy(&buf[..n]));
                let ok = (m.contains_key(key) || m.contains_key("error")) && state.map(|s| m.get("state").map(|x| x.as_str()) == Some(s)).unwrap_or(true);
                let (code, body) = if ok { ("200 OK", DONE_PAGE) } else { ("404 Not Found", "") };
                let _ = st.write_all(format!("HTTP/1.1 {code}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes());
                if ok { return Ok(m); }
            }
            Err(_) => std::thread::sleep(Duration::from_millis(150)),
        }
    }
}

// Fullscreen video: a see-through window makes the compositor blend the video with whatever is behind it (flicker, lag). Go solid black while it is fullscreen.
#[tauri::command]
fn set_opaque(app: tauri::AppHandle, on: bool) -> Result<(), String> {
    use tauri::Manager;
    let c = if on { tauri::window::Color(0, 0, 0, 255) } else { tauri::window::Color(0, 0, 0, 0) };
    let w = app.get_webview_window("main").ok_or("no window")?;
    w.set_background_color(Some(c)).map_err(|e| e.to_string())
}
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    const OK: [&str; 7] = ["developer.spotify.com", "console.cloud.google.com", "www.last.fm", "discord.com", "listenbrainz.org", "accounts.spotify.com", "www.spotify.com"];
    match host_of(&url) { Some(h) if OK.contains(&h.as_str()) => { open_browser(&url); Ok(()) } _ => Err("That link is not allowed".into()) }
}

#[tauri::command]
async fn spotify_login(app: tauri::AppHandle, client_id: String) -> Result<(), String> {
    let client_id = client_id.trim().to_string();
    if client_id.len() < 20 { return Err("Paste your Spotify Client ID first".into()); }
    tauri::async_runtime::spawn_blocking(move || {
        let verifier = B64.encode(rand_bytes(48));
        let challenge = B64.encode(Sha256::digest(verifier.as_bytes()));
        let state = B64.encode(rand_bytes(12));
        let scope = "playlist-read-private playlist-read-collaborative user-library-read";
        let url = format!("https://accounts.spotify.com/authorize?client_id={}&response_type=code&redirect_uri={}&scope={}&state={}&code_challenge_method=S256&code_challenge={}",
            enc(&client_id), enc(SP_REDIRECT), enc(scope), enc(&state), enc(&challenge));
        let m = oauth_flow(&url, Some(&state), "code")?;
        if let Some(e) = m.get("error") { return Err(format!("Spotify: {e}")); }
        let code = m.get("code").ok_or("Spotify returned no code")?;
        let v = token_call(&[("grant_type", "authorization_code"), ("code", code), ("redirect_uri", SP_REDIRECT), ("client_id", &client_id), ("code_verifier", &verifier)])?;
        store_tokens(&app, &client_id, &v, "")?; Ok(())
    }).await.map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------- Google / YouTube (OAuth + PKCE, your own client)
#[derive(Serialize, Deserialize, Default, Clone)]
struct Gg { client_id: String, client_secret: String, access: String, refresh: String, exp: u64 }
fn gg_path(app: &tauri::AppHandle) -> PathBuf { state_path(app).with_file_name("google.json") }
fn gg_load(app: &tauri::AppHandle) -> Option<Gg> { serde_json::from_str(&fs::read_to_string(gg_path(app)).ok()?).ok() }
fn gg_save(app: &tauri::AppHandle, g: &Gg) { let _ = fs::write(gg_path(app), serde_json::to_string(g).unwrap_or_default()); }
fn gg_post(form: &[(&str, &str)]) -> Result<Value, String> {
    match ureq::post("https://oauth2.googleapis.com/token").send_form(form) {
        Ok(r) => r.into_json::<Value>().map_err(|e| e.to_string()),
        Err(ureq::Error::Status(_, r)) => { let v: Value = r.into_json().unwrap_or_default(); Err(v["error_description"].as_str().or(v["error"].as_str()).unwrap_or("Google refused the request").to_string()) }
        Err(e) => Err(e.to_string()),
    }
}
fn gg_token(app: &tauri::AppHandle) -> Result<String, String> {
    let mut g = gg_load(app).ok_or("Not signed in to Google")?;
    if now() + 30 < g.exp { return Ok(g.access); }
    let v = gg_post(&[("grant_type", "refresh_token"), ("refresh_token", &g.refresh), ("client_id", &g.client_id), ("client_secret", &g.client_secret)])?;
    g.access = v["access_token"].as_str().ok_or("Google gave no access token")?.to_string(); g.exp = now() + v["expires_in"].as_u64().unwrap_or(3600);
    gg_save(app, &g); Ok(g.access)
}
fn gg_get(app: &tauri::AppHandle, url: &str) -> Result<Value, String> {
    let t = gg_token(app)?;
    match ureq::get(url).set("Authorization", &format!("Bearer {t}")).call() {
        Ok(r) => r.into_json::<Value>().map_err(|e| e.to_string()),
        Err(ureq::Error::Status(c, r)) => { let v: Value = r.into_json().unwrap_or_default(); Err(format!("Google {c}: {}", v["error"]["message"].as_str().unwrap_or("request failed"))) }
        Err(e) => Err(e.to_string()),
    }
}
#[tauri::command]
fn google_status(app: tauri::AppHandle) -> Value { let g = gg_load(&app); serde_json::json!({ "signed_in": g.as_ref().map(|x| !x.refresh.is_empty()).unwrap_or(false), "client_id": g.as_ref().map(|x| x.client_id.clone()).unwrap_or_default(), "client_secret": g.map(|x| x.client_secret).unwrap_or_default() }) }
#[tauri::command]
fn google_logout(app: tauri::AppHandle) { let _ = fs::remove_file(gg_path(&app)); }
#[tauri::command]
async fn google_login(app: tauri::AppHandle, client_id: String, client_secret: String) -> Result<(), String> {
    let (cid, sec) = (client_id.trim().to_string(), client_secret.trim().to_string());
    if cid.len() < 20 || sec.len() < 10 { return Err("Paste your Google Client ID and Client secret first".into()); }
    tauri::async_runtime::spawn_blocking(move || {
        let redirect = "http://127.0.0.1:8989/google";
        let verifier = B64.encode(rand_bytes(48)); let challenge = B64.encode(Sha256::digest(verifier.as_bytes())); let state = B64.encode(rand_bytes(12));
        let url = format!("https://accounts.google.com/o/oauth2/v2/auth?client_id={}&redirect_uri={}&response_type=code&scope={}&state={}&code_challenge_method=S256&code_challenge={}&access_type=offline&prompt=consent",
            enc(&cid), enc(redirect), enc("https://www.googleapis.com/auth/youtube.readonly"), enc(&state), enc(&challenge));
        let m = oauth_flow(&url, Some(&state), "code")?;
        if let Some(e) = m.get("error") { return Err(format!("Google: {e}")); }
        let code = m.get("code").ok_or("Google returned no code")?;
        let v = gg_post(&[("grant_type", "authorization_code"), ("code", code), ("redirect_uri", redirect), ("client_id", &cid), ("client_secret", &sec), ("code_verifier", &verifier)])?;
        let g = Gg { client_id: cid, client_secret: sec, access: v["access_token"].as_str().ok_or("Google gave no access token")?.into(), refresh: v["refresh_token"].as_str().ok_or("Google gave no refresh token")?.into(), exp: now() + v["expires_in"].as_u64().unwrap_or(3600) };
        gg_save(&app, &g); Ok(())
    }).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn google_library(app: tauri::AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut out = vec![];
        let ch = gg_get(&app, "https://www.googleapis.com/youtube/v3/channels?part=contentDetails&mine=true")?;
        if let Some(id) = ch["items"][0]["contentDetails"]["relatedPlaylists"]["likes"].as_str() { out.push(serde_json::json!({ "id": id, "name": "Liked videos (YouTube)", "image": "", "count": 0 })); }
        let base = "https://www.googleapis.com/youtube/v3/playlists?part=snippet,contentDetails&mine=true&maxResults=50";
        let mut url = base.to_string();
        loop {
            let v = gg_get(&app, &url)?;
            for p in v["items"].as_array().cloned().unwrap_or_default() {
                out.push(serde_json::json!({ "id": p["id"], "name": p["snippet"]["title"], "image": p["snippet"]["thumbnails"]["medium"]["url"], "count": p["contentDetails"]["itemCount"].as_u64().unwrap_or(0) }));
            }
            match v["nextPageToken"].as_str() { Some(t) if out.len() < 200 => url = format!("{base}&pageToken={t}"), _ => break }
        }
        Ok(Value::Array(out))
    }).await.map_err(|e| e.to_string())?
}
fn iso_dur(s: &str) -> f64 {
    let (mut n, mut cur) = (0.0, String::new());
    for c in s.chars() { match c { '0'..='9' => cur.push(c), 'H' => { n += cur.parse::<f64>().unwrap_or(0.0) * 3600.0; cur.clear() } 'M' => { n += cur.parse::<f64>().unwrap_or(0.0) * 60.0; cur.clear() } 'S' => { n += cur.parse::<f64>().unwrap_or(0.0); cur.clear() } _ => cur.clear() } }
    n
}
#[tauri::command]
async fn google_tracks(app: tauri::AppHandle, id: String) -> Result<Vec<Track>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let base = format!("https://www.googleapis.com/youtube/v3/playlistItems?part=snippet&maxResults=50&playlistId={}", enc(&id));
        let (mut url, mut out) = (base.clone(), Vec::<Track>::new());
        loop {
            let v = gg_get(&app, &url)?;
            for it in v["items"].as_array().cloned().unwrap_or_default() {
                let sn = &it["snippet"]; let title = sn["title"].as_str().unwrap_or("");
                let vid = sn["resourceId"]["videoId"].as_str().unwrap_or("");
                if vid.is_empty() || title == "Deleted video" || title == "Private video" { continue; }
                let artist = sn["videoOwnerChannelTitle"].as_str().unwrap_or("").trim_end_matches(" - Topic").to_string();
                out.push(Track { id: format!("youtube:{vid}"), title: title.into(), artist, duration: 0.0, thumb: sn["thumbnails"]["medium"]["url"].as_str().map(String::from).unwrap_or_else(|| format!("https://i.ytimg.com/vi/{vid}/mqdefault.jpg")), source: "youtube".into(), url: format!("https://www.youtube.com/watch?v={vid}") });
            }
            match v["nextPageToken"].as_str() { Some(t) if out.len() < 500 => url = format!("{base}&pageToken={t}"), _ => break }
        }
        for chunk in out.chunks_mut(50) {
            let ids: Vec<String> = chunk.iter().map(|t| t.id.trim_start_matches("youtube:").to_string()).collect();
            if let Ok(v) = gg_get(&app, &format!("https://www.googleapis.com/youtube/v3/videos?part=contentDetails&id={}", ids.join(","))) {
                for it in v["items"].as_array().cloned().unwrap_or_default() {
                    let vid = it["id"].as_str().unwrap_or("");
                    if let Some(t) = chunk.iter_mut().find(|t| t.id == format!("youtube:{vid}")) { t.duration = iso_dur(it["contentDetails"]["duration"].as_str().unwrap_or("")); }
                }
            }
        }
        Ok(out)
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn spotify_library(app: tauri::AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut out = vec![];
        let liked = sp_get(&app, "https://api.spotify.com/v1/me/tracks?limit=1").ok().and_then(|v| v["total"].as_u64()).unwrap_or(0);
        out.push(serde_json::json!({ "id": "liked", "name": "Liked Songs (Spotify)", "image": "", "count": liked }));
        let mut url = "https://api.spotify.com/v1/me/playlists?limit=50".to_string();
        loop {
            let v = sp_get(&app, &url)?;
            for p in v["items"].as_array().cloned().unwrap_or_default() {
                out.push(serde_json::json!({ "id": p["id"], "name": p["name"], "image": p["images"][0]["url"], "count": p["tracks"]["total"].as_u64().or(p["items"]["total"].as_u64()).unwrap_or(0) }));
            }
            match v["next"].as_str() { Some(n) if out.len() < 300 => url = n.to_string(), _ => break }
        }
        Ok(Value::Array(out))
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn spotify_tracks(app: tauri::AppHandle, id: String) -> Result<Vec<Track>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut url = if id == "liked" { "https://api.spotify.com/v1/me/tracks?limit=50".to_string() } else { format!("https://api.spotify.com/v1/playlists/{id}/tracks?limit=100") };
        let mut out = vec![];
        let mut first = true;
        loop {
            let v = match sp_get(&app, &url) {
                Ok(v) => v,
                // Spotify blocks apps from reading playlists it made itself (Top 50, Mixes) and ones you only follow: use the public page instead
                Err(e) if first && id != "liked" && (e.contains("403") || e.contains("404")) => {
                    return spotify_public(&format!("https://open.spotify.com/playlist/{id}")).map(|x| x.1)
                        .map_err(|_| "Spotify does not share this playlist with apps (it is made by Spotify or private). Make it public, or paste its link in Sources > Spotify.".to_string());
                }
                Err(e) => return Err(e),
            };
            first = false;
            for it in v["items"].as_array().cloned().unwrap_or_default() {
                let t = if it["track"].is_object() { &it["track"] } else { &it["item"] };
                let name = t["name"].as_str().unwrap_or("");
                if name.is_empty() { continue; }
                let artist = t["artists"].as_array().map(|a| a.iter().filter_map(|x| x["name"].as_str()).collect::<Vec<_>>().join(", ")).unwrap_or_default();
                let first = t["artists"][0]["name"].as_str().unwrap_or("");
                out.push(Track {
                    id: format!("sp:{}", t["id"].as_str().unwrap_or(name)), title: name.into(), artist,
                    duration: t["duration_ms"].as_f64().unwrap_or(0.0) / 1000.0,
                    thumb: t["album"]["images"][1]["url"].as_str().or(t["album"]["images"][0]["url"].as_str()).unwrap_or("").into(),
                    source: "spotify".into(), url: format!("ytsearch1:{first} {name} audio#d={}", (t["duration_ms"].as_f64().unwrap_or(0.0) / 1000.0).round() as i64),
                });
            }
            match v["next"].as_str() { Some(n) if out.len() < 600 => url = n.to_string(), _ => break }
        }
        Ok(out)
    }).await.map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------- local audio proxy
// Streams allowed audio hosts to the webview with CORS headers so the Web Audio
// graph (equalizer, visualizer, normalizer) is allowed to read the samples.
static PORT: OnceLock<u16> = OnceLock::new();
const PROXY_HOSTS: [&str; 4] = ["googlevideo.com", "sndcdn.com", "soundcloud.com", "youtube.com"];
fn host_of(u: &str) -> Option<String> { Some(u.strip_prefix("https://")?.split(['/', '?', ':']).next()?.to_lowercase()) }
fn host_any(u: &str) -> Option<String> {
    let r = u.strip_prefix("https://").or_else(|| u.strip_prefix("http://"))?;
    Some(r.split(['/', '?', '#']).next()?.rsplit('@').next()?.split(':').next()?.to_lowercase())
}
static EXTRA_HOSTS: Mutex<Vec<String>> = Mutex::new(Vec::new());
static ROOTS: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());
fn allowed(u: &str) -> bool {
    if host_of(u).map(|h| PROXY_HOSTS.iter().any(|d| h == *d || h.ends_with(&format!(".{d}")))).unwrap_or(false) { return true; }
    host_any(u).map(|h| EXTRA_HOSTS.lock().map(|l| l.contains(&h)).unwrap_or(false)).unwrap_or(false)
}
fn prox(u: &str) -> String { match PORT.get() { Some(p) if allowed(u) => format!("http://127.0.0.1:{p}/s?u={}", enc(u)), _ => u.to_string() } }

fn start_proxy() {
    let Ok(l) = TcpListener::bind("127.0.0.1:0") else { return };
    let _ = PORT.set(l.local_addr().map(|a| a.port()).unwrap_or(0));
    std::thread::spawn(move || { for s in l.incoming() { match s { Ok(s) => { std::thread::spawn(move || proxy_conn(s)); } Err(_) => std::thread::sleep(Duration::from_millis(200)) } } });
}
fn proxy_conn(mut s: TcpStream) {
    let _ = s.set_read_timeout(Some(Duration::from_secs(15)));
    let (mut buf, mut tmp) = (Vec::new(), [0u8; 2048]);
    while !buf.windows(4).any(|w| w == b"\r\n\r\n") && buf.len() < 16384 {
        match s.read(&mut tmp) { Ok(0) | Err(_) => return, Ok(n) => buf.extend_from_slice(&tmp[..n]) }
    }
    let head = String::from_utf8_lossy(&buf).to_string();
    let mut lines = head.lines(); let first = lines.next().unwrap_or("");
    let (mut range, mut origin) = (None, None);
    for l in lines {
        let low = l.to_lowercase();
        if low.starts_with("range:") { range = Some(l[6..].trim().to_string()); }
        if low.starts_with("origin:") { origin = Some(l[7..].trim().to_string()); }
    }
    // only the app's own webview may read responses
    let cors = match origin.as_deref() {
        Some(o) if o.starts_with("tauri://") || o.contains("tauri.localhost") => format!("Access-Control-Allow-Origin: {o}\r\nAccess-Control-Allow-Headers: range\r\nAccess-Control-Expose-Headers: content-length, content-range\r\n"),
        _ => String::new(),
    };
    let method = first.split(' ').next().unwrap_or("");
    let reply = |s: &mut TcpStream, code: &str| { let _ = s.write_all(format!("HTTP/1.1 {code}\r\n{cors}Content-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()); };
    if method == "OPTIONS" { reply(&mut s, "204 No Content"); return; }
    let target = first.split(' ').nth(1).unwrap_or("");
    if target.starts_with("/f?") { let p = target.split("p=").nth(1).map(dec).unwrap_or_default(); serve_file(&mut s, &p, range, &cors, method == "HEAD"); return; }
    if target.starts_with("/a?") { let v = target.split("v=").nth(1).unwrap_or("").split('&').next().unwrap_or("").to_string(); let q = target.split("q=").nth(1).unwrap_or("std").split('&').next().unwrap_or("std").to_string(); store::serve(&mut s, &v, &q, range, &cors, method == "HEAD"); return; }
    if target.starts_with("/sp?") { let id = target.split("id=").nth(1).unwrap_or("").split('&').next().unwrap_or("").to_string(); serve_spotify(&mut s, &id, range, &cors, method == "HEAD"); return; }
    let u = target.split("u=").nth(1).map(dec).unwrap_or_default();
    if target.starts_with("/r?") { if RADIO_OK.lock().map(|l| l.contains(&u)).unwrap_or(false) { serve_radio(&mut s, &u, &cors, method == "HEAD"); } else { reply(&mut s, "403 Forbidden"); } return; }
    if !allowed(&u) { reply(&mut s, "403 Forbidden"); return; }
    // YouTube throttles one long download but not short ranged ones (what yt-dlp and ytm-rs do): serve it in chunks
    if host_of(&u).map(|h| h.ends_with("googlevideo.com")).unwrap_or(false) {
        if let Some(total) = u.split(['?', '&']).find_map(|p| p.strip_prefix("clen=")).and_then(|v| v.parse::<u64>().ok()) { serve_chunked(&mut s, &u, total, range, &cors, method == "HEAD"); return; }
    }
    let agent = ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(10)).build();
    let mut req = agent.get(&u).set("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36");
    if let Some(r) = &range { req = req.set("Range", r); }
    let resp = match req.call() { Ok(r) => r, Err(ureq::Error::Status(_, r)) => r, Err(_) => { reply(&mut s, "502 Bad Gateway"); return; } };
    let code = resp.status();
    if code != 200 && code != 206 || resp.header("Content-Type").map(|c| !c.starts_with("audio") && !c.starts_with("video") && !c.starts_with("application/octet")).unwrap_or(true) {
        if let Some(d) = HELPER_DIR.get() { if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(d.join("ri.log")) { let _ = writeln!(f, "[{}] proxy: upstream {} type={:?} range={:?} host={}", now(), code, resp.header("Content-Type"), range, host_of(&u).unwrap_or_default()); } }
    }
    let reason = match code { 200 => "OK", 206 => "Partial Content", 416 => "Range Not Satisfiable", _ => "Upstream" };
    let mut h = format!("HTTP/1.1 {code} {reason}\r\n{cors}Connection: close\r\nAccept-Ranges: bytes\r\n");
    for k in ["Content-Type", "Content-Length", "Content-Range"] { if let Some(v) = resp.header(k) { h.push_str(&format!("{k}: {v}\r\n")); } }
    h.push_str("\r\n");
    if s.write_all(h.as_bytes()).is_err() || method == "HEAD" { return; }
    let _ = std::io::copy(&mut resp.into_reader(), &mut s);
}

// ---- clicks come first ----
// While you are waiting for a song (a click, a skip), background work (warm-ups, audio downloads, matching) pauses, so the song has the connection to itself.
static URGENT_UNTIL: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
fn now_ms() -> u64 { SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0) }
fn urgent_mark(ms: u64) { URGENT_UNTIL.fetch_max(now_ms() + ms, Ordering::Relaxed); }
fn yield_to_urgent() { let mut w = 0; while now_ms() < URGENT_UNTIL.load(Ordering::Relaxed) && w < 6000 { std::thread::sleep(Duration::from_millis(80)); w += 80; } }
// one connection pool for every proxied googlevideo request: no new TLS handshake per request
// Without a read timeout one silent server used to block a download for good.
fn shared_agent() -> ureq::Agent { static A: OnceLock<ureq::Agent> = OnceLock::new(); A.get_or_init(|| ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(5)).timeout_read(Duration::from_secs(8)).max_idle_connections_per_host(8).build()).clone() }
// Same, but gives up on a silent connection after 3 s: used for the first try, so a connection that died quietly is replaced fast.
fn quick_agent() -> ureq::Agent { static A: OnceLock<ureq::Agent> = OnceLock::new(); A.get_or_init(|| ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(3)).timeout_read(Duration::from_secs(3)).max_idle_connections_per_host(8).build()).clone() }
fn serve_chunked(s: &mut TcpStream, u: &str, total: u64, range: Option<String>, cors: &str, head: bool) {
    let (mut start, mut end) = (0u64, total.saturating_sub(1));
    if let Some(spec) = range.as_deref().and_then(|r| r.strip_prefix("bytes=")) {
        let mut it = spec.splitn(2, '-'); let a = it.next().and_then(|x| x.parse::<u64>().ok()); let b = it.next().and_then(|x| x.parse::<u64>().ok());
        match (a, b) { (Some(a), Some(b)) => { start = a; end = b.min(end); } (Some(a), None) => start = a, (None, Some(n)) => start = total.saturating_sub(n), _ => {} }
    }
    if start > end { let _ = s.write_all(format!("HTTP/1.1 416 Range Not Satisfiable\r\n{cors}Content-Range: bytes */{total}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()); return; }
    let base = u.split('&').filter(|p| !p.starts_with("range=")).collect::<Vec<_>>().join("&");
    let mime = base.split(['?', '&']).find_map(|p| p.strip_prefix("mime=")).map(dec).unwrap_or_else(|| "application/octet-stream".into());
    let mut h = format!("HTTP/1.1 {}\r\n{cors}Content-Type: {mime}\r\nAccept-Ranges: bytes\r\nContent-Length: {}\r\nConnection: close\r\n", if range.is_some() { "206 Partial Content" } else { "200 OK" }, end - start + 1);
    if range.is_some() { h.push_str(&format!("Content-Range: bytes {start}-{end}/{total}\r\n")); }
    h.push_str("\r\n");
    if s.write_all(h.as_bytes()).is_err() || head { return; }
    // a helper thread downloads ahead (up to 3 blocks) while this one writes to the player, so the network never waits on playback and vice versa
    let big = mime.starts_with("video");
    let (tx, rx) = std::sync::mpsc::sync_channel::<Vec<u8>>(64);          // pieces of at most 64 KB, passed on the moment they arrive
    let url0 = base.clone(); urgent_mark(if big { 4000 } else { 1500 });      // background downloads leave the line free for the start
    let worker = std::thread::spawn(move || {
        let (mut pos, mut size, mut bad) = (start, 196_608u64, 0u32);
        while pos <= end {
            let ce = (pos + size - 1).min(end); let mut gone = false;
            let (got, r) = yt::gv_stream(&url0, pos, ce, &mut |p| { gone = tx.send(p.to_vec()).is_err(); !gone });
            pos += got; if gone { return; }
            match r {
                Ok(()) => { bad = 0; size = if big { 3_145_728 } else { 1_572_864 }; }
                Err(e) => { if got > 0 { bad = 0; } bad += 1; if bad > 4 || matches!(e, yt::GvErr::Refused) { flog(&format!("proxy: stream stopped answering at {pos} of {total}")); return; } std::thread::sleep(Duration::from_millis(200 << bad)); }
            }
        }
    });
    let t0 = std::time::Instant::now(); let mut sent = 0usize; let mut closed = false; let mut first_ms = 0u128;
    while let Ok(chunk) = rx.recv() { if first_ms == 0 { first_ms = t0.elapsed().as_millis().max(1); } if s.write_all(&chunk).is_err() { closed = true; break; } sent += chunk.len(); }
    if !big && first_ms > 350 { if let Some(d) = HELPER_DIR.get() { if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(d.join("ri.log")) { let _ = writeln!(f, "[{}] proxy audio: first bytes took {} ms (range from {})", now(), first_ms, start); } } }
    drop(rx); let _ = worker.join();
    if big { if let Some(d) = HELPER_DIR.get() { if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(d.join("ri.log")) { let _ = writeln!(f, "[{}] proxy video: bytes {}-{} sent {} in {} ms{}", now(), start, end, sent, t0.elapsed().as_millis(), if closed { " (player closed it)" } else { "" }); } } }
}

// ---------------------------------------------------------------- internet radio (Radio Browser directory, radio-browser.info)
// Free public directory, no key. Streams go through the local proxy so http:// stations play inside the
// webview and the song title the station sends inside its stream (ICY metadata) can be read out.
const RB_HOSTS: [&str; 4] = ["de1.api.radio-browser.info", "de2.api.radio-browser.info", "fi1.api.radio-browser.info", "nl1.api.radio-browser.info"];
static RB_BEST: Mutex<usize> = Mutex::new(0);
static RADIO_OK: Mutex<Vec<String>> = Mutex::new(Vec::new());        // stream URLs the app asked to play (the proxy plays nothing else)
static RADIO_NOW: Mutex<(u64, String)> = Mutex::new((0, String::new()));   // (connection id, current song title)
static RADIO_CONN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
fn rb_get(path: &str) -> Result<Value, String> {
    let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(8)).build();
    let start = *RB_BEST.lock().unwrap_or_else(|e| e.into_inner()); let mut last = String::new();
    for k in 0..RB_HOSTS.len() {
        let i = (start + k) % RB_HOSTS.len();
        match agent.get(&format!("https://{}{path}", RB_HOSTS[i])).set("User-Agent", "RIMusic/0.1 (personal desktop player)").call() {
            Ok(r) => { *RB_BEST.lock().unwrap_or_else(|e| e.into_inner()) = i; return r.into_json::<Value>().map_err(|e| e.to_string()); }
            Err(e) => last = e.to_string(),
        }
    }
    Err(format!("radio directory unreachable: {last}"))
}
fn station(v: &Value) -> Option<Value> {
    let uuid = v["stationuuid"].as_str()?; let url = v["url_resolved"].as_str().filter(|u| !u.is_empty()).or(v["url"].as_str())?;
    let name = v["name"].as_str()?.trim(); if name.is_empty() { return None; }
    let tags: Vec<&str> = v["tags"].as_str().unwrap_or("").split(',').map(str::trim).filter(|t| !t.is_empty()).take(3).collect();
    let country = v["country"].as_str().unwrap_or("").trim();
    let sub = [country.to_string(), tags.join(", ")].into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" · ");
    Some(serde_json::json!({ "id": format!("radio:{uuid}"), "title": name, "artist": sub, "thumb": v["favicon"].as_str().unwrap_or(""), "source": "radio", "url": url, "duration": 0,
        "hls": v["hls"].as_i64().unwrap_or(0) == 1 || url.contains(".m3u8"), "bitrate": v["bitrate"].as_i64().unwrap_or(0), "codec": v["codec"].as_str().unwrap_or(""),
        "cc": v["countrycode"].as_str().unwrap_or(""), "home": v["homepage"].as_str().unwrap_or(""), "clicks": v["clickcount"].as_i64().unwrap_or(0) }))
}
fn rb_stations(q: &str) -> Result<Vec<Value>, String> { Ok(rb_get(&format!("/json/stations/search?hidebroken=true&{q}"))?.as_array().map(|a| a.iter().filter_map(station).collect()).unwrap_or_default()) }
#[tauri::command]
async fn radio_search(query: Option<String>, country: Option<String>, tag: Option<String>, order: Option<String>, limit: Option<u32>) -> Result<Vec<Value>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let n = limit.unwrap_or(60).clamp(1, 200);
        let ord = match order.as_deref() { Some("random") => "order=random".to_string(), Some("votes") => "order=votes&reverse=true".into(), _ => "order=clickcount&reverse=true".into() };
        let mut base = format!("limit={n}&{ord}");
        if let Some(c) = country.filter(|c| !c.is_empty()) { base += &format!("&countrycode={}", enc(&c)); }
        if let Some(t) = tag.filter(|t| !t.is_empty()) { base += &format!("&tag={}", enc(&t)); }
        let q = query.unwrap_or_default(); let q = q.trim();
        if q.is_empty() { return rb_stations(&base); }
        // a word like "jazz" is usually a genre, a word like "kiss fm" a station name: ask for both and merge
        let (a, b) = (rb_stations(&format!("{base}&name={}", enc(q))), rb_stations(&format!("{base}&tag={}", enc(&q.to_lowercase()))));
        if a.is_err() && b.is_err() { return a; }
        let mut seen = std::collections::HashSet::new(); let mut out: Vec<Value> = vec![];
        for s in a.unwrap_or_default().into_iter().chain(b.unwrap_or_default()) { if seen.insert(s["id"].as_str().unwrap_or("").to_string()) { out.push(s); } }
        out.sort_by_key(|s| std::cmp::Reverse(s["clicks"].as_i64().unwrap_or(0)));
        out.truncate(n as usize); Ok(out)
    }).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn radio_facets() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let tags = rb_get("/json/tags?order=stationcount&reverse=true&hidebroken=true&limit=40")?;
        let countries = rb_get("/json/countries?order=stationcount&reverse=true&hidebroken=true")?;
        let pick = |v: &Value, key: &str| v.as_array().map(|a| a.iter().filter_map(|x| Some(serde_json::json!([x[key].as_str()?, x["name"].as_str()?, x["stationcount"].as_i64().unwrap_or(0)]))).collect::<Vec<_>>()).unwrap_or_default();
        Ok(serde_json::json!({ "tags": pick(&tags, "name"), "countries": pick(&countries, "iso_3166_1") }))
    }).await.map_err(|e| e.to_string())?
}
// tells the directory a station was played (their popularity ranking depends on it)
#[tauri::command]
fn radio_click(id: String) { let uuid: String = id.trim_start_matches("radio:").chars().filter(|c| c.is_ascii_hexdigit() || *c == '-').collect(); std::thread::spawn(move || { let _ = rb_get(&format!("/json/url/{uuid}")); }); }
#[tauri::command]
fn radio_play(url: String, hls: bool) -> Result<String, String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) { return Err("not a web stream".into()); }
    *RADIO_NOW.lock().unwrap_or_else(|e| e.into_inner()) = (0, String::new());
    if hls { return Ok(url); }   // playlists of segments: the player fetches those itself
    { let mut l = RADIO_OK.lock().unwrap_or_else(|e| e.into_inner()); l.retain(|u| u != &url); l.push(url.clone()); let n = l.len(); if n > 40 { l.drain(..n - 40); } }
    match PORT.get() { Some(p) => Ok(format!("http://127.0.0.1:{p}/r?n={}&u={}", now(), enc(&url))), None => Ok(url) }
}
#[tauri::command]
fn radio_now() -> String { RADIO_NOW.lock().unwrap_or_else(|e| e.into_inner()).1.clone() }
fn icy_title(meta: &[u8]) -> Option<String> {
    let s = match std::str::from_utf8(meta) { Ok(s) => s.to_string(), Err(_) => meta.iter().map(|&b| b as char).collect() };   // old stations send Latin-1
    let i = s.find("StreamTitle='")? + 13; let rest = &s[i..];
    let t = rest.find("';").map(|j| &rest[..j]).unwrap_or(rest.trim_end_matches(['\0', '\'', ';'])).trim();
    Some(t.to_string())
}
fn serve_radio(s: &mut TcpStream, u: &str, cors: &str, head: bool) {
    let agent = ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(10)).timeout_read(Duration::from_secs(20)).build();
    let resp = match agent.get(u).set("User-Agent", UA).set("Icy-MetaData", "1").call() {
        Ok(r) => r,
        Err(e) => { let _ = s.write_all(format!("HTTP/1.1 502 Bad Gateway\r\n{cors}Content-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()); if let Some(d) = HELPER_DIR.get() { if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(d.join("ri.log")) { let _ = writeln!(f, "[{}] radio: {} -> {e}", now(), host_any(u).unwrap_or_default()); } } return; }
    };
    let metaint = resp.header("icy-metaint").and_then(|v| v.trim().parse::<usize>().ok()).filter(|&n| n > 0 && n <= 1 << 20);
    let ctype = resp.header("Content-Type").filter(|c| !c.is_empty()).unwrap_or("audio/mpeg").to_string();
    if s.write_all(format!("HTTP/1.1 200 OK\r\n{cors}Content-Type: {ctype}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n").as_bytes()).is_err() || head { return; }
    let id = RADIO_CONN.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;   // the newest connection owns the title
    let mut r = resp.into_reader();
    let Some(n) = metaint else { let _ = std::io::copy(&mut r, s); return; };
    let (mut audio, mut meta) = (vec![0u8; n], vec![0u8; 4080]);
    loop {
        if r.read_exact(&mut audio).is_err() || s.write_all(&audio).is_err() { return; }
        let mut len = [0u8; 1]; if r.read_exact(&mut len).is_err() { return; }
        let m = len[0] as usize * 16; if m == 0 { continue; }
        if r.read_exact(&mut meta[..m]).is_err() { return; }
        if id != RADIO_CONN.load(std::sync::atomic::Ordering::SeqCst) { continue; }
        if let Some(t) = icy_title(&meta[..m]) { *RADIO_NOW.lock().unwrap_or_else(|e| e.into_inner()) = (id, t); }
    }
}

// ---------------------------------------------------------------- diagnostics
#[tauri::command]
fn log(app: tauri::AppHandle, msg: String) {
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(state_path(&app).with_file_name("ri.log")) { let _ = writeln!(f, "[{}] {msg}", now()); }
}
#[tauri::command]
fn selftest() -> String { std::env::var("RI_SELFTEST").unwrap_or_default() }

// ---------------------------------------------------------------- scrobbling (ListenBrainz + Last.fm)
#[derive(Serialize, Deserialize, Default, Clone)]
struct Sc { lb: String, lf_key: String, lf_secret: String, lf_sk: String, lf_user: String }
fn sc_path(app: &tauri::AppHandle) -> PathBuf { state_path(app).with_file_name("scrobble.json") }
fn sc_load(app: &tauri::AppHandle) -> Sc { fs::read_to_string(sc_path(app)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default() }
fn sc_save(app: &tauri::AppHandle, s: &Sc) { let _ = fs::write(sc_path(app), serde_json::to_string(s).unwrap_or_default()); }

fn lf_call(s: &Sc, mut p: Vec<(&str, String)>, with_sk: bool) -> Result<Value, String> {
    p.push(("api_key", s.lf_key.clone()));
    if with_sk { p.push(("sk", s.lf_sk.clone())); }
    let mut sorted = p.clone(); sorted.sort_by(|a, b| a.0.cmp(b.0));
    let mut base: String = sorted.iter().map(|(k, v)| format!("{k}{v}")).collect(); base.push_str(&s.lf_secret);
    p.push(("api_sig", format!("{:x}", md5::compute(base)))); p.push(("format", "json".into()));
    let form: Vec<(&str, &str)> = p.iter().map(|(k, v)| (*k, v.as_str())).collect();
    let v = match ureq::post("https://ws.audioscrobbler.com/2.0/").send_form(&form) { Ok(r) => r.into_json::<Value>().map_err(|e| e.to_string())?, Err(ureq::Error::Status(_, r)) => r.into_json::<Value>().unwrap_or_default(), Err(e) => return Err(e.to_string()) };
    if let Some(m) = v["message"].as_str() { if v["error"].is_number() { return Err(m.to_string()); } }
    Ok(v)
}
#[tauri::command]
fn scrobble_status(app: tauri::AppHandle) -> Value { let s = sc_load(&app); serde_json::json!({ "lb": !s.lb.is_empty(), "lf": if s.lf_sk.is_empty() { String::new() } else { s.lf_user } }) }
#[tauri::command]
async fn scrobble_lb(app: tauri::AppHandle, token: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let t = token.trim().to_string();
        let v = ureq::get("https://api.listenbrainz.org/1/validate-token").set("Authorization", &format!("Token {t}")).call().map_err(|e| e.to_string())?.into_json::<Value>().map_err(|e| e.to_string())?;
        if v["valid"].as_bool() != Some(true) { return Err("ListenBrainz says that token is not valid".into()); }
        let mut s = sc_load(&app); s.lb = t; sc_save(&app, &s); Ok(())
    }).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn scrobble_lf_login(app: tauri::AppHandle, api_key: String, secret: String, user: String, pass: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut s = sc_load(&app); s.lf_key = api_key.trim().into(); s.lf_secret = secret.trim().into();
        let v = lf_call(&s, vec![("method", "auth.getMobileSession".into()), ("username", user.trim().into()), ("password", pass)], false)?;
        s.lf_sk = v["session"]["key"].as_str().ok_or("Last.fm gave no session key")?.into(); s.lf_user = v["session"]["name"].as_str().unwrap_or(user.trim()).into();
        sc_save(&app, &s); Ok(())
    }).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn scrobble_lf_web(app: tauri::AppHandle, api_key: String, secret: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut s = sc_load(&app); s.lf_key = api_key.trim().into(); s.lf_secret = secret.trim().into();
        if s.lf_key.len() < 10 || s.lf_secret.len() < 10 { return Err("Paste your Last.fm API key and shared secret first".into()); }
        let t = lf_call(&s, vec![("method", "auth.getToken".into())], false)?;
        let token = t["token"].as_str().ok_or("Last.fm gave no token")?.to_string();
        let url = format!("https://www.last.fm/api/auth/?api_key={}&token={}&cb={}", enc(&s.lf_key), enc(&token), enc("http://127.0.0.1:8989/lastfm"));
        oauth_flow(&url, None, "token")?;
        let v = lf_call(&s, vec![("method", "auth.getSession".into()), ("token", token)], false)?;
        s.lf_sk = v["session"]["key"].as_str().ok_or("Last.fm gave no session")?.into(); s.lf_user = v["session"]["name"].as_str().unwrap_or("").into();
        sc_save(&app, &s); Ok(())
    }).await.map_err(|e| e.to_string())?
}
#[tauri::command]
fn scrobble_clear(app: tauri::AppHandle) { let _ = fs::remove_file(sc_path(&app)); }
#[tauri::command]
async fn scrobble(app: tauri::AppHandle, artist: String, title: String, duration: f64, ts: u64, now: bool) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let s = sc_load(&app);
        if !s.lb.is_empty() {
            let meta = serde_json::json!({ "track_metadata": { "artist_name": artist, "track_name": title } });
            let mut item = meta.clone(); if !now { item["listened_at"] = ts.into(); }
            let body = serde_json::json!({ "listen_type": if now { "playing_now" } else { "single" }, "payload": [item] });
            let _ = ureq::post("https://api.listenbrainz.org/1/submit-listens").set("Authorization", &format!("Token {}", s.lb)).send_json(body);
        }
        if !s.lf_sk.is_empty() {
            let mut p = vec![("artist", artist.clone()), ("track", title.clone())];
            if duration > 0.0 { p.push(("duration", (duration as u64).to_string())); }
            if now { p.push(("method", "track.updateNowPlaying".into())); } else { p.push(("method", "track.scrobble".into())); p.push(("timestamp", ts.to_string())); }
            let _ = lf_call(&s, p, true);
        }
    }).await;
}

// ---------------------------------------------------------------- Discord Rich Presence (local IPC, your own application id)
static DC: Mutex<Option<(String, UnixStream)>> = Mutex::new(None);
fn dc_frame(op: u32, j: &Value) -> Vec<u8> { let b = j.to_string().into_bytes(); let mut v = op.to_le_bytes().to_vec(); v.extend((b.len() as u32).to_le_bytes()); v.extend(b); v }
fn dc_read(s: &mut UnixStream) { let mut h = [0u8; 8]; if s.read_exact(&mut h).is_ok() { let n = u32::from_le_bytes([h[4], h[5], h[6], h[7]]) as usize; let mut b = vec![0u8; n.min(65536)]; let _ = s.read_exact(&mut b); } }
fn dc_connect(cid: &str) -> Option<UnixStream> {
    let rt = std::env::var("XDG_RUNTIME_DIR").ok()?;
    for base in ["", "app/com.discordapp.Discord/", "snap.discord/", "app/com.discordapp.DiscordCanary/"] {
        for i in 0..10 {
            if let Ok(mut s) = UnixStream::connect(format!("{rt}/{base}discord-ipc-{i}")) {
                let _ = s.set_read_timeout(Some(Duration::from_secs(2))); let _ = s.set_write_timeout(Some(Duration::from_secs(2)));
                if s.write_all(&dc_frame(0, &serde_json::json!({ "v": 1, "client_id": cid }))).is_ok() { dc_read(&mut s); return Some(s); }
            }
        }
    }
    None
}
#[tauri::command]
async fn discord_set(client_id: String, title: String, artist: String, start: u64, playing: bool) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let mut g = DC.lock().unwrap_or_else(|e| e.into_inner());
        for _ in 0..2 {
            if g.as_ref().map(|(c, _)| c != &client_id).unwrap_or(true) { *g = dc_connect(&client_id).map(|s| (client_id.clone(), s)); }
            let Some((_, s)) = g.as_mut() else { return };
            let activity = if playing { serde_json::json!({ "details": title, "state": format!("by {artist}"), "timestamps": { "start": start } }) } else { Value::Null };
            let msg = serde_json::json!({ "cmd": "SET_ACTIVITY", "args": { "pid": std::process::id(), "activity": activity }, "nonce": format!("{start}{}", playing) });
            if s.write_all(&dc_frame(1, &msg)).is_ok() { dc_read(s); return; }
            *g = None;
        }
    }).await;
}

// ---------------------------------------------------------------- Spotify links (public, no login, no client id)
fn spotify_public(link: &str) -> Result<(String, Vec<Track>), String> {
    let (mut kind, mut id) = ("", String::new());
    for k in ["playlist", "album", "track"] {
        if let Some(i) = link.find(&format!("/{k}/")) { kind = k; id = link[i + k.len() + 2..].chars().take_while(|c| c.is_ascii_alphanumeric()).collect(); break; }
    }
    if kind.is_empty() || id.len() < 10 { return Err("Paste a Spotify playlist, album or track link".into()); }
    let html = ureq::get(&format!("https://open.spotify.com/embed/{kind}/{id}"))
        .set("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36")
        .call().map_err(|e| format!("Spotify: {e}"))?.into_string().map_err(|e| e.to_string())?;
    let a = html.find("id=\"__NEXT_DATA__\"").ok_or("Could not read that Spotify link (is it public?)")?;
    let b = html[a..].find('>').ok_or("Bad Spotify page")? + a + 1; let c = html[b..].find("</script>").ok_or("Bad Spotify page")? + b;
    let v: Value = serde_json::from_str(&html[b..c]).map_err(|e| e.to_string())?;
    let e = &v["props"]["pageProps"]["state"]["data"]["entity"];
    let cover = e["coverArt"]["sources"][0]["url"].as_str().unwrap_or("").to_string();
    let mk = |uri: &str, title: &str, artist: &str, ms: f64| Track {
        id: format!("sp:{}", uri.rsplit(':').next().unwrap_or(uri)), title: title.into(), artist: artist.into(), duration: ms / 1000.0, thumb: String::new(), source: "spotify".into(),
        url: format!("ytsearch1:{} {} audio#d={}", artist.split(',').next().unwrap_or("").trim(), title, (ms / 1000.0).round() as i64),
    };
    let mut out = vec![];
    if let Some(list) = e["trackList"].as_array() {
        for t in list { out.push(mk(t["uri"].as_str().unwrap_or(""), t["title"].as_str().unwrap_or(""), t["subtitle"].as_str().unwrap_or(""), t["duration"].as_f64().unwrap_or(0.0))); }
    } else if e["type"] == "track" {
        let artist = e["artists"].as_array().map(|a| a.iter().filter_map(|x| x["name"].as_str()).collect::<Vec<_>>().join(", ")).unwrap_or_default();
        out.push(mk(e["uri"].as_str().unwrap_or(""), e["name"].as_str().or(e["title"].as_str()).unwrap_or(""), &artist, e["duration"].as_f64().unwrap_or(0.0)));
    }
    out.retain(|t| !t.title.is_empty());
    let name = e["name"].as_str().or(e["title"].as_str()).unwrap_or("Spotify").to_string();
    if out.is_empty() { Err("That Spotify link has no readable songs (private?)".into()) } else { Ok((name, out)) }
}

#[tauri::command]
async fn spotify_link(link: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || spotify_public(link.trim()).map(|(name, tracks)| serde_json::json!({ "name": name, "tracks": tracks }))).await.map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------- YouTube sign-in (normal Google login window, no API keys)
fn yt_cookie_path(app: &tauri::AppHandle) -> PathBuf { state_path(app).with_file_name("youtube-cookies.txt") }
fn yt_args(app: &tauri::AppHandle) -> Vec<String> { let p = yt_cookie_path(app); if p.exists() { vec!["--cookies".into(), p.to_string_lossy().into()] } else { vec![] } }

#[tauri::command]
fn yt_status(app: tauri::AppHandle) -> bool { yt_cookie_path(&app).exists() }
#[tauri::command]
fn yt_logout(app: tauri::AppHandle) {
    let _ = fs::remove_file(yt_cookie_path(&app));
    if let Some(w) = app.get_webview_window("main") { let _ = w.clear_all_browsing_data(); }
}
#[tauri::command]
async fn yt_login(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::{WebviewUrl, WebviewWindowBuilder};
    if let Some(w) = app.get_webview_window("login") { let _ = w.close(); }
    let url = "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F";
    let w = WebviewWindowBuilder::new(&app, "login", WebviewUrl::External(url.parse().map_err(|_| "bad url".to_string())?))
        .title("Sign in to YouTube").inner_size(520.0, 760.0).center()
        .user_agent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .build().map_err(|e| e.to_string())?;
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let start = Instant::now();
        let sites = ["https://www.youtube.com/", "https://music.youtube.com/", "https://accounts.google.com/", "https://www.google.com/"];
        loop {
            if handle.get_webview_window("login").is_none() { return Err("The sign-in window was closed".to_string()); }
            if start.elapsed() > Duration::from_secs(600) { let _ = w.close(); return Err("Sign-in timed out".into()); }
            let signed = w.cookies_for_url("https://www.youtube.com/".parse().unwrap()).map(|c| c.iter().any(|x| x.name() == "SAPISID")).unwrap_or(false);
            if signed {
                std::thread::sleep(Duration::from_secs(2));
                let mut lines = vec!["# Netscape HTTP Cookie File".to_string()]; let mut seen = std::collections::HashSet::new();
                for site in sites {
                    for c in w.cookies_for_url(site.parse().unwrap()).unwrap_or_default() {
                        let dom = c.domain().unwrap_or("").to_string(); let key = (dom.clone(), c.path().unwrap_or("/").to_string(), c.name().to_string());
                        if dom.is_empty() || !seen.insert(key) { continue; }
                        let exp = c.expires_datetime().map(|d| d.unix_timestamp()).unwrap_or(0);
                        lines.push(format!("{}\t{}\t{}\t{}\t{}\t{}\t{}", dom, if dom.starts_with('.') { "TRUE" } else { "FALSE" }, c.path().unwrap_or("/"), if c.secure().unwrap_or(false) { "TRUE" } else { "FALSE" }, exp, c.name(), c.value()));
                    }
                }
                let path = yt_cookie_path(&handle);
                fs::write(&path, lines.join("\n") + "\n").map_err(|e| e.to_string())?;
                #[cfg(unix)] { use std::os::unix::fs::PermissionsExt; let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600)); }
                let _ = w.close(); return Ok(());
            }
            std::thread::sleep(Duration::from_millis(900));
        }
    }).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn yt_library(app: tauri::AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ck = yt_args(&app); if ck.is_empty() { return Err("Not signed in to YouTube".to_string()); }
        let mk = |id: &str, name: &str, kind: &str| serde_json::json!({ "id": id, "name": name, "image": "", "count": 0, "kind": kind });
        let mut out = vec![mk("LM", "Liked music", "music"), mk("LL", "Liked videos", "video"), mk("WL", "Watch later", "video"), mk("HIST", "Recent history", "video")];
        if let Ok(o) = Command::new(ytdlp()).args(&ck).args(["--flat-playlist", "--no-warnings", "--ignore-errors", "-j", "https://www.youtube.com/feed/playlists"]).output() {
            for line in String::from_utf8_lossy(&o.stdout).lines() {
                let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
                let url = v["url"].as_str().unwrap_or(""); let Some(i) = url.find("list=") else { continue };
                let id: String = url[i + 5..].chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').collect();
                if id.is_empty() || id.starts_with("RD") || ["LL", "WL", "LM"].contains(&id.as_str()) || out.iter().any(|x| x["id"] == id.as_str()) { continue; }
                out.push(serde_json::json!({ "id": id, "name": v["title"].as_str().unwrap_or("Playlist"), "image": v["thumbnails"].as_array().and_then(|a| a.last()).and_then(|t| t["url"].as_str()).unwrap_or(""), "count": 0, "kind": "any" }));
            }
        }
        Ok(Value::Array(out))
    }).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn yt_tracks(app: tauri::AppHandle, id: String) -> Result<Vec<Track>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ck = yt_args(&app);
        let url = if id == "HIST" { "https://www.youtube.com/feed/history".to_string() } else if id == "LM" { "https://music.youtube.com/playlist?list=LM".to_string() } else { format!("https://www.youtube.com/playlist?list={id}") };
        let end = if id == "HIST" { "60" } else { "500" };
        let o = Command::new(ytdlp()).args(&ck).args(["--flat-playlist", "--no-warnings", "--ignore-errors", "--playlist-end", end, "-j", &url]).output().map_err(|e| e.to_string())?;
        let list = parse_entries(&o.stdout, "youtube");
        if list.is_empty() && !o.status.success() { return Err(String::from_utf8_lossy(&o.stderr).lines().last().unwrap_or("YouTube refused").to_string()); }
        Ok(list)
    }).await.map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------- video mode: ad-free video-only stream (audio comes from the main player)
#[tauri::command]
async fn video_url(url: String, height: u32) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let h = height.clamp(240, 1440);
        if let Some(vid) = yt_video_id(&url) { match yt::video(&vid, h) { Ok(u) => return Ok(prox(&u)), Err(e) => flog(&format!("fast video lookup failed ({e}), using yt-dlp")) } }
        let f = format!("bestvideo[height<={h}][vcodec^=avc1]/bestvideo[height<={h}]/best[height<={h}]");
        let s = match resolve_helper(&url, Some(&f)) {
            Ok((u, _)) => u,
            Err(_) => {
                let o = Command::new(ytdlp()).args(["-f", &f, "--js-runtimes", "node", "--no-playlist", "--no-warnings", "-g", &url]).output().map_err(|e| e.to_string())?;
                let s = String::from_utf8_lossy(&o.stdout).lines().next().unwrap_or("").to_string();
                if s.is_empty() { return Err(String::from_utf8_lossy(&o.stderr).lines().last().unwrap_or("no video stream").to_string()); }
                s
            }
        };
        Ok(match PORT.get() { Some(p) if allowed(&s) => format!("http://127.0.0.1:{p}/s?u={}", enc(&s)), _ => s })
    }).await.map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------- SoundCloud sign-in (normal login window) + library
#[derive(Serialize, Deserialize, Default, Clone)]
struct Scl { token: String, cid: String, uid: u64 }
fn scl_path(app: &tauri::AppHandle) -> PathBuf { state_path(app).with_file_name("soundcloud.json") }
fn scl_load(app: &tauri::AppHandle) -> Option<Scl> { serde_json::from_str(&fs::read_to_string(scl_path(app)).ok()?).ok() }
fn scl_save(app: &tauri::AppHandle, s: &Scl) {
    let p = scl_path(app); let _ = fs::write(&p, serde_json::to_string(s).unwrap_or_default());
    #[cfg(unix)] { use std::os::unix::fs::PermissionsExt; let _ = fs::set_permissions(&p, fs::Permissions::from_mode(0o600)); }
}
fn scl_client_id() -> Result<String, String> {
    let page = ureq::get("https://soundcloud.com/").set("User-Agent", UA).call().map_err(|e| e.to_string())?.into_string().map_err(|e| e.to_string())?;
    let mut urls = vec![]; let mut rest = page.as_str();
    while let Some(i) = rest.find("src=\"https://a-v2.sndcdn.com/assets/") { let r = &rest[i + 5..]; if let Some(j) = r.find('"') { urls.push(r[..j].to_string()); rest = &r[j..]; } else { break; } }
    for u in urls.iter().rev() {
        let Ok(r) = ureq::get(u).set("User-Agent", UA).call() else { continue }; let Ok(js) = r.into_string() else { continue };
        if let Some(i) = js.find("client_id:\"") { let id: String = js[i + 11..].chars().take_while(|c| c.is_ascii_alphanumeric()).collect(); if id.len() == 32 { return Ok(id); } }
    }
    Err("Could not talk to SoundCloud (no client id)".into())
}
fn scl_get(app: &tauri::AppHandle, path: &str) -> Result<Value, String> {
    let mut s = scl_load(app).ok_or("Not signed in to SoundCloud")?;
    for attempt in 0..2 {
        if s.cid.is_empty() || attempt == 1 { s.cid = scl_client_id()?; scl_save(app, &s); }
        let base = if path.starts_with("http") { path.to_string() } else { format!("https://api-v2.soundcloud.com{path}") };
        let url = format!("{base}{}client_id={}", if base.contains('?') { '&' } else { '?' }, s.cid);
        match ureq::get(&url).set("Authorization", &format!("OAuth {}", s.token)).set("User-Agent", UA).call() {
            Ok(r) => return r.into_json::<Value>().map_err(|e| e.to_string()),
            Err(ureq::Error::Status(c, _)) if (c == 401 || c == 403) && attempt == 0 => continue,
            Err(ureq::Error::Status(c, _)) => return Err(format!("SoundCloud {c}")),
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("SoundCloud refused the request".into())
}
fn scl_track(v: &Value) -> Option<Track> {
    let title = v["title"].as_str()?; let id = v["id"].as_u64()?;
    let art = v["artwork_url"].as_str().or(v["user"]["avatar_url"].as_str()).unwrap_or("").replace("-large.", "-t300x300.");
    Some(Track { id: format!("sc:{id}"), title: title.into(), artist: v["user"]["username"].as_str().unwrap_or("").into(), duration: v["duration"].as_f64().unwrap_or(0.0) / 1000.0, thumb: art, source: "soundcloud".into(), url: v["permalink_url"].as_str().unwrap_or("").into() })
}
#[tauri::command]
fn sc_status(app: tauri::AppHandle) -> bool { scl_load(&app).map(|s| !s.token.is_empty()).unwrap_or(false) }
#[tauri::command]
fn sc_logout(app: tauri::AppHandle) { let _ = fs::remove_file(scl_path(&app)); if let Some(w) = app.get_webview_window("main") { let _ = w.clear_all_browsing_data(); } }
#[tauri::command]
async fn sc_login(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::{WebviewUrl, WebviewWindowBuilder};
    if let Some(w) = app.get_webview_window("login") { let _ = w.close(); }
    let w = WebviewWindowBuilder::new(&app, "login", WebviewUrl::External("https://soundcloud.com/signin".parse().map_err(|_| "bad url".to_string())?))
        .title("Sign in to SoundCloud").inner_size(520.0, 760.0).center().user_agent(UA).build().map_err(|e| e.to_string())?;
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let start = Instant::now(); let mut last_log = 0u64;
        loop {
            if handle.get_webview_window("login").is_none() { return Err("The sign-in window was closed".to_string()); }
            if start.elapsed() > Duration::from_secs(600) { let _ = w.close(); return Err("Sign-in timed out".into()); }
            let cookies = w.cookies_for_url("https://soundcloud.com/".parse().unwrap()).unwrap_or_default();
            if let Some(c) = cookies.iter().find(|c| c.name() == "oauth_token" && c.value().len() > 8) {
                let token = c.value().to_string(); std::thread::sleep(Duration::from_secs(1));
                scl_save(&handle, &Scl { token, cid: String::new(), uid: 0 }); let _ = w.close(); return Ok(());
            }
            if start.elapsed().as_secs() / 20 > last_log { last_log = start.elapsed().as_secs() / 20; rlog(&handle, &format!("soundcloud login waiting; cookie names: {}", cookies.iter().map(|c| c.name().to_string()).collect::<Vec<_>>().join(","))); }
            std::thread::sleep(Duration::from_millis(900));
        }
    }).await.map_err(|e| e.to_string())?
}
fn scl_uid(app: &tauri::AppHandle) -> Result<u64, String> {
    let mut s = scl_load(app).ok_or("Not signed in to SoundCloud")?;
    if s.uid != 0 { return Ok(s.uid); }
    let me = scl_get(app, "/me")?; s.uid = me["id"].as_u64().ok_or("SoundCloud did not return your account")?;
    let mut cur = scl_load(app).unwrap_or(s.clone()); cur.uid = s.uid; scl_save(app, &cur); Ok(s.uid)
}
#[tauri::command]
async fn sc_library(app: tauri::AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let uid = scl_uid(&app)?;
        let mut out = vec![serde_json::json!({ "id": "likes", "name": "Likes (SoundCloud)", "image": "", "count": 0 })];
        for (path, key) in [(format!("/users/{uid}/playlists_without_albums?limit=50"), ""), (format!("/users/{uid}/playlist_likes?limit=50"), "playlist")] {
            if let Ok(v) = scl_get(&app, &path) {
                for it in v["collection"].as_array().cloned().unwrap_or_default() {
                    let p = if key.is_empty() { &it } else { &it[key] };
                    let Some(id) = p["id"].as_u64() else { continue };
                    if out.iter().any(|x| x["id"] == format!("p:{id}")) { continue; }
                    out.push(serde_json::json!({ "id": format!("p:{id}"), "name": p["title"].as_str().unwrap_or("Playlist"), "image": p["artwork_url"].as_str().unwrap_or("").replace("-large.", "-t300x300."), "count": p["track_count"].as_u64().unwrap_or(0) }));
                }
            }
        }
        Ok(Value::Array(out))
    }).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn sc_tracks(app: tauri::AppHandle, id: String) -> Result<Vec<Track>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut out = vec![];
        if id == "likes" {
            let uid = scl_uid(&app)?; let mut url = format!("/users/{uid}/track_likes?limit=100");
            loop {
                let v = scl_get(&app, &url)?;
                for it in v["collection"].as_array().cloned().unwrap_or_default() { if let Some(t) = scl_track(&it["track"]) { out.push(t); } }
                match v["next_href"].as_str() { Some(n) if out.len() < 500 => url = n.to_string(), _ => break }
            }
        } else {
            let pid = id.trim_start_matches("p:");
            let v = scl_get(&app, &format!("/playlists/{pid}"))?;
            let list = v["tracks"].as_array().cloned().unwrap_or_default();
            let stubs: Vec<String> = list.iter().filter(|t| t["title"].is_null()).filter_map(|t| t["id"].as_u64()).map(|i| i.to_string()).collect();
            let mut full = std::collections::HashMap::new();
            for chunk in stubs.chunks(30) {
                if let Ok(r) = scl_get(&app, &format!("/tracks?ids={}", chunk.join(","))) { for t in r.as_array().cloned().unwrap_or_default() { if let Some(i) = t["id"].as_u64() { full.insert(i, t); } } }
            }
            for t in list { let t = if t["title"].is_null() { t["id"].as_u64().and_then(|i| full.get(&i).cloned()).unwrap_or(t) } else { t }; if let Some(tr) = scl_track(&t) { out.push(tr); } }
        }
        Ok(out)
    }).await.map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------- your own music: local folders, Navidrome/Subsonic, Jellyfin, Plex
#[derive(Serialize, Deserialize, Default, Clone)]
struct Srv { url: String, user: String, token: String, salt: String, uid: String }
#[derive(Serialize, Deserialize, Default, Clone)]
struct Srvs { subsonic: Srv, jellyfin: Srv, plex: Srv, plex_client: String, local: Vec<String> }
fn srvs_path(app: &tauri::AppHandle) -> PathBuf { state_path(app).with_file_name("servers.json") }
fn srvs_load(app: &tauri::AppHandle) -> Srvs { fs::read_to_string(srvs_path(app)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default() }
fn refresh_hosts(s: &Srvs) {
    if let Ok(mut h) = EXTRA_HOSTS.lock() { *h = [&s.subsonic.url, &s.jellyfin.url, &s.plex.url].iter().filter_map(|u| host_any(u)).collect(); }
    if let Ok(mut r) = ROOTS.lock() { *r = s.local.iter().filter_map(|p| fs::canonicalize(p).ok()).chain(fs::canonicalize(dl_dir()).ok()).collect(); }
}
fn srvs_save(app: &tauri::AppHandle, s: &Srvs) {
    let p = srvs_path(app); let _ = fs::write(&p, serde_json::to_string(s).unwrap_or_default());
    #[cfg(unix)] { use std::os::unix::fs::PermissionsExt; let _ = fs::set_permissions(&p, fs::Permissions::from_mode(0o600)); }
    refresh_hosts(s);
}
fn norm_url(u: &str) -> String { let u = u.trim().trim_end_matches('/'); if u.starts_with("http://") || u.starts_with("https://") { u.to_string() } else { format!("https://{u}") } }

// Spotify song straight from Spotify (see spotdirect.rs): Ogg Vorbis with byte ranges so the player can seek
fn serve_spotify(s: &mut TcpStream, id: &str, range: Option<String>, cors: &str, head: bool) {
    let fail = |s: &mut TcpStream, c: &str| { let _ = s.write_all(format!("HTTP/1.1 {c}\r\n{cors}Content-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()); };
    if id.len() != 22 || !id.bytes().all(|b| b.is_ascii_alphanumeric()) { return fail(s, "400 Bad Request"); }
    let mut t = match tauri::async_runtime::block_on(spotdirect::open(id)) { Ok(t) => t, Err(e) => { if let Some(d) = HELPER_DIR.get() { if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(d.join("ri.log")) { let _ = writeln!(f, "[{}] spotify direct: {id}: {e}", now()); } } return fail(s, "502 Bad Gateway"); } };
    let len = t.len; if len == 0 { return fail(s, "404 Not Found"); }
    let last = len - 1;
    let (start, end) = match range.as_deref().and_then(|r| r.strip_prefix("bytes=")) {
        Some(spec) => { let mut it = spec.splitn(2, '-'); let a = it.next().and_then(|x| x.parse::<u64>().ok()); let b = it.next().and_then(|x| x.parse::<u64>().ok());
            match (a, b) { (Some(a), Some(b)) => (a, b.min(last)), (Some(a), None) => (a, last), (None, Some(n)) => (len.saturating_sub(n), last), _ => (0, last) } }
        None => (0, last),
    };
    if start > last { return fail(s, "416 Range Not Satisfiable"); }
    let partial = range.is_some();
    let mut h = format!("HTTP/1.1 {}\r\n{cors}Content-Type: audio/ogg\r\nAccept-Ranges: bytes\r\nContent-Length: {}\r\nConnection: close\r\n", if partial { "206 Partial Content" } else { "200 OK" }, end - start + 1);
    if partial { h.push_str(&format!("Content-Range: bytes {start}-{end}/{len}\r\n")); }
    h.push_str("\r\n");
    if s.write_all(h.as_bytes()).is_err() || head || t.seek_to(start).is_err() { return; }
    let (mut left, mut buf) = (end - start + 1, vec![0u8; 32768]);
    while left > 0 { let n = match t.read(&mut buf[..(left.min(32768)) as usize]) { Ok(0) | Err(_) => break, Ok(n) => n }; if s.write_all(&buf[..n]).is_err() { break; } left -= n as u64; }
}
#[tauri::command]
fn sp_direct_status() -> bool { spotdirect::signed_in() }
#[tauri::command]
fn sp_direct_refused() -> bool { spotdirect::refused() }
#[tauri::command]
async fn sp_direct_login() -> Result<(), String> { spotdirect::login().await }
#[tauri::command]
fn sp_direct_logout() { spotdirect::sign_out() }
// address the player can load for a Spotify song; checks the song really streams first so the app can fall back to YouTube when it does not
#[tauri::command]
async fn sp_direct_url(id: String) -> Result<String, String> {
    let port = PORT.get().ok_or("player not ready")?;
    let _ = spotdirect::open(&id).await?;
    Ok(format!("http://127.0.0.1:{port}/sp?id={id}"))
}
fn serve_file(s: &mut TcpStream, p: &str, range: Option<String>, cors: &str, head: bool) {
    let fail = |s: &mut TcpStream, c: &str| { let _ = s.write_all(format!("HTTP/1.1 {c}\r\n{cors}Content-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()); };
    let Ok(path) = fs::canonicalize(p) else { return fail(s, "404 Not Found") };
    if !ROOTS.lock().map(|r| r.iter().any(|x| path.starts_with(x))).unwrap_or(false) { return fail(s, "403 Forbidden"); }
    let Ok(mut f) = fs::File::open(&path) else { return fail(s, "404 Not Found") };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0); if len == 0 { return fail(s, "404 Not Found"); }
    let last = len - 1;
    let (start, end) = match range.as_deref().and_then(|r| r.strip_prefix("bytes=")) {
        Some(spec) => { let mut it = spec.splitn(2, '-'); let a = it.next().and_then(|x| x.parse::<u64>().ok()); let b = it.next().and_then(|x| x.parse::<u64>().ok());
            match (a, b) { (Some(a), Some(b)) => (a, b.min(last)), (Some(a), None) => (a, last), (None, Some(n)) => (len.saturating_sub(n), last), _ => (0, last) } }
        None => (0, last),
    };
    if start > last { return fail(s, "416 Range Not Satisfiable"); }
    let mime = match path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase().as_str() { "mp3" => "audio/mpeg", "flac" => "audio/flac", "m4a" | "aac" | "mp4" => "audio/mp4", "ogg" | "oga" => "audio/ogg", "opus" => "audio/ogg; codecs=opus", "wav" => "audio/wav", _ => "application/octet-stream" };
    let partial = range.is_some();
    let mut h = format!("HTTP/1.1 {}\r\n{cors}Content-Type: {mime}\r\nAccept-Ranges: bytes\r\nContent-Length: {}\r\nConnection: close\r\n", if partial { "206 Partial Content" } else { "200 OK" }, end - start + 1);
    if partial { h.push_str(&format!("Content-Range: bytes {start}-{end}/{len}\r\n")); }
    h.push_str("\r\n");
    if s.write_all(h.as_bytes()).is_err() || head || f.seek(SeekFrom::Start(start)).is_err() { return; }
    let _ = std::io::copy(&mut f.take(end - start + 1), s);
}
fn scan_audio(dir: &std::path::Path, out: &mut Vec<Track>, root: &std::path::Path) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    let mut entries: Vec<_> = rd.flatten().collect(); entries.sort_by_key(|e| e.file_name());
    for e in entries {
        if out.len() >= 6000 { return; }
        let p = e.path();
        if p.is_dir() { scan_audio(&p, out, root); continue; }
        let ext = p.extension().and_then(|x| x.to_str()).unwrap_or("").to_lowercase();
        if !["mp3", "flac", "m4a", "ogg", "opus", "wav", "aac"].contains(&ext.as_str()) { continue; }
        let stem = p.file_stem().and_then(|x| x.to_str()).unwrap_or("").to_string();
        let stem = stem.trim_start_matches(|c: char| c.is_ascii_digit() || c == '.' || c == ' ' || c == '-' || c == '_').to_string();
        let parent = p.parent().and_then(|x| x.file_name()).and_then(|x| x.to_str()).unwrap_or("").to_string();
        let (artist, title) = match stem.split_once(" - ") { Some((a, t)) => (a.trim().to_string(), t.trim().to_string()), None => (if p.parent() == Some(root) { String::new() } else { parent }, stem.trim().to_string()) };
        out.push(Track { id: format!("local:{:x}", md5::compute(p.to_string_lossy().as_bytes())), title: if title.is_empty() { p.file_stem().and_then(|x| x.to_str()).unwrap_or("Track").into() } else { title }, artist, duration: 0.0, thumb: String::new(), source: "local".into(), url: format!("direct:file:{}", p.to_string_lossy()) });
    }
}
#[tauri::command]
fn local_add(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let p = if let Some(r) = path.trim().strip_prefix("~/") { format!("{}/{r}", std::env::var("HOME").unwrap_or_default()) } else { path.trim().to_string() };
    let c = fs::canonicalize(&p).map_err(|_| "That folder does not exist".to_string())?;
    if !c.is_dir() { return Err("That is not a folder".into()); }
    let mut s = srvs_load(&app); let c = c.to_string_lossy().to_string();
    if !s.local.contains(&c) { s.local.push(c); } srvs_save(&app, &s); Ok(())
}
#[tauri::command]
fn local_remove(app: tauri::AppHandle, path: String) { let mut s = srvs_load(&app); s.local.retain(|x| x != &path); srvs_save(&app, &s); }

// Subsonic / OpenSubsonic (Navidrome, Airsonic, Gonic…): token auth, no password kept
fn sub_url(s: &Srv, ep: &str, extra: &str) -> String { format!("{}/rest/{ep}?u={}&t={}&s={}&v=1.16.1&c=RIMusic&f=json{}", s.url, enc(&s.user), s.token, s.salt, if extra.is_empty() { String::new() } else { format!("&{extra}") }) }
fn sub_get(s: &Srv, ep: &str, extra: &str) -> Result<Value, String> {
    let v = ureq::get(&sub_url(s, ep, extra)).call().map_err(|e| e.to_string())?.into_json::<Value>().map_err(|e| e.to_string())?;
    let r = v["subsonic-response"].clone();
    if r["status"] != "ok" { return Err(r["error"]["message"].as_str().unwrap_or("The server refused the request").to_string()); }
    Ok(r)
}
fn sub_song(s: &Srv, v: &Value) -> Option<Track> {
    let id = v["id"].as_str()?;
    Some(Track { id: format!("sub:{id}"), title: v["title"].as_str()?.into(), artist: v["artist"].as_str().unwrap_or("").into(), duration: v["duration"].as_f64().unwrap_or(0.0),
        thumb: v["coverArt"].as_str().map(|c| prox(&sub_url(s, "getCoverArt", &format!("id={}&size=300", enc(c))))).unwrap_or_default(), source: "subsonic".into(), url: format!("direct:{}", sub_url(s, "stream", &format!("id={}", enc(id)))) })
}
// Jellyfin
fn jf_hdr(token: &str) -> String { format!("MediaBrowser Client=\"RI Music\", Device=\"Linux\", DeviceId=\"ri-music-1\", Version=\"0.1\"{}", if token.is_empty() { String::new() } else { format!(", Token=\"{token}\"") }) }
fn jf_get(s: &Srv, path: &str) -> Result<Value, String> { ureq::get(&format!("{}{path}", s.url)).set("X-Emby-Authorization", &jf_hdr(&s.token)).call().map_err(|e| e.to_string())?.into_json::<Value>().map_err(|e| e.to_string()) }
fn jf_track(s: &Srv, v: &Value) -> Option<Track> {
    let id = v["Id"].as_str()?;
    let img = if v["ImageTags"]["Primary"].is_string() { Some(id) } else { v["AlbumId"].as_str() };
    Some(Track { id: format!("jf:{id}"), title: v["Name"].as_str()?.into(), artist: v["Artists"][0].as_str().or(v["AlbumArtist"].as_str()).unwrap_or("").into(), duration: v["RunTimeTicks"].as_f64().unwrap_or(0.0) / 1e7,
        thumb: img.map(|i| prox(&format!("{}/Items/{i}/Images/Primary?maxHeight=300&api_key={}", s.url, s.token))).unwrap_or_default(), source: "jellyfin".into(), url: format!("direct:{}/Audio/{id}/stream?static=true&api_key={}", s.url, s.token) })
}
// Plex (plex.tv pin sign-in in your browser)
fn plex_get(s: &Srv, path: &str) -> Result<Value, String> {
    let sep = if path.contains('?') { '&' } else { '?' };
    ureq::get(&format!("{}{path}{sep}X-Plex-Token={}", s.url, s.token)).set("Accept", "application/json").call().map_err(|e| e.to_string())?.into_json::<Value>().map_err(|e| e.to_string())
}
fn plex_track(s: &Srv, v: &Value) -> Option<Track> {
    let key = v["Media"][0]["Part"][0]["key"].as_str()?;
    Some(Track { id: format!("plex:{}", v["ratingKey"].as_str().unwrap_or(key)), title: v["title"].as_str()?.into(), artist: v["grandparentTitle"].as_str().or(v["originalTitle"].as_str()).unwrap_or("").into(), duration: v["duration"].as_f64().unwrap_or(0.0) / 1000.0,
        thumb: v["thumb"].as_str().or(v["parentThumb"].as_str()).map(|t| prox(&format!("{}{t}?X-Plex-Token={}", s.url, s.token))).unwrap_or_default(), source: "plex".into(), url: format!("direct:{}{key}?X-Plex-Token={}", s.url, s.token) })
}

#[tauri::command]
fn srv_status(app: tauri::AppHandle) -> Value {
    let s = srvs_load(&app);
    serde_json::json!({ "subsonic": !s.subsonic.token.is_empty(), "subsonic_url": s.subsonic.url, "subsonic_user": s.subsonic.user, "jellyfin": !s.jellyfin.token.is_empty(), "jellyfin_url": s.jellyfin.url, "jellyfin_user": s.jellyfin.user, "plex": !s.plex.token.is_empty(), "local": s.local })
}
#[tauri::command]
fn srv_logout(app: tauri::AppHandle, kind: String) {
    let mut s = srvs_load(&app);
    match kind.as_str() { "subsonic" => s.subsonic = Srv::default(), "jellyfin" => s.jellyfin = Srv::default(), "plex" => s.plex = Srv::default(), _ => {} }
    srvs_save(&app, &s);
}
#[tauri::command]
async fn srv_login(app: tauri::AppHandle, kind: String, url: String, user: String, pass: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut s = srvs_load(&app); let base = norm_url(&url);
        match kind.as_str() {
            "subsonic" => {
                let salt = B64.encode(rand_bytes(6)); let token = format!("{:x}", md5::compute(format!("{pass}{salt}")));
                let srv = Srv { url: base, user: user.trim().into(), token, salt, uid: String::new() };
                sub_get(&srv, "ping", "")?; s.subsonic = srv;
            }
            "jellyfin" => {
                let r = ureq::post(&format!("{base}/Users/AuthenticateByName")).set("X-Emby-Authorization", &jf_hdr("")).send_json(serde_json::json!({ "Username": user.trim(), "Pw": pass })).map_err(|e| format!("Jellyfin: {e}"))?.into_json::<Value>().map_err(|e| e.to_string())?;
                s.jellyfin = Srv { url: base, user: user.trim().into(), token: r["AccessToken"].as_str().ok_or("Jellyfin gave no token")?.into(), salt: String::new(), uid: r["User"]["Id"].as_str().unwrap_or("").into() };
            }
            _ => return Err("Unknown server type".into()),
        }
        srvs_save(&app, &s); Ok(())
    }).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn plex_login(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut s = srvs_load(&app);
        if s.plex_client.is_empty() { s.plex_client = B64.encode(rand_bytes(18)); }
        let cid = s.plex_client.clone();
        let pin = ureq::post("https://plex.tv/api/v2/pins?strong=true").set("Accept", "application/json").set("X-Plex-Product", "RI Music").set("X-Plex-Client-Identifier", &cid).call().map_err(|e| e.to_string())?.into_json::<Value>().map_err(|e| e.to_string())?;
        let (id, code) = (pin["id"].as_u64().ok_or("Plex gave no pin")?, pin["code"].as_str().ok_or("Plex gave no pin")?.to_string());
        open_browser(&format!("https://app.plex.tv/auth#?clientID={}&code={}&context%5Bdevice%5D%5Bproduct%5D=RI%20Music", enc(&cid), enc(&code)));
        let start = Instant::now(); let token;
        loop {
            if start.elapsed() > Duration::from_secs(240) { return Err("Plex sign-in timed out".to_string()); }
            std::thread::sleep(Duration::from_secs(2));
            let v = ureq::get(&format!("https://plex.tv/api/v2/pins/{id}?code={}", enc(&code))).set("Accept", "application/json").set("X-Plex-Client-Identifier", &cid).call().ok().and_then(|r| r.into_json::<Value>().ok()).unwrap_or_default();
            if let Some(t) = v["authToken"].as_str() { token = t.to_string(); break; }
        }
        let res = ureq::get("https://plex.tv/api/v2/resources?includeHttps=1&includeRelay=1").set("Accept", "application/json").set("X-Plex-Token", &token).set("X-Plex-Client-Identifier", &cid).call().map_err(|e| e.to_string())?.into_json::<Value>().map_err(|e| e.to_string())?;
        let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(5)).build();
        for dev in res.as_array().cloned().unwrap_or_default() {
            if !dev["provides"].as_str().unwrap_or("").contains("server") { continue; }
            let mut conns = dev["connections"].as_array().cloned().unwrap_or_default();
            conns.sort_by_key(|c| (c["relay"].as_bool().unwrap_or(false), !c["local"].as_bool().unwrap_or(false)));
            for c in conns {
                let Some(uri) = c["uri"].as_str() else { continue };
                if agent.get(&format!("{uri}/identity")).set("X-Plex-Token", &token).call().is_ok() { s.plex = Srv { url: uri.trim_end_matches('/').into(), user: dev["name"].as_str().unwrap_or("Plex").into(), token: token.clone(), salt: String::new(), uid: String::new() }; srvs_save(&app, &s); return Ok(()); }
            }
        }
        Err("Signed in, but no reachable Plex server was found on your account".into())
    }).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn srv_library(app: tauri::AppHandle, kind: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let s = srvs_load(&app); let mut out = vec![];
        let mk = |id: String, name: String, image: String, count: u64| serde_json::json!({ "id": id, "name": name, "image": image, "count": count });
        match kind.as_str() {
            "local" => for p in &s.local { out.push(mk(p.clone(), std::path::Path::new(p).file_name().and_then(|x| x.to_str()).unwrap_or(p).to_string(), String::new(), 0)); },
            "subsonic" => {
                let c = &s.subsonic; out.push(mk("starred".into(), "Starred".into(), String::new(), 0));
                for p in sub_get(c, "getPlaylists", "")?["playlists"]["playlist"].as_array().cloned().unwrap_or_default() { out.push(mk(format!("pl:{}", p["id"].as_str().unwrap_or("")), p["name"].as_str().unwrap_or("Playlist").into(), p["coverArt"].as_str().map(|a| prox(&sub_url(c, "getCoverArt", &format!("id={}&size=300", enc(a))))).unwrap_or_default(), p["songCount"].as_u64().unwrap_or(0))); }
                for a in sub_get(c, "getAlbumList2", "type=newest&size=30")?["albumList2"]["album"].as_array().cloned().unwrap_or_default() { out.push(mk(format!("al:{}", a["id"].as_str().unwrap_or("")), a["name"].as_str().unwrap_or("Album").into(), a["coverArt"].as_str().map(|x| prox(&sub_url(c, "getCoverArt", &format!("id={}&size=300", enc(x))))).unwrap_or_default(), a["songCount"].as_u64().unwrap_or(0))); }
            }
            "jellyfin" => {
                let c = &s.jellyfin; let u = &c.uid;
                out.push(mk("fav".into(), "Favorites".into(), String::new(), 0)); out.push(mk("recent".into(), "Recently added".into(), String::new(), 0));
                for p in jf_get(c, &format!("/Users/{u}/Items?IncludeItemTypes=Playlist&Recursive=true"))?["Items"].as_array().cloned().unwrap_or_default() { out.push(mk(format!("pl:{}", p["Id"].as_str().unwrap_or("")), p["Name"].as_str().unwrap_or("Playlist").into(), String::new(), 0)); }
                for a in jf_get(c, &format!("/Users/{u}/Items?IncludeItemTypes=MusicAlbum&Recursive=true&SortBy=DateCreated&SortOrder=Descending&Limit=30"))?["Items"].as_array().cloned().unwrap_or_default() { let id = a["Id"].as_str().unwrap_or(""); out.push(mk(format!("al:{id}"), a["Name"].as_str().unwrap_or("Album").into(), prox(&format!("{}/Items/{id}/Images/Primary?maxHeight=300&api_key={}", c.url, c.token)), 0)); }
            }
            "plex" => {
                let c = &s.plex;
                for d in plex_get(c, "/library/sections")?["MediaContainer"]["Directory"].as_array().cloned().unwrap_or_default() { if d["type"] == "artist" { out.push(mk(format!("recent:{}", d["key"].as_str().unwrap_or("")), format!("Recently added · {}", d["title"].as_str().unwrap_or("Music")), String::new(), 0)); } }
                for p in plex_get(c, "/playlists?playlistType=audio")?["MediaContainer"]["Metadata"].as_array().cloned().unwrap_or_default() { out.push(mk(format!("pl:{}", p["ratingKey"].as_str().unwrap_or("")), p["title"].as_str().unwrap_or("Playlist").into(), p["composite"].as_str().map(|t| prox(&format!("{}{t}?X-Plex-Token={}", c.url, c.token))).unwrap_or_default(), p["leafCount"].as_u64().unwrap_or(0))); }
            }
            _ => return Err("Unknown source".into()),
        }
        Ok(Value::Array(out))
    }).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn srv_tracks(app: tauri::AppHandle, kind: String, id: String) -> Result<Vec<Track>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let s = srvs_load(&app); let mut out = vec![];
        match kind.as_str() {
            "local" => { let root = fs::canonicalize(&id).map_err(|e| e.to_string())?; scan_audio(&root, &mut out, &root); }
            "subsonic" => {
                let c = &s.subsonic;
                let songs = if id == "starred" { sub_get(c, "getStarred2", "")?["starred2"]["song"].clone() }
                    else if let Some(p) = id.strip_prefix("pl:") { sub_get(c, "getPlaylist", &format!("id={}", enc(p)))?["playlist"]["entry"].clone() }
                    else { sub_get(c, "getAlbum", &format!("id={}", enc(id.trim_start_matches("al:"))))?["album"]["song"].clone() };
                for v in songs.as_array().cloned().unwrap_or_default() { if let Some(t) = sub_song(c, &v) { out.push(t); } }
            }
            "jellyfin" => {
                let c = &s.jellyfin; let u = &c.uid;
                let path = if id == "fav" { format!("/Users/{u}/Items?Filters=IsFavorite&IncludeItemTypes=Audio&Recursive=true&Limit=500&Fields=AlbumId") }
                    else if id == "recent" { format!("/Users/{u}/Items?IncludeItemTypes=Audio&Recursive=true&SortBy=DateCreated&SortOrder=Descending&Limit=200") }
                    else if let Some(p) = id.strip_prefix("pl:") { format!("/Playlists/{p}/Items?UserId={u}") }
                    else { format!("/Users/{u}/Items?ParentId={}&IncludeItemTypes=Audio&SortBy=ParentIndexNumber,IndexNumber", id.trim_start_matches("al:")) };
                for v in jf_get(c, &path)?["Items"].as_array().cloned().unwrap_or_default() { if let Some(t) = jf_track(c, &v) { out.push(t); } }
            }
            "plex" => {
                let c = &s.plex;
                let path = if let Some(k) = id.strip_prefix("recent:") { format!("/library/sections/{k}/all?type=10&sort=addedAt:desc&X-Plex-Container-Start=0&X-Plex-Container-Size=200") } else { format!("/playlists/{}/items", id.trim_start_matches("pl:")) };
                for v in plex_get(c, &path)?["MediaContainer"]["Metadata"].as_array().cloned().unwrap_or_default() { if let Some(t) = plex_track(c, &v) { out.push(t); } }
            }
            _ => return Err("Unknown source".into()),
        }
        Ok(out)
    }).await.map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------- YouTube Music lyrics (timed first, plain second)
fn json_find<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    match v {
        Value::Object(m) => { if let Some(x) = m.get(key) { return Some(x); } m.values().find_map(|c| json_find(c, key)) }
        Value::Array(a) => a.iter().find_map(|c| json_find(c, key)),
        _ => None,
    }
}
fn ytm_call(ep: &str, body: Value, client: &str, ver: &str, ua: &str, hdr: bool) -> Result<Value, String> {
    let mut b = body; b["context"] = serde_json::json!({ "client": { "clientName": client, "clientVersion": ver, "hl": "en", "gl": "US" } });
    let mut r = ureq::post(&format!("https://music.youtube.com/youtubei/v1/{ep}?prettyPrint=false")).set("Origin", "https://music.youtube.com").set("User-Agent", ua);
    if hdr { r = r.set("X-YouTube-Client-Name", "21").set("X-YouTube-Client-Version", ver); }
    r.send_json(b).map_err(|e| e.to_string())?.into_json::<Value>().map_err(|e| e.to_string())
}
fn norm_words(s: &str) -> Vec<String> { s.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| w.len() > 1).map(String::from).collect() }
fn similar(a: &str, b: &str) -> bool {
    let (x, y) = (norm_words(a), norm_words(b)); if x.is_empty() || y.is_empty() { return false; }
    let common = x.iter().filter(|w| y.contains(w)).count(); common as f64 / x.len().min(y.len()) as f64 >= 0.6
}
#[tauri::command]
async fn ytm_lyrics(video_id: String, title: String, artist: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        // 1) which YouTube Music song entry do we ask? the given one if it is a song, else search the catalogue by title + artist
        let mut vids: Vec<String> = vec![];
        let clean_id: String = video_id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').collect();
        if clean_id.len() >= 6 { vids.push(clean_id); }
        let first_artist = artist.split(|c| c == ',' || c == '&').next().unwrap_or("").trim().to_string();
        for t in ytm_search(&format!("{first_artist} {title}")).into_iter().take(4) { if similar(&t.title, &title) && !vids.contains(&t.id[4..].to_string()) { vids.push(t.id[4..].to_string()); } }
        for vid in vids.into_iter().take(3) {
            let Ok(nx) = ytm_call("next", serde_json::json!({ "videoId": vid, "playlistId": format!("RDAMVM{vid}"), "isAudioOnly": true }), "WEB_REMIX", "1.20250115.01.00", UA, false) else { continue };
            let tabs = nx["contents"]["singleColumnMusicWatchNextResultsRenderer"]["tabbedRenderer"]["watchNextTabbedResultsRenderer"]["tabs"].as_array().cloned().unwrap_or_default();
            let Some(bid) = tabs.iter().find_map(|t| { let tr = &t["tabRenderer"]; let b = tr["endpoint"]["browseEndpoint"]["browseId"].as_str().unwrap_or(""); if b.starts_with("MPLY") && tr["unselectable"] != true { Some(b.to_string()) } else { None } }) else { continue };
            // timed lyrics come from the Android Music client
            if let Ok(r) = ytm_call("browse", serde_json::json!({ "browseId": bid }), "ANDROID_MUSIC", "7.21.50", "com.google.android.apps.youtube.music/7.21.50 (Linux; U; Android 11) gzip", true) {
                if let Some(d) = json_find(&r, "timedLyricsData").and_then(|x| x.as_array()) {
                    let lines: Vec<Value> = d.iter().filter_map(|l| { let t = l["cueRange"]["startTimeMilliseconds"].as_str().and_then(|x| x.parse::<f64>().ok()).or(l["cueRange"]["startTimeMilliseconds"].as_f64())? / 1000.0; let x = l["lyricLine"].as_str()?.trim(); Some(serde_json::json!([t, if x == "♪" { "" } else { x }])) }).collect();
                    if !lines.is_empty() { return Ok(serde_json::json!({ "synced": lines, "plain": "", "vid": vid })); }
                }
            }
            if let Ok(r) = ytm_call("browse", serde_json::json!({ "browseId": bid }), "WEB_REMIX", "1.20250115.01.00", UA, false) {
                if let Some(runs) = json_find(&r, "musicDescriptionShelfRenderer").and_then(|x| x["description"]["runs"].as_array()) {
                    let text: String = runs.iter().filter_map(|x| x["text"].as_str()).collect();
                    if !text.trim().is_empty() { return Ok(serde_json::json!({ "synced": [], "plain": text, "vid": vid })); }
                }
            }
        }
        Ok(serde_json::json!({ "synced": [], "plain": "", "vid": "" }))
    }).await.map_err(|e| e.to_string())?
}

// "Discovery" autoplay: YouTube Music's own radio for a song (similar music, selected to play next).
#[tauri::command]
async fn ytm_radio(video_id: String) -> Result<Vec<Track>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let id: String = video_id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').collect();
        if id.len() < 6 { return Err("No song to base the radio on".to_string()); }
        let body = serde_json::json!({ "context": { "client": { "clientName": "WEB_REMIX", "clientVersion": "1.20250115.01.00", "hl": "en", "gl": "US" } }, "videoId": id, "playlistId": format!("RDAMVM{id}"), "isAudioOnly": true, "tunerSettingValue": "AUTOMIX_SETTING_NORMAL" });
        let v = ureq::post("https://music.youtube.com/youtubei/v1/next?prettyPrint=false").set("Origin", "https://music.youtube.com").set("User-Agent", UA).send_json(body).map_err(|e| e.to_string())?.into_json::<Value>().map_err(|e| e.to_string())?;
        let items = v["contents"]["singleColumnMusicWatchNextResultsRenderer"]["tabbedRenderer"]["watchNextTabbedResultsRenderer"]["tabs"][0]["tabRenderer"]["content"]["musicQueueRenderer"]["content"]["playlistPanelRenderer"]["contents"].as_array().cloned().unwrap_or_default();
        let mut out = vec![];
        for it in items {
            let p = if it["playlistPanelVideoRenderer"].is_object() { it["playlistPanelVideoRenderer"].clone() } else { it["playlistPanelVideoWrapperRenderer"]["primaryRenderer"]["playlistPanelVideoRenderer"].clone() };
            let (Some(vid), Some(title)) = (p["videoId"].as_str(), p["title"]["runs"][0]["text"].as_str()) else { continue };
            if vid == id { continue; }
            out.push(Track { id: format!("ytm:{vid}"), title: title.into(), artist: p["longBylineText"]["runs"][0]["text"].as_str().unwrap_or("").into(), duration: p["lengthText"]["runs"][0]["text"].as_str().map(parse_dur).unwrap_or(0.0),
                thumb: p["thumbnail"]["thumbnails"].as_array().and_then(|a| a.last()).and_then(|t| t["url"].as_str()).map(String::from).unwrap_or_else(|| format!("https://i.ytimg.com/vi/{vid}/mqdefault.jpg")), source: "ytmusic".into(), url: format!("https://music.youtube.com/watch?v={vid}") });
        }
        Ok(out)
    }).await.map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------- now playing for desktop widgets (read-only, localhost only)
static NOW: Mutex<String> = Mutex::new(String::new());
fn start_now_server() {
    let Ok(l) = TcpListener::bind("127.0.0.1:8991") else { return };
    std::thread::spawn(move || { for s in l.incoming() { match s { Ok(s) => { std::thread::spawn(move || now_conn(s)); } Err(_) => std::thread::sleep(Duration::from_millis(200)) } } });
}
fn now_conn(mut s: TcpStream) {
    let _ = s.set_read_timeout(Some(Duration::from_secs(5)));
    let (mut buf, mut tmp) = (Vec::new(), [0u8; 1024]);
    while !buf.windows(4).any(|w| w == b"\r\n\r\n") && buf.len() < 8192 { match s.read(&mut tmp) { Ok(0) | Err(_) => return, Ok(n) => buf.extend_from_slice(&tmp[..n]) } }
    let head = String::from_utf8_lossy(&buf).to_lowercase();
    // browsers always send Origin on cross-site requests: refuse them, native widgets don't send it
    let (code, body) = if head.contains("\r\norigin:") { ("403 Forbidden", String::new()) }
        else if head.starts_with("get /now") { ("200 OK", { let g = NOW.lock().unwrap_or_else(|e| e.into_inner()).clone(); if g.is_empty() { "{}".to_string() } else { g } }) }
        else { ("404 Not Found", String::new()) };
    let _ = s.write_all(format!("HTTP/1.1 {code}\r\nContent-Type: application/json; charset=utf-8\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes());
}
#[tauri::command]
fn now_set(json: String) { if json.len() < 3_000_000 { *NOW.lock().unwrap_or_else(|e| e.into_inner()) = json; } }

// desktop notification when the song changes (KDE shows it natively)
#[tauri::command]
fn notify(title: String, body: String) {
    let _ = Command::new("notify-send").args(["-a", "RI Music", "-i", "ri-music", "-t", "4000", &title.chars().take(120).collect::<String>(), &body.chars().take(160).collect::<String>()]).spawn();
}

// ---------------------------------------------------------------- output device (PipeWire / PulseAudio: move this app's streams)
fn pactl_json(what: &str) -> Vec<Value> {
    Command::new("pactl").args(["-f", "json", "list", what]).output().ok().and_then(|o| serde_json::from_slice::<Value>(&o.stdout).ok()).and_then(|v| v.as_array().cloned()).unwrap_or_default()
}
#[tauri::command]
async fn audio_outputs() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let def = Command::new("pactl").arg("get-default-sink").output().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default();
        let list: Vec<Value> = pactl_json("sinks").iter().filter_map(|s| Some(serde_json::json!({ "name": s["name"].as_str()?, "desc": s["description"].as_str().unwrap_or(s["name"].as_str()?) }))).collect();
        if list.is_empty() { return Err("No sound outputs found (pactl is missing or PipeWire is not running)".to_string()); }
        Ok(serde_json::json!({ "default": def, "list": list }))
    }).await.map_err(|e| e.to_string())?
}
// sends every stream RI Music is playing to `sink` ("" = the system default); returns how many were moved
#[tauri::command]
async fn audio_route(sink: String) -> Result<u32, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let target = if sink.is_empty() { "@DEFAULT_SINK@".to_string() } else { sink };
        let mut n = 0;
        for i in pactl_json("sink-inputs") {
            if i["properties"]["application.name"].as_str() != Some("ri-music") { continue; }
            let Some(idx) = i["index"].as_u64() else { continue };
            if Command::new("pactl").args(["move-sink-input", &idx.to_string(), &target]).status().map(|s| s.success()).unwrap_or(false) { n += 1; }
        }
        Ok(n)
    }).await.map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------- offline downloads (yt-dlp -> ~/Music/RI Music)
fn dl_dir() -> PathBuf { home_dir().join("Music/RI Music") }
static DLS: Mutex<Option<Vec<Value>>> = Mutex::new(None);
fn dl_index() -> PathBuf { data_dir().join("downloads.json") }
fn dl_with<R>(f: impl FnOnce(&mut Vec<Value>) -> R) -> R {
    let mut g = DLS.lock().unwrap_or_else(|e| e.into_inner());
    let v = g.get_or_insert_with(|| fs::read_to_string(dl_index()).ok().and_then(|s| serde_json::from_str::<Vec<Value>>(&s).ok()).unwrap_or_default()
        .into_iter().map(|mut e| { if e["state"] == "running" { e["state"] = "error".into(); e["err"] = "interrupted".into(); } e }).collect());
    let r = f(v); let _ = fs::write(dl_index(), serde_json::to_string(v).unwrap_or_default()); r
}
#[tauri::command]
fn dl_list() -> Vec<Value> { dl_with(|v| v.clone()) }
#[tauri::command]
fn dl_start(id: String, title: String, artist: String, thumb: String, url: String) -> Result<(), String> {
    let busy = dl_with(|v| { if let Some(e) = v.iter_mut().find(|e| e["id"] == id.as_str()) { if e["state"] == "done" || e["state"] == "running" { return true; } e["state"] = "running".into(); e["err"] = "".into(); return false; }
        v.push(serde_json::json!({ "id": id, "title": title, "artist": artist, "thumb": thumb, "url": url, "path": "", "size": 0, "state": "running", "err": "" })); false });
    if busy { return Ok(()); }
    fs::create_dir_all(dl_dir()).map_err(|e| e.to_string())?;
    std::thread::spawn(move || {
        let safe = |s: &str| -> String { s.chars().map(|c| if c.is_alphanumeric() || " -_.()&'".contains(c) { c } else { ' ' }).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ") };
        let mut stem = format!("{} - {}", safe(&artist), safe(&title)); stem.truncate(stem.char_indices().nth(110).map(|(i, _)| i).unwrap_or(stem.len()));
        let stem = format!("{} [{}]", stem.trim(), id.chars().rev().take(6).collect::<String>());
        let tpl = dl_dir().join(format!("{stem}.%(ext)s"));
        let o = Command::new(ytdlp()).args(["-f", "bestaudio[ext=m4a]/bestaudio", "--no-playlist", "--no-warnings", "--js-runtimes", "node", "-o"]).arg(&tpl).args(["--print", "after_move:filepath", &url]).output();
        let res = match o { Ok(o) if o.status.success() => { let p = String::from_utf8_lossy(&o.stdout).lines().last().unwrap_or("").trim().to_string(); if p.is_empty() { Err("no file".to_string()) } else { Ok(p) } }
            Ok(o) => Err(String::from_utf8_lossy(&o.stderr).lines().last().unwrap_or("download failed").chars().take(160).collect()), Err(e) => Err(e.to_string()) };
        dl_with(|v| if let Some(e) = v.iter_mut().find(|e| e["id"] == id.as_str()) { match &res {
            Ok(p) => { e["state"] = "done".into(); e["path"] = p.as_str().into(); e["size"] = fs::metadata(p).map(|m| m.len()).unwrap_or(0).into(); }
            Err(m) => { e["state"] = "error".into(); e["err"] = m.as_str().into(); } } });
    });
    Ok(())
}
// test helper: two short tones inside the downloads folder (the only folder the player may serve), returns that folder
#[tauri::command]
fn gapless_files() -> Result<String, String> {
    let d = dl_dir(); fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    for (n, f) in [("a", 440.0f32), ("b", 660.0f32)] {
        let (sr, secs) = (22050u32, 6u32); let len = sr * secs;
        let mut w = Vec::with_capacity(44 + len as usize * 2);
        w.extend_from_slice(b"RIFF"); w.extend_from_slice(&(36 + len * 2).to_le_bytes()); w.extend_from_slice(b"WAVEfmt "); w.extend_from_slice(&16u32.to_le_bytes());
        w.extend_from_slice(&1u16.to_le_bytes()); w.extend_from_slice(&1u16.to_le_bytes()); w.extend_from_slice(&sr.to_le_bytes()); w.extend_from_slice(&(sr * 2).to_le_bytes());
        w.extend_from_slice(&2u16.to_le_bytes()); w.extend_from_slice(&16u16.to_le_bytes()); w.extend_from_slice(b"data"); w.extend_from_slice(&(len * 2).to_le_bytes());
        for i in 0..len { let v = ((i as f32 / sr as f32 * f * std::f32::consts::TAU).sin() * 6000.0) as i16; w.extend_from_slice(&v.to_le_bytes()); }
        fs::write(d.join(format!("_gl_{n}.wav")), w).map_err(|e| e.to_string())?;
    }
    Ok(d.to_string_lossy().into())
}
#[tauri::command]
fn dl_open() { let _ = fs::create_dir_all(dl_dir()); let _ = Command::new("xdg-open").arg(dl_dir()).spawn(); }
#[tauri::command]
fn dl_remove(id: String) {
    dl_with(|v| { if let Some(i) = v.iter().position(|e| e["id"] == id.as_str()) { let e = v.remove(i); if let Some(p) = e["path"].as_str().filter(|p| !p.is_empty()) { if std::path::Path::new(p).starts_with(dl_dir()) { let _ = fs::remove_file(p); } } } });
}

// ---------------------------------------------------------------- media session: MPRIS (media keys, KDE media widget, lock screen) + tray
#[derive(Clone, Default)]
struct MediaState { title: String, artist: String, art: String, playing: bool, has: bool, length_us: i64 }
static MEDIA: Mutex<Option<MediaState>> = Mutex::new(None);
static MCONN: OnceLock<zbus::Connection> = OnceLock::new();
fn media() -> MediaState { MEDIA.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_default() }
fn show_main(app: &tauri::AppHandle) { if let Some(w) = app.get_webview_window("main") { let _ = w.unminimize(); let _ = w.show(); let _ = w.set_focus(); } }
struct MprisRoot { app: tauri::AppHandle }
#[zbus::interface(name = "org.mpris.MediaPlayer2")]
impl MprisRoot {
    fn raise(&self) { show_main(&self.app); }
    fn quit(&self) { self.app.exit(0); }
    #[zbus(property)] fn can_quit(&self) -> bool { true }
    #[zbus(property)] fn can_raise(&self) -> bool { true }
    #[zbus(property)] fn has_track_list(&self) -> bool { false }
    #[zbus(property)] fn identity(&self) -> String { "RI Music".into() }
    #[zbus(property)] fn desktop_entry(&self) -> String { "ri-music".into() }
    #[zbus(property)] fn supported_uri_schemes(&self) -> Vec<String> { vec![] }
    #[zbus(property)] fn supported_mime_types(&self) -> Vec<String> { vec![] }
}
struct MprisPlayer { app: tauri::AppHandle }
#[zbus::interface(name = "org.mpris.MediaPlayer2.Player")]
impl MprisPlayer {
    fn next(&self) { let _ = self.app.emit("remote", "next"); }
    fn previous(&self) { let _ = self.app.emit("remote", "prev"); }
    fn pause(&self) { let _ = self.app.emit("remote", "pause"); }
    fn play_pause(&self) { let _ = self.app.emit("remote", "playpause"); }
    fn stop(&self) { let _ = self.app.emit("remote", "pause"); }
    fn play(&self) { let _ = self.app.emit("remote", "play"); }
    fn seek(&self, _offset: i64) {}
    fn set_position(&self, _track: zbus::zvariant::ObjectPath<'_>, _pos: i64) {}
    fn open_uri(&self, _uri: String) {}
    #[zbus(property)] fn playback_status(&self) -> String { let m = media(); (if m.playing { "Playing" } else if m.has { "Paused" } else { "Stopped" }).into() }
    #[zbus(property)] fn rate(&self) -> f64 { 1.0 }
    #[zbus(property)] fn minimum_rate(&self) -> f64 { 1.0 }
    #[zbus(property)] fn maximum_rate(&self) -> f64 { 1.0 }
    #[zbus(property)] fn volume(&self) -> f64 { 1.0 }
    #[zbus(property)] fn position(&self) -> i64 { 0 }
    #[zbus(property)] fn can_go_next(&self) -> bool { true }
    #[zbus(property)] fn can_go_previous(&self) -> bool { true }
    #[zbus(property)] fn can_play(&self) -> bool { true }
    #[zbus(property)] fn can_pause(&self) -> bool { true }
    #[zbus(property)] fn can_seek(&self) -> bool { false }
    #[zbus(property)] fn can_control(&self) -> bool { true }
    #[zbus(property)]
    fn metadata(&self) -> std::collections::HashMap<String, zbus::zvariant::OwnedValue> {
        use zbus::zvariant::{ObjectPath, OwnedValue, Value};
        let m = media(); let mut h = std::collections::HashMap::new();
        let mut put = |k: &str, v: Value<'_>| { if let Ok(o) = OwnedValue::try_from(v) { h.insert(k.to_string(), o); } };
        if let Ok(p) = ObjectPath::try_from("/org/ri/music/track") { put("mpris:trackid", Value::from(p)); }
        if m.has {
            put("xesam:title", Value::from(m.title.clone()));
            put("xesam:artist", Value::from(vec![m.artist.clone()]));
            if m.art.starts_with("http") { put("mpris:artUrl", Value::from(m.art.clone())); }
            if m.length_us > 0 { put("mpris:length", Value::from(m.length_us)); }
        }
        h
    }
}
async fn mpris_start(app: tauri::AppHandle) -> zbus::Result<zbus::Connection> {
    zbus::connection::Builder::session()?.name("org.mpris.MediaPlayer2.ri_music")?
        .serve_at("/org/mpris/MediaPlayer2", MprisRoot { app: app.clone() })?.serve_at("/org/mpris/MediaPlayer2", MprisPlayer { app })?.build().await
}
#[tauri::command]
fn media_set(title: String, artist: String, art: String, playing: bool, length: f64, has: bool) {
    *MEDIA.lock().unwrap_or_else(|e| e.into_inner()) = Some(MediaState { title, artist, art, playing, has, length_us: (length * 1e6) as i64 });
    if let Some(c) = MCONN.get() { let c = c.clone(); tauri::async_runtime::spawn(async move {
        let Ok(iref) = c.object_server().interface::<_, MprisPlayer>("/org/mpris/MediaPlayer2").await else { return };
        let ctx = iref.signal_emitter(); let p = iref.get().await;
        let _ = p.playback_status_changed(ctx).await; let _ = p.metadata_changed(ctx).await;
    }); }
}
fn make_tray(app: &tauri::App) -> tauri::Result<()> {
    use tauri::{menu::{Menu, MenuItem, PredefinedMenuItem}, tray::TrayIconBuilder};
    let item = |id: &str, t: &str| MenuItem::with_id(app, id, t, true, None::<&str>);
    let (show, pp, next, prev, quit) = (item("show", "Open RI Music")?, item("playpause", "Play / Pause")?, item("next", "Next")?, item("prev", "Previous")?, item("quit", "Quit")?);
    let menu = Menu::with_items(app, &[&show, &PredefinedMenuItem::separator(app)?, &pp, &next, &prev, &PredefinedMenuItem::separator(app)?, &quit])?;
    let mut tb = TrayIconBuilder::with_id("main").tooltip("RI Music").menu(&menu).on_menu_event(|app, ev| match ev.id.as_ref() {
        "show" => show_main(app), "quit" => app.exit(0), id => { let _ = app.emit("remote", id.to_string()); } });
    if let Some(i) = app.default_window_icon() { tb = tb.icon(i.clone()); }
    tb.build(app)?; Ok(())
}

// ---------------------------------------------------------------- system settings: start at login, cache
fn home_dir() -> PathBuf { PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| "/tmp".into())) }
fn autostart_file() -> PathBuf { home_dir().join(".config/autostart/ri-music.desktop") }
#[tauri::command]
fn autostart_get() -> bool { autostart_file().exists() }
#[tauri::command]
fn autostart_set(on: bool) -> Result<(), String> {
    let f = autostart_file();
    if !on { let _ = fs::remove_file(&f); return Ok(()); }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    // prefer the launcher script next to the build (it rebuilds when the source changed)
    let launcher = exe.ancestors().nth(3).map(|d| d.join("ri-music.sh")).filter(|p| p.exists()).unwrap_or(exe);
    if let Some(d) = f.parent() { fs::create_dir_all(d).map_err(|e| e.to_string())?; }
    fs::write(&f, format!("[Desktop Entry]\nType=Application\nName=RI Music\nExec=\"{}\"\nIcon=ri-music\nTerminal=false\nX-GNOME-Autostart-enabled=true\nX-KDE-autostart-after=panel\n", launcher.display())).map_err(|e| e.to_string())
}
fn data_dir() -> PathBuf { home_dir().join(".local/share/app.ri.music") }
const CACHE_DIRS: [&str; 2] = ["WebKitCache", "CacheStorage"];
fn dir_size(p: &std::path::Path) -> u64 {
    let Ok(rd) = fs::read_dir(p) else { return 0 };
    rd.flatten().map(|e| match e.file_type() { Ok(t) if t.is_dir() => dir_size(&e.path()), Ok(_) => e.metadata().map(|m| m.len()).unwrap_or(0), _ => 0 }).sum()
}
#[tauri::command]
fn cache_info() -> Value { let d = data_dir(); serde_json::json!({ "bytes": CACHE_DIRS.iter().map(|c| dir_size(&d.join(c))).sum::<u64>(), "pending": d.join(".clear-cache").exists() }) }
// WebKit holds its cache open while running, so it is cleared at the next start
#[tauri::command]
fn cache_clear() -> Result<(), String> { fs::write(data_dir().join(".clear-cache"), b"1").map_err(|e| e.to_string()) }
fn clear_cache_if_asked() {
    let d = data_dir(); let asked = fs::remove_file(d.join(".clear-cache")).is_ok();
    // size limit chosen in Settings > System (S.sys.cacheMb in the library file); 0 or missing = no limit
    let limit = fs::read_to_string(d.join("library.json")).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v["sys"]["cacheMb"].as_u64()).unwrap_or(0);
    let over = limit > 0 && CACHE_DIRS.iter().map(|c| dir_size(&d.join(c))).sum::<u64>() > limit * 1_048_576;
    if asked || over { for c in CACHE_DIRS { let _ = fs::remove_dir_all(d.join(c)); } }
}

// Keeps the log small: the last 300 KB are plenty to see what happened
fn trim_log(d: &std::path::Path) {
    let p = d.join("ri.log"); let Ok(b) = fs::read(&p) else { return }; if b.len() < 1_000_000 { return; }
    let from = b.len() - 300_000; let from = b[from..].iter().position(|c| *c == b'\n').map(|i| from + i + 1).unwrap_or(from); let _ = write_atomic(&p, &b[from..]);
}
// Quiet upkeep: a good YouTube session before the first click, warm connections while you are listening, nothing at all while you are not.
fn background() {
    if let Some(d) = HELPER_DIR.get() { trim_log(d); }
    store::init(); yt::warm();
    loop {
        std::thread::sleep(Duration::from_secs(40)); helper_rest();
        if now_ms() > URGENT_UNTIL.load(Ordering::Relaxed) + 600_000 { continue; }
        for u in ["https://www.youtube.com/generate_204", "https://music.youtube.com/generate_204"] { let _ = api_agent().get(u).set("User-Agent", IT_UA).call(); }
    }
}

fn main() {
    clear_cache_if_asked();
    start_proxy();
    start_now_server();
    let mut builder = tauri::Builder::default();
    // one RI Music at a time: launching it again brings the open window forward (test runs are exempt)
    if std::env::var("RI_SELFTEST").map(|v| v.is_empty()).unwrap_or(true) {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") { let _ = w.unminimize(); let _ = w.show(); let _ = w.set_focus(); }
        }));
    }
    builder
        .setup(|app| {
            refresh_hosts(&srvs_load(app.handle()));
            if let Ok(d) = app.path().app_data_dir() { let _ = fs::create_dir_all(&d); let _ = HELPER_DIR.set(d.clone()); spotdirect::init(d); tauri::async_runtime::spawn(spotdirect::warm()); std::thread::spawn(background); }
            let _ = fs::create_dir_all(dl_dir()); refresh_hosts(&srvs_load(app.handle()));
            if let Err(e) = make_tray(app) { eprintln!("tray: {e}"); }
            { let h = app.handle().clone(); tauri::async_runtime::spawn(async move { match mpris_start(h).await { Ok(c) => { let _ = MCONN.set(c); } Err(e) => eprintln!("mpris: {e}") } }); }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![mods::mods_list, mods::mods_open, sp_direct_refused, store::prep_submit, store::prep_state, store::store_info, yt_music_types, sp_direct_status, sp_direct_login, sp_direct_logout, sp_direct_url, set_opaque, search, stream_url, stream_info, match_tracks, ytm_radio, ytm_lyrics, now_set, notify, import_playlist, load_state, save_state, spotify_status, spotify_login, spotify_logout, spotify_library, spotify_tracks, log, selftest, scrobble_status, scrobble_lb, scrobble_lf_login, scrobble_lf_web, open_url, google_status, google_logout, google_login, google_library, google_tracks, yt_status, yt_logout, yt_login, yt_library, yt_tracks, video_url, spotify_link, sc_status, sc_logout, sc_login, sc_library, sc_tracks, local_add, local_remove, srv_status, srv_logout, srv_login, plex_login, srv_library, srv_tracks, scrobble_clear, scrobble, discord_set, radio_search, radio_facets, radio_click, radio_play, radio_now, autostart_get, autostart_set, cache_info, cache_clear, audio_outputs, audio_route, dl_list, dl_start, dl_remove, dl_open, gapless_files, media_set])
        .build(tauri::generate_context!())
        .expect("error while building RI Music")
        .run(|_app, event| {
            // WebKit's web process can hit a Mesa heap bug in its own exit cleanup (and KDE then shows a crash report).
            // Stopping our children first lets the app close silently.
            if let tauri::RunEvent::Exit = event { let _ = Command::new("pkill").args(["-9", "-P", &std::process::id().to_string()]).status(); }
        });
}

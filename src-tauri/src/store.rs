// Local audio store + background preparation worker.
//
// Design taken from two repos I read in full for this:
//  * ytm-rs `stream.rs`: a file is split into fixed blocks (a tiny first block so playback can start after a few hundred bytes, then
//    256 KB ones); download workers always take the first missing block at or after the one the player is waiting on; a stream URL that
//    starts being refused is refreshed; a prefetch only keeps the start of a song until it is really played.
//  * librespot / spotifast (`prefetch`): the start of the upcoming songs is kept ready so a skip plays at once; requests are spaced out;
//    loads of songs you skipped past stop.
//
// Everything lives on disk (app data dir /audio): `<key>.bin` (sparse file) + `<key>.idx` (which blocks are there), so a song you have
// prepared once starts from disk in milliseconds, also after a restart and even while YouTube is refusing new lookups.
// `/a?v=<video id>&q=<quality>` is the local address the player gets; the proxy answers it from the store and fetches what is missing.
use super::*;
use std::collections::HashMap;
use std::os::unix::fs::{FileExt, MetadataExt};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize};
use std::sync::{Arc, Condvar};

const FIRST: u64 = 64 * 1024;
const BLOCK: u64 = 256 * 1024;
const HEAD_BLOCKS: usize = 3;               // 64 KB + 2 x 256 KB: about 18 s of audio, enough to start and to ride out a lookup
const WORKERS: usize = 3;
const CAP_BYTES: u64 = 3 << 30;
const BIG: u64 = 16 << 20;                    // longer than about 17 minutes (mixes, albums): never fetched whole ahead of time, only around where you listen
const OPEN_MAX: usize = 48;                  // files kept open at most; the desktop allows an app only 1024 in total

fn block_start(i: usize) -> u64 { if i == 0 { 0 } else { FIRST + (i as u64 - 1) * BLOCK } }
fn block_of(pos: u64) -> usize { if pos < FIRST { 0 } else { 1 + ((pos - FIRST) / BLOCK) as usize } }
fn block_count(total: u64) -> usize { if total == 0 { 0 } else { block_of(total - 1) + 1 } }
fn block_range(i: usize, total: u64) -> (u64, u64) { let s = block_start(i); let e = if i == 0 { FIRST } else { s + BLOCK }; (s, e.min(total) - 1) }

pub fn qtag(q: Option<&str>) -> &'static str { match q { Some("low") => "low", Some("high") => "high", _ => "std" } }
pub fn local_route(vid: &str, q: &str) -> Option<String> { PORT.get().map(|p| format!("http://127.0.0.1:{p}/a?v={vid}&q={q}")) }
use yt::param;
fn log(msg: String) { flog(&msg); }
fn dir() -> Option<PathBuf> { HELPER_DIR.get().map(|d| d.join("audio")) }

// ------------------------------------------------------------------ the block store
pub struct Store { key: String, pub total: u64, file: fs::File, have: Mutex<Vec<bool>>, unsaved: AtomicU32 }
static STORES: Mutex<Option<HashMap<String, Arc<Store>>>> = Mutex::new(None);

// the block list of an .idx file, if it belongs to a file of this size
fn read_idx(p: &std::path::Path, total: u64) -> Option<Vec<bool>> {
    let t = fs::read_to_string(p).ok()?; let mut ls = t.lines(); if ls.next()?.parse::<u64>().ok()? != total { return None; }
    let hex = ls.next().unwrap_or("").as_bytes(); let bytes: Vec<u8> = hex.chunks(2).map(|c| std::str::from_utf8(c).ok().and_then(|c| u8::from_str_radix(c, 16).ok()).unwrap_or(0)).collect();
    Some((0..block_count(total)).map(|i| bytes.get(i / 8).map(|b| b >> (i % 8) & 1 == 1).unwrap_or(false)).collect())
}
fn head_of(h: &[bool]) -> bool { let n = h.len(); n == 0 || ((0..HEAD_BLOCKS.min(n)).all(|i| h[i]) && h[n - 1]) }
pub fn store_open(key: &str, total: u64) -> Option<Arc<Store>> {
    let mut g = lk(&STORES); let m = g.get_or_insert_with(HashMap::new);
    if let Some(s) = m.get(key) { if s.total == total { return Some(s.clone()); } }
    if m.len() >= OPEN_MAX { m.retain(|_, s| Arc::strong_count(s) > 1); }          // close the files nobody is using
    let d = dir()?; let _ = fs::create_dir_all(&d);
    let (bin, idx) = (d.join(format!("{key}.bin")), d.join(format!("{key}.idx")));
    let old = fs::metadata(&bin).ok().filter(|m| m.len() == total);
    let file = fs::OpenOptions::new().create(true).read(true).write(true).open(&bin).ok()?;
    // Without a block list only a file that really takes up its whole size on disk is a finished one. (A file gets its full LENGTH before its
    // first byte arrives; trusting the length alone made half-fetched songs count as complete and go silent after some seconds.)
    let mut have = match (&old, read_idx(&idx, total)) { (Some(_), Some(h)) => h, (Some(m), None) if m.blocks() * 512 >= total => vec![true; block_count(total)], _ => vec![] };
    let mut magic = [0u8; 8]; let starts_ok = file.read_exact_at(&mut magic, 0).is_ok() && (&magic[4..] == b"ftyp" || magic[..4] == [0x1a, 0x45, 0xdf, 0xa3]);
    let fresh = have.is_empty() || (have[0] && !starts_ok);
    if fresh { let _ = file.set_len(0); let _ = file.set_len(total); have = vec![false; block_count(total)]; }
    let s = Arc::new(Store { key: key.to_string(), total, file, have: Mutex::new(have), unsaved: AtomicU32::new(0) });
    if fresh { s.save_idx(); }
    m.insert(key.to_string(), s.clone()); Some(s)
}
// what is on disk, without opening the song (asked for hundreds of songs at a time)
fn peek(key: &str, total: u64) -> &'static str {
    let h = match lk(&STORES).as_ref().and_then(|m| m.get(key)).filter(|s| s.total == total) { Some(s) => Some(lk(&s.have).clone()), None => None };
    let h = h.or_else(|| { let d = dir()?; fs::metadata(d.join(format!("{key}.bin"))).ok().filter(|m| m.len() == total)?; read_idx(&d.join(format!("{key}.idx")), total) });
    match h { Some(h) if h.iter().all(|b| *b) => "full", Some(h) if head_of(&h) => "head", _ => "none" }
}
impl Drop for Store { fn drop(&mut self) { if self.unsaved.load(Ordering::Relaxed) > 0 { self.save_idx(); } } }
impl Store {
    fn n(&self) -> usize { block_count(self.total) }
    pub fn has(&self, i: usize) -> bool { self.have.lock().unwrap_or_else(|e| e.into_inner()).get(i).copied().unwrap_or(false) }
    pub fn complete(&self) -> bool { self.have.lock().unwrap_or_else(|e| e.into_inner()).iter().all(|b| *b) }
    // the first ~18 s and the last block (the player always asks for both before it starts)
    pub fn head_ready(&self) -> bool { head_of(&lk(&self.have)) }
    fn put(&self, i: usize, data: &[u8]) -> bool {
        if self.file.write_all_at(data, block_start(i)).is_err() { return false; }
        self.have.lock().unwrap_or_else(|e| e.into_inner())[i] = true;
        if self.unsaved.fetch_add(1, Ordering::Relaxed) >= 3 || i + 1 == self.n() { self.save_idx(); }
        true
    }
    fn read(&self, pos: u64, len: u64) -> Option<Vec<u8>> { let mut b = vec![0u8; len as usize]; self.file.read_exact_at(&mut b, pos).ok()?; Some(b) }
    fn save_idx(&self) {
        self.unsaved.store(0, Ordering::Relaxed);
        let h = self.have.lock().unwrap_or_else(|e| e.into_inner()); let mut bytes = vec![0u8; (h.len() + 7) / 8]; for (i, b) in h.iter().enumerate() { if *b { bytes[i / 8] |= 1 << (i % 8); } }
        let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
        if let Some(d) = dir() { let _ = write_atomic(&d.join(format!("{}.idx", self.key)), format!("{}\n{hex}\n", self.total).as_bytes()); }
    }
}

// ------------------------------------------------------------------ video id -> file, and the latest stream address
// vid:quality -> (key, total bytes, itag): lets a song be served from disk without asking YouTube anything. Kept in vidmap.json.
static VIDMAP: Mutex<Option<HashMap<String, (String, u64, u32)>>> = Mutex::new(None);
static VIDMAP_DIRTY: AtomicBool = AtomicBool::new(false);
static SOURCES: Mutex<Option<HashMap<String, (String, u64)>>> = Mutex::new(None);    // vid:quality -> (googlevideo address, expires)
fn vm_file() -> Option<PathBuf> { HELPER_DIR.get().map(|d| d.join("vidmap.json")) }
pub fn vidmap_get(vid: &str, q: &str) -> Option<(String, u64, u32)> {
    let mut g = VIDMAP.lock().unwrap_or_else(|e| e.into_inner());
    let m = g.get_or_insert_with(|| vm_file().and_then(|p| fs::read_to_string(p).ok()).and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default());
    m.get(&format!("{vid}:{q}")).cloned()
}
fn vidmap_set(vid: &str, q: &str, v: (String, u64, u32)) {
    let _ = vidmap_get(vid, q); let mut g = VIDMAP.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(m) = g.as_mut() { if m.get(&format!("{vid}:{q}")) != Some(&v) { m.insert(format!("{vid}:{q}"), v); VIDMAP_DIRTY.store(true, Ordering::Relaxed); } }
}
fn vidmap_save() { if VIDMAP_DIRTY.swap(false, Ordering::Relaxed) { if let (Some(p), Some(m)) = (vm_file(), VIDMAP.lock().unwrap_or_else(|e| e.into_inner()).as_ref()) { if let Ok(t) = serde_json::to_string(m) { let _ = write_atomic(&p, t.as_bytes()); } } } }
// A fresh stream address for a video: remember what file it belongs to and where to fetch it.
// (The `id` inside an address is different on every lookup, so files are named after the video, the format and the size instead. Naming them after
// that `id` made every new lookup forget what was already saved.)
pub fn note_source(vid: &str, q: &str, url: &str) -> Option<(String, u64, u32)> {
    let itag: u32 = param(url, "itag")?.parse().ok()?; let total: u64 = param(url, "clen")?.parse().ok()?;
    let v = match vidmap_get(vid, q) { Some(old) if old.1 == total && old.2 == itag => old, _ => (format!("{vid}-{itag}-{total}"), total, itag) };
    let exp = param(url, "expire").and_then(|e| e.parse::<u64>().ok()).unwrap_or(now() + 10800).saturating_sub(600);
    { let mut g = lk(&SOURCES); let m = g.get_or_insert_with(HashMap::new); if m.len() >= 300 { let n = now(); m.retain(|_, s| s.1 > n); } m.insert(format!("{vid}:{q}"), (url.to_string(), exp)); }
    vidmap_set(vid, q, v.clone()); Some(v)
}
// the address in use for this song, only if it is for exactly this file (another format's bytes must never land in it)
fn source_url(vid: &str, q: &str, total: u64) -> Option<String> { lk(&SOURCES).as_ref()?.get(&format!("{vid}:{q}")).filter(|s| s.1 > now() && param(&s.0, "clen").and_then(|c| c.parse().ok()) == Some(total)).map(|s| s.0.clone()) }
fn drop_source(vid: &str, q: &str) { if let Some(m) = lk(&SOURCES).as_mut() { m.remove(&format!("{vid}:{q}")); } }
// a new address for the same file: same video, same format, same size
fn fresh_source(vid: &str, q: &str, itag: u32, total: u64, urgent: bool) -> Option<String> {
    yt::forget(vid); drop_source(vid, q); let fits = |u: &String| param(u, "clen").and_then(|c| c.parse().ok()) == Some(total);
    let mut u = yt::audio(vid, Some(q), Some(itag), urgent).ok().filter(fits);
    if u.is_none() && urgent { u = resolve_helper(&format!("https://www.youtube.com/watch?v={vid}"), Some(&itag.to_string())).ok().map(|r| r.0).filter(fits); }
    let u = u?; note_source(vid, q, &u); log(format!("audio store: fresh stream address for {vid}")); Some(u)
}
pub fn head_ready(vid: &str, q: &str) -> bool { state(vid, q) != "none" }
pub fn state(vid: &str, q: &str) -> &'static str { vidmap_get(vid, q).map(|(k, t, _)| peek(&k, t)).unwrap_or("none") }

// ------------------------------------------------------------------ download jobs
pub struct Job { vid: String, q: String, itag: u32, store: Arc<Store>, touched: AtomicU64, url: Mutex<(String, u32)>, want: AtomicUsize, full: AtomicBool, urgent: AtomicBool,
                 inflight: Mutex<Vec<bool>>, workers: AtomicUsize, failed: AtomicBool, refreshes: AtomicU32, renew: Mutex<()>, wake: (Mutex<()>, Condvar) }
static JOBS: Mutex<Option<HashMap<String, Arc<Job>>>> = Mutex::new(None);
impl Job {
    fn notify(&self) { let _g = self.wake.0.lock().unwrap_or_else(|e| e.into_inner()); self.wake.1.notify_all(); }
    fn done(&self) -> bool { self.failed.load(Ordering::Relaxed) || if self.full.load(Ordering::Relaxed) { self.store.complete() } else { self.store.head_ready() } }
    // ytm-rs: take the first missing block at or after the one the player waits on, wrapping round; a head-only job only wants the head and the last block
    fn claim(&self) -> Option<usize> {
        let n = self.store.n(); if n == 0 { return None; }
        let start = self.want.load(Ordering::Relaxed).min(n - 1); let full = self.full.load(Ordering::Relaxed);
        let mut fl = self.inflight.lock().unwrap_or_else(|e| e.into_inner());
        for i in (start..n).chain(0..start) {
            if self.store.has(i) || fl[i] { continue; }
            if !full && !(i < HEAD_BLOCKS || i == n - 1) { continue; }
            fl[i] = true; return Some(i);
        }
        None
    }
    fn busy(&self) -> bool { self.inflight.lock().unwrap_or_else(|e| e.into_inner()).iter().any(|b| *b) }
}
pub fn job_ensure(vid: &str, q: &str, store: Arc<Store>, url: &str, full: bool, urgent: bool) -> Arc<Job> {
    let full = full && (urgent || store.total <= BIG);
    let id = format!("{vid}:{q}");
    let mut g = JOBS.lock().unwrap_or_else(|e| e.into_inner()); let m = g.get_or_insert_with(HashMap::new);
    if let Some(j) = m.get(&id) { if !j.failed.load(Ordering::Relaxed) && Arc::ptr_eq(&j.store, &store) {
        if full { j.full.store(true, Ordering::Relaxed); } if urgent { j.urgent.store(true, Ordering::Relaxed); }
        j.touched.store(now(), Ordering::Relaxed);
        { let mut u = j.url.lock().unwrap_or_else(|e| e.into_inner()); if u.0 != url { *u = (url.to_string(), u.1 + 1); } }
        if j.workers.load(Ordering::Relaxed) < WORKERS { spawn_workers(j.clone()); }
        return j.clone();
    } }
    let n = store.n();
    let j = Arc::new(Job { vid: vid.to_string(), q: q.to_string(), itag: param(url, "itag").and_then(|i| i.parse().ok()).unwrap_or(0), store, touched: AtomicU64::new(now()), url: Mutex::new((url.to_string(), 0)), want: AtomicUsize::new(0), full: AtomicBool::new(full), urgent: AtomicBool::new(urgent),
        inflight: Mutex::new(vec![false; n]), workers: AtomicUsize::new(0), failed: AtomicBool::new(false), refreshes: AtomicU32::new(0), renew: Mutex::new(()), wake: (Mutex::new(()), Condvar::new()) });
    m.insert(id, j.clone()); drop(g); spawn_workers(j.clone()); j
}
fn spawn_workers(j: Arc<Job>) {
    while j.workers.load(Ordering::Relaxed) < WORKERS {
        j.workers.fetch_add(1, Ordering::Relaxed); let jj = j.clone();
        std::thread::spawn(move || { let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| job_worker(&jj))); if jj.workers.fetch_sub(1, Ordering::Relaxed) == 1 { job_over(&jj); } });
    }
}
// the last worker left: save the block list and let go of the job, so its file can be closed
fn job_over(j: &Arc<Job>) {
    if j.store.unsaved.load(Ordering::Relaxed) > 0 { j.store.save_idx(); }
    { let mut g = lk(&JOBS); if let Some(m) = g.as_mut() { let id = format!("{}:{}", j.vid, j.q); if j.workers.load(Ordering::Relaxed) == 0 && m.get(&id).map(|x| Arc::ptr_eq(x, j)).unwrap_or(false) { m.remove(&id); } } }
    j.notify();
}
// a dead address (403/410) gets a fresh one, up to 3 times per song, as ytm-rs does
fn renew(j: &Job, seen: u32) -> bool {
    let _g = lk(&j.renew);
    if lk(&j.url).1 != seen { return true; }                             // another worker already did
    if j.refreshes.fetch_add(1, Ordering::Relaxed) >= 3 { return false; }
    match fresh_source(&j.vid, &j.q, j.itag, j.store.total, j.urgent.load(Ordering::Relaxed)) { Some(u) => { *lk(&j.url) = (u, seen + 1); true } None => false }
}
fn job_worker(j: &Arc<Job>) {
    let total = j.store.total; let mut idle = 0u32;
    loop {
        if j.failed.load(Ordering::Relaxed) { return; }
        if total > BIG && now().saturating_sub(j.touched.load(Ordering::Relaxed)) > 30 { j.full.store(false, Ordering::Relaxed); }   // a long mix nobody is reading right now: stop here, serve() picks it up again
        let Some(i) = j.claim() else {
            if j.done() { return; }
            if !j.busy() && j.store.n() > 0 { idle += 1; if idle > 200 { return; } }       // nothing left that this job wants
            std::thread::sleep(Duration::from_millis(15)); if !j.busy() && j.done() { return; } continue;
        };
        idle = 0;
        if !j.urgent.load(Ordering::Relaxed) { yield_to_urgent(); }      // songs nobody waits for give way to the one that is
        let (a, b) = block_range(i, total); let mut ok = false;
        for k in 0..5u32 {
            let (u, gen) = lk(&j.url).clone();
            match yt::gv_get(&u, a, b) {
                Ok(buf) => { ok = j.store.put(i, &buf); break; }
                Err(yt::GvErr::Refused) => if !renew(j, gen) { break; },
                Err(yt::GvErr::Net) => std::thread::sleep(Duration::from_millis(250 << k)),
            }
        }
        j.inflight.lock().unwrap_or_else(|e| e.into_inner())[i] = false;
        if !ok { j.failed.store(true, Ordering::Relaxed); j.notify(); return; }
        j.notify();
    }
}

// ------------------------------------------------------------------ answering the player: /a?v=...&q=...
fn mime_of(itag: u32) -> &'static str { match itag { 249 | 250 | 251 | 171 => "audio/webm", _ => "audio/mp4" } }
// address + file for a song that has no local info yet: ask YouTube now (a click is waiting)
fn learn(vid: &str, q: &str) -> Option<(String, u64, u32)> {
    let page = format!("https://www.youtube.com/watch?v={vid}");
    let (u, _) = resolve_raw_chain(&page, if q == "std" { None } else { Some(q) }, true).ok()?; note_source(vid, q, &u)
}
pub fn serve(s: &mut TcpStream, vid: &str, q: &str, range: Option<String>, cors: &str, head: bool) {
    let fail = |s: &mut TcpStream, c: &str| { let _ = s.write_all(format!("HTTP/1.1 {c}\r\n{cors}Content-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()); };
    if vid.len() != 11 || !vid.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') { return fail(s, "400 Bad Request"); }
    let q = qtag(Some(q)); urgent_mark(1500);
    let info = vidmap_get(vid, q).or_else(|| learn(vid, q));
    let Some((key, total, itag)) = info else { return fail(s, "502 Bad Gateway") };
    let Some(store) = store_open(&key, total) else { return fail(s, "500 Internal Server Error") };
    let _ = store.file.set_modified(SystemTime::now());                  // recently played files are the last to be trimmed
    if total == 0 { return fail(s, "404 Not Found"); }
    let last = total - 1;
    let (start, end) = match range.as_deref().and_then(|r| r.strip_prefix("bytes=")) {
        Some(spec) => { let mut it = spec.splitn(2, '-'); let a = it.next().and_then(|x| x.parse::<u64>().ok()); let b = it.next().and_then(|x| x.parse::<u64>().ok());
            match (a, b) { (Some(a), Some(b)) => (a, b.min(last)), (Some(a), None) => (a, last), (None, Some(n)) => (total.saturating_sub(n), last), _ => (0, last) } }
        None => (0, last),
    };
    if start > last || end < start { return fail(s, "416 Range Not Satisfiable"); }
    let partial = range.is_some();
    let mut h = format!("HTTP/1.1 {}\r\n{cors}Content-Type: {}\r\nAccept-Ranges: bytes\r\nContent-Length: {}\r\nConnection: close\r\n", if partial { "206 Partial Content" } else { "200 OK" }, mime_of(itag), end - start + 1);
    if partial { h.push_str(&format!("Content-Range: bytes {start}-{end}/{total}\r\n")); }
    h.push_str("\r\n");
    if s.write_all(h.as_bytes()).is_err() || head { return; }
    let mut job: Option<Arc<Job>> = None;
    for i in block_of(start)..=block_of(end) {
        let (t0, mut tries) = (Instant::now(), 0);
        while !store.has(i) {                                            // the part is missing: see to it that somebody is fetching it, and wait
            urgent_mark(1500);
            if t0.elapsed() > Duration::from_secs(45) { log(format!("audio store: gave up waiting for part {i} of {vid}")); return; }
            if job.as_ref().map(|j| j.failed.load(Ordering::Relaxed) || j.workers.load(Ordering::Relaxed) == 0).unwrap_or(true) {
                if job.take().map(|j| j.failed.load(Ordering::Relaxed)).unwrap_or(false) { drop_source(vid, q); std::thread::sleep(Duration::from_millis(500)); }
                tries += 1;
                let Some(url) = source_url(vid, q, total).or_else(|| fresh_source(vid, q, itag, total, true)) else {
                    if tries < 3 { std::thread::sleep(Duration::from_millis(700)); continue; }
                    // this format is gone: find another one. The player notices the early end, asks again at the same second and gets that file.
                    learn(vid, q); log(format!("audio store: {vid} has no address for format {itag} any more")); return;
                };
                job = Some(job_ensure(vid, q, store.clone(), &url, true, true));
            }
            let j = job.as_ref().unwrap(); j.want.store(i, Ordering::Relaxed); j.touched.store(now(), Ordering::Relaxed); j.urgent.store(true, Ordering::Relaxed); j.full.store(true, Ordering::Relaxed);
            let g = lk(&j.wake.0); if !store.has(i) { let _ = j.wake.1.wait_timeout(g, Duration::from_millis(40)); }
        }
        if let Some(j) = &job { j.touched.store(now(), Ordering::Relaxed); }
        let (bs, be) = block_range(i, total); let (a, b) = (start.max(bs), end.min(be));
        match store.read(a, b - a + 1) { Some(d) => { if s.write_all(&d).is_err() { return; } } None => return }
    }
}

// A song was just resolved: start fetching it right away (a click: the whole file, newest block first; otherwise only the head).
pub fn kick(vid: &str, q: &str, url: &str, urgent: bool) {
    if let Some((k, t, _)) = vidmap_get(vid, q) { if let Some(st) = store_open(&k, t) { job_ensure(vid, q, st, url, urgent, urgent); } }
}
// A song whose start is on disk was clicked: play from disk now, and in the background get an address and fetch the rest.
pub fn fill_async(vid: &str, q: &str) {
    let (vid, q) = (vid.to_string(), q.to_string());
    std::thread::spawn(move || {
        let Some((k, t, itag)) = vidmap_get(&vid, &q) else { return }; let Some(st) = store_open(&k, t) else { return };
        if st.complete() { return; }
        let url = source_url(&vid, &q, t).or_else(|| fresh_source(&vid, &q, itag, t, true));
        if let Some(u) = url { job_ensure(&vid, &q, st, &u, true, true); }
    });
}

// ------------------------------------------------------------------ the background worker: gets songs ready before they are clicked
#[derive(Deserialize, Clone)]
pub struct PrepIn { pub id: String, pub url: String, #[serde(default)] pub dur: f64 }
#[derive(Clone)]
struct PrepItem { pin: PrepIn, prio: u8, full: bool, batch: u64, idx: usize, q: String }
static PREP_Q: Mutex<Vec<PrepItem>> = Mutex::new(Vec::new());
static PREP_THREADS: AtomicUsize = AtomicUsize::new(0);
static PREP_BATCH: AtomicU64 = AtomicU64::new(0);

// the YouTube video a song plays from: a YouTube link as it is, or (Spotify songs) what the matcher found; `search` false = only what is already known
fn video_of(pin: &PrepIn, search: bool) -> Option<String> {
    let (base, d) = split_dur(&pin.url); let dur = if d > 0.0 { d } else { pin.dur };
    if let Some(q) = base.strip_prefix("ytsearch1:") {
        let q = q.trim_end_matches(" audio").trim();
        let t = if search { ytm_match(q, dur) } else { ytm_match_cached(q, dur) }?; return yt_video_id(&t.url);
    }
    yt_video_id(base)
}
fn prep_state_of(pin: &PrepIn, q: &str) -> &'static str { match video_of(pin, false) { Some(v) => state(&v, q), None => "none" } }

enum Prep { Done, Retry(u64) }
// A lookup for the worker. Library/list work (priority 3 and below) only gets part of the 10-minute budget so the songs you are about to play always have room;
// a full budget or a YouTube cool-down makes the worker WAIT and try again, it never drops the song.
static LOW_NEXT: Mutex<Option<Instant>> = Mutex::new(None);
// library/list lookups: at most one every 3 seconds, however many workers there are
fn low_gate() { let slot = { let mut g = LOW_NEXT.lock().unwrap_or_else(|e| e.into_inner()); let n = Instant::now(); let s = g.filter(|t| *t > n).unwrap_or(n); *g = Some(s + Duration::from_secs(3)); s }; let n = Instant::now(); if slot > n { std::thread::sleep(slot - n); } }
fn lookup(vid: &str, q: &str, only: Option<u32>, low: bool) -> Result<String, Prep> {
    if api_cooling() { return Err(Prep::Retry(60)); }
    if low && api_budget_len() >= 60 { return Err(Prep::Retry(40)); }
    if low { low_gate(); }
    match yt::audio(vid, Some(q), only, false) {
        Ok(u) => Ok(u),
        Err(e) if e.contains("budget") || e.contains("cooling") => Err(Prep::Retry(45)),
        Err(e) => { if e.starts_with("player:") && !api_cooling() { note_gone(vid); } log(format!("prep: lookup for {vid} failed: {e}")); Err(Prep::Done) }
    }
}
// songs YouTube says are gone, private or age-locked: not asked about again for 12 hours
static GONE: Mutex<Option<HashMap<String, u64>>> = Mutex::new(None);
fn is_gone(vid: &str) -> bool { lk(&GONE).as_ref().and_then(|m| m.get(vid)).map(|t| *t > now()).unwrap_or(false) }
fn note_gone(vid: &str) { let mut g = lk(&GONE); let m = g.get_or_insert_with(HashMap::new); if m.len() > 2000 { m.clear(); } m.insert(vid.to_string(), now() + 12 * 3600); }
fn prep_one(it: &PrepItem) -> Prep {
    let q = it.q.as_str(); let low = it.prio <= 3;
    yield_to_urgent();
    let searched = { let (b, _) = split_dur(&it.pin.url); b.starts_with("ytsearch1:") && video_of(&it.pin, false).is_none() };
    if it.pin.url.contains("soundcloud.com") || it.pin.url.starts_with("direct:") { return Prep::Done; }                  // only YouTube songs are prepared
    let Some(vid) = video_of(&it.pin, true) else { log(format!("prep: {} no YouTube match", it.pin.id)); return Prep::Done };
    if is_gone(&vid) { return Prep::Done; }
    if searched { std::thread::sleep(Duration::from_millis(300)); }      // a search is a request too: keep the pace gentle
    let want_full = it.full;
    let (key, total, url) = match vidmap_get(&vid, q) {
        Some((k, t, itag)) => {
            let there = peek(&k, t); if there == "full" || (there == "head" && (!want_full || t > BIG)) { return Prep::Done; }            // already ready
            match source_url(&vid, q, t) { Some(u) => (k, t, u), None => {
                // the same format first (the file goes on where it was); if that one is gone, any format (a new file)
                let u = match lookup(&vid, q, Some(itag), low) { Ok(u) => Ok(u), Err(Prep::Done) => lookup(&vid, q, None, low), Err(p) => Err(p) };
                match u { Ok(u) => match note_source(&vid, q, &u) { Some((k, t, _)) => (k, t, u), None => return Prep::Done }, Err(p) => return p }
            } }
        }
        None => match lookup(&vid, q, None, low) {
            Ok(u) => match note_source(&vid, q, &u) { Some((k, t, _)) => (k, t, u), None => return Prep::Done },
            Err(p) => return p,
        },
    };
    let Some(st) = store_open(&key, total) else { return Prep::Done };
    let j = job_ensure(&vid, q, st, &url, want_full, false);
    let t_job = std::time::Instant::now();
    let t0 = std::time::Instant::now();
    while !j.done() && j.workers.load(Ordering::Relaxed) > 0 && t0.elapsed() < Duration::from_secs(90) { let g = j.wake.0.lock().unwrap_or_else(|e| e.into_inner()); let _ = j.wake.1.wait_timeout(g, Duration::from_millis(200)); }
    if it.prio >= 6 || j.failed.load(Ordering::Relaxed) { log(format!("prep: {} {} in {} ms ({})", vid, if j.failed.load(Ordering::Relaxed) { "FAILED" } else if want_full { "saved" } else { "head saved" }, t_job.elapsed().as_millis(), it.prio)); }
    Prep::Done
}
fn prep_loop() {
    loop {
        let item = { let mut q = lk(&PREP_Q);
            match q.iter().enumerate().max_by_key(|(_, x)| (x.prio, x.batch, std::cmp::Reverse(x.idx))).map(|(i, _)| i) {
                Some(i) => q.swap_remove(i),
                None => { PREP_THREADS.fetch_sub(1, Ordering::Relaxed); return; }          // counted down while the list is still locked: a new song cannot slip in between
            } };
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| prep_one(&item))).unwrap_or(Prep::Done);
        if let Prep::Retry(secs) = r {
            let prio = item.prio; { let mut q = lk(&PREP_Q); if !q.iter().any(|x| x.pin.id == item.pin.id && x.q == item.q) { q.push(item); } }
            for _ in 0..secs { std::thread::sleep(Duration::from_secs(1)); if lk(&PREP_Q).iter().any(|x| x.prio > prio) { break; } }   // wake early for more important songs
        }
    }
}
#[tauri::command]
pub fn prep_submit(items: Vec<PrepIn>, prio: u8, full: bool, quality: Option<String>, replace: Option<bool>) {
    let q = qtag(quality.as_deref()).to_string(); let batch = PREP_BATCH.fetch_add(1, Ordering::Relaxed) + 1;
    { let mut qu = PREP_Q.lock().unwrap_or_else(|e| e.into_inner());
      if replace.unwrap_or(false) { qu.retain(|x| x.prio != prio); }
      for (idx, pin) in items.into_iter().enumerate().take(600) { if let Some(old) = qu.iter().position(|x| x.pin.id == pin.id && x.q == q) { if qu[old].prio >= prio && (qu[old].full || !full) { continue; } qu.swap_remove(old); } qu.push(PrepItem { pin, prio, full, batch, idx, q: q.clone() }); }
      let extra = qu.len().saturating_sub(800); if extra > 0 { qu.sort_by_key(|x| (x.prio, x.batch)); qu.drain(0..extra); }
    while PREP_THREADS.load(Ordering::Relaxed) < 2 { PREP_THREADS.fetch_add(1, Ordering::Relaxed); std::thread::spawn(prep_loop); } }
}
// "none" | "head" | "full" for each song: what is on disk right now (no network)
#[tauri::command]
pub async fn prep_state(items: Vec<PrepIn>, quality: Option<String>) -> Vec<String> { let q = qtag(quality.as_deref()); items.iter().map(|p| prep_state_of(p, q).to_string()).collect() }
// ids of everything prepared + the size of the store (for Settings)
#[tauri::command]
pub async fn store_info() -> Value { let d = dir(); let (mut n, mut bytes) = (0u64, 0u64); if let Some(d) = d { for e in fs::read_dir(d).into_iter().flatten().flatten() { if e.path().extension().map(|x| x == "bin").unwrap_or(false) { n += 1; bytes += e.metadata().map(|m| m.blocks() * 512).unwrap_or(0); } } } serde_json::json!({ "songs": n, "bytes": bytes, "queued": PREP_Q.lock().unwrap_or_else(|e| e.into_inner()).len() }) }

// ------------------------------------------------------------------ housekeeping
pub fn init() {
    std::thread::spawn(|| {
        trim();
        loop { std::thread::sleep(Duration::from_secs(5)); vidmap_save(); }
    });
}
// keep the store under about 3 GB: the files not touched for longest go first (with their .idx); leftovers of the earlier scheme go at once
fn trim() {
    let Some(d) = dir() else { return };
    let _ = vidmap_get("", "");                                          // loads the map
    let used: std::collections::HashSet<String> = lk(&VIDMAP).as_ref().map(|m| m.values().map(|v| v.0.clone()).collect()).unwrap_or_default();
    let day_ago = SystemTime::now() - Duration::from_secs(86400); let (mut n, mut freed) = (0, 0u64);
    let mut files: Vec<(SystemTime, u64, PathBuf)> = vec![];
    for e in fs::read_dir(&d).into_iter().flatten().flatten() {
        let p = e.path(); let Ok(m) = e.metadata() else { continue };
        match p.extension().and_then(|x| x.to_str()) {
            Some("part") => { let _ = fs::remove_file(&p); }
            Some("bin") => {
                let size = m.blocks() * 512; let when = m.modified().unwrap_or(UNIX_EPOCH);
                // cache files no song points at any more (left behind by the old naming)
                if !used.is_empty() && when < day_ago && !p.file_stem().and_then(|k| k.to_str()).map(|k| used.contains(k)).unwrap_or(true) { let _ = fs::remove_file(p.with_extension("idx")); if fs::remove_file(&p).is_ok() { n += 1; freed += size; } }
                else { files.push((when, size, p)); }
            }
            Some("tmp") if m.modified().map(|t| t < day_ago).unwrap_or(false) => { let _ = fs::remove_file(&p); }
            _ => {}
        }
    }
    if n > 0 { log(format!("audio store: removed {n} unused cache files, {} MB", freed >> 20)); }
    let mut sum: u64 = files.iter().map(|f| f.1).sum(); if sum <= CAP_BYTES { return; }
    files.sort_by_key(|f| f.0);
    for (_, l, p) in files { if sum <= CAP_BYTES * 2 / 3 { break; } let _ = fs::remove_file(p.with_extension("idx")); if fs::remove_file(&p).is_ok() { sum = sum.saturating_sub(l); } }
}

#[cfg(test)]
mod tests {
    use super::*;
    // one data folder for all tests of this run (HELPER_DIR can only be set once)
    fn setup() -> PathBuf { let d = HELPER_DIR.get_or_init(|| std::env::temp_dir().join(format!("ri-store-test-{}", std::process::id()))).join("audio"); fs::create_dir_all(&d).unwrap(); d }
    fn block(i: usize, total: u64) -> Vec<u8> { let (a, b) = block_range(i, total); let mut v = vec![7u8; (b - a + 1) as usize]; if i == 0 { v[4..8].copy_from_slice(b"ftyp"); } v }
    fn url(id: &str, itag: u32, clen: u64) -> String { format!("https://x.googlevideo.com/videoplayback?id={id}&itag={itag}&clen={clen}&expire={}", now() + 9999) }

    #[test] fn half_fetched_file_without_a_list_is_not_complete() {
        let d = setup(); let total = 3_000_000; let f = fs::File::create(d.join("half.bin")).unwrap(); f.write_all_at(&block(0, total), 0).unwrap(); f.set_len(total).unwrap();
        let s = store_open("half", total).unwrap(); assert!(!s.complete()); assert!(!s.has(3));
    }
    #[test] fn finished_file_without_a_list_still_counts() {
        let d = setup(); let mut v = vec![7u8; 500_000]; v[4..8].copy_from_slice(b"ftyp"); fs::write(d.join("done.bin"), &v).unwrap(); fs::File::open(d.join("done.bin")).unwrap().sync_all().unwrap();
        assert!(store_open("done", 500_000).unwrap().complete());
    }
    #[test] fn block_list_survives_closing_the_file() {
        setup(); let total = 3_000_000; { let s = store_open("keep", total).unwrap(); let n = s.n(); for i in [n - 1, 0, 1, 2] { assert!(s.put(i, &block(i, total))); } }
        lk(&STORES).as_mut().unwrap().remove("keep"); assert_eq!(peek("keep", total), "head"); let s = store_open("keep", total).unwrap(); assert!(s.has(2) && !s.has(4));
    }
    #[test] fn a_new_lookup_keeps_the_saved_file() {
        setup(); let a = note_source("aaaaaaaaaaa", "std", &url("o-ONE", 140, 1000)).unwrap(); let b = note_source("aaaaaaaaaaa", "std", &url("o-TWO", 140, 1000)).unwrap(); assert_eq!(a.0, b.0);
        let c = note_source("aaaaaaaaaaa", "std", &url("o-TWO", 139, 400)).unwrap(); assert_ne!(a.0, c.0);
        assert!(source_url("aaaaaaaaaaa", "std", 1000).is_none()); assert!(source_url("aaaaaaaaaaa", "std", 400).is_some());       // another format's address is never used for this file
    }
    #[test] fn hundreds_of_songs_do_not_pile_up_open_files() {
        setup(); let fds = || fs::read_dir("/proc/self/fd").unwrap().count(); let before = fds();
        for i in 0..400 { store_open(&format!("many{i}"), 200_000).unwrap(); } assert!(fds() < before + OPEN_MAX + 20, "{} open", fds());
        for i in 0..400 { assert_eq!(peek(&format!("many{i}"), 200_000), "none"); }
    }
    #[test] fn songs_that_are_gone_are_remembered() { assert!(!is_gone("goneeeeeeee")); note_gone("goneeeeeeee"); assert!(is_gone("goneeeeeeee")); }
    #[test] fn blocks_cover_the_file_exactly() { for total in [1, FIRST, FIRST + 1, FIRST + BLOCK, 3_456_789] { let n = block_count(total); let mut at = 0; for i in 0..n { let (a, b) = block_range(i, total); assert_eq!(a, at); at = b + 1; } assert_eq!(at, total); } }
}

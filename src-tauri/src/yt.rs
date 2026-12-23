// Fast YouTube lookups: stream addresses, video search and the googlevideo download call.
//
// Techniques learned from OpenTubeX (AGPL-3, ideas reimplemented in Rust, no code copied):
//  * YouTube puts most anonymous sessions ("visitors") in an experiment whose streams are refused (403) past their first part. The address
//    itself says so (`fexp` contains 52227522), so such a session is thrown away at once and another one is asked for. A good one is kept.
//  * One player answer lists the audio AND the video streams: it is remembered for 10 minutes, so video mode needs no second lookup.
//  * Every googlevideo address names a backup server: when the first one does not answer within a few seconds, use the backup.
use super::*;
use std::sync::Arc;

const TOKEN_EXPERIMENT: &str = "52227522";
const VISITOR_KEEP: u64 = 24 * 3600;
const ANSWER_KEEP: Duration = Duration::from_secs(600);

#[derive(Clone)]
pub struct Fmt { pub itag: u32, pub url: String, mime: String, lines: u32, size: u64, rate: u64, default_audio: bool }

pub fn param<'a>(u: &'a str, k: &str) -> Option<&'a str> { u.split(['?', '&']).find_map(|p| p.strip_prefix(k)?.strip_prefix('=')).filter(|v| !v.is_empty()) }

// ------------------------------------------------------------------ the anonymous session ("visitor")
#[derive(Serialize, Deserialize, Clone, Default)]
struct Visitor { id: String, until: u64, #[serde(skip)] good: bool }
static VISITOR: Mutex<Option<Visitor>> = Mutex::new(None);
static CHANGING: Mutex<()> = Mutex::new(());                  // one change at a time; everybody else waits for its result
static CHANGES: Mutex<Vec<u64>> = Mutex::new(Vec::new());     // when each new session of the last 10 minutes was asked for
fn visitor_file() -> Option<PathBuf> { HELPER_DIR.get().map(|d| d.join("visitor.json")) }

fn fetch_visitor() -> Result<String, String> {
    let body = serde_json::json!({ "context": { "client": { "clientName": "WEB", "clientVersion": "2.20251215.01.00" } } });
    let v: Value = api_agent().post("https://www.youtube.com/youtubei/v1/visitor_id?prettyPrint=false").set("User-Agent", IT_UA).send_json(body).map_err(|e| e.to_string())?.into_json().map_err(|e| e.to_string())?;
    v["responseContext"]["visitorData"].as_str().filter(|x| x.len() >= 10).map(String::from).ok_or_else(|| "no visitor id".to_string())
}
// The session to use now; `bad` is one that just turned out to be useless.
fn visitor(bad: Option<&str>) -> Result<String, String> {
    let _one = lk(&CHANGING);
    {
        let mut g = lk(&VISITOR);
        if g.is_none() { *g = visitor_file().and_then(|p| fs::read_to_string(p).ok()).and_then(|t| serde_json::from_str(&t).ok()); }
        if let Some(v) = g.as_ref() { if now() < v.until && Some(v.id.as_str()) != bad { return Ok(v.id.clone()); } }
    }
    { let mut c = lk(&CHANGES); let n = now(); c.retain(|t| n.saturating_sub(*t) < 600); if c.len() >= 20 { return Err("cooling: too many session changes".into()); } c.push(n); }
    let id = fetch_visitor()?;
    *lk(&VISITOR) = Some(Visitor { id: id.clone(), until: now() + 3600, good: false });
    Ok(id)
}
fn visitor_good(id: &str) {
    let mut g = lk(&VISITOR);
    if let Some(v) = g.as_mut() { if v.id == id && !v.good {
        v.good = true; if v.until < now() + 7200 { v.until = now() + VISITOR_KEEP; }
        if let (Some(p), Ok(t)) = (visitor_file(), serde_json::to_string(v)) { let _ = write_atomic(&p, t.as_bytes()); }
    } }
}

// ------------------------------------------------------------------ the player answer: every stream of a video
static ANSWERS: Mutex<Vec<(String, Instant, Arc<Vec<Fmt>>)>> = Mutex::new(Vec::new());
static ASKING: Mutex<Option<HashMap<String, Arc<Mutex<()>>>>> = Mutex::new(None);
fn remembered(vid: &str) -> Option<Arc<Vec<Fmt>>> { lk(&ANSWERS).iter().find(|a| a.0 == vid && a.1.elapsed() < ANSWER_KEEP).map(|a| a.2.clone()) }
pub fn forget(vid: &str) { lk(&ANSWERS).retain(|a| a.0 != vid); }

fn ask_player(vid: &str, visitor: &str, wait: u64) -> Result<Vec<Fmt>, String> {
    let body = serde_json::json!({ "context": { "client": { "clientName": "VISIONOS", "clientVersion": "1.02", "deviceMake": "Apple", "deviceModel": "RealityDevice17,1", "userAgent": IT_UA, "osName": "visionOS", "osVersion": "26.5.23O471", "hl": "en", "gl": "US", "visitorData": visitor } }, "videoId": vid, "contentCheckOk": true, "racyCheckOk": true });
    let v: Value = api_agent().post("https://www.youtube.com/youtubei/v1/player?prettyPrint=false").set("User-Agent", IT_UA).set("X-YouTube-Client-Name", "101").set("X-YouTube-Client-Version", "1.02").timeout(Duration::from_secs(wait)).set("X-Goog-Visitor-Id", visitor).set("Origin", "https://www.youtube.com")
        .send_json(body).map_err(|e| e.to_string())?.into_json().map_err(|e| e.to_string())?;
    let st = &v["playabilityStatus"];
    if st["status"] != "OK" {
        let reason = st["reason"].as_str().unwrap_or("").to_lowercase();
        // only YouTube's bot check ("confirm you're not a bot") means "stop for a while"; an age-restricted or private song is just that one song
        if st["status"] == "LOGIN_REQUIRED" && (reason.contains("bot") || reason.is_empty()) { API_COOLDOWN_UNTIL.store(now() + 600, Ordering::Relaxed); }
        return Err(format!("player: {}", st["status"]));
    }
    let n = |f: &Value, k: &str| f[k].as_u64().unwrap_or(0);
    Ok(v["streamingData"]["adaptiveFormats"].as_array().into_iter().flatten().filter_map(|f| Some(Fmt {
        itag: f["itag"].as_u64()? as u32, url: f["url"].as_str()?.to_string(), mime: f["mimeType"].as_str().unwrap_or("").to_string(),
        lines: n(f, "width").min(n(f, "height")) as u32, size: f["contentLength"].as_str().and_then(|x| x.parse().ok()).unwrap_or(0), rate: n(f, "bitrate"),
        default_audio: f["audioTrack"].is_null() || f["audioTrack"]["audioIsDefault"] == true,
    })).collect())
}
fn cut_off(f: &[Fmt]) -> bool { f.iter().any(|x| param(&x.url, "fexp").map(|v| dec(v).split(',').any(|e| e == TOKEN_EXPERIMENT)).unwrap_or(false)) }

fn formats(vid: &str, urgent: bool) -> Result<Arc<Vec<Fmt>>, String> {
    if let Some(f) = remembered(vid) { return Ok(f); }
    // audio and video of one click ask at the same moment: the second waits for the first one's answer
    let gate = { let mut g = lk(&ASKING); let m = g.get_or_insert_with(HashMap::new); if m.len() > 64 { m.clear(); } m.entry(format!("{vid}{urgent}")).or_default().clone() };
    let _one = lk(&gate);
    if let Some(f) = remembered(vid) { return Ok(f); }
    let mut bad: Option<String> = None;
    for _ in 0..8 {
        if !urgent { if api_cooling() { return Err("cooling down after a YouTube bot check".into()); } if !api_budget_ok() { return Err("background lookup budget used up for now".into()); } api_pace(); }
        let who = visitor(bad.as_deref())?;
        let f = match ask_player(vid, &who, if urgent { 3 } else { 10 }) { Err(e) if urgent && !e.starts_with("player:") => ask_player(vid, &who, 8)?, r => r? };   // a click does not sit on a dead connection
        if cut_off(&f) { bad = Some(who); continue; }
        visitor_good(&who);
        let f = Arc::new(f);
        { let mut a = lk(&ANSWERS); a.retain(|x| x.0 != vid && x.1.elapsed() < ANSWER_KEEP); if a.len() >= 24 { a.remove(0); } a.push((vid.to_string(), Instant::now(), f.clone())); }
        if bad.is_some() { flog("youtube: found a session with complete streams"); }
        return Ok(f);
    }
    Err("cooling: YouTube only offered sessions with cut-off streams".into())
}
// At start: make sure a good session is known before the first click (no request at all when yesterday's is still good).
pub fn warm() { if visitor(None).is_ok() { let known = lk(&VISITOR).as_ref().map(|v| v.until > now() + 7200).unwrap_or(false); if !known { let _ = formats("jNQXAC9IVRw", false); } } }

// The address of a song. `only` = exactly this format (to continue a file that is partly on disk).
pub fn audio(vid: &str, quality: Option<&str>, only: Option<u32>, urgent: bool) -> Result<String, String> {
    let fm = formats(vid, urgent)?;
    let std_order: &[u32] = match quality { Some("low") => &[249, 139, 250], Some("high") => &[251, 140, 139], _ => &[140, 251, 139] };
    let one = only.map(|i| [i]); let order: &[u32] = one.as_ref().map(|o| &o[..]).unwrap_or(std_order);
    for itag in order {
        let Some(f) = fm.iter().find(|f| f.itag == *itag && f.default_audio).or_else(|| fm.iter().find(|f| f.itag == *itag)) else { continue };
        // the very last bytes: a stream that is cut off anywhere fails here. It also opens the connection the download then uses.
        // With a session already known to give complete streams that is not needed: the download itself notices a refusal and asks again.
        if only.is_none() && f.size > 0 && lk(&VISITOR).as_ref().map(|v| v.good).unwrap_or(false) { return Ok(f.url.clone()); }
        let end = f.size.max(2) - 1;
        if !matches!(gv_get(&f.url, end - 1, end), Err(GvErr::Refused)) { return Ok(f.url.clone()); }
    }
    forget(vid);
    Err("no usable audio format".into())
}
// The best picture up to `height` lines; H.264 first because every laptop decodes it in hardware.
pub fn video(vid: &str, height: u32) -> Result<String, String> {
    let fm = formats(vid, true)?;
    let best = |avc: bool| fm.iter().filter(|f| f.mime.starts_with("video/") && f.lines > 0 && f.lines <= height && (!avc || f.mime.contains("avc1"))).max_by_key(|f| (f.lines, f.rate));
    best(true).or_else(|| best(false)).map(|f| f.url.clone()).ok_or_else(|| "no video stream".to_string())
}

// ------------------------------------------------------------------ downloading from googlevideo
pub enum GvErr { Refused, Net }
static DEAD_HOSTS: Mutex<Vec<(String, u64)>> = Mutex::new(Vec::new());        // servers that did not answer, forgotten after 5 minutes
fn backup_of(u: &str) -> Option<String> {
    let host = host_of(u)?; if !host.ends_with(".googlevideo.com") { return None; }
    let mn = dec(param(u, "mn")?); let server = mn.split(',').nth(1)?; let fvip = param(u, "fvip")?;
    if !server.starts_with("sn-") || !server.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') || !fvip.bytes().all(|b| b.is_ascii_digit()) { return None; }
    let other = format!("rr{fvip}---{server}.googlevideo.com"); if other == host { return None; }
    Some(u.replacen(&host, &other, 1))
}
fn reachable(u: &str) -> String {
    let n = now(); let dead = { let mut d = lk(&DEAD_HOSTS); d.retain(|x| x.1 > n); host_of(u).map(|h| d.iter().any(|x| x.0 == h)).unwrap_or(false) };
    if dead { backup_of(u).unwrap_or_else(|| u.to_string()) } else { u.to_string() }
}
// Bytes a..=b of a stream, handed on in pieces as they arrive (`sink` returns false when nobody wants more). The answer also says how many bytes got through,
// so a broken connection goes on from there. Refused = the address itself is dead (ask for a new one); Net = no answer from either server.
pub fn gv_stream(url: &str, a: u64, b: u64, sink: &mut dyn FnMut(&[u8]) -> bool) -> (u64, Result<(), GvErr>) {
    let base = url.split('&').filter(|p| !p.starts_with("range=")).collect::<Vec<_>>().join("&"); let mut u = reachable(&base);
    let (mut got, want) = (0u64, b - a + 1); let mut buf = vec![0u8; 65536];
    for k in 0..2 {
        match (if k == 0 { quick_agent() } else { shared_agent() }).get(&format!("{u}&range={}-{b}", a + got)).set("User-Agent", UA).call() {
            Ok(r) => { let mut r = r.into_reader().take(want - got);
                loop { match r.read(&mut buf) { Ok(0) | Err(_) => break, Ok(n) => { got += n as u64; if !sink(&buf[..n]) { return (got, Ok(())); } } } }
                if got == want { let _ = r.into_inner().read(&mut buf); return (got, Ok(())); }          // read to the very end, so the connection can be used again
            }
            Err(ureq::Error::Status(c, _)) if matches!(c, 401 | 403 | 404 | 410 | 416) => return (got, Err(GvErr::Refused)),
            Err(ureq::Error::Status(..)) => {}
            Err(_) => if let (Some(h), Some(_)) = (host_of(&u), backup_of(&u)) { flog(&format!("server {h} does not answer, using its backup")); lk(&DEAD_HOSTS).push((h, now() + 300)); }
        }
        if let Some(x) = backup_of(&u) { u = x; }                    // no backup known: once more with a new connection
    }
    (got, Err(GvErr::Net))
}
pub fn gv_get(url: &str, a: u64, b: u64) -> Result<Vec<u8>, GvErr> {
    let mut v = Vec::with_capacity((b - a + 1) as usize); gv_stream(url, a, b, &mut |p| { v.extend_from_slice(p); true }).1.map(|_| v)
}

// ------------------------------------------------------------------ search
fn text(v: &Value) -> String { v["simpleText"].as_str().map(String::from).unwrap_or_else(|| v["runs"].as_array().into_iter().flatten().filter_map(|r| r["text"].as_str()).collect()) }
// Videos only, straight from YouTube's search API (about half a second; starting yt-dlp for it took several).
pub fn search_videos(q: &str) -> Vec<Track> {
    let body = serde_json::json!({ "context": { "client": { "clientName": "WEB", "clientVersion": "2.20251215.01.00", "hl": "en", "gl": "US" } }, "query": q, "params": "EgIQAQ==" });
    let Some(v) = api_agent().post("https://www.youtube.com/youtubei/v1/search?prettyPrint=false").set("User-Agent", UA).set("Origin", "https://www.youtube.com").send_json(body).ok().and_then(|r| r.into_json::<Value>().ok()) else { return vec![] };
    let secs = &v["contents"]["twoColumnSearchResultsRenderer"]["primaryContents"]["sectionListRenderer"]["contents"];
    secs.as_array().into_iter().flatten().flat_map(|s| s["itemSectionRenderer"]["contents"].as_array().into_iter().flatten()).filter_map(|it| {
        let r = &it["videoRenderer"]; let id = r["videoId"].as_str()?; let owner = text(&r["ownerText"]); let title = text(&r["title"]); if title.is_empty() { return None; }
        let duration = parse_dur(&text(&r["lengthText"])); let thumb = format!("https://i.ytimg.com/vi/{id}/mqdefault.jpg");
        Some(match owner.strip_suffix(" - Topic") {
            Some(a) => Track { id: format!("ytm:{id}"), title, artist: a.into(), duration, thumb, source: "ytmusic".into(), url: format!("https://music.youtube.com/watch?v={id}") },
            None => Track { id: format!("youtube:{id}"), title, artist: owner, duration, thumb, source: "youtube".into(), url: format!("https://www.youtube.com/watch?v={id}") },
        })
    }).take(24).collect()
}
static SC_ID: Mutex<String> = Mutex::new(String::new());
// None = SoundCloud could not be asked this way (the caller falls back to yt-dlp)
pub fn search_soundcloud(q: &str) -> Option<Vec<Track>> {
    for _ in 0..2 {
        let known = lk(&SC_ID).clone(); let cid = if known.is_empty() { let c = scl_client_id().ok()?; *lk(&SC_ID) = c.clone(); c } else { known };
        match api_agent().get(&format!("https://api-v2.soundcloud.com/search/tracks?q={}&limit=8&client_id={cid}", enc(q))).set("User-Agent", UA).call() {
            Ok(r) => { let v: Value = r.into_json().ok()?; return Some(v["collection"].as_array()?.iter().filter_map(scl_track).map(|mut t| { t.id = t.id.replacen("sc:", "soundcloud:", 1); t }).collect()); }
            Err(ureq::Error::Status(401 | 403, _)) => lk(&SC_ID).clear(),       // the public id was changed: read the new one
            Err(_) => return None,
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    const U: &str = "https://rr6---sn-pujapa-ua8z.googlevideo.com/videoplayback?expire=1&mn=sn-pujapa-ua8z%2Csn-u1ua85-5i&fvip=4&itag=140&clen=5818745&fexp=1%2C52227522";
    fn fmt(url: &str) -> Fmt { Fmt { itag: 140, url: url.into(), mime: String::new(), lines: 0, size: 0, rate: 0, default_audio: true } }
    #[test] fn finds_the_experiment() { assert!(cut_off(&[fmt(U)])); assert!(!cut_off(&[fmt(&U.replace("52227522", "52227523"))])); }
    #[test] fn names_the_backup_server_once() { let b = backup_of(U).unwrap(); assert!(b.starts_with("https://rr4---sn-u1ua85-5i.googlevideo.com/videoplayback?")); assert!(backup_of(&b).is_none()); assert!(backup_of("https://example.com/?mn=a%2Csn-b&fvip=1").is_none()); }
    #[test] fn reads_whole_parameter_names_only() { assert_eq!(param(U, "itag"), Some("140")); assert_eq!(param("https://x/?aitag=1&v=2", "itag"), None); }
}

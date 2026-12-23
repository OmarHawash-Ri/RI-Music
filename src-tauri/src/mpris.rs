// Media keys, the desktop's media widget and the lock screen on Linux (MPRIS over D-Bus). Windows gets the same from its web view (ui/desk.js).
use crate::*;
pub static MCONN: OnceLock<zbus::Connection> = OnceLock::new();
pub struct MprisRoot { app: tauri::AppHandle }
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
pub struct MprisPlayer { app: tauri::AppHandle }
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
pub async fn start(app: tauri::AppHandle) -> zbus::Result<zbus::Connection> {
    zbus::connection::Builder::session()?.name("org.mpris.MediaPlayer2.ri_music")?
        .serve_at("/org/mpris/MediaPlayer2", MprisRoot { app: app.clone() })?.serve_at("/org/mpris/MediaPlayer2", MprisPlayer { app })?.build().await
}
pub fn changed() {
    if let Some(c) = MCONN.get() { let c = c.clone(); tauri::async_runtime::spawn(async move {
        let Ok(iref) = c.object_server().interface::<_, MprisPlayer>("/org/mpris/MediaPlayer2").await else { return };
        let ctx = iref.signal_emitter(); let p = iref.get().await;
        let _ = p.playback_status_changed(ctx).await; let _ = p.metadata_changed(ctx).await;
    }); }
}

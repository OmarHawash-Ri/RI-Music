// Mods: small style / script add-ons in <data folder>/mods/<name>/ (mod.json + mod.css and / or mod.js). ui/mods.js runs them; this file only reads the folder.
use crate::*;

const MAX: u64 = 512 * 1024;                                         // a mod file bigger than this is not a mod
const EXAMPLES: [(&str, &[(&str, &str)]); 2] = [
    ("sunset-glow", &[("mod.json", include_str!("../../mods/sunset-glow/mod.json")), ("mod.css", include_str!("../../mods/sunset-glow/mod.css"))]),
    ("song-counter", &[("mod.json", include_str!("../../mods/song-counter/mod.json")), ("mod.js", include_str!("../../mods/song-counter/mod.js"))]),
];
fn dir() -> Option<PathBuf> { HELPER_DIR.get().map(|d| d.join("mods")) }
fn text(p: PathBuf) -> String { match fs::metadata(&p) { Ok(m) if m.is_file() && m.len() <= MAX => fs::read_to_string(p).unwrap_or_default(), _ => String::new() } }
fn read(d: &std::path::Path) -> Vec<Value> {
    let mut v: Vec<Value> = fs::read_dir(d).into_iter().flatten().flatten().filter_map(|e| {
        let p = e.path(); let id = e.file_name().to_str()?.to_string(); if !p.is_dir() || id.starts_with('.') { return None; }
        let (css, js) = (text(p.join("mod.css")), text(p.join("mod.js"))); if css.is_empty() && js.is_empty() { return None; }
        let info: Value = serde_json::from_str(&text(p.join("mod.json"))).unwrap_or_default(); let s = |k: &str| info[k].as_str().unwrap_or("").chars().take(200).collect::<String>();
        Some(serde_json::json!({ "id": id, "name": if s("name").is_empty() { id.clone() } else { s("name") }, "about": s("about"), "author": s("author"), "version": s("version"), "css": css, "js": js }))
    }).collect();
    v.sort_by_key(|m| m["name"].as_str().unwrap_or("").to_lowercase()); v
}
#[tauri::command]
pub async fn mods_list() -> Vec<Value> { dir().map(|d| read(&d)).unwrap_or_default() }
// opens the folder; the first time it gets two examples to start from
#[tauri::command]
pub async fn mods_open() -> Result<(), String> {
    let d = dir().ok_or("not ready")?;
    if !d.exists() { for (name, files) in EXAMPLES { let m = d.join(name); fs::create_dir_all(&m).map_err(|e| e.to_string())?; for (f, t) in files { fs::write(m.join(f), t).map_err(|e| e.to_string())?; } } }
    if os::open(&d.to_string_lossy()) { Ok(()) } else { Err(format!("Open this folder yourself: {}", d.display())) }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn reads_good_mods_and_leaves_out_the_rest() {
        let d = std::env::temp_dir().join(format!("ri-mods-test-{}", std::process::id())); for x in ["good", "empty", "big"] { fs::create_dir_all(d.join(x)).unwrap(); }
        fs::write(d.join("good/mod.json"), r#"{"name":"Nice"}"#).unwrap(); fs::write(d.join("good/mod.css"), "a{}").unwrap(); fs::write(d.join("big/mod.js"), vec![b' '; MAX as usize + 1]).unwrap(); fs::write(d.join("loose.js"), "x").unwrap();
        let v = read(&d); let _ = fs::remove_dir_all(&d); assert_eq!(v.len(), 1); assert_eq!(v[0]["name"], "Nice"); assert_eq!(v[0]["css"], "a{}");
    }
    #[test] fn examples_are_valid() { for (_, f) in EXAMPLES { let j: Value = serde_json::from_str(f[0].1).unwrap(); assert!(j["name"].is_string()); } }
}

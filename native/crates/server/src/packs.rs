//! The levels folder's unit models and unit catalogues for the app window's page, as the
//! development and preview servers hand them out (vite.config.ts, `modelPack` and
//! `unitCatalogs`), so "Unit models: Game models" draws the extracted models in the app too.
//!
//! - `/__heat3d/model-pack` (`model_pack_router`): `GET /` the packs' index, `{ version: 1,
//!   packs: [{ game, units: { <unit>: { tag, domain, type, kind, name, names, aliases, variants, rig } },
//!   levelEnv }] }` (`variants`: the unit's looks, `rig`: a person's joints, `levelEnv`: War Thunder's level climates),
//!   from `HEAT3D_MODEL_PACK` (paths separated by `;`) or every `<levels>/model-packs/<game>/
//!   model-pack.json`; `GET /u/<game>/<unit>?v=<tag>` the unit's model as the pack has it
//!   (`model/gltf-binary`, its scale in `x-heat3d-scale`): the page makes it into its figure
//!   itself (`src/figures/figurepack.ts`), where the development server converts it first;
//!   `GET /hit-parts/<game>` and `GET /dm/<game>/<unit>` (the model, read by the page).
//! - `/__heat3d/unit-catalogs` (`unit_catalogs_router`): every `<levels>/<game>/catalog.json`,
//!   cut to what the viewer uses, as `{ version: 1, games: [{ game, items }] }`; 204 without any.
//!
//! The levels folder is read at each request (`Levels`), so a folder picked in Settings counts
//! at once. Only the window's own page (`Host`, as `catalog.rs`); nothing outside the packs.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use axum::body::Body;
use axum::extract::{Path as UrlPath, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::levels::Levels;

#[derive(Clone)]
struct Shared {
    levels: Arc<Levels>,
    port: u16,
    packs: Arc<Mutex<HashMap<PathBuf, (Stamp, Arc<Pack>)>>>,
    catalogs: Arc<Mutex<HashMap<PathBuf, (Stamp, Arc<(String, Vec<Value>)>)>>>,
}

type Stamp = (u64, Option<SystemTime>);

fn stamp(p: &Path) -> Option<Stamp> {
    let m = std::fs::metadata(p).ok()?;
    m.is_file().then(|| (m.len(), m.modified().ok()))
}

/// A pack as read: its game, folder, scale and units.
struct Pack {
    game: String,
    dir: PathBuf,
    scale: f64,
    files: HashMap<String, String>,
    units: Map<String, Value>,
    /// The pack's level climates (`levelEnv`: level -> climate ids), which pick its models' looks.
    level_env: Option<Value>,
}

/// A unit's looks as the index lists them (`variants`), cut to what picks one; none with one look only.
fn variants(e: &Value) -> Option<Value> {
    let list: Vec<Value> = e
        .get("variants")?
        .as_array()?
        .iter()
        .filter_map(|v| {
            let name = v.get("name")?.as_str()?;
            let mut o = Map::new();
            o.insert("name".into(), name.into());
            if v.get("default").and_then(Value::as_bool) == Some(true) {
                o.insert("default".into(), true.into());
            }
            for k in ["team", "faction", "nation", "env"] {
                if let Some(x) = v.get(k).and_then(Value::as_str).filter(|x| !x.is_empty()) {
                    o.insert(k.into(), x.into());
                }
            }
            Some(Value::Object(o))
        })
        .collect();
    (list.len() > 1).then_some(Value::Array(list))
}

/// A pack's `levelEnv`, cut to levels with a list of climate ids.
fn level_env(doc: &Value) -> Option<Value> {
    let out: Map<String, Value> = doc
        .get("levelEnv")?
        .as_object()?
        .iter()
        .filter_map(|(k, v)| {
            let list: Vec<Value> = v.as_array()?.iter().filter(|c| c.as_str().is_some_and(|c| !c.is_empty())).cloned().collect();
            (!k.is_empty() && !list.is_empty()).then(|| (k.clone(), Value::Array(list)))
        })
        .collect();
    (!out.is_empty()).then_some(Value::Object(out))
}

/// A person's joints (`rig`, `src/figures/personRig.ts`) as the index carries them (`indexRig` in
/// `src/figures/packIndexFiles.ts`): format 1, its points to the millimetre, whether armed, its pose.
fn rig(e: &Value) -> Option<Value> {
    let r = e.get("rig")?.as_object()?;
    if r.get("format").and_then(Value::as_f64) != Some(1.0) {
        return None;
    }
    let points: Map<String, Value> = r
        .get("points")?
        .as_object()?
        .iter()
        .filter_map(|(k, v)| {
            let at: Option<Vec<f64>> = v.as_array()?.iter().map(Value::as_f64).collect();
            let at = at.filter(|a| a.len() == 3)?;
            Some((k.clone(), json!(at.iter().map(|n| (n * 1000.0).round() / 1000.0).collect::<Vec<f64>>())))
        })
        .collect();
    if points.is_empty() {
        return None;
    }
    let mut out = Map::new();
    out.insert("format".into(), 1.into());
    out.insert("points".into(), Value::Object(points));
    if r.get("armed").and_then(Value::as_bool) == Some(true) {
        out.insert("armed".into(), true.into());
    }
    if let Some(p) = r.get("pose").and_then(Value::as_str) {
        out.insert("pose".into(), p.chars().take(64).collect::<String>().into());
    }
    Some(Value::Object(out))
}

/// The format of what `/u/` hands out, part of each unit's tag: a page that cached another form asks again.
const UNIT_FORM: &str = "glb1";

fn read_pack(path: &Path) -> Option<Pack> {
    let doc: Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    if doc.get("format")?.as_str()? != "3dheat-model-pack" || doc.get("version")?.as_u64()? != 1 {
        return None;
    }
    let units_in = doc.get("units")?.as_object()?;
    let game: String = doc.get("game").and_then(Value::as_str).unwrap_or("game").to_lowercase().chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').collect();
    let scale = doc.get("scale").and_then(Value::as_f64).filter(|s| *s > 0.0).unwrap_or(1.0);
    let s = |e: &Value, k: &str| e.get(k).and_then(Value::as_str).filter(|x| !x.is_empty()).map(str::to_string);
    let strings = |e: &Value, k: &str| -> Vec<Value> { e.get(k).and_then(Value::as_array).map(|a| a.iter().filter(|x| x.is_string()).cloned().collect()).unwrap_or_default() };
    let mut files = HashMap::new();
    let mut units = Map::new();
    for (id, e) in units_in {
        let Some(file) = e.get("file").and_then(Value::as_str) else { continue };
        if file.contains(['/', '\\']) || file.contains("..") {
            continue;
        }
        let unit = id.to_lowercase();
        files.insert(unit.clone(), file.to_string());
        let mut h = Sha256::new();
        h.update(format!("{file}|{}|{}|{}|{scale}|{UNIT_FORM}", s(e, "key").unwrap_or_default(), s(e, "gameBuild").unwrap_or_default(), s(e, "source").unwrap_or_default()));
        let tag: String = h.finalize().iter().take(8).map(|b| format!("{b:02x}")).collect();
        let mut u = Map::new();
        u.insert("tag".into(), tag.into());
        for k in ["domain", "type", "kind", "name"] {
            if let Some(v) = s(e, k) {
                u.insert(k.into(), v.into());
            }
        }
        for k in ["names", "aliases"] {
            let v = strings(e, k);
            if !v.is_empty() {
                u.insert(k.into(), Value::Array(v));
            }
        }
        if let Some(v) = variants(e) {
            u.insert("variants".into(), v);
        }
        if u.get("domain").and_then(Value::as_str) == Some("person") {
            if let Some(v) = rig(e) {
                u.insert("rig".into(), v);
            }
        }
        units.insert(unit, Value::Object(u));
    }
    Some(Pack { game, dir: path.parent()?.to_path_buf(), scale, files, units, level_env: level_env(&doc) })
}

impl Shared {
    fn own(&self, headers: &HeaderMap) -> bool {
        let host = headers.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("");
        host == format!("127.0.0.1:{}", self.port) || host == format!("localhost:{}", self.port)
    }

    /// The packs' `model-pack.json` files: `HEAT3D_MODEL_PACK`, else the levels folder's.
    fn pack_files(&self) -> Vec<PathBuf> {
        let given: Vec<PathBuf> = std::env::var("HEAT3D_MODEL_PACK").ok().map(|v| v.split(';').map(str::trim).filter(|p| !p.is_empty()).map(PathBuf::from).collect()).unwrap_or_default();
        let list = if given.is_empty() {
            let dir = self.levels.current().join("model-packs");
            let mut games: Vec<PathBuf> = std::fs::read_dir(&dir).map(|rd| rd.flatten().map(|e| e.path()).filter(|p| p.join("model-pack.json").is_file()).collect()).unwrap_or_default();
            games.sort();
            games
        } else {
            given
        };
        list.into_iter().map(|p| if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("json")) { p } else { p.join("model-pack.json") }).collect()
    }

    fn packs(&self) -> Vec<Arc<Pack>> {
        let mut out = Vec::new();
        let mut held = self.packs.lock().unwrap();
        for f in self.pack_files() {
            let Some(st) = stamp(&f) else { continue };
            if let Some((s, p)) = held.get(&f) {
                if *s == st {
                    out.push(p.clone());
                    continue;
                }
            }
            held.remove(&f);
            if let Some(p) = read_pack(&f).map(Arc::new) {
                held.insert(f, (st, p.clone()));
                out.push(p);
            }
        }
        out
    }
}

/// The route, to nest at `/__heat3d/model-pack`.
pub fn model_pack_router(levels: Arc<Levels>, addr: SocketAddr) -> Router {
    Router::new()
        .route("/", get(index))
        .route("/u/{game}/{unit}", get(unit))
        .route("/dm/{game}/{unit}", get(dm))
        .route("/hit-parts/{game}", get(hit_parts))
        .with_state(shared(levels, addr))
}

/// The route, to nest at `/__heat3d/unit-catalogs`.
pub fn unit_catalogs_router(levels: Arc<Levels>, addr: SocketAddr) -> Router {
    Router::new().route("/", get(unit_catalogs)).with_state(shared(levels, addr))
}

fn shared(levels: Arc<Levels>, addr: SocketAddr) -> Shared {
    Shared { levels, port: addr.port(), packs: Default::default(), catalogs: Default::default() }
}

fn etag_of(body: &str) -> String {
    let d = Sha256::digest(body.as_bytes());
    format!("\"{}\"", d.iter().take(10).map(|b| format!("{b:02x}")).collect::<String>())
}

fn json_answer(body: String, headers: &HeaderMap) -> Response {
    let tag = etag_of(&body);
    if headers.get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok()) == Some(tag.as_str()) {
        return (StatusCode::NOT_MODIFIED, [(header::ETAG, tag)]).into_response();
    }
    ([(header::CONTENT_TYPE, "application/json".to_string()), (header::CACHE_CONTROL, "no-cache".to_string()), (header::ETAG, tag)], body).into_response()
}

async fn index(State(s): State<Shared>, headers: HeaderMap) -> Response {
    if !s.own(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let packs = tokio::task::spawn_blocking(move || s.packs()).await.unwrap_or_default();
    // No pack: 204 for the index, as the development server (no console error at every page load).
    if packs.is_empty() {
        return StatusCode::NO_CONTENT.into_response();
    }
    let body = json!({ "version": 1, "packs": packs.iter().map(|p| {
        let mut o = json!({ "game": p.game, "units": p.units });
        if let Some(l) = &p.level_env {
            o["levelEnv"] = l.clone();
        }
        o
    }).collect::<Vec<_>>() }).to_string();
    json_answer(body, &headers)
}

#[derive(serde::Deserialize)]
struct V {
    v: Option<String>,
}

/// The pack and file of `<game>/<unit>`.
fn find(s: &Shared, game: &str, unit: &str) -> Option<(Arc<Pack>, PathBuf)> {
    let (game, unit) = (game.to_lowercase(), unit.to_lowercase());
    s.packs().into_iter().find_map(|p| {
        let file = p.files.get(&unit).filter(|_| p.game == game)?.clone();
        let path = p.dir.join(file);
        Some((p, path))
    })
}

async fn unit(State(s): State<Shared>, UrlPath((game, unit)): UrlPath<(String, String)>, Query(q): Query<V>, headers: HeaderMap) -> Response {
    if !s.own(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let s2 = s.clone();
    let (g, u) = (game.clone(), unit.clone());
    let Some((pack, path)) = tokio::task::spawn_blocking(move || find(&s2, &g, &u)).await.ok().flatten() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let tag = pack.units.get(&unit.to_lowercase()).and_then(|u| u.get("tag")).and_then(Value::as_str).unwrap_or("").to_string();
    let etag = format!("\"{tag}\"");
    let cache = if q.v.as_deref() == Some(tag.as_str()) { "public, max-age=31536000, immutable" } else { "no-cache" };
    if headers.get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok()) == Some(etag.as_str()) {
        return (StatusCode::NOT_MODIFIED, [(header::ETAG, etag), (header::CACHE_CONTROL, cache.to_string())]).into_response();
    }
    glb_answer(&path, pack.scale, Some((etag, cache))).await
}

async fn glb_answer(path: &Path, scale: f64, cache: Option<(String, &str)>) -> Response {
    let Ok(bytes) = tokio::fs::read(path).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mut r = Response::new(Body::from(bytes));
    let h = r.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("model/gltf-binary"));
    if let Ok(v) = HeaderValue::from_str(&format!("{scale}")) {
        h.insert("x-heat3d-scale", v);
    }
    match cache {
        Some((etag, c)) => {
            if let Ok(v) = HeaderValue::from_str(&etag) {
                h.insert(header::ETAG, v);
            }
            h.insert(header::CACHE_CONTROL, HeaderValue::from_static(if c == "no-cache" { "no-cache" } else { "public, max-age=31536000, immutable" }));
        }
        None => {
            h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
        }
    }
    r
}

async fn dm(State(s): State<Shared>, UrlPath((game, unit)): UrlPath<(String, String)>, headers: HeaderMap) -> Response {
    if !s.own(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some((pack, path)) = tokio::task::spawn_blocking(move || find(&s, &game, &unit)).await.ok().flatten() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    // The page reads the damage-model parts out of the model (`platesFromModelGlb`).
    glb_answer(&path, pack.scale, None).await
}

async fn hit_parts(State(s): State<Shared>, UrlPath(game): UrlPath<String>, headers: HeaderMap) -> Response {
    if !s.own(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let game = game.to_lowercase();
    let Some(pack) = tokio::task::spawn_blocking(move || s.packs().into_iter().find(|p| p.game == game)).await.ok().flatten() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    // A pack without hit part names (every game's but War Thunder's): 204, no console error per vehicle shown.
    match tokio::fs::read(pack.dir.join("hit-parts.json")).await {
        Ok(b) => ([(header::CONTENT_TYPE, "application/json"), (header::CACHE_CONTROL, "no-cache")], b).into_response(),
        Err(_) => StatusCode::NO_CONTENT.into_response(),
    }
}

/// Catalogue kinds that are no units (Arma 3's ammunition, magazines, gear, soldiers).
const FACT_KINDS: [&str; 6] = ["ammo", "magazine", "vest", "helmet", "uniform", "man"];
/// An item's strings the viewer uses.
const KEEP: [&str; 9] = ["id", "name", "kind", "class", "nation", "key", "domain", "unit", "folder"];

/// A game's catalogue cut to what the viewer uses (vite.config.ts, `unitCatalogs`).
fn read_catalog(path: &Path, folder: &str) -> Option<(String, Vec<Value>)> {
    let doc: Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    if doc.get("format")?.as_str()? != "3dheat-catalog" || doc.get("version")?.as_u64()? != 1 {
        return None;
    }
    let items = doc.get("items")?.as_array()?;
    let s = |it: &Value, k: &str| it.get(k).and_then(Value::as_str).filter(|x| !x.is_empty()).map(str::to_string);
    let out = items
        .iter()
        .filter(|it| it.get("id").is_some_and(Value::is_string) && it.get("name").is_some_and(Value::is_string) && !FACT_KINDS.contains(&it.get("kind").and_then(Value::as_str).unwrap_or("")))
        .map(|it| {
            let mut o = Map::new();
            for k in KEEP {
                if let Some(v) = s(it, k) {
                    o.insert(k.into(), v.into());
                }
            }
            let name = it.get("name").and_then(Value::as_str).unwrap_or("");
            let mut names: Vec<String> = Vec::new();
            let more = it.get("names").and_then(Value::as_array).into_iter().flatten().chain(it.get("short"));
            for n in more.filter_map(Value::as_str) {
                if !n.is_empty() && n != name && !names.iter().any(|x| x == n) {
                    names.push(n.to_string());
                }
            }
            if !names.is_empty() {
                o.insert("names".into(), names.into());
            }
            if let Some(t) = s(it, "type") {
                o.insert("type".into(), t.into());
            }
            if let Some(r) = it.get("rank").and_then(Value::as_f64).filter(|r| r.is_finite()) {
                o.insert("rank".into(), it.get("rank").cloned().unwrap_or(json!(r)));
            }
            if let Some(br) = it.get("br").and_then(Value::as_object) {
                let br: Map<String, Value> = br.iter().filter(|(_, v)| v.as_f64().is_some_and(f64::is_finite)).map(|(k, v)| (k.clone(), v.clone())).collect();
                if !br.is_empty() {
                    o.insert("br".into(), Value::Object(br));
                }
            }
            Value::Object(o)
        })
        .collect();
    Some((doc.get("game").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| folder.to_string()), out))
}

async fn unit_catalogs(State(s): State<Shared>, headers: HeaderMap) -> Response {
    if !s.own(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let games = tokio::task::spawn_blocking(move || {
        let root = s.levels.current();
        let mut dirs: Vec<(PathBuf, String)> = std::fs::read_dir(&root)
            .map(|rd| rd.flatten().filter(|e| e.path().is_dir()).map(|e| (e.path().join("catalog.json"), e.file_name().to_string_lossy().into_owned())).collect())
            .unwrap_or_default();
        dirs.sort();
        let mut held = s.catalogs.lock().unwrap();
        let mut out = Vec::new();
        for (file, folder) in dirs {
            let Some(st) = stamp(&file) else { continue };
            let hit = match held.get(&file) {
                Some((s, c)) if *s == st => Some(c.clone()),
                _ => {
                    held.remove(&file);
                    read_catalog(&file, &folder).map(Arc::new).inspect(|c| {
                        held.insert(file.clone(), (st, c.clone()));
                    })
                }
            };
            if let Some(c) = hit {
                out.push(json!({ "game": c.0, "items": c.1 }));
            }
        }
        out
    })
    .await
    .unwrap_or_default();
    if games.is_empty() {
        return StatusCode::NO_CONTENT.into_response();
    }
    json_answer(json!({ "version": 1, "games": games }).to_string(), &headers)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pack_is_read_as_the_development_server_reads_it() {
        let base = std::env::temp_dir().join(format!("heat3d-packs-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("units")).unwrap();
        let doc = json!({ "format": "3dheat-model-pack", "version": 1, "game": "WarThunder", "scale": 1,
            "levelEnv": { "avg_x": ["forest", 1, "default"], "avg_y": [] },
            "units": { "T_80UD": { "file": "t_80ud.glb", "name": "T-80UD", "domain": "ground", "names": ["T-80 UD", 3], "aliases": [],
                         "variants": [{ "name": "default", "default": true, "label": "x" }, { "name": "winter", "env": "winter", "source": "location" }, 4] },
                       "T_72": { "file": "t_72.glb", "variants": [{ "name": "default", "default": true }] },
                       "seal": { "file": "seal.glb", "domain": "person", "rig": { "format": 1, "armed": true, "pose": "stand", "extra": 1,
                         "points": { "head": [0, 1.70049, 0.0126], "hip": [0, "x", 0] } } },
                       "crate": { "file": "crate.glb", "domain": "object", "rig": { "format": 1, "points": { "head": [0, 1, 0] } } },
                       "bad": { "file": "../x.glb" } } });
        std::fs::write(base.join("model-pack.json"), doc.to_string()).unwrap();
        let p = read_pack(&base.join("model-pack.json")).unwrap();
        assert_eq!(p.game, "warthunder");
        assert_eq!(p.files.get("t_80ud").map(String::as_str), Some("t_80ud.glb"));
        assert!(!p.files.contains_key("bad"));
        let u = &p.units["t_80ud"];
        assert_eq!(u["name"], "T-80UD");
        assert_eq!(u["names"], json!(["T-80 UD"]));
        assert!(u.get("aliases").is_none());
        assert_eq!(u["tag"].as_str().unwrap().len(), 16);
        assert_eq!(u["variants"], json!([{ "name": "default", "default": true }, { "name": "winter", "env": "winter" }]));
        assert!(p.units["t_72"].get("variants").is_none());
        // A person's joints, to the millimetre, as `packIndexFiles.test.ts` has them; nothing else's.
        assert_eq!(p.units["seal"]["rig"], json!({ "format": 1, "points": { "head": [0.0, 1.7, 0.013] }, "armed": true, "pose": "stand" }));
        assert!(p.units["crate"].get("rig").is_none());
        assert_eq!(p.level_env, Some(json!({ "avg_x": ["forest", "default"] })));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn a_catalogue_is_cut_to_what_the_viewer_uses() {
        let base = std::env::temp_dir().join(format!("heat3d-unitcat-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let doc = json!({ "format": "3dheat-catalog", "version": 1, "items": [
            { "id": "t_80ud", "name": "T-80UD", "short": "T-80", "kind": "tank", "rank": 6, "br": { "rb": 10.3, "x": "y" }, "secret": "no" },
            { "id": "box", "name": "Ammo", "kind": "ammo" } ] });
        std::fs::write(base.join("catalog.json"), doc.to_string()).unwrap();
        let (game, items) = read_catalog(&base.join("catalog.json"), "warthunder").unwrap();
        assert_eq!(game, "warthunder");
        assert_eq!(items, vec![json!({ "id": "t_80ud", "name": "T-80UD", "kind": "tank", "names": ["T-80"], "rank": 6, "br": { "rb": 10.3 } })]);
        let _ = std::fs::remove_dir_all(&base);
    }
}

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
//! - `/__heat3d/figure-pack` (`figure_pack_router`): `GET /` the local figure pack's index, `{ version: 1, figures:
//!   { <name>: <tag> }, units }`, from `HEAT3D_FIGURE_PACK`, else `<levels>/figure-packs/figures.json`, else the
//!   `figures.json` of the first folder there that has one; `GET /f/<name>?v=<tag>` one figure as the pack has it
//!   (JSON): the page packs it itself, where the development server sends it packed.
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
use serde_json::value::RawValue;
use sha2::{Digest, Sha256};

use crate::levels::Levels;

#[derive(Clone)]
struct Shared {
    levels: Arc<Levels>,
    port: u16,
    packs: Arc<Mutex<HashMap<PathBuf, (Stamp, Arc<Pack>)>>>,
    catalogs: Arc<Mutex<HashMap<PathBuf, (Stamp, Arc<Value>)>>>,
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
    /// Its abilities' icons: the ability's id -> the file in the pack's `icons` folder.
    icons: Map<String, Value>,
    /// What an id is beside a cast ability (`iconKindIndex` in `src/figures/clips.ts`): item, toggle or map.
    icon_kinds: Map<String, Value>,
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

/// A pack's ability icons (`iconIndex` in `src/figures/clips.ts`): pictures in its own folder `icons` alone.
fn icons(doc: &Value) -> Map<String, Value> {
    let fits = |f: &str| {
        let Some((stem, ext)) = f.strip_prefix("icons/").and_then(|n| n.rsplit_once('.')) else { return false };
        !stem.is_empty() && stem.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') && ["png", "webp"].contains(&ext)
    };
    let all = doc.get("icons").and_then(Value::as_object);
    all.into_iter().flatten().filter(|(_, v)| v.as_str().is_some_and(fits)).map(|(k, v)| (k.clone(), v.clone())).collect()
}

/// A pack's `iconKinds` (`iconKindIndex` in `src/figures/clips.ts`): id -> "item", "toggle" or "map"; anything else left out.
fn icon_kinds(doc: &Value) -> Map<String, Value> {
    let ok = |k: &str| !k.is_empty() && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    let all = doc.get("iconKinds").and_then(Value::as_object);
    all.into_iter().flatten().filter(|(k, v)| ok(k.as_str()) && v.as_str().is_some_and(|v| ["item", "toggle", "map"].contains(&v))).map(|(k, v)| (k.clone(), v.clone())).collect()
}

/// A unit's movements (`clips`, `src/figures/clips.ts` `clipIndex`): the file beside its model, and each clip's length;
/// in format 2 the file is every person's of the pack and says itself what is in it, `skin` the unit's own joints.
fn clips(e: &Value) -> Option<Value> {
    let c = e.get("clips")?.as_object()?;
    let named = |k: &str, end: &str| {
        let f = c.get(k)?.as_str()?;
        (!f.contains(['/', '\\']) && !f.contains("..") && f.to_lowercase().ends_with(end)).then_some(f)
    };
    let file = named("file", ".clips.glb")?;
    let format = c.get("format")?.as_u64()?;
    if format == 2 {
        return Some(json!({ "file": file, "skin": named("skin", ".skin.glb")?, "names": {} }));
    }
    if format != 1 {
        return None;
    }
    let mut names = Map::new();
    for (name, v) in c.get("names")?.as_object()? {
        let Some(seconds) = v.get("seconds").and_then(Value::as_f64).filter(|s| *s > 0.0) else { continue };
        let mut o = Map::new();
        o.insert("seconds".into(), v["seconds"].clone());
        o.insert("loop".into(), (v.get("loop") == Some(&Value::Bool(true))).into());
        if v.get("eventAt").and_then(Value::as_f64).is_some_and(|at| (0.0..=seconds).contains(&at)) {
            o.insert("eventAt".into(), v["eventAt"].clone());
        }
        if v.get("layer") == Some(&Value::Bool(true)) {
            o.insert("layer".into(), true.into());
        }
        if v.get("speed").and_then(Value::as_f64).is_some_and(|s| s > 0.0) {
            o.insert("speed".into(), v["speed"].clone());
        }
        if v.get("end").and_then(Value::as_str).is_some_and(|x| ["lies", "stands", "sinks", "falls"].contains(&x)) {
            o.insert("end".into(), v["end"].clone());
        }
        names.insert(name.clone(), Value::Object(o));
    }
    if names.is_empty() {
        return None;
    }
    let mut out = json!({ "file": file, "names": names });
    if let Some(hand) = c.get("hand").and_then(Value::as_str).filter(|h| !h.is_empty()) {
        out["hand"] = hand.into();
    }
    Some(out)
}

/// An item's own place for the hand that holds it (`handSocket` in `src/figures/clips.ts`): three numbers each.
fn hand_socket(e: &Value) -> Option<Value> {
    let h = e.get("sockets")?.get("handR")?;
    let three = |k: &str| h.get(k).filter(|v| v.as_array().is_some_and(|a| a.len() == 3 && a.iter().all(Value::is_number))).cloned();
    Some(json!({ "handR": { "at": three("at")?, "forward": three("forward")?, "up": three("up")? } }))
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
        // Any unit's: a hero on four legs is no "person", and moves too.
        if let Some(v) = clips(e) {
            u.insert("clips".into(), v);
        }
        if let Some(v) = hand_socket(e) {
            u.insert("sockets".into(), v);
        }
        if u.get("domain").and_then(Value::as_str) == Some("person") {
            if let Some(v) = rig(e) {
                u.insert("rig".into(), v);
            }
        }
        units.insert(unit, Value::Object(u));
    }
    Some(Pack { game, dir: path.parent()?.to_path_buf(), scale, files, units, level_env: level_env(&doc), icons: icons(&doc), icon_kinds: icon_kinds(&doc) })
}

/// Whether the request is for this window's own address (`Host`, as `catalog.rs`).
fn own_page(port: u16, headers: &HeaderMap) -> bool {
    let host = headers.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("");
    host == format!("127.0.0.1:{port}") || host == format!("localhost:{port}")
}

impl Shared {
    fn own(&self, headers: &HeaderMap) -> bool {
        own_page(self.port, headers)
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
        .route("/clips/{game}/{unit}", get(unit_clips))
        .route("/skin/{game}/{unit}", get(unit_skin))
        .route("/icon/{game}/{ability}", get(icon))
        .route("/hit-parts/{game}", get(hit_parts))
        .with_state(shared(levels, addr))
}

/// A figure pack as read: where each figure is in the file, its tag, and the index the page asks for.
struct FigurePack {
    path: PathBuf,
    /// Name -> its first byte and length in the file, and its tag.
    figures: HashMap<String, (u64, usize, String)>,
    index: String,
}

#[derive(serde::Deserialize)]
struct FigureFile<'a> {
    version: u32,
    #[serde(borrow)]
    figures: std::collections::BTreeMap<String, &'a RawValue>,
    #[serde(default)]
    units: std::collections::BTreeMap<String, String>,
}

fn read_figures(path: &Path) -> Option<FigurePack> {
    let text = std::fs::read_to_string(path).ok()?;
    let doc: FigureFile = serde_json::from_str(&text).ok()?;
    if doc.version != 1 {
        return None;
    }
    let mut figures = HashMap::new();
    let mut tags = Map::new();
    for (name, raw) in &doc.figures {
        let body = raw.get();
        // A `RawValue` read from a text is a piece of it: its place is where the figure is in the file.
        let at = (body.as_ptr() as usize).checked_sub(text.as_ptr() as usize)?;
        let tag: String = Sha256::digest(body.as_bytes()).iter().take(8).map(|b| format!("{b:02x}")).collect();
        tags.insert(name.clone(), tag.clone().into());
        figures.insert(name.clone(), (at as u64, body.len(), tag));
    }
    let index = json!({ "version": 1, "figures": tags, "units": doc.units }).to_string();
    Some(FigurePack { path: path.to_path_buf(), figures, index })
}

#[derive(Clone)]
struct Figures {
    levels: Arc<Levels>,
    port: u16,
    held: Arc<Mutex<Option<(PathBuf, Stamp, Arc<FigurePack>)>>>,
}

/// The figure pack of a levels folder: `figure-packs/figures.json`, else that of the first folder in it that has one.
fn figure_file(levels: &Path) -> Option<PathBuf> {
    let dir = levels.join("figure-packs");
    let own = dir.join("figures.json");
    if own.is_file() {
        return Some(own);
    }
    let mut below: Vec<PathBuf> = std::fs::read_dir(&dir).ok()?.flatten().map(|e| e.path().join("figures.json")).filter(|p| p.is_file()).collect();
    below.sort();
    below.into_iter().next()
}

impl Figures {
    fn pack(&self) -> Option<Arc<FigurePack>> {
        let given = std::env::var("HEAT3D_FIGURE_PACK").ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty()).map(PathBuf::from);
        let path = match given {
            Some(p) => p,
            None => figure_file(&self.levels.current())?,
        };
        let st = stamp(&path)?;
        let mut held = self.held.lock().unwrap();
        if let Some((p, s, pack)) = held.as_ref() {
            if *p == path && *s == st {
                return Some(pack.clone());
            }
        }
        *held = None;
        let pack = Arc::new(read_figures(&path)?);
        *held = Some((path, st, pack.clone()));
        Some(pack)
    }
}

/// The route, to nest at `/__heat3d/figure-pack`.
pub fn figure_pack_router(levels: Arc<Levels>, addr: SocketAddr) -> Router {
    Router::new().route("/", get(figure_index)).route("/f/{name}", get(figure)).with_state(Figures { levels, port: addr.port(), held: Default::default() })
}

async fn figure_index(State(s): State<Figures>, headers: HeaderMap) -> Response {
    if !own_page(s.port, &headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    match tokio::task::spawn_blocking(move || s.pack()).await.ok().flatten() {
        Some(p) => json_answer(p.index.clone(), &headers),
        // No pack: 204, as the development server.
        None => StatusCode::NO_CONTENT.into_response(),
    }
}

async fn figure(State(s): State<Figures>, UrlPath(name): UrlPath<String>, Query(q): Query<V>, headers: HeaderMap) -> Response {
    if !own_page(s.port, &headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let read = move || {
        use std::io::{Read, Seek, SeekFrom};
        let pack = s.pack()?;
        let (at, len, tag) = pack.figures.get(&name)?.clone();
        let mut f = std::fs::File::open(&pack.path).ok()?;
        f.seek(SeekFrom::Start(at)).ok()?;
        let mut body = vec![0u8; len];
        f.read_exact(&mut body).ok()?;
        Some((body, tag))
    };
    let Some((body, tag)) = tokio::task::spawn_blocking(read).await.ok().flatten() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    // A URL that names the figure's current tag never changes; one without it is checked each time.
    let cache = if q.v.as_deref() == Some(tag.as_str()) { "public, max-age=31536000, immutable" } else { "no-cache" };
    let etag = format!("\"{tag}\"");
    let head = [(header::CONTENT_TYPE, "application/json".to_string()), (header::CACHE_CONTROL, cache.to_string()), (header::ETAG, etag.clone())];
    if headers.get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok()) == Some(etag.as_str()) {
        return (StatusCode::NOT_MODIFIED, head).into_response();
    }
    (head, body).into_response()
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
        if !p.icons.is_empty() {
            o["icons"] = Value::Object(p.icons.clone());
        }
        if !p.icon_kinds.is_empty() {
            o["iconKinds"] = Value::Object(p.icon_kinds.clone());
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

async fn icon(State(s): State<Shared>, UrlPath((game, ability)): UrlPath<(String, String)>, headers: HeaderMap) -> Response {
    if !s.own(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let game = game.to_lowercase();
    let packs = tokio::task::spawn_blocking(move || s.packs()).await.unwrap_or_default();
    let Some((pack, file)) = packs.iter().find(|p| p.game == game).and_then(|p| Some((p, p.icons.get(&ability)?.as_str()?))) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let kind = if file.ends_with(".webp") { "image/webp" } else { "image/png" };
    match tokio::fs::read(pack.dir.join(file)).await {
        Ok(b) => ([(header::CONTENT_TYPE, kind), (header::CACHE_CONTROL, "no-cache")], b).into_response(),
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

/// A unit's movements (`clips.ts` reads them): the file its index entry names, beside its model. 204: it has none.
async fn unit_clips(State(s): State<Shared>, UrlPath(at): UrlPath<(String, String)>, headers: HeaderMap) -> Response {
    clip_answer(s, at, headers, "file").await
}

/// A person's joints and weights for the pack's shared movements (`clips` format 2, `skin`). 204: it has none.
async fn unit_skin(State(s): State<Shared>, UrlPath(at): UrlPath<(String, String)>, headers: HeaderMap) -> Response {
    clip_answer(s, at, headers, "skin").await
}

async fn clip_answer(s: Shared, (game, unit): (String, String), headers: HeaderMap, which: &'static str) -> Response {
    if !s.own(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let key = unit.to_lowercase();
    let Some((pack, _)) = tokio::task::spawn_blocking(move || find(&s, &game, &unit)).await.ok().flatten() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    match clip_file(&pack, &key, which) {
        Some(path) => glb_answer(&path, pack.scale, None).await,
        None => StatusCode::NO_CONTENT.into_response(),
    }
}

/// Where a unit's clips (`file`) or joints (`skin`) are: `clips` in the index has checked that the name leaves no folder.
fn clip_file(pack: &Pack, unit: &str, which: &str) -> Option<PathBuf> {
    Some(pack.dir.join(pack.units.get(unit)?.get("clips")?.get(which)?.as_str()?))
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

/// An ability's numbers the replay's ability layer draws from (packIndexFiles.ts, `ABILITY_NUMBERS`).
const ABILITY_NUMBERS: [&str; 7] = ["radius", "duration", "channelTime", "castPoint", "castRange", "speed", "delay"];

/// Those of `ABILITY_NUMBERS` an ability has: one number, or one a level.
fn ability_numbers(it: &Value) -> Option<Map<String, Value>> {
    if !is_ability(it) {
        return None;
    }
    let kept = leveled(it.get("numbers")?.as_object()?, &ABILITY_NUMBERS);
    (!kept.is_empty()).then_some(kept)
}

/// An ability, or an item, which is used like one.
fn is_ability(it: &Value) -> bool {
    matches!(it.get("kind").and_then(Value::as_str), Some("ability" | "item"))
}

/// Those of `keys` that are a number, or a list of one a level.
fn leveled(all: &Map<String, Value>, keys: &[&str]) -> Map<String, Value> {
    let fits = |v: &Value| v.is_number() || v.as_array().is_some_and(|a| !a.is_empty() && a.iter().all(Value::is_number));
    keys.iter().filter_map(|k| all.get(*k).filter(|v| fits(v)).map(|v| (k.to_string(), v.clone()))).collect()
}

/// The ground an ability covers: its shape, where it lies, its lengths, how it grows (packIndexFiles.ts, `abilityArea`).
fn ability_area(it: &Value) -> Option<Map<String, Value>> {
    let a = it.get("area")?.as_object()?;
    let word = |k: &str, of: &[&str]| a.get(k).and_then(Value::as_str).filter(|w| of.contains(w)).map(|w| Value::from(w.to_string()));
    let shape = word("shape", &["circle", "line", "cone", "ring", "wall"])?;
    let at = word("at", &["point", "self", "target"])?;
    let mut o = leveled(a, &["radius", "inner", "width", "widthEnd", "length", "angle"]);
    if o.is_empty() {
        return None;
    }
    o.insert("shape".into(), shape);
    o.insert("at".into(), at);
    let grows = a.get("grows").and_then(Value::as_object).map(|g| leveled(g, &["to", "seconds", "by", "every"])).unwrap_or_default();
    if !grows.is_empty() {
        o.insert("grows".into(), Value::Object(grows));
    }
    if let Some(w) = a.get("what").and_then(Value::as_str).filter(|w| !w.is_empty()) {
        o.insert("what".into(), w.into());
    }
    Some(o)
}

/// What a catalogue's effects change, those that read (packIndexFiles.ts, `catalogInfluences`).
fn influences(x: Option<&Value>) -> Map<String, Value> {
    let word = |o: &Map<String, Value>, k: &str| o.get(k).and_then(Value::as_str).filter(|w| !w.is_empty()).map(Value::from);
    let change = |c: &Value| -> Option<Value> {
        let c = c.as_object()?;
        let mut o = leveled(c, &["factor", "add"]);
        o.insert("what".into(), word(c, "what")?);
        o.insert("effect".into(), c.get("effect").and_then(Value::as_i64).filter(|e| (-1..=1).contains(e))?.into());
        if c.get("on").and_then(Value::as_str) == Some("incoming") {
            o.insert("on".into(), "incoming".into());
        }
        if let Some(u) = word(c, "unit") {
            o.insert("unit".into(), u);
        }
        Some(Value::Object(o))
    };
    let mut out = Map::new();
    for (id, e) in x.and_then(Value::as_object).into_iter().flatten() {
        let Some(e) = e.as_object() else { continue };
        let changes: Vec<Value> = e.get("changes").and_then(Value::as_array).into_iter().flatten().filter_map(change).collect();
        if changes.is_empty() {
            continue;
        }
        let mut o = Map::new();
        o.insert("name".into(), word(e, "name").unwrap_or_else(|| "".into()));
        if let Some(of) = word(e, "of") {
            o.insert("of".into(), of);
        }
        o.insert("changes".into(), changes.into());
        if e.get("only") == Some(&Value::Bool(true)) {
            o.insert("only".into(), true.into());
        }
        out.insert(id.clone(), Value::Object(o));
    }
    out
}

/// What goes off with a reach (packIndexFiles.ts, `catalogDevices`): items with an `effect` in metres, Arma 3's
/// ammunition by its indirect hit, and the magazines by the ammunition they hold.
fn devices(items: &[Value]) -> Vec<Value> {
    let word = |o: &Value, k: &str| o.get(k).and_then(Value::as_str).map(str::to_string);
    let above = |o: &Value, k: &str, least: f64| o.get(k).filter(|v| v.as_f64().is_some_and(|n| n.is_finite() && n > least)).cloned();
    let mut out = Vec::new();
    let mut by_ammo: std::collections::HashMap<String, Value> = Default::default();
    for it in items {
        let (Some(id), Some(name)) = (word(it, "id"), word(it, "name")) else { continue };
        let kind = it.get("effect").and_then(|e| word(e, "kind")).filter(|k| !k.is_empty());
        let effect = if let (Some(kind), Some(e)) = (kind, it.get("effect")) {
            let what: Vec<Value> = e.get("what").and_then(Value::as_array).into_iter().flatten().filter(|w| w.is_string()).cloned().collect();
            let mut o = Map::new();
            o.insert("kind".into(), kind.into());
            o.insert("what".into(), what.into());
            for k in ["radius", "inner", "times", "every", "seconds", "walls"] {
                if let Some(v) = above(e, k, 0.0) {
                    o.insert(k.into(), v);
                }
            }
            Value::Object(o)
        } else if word(it, "kind").as_deref() == Some("ammo") && above(it, "indirectHit", 0.0).is_some() {
            let Some(range) = above(it, "indirectHitRange", 0.49) else { continue };
            // Full as far as the range says and gone at four times that: the engine's rule.
            let e = json!({ "kind": word(it, "class").unwrap_or_else(|| "shell".into()), "what": ["damage"], "radius": 4.0 * range.as_f64().unwrap_or(0.0), "inner": range });
            by_ammo.insert(id.clone(), e.clone());
            e
        } else {
            continue;
        };
        out.push(json!({ "id": id, "name": name, "effect": effect }));
    }
    for it in items {
        let (Some("magazine"), Some(id), Some(name), Some(ammo)) = (it.get("kind").and_then(Value::as_str), word(it, "id"), word(it, "name"), word(it, "ammo")) else { continue };
        if let Some(e) = by_ammo.get(&ammo) {
            out.push(json!({ "id": id, "name": name, "effect": e }));
        }
    }
    out
}

/// A game's catalogue cut to what the viewer uses (vite.config.ts, `unitCatalogs`): `{ game, items, influences?, devices? }`.
fn read_catalog(path: &Path, folder: &str) -> Option<Value> {
    let doc: Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    if doc.get("format")?.as_str()? != "3dheat-catalog" || doc.get("version")?.as_u64()? != 1 {
        return None;
    }
    let items = doc.get("items")?.as_array()?;
    let s = |it: &Value, k: &str| it.get(k).and_then(Value::as_str).filter(|x| !x.is_empty()).map(str::to_string);
    let out: Vec<Value> = items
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
            if is_ability(it) {
                if let Some(n) = ability_numbers(it) {
                    o.insert("numbers".into(), Value::Object(n));
                }
                if let Some(a) = ability_area(it) {
                    o.insert("area".into(), Value::Object(a));
                }
                if let Some(w) = s(it, "owner") {
                    o.insert("owner".into(), w.into());
                }
                if it.get("behaviour").and_then(Value::as_array).is_some_and(|b| b.iter().any(|w| w == "no_target")) {
                    o.insert("noTarget".into(), true.into());
                }
            }
            Value::Object(o)
        })
        .collect();
    let mut read = json!({ "game": doc.get("game").and_then(Value::as_str).unwrap_or(folder), "items": out });
    let changed = influences(doc.get("influences"));
    if !changed.is_empty() {
        read["influences"] = Value::Object(changed);
    }
    let goes_off = devices(items);
    if !goes_off.is_empty() {
        read["devices"] = goes_off.into();
    }
    Some(read)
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
                out.push(c.as_ref().clone());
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

    /// The made-up figure pack of the sharing tests (`native/vectors/share`), from the levels folder as the app has it:
    /// where it is found, its index, and each figure's place in the file (`tests/window_packs.rs` asks for them).
    #[test]
    fn the_figure_pack_of_the_levels_folder_is_read() {
        let root = std::env::temp_dir().join(format!("heat3d-figures-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let text = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../vectors/share/figures.json")).unwrap();
        // Work files beside a pack are no pack; one in a folder of its own is found.
        std::fs::create_dir_all(root.join("figure-packs/mine")).unwrap();
        std::fs::create_dir_all(root.join("figure-packs/a-empty")).unwrap();
        std::fs::write(root.join("figure-packs/mine/figures-old.json"), "{}").unwrap();
        assert_eq!(figure_file(&root), None);
        std::fs::write(root.join("figure-packs/mine/figures.json"), &text).unwrap();
        let file = figure_file(&root).unwrap();
        assert_eq!(file, root.join("figure-packs").join("mine").join("figures.json"));

        let pack = read_figures(&file).unwrap();
        let doc: Value = serde_json::from_str(&text).unwrap();
        let index: Value = serde_json::from_str(&pack.index).unwrap();
        assert_eq!(index["version"], 1);
        assert_eq!(index["units"], doc["units"]);
        assert_eq!(index["figures"].as_object().unwrap().len(), doc["figures"].as_object().unwrap().len());
        for (name, f) in doc["figures"].as_object().unwrap() {
            let (at, len, tag) = &pack.figures[name];
            assert_eq!(index["figures"][name], json!(tag));
            let got: Value = serde_json::from_str(&text[*at as usize..*at as usize + len]).unwrap();
            assert_eq!(&got, f, "{name}");
        }
        let _ = std::fs::remove_dir_all(&root);
    }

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
    fn clips_are_listed_as_the_page_reads_them() {
        let ok = json!({ "clips": { "format": 1, "file": "tilda.clips.glb", "names": { "run": { "seconds": 1, "loop": true, "speed": 3 }, "cast": { "seconds": 1, "eventAt": 3, "layer": true, "speed": 0 }, "bad": { "seconds": 0 } } } });
        assert_eq!(clips(&ok), Some(json!({ "file": "tilda.clips.glb", "names": { "run": { "seconds": 1, "loop": true, "speed": 3 }, "cast": { "seconds": 1, "loop": false, "layer": true } } })));
        assert_eq!(clips(&json!({ "clips": { "format": 1, "file": "../x.clips.glb", "names": { "run": { "seconds": 1 } } } })), None);
        assert_eq!(clips(&json!({ "file": "tilda.glb" })), None);
        let hand = json!({ "clips": { "format": 1, "file": "a.clips.glb", "hand": "palm", "names": { "run": { "seconds": 1 } } } });
        assert_eq!(clips(&hand).unwrap()["hand"], json!("palm"));
        let socket = json!({ "at": [0, 0.5, 1], "forward": [0, 0, -1], "up": [0, 1, 0] });
        assert_eq!(hand_socket(&json!({ "sockets": { "handR": socket, "muzzle": socket } })), Some(json!({ "handR": socket })));
        assert_eq!(hand_socket(&json!({ "sockets": { "handR": { "at": [0, 1], "forward": [0, 0, -1], "up": [0, 1, 0] } } })), None);
        let ends = json!({ "clips": { "format": 1, "file": "a.clips.glb", "names": { "death": { "seconds": 2, "end": "falls" }, "x": { "seconds": 1, "end": "odd" } } } });
        assert_eq!(clips(&ends).unwrap()["names"], json!({ "death": { "seconds": 2, "loop": false, "end": "falls" }, "x": { "seconds": 1, "loop": false } }));
        // Format 2: a file for every person of the pack, and the unit's own joints.
        let all = json!({ "clips": { "format": 2, "file": "people.clips.glb", "skin": "hanna.skin.glb", "of": "x" } });
        assert_eq!(clips(&all), Some(json!({ "file": "people.clips.glb", "skin": "hanna.skin.glb", "names": {} })));
        assert_eq!(clips(&json!({ "clips": { "format": 2, "file": "people.clips.glb", "skin": "../hanna.skin.glb" } })), None);
        assert_eq!(clips(&json!({ "clips": { "format": 2, "file": "people.clips.glb" } })), None);
        // Listed for a unit that is no person as well, and found beside its model.
        let dir = std::env::temp_dir().join(format!("heat3d-clips-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let doc = json!({ "format": "3dheat-model-pack", "version": 1, "game": "madeup", "units": {
            "Tilda": { "file": "tilda.glb", "domain": "beast", "clips": ok["clips"] }, "otto": { "file": "otto.glb" } } });
        std::fs::write(dir.join("model-pack.json"), doc.to_string()).unwrap();
        let p = read_pack(&dir.join("model-pack.json")).unwrap();
        assert_eq!(clip_file(&p, "tilda", "file"), Some(dir.join("tilda.clips.glb")));
        assert_eq!(clip_file(&p, "tilda", "skin"), None);
        assert_eq!(clip_file(&p, "otto", "file"), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn icon_kinds_only_the_three() {
        let got = icon_kinds(&json!({ "iconKinds": { "item_blink": "item", "windrunner_windrun": "toggle", "ward": "map", "x": "spell", "../y": "item", "n": 3 } }));
        assert_eq!(Value::Object(got), json!({ "item_blink": "item", "windrunner_windrun": "toggle", "ward": "map" }));
    }

    #[test]
    fn icons_stay_in_the_packs_own_folder() {
        let got = icons(&json!({ "icons": { "ember_ring": "icons/ember_ring.png", "out": "icons/../x.png", "far": "http://x/y.png", "deep": "icons/a/b.png", "odd": "icons/x.svg", "none": 4 } }));
        assert_eq!(Value::Object(got), json!({ "ember_ring": "icons/ember_ring.png" }));
    }

    #[test]
    fn an_ability_keeps_the_numbers_its_area_is_drawn_from() {
        let n = |v: Value| ability_numbers(&v).map(Value::Object);
        assert_eq!(n(json!({ "kind": "ability", "numbers": { "radius": [200, 300], "duration": 4, "manaCost": 50 } })), Some(json!({ "radius": [200, 300], "duration": 4 })));
        assert_eq!(n(json!({ "kind": "ability", "numbers": { "radius": "wide", "duration": [] } })), None);
        assert_eq!(n(json!({ "kind": "hero", "numbers": { "radius": 200 } })), None);
    }

    #[test]
    fn an_ability_keeps_the_ground_it_covers() {
        let a = |v: Value| ability_area(&json!({ "kind": "ability", "area": v })).map(Value::Object);
        let grows = json!({ "shape": "circle", "at": "self", "radius": [2, 3], "grows": { "to": 30, "seconds": 0.6 } });
        assert_eq!(a(grows.clone()), Some(grows));
        assert_eq!(a(json!({ "shape": "line", "at": "self", "width": 2, "length": 20, "keys": { "width": "w" } })), Some(json!({ "shape": "line", "at": "self", "width": 2, "length": 20 })));
        assert_eq!(a(json!({ "shape": "circle", "at": "point", "radius": 5, "what": "smoke" })), Some(json!({ "shape": "circle", "at": "point", "radius": 5, "what": "smoke" })));
        assert_eq!(a(json!({ "shape": "blob", "at": "self", "radius": 2 })), None);
        assert_eq!(a(json!({ "shape": "circle", "at": "self" })), None);
    }

    #[test]
    fn a_catalogue_is_cut_to_what_the_viewer_uses() {
        let base = std::env::temp_dir().join(format!("heat3d-unitcat-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let doc = json!({ "format": "3dheat-catalog", "version": 1,
            "influences": { "slow": { "name": "Slow", "of": "a", "path": "a/b", "changes": [{ "what": "attackSpeed", "effect": -1, "add": [-10, -20] }, { "what": "", "effect": 1 }, { "what": "x", "effect": 7 }] }, "none": { "changes": [] } },
            "items": [
            { "id": "t_80ud", "name": "T-80UD", "short": "T-80", "kind": "tank", "rank": 6, "br": { "rb": 10.3, "x": "y" }, "secret": "no" },
            { "id": "box", "name": "Ammo", "kind": "ammo" },
            { "id": "bang", "name": "Bang", "kind": "ammo", "class": "grenade", "indirectHit": 8, "indirectHitRange": 1.5 },
            { "id": "mag", "name": "Bang Round", "kind": "magazine", "ammo": "bang" },
            { "id": "gas", "name": "Gas", "effect": { "kind": "gas", "what": ["gas", 3], "radius": 7, "seconds": 20, "inner": 0, "source": "x" } } ] });
        std::fs::write(base.join("catalog.json"), doc.to_string()).unwrap();
        let read = read_catalog(&base.join("catalog.json"), "warthunder").unwrap();
        assert_eq!(read, json!({ "game": "warthunder", "influences": { "slow": { "name": "Slow", "of": "a", "changes": [{ "what": "attackSpeed", "effect": -1, "add": [-10, -20] }] } }, "items": [{ "id": "t_80ud", "name": "T-80UD", "kind": "tank", "names": ["T-80"], "rank": 6, "br": { "rb": 10.3 } }, { "id": "gas", "name": "Gas" }],
            "devices": [{ "id": "bang", "name": "Bang", "effect": { "kind": "grenade", "what": ["damage"], "radius": 6.0, "inner": 1.5 } },
                { "id": "gas", "name": "Gas", "effect": { "kind": "gas", "what": ["gas"], "radius": 7, "seconds": 20 } },
                { "id": "mag", "name": "Bang Round", "effect": { "kind": "grenade", "what": ["damage"], "radius": 6.0, "inner": 1.5 } }] }));
        let _ = std::fs::remove_dir_all(&base);
    }
}

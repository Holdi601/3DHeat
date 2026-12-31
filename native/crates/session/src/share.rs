//! Sharing assets with a session's members: levels, the catalogue and
//! figure or model packs from the host's catalogue folder (the levels folder
//! the extractors write into), by content hash.
//!
//! Off until the host agrees, item by item, that it holds the rights to share
//! them in this session (`Grant`, logged with the time), and then only those
//! items: the members fetch an item's files by their SHA-256 (`/a/<hash>`)
//! after its manifest, and check each hash before using it. The agreement is
//! never kept: the next session asks again. Paths never leave the host's
//! machine: members see a name, a kind and sizes.
//!
//! **Links**: the catalogue folder may hold links to folders elsewhere (packs
//! kept on another disk). The host's list shows such items; with the host's
//! agreement the item's own folder is followed once and that place is kept
//! (`Grant::of`). Only files really inside it are shared; any other link that
//! leaves it is refused, and so is the item once its link leads elsewhere.
//!
//! **Confidential** material is recognised and needs a second, explicit
//! confirmation with a warning before it is shared (the host decides who is
//! entitled to see it, e.g. colleagues under the same agreement): anything
//! under a folder the host's local configuration names (kept beside the
//! server's state, never in a repository), anything in a folder marked with
//! a `.3dheat-confidential` file (or under one), and anything whose path has
//! a word that marks confidential material. Links are followed before
//! checking, so a link from the catalogue into a confidential folder is
//! confidential too. What the catalogue folder does not have, or is no item
//! of it, is never shared.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Component, Path, PathBuf};

/// A file that marks its folder, and everything under it, as confidential.
pub const MARKER: &str = ".3dheat-confidential";

/// Words in a path's folder or file names that mark confidential or licensed material.
const WORDS: &[&str] = &["confidential", "under-nda", "not-for-release"];

/// What an item is, from where it sits and what it is called.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Kind {
    Level,
    Course,
    Layouts,
    Ranges,
    Cars,
    Catalog,
    FigurePack,
    ModelPack,
    Other,
}

impl Kind {
    /// Made from a game's own models (marked so in the host's list).
    pub fn extracted(self) -> bool {
        matches!(self, Kind::ModelPack | Kind::Cars | Kind::FigurePack)
    }
}

/// Whether an item may be shared.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "verdict", content = "reason", rename_all = "kebab-case")]
pub enum Verdict {
    /// With the host's agreement (`Grant`).
    Ok,
    /// Marked confidential (why): only with the host's explicit per-item confirmation too, warned.
    Confidential(&'static str),
    /// Never: not in the catalogue folder, a file that is a link to elsewhere, or not an item of it.
    Blocked(&'static str),
}

/// What the host's local configuration marks confidential, besides the built-in rules.
#[derive(Clone, Debug, Default)]
pub struct Blocklist {
    roots: Vec<String>,
    words: Vec<String>,
}

/// A path as compared: forward slashes, lower case, without Windows' `\\?\` prefix.
pub fn norm(p: &Path) -> String {
    let mut s = p.to_string_lossy().replace('\\', "/").to_lowercase();
    if let Some(r) = s.strip_prefix("//?/unc/") {
        s = format!("//{r}");
    } else if let Some(r) = s.strip_prefix("//?/") {
        s = r.to_string();
    }
    while s.len() > 1 && s.ends_with('/') && !s.ends_with(":/") {
        s.pop();
    }
    s
}

fn under(path: &str, root: &str) -> bool {
    path == root
        || (path.starts_with(root) && (root.ends_with('/') || path[root.len()..].starts_with('/')))
}

impl Blocklist {
    /// Folders (`roots`) and further words (`words`) from the local configuration.
    pub fn new(roots: &[String], words: &[String]) -> Self {
        Self {
            roots: roots
                .iter()
                .map(|r| norm(Path::new(r)))
                .filter(|r| !r.is_empty())
                .collect(),
            words: words
                .iter()
                .map(|w| w.trim().to_lowercase())
                .filter(|w| w.len() >= 3)
                .collect(),
        }
    }

    /// Why `path` is confidential, if it is.
    pub fn confidential(&self, path: &Path) -> Option<&'static str> {
        let mut forms = vec![norm(path)];
        // Followed through links and junctions: the place the bytes really are.
        if let Ok(real) = std::fs::canonicalize(path) {
            forms.push(norm(&real));
        }
        for f in &forms {
            if self.roots.iter().any(|r| under(f, r)) {
                return Some("confidential-folder");
            }
            let segments = f.split('/').filter(|s| !s.is_empty());
            for seg in segments {
                if WORDS.iter().any(|w| seg.contains(w))
                    || self.words.iter().any(|w| seg.contains(w.as_str()))
                {
                    return Some("confidential-name");
                }
            }
        }
        // A marker file in the item's folder or any above it.
        let real = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let mut dir = if real.is_dir() {
            Some(real.as_path())
        } else {
            real.parent()
        };
        while let Some(d) = dir {
            if d.join(MARKER).exists() {
                return Some("confidential-marker");
            }
            dir = d.parent();
        }
        None
    }
}

/// What a file under the catalogue root is, from its path under it (`/`-separated); None for what is no item.
pub fn classify(rel: &str) -> Option<(Kind, String, String)> {
    let parts: Vec<&str> = rel.split('/').filter(|p| !p.is_empty()).collect();
    let file = *parts.last()?;
    let lower = file.to_lowercase();
    if file.starts_with('.') {
        return None;
    }
    let top = if parts.len() > 1 { parts[0] } else { "" };
    let stem = |f: &str| {
        let f = f.strip_suffix(".layouts.json").unwrap_or(f);
        f.rsplit_once('.')
            .map(|(s, _)| s.to_string())
            .unwrap_or_else(|| f.to_string())
    };
    if top == "figure-packs" {
        return (lower.starts_with("figures") && lower.ends_with(".json")).then(|| {
            (
                Kind::FigurePack,
                String::new(),
                if parts.len() > 2 {
                    parts[1].to_string()
                } else {
                    stem(file)
                },
            )
        });
    }
    if top == "model-packs" {
        return (parts.len() == 3 && file == "model-pack.json")
            .then(|| (Kind::ModelPack, parts[1].to_string(), parts[1].to_string()));
    }
    let game = top.to_string();
    if parts.len() == 2 && file == "catalog.json" {
        return Some((Kind::Catalog, game.clone(), game));
    }
    if lower.ends_with(".layouts.json") {
        return Some((Kind::Layouts, game, stem(file)));
    }
    if lower == "ranges.json" {
        return Some((Kind::Ranges, game.clone(), game));
    }
    if lower.ends_with(".h3dcars") {
        return Some((Kind::Cars, game, stem(file)));
    }
    if lower.ends_with(".surfaces.glb") {
        // A level's surface maps: shared with the level as a side file (`side_files`), never an item of their own.
        return None;
    }
    if lower.ends_with(".glb") || lower.ends_with(".gltf") {
        let kind = if parts.contains(&"courses") {
            Kind::Course
        } else {
            Kind::Level
        };
        return Some((kind, game, stem(file)));
    }
    None
}

/// The verdict on `rel` under `root`: blocked when it is no file of the catalogue folder, confidential when marked so.
pub fn verdict(
    list: &Blocklist,
    root: &Path,
    rel: &str,
) -> (Verdict, Option<(Kind, String, String)>) {
    let Some(path) = inside(root, rel) else {
        return (Verdict::Blocked("outside"), None);
    };
    let Some(what) = classify(rel) else {
        return (Verdict::Blocked("not-an-item"), None);
    };
    if let Some(why) = list.confidential(&path) {
        return (Verdict::Confidential(why), Some(what));
    }
    // A model pack's units, a level's side files: the folder is checked as well.
    if let Some(dir) = path.parent() {
        if let Some(why) = list.confidential(dir) {
            return (Verdict::Confidential(why), Some(what));
        }
    }
    (Verdict::Ok, Some(what))
}

/// `rel` under `root`, when it names a file there: no `..`, no root or drive of its own. The folder it is in may be
/// reached through a link (what may be shared of it is the host's to agree to: `Grant`); the file itself is in it.
pub fn inside(root: &Path, rel: &str) -> Option<PathBuf> {
    if rel.is_empty()
        || rel.len() > 1024
        || rel.contains('\\')
        || rel.contains(':')
        || rel.contains('\0')
    {
        return None;
    }
    let p = Path::new(rel);
    if !p.components().all(|c| matches!(c, Component::Normal(_))) {
        return None;
    }
    let full = root.join(p);
    let folder = std::fs::canonicalize(full.parent()?).ok()?;
    let real = std::fs::canonicalize(&full).ok()?;
    if !real.starts_with(&folder) || !real.is_file() {
        return None;
    }
    Some(full)
}

/// The host's agreement to share one item: the item's folder, followed through its links once, when the host agreed.
/// Files are shared only while the folder still leads there, and only those really inside it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Grant {
    folder: PathBuf,
    real: PathBuf,
}

impl Grant {
    /// For an item of the catalogue folder (`classify`), as it is now.
    pub fn of(root: &Path, rel: &str) -> Result<Self, &'static str> {
        classify(rel).ok_or("not-an-item")?;
        let main = inside(root, rel).ok_or("outside")?;
        let folder = main.parent().ok_or("outside")?.to_path_buf();
        let real = std::fs::canonicalize(&folder).map_err(|_| "outside")?;
        Ok(Self { folder, real })
    }

    /// The item's folder still leads where it did when the host agreed.
    pub fn holds(&self) -> bool {
        std::fs::canonicalize(&self.folder).is_ok_and(|r| r == self.real)
    }

    /// Where a file of the item really is; None when that is not inside the folder agreed to.
    pub fn file(&self, p: &Path) -> Option<PathBuf> {
        let real = std::fs::canonicalize(p).ok()?;
        (self.holds() && real.starts_with(&self.real) && real.is_file()).then_some(real)
    }
}

/// One file of a shared item.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ManifestFile {
    /// Under the item, `/`-separated: the file's name, or its place in a pack's folder.
    pub path: String,
    pub hash: String,
    pub size: u64,
}

/// What members fetch first: the item's files by hash.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Manifest {
    pub format: String,
    pub version: u32,
    pub kind: Kind,
    pub game: String,
    pub name: String,
    pub files: Vec<ManifestFile>,
}

/// At most, in one shared item.
pub const MAX_FILES: usize = 20_000;
pub const MAX_BYTES: u64 = 16 * 1024 * 1024 * 1024;

/// The files an item is shared with: a level with its layouts and side file
/// beside it, a pack with everything in its folder; each with its place
/// under the item and its path on disk, and why any of them is confidential
/// (every one is checked again: one confidential file makes the item so).
pub fn files_of(
    list: &Blocklist,
    root: &Path,
    rel: &str,
    kind: Kind,
) -> Result<(Vec<(String, PathBuf)>, Option<&'static str>), &'static str> {
    let main = inside(root, rel).ok_or("outside")?;
    let dir = main.parent().ok_or("outside")?.to_path_buf();
    let file = main
        .file_name()
        .map(|f| f.to_string_lossy().to_string())
        .unwrap_or_default();
    let mut out = vec![(file.clone(), main.clone())];
    match kind {
        Kind::Level | Kind::Course => {
            let stem = file
                .rsplit_once('.')
                .map(|(s, _)| s)
                .unwrap_or(&file)
                .to_string();
            for side in side_files(&dir, &stem, &file) {
                let p = dir.join(&side);
                out.push((side, p));
            }
            // A .gltf's own buffers and images, where it names them beside or below it.
            if file.to_lowercase().ends_with(".gltf") {
                for uri in gltf_uris(&main) {
                    if out.iter().any(|(n, _)| *n == uri) {
                        continue;
                    }
                    let p = dir.join(&uri);
                    if p.is_file() {
                        out.push((uri, p));
                    }
                }
            }
        }
        Kind::ModelPack => {
            out.clear();
            walk(&dir, "", &mut out, 0)?;
        }
        _ => {}
    }
    let mut confidential = None;
    let folder = std::fs::canonicalize(&dir).map_err(|_| "outside")?;
    for (_, p) in &out {
        if confidential.is_none() {
            confidential = list.confidential(p);
        }
        let real = std::fs::canonicalize(p).map_err(|_| "unreadable")?;
        // The item's own folder, wherever it is: a link in it that leads out of it is refused.
        if !real.starts_with(&folder) {
            return Err("outside");
        }
    }
    if out.len() > MAX_FILES {
        return Err("too-many-files");
    }
    Ok((out, confidential))
}

/// A unit's model file as a pack's index names it: a plain path under the pack's folder.
fn unit_file(e: &serde_json::Value) -> Option<String> {
    let f = e.get("file")?.as_str()?;
    let ok = !f.is_empty()
        && f.len() <= 512
        && !f.contains(['\\', ':', '\0'])
        && Path::new(f).components().all(|c| matches!(c, Component::Normal(_)));
    ok.then(|| f.to_string())
}

/// The pack's own files that are no unit's model (`model-pack.json`, `hit-parts.json`): what every share of it takes.
fn pack_base(dir: &Path) -> Vec<String> {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out: Vec<String> = rd
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|n| {
            let l = n.to_lowercase();
            !n.starts_with('.') && !l.ends_with(".glb") && !l.ends_with(".gltf") && read_by_the_viewer(n)
        })
        .collect();
    out.sort();
    out
}

fn read_index(main: &Path) -> Result<serde_json::Value, &'static str> {
    let doc: serde_json::Value =
        serde_json::from_slice(&std::fs::read(main).map_err(|_| "unreadable")?).map_err(|_| "not-a-pack")?;
    if doc.get("format").and_then(|f| f.as_str()) != Some("3dheat-model-pack") || !doc.get("units").is_some_and(|u| u.is_object()) {
        return Err("not-a-pack");
    }
    Ok(doc)
}

/// A pack's bodies for the host to pick from: a model pack's units, a car file's cars, a figure pack's figures;
/// each with its id, its file's size, the names it is known by, and the bytes every share of the pack takes (its
/// index and other own files). Only for the host.
pub fn pack_listing(root: &Path, rel: &str) -> Result<serde_json::Value, &'static str> {
    let kind = classify(rel).map(|c| c.0).ok_or("not-a-pack")?;
    let main = inside(root, rel).ok_or("outside")?;
    if crate::pieces::one_file(kind) {
        return one_file_listing(&main, kind);
    }
    if kind != Kind::ModelPack {
        return Err("not-a-pack");
    }
    let dir = main.parent().ok_or("outside")?;
    let doc = read_index(&main)?;
    let base: u64 = pack_base(dir).iter().filter_map(|n| std::fs::metadata(dir.join(n)).ok()).map(|m| m.len()).sum();
    let mut units = Vec::new();
    let mut sizes: std::collections::HashMap<String, u64> = std::collections::HashMap::new();
    let str_of = |e: &serde_json::Value, k: &str| e.get(k).and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(str::to_string);
    let strings = |e: &serde_json::Value, k: &str| -> Vec<String> {
        e.get(k).and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).take(32).collect()).unwrap_or_default()
    };
    for (id, e) in doc["units"].as_object().into_iter().flatten() {
        let Some(file) = unit_file(e) else { continue };
        let size = match sizes.get(&file) {
            Some(s) => *s,
            None => {
                let s = std::fs::metadata(dir.join(&file)).ok().filter(|m| m.is_file()).map(|m| m.len());
                let Some(s) = s else { continue };
                sizes.insert(file.clone(), s);
                s
            }
        };
        let mut u = serde_json::json!({ "id": id.to_lowercase(), "file": file, "size": size });
        for k in ["name", "domain", "type", "kind"] {
            if let Some(v) = str_of(e, k) {
                u[k] = v.into();
            }
        }
        for k in ["names", "aliases"] {
            let v = strings(e, k);
            if !v.is_empty() {
                u[k] = v.into();
            }
        }
        units.push(u);
    }
    let game = doc.get("game").and_then(|g| g.as_str()).unwrap_or("").to_lowercase();
    let total = base + sizes.values().sum::<u64>();
    Ok(serde_json::json!({ "game": game, "base": base, "total": total, "files": sizes.len(), "units": units }))
}

fn one_file_listing(main: &Path, kind: Kind) -> Result<serde_json::Value, &'static str> {
    let pack = crate::pieces::bodies_of(main, kind)?;
    let base = pack.index.1.len() as u64;
    let mut seen = std::collections::HashSet::new();
    let units: Vec<serde_json::Value> = pack
        .bodies
        .iter()
        .filter(|b| seen.insert(b.id.clone()))
        .map(|b| {
            let mut u = serde_json::json!({ "id": b.id, "file": b.path, "size": b.size });
            if let Some(n) = &b.name {
                u["name"] = n.clone().into();
            }
            if !b.names.is_empty() {
                u["names"] = b.names.clone().into();
            }
            u
        })
        .collect();
    let total = std::fs::metadata(main).map_err(|_| "unreadable")?.len();
    Ok(serde_json::json!({ "game": pack.game.to_lowercase(), "base": base, "total": total, "files": units.len(), "units": units }))
}

/// The files a share of some of a pack's units takes: the pack's own files (its index, hit parts) and the model of
/// each unit named (by id, as the index has it; ids it has not are left out), each checked as `files_of` checks.
/// A pack that is one file (`pieces.rs`) has its named bodies written out into `pieces` (all of them without `units`).
/// Also the ids found, so the host knows what was shared.
pub fn files_of_units(
    list: &Blocklist,
    root: &Path,
    rel: &str,
    units: Option<&[String]>,
    pieces: &Path,
) -> Result<(Vec<(String, PathBuf)>, Option<&'static str>, Vec<String>), &'static str> {
    let kind = classify(rel).map(|c| c.0).ok_or("not-a-pack")?;
    let main = inside(root, rel).ok_or("outside")?;
    if crate::pieces::one_file(kind) {
        let (files, found) = crate::pieces::write_pieces(&main, kind, units, pieces)?;
        return Ok((files, list.confidential(&main), found));
    }
    let units = units.filter(|_| kind == Kind::ModelPack).ok_or("not-a-pack")?;
    let dir = main.parent().ok_or("outside")?.to_path_buf();
    let doc = read_index(&main)?;
    let by_id: std::collections::HashMap<String, &serde_json::Value> =
        doc["units"].as_object().into_iter().flatten().map(|(k, v)| (k.to_lowercase(), v)).collect();
    let mut out: Vec<(String, PathBuf)> = pack_base(&dir).into_iter().map(|n| (n.clone(), dir.join(n))).collect();
    let mut found = Vec::new();
    let folder = std::fs::canonicalize(&dir).map_err(|_| "outside")?;
    for id in units {
        let id = id.trim().to_lowercase();
        let Some(file) = by_id.get(&id).and_then(|e| unit_file(e)) else { continue };
        if found.contains(&id) {
            continue;
        }
        let p = dir.join(&file);
        let Ok(real) = std::fs::canonicalize(&p) else { continue };
        if !real.starts_with(&folder) || !real.is_file() {
            return Err("outside");
        }
        found.push(id);
        if !out.iter().any(|(n, _)| *n == file) {
            out.push((file, p));
        }
        if out.len() > MAX_FILES {
            return Err("too-many-files");
        }
    }
    let mut confidential = None;
    for (_, p) in &out {
        if confidential.is_none() {
            confidential = list.confidential(p);
        }
    }
    Ok((out, confidential, found))
}

/// Whether a file of a level or a pack is one the viewer reads: its own documents, models, tiles and pictures. An
/// extractor's report of its run, and whatever else lies in the folder, is not part of the item.
fn read_by_the_viewer(name: &str) -> bool {
    let l = name.to_lowercase();
    if [".report.json", ".log.json"].iter().any(|e| l.ends_with(e)) {
        return false;
    }
    let l = l.strip_suffix(".gz").filter(|s| s.ends_with(".json") || s.ends_with(".bin")).unwrap_or(&l);
    matches!(l.rsplit_once('.'), Some((_, "json" | "glb" | "gltf" | "bin" | "png" | "jpg" | "jpeg" | "webp" | "ktx2")))
}

/// The files beside a level that are its own: its layouts, its side file,
/// its map pictures, its tiled terrain (`<stem>.json`, `<stem>.layouts.json`,
/// `<stem>_map.png`, `<stem>.terrain.bin`, ...), sorted. A file that belongs to
/// another level of the same folder with a longer name (`dust_old.json`
/// beside `dust.glb` and `dust_old.glb`) is that level's, not this one's;
/// hidden files and other models are left out. A level's surface maps
/// (`<stem>.surfaces.glb`) are a side file of it, not a model of their own.
pub fn side_files(dir: &Path, stem: &str, main: &str) -> Vec<String> {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let names: Vec<String> = rd
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|n| !n.starts_with('.'))
        .collect();
    let is_model = |n: &str| {
        let l = n.to_lowercase();
        (l.ends_with(".glb") || l.ends_with(".gltf")) && !l.ends_with(".surfaces.glb")
    };
    let stem_of = |n: &str| n.rsplit_once('.').map(|(s, _)| s.to_string()).unwrap_or_else(|| n.to_string());
    // The level stems of this folder: what a side file may belong to.
    let stems: Vec<String> = names.iter().filter(|n| is_model(n)).map(|n| stem_of(n)).collect();
    let belongs = |n: &str, s: &str| n.len() > s.len() && n.starts_with(s) && matches!(n.as_bytes()[s.len()], b'.' | b'_');
    let mut out: Vec<String> = names
        .iter()
        .filter(|n| n.as_str() != main && !is_model(n) && belongs(n, stem) && read_by_the_viewer(n))
        // The longest level stem it matches is the level it belongs to.
        .filter(|n| !stems.iter().any(|o| o.len() > stem.len() && belongs(n, o)))
        .cloned()
        .collect();
    out.sort();
    out
}

/// The relative file names a .gltf names for its buffers and images (no data:
/// URIs, nothing up a folder, no absolute paths: only files beside or below it).
fn gltf_uris(p: &Path) -> Vec<String> {
    let Ok(text) = std::fs::read_to_string(p) else {
        return Vec::new();
    };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) else {
        return Vec::new();
    };
    let mut out: Vec<String> = Vec::new();
    for key in ["buffers", "images"] {
        for it in v.get(key).and_then(|x| x.as_array()).into_iter().flatten() {
            let Some(uri) = it.get("uri").and_then(|u| u.as_str()) else {
                continue;
            };
            if uri.len() > 512 || uri.contains(':') || uri.contains('\\') || uri.contains('%') || uri.contains('\0') {
                continue;
            }
            if Path::new(uri).components().all(|c| matches!(c, Component::Normal(_))) && !out.iter().any(|o| o == uri) {
                out.push(uri.to_string());
            }
        }
    }
    out
}

/// What sharing `rel` would send in all, bytes: a level with its side files, a
/// pack with its folder; the file alone for anything else.
pub fn total_size(root: &Path, rel: &str, kind: Kind, size: u64) -> u64 {
    let Some(main) = inside(root, rel) else {
        return size;
    };
    let (Some(dir), Some(file)) = (main.parent(), main.file_name()) else {
        return size;
    };
    match kind {
        Kind::Level | Kind::Course => {
            let file = file.to_string_lossy().to_string();
            let stem = file.rsplit_once('.').map(|(s, _)| s).unwrap_or(&file).to_string();
            size + side_files(dir, &stem, &file)
                .iter()
                .filter_map(|n| std::fs::metadata(dir.join(n)).ok())
                .map(|m| m.len())
                .sum::<u64>()
        }
        Kind::ModelPack => {
            let mut files = Vec::new();
            if walk(dir, "", &mut files, 0).is_err() {
                return size;
            }
            files.iter().filter_map(|(_, p)| std::fs::metadata(p).ok()).map(|m| m.len()).sum()
        }
        _ => size,
    }
}

fn walk(
    dir: &Path,
    prefix: &str,
    out: &mut Vec<(String, PathBuf)>,
    depth: usize,
) -> Result<(), &'static str> {
    if depth > 6 || out.len() > MAX_FILES {
        return Err("too-many-files");
    }
    let mut entries: Vec<_> = std::fs::read_dir(dir)
        .map_err(|_| "unreadable")?
        .flatten()
        .collect();
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        let name = e.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let p = e.path();
        let rel = if prefix.is_empty() {
            name.clone()
        } else {
            format!("{prefix}/{name}")
        };
        // What the folder's own listing says of it; only a link is asked where it leads.
        let Ok(ft) = e.file_type() else { continue };
        if ft.is_dir() || (ft.is_symlink() && p.is_dir()) {
            walk(&p, &rel, out, depth + 1)?;
        } else if read_by_the_viewer(&rel) && (ft.is_file() || p.is_file()) {
            out.push((rel, p));
        }
    }
    Ok(())
}

/// A file's SHA-256 and size.
pub fn hash_file(p: &Path) -> std::io::Result<(String, u64)> {
    use std::io::Read;
    let mut f = std::fs::File::open(p)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    let mut size = 0u64;
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        size += n as u64;
        h.update(&buf[..n]);
    }
    Ok((hex::encode(h.finalize()), size))
}

/// The catalogue's items under `root`, each with its verdict (confidential ones marked so);
/// what cannot be shared at all is only counted. `(items, blocked)`.
pub fn list(blocks: &Blocklist, root: &Path) -> (Vec<serde_json::Value>, usize) {
    let mut files = Vec::new();
    let _ = walk_list(root, "", &mut files, 0);
    let mut items = Vec::new();
    let mut blocked = 0usize;
    // Which folders lie outside the catalogue folder really: reached through a link.
    let real_root = std::fs::canonicalize(root).ok();
    let mut away: std::collections::HashMap<PathBuf, bool> = std::collections::HashMap::new();
    for (rel, size) in files {
        let (v, what) = verdict(blocks, root, &rel);
        let Some((kind, game, name)) = what else {
            continue;
        };
        if kind == Kind::Layouts {
            continue; // shared with its level
        }
        match v {
            Verdict::Blocked(_) => blocked += 1,
            _ => {
                let folder = root.join(&rel).parent().unwrap_or(root).to_path_buf();
                let linked = *away.entry(folder).or_insert_with_key(|d| {
                    std::fs::canonicalize(d).ok().zip(real_root.as_ref()).is_some_and(|(d, r)| !d.starts_with(r))
                });
                items.push(serde_json::json!({
                    "path": rel, "kind": kind, "game": game, "name": name, "size": size,
                    "total": total_size(root, &rel, kind, size),
                    "extracted": kind.extracted(),
                    "linked": linked,
                    "confidential": matches!(v, Verdict::Confidential(_)),
                }))
            }
        }
    }
    (items, blocked)
}

fn walk_list(
    dir: &Path,
    prefix: &str,
    out: &mut Vec<(String, u64)>,
    depth: usize,
) -> Result<(), ()> {
    if depth > 5 || out.len() > 50_000 {
        return Ok(());
    }
    let Ok(rd) = std::fs::read_dir(dir) else {
        return Ok(());
    };
    let mut entries: Vec<_> = rd.flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        let name = e.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let rel = if prefix.is_empty() {
            name.clone()
        } else {
            format!("{prefix}/{name}")
        };
        let Ok(ft) = e.file_type() else { continue };
        // A folder kept elsewhere and linked here is listed too, unless the link leads back above itself.
        let link = ft.is_symlink() && e.path().is_dir();
        if link {
            let up = std::fs::canonicalize(e.path()).ok().zip(std::fs::canonicalize(dir).ok());
            if !up.is_some_and(|(to, here)| !here.starts_with(to)) {
                continue;
            }
        }
        if ft.is_dir() || link {
            walk_list(&e.path(), &rel, out, depth + 1)?;
        } else if ft.is_file() && classify(&rel).is_some() {
            out.push((rel, e.metadata().map(|m| m.len()).unwrap_or(0)));
        }
    }
    Ok(())
}

/// How much of a file `may_be_a_match` looks at, bytes.
pub const HEAD: usize = 512;

/// Whether a file the host publishes can be one of a match, by its name and how it begins: a table or container the
/// viewer loads as data, a match document, or what the page makes itself (lists, laps, hits, a live match's rows).
/// Whatever a page asks for, nothing else goes on offer.
pub fn may_be_a_match(name: &str, head: &[u8]) -> bool {
    let n = name.to_ascii_lowercase();
    let first = head.strip_prefix(b"\xef\xbb\xbf").unwrap_or(head).iter().copied().find(|b| !b.is_ascii_whitespace());
    let json = matches!(first, Some(b'{' | b'['));
    let zip = head.starts_with(b"PK\x03\x04");
    let gz = head.starts_with(b"\x1f\x8b");
    let wide = head.starts_with(b"\xff\xfe") || head.starts_with(b"\xfe\xff");
    let text = !head.is_empty() && !zip && !gz && !head.starts_with(b"%PDF") && !head.starts_with(b"{\\rtf") && (wide || !head.contains(&0));
    if matches!(n.as_str(), "shared-data-list" | "shared-laps-list") {
        return json;
    }
    if matches!(n.as_str(), "shared-laps" | "vehicle-hits") || (n.starts_with("live-") && n.ends_with(".h3live")) {
        return true;
    }
    let ends = |of: &[&str]| of.iter().any(|e| n.ends_with(e));
    // What describes a level or a setup, not a match.
    if ends(&[".course.json", ".level.json", ".meta.json", ".summary.json", ".session.json", ".hints.json", ".layouts.json", ".terrain.json"]) {
        return false;
    }
    if ends(&[".3dheat", ".kmz"]) {
        zip
    } else if ends(&[".parquet", ".pq"]) {
        head.starts_with(b"PAR1")
    } else if ends(&[".json"]) {
        json
    } else if ends(&[".json.gz"]) {
        gz
    } else if ends(&[".gpx", ".kml"]) {
        text && first == Some(b'<')
    } else if ends(&[".fit"]) {
        head.get(8..12) == Some(b".FIT")
    } else if ends(&[".acmi"]) {
        text || zip
    } else {
        ends(&[".csv", ".tsv", ".txt", ".jsonl", ".nmea", ".nma", ".igc"]) && text
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    fn tree() -> PathBuf {
        let root = std::env::temp_dir().join(format!("heat3d-share-{}", crate::auth::token()));
        for (p, body) in [
            ("warthunder/alpha/alpha.glb", "glTF level"),
            ("warthunder/alpha/alpha.layouts.json", "{}"),
            ("warthunder/alpha/alpha.json", "{}"),
            ("warthunder/alpha/alpha.terrain.bin", "terrain"),
            ("warthunder/alpha/alpha_map.png", "png"),
            ("cs2/dust/dust.glb", "a"),
            ("cs2/dust/dust.layouts.json", "{}"),
            ("cs2/dust/dust_old.glb", "b"),
            ("cs2/dust/dust_old.layouts.json", "{}"),
            (
                "il2/moscow/moscow.gltf",
                r#"{"buffers":[{"uri":"geo.bin"},{"uri":"data:application/octet-stream;base64,AA=="}],"images":[{"uri":"tex/ground.png"},{"uri":"../../secret.png"},{"uri":"C:/x.png"}]}"#,
            ),
            ("il2/moscow/geo.bin", "bin"),
            ("il2/moscow/tex/ground.png", "png"),
            ("warthunder/ranges.json", "{}"),
            ("forza/courses/ring.glb", "course"),
            ("forza/forza.h3dcars", "cars"),
            ("model-packs/warthunder/model-pack.json", "{}"),
            ("model-packs/warthunder/units/t_80ud.glb", "unit"),
            ("figure-packs/local-pack/figures.json", "{}"),
            ("secret-game/beta/beta.glb", "confidential level"),
            ("marked/gamma/gamma.glb", "marked level"),
            ("marked/.3dheat-confidential", ""),
            ("games-not-for-release/delta/delta.glb", "unreleased"),
            ("Confidential-Maps/x/x.glb", "confidential maps"),
        ] {
            let f = root.join(p);
            std::fs::create_dir_all(f.parent().unwrap()).unwrap();
            std::fs::write(f, body).unwrap();
        }
        root
    }

    fn local(root: &Path) -> Blocklist {
        Blocklist::new(
            &[root.join("secret-game").to_string_lossy().to_string()],
            &["hushhush".into()],
        )
    }

    #[test]
    fn classify_by_place_and_name() {
        assert_eq!(
            classify("warthunder/alpha/alpha.glb").unwrap().0,
            Kind::Level
        );
        assert_eq!(classify("forza/courses/ring.glb").unwrap().0, Kind::Course);
        assert_eq!(
            classify("warthunder/alpha/alpha.layouts.json").unwrap().0,
            Kind::Layouts
        );
        assert_eq!(classify("warthunder/ranges.json").unwrap().0, Kind::Ranges);
        assert_eq!(classify("forza/forza.h3dcars").unwrap().0, Kind::Cars);
        assert_eq!(
            classify("model-packs/warthunder/model-pack.json")
                .unwrap()
                .0,
            Kind::ModelPack
        );
        assert!(classify("model-packs/warthunder/units/t_80ud.glb").is_none());
        assert_eq!(
            classify("figure-packs/local-pack/figures.json").unwrap().0,
            Kind::FigurePack
        );
        assert_eq!(classify("cs2/catalog.json").unwrap().0, Kind::Catalog);
        assert!(classify("warthunder/notes.txt").is_none());
        assert!(classify("warthunder/.hidden.glb").is_none());
    }

    #[test]
    fn a_levels_surface_maps_go_with_it_and_are_no_item_of_their_own() {
        assert!(classify("r6/r6_Clubhouse.surfaces.glb").is_none());
        assert_eq!(classify("r6/r6_Clubhouse.glb").unwrap().0, Kind::Level);
        let dir = std::env::temp_dir().join(format!("heat3d-share-surfaces-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for n in ["r6_Clubhouse.glb", "r6_Clubhouse.surfaces.glb", "r6_Clubhouse.json", "r6_Bank.glb"] {
            std::fs::write(dir.join(n), b"x").unwrap();
        }
        assert_eq!(side_files(&dir, "r6_Clubhouse", "r6_Clubhouse.glb"), ["r6_Clubhouse.json", "r6_Clubhouse.surfaces.glb"]);
        assert!(side_files(&dir, "r6_Bank", "r6_Bank.glb").is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn confidential_items_are_recognised_and_what_is_outside_is_never_shared() {
        let root = tree();
        let bl = local(&root);
        let v = |rel: &str| verdict(&bl, &root, rel).0;
        assert_eq!(v("warthunder/alpha/alpha.glb"), Verdict::Ok);
        assert_eq!(v("forza/courses/ring.glb"), Verdict::Ok);
        assert_eq!(v("warthunder/ranges.json"), Verdict::Ok);
        // Named in the local configuration.
        assert_eq!(
            v("secret-game/beta/beta.glb"),
            Verdict::Confidential("confidential-folder")
        );
        // Marked with the marker file, in a folder above.
        assert_eq!(
            v("marked/gamma/gamma.glb"),
            Verdict::Confidential("confidential-marker")
        );
        // Words that mark confidential or unreleased material.
        assert_eq!(
            v("games-not-for-release/delta/delta.glb"),
            Verdict::Confidential("confidential-name")
        );
        assert_eq!(
            v("Confidential-Maps/x/x.glb"),
            Verdict::Confidential("confidential-name")
        );
        // A word from the local configuration.
        let hush = root.join("hushhush-maps/e/e.glb");
        std::fs::create_dir_all(hush.parent().unwrap()).unwrap();
        std::fs::write(&hush, "x").unwrap();
        assert_eq!(
            v("hushhush-maps/e/e.glb"),
            Verdict::Confidential("confidential-name")
        );
        for pack in ["model-packs/warthunder/model-pack.json", "forza/forza.h3dcars", "figure-packs/local-pack/figures.json"] {
            assert_eq!(v(pack), Verdict::Ok);
        }
        // Not an item, not inside the root, or no such file.
        for bad in [
            "../x.glb",
            "warthunder/../../x.glb",
            "/etc/passwd",
            "C:/Windows/win.ini",
            "warthunder\\alpha\\alpha.glb",
            "",
            "warthunder/alpha/none.glb",
        ] {
            assert!(matches!(v(bad), Verdict::Blocked(_)), "{bad}");
        }
        assert_eq!(v("warthunder/alpha"), Verdict::Blocked("outside"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn only_files_of_a_match_can_be_published() {
        for (name, head) in [
            ("m.3dheat", &b"PK\x03\x04..."[..]),
            ("M.PARQUET", b"PAR1..."),
            ("m.match.json", b"\xef\xbb\xbf { \"format\": 1 }"),
            ("ocap.json", b"[1]"),
            ("ocap.json.gz", b"\x1f\x8b\x08"),
            ("m.csv", b"t,x,y\n0,1,2"),
            ("m.csv", b"\xff\xfet\0,\0"),
            ("m.txt", b"t;x;y"),
            ("m.acmi", b"FileType=text/acmi/tacview"),
            ("m.zip.acmi", b"PK\x03\x04"),
            ("m.gpx", b"<?xml"),
            ("m.fit", b"\x0e\x10\0\0\0\0\0\0.FIT"),
            ("shared-data-list", b"{\"format\":\"3dheat-share\"}"),
            ("shared-laps", b"\0\x01"),
            ("vehicle-hits", b"\0"),
            ("live-abc.h3live", b"\0"),
        ] {
            assert!(may_be_a_match(name, head), "{name}");
        }
        for (name, head) in [
            ("letter.pdf", &b"%PDF-1.7"[..]),
            ("letter.txt", b"%PDF-1.7"),
            ("letter.docx", b"PK\x03\x04"),
            ("letter.csv", b"PK\x03\x04"),
            ("photo.jpg", b"\xff\xd8\xff"),
            ("photo.json", b"\xff\xd8\xff"),
            ("m.parquet", b"%PDF-1.7"),
            ("m.3dheat", b"PAR1"),
            ("town.glb", b"glTF"),
            ("town.obj", b"v 0 0 0"),
            ("town.layouts.json", b"{}"),
            ("program.exe", b"MZ"),
            ("m.txt", b"MZ\x90\0\x03"),
            ("list.json", b""),
            ("m.csv", b""),
            ("data", b"PAR1"),
            ("", b"PAR1"),
        ] {
            assert!(!may_be_a_match(name, head), "{name}");
        }
    }

    #[test]
    fn an_item_is_the_files_the_viewer_reads_of_it() {
        let root = std::env::temp_dir().join(format!("heat3d-share-read-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let bl = local(&root);
        let (lv, pk) = (root.join("g/town"), root.join("model-packs/g"));
        std::fs::create_dir_all(&lv).unwrap();
        std::fs::create_dir_all(pk.join("units/mail")).unwrap();
        for n in ["town.glb", "town.json", "town_map.png", "town.terrain.bin", "town.surfaces.glb", "town.report.json", "town.log.txt", "town.pdf", "town_letter.docx", "town.zip", "notes.txt"] {
            std::fs::write(lv.join(n), b"x").unwrap();
        }
        std::fs::write(pk.join("model-pack.json"), r#"{"format":"3dheat-model-pack","game":"g","units":{"a":{"file":"units/a.glb"}}}"#).unwrap();
        for n in ["hit-parts.json", "texture-index.json.gz", "units/a.glb", "units/a.webp", "units/readme.txt", "units/mail/letter.pdf", "mail.txt", "old.zip"] {
            std::fs::write(pk.join(n), b"x").unwrap();
        }
        let names = |f: Vec<(String, PathBuf)>| f.into_iter().map(|(n, _)| n).collect::<Vec<_>>();
        assert_eq!(names(files_of(&bl, &root, "g/town/town.glb", Kind::Level).unwrap().0), ["town.glb", "town.json", "town.surfaces.glb", "town.terrain.bin", "town_map.png"]);
        assert_eq!(names(files_of(&bl, &root, "model-packs/g/model-pack.json", Kind::ModelPack).unwrap().0), ["hit-parts.json", "model-pack.json", "texture-index.json.gz", "units/a.glb", "units/a.webp"]);
        let some = files_of_units(&bl, &root, "model-packs/g/model-pack.json", Some(&["a".into()]), &root).unwrap().0;
        assert_eq!(names(some), ["hit-parts.json", "model-pack.json", "texture-index.json.gz", "units/a.glb"]);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_shared_item_takes_its_side_files_and_each_is_checked() {
        let root = tree();
        let bl = local(&root);
        let (f, conf) = files_of(&bl, &root, "warthunder/alpha/alpha.glb", Kind::Level).unwrap();
        assert_eq!(conf, None);
        let names: Vec<&str> = f.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, ["alpha.glb", "alpha.json", "alpha.layouts.json", "alpha.terrain.bin", "alpha_map.png"]);
        // Two levels in one folder: each takes its own side files only.
        let (f, _) = files_of(&bl, &root, "cs2/dust/dust.glb", Kind::Level).unwrap();
        let names: Vec<&str> = f.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, ["dust.glb", "dust.layouts.json"]);
        let (f, _) = files_of(&bl, &root, "cs2/dust/dust_old.glb", Kind::Level).unwrap();
        let names: Vec<&str> = f.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, ["dust_old.glb", "dust_old.layouts.json"]);
        // A .gltf takes the buffers and images it names, nothing outside its folder.
        let (f, _) = files_of(&bl, &root, "il2/moscow/moscow.gltf", Kind::Level).unwrap();
        let names: Vec<&str> = f.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, ["moscow.gltf", "geo.bin", "tex/ground.png"]);
        // What the host is told it would send: the level with its side files.
        assert_eq!(total_size(&root, "warthunder/alpha/alpha.glb", Kind::Level, 10), 10 + 2 + 2 + 7 + 3);
        let (pack, conf) = files_of(
            &bl,
            &root,
            "model-packs/warthunder/model-pack.json",
            Kind::ModelPack,
        )
        .unwrap();
        assert_eq!(conf, None);
        let names: Vec<&str> = pack.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, ["model-pack.json", "units/t_80ud.glb"]);
        // A file in a pack's folder that is marked confidential makes the whole pack confidential.
        std::fs::write(
            root.join("model-packs/warthunder/units/.3dheat-confidential"),
            "",
        )
        .unwrap();
        assert_eq!(
            files_of(
                &bl,
                &root,
                "model-packs/warthunder/model-pack.json",
                Kind::ModelPack
            )
            .unwrap()
            .1,
            Some("confidential-marker")
        );
        // Outside the root: never.
        assert_eq!(
            files_of(&bl, &root, "../x.glb", Kind::Level).unwrap_err(),
            "outside"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The user's own setup: packs and a game's levels kept on another disk, linked into the catalogue folder.
    #[test]
    fn a_linked_folder_is_shared_from_where_the_host_agreed_and_nothing_beside_it() {
        let root = tree();
        let bl = local(&root);
        let away = std::env::temp_dir().join(format!("heat3d-share-away-{}", crate::auth::token()));
        pack(&away.join("a"), "elsewhere");
        pack(&away.join("b"), "elsewhere");
        std::fs::create_dir_all(away.join("a/maps/harbour")).unwrap();
        std::fs::write(away.join("a/maps/harbour/harbour.glb"), "level").unwrap();
        std::fs::write(away.join("secret.txt"), "no").unwrap();
        let link = root.join("model-packs/elsewhere");
        link_dir(&away.join("a/model-packs/elsewhere"), &link);
        link_dir(&away.join("a/maps"), &root.join("sea"));
        link_dir(&root, &root.join("round/about"));
        let rel = "model-packs/elsewhere/model-pack.json";
        // Listed for the host, marked as linked; the link back to the folder itself is not walked.
        let (items, blocked) = list(&bl, &root);
        assert_eq!(blocked, 0);
        let of = |p: &str| items.iter().find(|i| i["path"] == p).unwrap_or_else(|| panic!("{p}"))["linked"].as_bool().unwrap();
        assert!(of(rel) && of("sea/harbour/harbour.glb") && !of("warthunder/alpha/alpha.glb"));
        assert!(!items.iter().any(|i| i["path"].as_str().unwrap().starts_with("round/")));
        // Agreed to: files of that folder, no others.
        let g = Grant::of(&root, rel).unwrap();
        let (f, _, _) = files_of_units(&bl, &root, rel, Some(&["alpha".into()]), &root).unwrap();
        assert!(f.len() == 3 && f.iter().all(|(_, p)| g.file(p).is_some()));
        assert!(g.file(&away.join("secret.txt")).is_none());
        assert!(g.file(&root.join("warthunder/alpha/alpha.glb")).is_none());
        for bad in ["model-packs/elsewhere/../../secret.txt", "model-packs/elsewhere/units/beta.glb", "../x/model-pack.json", "model-packs/none/model-pack.json", "C:/x/model-pack.json"] {
            assert!(Grant::of(&root, bad).is_err(), "{bad}");
        }
        // A link inside the pack that leads out of it: the whole pack is refused, and so is a unit behind it.
        link_dir(&away.join("b"), &away.join("a/model-packs/elsewhere/more"));
        assert_eq!(files_of(&bl, &root, rel, Kind::ModelPack).unwrap_err(), "outside");
        unlink_dir(&away.join("a/model-packs/elsewhere/more"));
        assert!(files_of(&bl, &root, rel, Kind::ModelPack).is_ok());
        // The link leads elsewhere now (also to a pack of the same name): no longer what the host agreed to.
        assert!(g.holds());
        unlink_dir(&link);
        assert!(!g.holds());
        link_dir(&away.join("b/model-packs/elsewhere"), &link);
        assert!(!g.holds() && g.file(&link.join("alpha.glb")).is_none());
        for l in ["model-packs/elsewhere", "sea", "round/about"] {
            unlink_dir(&root.join(l));
        }
        for d in [&root, &away] {
            let _ = std::fs::remove_dir_all(d);
        }
    }

    /// A folder link as people make them: a junction on Windows (no administrator rights), a symbolic link elsewhere.
    pub(crate) fn link_dir(to: &Path, at: &Path) {
        std::fs::create_dir_all(at.parent().unwrap()).unwrap();
        #[cfg(windows)]
        {
            // `/` in a path is an option to cmd.
            let w = |p: &Path| p.to_string_lossy().replace('/', "\\");
            assert!(std::process::Command::new("cmd").args(["/c", "mklink", "/J", &w(at), &w(to)]).output().unwrap().status.success());
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(to, at).unwrap();
    }

    pub(crate) fn unlink_dir(at: &Path) {
        #[cfg(windows)]
        std::fs::remove_dir(at).unwrap();
        #[cfg(unix)]
        std::fs::remove_file(at).unwrap();
    }

    /// A synthetic pack of `game` under `root`: two units in their own files, one alias sharing a file, hit parts.
    pub(crate) fn pack(root: &Path, game: &str) {
        let dir = root.join("model-packs").join(game);
        std::fs::create_dir_all(dir.join("units")).unwrap();
        let index = serde_json::json!({ "format": "3dheat-model-pack", "version": 1, "game": game, "units": {
            "Alpha": { "file": "alpha.glb", "name": "Alpha One", "aliases": ["a1"], "domain": "sea" },
            "beta": { "file": "units/beta.glb", "names": ["Beta Two"] },
            "beta_twin": { "file": "units/beta.glb" },
            "gone": { "file": "missing.glb" },
            "evil": { "file": "../../warthunder/alpha/alpha.glb" },
        }});
        std::fs::write(dir.join("model-pack.json"), index.to_string()).unwrap();
        std::fs::write(dir.join("hit-parts.json"), "{}").unwrap();
        std::fs::write(dir.join("alpha.glb"), vec![1u8; 100]).unwrap();
        std::fs::write(dir.join("units/beta.glb"), vec![2u8; 300]).unwrap();
        std::fs::write(dir.join("big.glb"), vec![3u8; 5000]).unwrap();
    }

    #[test]
    fn a_pack_shares_only_the_units_asked_for() {
        let root = tree();
        let bl = local(&root);
        for game in ["wows", "dcs", "arma3", "cs2", "dota"] {
            pack(&root, game);
            let rel = format!("model-packs/{game}/model-pack.json");
            // The listing: every unit whose file is there, with its size; never one outside the pack.
            let l = pack_listing(&root, &rel).unwrap();
            let ids: Vec<&str> = l["units"].as_array().unwrap().iter().map(|u| u["id"].as_str().unwrap()).collect();
            assert_eq!(ids, ["alpha", "beta", "beta_twin"], "{game}");
            assert_eq!(l["units"][0]["size"], 100);
            assert_eq!(l["units"][0]["aliases"][0], "a1");
            assert_eq!(l["game"], game);
            assert!(l["base"].as_u64().unwrap() > 2);
            assert_eq!(l["total"].as_u64().unwrap(), l["base"].as_u64().unwrap() + 400);
            // One unit: the index, the hit parts, its model; nothing else of the pack.
            let (f, conf, found) = files_of_units(&bl, &root, &rel, Some(&["ALPHA".into(), "nope".into()]), &root).unwrap();
            let names: Vec<&str> = f.iter().map(|(n, _)| n.as_str()).collect();
            assert_eq!(names, ["hit-parts.json", "model-pack.json", "alpha.glb"]);
            assert_eq!((conf, found), (None, vec!["alpha".to_string()]));
            // Two units of one file: the file once.
            let (f, _, found) = files_of_units(&bl, &root, &rel, Some(&["beta".into(), "beta_twin".into(), "evil".into()]), &root).unwrap();
            assert_eq!(f.len(), 3);
            assert_eq!(found, ["beta", "beta_twin"]);
        }
        // Not a pack: refused.
        assert!(files_of_units(&bl, &root, "warthunder/alpha/alpha.glb", Some(&["x".into()]), &root).is_err());
        assert!(pack_listing(&root, "../x/model-pack.json").is_err());
        // A marked folder inside the pack makes a share with its units confidential, one without them not.
        std::fs::write(root.join("model-packs/wows/units/.3dheat-confidential"), "").unwrap();
        assert_eq!(files_of_units(&bl, &root, "model-packs/wows/model-pack.json", Some(&["alpha".into()]), &root).unwrap().1, None);
        assert_eq!(
            files_of_units(&bl, &root, "model-packs/wows/model-pack.json", Some(&["beta".into()]), &root).unwrap().1,
            Some("confidential-marker")
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_list_marks_confidential_items() {
        let root = tree();
        let (items, blocked) = list(&local(&root), &root);
        let text = serde_json::to_string(&items).unwrap();
        assert_eq!(blocked, 0);
        for name in ["beta", "gamma", "delta", "x"] {
            let it = items
                .iter()
                .find(|i| i["name"] == name)
                .unwrap_or_else(|| panic!("{name} in {text}"));
            assert_eq!(it["confidential"], true, "{name}");
        }
        assert!(items
            .iter()
            .any(|i| i["name"] == "alpha" && i["confidential"] == false));
        assert!(text.contains("alpha") && !text.contains("alpha.layouts"));
        assert!(items
            .iter()
            .any(|i| i["kind"] == "model-pack" && i["extracted"] == true));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn paths_compare_without_case_or_prefixes() {
        assert_eq!(norm(Path::new(r"\\?\E:\Data\Levels\")), "e:/data/levels");
        assert_eq!(norm(Path::new(r"\\?\UNC\nas\Data\X")), "//nas/data/x");
        assert!(under("e:/data/levels/x", "e:/data/levels"));
        assert!(!under("e:/data/levels2/x", "e:/data/levels"));
        let bl = Blocklist::new(&[r"\\nas\Data\Secret".into()], &[]);
        assert!(under(
            &norm(Path::new(r"\\NAS\data\secret\a.csv")),
            &bl.roots[0]
        ));
    }
}

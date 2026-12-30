//! The first question, "Where should your library be?", and what follows from
//! it: what is there already, whether a folder will do, choosing it, and, only
//! when the user asks for it after seeing count and size, moving what the old
//! folders hold into it.
//!
//! Nothing is moved by choosing: the old folders stay as they are and stay in
//! the Library. What is moved never writes over a file, and what cannot be
//! moved stays where it is.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::settings::{Settings, LEVELS, MATCHES, ORIGINALS};
use crate::sys::{self, Disk};
use crate::{intake, normal_path, Library};

/// Less room than this and the user is told: levels and matches of a few games fill it.
const LITTLE: u64 = 50 << 30;

/// Folders inside `dir` that are not part of it: the library's own once it is chosen, and the other folders in use,
/// each of which is counted and moved by itself.
fn apart(lib: &Library, s: &Settings, dir: &Path) -> Vec<PathBuf> {
    let at = normal_path(dir);
    let mut v: Vec<PathBuf> = s.root.iter().flat_map(|r| [MATCHES, LEVELS, ORIGINALS].map(|d| r.join(d))).collect();
    v.extend([s.output_dir.clone(), lib.levels_dir(), s.library_dir.clone()]);
    v.extend(s.originals_dir.clone());
    v.extend(s.other.get("previous").and_then(|p| p["folders"].as_object()).into_iter().flatten().filter_map(|(_, p)| p.as_str().map(PathBuf::from)));
    v.iter().filter_map(|p| normal_path(p).strip_prefix(&at).ok().filter(|r| r.components().next().is_some()).map(|r| dir.join(r))).collect()
}

/// The user's files in one of the folders. The folder files were moved into (`<data>/library`, unless set) is also
/// the catalogue's own: there only the games' folders are the user's, never the database, the settings, the pictures.
fn files_in(lib: &Library, dir: &Path) -> impl Iterator<Item = walkdir::DirEntry> {
    let apart = apart(lib, &lib.settings(), dir);
    let games = (normal_path(dir) == normal_path(&lib.data_dir.join("library"))).then(|| intake::game_folders(&lib.data_dir));
    walkdir::WalkDir::new(dir)
        .into_iter()
        .filter_entry(move |e| {
            let ours = |g: &std::collections::BTreeMap<String, String>| e.file_type().is_dir() && g.contains_key(&*e.file_name().to_string_lossy());
            e.file_name() != ".staging" && !(e.file_type().is_dir() && apart.iter().any(|a| a == e.path())) && (e.depth() != 1 || games.as_ref().is_none_or(ours))
        })
        .flatten()
        .filter(|e| e.file_type().is_file())
}

/// Whether an old folder is the very one the library with this root uses for the same: nothing is to be moved.
fn new_place(root: &Path, key: &str, old: &Path) -> bool {
    let sub = match key {
        "outputDir" => MATCHES,
        "levelsDir" => LEVELS,
        _ => ORIGINALS,
    };
    normal_path(old) == normal_path(&root.join(sub))
}

/// Files and bytes in a folder, counted for at most `at_most`: a large one is "more than".
fn count(lib: &Library, dir: &Path, at_most: Duration) -> Value {
    let t = Instant::now();
    let (mut n, mut bytes, mut more) = (0u64, 0u64, false);
    for e in files_in(lib, dir) {
        n += 1;
        bytes += e.metadata().map(|m| m.len()).unwrap_or(0);
        if t.elapsed() > at_most {
            more = true;
            break;
        }
    }
    json!({ "files": n, "bytes": bytes, "more": more })
}

/// The folders in use before a root was chosen: (key, folder).
fn in_use(lib: &Library, s: &Settings) -> Vec<(&'static str, PathBuf)> {
    let mut v = vec![("outputDir", s.output_dir.clone()), ("levelsDir", lib.levels_dir()), ("libraryDir", s.library_dir.clone())];
    v.retain(|(_, p)| files_in(lib, p).next().is_some());
    v
}

/// Too little left to put a library on: little room, or a disk almost full.
fn nearly_full(free: u64, total: u64) -> bool {
    free < LITTLE || (free < 4 * LITTLE && free < total / 10)
}

fn on_a_full_disk(p: &Path) -> bool {
    sys::free_bytes(p).is_some_and(|f| nearly_full(f, sys::total_bytes(p).unwrap_or(0)))
}

/// A folder worth proposing, and whether it is there for its room: on the disk with the most room that is not the
/// system's, else in the user's documents.
fn propose(lib: &Library) -> (PathBuf, bool) {
    const NAME: &str = "3DHeat Library";
    #[cfg(windows)]
    {
        let best = (b'A'..=b'Z')
            .map(|l| PathBuf::from(format!("{}:\\", l as char)))
            .filter(|d| d.is_dir() && sys::disk(d) == Disk::Fixed && !sys::system_disk(d))
            .filter_map(|d| Some((sys::free_bytes(&d)?, d)))
            .filter(|(f, _)| *f >= LITTLE)
            .max_by_key(|(f, _)| *f);
        if let Some((_, d)) = best {
            return (d.join(NAME), true);
        }
    }
    let docs = heat3d_plugins::Env::current(Some(&lib.data_dir)).documents.or_else(|| lib.data_dir.parent().map(Path::to_path_buf)).unwrap_or_else(|| lib.data_dir.clone());
    (docs.join(NAME), false)
}

/// Whether the question is open, what is there, and what to propose.
pub fn status(lib: &Library) -> Result<Value> {
    let s = lib.settings();
    let mut here: Vec<Value> = Vec::new();
    for (k, p) in in_use(lib, &s) {
        let mut v = count(lib, &p, Duration::from_millis(1200));
        if v["files"] != 0 {
            v["what"] = json!(k);
            v["path"] = json!(p);
            v["free"] = json!(sys::free_bytes(&p));
            v["full"] = json!(on_a_full_disk(&p));
            here.push(v);
        }
    }
    let (folder, most_room) = propose(lib);
    // The folders in use fill their disk, and another one has room: the new folder is the better answer.
    let better = most_room && s.root.is_none() && !on_a_full_disk(&folder) && here.iter().any(|h| h["full"] == true);
    Ok(json!({
        "mostRoom": most_room && s.root.is_none(), "better": better,
        "done": s.setup_done, "root": s.root, "here": here, "propose": s.root.clone().unwrap_or(folder),
        "convert": s.replays.default.convert,
        // Set for the whole system: the tools run by themselves write there, whatever is chosen here.
        "envLevels": std::env::var_os("HEAT3D_LEVELS").filter(|v| !v.is_empty()).map(PathBuf::from),
        "old": s.other.get("previous"),
    }))
}

/// Whether a folder will do for the library. Nothing is made.
pub fn check(path: &str) -> Value {
    let p = PathBuf::from(path.trim().trim_matches('"'));
    let error = if path.trim().is_empty() || !p.is_absolute() {
        Some("notAbsolute")
    } else if p.is_file() {
        Some("isFile")
    } else if !p.ancestors().any(|a| a.is_dir()) {
        Some("notThere")
    } else if p.parent().is_none() {
        // The library is a folder on a disk, not the disk.
        Some("wholeDisk")
    } else if p.components().any(|c| matches!(c.as_os_str().to_string_lossy().to_lowercase().as_str(), "$recycle.bin" | "windows" | "steamapps" | "windowsapps")) {
        Some("notHere")
    } else {
        None
    };
    let free = sys::free_bytes(&p);
    let empty = std::fs::read_dir(&p).map(|mut d| d.next().is_none()).unwrap_or(true);
    json!({
        "path": p, "error": error, "exists": p.is_dir(), "empty": empty, "library": p.join(MATCHES).is_dir(), "free": free, "little": free.is_some_and(|f| f < LITTLE),
        "system": sys::system_disk(&p), "network": sys::disk(&p) == Disk::Network, "removable": sys::disk(&p) == Disk::Removable,
    })
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Choice {
    /// The library's one folder; none: the folders as they are.
    pub root: Option<String>,
    /// New replays of every game are converted (the default rule); none: left as it is.
    pub convert: Option<bool>,
}

/// The answer to the first question, and the later change of it.
pub fn choose(lib: &Library, c: &Choice) -> Result<Settings> {
    let mut patch = json!({ "setupDone": true });
    if let Some(r) = &c.root {
        let k = check(r);
        if let Some(e) = k["error"].as_str() {
            bail!("{e}");
        }
        let root = PathBuf::from(k["path"].as_str().unwrap_or_default());
        for d in [MATCHES, LEVELS, ORIGINALS] {
            std::fs::create_dir_all(root.join(d)).with_context(|| format!("creating {}", root.join(d).display()))?;
        }
        // Writing is tried, not asked: a share may let itself be read only.
        let probe = root.join(MATCHES).join(".3dheat-write-test");
        std::fs::write(&probe, b"3DHeat").context("notWritable")?;
        let _ = std::fs::remove_file(&probe);
        let root = normal_path(&root);
        let s = lib.settings();
        crate::settings::merge(&mut patch, &Settings::root_patch(&root, &intake::game_folders(&lib.data_dir)));
        if s.root.as_ref() != Some(&root) {
            // Where things were: `plan` counts what they hold.
            let old: serde_json::Map<String, Value> = in_use(lib, &s).into_iter().filter(|(k, p)| !new_place(&root, k, p)).map(|(k, p)| (k.to_owned(), json!(p))).collect();
            if !old.is_empty() {
                patch["previous"] = json!({ "folders": old, "byId": s.root.is_none() });
            }
        }
    }
    if let Some(v) = c.convert {
        crate::settings::merge(&mut patch, &json!({ "replays": { "default": { "convert": v } } }));
    }
    let s = lib.change_settings(&patch)?;
    if let Some(root) = &s.root {
        for d in [MATCHES, LEVELS, ORIGINALS] {
            lib.add_root(&root.join(d), true)?;
        }
        crate::db::kv_set(&*lib.writer()?, "root-followed", &root.to_string_lossy())?;
    }
    Ok(s)
}

/// A root the Watcher's window or a tool wrote into the settings, followed once: its folders are listed, and
/// what lies in the folders used until then is offered to be moved.
pub fn follow_root(lib: &Library) -> Result<()> {
    let s = lib.settings();
    let Some(root) = s.root.clone() else { return Ok(()) };
    if crate::db::kv_get(&*lib.writer()?, "root-followed").as_deref() == Some(&*root.to_string_lossy()) || !root.is_dir() {
        return Ok(());
    }
    // The folders nobody had to name: they are where the data is.
    let mut old = s.other.get("previous").cloned().unwrap_or(json!({ "byId": true }));
    for (k, d) in [("outputDir", "converted"), ("levelsDir", "levels"), ("libraryDir", "library")] {
        let p = lib.data_dir.join(d);
        let any = files_in(lib, &p).next().is_some();
        if any && old["folders"].get(k).is_none() && !new_place(&root, k, &p) {
            old["folders"][k] = json!(p);
        }
    }
    if old.get("folders").is_some() && s.other.get("previous") != Some(&old) {
        lib.change_settings(&json!({ "previous": old }))?;
    }
    for d in [MATCHES, LEVELS, ORIGINALS] {
        if root.join(d).is_dir() {
            lib.add_root(&root.join(d), true)?;
        }
    }
    crate::db::kv_set(&*lib.writer()?, "root-followed", &root.to_string_lossy())
}

/// One file of the old folders and its place in the library.
struct Step {
    from: PathBuf,
    to: PathBuf,
    bytes: u64,
}

fn steps(lib: &Library, s: &Settings) -> Vec<(String, Vec<Step>)> {
    let (Some(root), Some(old)) = (&s.root, s.other.get("previous")) else { return Vec::new() };
    let mut out = Vec::new();
    for (k, sub) in [("outputDir", MATCHES), ("levelsDir", LEVELS), ("libraryDir", ORIGINALS)] {
        let Some(from) = old["folders"][k].as_str().map(PathBuf::from) else { continue };
        let mut v = Vec::new();
        for e in files_in(lib, &from) {
            let Ok(rel) = e.path().strip_prefix(&from) else { continue };
            let mut parts = rel.components();
            let first = parts.next().map(|c| c.as_os_str().to_string_lossy().into_owned()).unwrap_or_default();
            // Folders by game id get the game's name; the levels keep the extractors' own folders, which the viewer sorts by.
            let to = match (k, old["byId"] == true && parts.clone().next().is_some()) {
                ("levelsDir", _) | (_, false) => rel.to_path_buf(),
                _ => Path::new(&s.game_folder(&first)).join(parts.as_path()),
            };
            v.push(Step { from: e.path().to_path_buf(), to: root.join(sub).join(to), bytes: e.metadata().map(|m| m.len()).unwrap_or(0) });
        }
        out.push((k.to_owned(), v));
    }
    out
}

/// What moving the old folders into the library would do: how many files, how large, into what, and whether there is room.
pub fn plan(lib: &Library) -> Result<Value> {
    let s = lib.settings();
    let Some(root) = s.root.clone() else { return Ok(json!({ "parts": [] })) };
    let mut parts = Vec::new();
    let mut need = 0u64;
    for (k, v) in steps(lib, &s) {
        let bytes: u64 = v.iter().map(|x| x.bytes).sum();
        let from = s.other["previous"]["folders"][&k].clone();
        // On the same disk a move takes no room.
        if from.as_str().is_some_and(|f| !sys::same_disk(Path::new(f), &root)) {
            need += bytes;
        }
        let examples: Vec<Value> = v.iter().step_by((v.len() / 3).max(1)).take(3).map(|x| json!({ "from": x.from, "to": x.to })).collect();
        parts.push(json!({ "what": k, "from": from, "files": v.len(), "bytes": bytes, "taken": v.iter().filter(|x| x.to.exists()).count(), "examples": examples }));
    }
    parts.retain(|p| p["files"] != 0);
    let free = sys::free_bytes(&root);
    Ok(json!({ "parts": parts, "need": need, "free": free, "fits": free.is_none_or(|f| f > need + (1 << 30)) }))
}

/// A move of the old folders, as it stands.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Moving {
    pub running: bool,
    pub done: u64,
    pub total: u64,
    pub bytes: u64,
    pub total_bytes: u64,
    /// Left where they are, with the reason: the first few, and how many in all.
    pub left: Vec<Value>,
    pub left_count: u64,
    pub error: Option<String>,
}

/// Moves `what` (`outputDir`, `levelsDir`, `libraryDir`) of the old folders into the library, in the background.
pub fn start_move(lib: &Arc<Library>, what: Vec<String>) -> Result<()> {
    let p = plan(lib)?;
    if p["fits"] == false {
        bail!("diskFull");
    }
    {
        let mut m = lib.moving.lock().unwrap();
        if m.0.running {
            return Ok(());
        }
        *m = (Moving { running: true, ..Default::default() }, Arc::new(AtomicBool::new(false)));
    }
    let l = lib.clone();
    std::thread::Builder::new().name("heat3d-library-move".into()).spawn(move || {
        let r = run_move(&l, &what);
        let mut m = l.moving.lock().unwrap();
        m.0.running = false;
        m.0.error = r.err().map(|e| format!("{e:#}"));
    })?;
    Ok(())
}

pub fn stop_move(lib: &Library) {
    lib.moving.lock().unwrap().1.store(true, Ordering::SeqCst);
}

fn run_move(lib: &Library, what: &[String]) -> Result<()> {
    let s = lib.settings();
    let all: Vec<(String, Vec<Step>)> = steps(lib, &s).into_iter().filter(|(k, _)| what.iter().any(|w| w == k)).collect();
    let stop = {
        let mut m = lib.moving.lock().unwrap();
        m.0.total = all.iter().map(|(_, v)| v.len() as u64).sum();
        m.0.total_bytes = all.iter().flat_map(|(_, v)| v).map(|x| x.bytes).sum();
        m.1.clone()
    };
    for (_, v) in &all {
        for x in v {
            if stop.load(Ordering::SeqCst) {
                return Ok(());
            }
            let r = move_one(lib, x);
            let mut m = lib.moving.lock().unwrap();
            m.0.done += 1;
            m.0.bytes += x.bytes;
            if let Err(e) = r {
                m.0.left_count += 1;
                if m.0.left.len() < 50 {
                    m.0.left.push(json!({ "path": x.from, "reason": format!("{e:#}") }));
                }
            }
        }
    }
    // Folders left empty go; one that still holds something is still "the old folder".
    let mut old = s.other["previous"].clone();
    for (k, v) in &all {
        let Some(d) = old["folders"][k].as_str().map(PathBuf::from) else { continue };
        let mut dirs: Vec<&Path> = v.iter().flat_map(|x| x.from.ancestors().skip(1).take_while(|a| a.starts_with(&d))).collect();
        dirs.sort_by_key(|a| std::cmp::Reverse(a.components().count()));
        dirs.dedup();
        for a in dirs {
            let _ = std::fs::remove_dir(a);
        }
        if files_in(lib, &d).next().is_none() {
            old["folders"].as_object_mut().map(|o| o.remove(k));
        }
    }
    let empty = old["folders"].as_object().is_none_or(|o| o.is_empty());
    let folders: Value = s.other["previous"]["folders"].as_object().into_iter().flatten().map(|(k, _)| (k.clone(), old["folders"].get(k).cloned().unwrap_or(Value::Null))).collect::<serde_json::Map<_, _>>().into();
    lib.change_settings(&json!({ "previous": if empty { Value::Null } else { json!({ "folders": folders }) } }))?;
    lib.queue_scan_all()?;
    Ok(())
}

fn move_one(lib: &Library, x: &Step) -> Result<()> {
    if sys::being_written(&x.from) {
        return Err(anyhow!("inUse"));
    }
    if x.to.exists() {
        return Err(anyhow!("taken"));
    }
    // As the catalogue spells it, asked while the file is still there.
    let from = normal_path(&x.from);
    sys::move_file(&x.from, &x.to)?;
    crate::db::follow(&*lib.writer()?, &from, &normal_path(&x.to))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_nearly_full_disk() {
        const GB: u64 = 1 << 30;
        assert!(nearly_full(56 * GB, 894 * GB), "6 % left of a mid-sized disk");
        assert!(nearly_full(30 * GB, 100 * GB), "too little for a library at all");
        assert!(!nearly_full(736 * GB, 3700 * GB) && !nearly_full(300 * GB, 8000 * GB) && !nearly_full(100 * GB, 500 * GB));
    }
}

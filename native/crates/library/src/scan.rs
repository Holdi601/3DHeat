//! Scanning: walks a folder, finds what the library keeps, and reads the new
//! and changed files' metadata on every core, writing in batches. A file whose
//! size and time are unchanged is not opened again; a file renamed or moved
//! keeps its item (found by its fingerprint); a file gone is marked missing
//! (its ratings, tags and notes are kept); a folder that cannot be
//! reached (an unplugged drive, the NAS asleep) is marked offline and nothing
//! under it changes.
//!
//! Matches the catalogue knows from before their mode and type were kept are asked for them once (`words`).
//!
//! Two passes: the fast one (names, sizes, headers, manifests, summaries,
//! thumbnails) shows the items at once; the deep one reads what needs the whole
//! file (an ACMI recording's tracks and length, full SHA-256 hashes) in the
//! background, a few files at a time.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

use anyhow::Result;
use rayon::prelude::*;
use rusqlite::params;
use serde::Serialize;
use serde_json::Value;

use crate::db::{self, now_ms, Scanned};
use crate::kinds::{classify, is_watcher_session, skip_dir, Class, Kind};
use crate::meta::{self, Meta};
use crate::thumb;
use crate::Library;

/// What the scanner is doing, for the status line.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub running: bool,
    pub phase: String,
    pub root: Option<String>,
    pub found: u64,
    pub changed: u64,
    pub done: u64,
    pub deep_left: u64,
    pub last: Option<Stats>,
}

/// One scan's numbers.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub root: String,
    pub files: u64,
    pub changed: u64,
    /// Files found again under another name or in another folder.
    pub moved: u64,
    pub missing: u64,
    pub errors: u64,
    pub walk_ms: u64,
    pub read_ms: u64,
    pub total_ms: u64,
    pub offline: bool,
}

/// A candidate: a file (or a Watcher session folder) the library keeps.
struct Found {
    path: PathBuf,
    /// The path as it is seen from the scanned folder; another one behind a link.
    shown: PathBuf,
    class: Class,
    size: u64,
    mtime: i64,
}

pub(crate) fn mtime_ms(md: &std::fs::Metadata) -> i64 {
    md.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// A path on the network (`\\server\share`): read with fewer threads, not hashed whole by default.
pub fn is_network(p: &Path) -> bool {
    let s = p.to_string_lossy();
    s.starts_with("\\\\") || s.starts_with("//")
}

/// Where a link to a folder leads (a junction, a symlink), spelled as the catalogue spells it.
enum Link {
    To(PathBuf),
    /// Its drive or its network share is not there now.
    Away(PathBuf),
    /// A link to a file, or to something deleted.
    No,
}

fn link_of(p: &Path) -> Link {
    if p.is_dir() {
        return Link::To(crate::normal_path(p));
    }
    match std::fs::read_link(p) {
        Ok(t) if t.is_absolute() && !t.ancestors().last().is_some_and(Path::exists) => Link::Away(crate::strip_verbatim(t)),
        _ => Link::No,
    }
}

/// Walks a folder for what the library keeps, also in the folders it links to: what is found there has its real path, so
/// it is one item however it is reached. A folder is walked once, a link into a folder walked anyway (a circle) or into
/// one of `others` (the library's other folders, which are scanned by themselves) not at all.
/// Gives also the links' targets that cannot be reached now.
fn walk(root: &Path, others: &[PathBuf], progress: &dyn Fn(u64)) -> (Vec<Found>, Vec<PathBuf>) {
    let (mut out, mut away) = (Vec::new(), Vec::new());
    let mut walked: Vec<PathBuf> = vec![crate::normal_path(root)];
    let mut next: Vec<(PathBuf, PathBuf)> = vec![(root.to_path_buf(), root.to_path_buf())];
    while let Some((real, shown)) = next.pop() {
        for (at, link) in walk_one(&real, &shown, others, &mut out, progress) {
            match link {
                Link::Away(t) => away.push(t),
                // Nor a folder that holds the scanned one: that leads round in a circle.
                Link::To(t) if !walked.iter().chain(others).any(|w| t.starts_with(w)) && !root.starts_with(&t) => {
                    walked.push(t.clone());
                    next.push((t, at));
                }
                _ => {}
            }
        }
    }
    // A link to a folder and one to a folder inside it: what both lead to counts once.
    let mut once = std::collections::HashSet::new();
    out.retain(|f| once.insert(f.path.clone()));
    (out, away)
}

/// One folder without what it links to; gives its links, by the path they are seen at.
fn walk_one(real: &Path, shown: &Path, others: &[PathBuf], out: &mut Vec<Found>, progress: &dyn Fn(u64)) -> Vec<(PathBuf, Link)> {
    let mut links = Vec::new();
    // Behind a link the walk starts at the linked folder: it may be a pack itself.
    let linked = real != shown;
    let mut it = walkdir::WalkDir::new(real).follow_links(false).into_iter();
    loop {
        let e = match it.next() {
            None => break,
            Some(Err(_)) => continue,
            Some(Ok(e)) => e,
        };
        let at = e.path().strip_prefix(real).ok().filter(|r| !r.as_os_str().is_empty()).map_or_else(|| shown.to_path_buf(), |r| shown.join(r));
        if e.path_is_symlink() && e.depth() > 0 {
            if !skip_dir(&e.file_name().to_string_lossy()) {
                links.push((at.clone(), link_of(e.path())));
            }
            if !e.path().is_file() {
                continue;
            }
        }
        if e.file_type().is_dir() {
            if linked && others.iter().any(|o| o == e.path()) {
                it.skip_current_dir();
                continue;
            }
            let inside = e.depth() > 0 || linked;
            if e.depth() > 0 && skip_dir(&e.file_name().to_string_lossy()) {
                it.skip_current_dir();
                continue;
            }
            // A model or figure pack: the folder is one item.
            let parent = at.parent().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().to_ascii_lowercase());
            if inside && matches!(parent.as_deref(), Some("model-packs") | Some("figure-packs")) {
                let (mut size, mut mtime) = (0u64, 0i64);
                for f in std::fs::read_dir(e.path()).into_iter().flatten().flatten() {
                    if let Ok(m) = f.metadata() {
                        size += m.len();
                        mtime = mtime.max(mtime_ms(&m));
                    }
                }
                let format = if parent.as_deref() == Some("model-packs") { "model-pack" } else { "figure-pack" };
                out.push(Found { path: e.path().to_path_buf(), shown: at, class: Class { kind: Kind::Models, format, game: None }, size, mtime });
                it.skip_current_dir();
                continue;
            }
            if is_watcher_session(e.path()) {
                let size = ["heat.parquet", "events.jsonl", "meta.json"].iter().filter_map(|f| std::fs::metadata(e.path().join(f)).ok()).map(|m| m.len()).sum();
                let mtime = std::fs::metadata(e.path().join("meta.json")).map(|m| mtime_ms(&m)).unwrap_or(0);
                out.push(Found { path: e.path().to_path_buf(), shown: at, class: Class { kind: Kind::Session, format: "watcher", game: None }, size, mtime });
                it.skip_current_dir();
            }
            continue;
        }
        let Some(class) = classify(e.path()) else { continue };
        // Of the file, not of a link to it.
        let Ok(md) = std::fs::metadata(e.path()) else { continue };
        out.push(Found { path: e.path().to_path_buf(), shown: at, class, size: md.len(), mtime: mtime_ms(&md) });
        if out.len() % 2048 == 0 {
            progress(out.len() as u64);
        }
    }
    links
}

/// The levels index (`.3dheat-index.json`) of a levels folder: relative path to (bytes, sha256, extractor, game build).
fn level_index(root: &Path) -> HashMap<String, (u64, String, Option<String>, Option<String>)> {
    let mut out = HashMap::new();
    let Ok(b) = std::fs::read(root.join(".3dheat-index.json")) else { return out };
    let Ok(Value::Object(o)) = serde_json::from_slice::<Value>(&b) else { return out };
    for (k, v) in o {
        let (Some(bytes), Some(sha)) = (v.get("bytes").and_then(Value::as_u64), v.get("sha256").and_then(Value::as_str)) else { continue };
        out.insert(k.replace('\\', "/"), (bytes, sha.to_owned(), v.get("extractor").and_then(Value::as_str).map(str::to_owned), v.get("gameBuild").and_then(Value::as_str).map(str::to_owned)));
    }
    out
}

/// The levels the catalogue knows with pictures: (game, map) -> pictures.
pub fn level_pictures(lib: &Library) -> HashMap<(String, String), Vec<(String, [f32; 4])>> {
    let mut out = HashMap::new();
    let Ok(c) = lib.reader() else { return out };
    let Ok(mut st) = c.prepare("SELECT game, map, extra FROM items WHERE kind = 'level' AND missing = 0 AND extra LIKE '%\"pictures\"%'") else { return out };
    let rows = st.query_map([], |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?)));
    for (g, m, e) in rows.into_iter().flatten().flatten() {
        let (Some(g), Some(m), Some(e)) = (g, m, e) else { continue };
        let Ok(v) = serde_json::from_str::<Value>(&e) else { continue };
        let pics: Vec<(String, [f32; 4])> = v["pictures"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|p| {
                let r = p["rect"].as_array()?;
                Some((p["file"].as_str()?.to_owned(), [r.first()?.as_f64()? as f32, r.get(1)?.as_f64()? as f32, r.get(2)?.as_f64()? as f32, r.get(3)?.as_f64()? as f32]))
            })
            .collect();
        // Several levels of one map (a DCS theatre's regions): all their pictures, the best is picked per item.
        out.entry((g, m.to_ascii_lowercase())).or_insert_with(Vec::new).extend(pics);
    }
    out
}

/// The picture whose world rect holds most of the heat, the smallest of those that hold 80 %.
pub fn pick_picture<'a>(pics: &'a [(String, [f32; 4])], pts: &[[f32; 3]]) -> Option<&'a (String, [f32; 4])> {
    let total: f32 = pts.iter().map(|p| p[2]).sum();
    if total <= 0.0 {
        return None;
    }
    let share = |r: &[f32; 4]| pts.iter().filter(|p| p[0] >= r[0] && p[0] <= r[2] && p[1] >= r[1] && p[1] <= r[3]).map(|p| p[2]).sum::<f32>() / total;
    pics.iter().filter(|(_, r)| share(r) >= 0.8).min_by(|a, b| ((a.1[2] - a.1[0]) * (a.1[3] - a.1[1])).total_cmp(&((b.1[2] - b.1[0]) * (b.1[3] - b.1[1]))))
}

/// The thumbnail of an item from its metadata.
pub fn thumbnail(m: &Meta, pictures: &HashMap<(String, String), Vec<(String, [f32; 4])>>) -> Option<Vec<u8>> {
    if !m.points.is_empty() {
        let pic = match (&m.game, &m.map) {
            (Some(g), Some(mp)) => pictures.get(&(g.clone(), mp.to_ascii_lowercase())).and_then(|p| pick_picture(p, &m.points)),
            _ => None,
        };
        return thumb::render(&m.points, pic.map(|(f, r)| (Path::new(f.as_str()), *r)));
    }
    m.underlay.as_ref().and_then(|(f, _)| thumb::render(&[], Some((Path::new(f), [0.0; 4]))))
}

/// Reads one candidate's fast metadata, fingerprint and thumbnail.
fn read_one(f: &Found, root_id: Option<i64>, levels: &HashMap<String, (u64, String, Option<String>, Option<String>)>, levels_root: &Path, pictures: &HashMap<(String, String), Vec<(String, [f32; 4])>>) -> Scanned {
    let (mut meta, error) = match meta::read_fast(&f.path, &f.class) {
        Ok(m) => (m, None),
        Err(e) => {
            let mut m = Meta::default();
            m.title = Some(meta::display_stem(&f.path));
            m.game = f.class.game.map(str::to_owned).or_else(|| crate::kinds::game_from_path(&f.path).map(str::to_owned));
            m.started = meta::date_from_name(&f.path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default());
            (m, Some(format!("{e:#}")))
        }
    };
    let mut sha = None;
    if f.class.kind == Kind::Level || f.class.kind == Kind::Models {
        if let Ok(rel) = f.shown.strip_prefix(levels_root).or_else(|_| f.path.strip_prefix(levels_root)) {
            if let Some((bytes, s, ex, build)) = levels.get(&rel.to_string_lossy().replace('\\', "/")) {
                if *bytes == f.size {
                    sha = Some(s.clone());
                    if meta.converter.is_none() {
                        meta.converter = ex.clone();
                    }
                    meta.game_version = build.clone();
                }
            }
        }
    }
    let qhash = if f.path.is_dir() { meta::folder_hash(&f.path).ok() } else { meta::quick_hash(&f.path, f.size).ok() };
    let thumb = meta::guarded(|| Ok(thumbnail(&meta, pictures))).ok().flatten();
    // The points are in the thumbnail now; the catalogue does not keep them.
    meta.points = Vec::new();
    Scanned {
        path: f.path.to_string_lossy().into_owned(),
        root: root_id,
        kind: f.class.kind.as_str(),
        format: f.class.format,
        name: f.path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        size: f.size as i64,
        mtime: f.mtime,
        qhash,
        sha256: sha,
        meta,
        thumb,
        error,
    }
}

/// Whether an item's file is no longer where it was. A folder that cannot be reached (an unplugged drive, the NAS
/// asleep) says nothing about its files.
fn is_gone(roots: &HashMap<i64, PathBuf>, root: Option<i64>, path: &str) -> bool {
    let p = Path::new(path);
    // Behind a link the file lies on another drive than its folder.
    let drive = p.ancestors().last().is_some_and(|d| d.as_os_str().is_empty() || d.exists());
    let reachable = drive && match root.and_then(|r| roots.get(&r)) {
        Some(r) => r.is_dir(),
        None => p.ancestors().last().is_some_and(Path::exists),
    };
    reachable && matches!(p.try_exists(), Ok(false))
}

/// What was read is written only while its file is still there, looked up with the catalogue's writer held: a scan works
/// on what it saw when it walked. A file renamed since then would come back under its old name as a second item, without
/// the user's rating, and take the first one's place once the file is renamed back.
/// Gives what is still there, and the paths that are not.
fn still_there(batch: Vec<Scanned>) -> (Vec<Scanned>, Vec<String>) {
    let (there, left): (Vec<Scanned>, Vec<Scanned>) = batch.into_iter().partition(|s| Path::new(&s.path).exists());
    (there, left.into_iter().map(|s| s.path).collect())
}

fn root_paths(lib: &Library) -> Result<HashMap<i64, PathBuf>> {
    let c = lib.reader()?;
    let mut st = c.prepare("SELECT id, path FROM roots")?;
    let v = st.query_map([], |r| Ok((r.get(0)?, PathBuf::from(r.get::<_, String>(1)?))))?.collect::<rusqlite::Result<_>>()?;
    Ok(v)
}

/// Scans one root: new and changed files read, gone ones marked missing.
pub fn scan_root(lib: &Library, root_id: i64, root: &Path) -> Result<Stats> {
    let t0 = Instant::now();
    let began = db::stamp();
    let mut stats = Stats { root: root.to_string_lossy().into_owned(), ..Default::default() };
    lib.set_progress(|p| {
        p.running = true;
        p.phase = "walk".into();
        p.root = Some(stats.root.clone());
        p.found = 0;
        p.changed = 0;
        p.done = 0;
    });
    if std::fs::metadata(root).map(|m| !m.is_dir()).unwrap_or(true) {
        lib.writer()?.execute("UPDATE roots SET online = 0 WHERE id = ?1", params![root_id])?;
        stats.offline = true;
        return Ok(stats);
    }
    let others: Vec<PathBuf> = root_paths(lib)?.into_iter().filter(|(id, _)| *id != root_id).map(|(_, p)| p).collect();
    let (found, away) = walk(root, &others, &|n| lib.set_progress(|p| p.found = n));
    #[cfg(test)]
    tests::after_walk();
    stats.files = found.len() as u64;
    stats.walk_ms = t0.elapsed().as_millis() as u64;
    // What the catalogue has under this root: path -> (id, size, mtime, missing, has a fingerprint).
    let known: HashMap<String, (i64, i64, i64, bool, bool)> = {
        let c = lib.reader()?;
        let mut st = c.prepare("SELECT path, id, size, mtime, missing, qhash IS NOT NULL FROM items WHERE root = ?1")?;
        let rows = st.query_map(params![root_id], |r| Ok((r.get::<_, String>(0)?, (r.get(1)?, r.get(2)?, r.get(3)?, r.get::<_, i64>(4)? != 0, r.get(5)?))))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let mut seen = std::collections::HashSet::with_capacity(found.len());
    let mut changed: Vec<&Found> = Vec::new();
    for f in &found {
        let key = f.path.to_string_lossy().into_owned();
        match known.get(&key) {
            // A folder kept as one item had no fingerprint before: read once more, or it loses its rating when renamed.
            Some((_, size, mtime, missing, print)) if *size == f.size as i64 && *mtime == f.mtime && !missing && (*print || !matches!(f.class.kind, Kind::Models | Kind::Session)) => {}
            _ => changed.push(f),
        }
        seen.insert(key);
    }
    // Levels first: the matches' thumbnails draw on their pictures.
    changed.sort_by_key(|f| if f.class.kind == Kind::Level { 0 } else { 1 });
    stats.changed = changed.len() as u64;
    lib.set_progress(|p| {
        p.phase = "read".into();
        p.found = found.len() as u64;
        p.changed = changed.len() as u64;
    });
    let t1 = Instant::now();
    let levels_root = crate::normal_path(&lib.levels_dir());
    let levels = level_index(&levels_root);
    let pool = rayon::ThreadPoolBuilder::new()
        // A network share: a few files at a time, so the NAS keeps serving everyone else.
        .num_threads(if is_network(root) { 4 } else { std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).min(16) })
        .build()?;
    let done = AtomicU64::new(0);
    let errors = AtomicU64::new(0);
    let roots = root_paths(lib)?;
    let mut moved = std::collections::HashSet::new();
    let (lv, rest): (Vec<&Found>, Vec<&Found>) = changed.iter().partition(|f| f.class.kind == Kind::Level);
    for part in [lv, rest] {
        let pictures = level_pictures(lib);
        for chunk in part.chunks(512) {
            let batch: Vec<Scanned> = pool.install(|| chunk.par_iter().map(|f| read_one(f, Some(root_id), &levels, &levels_root, &pictures)).collect());
            // What turned out not to be kept (a text file with no positions) is left out, as if not found.
            let (batch, skipped): (Vec<Scanned>, Vec<Scanned>) = batch.into_iter().partition(|s| !s.meta.skip);
            for s in &skipped {
                seen.remove(&s.path);
            }
            stats.files -= skipped.len() as u64;
            errors.fetch_add(batch.iter().filter(|s| s.error.is_some()).count() as u64, Ordering::Relaxed);
            #[cfg(test)]
            tests::before_write();
            {
                let mut c = lib.writer()?;
                let (batch, left) = still_there(batch);
                for p in &left {
                    stats.files -= 1;
                    if is_gone(&roots, Some(root_id), p) {
                        seen.remove(p);
                    }
                }
                // Where names have no case, a file whose name only changed its case is still "there" under the old one.
                let respelled = |p: &str, new: &str| !seen.contains(p) && p.to_lowercase() == new.to_lowercase();
                moved.extend(db::follow_moved(&mut c, &batch, &|r, p, new| respelled(p, new) || is_gone(&roots, r, p))?);
                db::upsert(&mut c, &batch)?;
            }
            let n = done.fetch_add(chunk.len() as u64, Ordering::Relaxed) + chunk.len() as u64;
            lib.set_progress(|p| p.done = n);
        }
    }
    words(lib, root_id, &found, &pool)?;
    stats.read_ms = t1.elapsed().as_millis() as u64;
    stats.errors = errors.load(Ordering::Relaxed);
    // Gone: missing now (kept, with everything the user set).
    let gone: Vec<(i64, &String)> = known.iter().filter(|(p, v)| !v.3 && !seen.contains(*p) && !moved.contains(&v.0) && !away.iter().any(|a| Path::new(p).starts_with(a))).map(|(p, v)| (v.0, p)).collect();
    stats.moved = moved.len() as u64;
    {
        let mut c = lib.writer()?;
        let tx = c.transaction()?;
        for (id, path) in &gone {
            // Not what was added or followed to another name since this scan began: it has not seen that.
            stats.missing += tx.execute("UPDATE items SET missing = 1 WHERE id = ?1 AND path = ?2 AND scanned <= ?3", params![id, path, began])? as u64;
        }
        tx.execute(
            "UPDATE roots SET online = 1, last_scan = ?1, scan_ms = ?2, files = ?3 WHERE id = ?4",
            params![now_ms(), t0.elapsed().as_millis() as i64, found.len() as i64, root_id],
        )?;
        tx.commit()?;
    }
    lib.relink()?;
    stats.total_ms = t0.elapsed().as_millis() as u64;
    Ok(stats)
}

/// The mode and type of matches read before those were kept, or by older words (`naming::VERSION`): only the head of each
/// file is read again, and nothing else of the item changes.
fn words(lib: &Library, root_id: i64, found: &[Found], pool: &rayon::ThreadPool) -> Result<()> {
    let ask: HashMap<String, i64> = {
        let c = lib.reader()?;
        let mut st = c.prepare("SELECT path, id FROM items WHERE root = ?1 AND missing = 0 AND typed < ?2 AND error IS NULL AND kind IN ('match', 'recording', 'replay')")?;
        let v = st.query_map(params![root_id, crate::naming::VERSION], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
        v
    };
    if ask.is_empty() {
        return Ok(());
    }
    let ask: Vec<(&Found, i64)> = found.iter().filter_map(|f| Some((f, *ask.get(&*f.path.to_string_lossy())?))).collect();
    lib.set_progress(|p| {
        p.changed = ask.len() as u64;
        p.done = 0;
    });
    for chunk in ask.chunks(512) {
        // A file that cannot be read now keeps what is known of it.
        let new: Vec<_> = pool.install(|| chunk.par_iter().filter_map(|(f, id)| meta::read_fast(&f.path, &f.class).ok().map(|m| db::Words { id: *id, mode: m.mode, kind: m.match_type, own: m.own, sides: m.sides, map_name: m.map_name, no_result: m.extra.get("noResult").and_then(|v| v.as_str()).map(str::to_owned) })).collect());
        db::set_words(&mut *lib.writer()?, &new)?;
        lib.set_progress(|p| p.done += chunk.len() as u64);
    }
    Ok(())
}

/// Adds or refreshes single files (a converter's outputs) under their root, or none.
pub fn add_files(lib: &Library, paths: &[PathBuf]) -> Result<Vec<i64>> {
    let roots: Vec<(i64, String)> = {
        let c = lib.reader()?;
        let mut st = c.prepare("SELECT id, path FROM roots")?;
        let v = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
        v
    };
    let levels_root = crate::normal_path(&lib.levels_dir());
    let levels = level_index(&levels_root);
    let pictures = level_pictures(lib);
    let mut batch = Vec::new();
    for p in paths {
        // Spelled as a scan of its folder spells it, or the same file becomes a second item.
        let p = &crate::normal_path(p);
        let Some(class) = classify(p) else { continue };
        let Ok(md) = std::fs::metadata(p) else { continue };
        let root = roots.iter().filter(|(_, r)| p.starts_with(r)).max_by_key(|(_, r)| r.len()).map(|(id, _)| *id);
        batch.push(read_one(&Found { path: p.clone(), shown: p.clone(), class, size: md.len(), mtime: mtime_ms(&md) }, root, &levels, &levels_root, &pictures));
    }
    let known = root_paths(lib)?;
    let mut c = lib.writer()?;
    let (batch, _) = still_there(batch);
    db::follow_moved(&mut c, &batch, &|r, p, _| is_gone(&known, r, p))?;
    db::upsert(&mut c, &batch)
}

/// One round of the deep pass: up to `n` items read whole. Returns how many were done.
pub fn deep_round(lib: &Library, n: usize) -> Result<usize> {
    let hash_network = lib.settings().hash_network;
    let todo: Vec<(i64, String, String, String, i64, Option<String>)> = {
        let c = lib.reader()?;
        let mut st = c.prepare(
            "SELECT id, path, kind, format, size, sha256 FROM items WHERE missing = 0 AND kind NOT IN ('session', 'models') AND deep = 0 AND (
                format = 'acmi' OR (format = 'parquet' AND has_thumb = 0) OR sha256 IS NULL) ORDER BY id LIMIT ?1",
        )?;
        let v = st.query_map(params![n as i64], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))?.collect::<rusqlite::Result<_>>()?;
        v
    };
    if todo.is_empty() {
        return Ok(0);
    }
    let pictures = level_pictures(lib);
    let results: Vec<(i64, Option<Meta>, Option<String>, Option<Vec<u8>>)> = todo
        .par_iter()
        .with_max_len(1)
        .map(|(id, path, kind, format, _size, sha)| {
            let p = Path::new(path);
            let class = Class { kind: Kind::parse(kind).unwrap_or(Kind::Match), format: crate::kinds::classify(p).map(|c| c.format).unwrap_or("other"), game: None };
            let _ = format;
            let deep = meta::read_deep(p, &class).ok().flatten();
            let thumb = deep.as_ref().and_then(|m| meta::guarded(|| Ok(thumbnail(m, &pictures))).ok().flatten());
            let sha = if sha.is_none() && (hash_network || !is_network(p)) { meta::full_hash(p).ok() } else { sha.clone() };
            (*id, deep, sha, thumb)
        })
        .collect();
    let mut c = lib.writer()?;
    let tx = c.transaction()?;
    for (id, deep, sha, thumb) in &results {
        if let Some(m) = deep {
            tx.execute(
                "UPDATE items SET duration = coalesce(?1, duration), players = coalesce(?2, players), map = coalesce(map, ?3), teams = coalesce(?4, teams), game = coalesce(game, ?5),
                   extra = json_patch(coalesce(extra, '{}'), ?7) WHERE id = ?6",
                params![m.duration, m.players, m.map, (!m.teams.is_empty()).then(|| serde_json::to_string(&m.teams).unwrap()), m.game, id, if m.extra.is_object() { m.extra.to_string() } else { "{}".into() }],
            )?;
            tx.execute("DELETE FROM players WHERE item = ?1", params![id])?;
            for name in &m.player_names {
                tx.execute("INSERT OR IGNORE INTO players(item, name) VALUES (?1, ?2)", params![id, name])?;
            }
            if let Some(png) = thumb {
                tx.execute("INSERT INTO thumbs(item, png) VALUES (?1, ?2) ON CONFLICT(item) DO UPDATE SET png = excluded.png", params![id, png])?;
                tx.execute("UPDATE items SET has_thumb = 1 WHERE id = ?1", params![id])?;
            }
        }
        tx.execute("UPDATE items SET deep = 1, sha256 = coalesce(?1, sha256) WHERE id = ?2", params![sha, id])?;
    }
    let ids: Vec<i64> = results.iter().map(|r| r.0).collect();
    db::reindex(&tx, &ids)?;
    tx.commit()?;
    Ok(results.len())
}

/// How many items the deep pass still has to read.
pub fn deep_left(lib: &Library) -> u64 {
    lib.reader()
        .ok()
        .and_then(|c| c.query_row("SELECT count(*) FROM items WHERE missing = 0 AND kind NOT IN ('session', 'models') AND deep = 0 AND (format = 'acmi' OR (format = 'parquet' AND has_thumb = 0) OR sha256 IS NULL)", [], |r| r.get::<_, i64>(0)).ok())
        .unwrap_or(0) as u64
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{normal_path, testkit};
    use std::cell::RefCell;

    thread_local! {
        /// Run once by the next scan on this thread, after it read the files and before it writes what it read.
        static MEANWHILE: RefCell<Option<Box<dyn FnOnce()>>> = const { RefCell::new(None) };
    }
    pub fn before_write() {
        if let Some(f) = MEANWHILE.with(|m| m.borrow_mut().take()) {
            f();
        }
    }

    thread_local! {
        /// Run once by the next scan on this thread, after it walked the folder and before it looks up what it knows there.
        static WALKED: RefCell<Option<Box<dyn FnOnce()>>> = const { RefCell::new(None) };
    }
    pub fn after_walk() {
        if let Some(f) = WALKED.with(|m| m.borrow_mut().take()) {
            f();
        }
    }

    fn missing_of(lib: &Library, id: i64) -> (String, bool) {
        lib.reader().unwrap().query_row("SELECT name, missing FROM items WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get::<_, i64>(1)? != 0))).unwrap()
    }

    /// CI 2026-12-30 (Windows): a file written back while a scan was at work, in the millisecond the scan began. The scan
    /// had not seen it and took its item for unwritten since: marked missing, though the file was there.
    #[test]
    fn a_file_put_back_in_the_millisecond_a_scan_began_is_not_missing() {
        let tmp = tempfile::tempdir().unwrap();
        let files = normal_path(tmp.path()).join("files");
        std::fs::create_dir_all(&files).unwrap();
        let (one, aside) = (files.join("one.3dheat"), normal_path(tmp.path()).join("aside.3dheat"));
        std::fs::write(&one, testkit::container("cs2", "de_test", "one", "fake-converter", "0.1.0")).unwrap();
        let lib = std::sync::Arc::new(Library::open(&tmp.path().join("data")).unwrap());
        let root = lib.add_root(&files, false).unwrap();
        lib.scan_now(root).unwrap();
        let id = items(&lib)[0].0;
        // Away while the scan walks; a new file beside it gives the scan something to read.
        std::fs::rename(&one, &aside).unwrap();
        std::fs::write(files.join("two.3dheat"), testkit::container("cs2", "de_test", "two", "fake-converter", "0.1.0")).unwrap();
        let (l, back) = (lib.clone(), one.clone());
        MEANWHILE.with(|m| {
            *m.borrow_mut() = Some(Box::new(move || {
                std::fs::rename(&aside, &back).unwrap();
                assert_eq!(add_files(&l, &[back]).unwrap(), [id]);
            }))
        });
        db::tests::FROZEN.with(|f| f.set(Some(1_800_000_000_000)));
        let r = lib.scan_now(root);
        db::tests::FROZEN.with(|f| f.set(None));
        r.unwrap();
        assert_eq!(missing_of(&lib, id), ("one.3dheat".into(), false));
    }

    /// A demo still being written or downloaded, and one with nonsense in it: each is listed with its error. Reading one
    /// ended the thread of the scans, and nothing was listed any more until the next start.
    #[test]
    fn a_half_written_demo_does_not_end_the_scan() {
        let tmp = tempfile::tempdir().unwrap();
        let files = normal_path(tmp.path()).join("files");
        std::fs::create_dir_all(&files).unwrap();
        for (name, len) in [("a.dem", 8), ("b.dem", 11), ("c.dem", 15)] {
            std::fs::write(files.join(name), &b"PBDEMS2\0\x10\0\0\0\0\0\0\0"[..len]).unwrap();
        }
        // Its header command holds a text that says it is longer than any file; the next one is as long itself.
        let huge = [0xffu8, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01];
        let head = b"PBDEMS2\0\x10\0\0\0\0\0\0\0";
        std::fs::write(files.join("d.dem"), [&head[..], &[1, 0, 11, 0x1a], &huge].concat()).unwrap();
        std::fs::write(files.join("e.dem"), [&head[..], &[1, 0], &huge, &[0; 8]].concat()).unwrap();
        std::fs::write(files.join("one.3dheat"), testkit::container("cs2", "de_test", "one", "fake-converter", "0.1.0")).unwrap();
        let lib = std::sync::Arc::new(Library::open(&tmp.path().join("data")).unwrap());
        let root = lib.add_root(&files, false).unwrap();
        let stats = lib.scan_now(root).unwrap();
        assert_eq!((stats.files, stats.errors), (6, 4));
    }

    /// A file moved into the library folder while a scan of that folder was at work, after it walked: the scan found its
    /// item there but not the file, and marked it missing until the next scan.
    #[test]
    fn a_file_moved_into_the_library_while_its_folder_is_scanned_is_not_missing() {
        let tmp = tempfile::tempdir().unwrap();
        let base = normal_path(tmp.path());
        let (files, library) = (base.join("files"), base.join("library"));
        std::fs::create_dir_all(&files).unwrap();
        std::fs::create_dir_all(&library).unwrap();
        std::fs::write(files.join("one.3dheat"), testkit::container("cs2", "de_test", "one", "fake-converter", "0.1.0")).unwrap();
        let lib = std::sync::Arc::new(Library::open(&tmp.path().join("data")).unwrap());
        let root = lib.add_root(&files, false).unwrap();
        lib.scan_now(root).unwrap();
        let id = items(&lib)[0].0;
        lib.set_settings(crate::Settings { library_dir: library.clone(), ..lib.settings() }).unwrap();
        let into = lib.add_root(&library, false).unwrap();
        let l = lib.clone();
        WALKED.with(|m| *m.borrow_mut() = Some(Box::new(move || assert_eq!(l.move_into_library(&[id]).unwrap()["moved"], 1))));
        lib.scan_now(into).unwrap();
        assert_eq!(missing_of(&lib, id), ("one.3dheat".into(), false));
    }

    fn items(lib: &Library) -> Vec<(i64, String, i64, bool)> {
        let c = lib.reader().unwrap();
        let mut st = c.prepare("SELECT id, name, rating, missing FROM items ORDER BY id").unwrap();
        let v = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get::<_, i64>(3)? != 0))).unwrap().collect::<rusqlite::Result<_>>().unwrap();
        v
    }

    /// CI, 2026-12-21: a file renamed and added under its new name while a scan was at work. The scan wrote it back under
    /// its old name as a second item, and marked the renamed one missing.
    #[test]
    fn a_file_renamed_while_a_scan_works_stays_one_item() {
        let tmp = tempfile::tempdir().unwrap();
        let files = normal_path(tmp.path()).join("files");
        std::fs::create_dir_all(&files).unwrap();
        let (one, uno) = (files.join("one.3dheat"), files.join("uno.3dheat"));
        std::fs::write(&one, testkit::container("cs2", "de_test", "one", "fake-converter", "0.1.0")).unwrap();
        // Opened, not started: no scanner of its own.
        let lib = std::sync::Arc::new(Library::open(&tmp.path().join("data")).unwrap());
        let root = lib.add_root(&files, false).unwrap();
        lib.scan_now(root).unwrap();
        let id = items(&lib)[0].0;
        db::edit(&mut lib.writer().unwrap(), &db::Edit { ids: vec![id], rating: Some(4), ..Default::default() }).unwrap();

        let rename = |from: &Path, to: &Path| {
            let (l, from, to) = (lib.clone(), from.to_path_buf(), to.to_path_buf());
            MEANWHILE.with(|m| {
                *m.borrow_mut() = Some(Box::new(move || {
                    // The clock's next millisecond: the scan began before this.
                    std::thread::sleep(std::time::Duration::from_millis(5));
                    std::fs::rename(&from, &to).unwrap();
                    assert_eq!(add_files(&l, &[to]).unwrap(), [id]);
                }))
            });
        };
        // The scan sees a file to read again (another time), which is renamed under its hands.
        let touch = |p: &Path, s: u64| std::fs::File::options().write(true).open(p).unwrap().set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(s)).unwrap();
        touch(&one, 1_700_000_000);
        rename(&one, &uno);
        lib.scan_now(root).unwrap();
        assert_eq!(items(&lib), [(id, "uno.3dheat".into(), 4, false)]);
        // And back: still the rated one.
        touch(&uno, 1_700_000_100);
        rename(&uno, &one);
        lib.scan_now(root).unwrap();
        lib.scan_now(root).unwrap();
        assert_eq!(items(&lib), [(id, "one.3dheat".into(), 4, false)]);
    }
}

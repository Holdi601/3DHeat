//! The 3DHeat Library: the local catalogue of replays, Tacview recordings,
//! demos, converted matches, extracted levels, model packs and Watcher
//! sessions, managed like photos in a photo library (docs/library.md).
//!
//! - `kinds`: what a file is by its name; `meta`: what is in it (open formats only);
//! - `naming`: a match's mode and type, in the words of the converters' file names;
//! - `db`: the SQLite catalogue, its filters, facets, search and collections;
//! - `scan`: walking folders, the fast and the deep pass;
//! - `same_match`: several players' recordings of one match as one entry;
//! - `thumb`: the thumbnails; `extractors` and `jobs`: the installed
//!   converters and the conversion queue;
//! - `api`: the JSON interface the page talks to (mounted by `heat3d-server`).
//!
//! Everything stays on this machine: the catalogue is never uploaded, and its
//! paths and player names never go into shared session files or usage
//! statistics.

#[path = "../../say.rs"]
#[macro_use]
mod say;

pub mod api;
pub mod db;
pub mod extractors;
pub mod intake;
pub mod jobs;
pub mod kinds;
pub mod meta;
pub mod naming;
pub mod provenance;
pub mod same_match;
pub mod scan;
pub mod settings;
pub mod setup;
pub mod sys;
#[doc(hidden)]
pub mod testkit;
pub mod thumb;
pub mod verify;

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, RwLock};
use std::time::{Duration, SystemTime};

use anyhow::{anyhow, Context, Result};
use rusqlite::{params, Connection};

pub use settings::Settings;

#[path = "../../own_folders.rs"]
mod own_folders;

/// The app's own data folder: `%LOCALAPPDATA%\3DHeat`, `$XDG_DATA_HOME/3dheat` (or `~/.local/share/3dheat`).
pub fn data_dir() -> PathBuf {
    if let Some(d) = std::env::var_os("HEAT3D_DATA_DIR") {
        return PathBuf::from(d);
    }
    #[cfg(windows)]
    {
        if let Some(l) = std::env::var_os("LOCALAPPDATA") {
            return own_folders::guarded(PathBuf::from(l).join("3DHeat"));
        }
    }
    if let Some(x) = std::env::var_os("XDG_DATA_HOME") {
        return own_folders::guarded(PathBuf::from(x).join("3dheat"));
    }
    std::env::var_os("HOME").map(|h| own_folders::guarded(PathBuf::from(h).join(".local/share/3dheat"))).unwrap_or_else(|| PathBuf::from("3dheat-data"))
}

pub struct Library {
    pub data_dir: PathBuf,
    pub db_path: PathBuf,
    writer: Mutex<Connection>,
    readers: Mutex<Vec<Connection>>,
    progress: Mutex<scan::Progress>,
    scan_queue: Mutex<VecDeque<i64>>,
    scan_wake: Condvar,
    deep_wake: Condvar,
    deep_lock: Mutex<()>,
    pub jobs: jobs::Queue,
    extractors: RwLock<Vec<extractors::Extractor>>,
    /// The settings as last read, and the time and size of the file they were read from.
    settings: RwLock<(Settings, Option<(std::time::SystemTime, u64)>)>,
    pub owner: intake::Owner,
    /// One look for new replays at a time.
    pub(crate) looking: Mutex<()>,
    /// The old folders being moved into the library (`setup`), and the flag that stops it.
    pub(crate) moving: Mutex<(setup::Moving, Arc<std::sync::atomic::AtomicBool>)>,
    /// Told the levels folder whenever the settings name another one.
    levels_follow: Mutex<Option<Box<dyn Fn(&Path) + Send + Sync>>>,
    /// Put into thumbnail addresses, so a page of another origin cannot guess them.
    pub thumb_token: String,
}

/// When something last came into `dir` or went out of it, or out of a folder up to `depth` below; none where it is not there.
fn newest_dir(dir: &Path, depth: usize) -> Option<SystemTime> {
    let mut t = std::fs::metadata(dir).ok().filter(|m| m.is_dir())?.modified().ok()?;
    if depth > 0 {
        for e in std::fs::read_dir(dir).ok()?.flatten().filter(|e| e.file_type().is_ok_and(|k| k.is_dir())) {
            t = t.max(newest_dir(&e.path(), depth - 1).unwrap_or(t));
        }
    }
    Some(t)
}

impl Library {
    /// Opens the catalogue in `data_dir` (`<data>/library/library.sqlite`).
    pub fn open(data_dir: &Path) -> Result<Self> {
        let db_path = data_dir.join("library").join("library.sqlite");
        let writer = db::open(&db_path)?;
        // Until 2026-12-30 the settings were kept in the catalogue: they go into their file, once.
        if db::kv_get(&writer, "settings-moved").is_none() {
            if let Some(mut old) = db::kv_get(&writer, "settings").and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok()) {
                // What a tool or the Watcher already wrote into the file counts more.
                settings::merge(&mut old, &settings::read(data_dir)?.unwrap_or(serde_json::json!({})));
                settings::change(data_dir, &Settings::new(data_dir), &old)?;
            }
            db::kv_set(&writer, "settings-moved", "1")?;
        }
        let mut r = [0u8; 12];
        getrandom_fill(&mut r);
        let lib = Library {
            data_dir: data_dir.to_path_buf(),
            db_path,
            writer: Mutex::new(writer),
            readers: Mutex::new(Vec::new()),
            progress: Mutex::new(scan::Progress::default()),
            scan_queue: Mutex::new(VecDeque::new()),
            scan_wake: Condvar::new(),
            deep_wake: Condvar::new(),
            deep_lock: Mutex::new(()),
            jobs: jobs::Queue::default(),
            extractors: RwLock::new(extractors::load(data_dir)),
            settings: RwLock::new((Settings::new(data_dir), None)),
            owner: intake::Owner::new(data_dir)?,
            looking: Mutex::new(()),
            moving: Default::default(),
            levels_follow: Mutex::new(None),
            thumb_token: r.iter().map(|b| format!("{b:02x}")).collect(),
        };
        Ok(lib)
    }

    /// Opens the catalogue and starts its background work: the scanner, the deep pass, the watch and the job workers.
    pub fn start(data_dir: &Path) -> Result<Arc<Self>> {
        let lib = Arc::new(Self::open(data_dir)?);
        let l = lib.clone();
        std::thread::Builder::new().name("heat3d-library-scan".into()).spawn(move || l.scan_loop())?;
        let l = lib.clone();
        std::thread::Builder::new().name("heat3d-library-deep".into()).spawn(move || l.deep_loop())?;
        let l = lib.clone();
        std::thread::Builder::new().name("heat3d-library-watch".into()).spawn(move || l.watch_loop())?;
        jobs::start(&lib);
        Ok(lib)
    }

    pub fn writer(&self) -> Result<MutexGuard<'_, Connection>> {
        self.writer.lock().map_err(|_| anyhow!("the catalogue's writer is poisoned"))
    }

    /// A read connection (WAL: reads never wait for the writer).
    pub fn reader(&self) -> Result<Reader<'_>> {
        let c = self.readers.lock().unwrap().pop();
        let c = match c {
            Some(c) => c,
            None => {
                let c = Connection::open_with_flags(&self.db_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX).context("opening a catalogue reader")?;
                c.busy_timeout(Duration::from_secs(10))?;
                c.execute_batch("PRAGMA cache_size = -32768; PRAGMA temp_store = MEMORY;")?;
                c
            }
        };
        Ok(Reader { lib: self, conn: Some(c) })
    }

    /// The settings as their file says now: another window, or the Watcher, may have changed them.
    pub fn settings(&self) -> Settings {
        let now = std::fs::metadata(settings::file(&self.data_dir)).ok().and_then(|m| Some((m.modified().ok()?, m.len())));
        {
            let have = self.settings.read().unwrap();
            if have.1 == now {
                return have.0.clone();
            }
        }
        let mut have = self.settings.write().unwrap();
        let levels = have.0.levels_dir.clone();
        match settings::read(&self.data_dir).and_then(|v| Ok(Settings::of(v.unwrap_or_else(|| serde_json::json!({})), &self.data_dir)?)) {
            Ok(s) => *have = (s, now),
            // Unreadable: what was read last counts on.
            Err(e) => {
                eprintln!("3DHeat Library: {e:#}");
                have.1 = now;
            }
        }
        let s = have.0.clone();
        drop(have);
        if let (Some(d), true) = (&s.levels_dir, s.levels_dir != levels) {
            if let Some(f) = self.levels_follow.lock().unwrap().as_ref() {
                f(d);
            }
        }
        s
    }

    /// Changes only what `patch` names (`settings::change`).
    pub fn change_settings(&self, patch: &serde_json::Value) -> Result<Settings> {
        let s = settings::change(&self.data_dir, &self.settings(), patch)?;
        self.jobs.wake();
        Ok(s)
    }

    /// Puts whole settings in place of what there is (the tests).
    pub fn set_settings(&self, s: Settings) -> Result<()> {
        self.change_settings(&serde_json::to_value(s)?).map(|_| ())
    }

    /// The levels folder the extractors write into and the viewer reads: the setting, `HEAT3D_LEVELS`, else `<data>/levels`.
    pub fn levels_dir(&self) -> PathBuf {
        if let Some(d) = self.settings().levels_dir {
            return d;
        }
        std::env::var_os("HEAT3D_LEVELS").map(PathBuf::from).unwrap_or_else(|| self.data_dir.join("levels"))
    }

    /// `f` is told the levels folder whenever the settings name another one, whichever window changed it.
    pub fn follow_levels(&self, f: impl Fn(&Path) + Send + Sync + 'static) {
        *self.levels_follow.lock().unwrap() = Some(Box::new(f));
    }

    /// The game and map of every replay and match there is, each pair once.
    pub fn maps_played(&self) -> Vec<(String, String)> {
        let Ok(c) = self.reader() else { return vec![] };
        let read = || -> rusqlite::Result<Vec<(String, String)>> {
            c.prepare("SELECT DISTINCT game, map FROM items WHERE kind IN ('replay', 'recording', 'match') AND missing = 0 AND game IS NOT NULL AND map IS NOT NULL AND map <> ''")?
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect()
        };
        read().unwrap_or_default()
    }

    pub fn extractors(&self) -> Vec<extractors::Extractor> {
        self.extractors.read().unwrap().clone()
    }

    /// Reads the manager's list again (after an install or an update), and marks outputs outdated.
    pub fn reload_extractors(&self) -> Result<()> {
        *self.extractors.write().unwrap() = extractors::load(&self.data_dir);
        self.relink()
    }

    /// Links outputs to their replays and sets every replay's and output's conversion state.
    pub fn relink(&self) -> Result<()> {
        let all = self.extractors();
        let c = self.writer()?;
        same_match::refresh(&c)?;
        db::relink(&c, &|conv, ver| extractors::output_current(&all, conv, ver))
    }

    pub fn progress(&self) -> scan::Progress {
        let mut p = self.progress.lock().unwrap().clone();
        p.deep_left = scan::deep_left(self);
        p
    }

    pub fn set_progress(&self, f: impl FnOnce(&mut scan::Progress)) {
        f(&mut self.progress.lock().unwrap());
    }

    /// Adds a folder (and scans it); an existing one is scanned again.
    pub fn add_root(&self, path: &Path, watch: bool) -> Result<i64> {
        let p = std::fs::canonicalize(path).map(strip_verbatim).unwrap_or_else(|_| path.to_path_buf());
        let s = p.to_string_lossy().into_owned();
        let c = self.writer()?;
        c.execute("INSERT INTO roots(path, watch, added) VALUES (?1, ?2, ?3) ON CONFLICT(path) DO UPDATE SET watch = excluded.watch", params![s, watch as i64, db::now_ms()])?;
        let id: i64 = c.query_row("SELECT id FROM roots WHERE path = ?1", params![s], |r| r.get(0))?;
        drop(c);
        self.queue_scan(id);
        Ok(id)
    }

    /// Where converted matches land: the library's own output folder, and `converted` beside the levels
    /// folder and in the data folder, where the extractors' own converts put them (the kit's
    /// `paths.converted_dir`). Each is listed by itself (`list_converted`).
    pub fn converted_dirs(&self) -> Vec<PathBuf> {
        let s = self.settings();
        let mut v = vec![s.output_dir.clone()];
        v.extend(s.replays.games.values().filter_map(|g| g.output.clone()));
        if let Some(p) = self.levels_dir().parent() {
            v.push(p.join("converted"));
        }
        v.push(self.data_dir.join("converted"));
        let mut out: Vec<PathBuf> = vec![];
        for p in v {
            if !out.iter().any(|o| normal_path(o) == normal_path(&p)) {
                out.push(p);
            }
        }
        out
    }

    /// Adds the converted folders that are there as watched folders, unless one already holds them or
    /// the user took one out (2026-12-23: a converter's matches were not in the Library, which had only
    /// the replays folder). Gives the folders added.
    pub fn list_converted(&self) -> Result<Vec<i64>> {
        let have: Vec<PathBuf> = {
            let c = self.reader()?;
            let mut st = c.prepare("SELECT path FROM roots")?;
            let v = st.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
            v.into_iter().map(PathBuf::from).collect()
        };
        let dropped = self.dropped_converted();
        let mut added = vec![];
        for d in self.converted_dirs() {
            if !d.is_dir() {
                continue;
            }
            let n = normal_path(&d);
            if have.iter().any(|h| n.starts_with(h)) || dropped.iter().any(|x| *x == n) {
                continue;
            }
            added.push(self.add_root(&n, true)?);
        }
        Ok(added)
    }

    /// Converted folders the user took out of the Library: not added again by themselves.
    fn dropped_converted(&self) -> Vec<PathBuf> {
        self.reader().ok().and_then(|c| db::kv_get(&c, "converted-dropped")).and_then(|s| serde_json::from_str::<Vec<PathBuf>>(&s).ok()).unwrap_or_default()
    }

    /// Takes a folder out; its items go (files stay where they are). Items another root holds stay.
    pub fn remove_root(&self, id: i64) -> Result<usize> {
        let path: Option<String> = self.reader()?.query_row("SELECT path FROM roots WHERE id = ?1", params![id], |r| r.get(0)).ok();
        if let Some(p) = path.map(PathBuf::from) {
            if self.converted_dirs().iter().any(|d| normal_path(d) == p) {
                let mut dropped = self.dropped_converted();
                if !dropped.contains(&p) {
                    dropped.push(p);
                    db::kv_set(&*self.writer()?, "converted-dropped", &serde_json::to_string(&dropped)?)?;
                }
            }
        }
        let mut c = self.writer()?;
        let tx = c.transaction()?;
        let n = tx.execute("DELETE FROM items WHERE root = ?1", params![id])?;
        tx.execute("DELETE FROM roots WHERE id = ?1", params![id])?;
        tx.execute("DELETE FROM items_fts WHERE rowid NOT IN (SELECT id FROM items)", [])?;
        tx.commit()?;
        Ok(n)
    }

    pub fn queue_scan(&self, root: i64) {
        let mut q = self.scan_queue.lock().unwrap();
        if !q.contains(&root) {
            q.push_back(root);
        }
        self.scan_wake.notify_all();
    }

    pub fn queue_scan_all(&self) -> Result<usize> {
        let ids: Vec<i64> = {
            let c = self.reader()?;
            let mut st = c.prepare("SELECT id FROM roots ORDER BY id")?;
            let v = st.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
            v
        };
        for id in &ids {
            self.queue_scan(*id);
        }
        Ok(ids.len())
    }

    /// Scans one root now, on this thread (tests and the command line).
    pub fn scan_now(&self, root: i64) -> Result<scan::Stats> {
        let path: String = self.reader()?.query_row("SELECT path FROM roots WHERE id = ?1", params![root], |r| r.get(0))?;
        let r = scan::scan_root(self, root, Path::new(&path));
        self.set_progress(|p| {
            p.running = false;
            p.phase = String::new();
            if let Ok(s) = &r {
                p.last = Some(s.clone());
            }
        });
        r
    }

    fn scan_loop(&self) {
        loop {
            let next = {
                let mut q = self.scan_queue.lock().unwrap();
                loop {
                    if let Some(id) = q.pop_front() {
                        break id;
                    }
                    q = self.scan_wake.wait(q).unwrap();
                }
            };
            if let Err(e) = self.scan_now(next) {
                eprintln!("3DHeat Library: scan of folder {next} failed: {e:#}");
            }
            self.deep_wake.notify_all();
        }
    }

    fn deep_loop(&self) {
        loop {
            // A few files at a time, while no fast scan runs.
            let busy = self.progress.lock().unwrap().running;
            let n = if busy { 0 } else { scan::deep_round(self, 8).unwrap_or(0) };
            if n == 0 {
                let g = self.deep_lock.lock().unwrap();
                let _ = self.deep_wake.wait_timeout(g, Duration::from_secs(20));
            }
        }
    }

    /// The watched folders to look through now: all of them the first time (`seen` none yet: what came while the app was
    /// closed), then those holding a converted folder in which a file came or went since. Only the folders' own times
    /// are read, no file. (2026-12-31: a mission converted after the last look was not in the Library for ten minutes
    /// after the start, nor for as long after its conversion.)
    pub fn changed_converted(&self, seen: &mut Option<HashMap<PathBuf, SystemTime>>) -> Result<Vec<i64>> {
        let first = seen.is_none();
        let seen = seen.get_or_insert_with(HashMap::new);
        let mut changed = vec![];
        for d in self.converted_dirs() {
            if let Some(t) = newest_dir(&d, 3) {
                if seen.insert(d.clone(), t) != Some(t) {
                    changed.push(normal_path(&d));
                }
            }
        }
        let c = self.reader()?;
        let mut st = c.prepare("SELECT id, path FROM roots WHERE watch = 1 ORDER BY id")?;
        let roots = st.query_map([], |r| Ok((r.get::<_, i64>(0)?, PathBuf::from(r.get::<_, String>(1)?))))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(roots.into_iter().filter(|(_, p)| first || changed.iter().any(|d| d.starts_with(p))).map(|(id, _)| id).collect())
    }

    /// Lists the converted folders by themselves (`list_converted`), now and twice a minute after, as soon
    /// as a converter made one, and looks through what changed in them (`changed_converted`). The app and `3dheat library serve` start it; a test's library does not
    /// (it would take in the folders beside the levels folder its machine names).
    pub fn start_listing_converted(self: &Arc<Self>) {
        let l = self.clone();
        let _ = std::thread::Builder::new().name("heat3d-library-converted".into()).spawn(move || {
            let mut seen = None;
            loop {
                match l.list_converted().and_then(|_| l.changed_converted(&mut seen)) {
                    Ok(ids) => ids.into_iter().for_each(|id| l.queue_scan(id)),
                    Err(e) => eprintln!("3DHeat Library: the converted folders: {e:#}"),
                }
                std::thread::sleep(Duration::from_secs(30));
            }
        });
    }

    fn watch_loop(&self) {
        loop {
            let minutes = self.settings().rescan_minutes.max(1);
            std::thread::sleep(Duration::from_secs(minutes * 60));
            let ids: Vec<i64> = self
                .reader()
                .ok()
                .and_then(|c| {
                    let mut st = c.prepare("SELECT id FROM roots WHERE watch = 1").ok()?;
                    let v: Vec<i64> = st.query_map([], |r| r.get(0)).ok()?.filter_map(|r| r.ok()).collect();
                    Some(v)
                })
                .unwrap_or_default();
            for id in ids {
                self.queue_scan(id);
            }
        }
    }

    /// Moves items' files into the library folder (`<library>\<game>\<name>`); the catalogue follows.
    pub fn move_into_library(&self, ids: &[i64]) -> Result<serde_json::Value> {
        let dest_root = self.settings().library_dir;
        std::fs::create_dir_all(&dest_root)?;
        // Spelled as a scan spells it (a linked folder, a mapped drive), or the next scan makes each file a second item.
        let dest_root = normal_path(&dest_root);
        let mut moved = 0;
        let mut failed = Vec::new();
        for id in ids {
            let (path, game, kind): (String, Option<String>, String) = self.reader()?.query_row("SELECT path, game, kind FROM items WHERE id = ?1", params![id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
            let src = PathBuf::from(&path);
            if src.starts_with(&dest_root) || kind == "session" {
                continue;
            }
            let dir = dest_root.join(self.settings().game_folder(game.as_deref().unwrap_or("other")));
            let r = (|| -> Result<()> {
                std::fs::create_dir_all(&dir)?;
                let name = src.file_name().ok_or_else(|| anyhow!("no file name"))?.to_string_lossy().into_owned();
                let stem = meta::display_stem(&src);
                let ext = name[stem.len()..].to_owned();
                let mut dest = dir.join(&name);
                let mut k = 1;
                // Nor the name of a file that is only away: its item keeps it.
                let taken = |p: &Path| -> Result<bool> { Ok(p.exists() || self.reader()?.prepare("SELECT 1 FROM items WHERE path = ?1")?.exists(params![p.to_string_lossy()])?) };
                while taken(&dest)? {
                    dest = dir.join(format!("{stem} ({k}){ext}"));
                    k += 1;
                }
                // The file and its item in one step for everyone else: a scan at work meanwhile sees both where they were or
                // both where they go, never the file without its item (it would become a second one).
                let place = |from: &Path| -> Result<()> {
                    let mut c = self.writer()?;
                    let tx = c.transaction()?;
                    let root = db::root_of(&tx, &dest)?;
                    // Written now (`scanned`): a scan at work in the folder it goes to, which walked before it came, does not take it for gone.
                    tx.execute("UPDATE items SET path = ?1, name = ?2, root = ?3, scanned = ?5 WHERE id = ?4", params![dest.to_string_lossy(), dest.file_name().map(|n| n.to_string_lossy().into_owned()), root, id, db::stamp()])?;
                    std::fs::rename(from, &dest)?;
                    if from != src {
                        if let Err(e) = std::fs::remove_file(&src) {
                            let _ = std::fs::remove_file(&dest);
                            return Err(e.into());
                        }
                    }
                    Ok(tx.commit()?)
                };
                if place(&src).is_err() {
                    // Another drive: copied first, under a name no scan takes up.
                    let part = dir.join(format!("{name}.part"));
                    let done = sys::copy_checked(&src, &part).and_then(|_| place(&part));
                    if done.is_err() {
                        let _ = std::fs::remove_file(&part);
                    }
                    done?;
                }
                // A match's side files go with it (`<stem>.events.parquet`, `<stem>.match.json`), under the name it got and
                // never over a file; a replay or a match of the same name is a file of its own.
                let to = meta::display_stem(&dest);
                if let Some(parent) = src.parent() {
                    for e in std::fs::read_dir(parent)?.flatten() {
                        let n = e.file_name().to_string_lossy().into_owned();
                        let p = e.path();
                        if kind != "replay" && n.starts_with(&format!("{stem}.")) && p.is_file() && p != src && kinds::classify(&p).is_none() {
                            let _ = sys::move_file(&p, &dir.join(format!("{to}{}", &n[stem.len()..])));
                        }
                    }
                }
                Ok(())
            })();
            match r {
                Ok(()) => moved += 1,
                Err(e) => failed.push(serde_json::json!({ "id": id, "error": format!("{e:#}") })),
            }
        }
        Ok(serde_json::json!({ "moved": moved, "failed": failed, "to": dest_root }))
    }

    /// The file the viewer opens for an item: the file itself, a Watcher session's table.
    pub fn open_path(&self, id: i64) -> Result<(PathBuf, String)> {
        let (path, kind, name): (String, String, String) = self.reader()?.query_row("SELECT path, kind, name FROM items WHERE id = ?1", params![id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        if kind == "session" {
            return Ok((Path::new(&path).join("heat.parquet"), format!("{name}.parquet")));
        }
        Ok((PathBuf::from(path), name))
    }
}

/// A pooled read connection, returned on drop.
pub struct Reader<'a> {
    lib: &'a Library,
    conn: Option<Connection>,
}

impl std::ops::Deref for Reader<'_> {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        self.conn.as_ref().unwrap()
    }
}

impl Drop for Reader<'_> {
    fn drop(&mut self) {
        if let Some(c) = self.conn.take() {
            let mut pool = self.lib.readers.lock().unwrap();
            if pool.len() < 8 {
                pool.push(c);
            }
        }
    }
}

/// A path in the one spelling the catalogue keeps: absolute, links and Windows'
/// short 8.3 names resolved (`RUNNER~1` and `runneradmin` are one folder), so a file
/// found by a scan and the same file named by a job are one item. Unchanged when it
/// cannot be resolved (not there now).
pub fn normal_path(p: &Path) -> PathBuf {
    std::fs::canonicalize(p).map(strip_verbatim).unwrap_or_else(|_| p.to_path_buf())
}

/// `\\?\C:\x` -> `C:\x` (what `canonicalize` gives on Windows).
pub(crate) fn strip_verbatim(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(r) = s.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{r}"));
    }
    if let Some(r) = s.strip_prefix(r"\\?\") {
        return PathBuf::from(r);
    }
    p
}

fn getrandom_fill(b: &mut [u8]) {
    getrandom::fill(b).expect("the system's random source");
}

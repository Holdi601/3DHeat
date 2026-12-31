//! The Library's settings: one file, `<data>/library/settings.json`, which the
//! app, its Library window, the Watcher and every extractor's own window read
//! and write (the Python side is `tools/extractor-kit/app/library.py`). There
//! is no second store: whoever changes something changes it for all.
//!
//! A change is a patch (RFC 7386: `null` takes a key out), put onto what the
//! file says at that moment under a lock, so two windows open at once never
//! undo each other's changes. Keys a program does not know are kept.
//!
//! What happens to new replays is a rule per game over one default
//! (`Replays`): a game follows the default in everything it does not say
//! itself. Deleting originals is never a default: only a game's own rule can
//! say it. `since` and `deleteSince` are stamped by the store whenever
//! converting or deleting comes on for a game: replays written before stay as
//! they are.

use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::db::now_ms;

/// What becomes of a replay after its match was made from it and checked.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum After {
    /// It stays where the game wrote it.
    #[default]
    Keep,
    /// Into the library's Originals folder.
    Move,
    /// Into the recycle bin (the trash).
    Delete,
}

/// What a game says itself; what is not said follows the default.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct GameRule {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub watch: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub convert: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after: Option<After>,
    /// A copy of each finished replay is kept in the library, for a game that deletes its own (the Watcher makes them).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub copy: Option<bool>,
    /// Folders looked at besides the ones the game writes to.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub folders: Vec<PathBuf>,
    /// Its own folder for converted matches, in place of the library's.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<PathBuf>,
    /// Converting came on for this game then (ms); older replays are left alone.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub since: Option<i64>,
    /// Deleting came on for this game then (ms); older replays are never deleted.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delete_since: Option<i64>,
    #[serde(flatten)]
    pub other: Map<String, Value>,
}

/// The default every game starts from.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DefaultRule {
    pub watch: bool,
    pub convert: bool,
    pub after: After,
    pub copy: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub since: Option<i64>,
}

impl Default for DefaultRule {
    fn default() -> Self {
        DefaultRule { watch: true, convert: false, after: After::Keep, copy: false, since: None }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Replays {
    pub default: DefaultRule,
    pub games: BTreeMap<String, GameRule>,
}

/// What counts for one game now.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rule {
    pub watch: bool,
    pub convert: bool,
    pub after: After,
    pub copy: bool,
    pub folders: Vec<PathBuf>,
    pub output: Option<PathBuf>,
    pub since: i64,
    pub delete_since: Option<i64>,
    /// The game says something itself.
    pub own: bool,
}

impl Rule {
    /// New replays of the game are converted.
    pub fn active(&self) -> bool {
        self.watch && self.convert
    }
}

impl Replays {
    pub fn rule(&self, game: &str) -> Rule {
        let none = GameRule::default();
        let g = self.games.get(game).unwrap_or(&none);
        let d = &self.default;
        // The default never deletes, whatever the file says.
        let base = if d.after == After::Delete { After::Keep } else { d.after };
        let after = g.after.unwrap_or(base);
        Rule {
            watch: g.watch.unwrap_or(d.watch),
            convert: g.convert.unwrap_or(d.convert),
            after,
            // None where the user wants the originals gone.
            copy: g.copy.unwrap_or(d.copy) && after != After::Delete,
            folders: g.folders.clone(),
            output: g.output.clone(),
            // Never on before: nothing is new yet.
            since: g.since.or(d.since).unwrap_or(i64::MAX),
            delete_since: g.delete_since,
            own: g.watch.is_some() || g.convert.is_some() || g.after.is_some() || g.copy.is_some() || g.output.is_some(),
        }
    }

    /// After a change from `old`: the stamps of what came on, and no deleting by default.
    pub fn settle(&mut self, old: &Replays, now: i64) {
        if self.default.after == After::Delete {
            self.default.after = After::Keep;
        }
        let was = |r: &DefaultRule| r.watch && r.convert;
        self.default.since = if !was(&self.default) {
            None
        } else if was(&old.default) {
            old.default.since.or(Some(now))
        } else {
            Some(now)
        };
        let games: std::collections::BTreeSet<String> = self.games.keys().chain(old.games.keys()).cloned().collect();
        for id in games {
            let (before, mut after) = (old.rule(&id), self.rule(&id));
            after.since = 0;
            let mut g = self.games.get(&id).cloned().unwrap_or_default();
            g.since = if !after.active() {
                None
            } else if before.active() {
                // It stays on: what counted before counts on, also where the default's stamp changed.
                Some(before.since).filter(|s| *s != i64::MAX && self.default.since != Some(*s))
            } else {
                Some(now)
            };
            g.delete_since = match (after.after, before.after) {
                (After::Delete, After::Delete) => before.delete_since.or(Some(now)),
                (After::Delete, _) => Some(now),
                _ => None,
            };
            if g == GameRule::default() {
                self.games.remove(&id);
            } else {
                self.games.insert(id, g);
            }
        }
    }
}

/// The user's settings (`<data>/library/settings.json`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default = "Settings::bare", rename_all = "camelCase")]
pub struct Settings {
    /// The library's one folder, when the user chose one: `Matches`, `Levels` and `Originals` are in it,
    /// and its games have readable folder names. None: the folders below are where they always were.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub root: Option<PathBuf>,
    /// The first question ("Where should your library be?") was answered or skipped.
    pub setup_done: bool,
    /// Where conversions go: `<output>\<game>\...`.
    pub output_dir: PathBuf,
    /// Where "Move into the library folder" moves files.
    pub library_dir: PathBuf,
    /// Where originals go that are moved after converting; None: `Originals` beside the matches.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub originals_dir: Option<PathBuf>,
    /// Jobs at once; 0: half the cores (and one per 4 GB of memory at most).
    pub max_jobs: usize,
    /// Hash network files whole too (reads every byte over the network).
    pub hash_network: bool,
    /// Watched folders are looked at again this often.
    pub rescan_minutes: u64,
    /// The levels folder, when not `HEAT3D_LEVELS` (or `<data>\levels`).
    pub levels_dir: Option<PathBuf>,
    /// A game's readable folder name in the library's folder, by its id (for the tools, which only know the id).
    pub game_folders: BTreeMap<String, String>,
    pub replays: Replays,
    #[serde(flatten)]
    pub other: Map<String, Value>,
}

impl Settings {
    /// Those of a library kept in `data_dir` before anything was changed: its folders are in there too, or beside
    /// the levels folder when one is set (`<data>\levels`, `<data>\converted`).
    pub fn new(data_dir: &Path) -> Settings {
        let base = std::env::var_os("HEAT3D_LEVELS").map(PathBuf::from).and_then(|l| l.parent().map(Path::to_path_buf)).unwrap_or_else(|| data_dir.to_path_buf());
        Settings { output_dir: base.join("converted"), library_dir: base.join("library"), ..Settings::bare() }
    }

    /// What a settings file says, with the folders of `data_dir` where it names none.
    pub fn of(v: Value, data_dir: &Path) -> serde_json::Result<Settings> {
        let mut s: Settings = serde_json::from_value(v)?;
        let new = Settings::new(data_dir);
        for (have, first) in [(&mut s.output_dir, new.output_dir), (&mut s.library_dir, new.library_dir)] {
            if have.as_os_str().is_empty() {
                *have = first;
            }
        }
        Ok(s)
    }

    /// Only for reading a file: without the two folders.
    fn bare() -> Settings {
        Settings {
            root: None,
            setup_done: false,
            output_dir: PathBuf::new(),
            library_dir: PathBuf::new(),
            originals_dir: None,
            max_jobs: 0,
            hash_network: false,
            rescan_minutes: 10,
            levels_dir: None,
            game_folders: BTreeMap::new(),
            replays: Replays::default(),
            other: Map::new(),
        }
    }
}

/// The folders in a library's root.
pub const MATCHES: &str = "Matches";
pub const LEVELS: &str = "Levels";
pub const ORIGINALS: &str = "Originals";

impl Settings {
    /// The folder of a game under the matches and the originals: its readable name in a library's root, else its id.
    pub fn game_folder(&self, game: &str) -> String {
        match (&self.root, self.game_folders.get(game)) {
            (Some(_), Some(n)) => n.clone(),
            _ => game.to_owned(),
        }
    }

    /// Where a game's matches go.
    pub fn matches_of(&self, game: &str) -> PathBuf {
        self.replays.rule(game).output.unwrap_or_else(|| self.output_dir.join(self.game_folder(game)))
    }

    /// Where a game's originals go when they are moved.
    pub fn originals_of(&self, game: &str) -> PathBuf {
        let base = self.originals_dir.clone().unwrap_or_else(|| self.output_dir.parent().unwrap_or(&self.output_dir).join(ORIGINALS));
        base.join(self.game_folder(game))
    }

    /// The patch that makes `root` the library's folder.
    pub fn root_patch(root: &Path, folders: &BTreeMap<String, String>) -> Value {
        json!({
            "root": root, "setupDone": true,
            "outputDir": root.join(MATCHES), "levelsDir": root.join(LEVELS), "originalsDir": root.join(ORIGINALS), "libraryDir": root.join(ORIGINALS),
            "gameFolders": folders,
        })
    }
}

/// A game's name as a folder: what no file system refuses.
pub fn folder_name(name: &str) -> String {
    let s: String = name.chars().map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { ' ' } else { c }).collect();
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    s.trim_end_matches(['.', ' ']).to_owned()
}

/// RFC 7386: `patch` onto `v`.
pub fn merge(v: &mut Value, patch: &Value) {
    let Value::Object(p) = patch else {
        *v = patch.clone();
        return;
    };
    if !v.is_object() {
        *v = json!({});
    }
    let o = v.as_object_mut().unwrap();
    for (k, x) in p {
        if x.is_null() {
            o.remove(k);
        } else {
            merge(o.entry(k.clone()).or_insert(Value::Null), x);
        }
    }
}

pub fn file(data_dir: &Path) -> PathBuf {
    data_dir.join("library").join("settings.json")
}

/// What the file says; None when there is none. A file that cannot be read is an error, never "no settings":
/// writing over it would lose them.
pub fn read(data_dir: &Path) -> Result<Option<Value>> {
    let p = file(data_dir);
    let mut last = None;
    // A writer puts a new file in place of the old one; Windows may refuse the moment between.
    for _ in 0..20 {
        match std::fs::read(&p) {
            Ok(b) => match serde_json::from_slice::<Value>(b.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&b)) {
                Ok(v) if v.is_object() => return Ok(Some(v)),
                Ok(_) => last = Some(anyhow!("not a settings file")),
                Err(e) => last = Some(e.into()),
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => last = Some(e.into()),
        }
        std::thread::sleep(Duration::from_millis(15));
    }
    Err(last.unwrap()).with_context(|| format!("reading {}", p.display()))
}

/// The lock of the file, held while it is changed; it goes with the program that held it.
struct Lock(#[allow(dead_code)] std::fs::File);

fn lock(data_dir: &Path) -> Result<Lock> {
    let p = data_dir.join("library").join("settings.lock");
    std::fs::create_dir_all(p.parent().unwrap())?;
    let f = std::fs::OpenOptions::new().create(true).truncate(false).read(true).write(true).open(&p)?;
    let t = Instant::now();
    loop {
        match f.try_lock() {
            Ok(()) => return Ok(Lock(f)),
            Err(_) if t.elapsed() < Duration::from_secs(10) => std::thread::sleep(Duration::from_millis(20)),
            Err(e) => return Err(anyhow!("the settings are in use by another program: {e}")),
        }
    }
}

/// Writes a file whole or not at all, and to the disk before it takes the old one's place.
pub fn write_whole(p: &Path, bytes: &[u8]) -> Result<()> {
    let tmp = p.with_file_name(format!("{}.{}.tmp", p.file_name().unwrap_or_default().to_string_lossy(), std::process::id()));
    let mut f = std::fs::File::create(&tmp)?;
    f.write_all(bytes)?;
    f.sync_all()?;
    drop(f);
    let mut left = 40;
    while let Err(e) = std::fs::rename(&tmp, p) {
        left -= 1;
        if left == 0 {
            let _ = std::fs::remove_file(&tmp);
            return Err(e).with_context(|| format!("writing {}", p.display()));
        }
        std::thread::sleep(Duration::from_millis(15));
    }
    Ok(())
}

/// Puts `patch` onto the file's settings (`base` where there is no file yet), stamps what came on, and
/// writes it. Gives the settings as they are now.
pub fn change(data_dir: &Path, base: &Settings, patch: &Value) -> Result<Settings> {
    if !patch.is_object() {
        return Err(anyhow!("a change of the settings is an object"));
    }
    let _lock = lock(data_dir)?;
    let mut v = match read(data_dir)? {
        Some(v) => v,
        None => serde_json::to_value(base)?,
    };
    let old = Settings::of(v.clone(), data_dir).context("the settings file")?;
    merge(&mut v, patch);
    let mut new = Settings::of(v, data_dir).context("the change does not fit the settings")?;
    new.replays.settle(&old.replays, now_ms());
    if new.root.is_some() {
        // A plugin that came after the root was chosen has its folder's name too.
        for (id, name) in crate::intake::game_folders(data_dir) {
            new.game_folders.entry(id).or_insert(name);
        }
    }
    write_whole(&file(data_dir), &serde_json::to_vec_pretty(&new)?)?;
    Ok(new)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The same cases the Python side is held to (`tools/extractor-kit/tests/library-rules.json`).
    #[test]
    fn the_shared_cases() {
        let cases: Value = serde_json::from_str(include_str!("../../../../tools/extractor-kit/tests/library-rules.json")).unwrap();
        for c in cases["cases"].as_array().unwrap() {
            let mut now = Replays::default();
            for s in c["steps"].as_array().unwrap() {
                let mut v = serde_json::to_value(&now).unwrap();
                merge(&mut v, &s["patch"]);
                let mut next: Replays = serde_json::from_value(v).unwrap();
                next.settle(&now, s["now"].as_i64().unwrap());
                now = next;
                for (game, want) in s["rules"].as_object().unwrap() {
                    let r = serde_json::to_value(now.rule(game)).unwrap();
                    for (k, w) in want.as_object().unwrap() {
                        let got = if k == "since" && r[k] == json!(i64::MAX) { &Value::Null } else { &r[k] };
                        assert_eq!(got, w, "{}: {game}.{k} after {}", c["name"], s["patch"]);
                    }
                }
            }
        }
    }

    #[test]
    fn two_windows_change_different_things() {
        let t = tempfile::tempdir().unwrap();
        let dir = t.path();
        let base = Settings::new(dir);
        assert_eq!(base.output_dir.parent(), base.library_dir.parent());
        std::thread::scope(|s| {
            for k in 0..8 {
                let base = &base;
                s.spawn(move || {
                    for _ in 0..5 {
                        // On a busy disk eight writers can outwait the lock: that is said, never a lost change.
                        while let Err(e) = change(dir, base, &json!({ "replays": { "games": { format!("game{k}"): { "convert": true } } } })) {
                            assert!(e.to_string().contains("in use"), "{e:#}");
                        }
                    }
                });
            }
        });
        let now = change(dir, &base, &json!({ "maxJobs": 3, "newer": { "x": 1 } })).unwrap();
        assert_eq!(now.replays.games.len(), 8);
        assert_eq!((now.max_jobs, &now.other["newer"]["x"]), (3, &json!(1)));
        // A key this program does not know outlives a change by it.
        assert_eq!(change(dir, &base, &json!({ "maxJobs": 2 })).unwrap().other["newer"]["x"], json!(1));
    }

    #[test]
    fn a_broken_file_is_never_written_over() {
        let t = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(t.path().join("library")).unwrap();
        std::fs::write(file(t.path()), b"{ half").unwrap();
        assert!(change(t.path(), &Settings::new(t.path()), &json!({ "maxJobs": 1 })).is_err());
        assert_eq!(std::fs::read(file(t.path())).unwrap(), b"{ half");
    }

    /// A library kept elsewhere (`--data`, a test's) once put its matches into the user's own data folder.
    #[test]
    fn a_library_keeps_its_matches_in_its_own_folder() {
        let t = tempfile::tempdir().unwrap();
        let lib = crate::Library::open(t.path()).unwrap();
        let own = |s: &Settings| assert!(std::env::var_os("HEAT3D_LEVELS").is_some() || (s.output_dir == t.path().join("converted") && s.library_dir == t.path().join("library")), "{s:?}");
        own(&lib.settings());
        std::fs::write(file(t.path()), br#"{ "maxJobs": 2 }"#).unwrap(); // written by a tool: only what it changed
        own(&lib.settings());
        own(&lib.change_settings(&json!({ "maxJobs": 3 })).unwrap());
    }

    /// The tools know the games' folder names by themselves (a root chosen in the Watcher's window).
    #[test]
    fn the_tools_name_the_folders_alike() {
        let py = include_str!("../../../../tools/extractor-kit/app/library.py");
        let map = &py[py.find("GAME_FOLDERS = {").unwrap()..];
        let theirs: BTreeMap<String, String> = map[..map.find('}').unwrap()].lines().filter_map(|l| { let mut q = l.split('"'); Some((q.nth(1)?.to_owned(), q.nth(1)?.to_owned())) }).collect();
        assert_eq!(theirs, crate::intake::game_folders(tempfile::tempdir().unwrap().path()));
    }

    #[test]
    fn names_as_folders() {
        assert_eq!(folder_name("Battlefield: Bad Company 2"), "Battlefield Bad Company 2");
        assert_eq!(folder_name("Tom Clancy's Rainbow Six Siege"), "Tom Clancy's Rainbow Six Siege");
        assert_eq!(folder_name("Gunner, HEAT, PC!."), "Gunner, HEAT, PC!");
    }
}

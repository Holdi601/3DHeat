//! The app window's levels folder: where its maps, unit catalogues and model packs come from,
//! which the user picks once (the first-run welcome) and may change in Settings.
//!
//! The choice is the Library's `levelsDir` setting (`heat3d_library::Settings`), which the
//! Library's own jobs and the extractors manager (`Manager::set_levels`) follow too. Without
//! one: `HEAT3D_LEVELS`, else `<data>/levels`, the folder the extractors write into by default.
//!
//! `look` says what a folder holds (maps, games with a unit catalogue, model packs), and
//! `candidates` finds folders that may be the user's: `HEAT3D_LEVELS`, the folder the browser
//! version on this machine reads (its local server's catalogue route), the extractors' default
//! and the usual places (`<drive>\3DHeat-Data\levels`, one folder below a drive's root too).

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use heat3d_extractors::Manager;
use heat3d_library::Library;
use serde::Serialize;

/// The levels folder in use, and where the choice is kept.
pub struct Levels {
    library: Option<Arc<Library>>,
    manager: Option<Arc<Manager>>,
}

/// Where the folder in use comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    /// Picked by the user (Settings, the welcome).
    Chosen,
    /// `HEAT3D_LEVELS`.
    Env,
    /// `<data>/levels`.
    Default,
}

impl Levels {
    pub fn new(library: Option<Arc<Library>>, manager: Option<Arc<Manager>>) -> Arc<Self> {
        let l = Arc::new(Levels { library, manager });
        // The extractors write where the viewer reads.
        if let (Some(m), true) = (&l.manager, l.source() == Source::Chosen) {
            m.set_levels(l.current());
        }
        // Also when the Library's settings, or the Watcher's window, name another folder later.
        if let (Some(m), Some(lib)) = (l.manager.clone(), &l.library) {
            lib.follow_levels(move |d| m.set_levels(d.to_path_buf()));
        }
        // And they bring the maps of the matches the Library knows before any other (`my_maps`).
        if let (Some(m), Some(lib)) = (&l.manager, l.library.clone()) {
            m.set_played(Arc::new(move || lib.maps_played()));
        }
        l
    }

    /// For the app window: this process's extractors manager follows the pick.
    pub fn for_window(library: Option<Arc<Library>>) -> Arc<Self> {
        Self::new(library, Manager::shared())
    }

    /// The folder in use now.
    pub fn current(&self) -> PathBuf {
        if let Some(lib) = &self.library {
            return lib.levels_dir();
        }
        if let Some(m) = &self.manager {
            return m.levels();
        }
        env_levels().unwrap_or_else(|| heat3d_library::data_dir().join("levels"))
    }

    pub fn source(&self) -> Source {
        if self.library.as_ref().is_some_and(|l| l.settings().levels_dir.is_some()) {
            Source::Chosen
        } else if env_levels().is_some() {
            Source::Env
        } else {
            Source::Default
        }
    }

    /// Whether the choice can be kept (the Library's catalogue opened).
    pub fn can_choose(&self) -> bool {
        self.library.is_some()
    }

    /// Uses `dir` from now on, and keeps it: an existing folder, or the one in use, which is made if it is not there yet.
    pub fn set(&self, dir: &Path) -> Result<(), String> {
        let lib = self.library.as_ref().ok_or("the app's settings could not be opened")?;
        if !dir.exists() && dir == self.current() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        if !dir.is_dir() {
            return Err("not a folder".into());
        }
        lib.change_settings(&serde_json::json!({ "levelsDir": dir })).map_err(|e| format!("{e:#}"))?;
        if let Some(m) = &self.manager {
            m.set_levels(dir.to_path_buf());
        }
        Ok(())
    }
}

fn env_levels() -> Option<PathBuf> {
    std::env::var_os("HEAT3D_LEVELS").filter(|v| !v.is_empty()).map(PathBuf::from)
}

/// What a folder holds, as far as the viewer is concerned.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub path: PathBuf,
    pub exists: bool,
    /// Levels and courses (`.glb`, a tiled terrain's index, a course's cars), outside the packs.
    pub maps: usize,
    /// Games with maps or a unit catalogue (`<game>/catalog.json`).
    pub games: usize,
    /// Model packs (`model-packs/<game>/model-pack.json`).
    pub model_packs: usize,
    /// Why it is offered: `current`, `env`, `browser`, `default`, `found`.
    pub why: Vec<&'static str>,
}

impl Found {
    pub fn useful(&self) -> bool {
        self.maps > 0 || self.model_packs > 0 || self.games > 0
    }
}

/// Files looked at most, so a folder of everything picked by mistake does not take long.
const LOOK_FILES: usize = 60_000;

/// What `dir` holds (the packs' own folders are not walked: thousands of unit models).
pub fn look(dir: &Path) -> Found {
    let mut f = Found { path: dir.to_path_buf(), exists: dir.is_dir(), ..Default::default() };
    if !f.exists {
        return f;
    }
    if let Ok(rd) = std::fs::read_dir(dir.join("model-packs")) {
        f.model_packs = rd.flatten().filter(|e| e.path().join("model-pack.json").is_file()).count();
    }
    let mut seen = 0usize;
    let Ok(top) = std::fs::read_dir(dir) else { return f };
    for e in top.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || matches!(name.as_str(), "model-packs" | "figure-packs") || !e.path().is_dir() {
            continue;
        }
        let maps = count_maps(&e.path(), 0, &mut seen);
        f.maps += maps;
        if maps > 0 || e.path().join("catalog.json").is_file() {
            f.games += 1;
        }
    }
    f
}

fn count_maps(dir: &Path, depth: usize, seen: &mut usize) -> usize {
    if depth > 4 || *seen >= LOOK_FILES {
        return 0;
    }
    let Ok(rd) = std::fs::read_dir(dir) else { return 0 };
    let mut n = 0;
    for e in rd.flatten() {
        *seen += 1;
        if *seen >= LOOK_FILES {
            break;
        }
        let name = e.file_name().to_string_lossy().to_ascii_lowercase();
        if name.starts_with('.') {
            continue;
        }
        let Ok(meta) = std::fs::metadata(e.path()) else { continue };
        if meta.is_dir() {
            n += count_maps(&e.path(), depth + 1, seen);
        } else if is_map(&name) {
            n += 1;
        }
    }
    n
}

/// A level or a course as the catalogue tells them apart (`src/data/catalogIndex.ts`), roughly: counted, never served by this.
fn is_map(name: &str) -> bool {
    // A level's surface maps (`<level>.surfaces.glb`) are the level's own, no map of their own.
    (name.ends_with(".glb") && !name.ends_with(".nav.glb") && !name.ends_with(".surfaces.glb") && !name.contains("collision"))
        || name.ends_with(".terrain.json")
        || name.ends_with(".h3dcars")
}

/// Folders that may hold the user's maps, the one in use first; each looked into, the empty ones left out
/// (but the one in use and `HEAT3D_LEVELS`). Takes a moment: run off the window's thread.
pub fn candidates(levels: &Levels) -> Vec<Found> {
    let mut list: Vec<(PathBuf, &'static str)> = vec![(levels.current(), "current")];
    if let Some(e) = env_levels() {
        list.push((e, "env"));
    }
    for b in browser_levels() {
        list.push((b, "browser"));
    }
    list.push((heat3d_library::data_dir().join("levels"), "default"));
    if let Some(m) = &levels.manager {
        list.push((m.config().levels.clone(), "default"));
    }
    for p in usual_places() {
        list.push((p, "found"));
    }
    let mut out: Vec<Found> = Vec::new();
    for (p, why) in list {
        let key = same_key(&p);
        if let Some(had) = out.iter_mut().find(|f| same_key(&f.path) == key) {
            if !had.why.contains(&why) {
                had.why.push(why);
            }
            continue;
        }
        let mut f = look(&p);
        f.why.push(why);
        out.push(f);
    }
    out.retain(|f| f.why.contains(&"current") || f.why.contains(&"env") || f.useful());
    // The one in use first, then the fullest.
    out.sort_by_key(|f| (!f.why.contains(&"current"), std::cmp::Reverse(f.maps + f.model_packs * 10)));
    out
}

/// A path to compare: canonical where it exists, without case on Windows.
fn same_key(p: &Path) -> String {
    let c = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let s = c.to_string_lossy().trim_end_matches(['\\', '/']).replace('\\', "/");
    if cfg!(windows) {
        s.to_lowercase()
    } else {
        s
    }
}

/// The ports a browser version of the viewer listens on here: the user's build, the preview's and the dev server's defaults.
const BROWSER_PORTS: [u16; 4] = [5280, 4173, 5273, 5173];

/// The levels folder a browser version on this machine reads (its catalogue route's `root`), if one runs.
fn browser_levels() -> Vec<PathBuf> {
    let mut out = Vec::new();
    for port in BROWSER_PORTS {
        if let Some(root) = catalogue_root(port) {
            out.push(root);
        }
    }
    out
}

/// `root` of `http://127.0.0.1:<port>/__heat3d/catalog`, from the first bytes of the answer (it comes before the files).
fn catalogue_root(port: u16) -> Option<PathBuf> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut s = TcpStream::connect_timeout(&addr, Duration::from_millis(250)).ok()?;
    s.set_read_timeout(Some(Duration::from_millis(1500))).ok()?;
    s.set_write_timeout(Some(Duration::from_millis(500))).ok()?;
    write!(s, "GET /__heat3d/catalog HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept: application/json\r\nConnection: close\r\n\r\n").ok()?;
    let mut buf = Vec::with_capacity(8192);
    let mut chunk = [0u8; 4096];
    let until = Instant::now() + Duration::from_millis(2000);
    while buf.len() < 16384 && Instant::now() < until {
        match s.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
        }
        if root_in(&buf).is_some() {
            break;
        }
    }
    root_in(&buf).filter(|p| p.is_dir())
}

/// The `"root":"..."` string of a (perhaps cut) JSON answer.
fn root_in(buf: &[u8]) -> Option<PathBuf> {
    let text = String::from_utf8_lossy(buf);
    let at = text.find("\"root\":\"")? + 8;
    let rest = &text[at..];
    let mut out = String::new();
    let mut chars = rest.chars();
    loop {
        match chars.next()? {
            '"' => break,
            '\\' => match chars.next()? {
                'n' | 'r' | 't' | 'u' => return None,
                c => out.push(c),
            },
            c => out.push(c),
        }
    }
    (!out.is_empty()).then(|| PathBuf::from(out))
}

/// Folders named the way people keep 3DHeat's data: in the home folder, and on each drive at its root or one folder below.
fn usual_places() -> Vec<PathBuf> {
    const NAMES: [&str; 4] = ["3DHeat-Data", "3DHeat", "3dheat-data", "3dheat"];
    let mut bases: Vec<PathBuf> = Vec::new();
    if let Some(h) = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from) {
        bases.push(h.join("Documents"));
        bases.push(h.clone());
    }
    #[cfg(windows)]
    for d in b'C'..=b'Z' {
        let root = PathBuf::from(format!("{}:\\", d as char));
        // Fixed disks only: a network or removable drive may take seconds to answer.
        if !fixed_drive(&root) {
            continue;
        }
        bases.push(root.clone());
        if let Ok(rd) = std::fs::read_dir(&root) {
            for e in rd.flatten().take(200) {
                let n = e.file_name().to_string_lossy().to_ascii_lowercase();
                if n.starts_with('$') || n.starts_with('.') || matches!(n.as_str(), "windows" | "program files" | "program files (x86)" | "programdata" | "users" | "system volume information" | "recovery" | "perflogs") {
                    continue;
                }
                if e.file_type().is_ok_and(|t| t.is_dir()) {
                    bases.push(e.path());
                }
            }
        }
    }
    let mut out = Vec::new();
    for b in bases {
        for n in NAMES {
            let p = b.join(n).join("levels");
            if p.is_dir() && !out.iter().any(|q: &PathBuf| same_key(q) == same_key(&p)) {
                out.push(p);
            }
        }
    }
    out
}

#[cfg(windows)]
fn fixed_drive(root: &Path) -> bool {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetDriveTypeW(root: *const u16) -> u32;
    }
    const DRIVE_FIXED: u32 = 3;
    let w: Vec<u16> = root.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    // SAFETY: a NUL-terminated wide string that lives across the call.
    unsafe { GetDriveTypeW(w.as_ptr()) == DRIVE_FIXED }
}

/// The folder in use and the folders found, as the page's welcome and Settings show them.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub current: Found,
    pub source: Source,
    /// The user picked a folder (or kept the one shown) once: no welcome then.
    pub chosen: bool,
    pub can_choose: bool,
    pub candidates: Vec<Found>,
}

/// `Status`, with the folders found (`full`) or the one in use only.
pub fn status(levels: &Levels, full: bool) -> Status {
    let candidates = if full { candidates(levels) } else { Vec::new() };
    let current = candidates.iter().find(|f| f.why.contains(&"current")).cloned().unwrap_or_else(|| {
        let mut f = look(&levels.current());
        f.why.push("current");
        f
    });
    let source = levels.source();
    Status { current, source, chosen: source == Source::Chosen, can_choose: levels.can_choose(), candidates }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_levels_surface_maps_are_no_map_of_their_own() {
        assert!(is_map("r6_clubhouse.glb"));
        assert!(!is_map("r6_clubhouse.surfaces.glb"));
        assert!(!is_map("de_dust2.surfaces.glb"));
    }

    #[test]
    fn the_folder_in_use_is_made_when_it_is_kept_and_no_other() {
        let base = std::env::temp_dir().join(format!("heat3d-levels-made-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let l = Levels::new(Some(Arc::new(Library::open(&base).unwrap())), None);
        let there = l.current();
        if !there.exists() {
            l.set(&there).unwrap();
            assert!(there.is_dir() && l.source() == Source::Chosen);
        }
        assert!(l.set(&base.join("typed-wrong")).is_err());
        assert!(!base.join("typed-wrong").exists());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn a_folder_is_looked_into() {
        let base = std::env::temp_dir().join(format!("heat3d-levels-look-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("warthunder/avg_x")).unwrap();
        std::fs::write(base.join("warthunder/avg_x/avg_x.glb"), b"g").unwrap();
        std::fs::write(base.join("warthunder/catalog.json"), b"{}").unwrap();
        std::fs::create_dir_all(base.join("dcs")).unwrap();
        std::fs::write(base.join("dcs/catalog.json"), b"{}").unwrap();
        std::fs::create_dir_all(base.join("model-packs/warthunder/units")).unwrap();
        std::fs::write(base.join("model-packs/warthunder/model-pack.json"), b"{}").unwrap();
        std::fs::write(base.join("model-packs/warthunder/units/t.glb"), b"g").unwrap();
        let f = look(&base);
        assert!(f.exists && f.useful());
        assert_eq!((f.maps, f.games, f.model_packs), (1, 2, 1));
        assert!(!look(&base.join("nothing")).exists);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn the_browser_versions_root_is_read_from_a_cut_answer() {
        assert_eq!(root_in(br#"HTTP/1.1 200 OK\r\n\r\n{"version":1,"root":"E:/x/levels","items":[{"pa"#), Some(PathBuf::from("E:/x/levels")));
        assert_eq!(root_in(br#"{"version":1,"root":"C:\\a\\levels","items":[]}"#), Some(PathBuf::from("C:\\a\\levels")));
        assert_eq!(root_in(br#"{"version":1,"root":"E:/x/lev"#), None);
        assert_eq!(root_in(b"HTTP/1.1 204 No Content\r\n\r\n"), None);
    }
}

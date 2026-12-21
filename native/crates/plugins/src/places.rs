//! Folders a manifest names, on this machine: `{home}/Documents/League of Legends/Replays`,
//! `{steam:War Thunder}/Replays`, `{systemdrive}/Games/World_of_Tanks*/replays`.
//!
//! Placeholders: `{home}`, `{documents}`, `{localappdata}`, `{appdata}`, `{programdata}`,
//! `{programfiles}`, `{programfilesx86}`, `{systemdrive}`, `{xdgdata}`, `{data}` (3DHeat's own),
//! and `{steam:<folder>}` (that folder under `steamapps/common` of every Steam library). A path
//! segment may hold `*` or `?` (matched against the folder's entries); `..` never.
//! A placeholder this system has no value for drops the place.

use std::path::{Path, PathBuf};

use crate::{Detect, Manifest, Place};

const NAMED: &[&str] = &["home", "documents", "localappdata", "appdata", "programdata", "programfiles", "programfilesx86", "systemdrive", "xdgdata", "data"];

/// A place's text is plain: known placeholders, no `..`, no backslashes.
pub(crate) fn place_ok(p: &Place) -> bool {
    let s = p.path();
    if s.is_empty() || s.len() > 300 || s.contains('\\') || s.chars().any(char::is_control) {
        return false;
    }
    if let Place::On { os, .. } = p {
        if os.is_empty() || os.iter().any(|o| !matches!(o.as_str(), "windows" | "linux" | "macos")) {
            return false;
        }
    }
    let mut rest = s;
    while let Some(i) = rest.find('{') {
        let Some(j) = rest[i..].find('}') else { return false };
        let name = &rest[i + 1..i + j];
        let ok = NAMED.contains(&name) || name.strip_prefix("steam:").is_some_and(|f| !f.is_empty() && !f.contains(['/', '{']) && f != "..");
        if !ok {
            return false;
        }
        rest = &rest[i + j + 1..];
    }
    !rest.contains('}') && s.split('/').all(|seg| seg != ".." && seg != ".")
}

/// The folders of this user and system that places are read against.
#[derive(Clone, Debug, Default)]
pub struct Env {
    /// `windows`, `linux` or `macos`.
    pub os: &'static str,
    pub home: Option<PathBuf>,
    pub documents: Option<PathBuf>,
    pub localappdata: Option<PathBuf>,
    pub appdata: Option<PathBuf>,
    pub programdata: Option<PathBuf>,
    pub programfiles: Option<PathBuf>,
    pub programfilesx86: Option<PathBuf>,
    pub systemdrive: Option<PathBuf>,
    pub xdgdata: Option<PathBuf>,
    pub data: Option<PathBuf>,
    /// Every Steam library (the folder holding `steamapps`).
    pub steam: Vec<PathBuf>,
    /// The folders the user showed a plugin's games in (its id, the folder): looked at before the usual places.
    pub given: Vec<(String, PathBuf)>,
}

fn var(k: &str) -> Option<PathBuf> {
    std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from)
}

/// The game folders the user chose, as the manager keeps them (`<data>/extractors/manager.json`, `games`).
fn given_folders(data: &Path) -> Vec<(String, PathBuf)> {
    let text = std::fs::read_to_string(data.join("extractors").join("manager.json")).unwrap_or_default();
    let v: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
    v["games"].as_array().into_iter().flatten().filter_map(|g| Some((g["plugin"].as_str()?.to_owned(), PathBuf::from(g["path"].as_str()?)))).collect()
}

/// The Steam libraries `libraryfolders.vdf` of these Steam installs names, and the installs.
pub fn steam_libraries(installs: &[PathBuf]) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    for base in installs {
        let Ok(text) = std::fs::read_to_string(base.join("steamapps").join("libraryfolders.vdf")) else { continue };
        out.push(base.clone());
        for line in text.lines() {
            if let Some(rest) = line.trim().strip_prefix("\"path\"") {
                let p = rest.trim().trim_matches('"').replace("\\\\", "\\");
                if !p.is_empty() {
                    out.push(PathBuf::from(p));
                }
            }
        }
    }
    let mut seen = std::collections::HashSet::new();
    out.retain(|p| seen.insert(p.to_string_lossy().to_lowercase().replace('\\', "/").trim_end_matches('/').to_string()));
    out
}

impl Env {
    /// This user's folders; `data` is 3DHeat's data folder.
    pub fn current(data: Option<&Path>) -> Env {
        let os = if cfg!(windows) {
            "windows"
        } else if cfg!(target_os = "macos") {
            "macos"
        } else {
            "linux"
        };
        let home = var("USERPROFILE").filter(|_| cfg!(windows)).or_else(|| var("HOME"));
        let mut e = Env { os, home: home.clone(), data: data.map(Path::to_path_buf), ..Default::default() };
        let mut steam_installs = Vec::new();
        if cfg!(windows) {
            e.localappdata = var("LOCALAPPDATA");
            e.appdata = var("APPDATA");
            e.programdata = var("ProgramData");
            e.programfiles = var("ProgramFiles");
            e.programfilesx86 = var("ProgramFiles(x86)");
            e.systemdrive = var("SystemDrive").map(|d| PathBuf::from(format!("{}/", d.to_string_lossy().trim_end_matches(['/', '\\']))));
            // Documents may be moved into OneDrive.
            e.documents = home.as_ref().map(|h| h.join("Documents")).filter(|d| d.is_dir()).or_else(|| var("OneDrive").map(|o| o.join("Documents")));
            steam_installs.extend([e.programfilesx86.as_ref(), e.programfiles.as_ref()].into_iter().flatten().map(|p| p.join("Steam")));
        } else {
            e.documents = home.as_ref().map(|h| h.join("Documents"));
            e.xdgdata = var("XDG_DATA_HOME").or_else(|| home.as_ref().map(|h| h.join(".local").join("share")));
            if let Some(h) = &home {
                if cfg!(target_os = "macos") {
                    steam_installs.push(h.join("Library").join("Application Support").join("Steam"));
                } else {
                    for p in [".steam/steam", ".local/share/Steam", ".var/app/com.valvesoftware.Steam/.local/share/Steam", "snap/steam/common/.local/share/Steam"] {
                        steam_installs.push(h.join(p));
                    }
                }
            }
        }
        e.steam = steam_libraries(&steam_installs);
        e.given = data.map(given_folders).unwrap_or_default();
        e
    }

    fn named(&self, name: &str) -> Option<&Path> {
        match name {
            "home" => self.home.as_deref(),
            "documents" => self.documents.as_deref(),
            "localappdata" => self.localappdata.as_deref(),
            "appdata" => self.appdata.as_deref(),
            "programdata" => self.programdata.as_deref(),
            "programfiles" => self.programfiles.as_deref(),
            "programfilesx86" => self.programfilesx86.as_deref(),
            "systemdrive" => self.systemdrive.as_deref(),
            "xdgdata" => self.xdgdata.as_deref(),
            "data" => self.data.as_deref(),
            _ => None,
        }
    }

    /// The paths a place stands for on this machine that are there (folders or files).
    pub fn expand(&self, place: &Place) -> Vec<PathBuf> {
        if !place.on(self.os) || !place_ok(place) {
            return vec![];
        }
        let s = place.path();
        // The first segment may be a placeholder; the rest are plain names or wildcards.
        let (head, rest) = match s.split_once('/') {
            Some((h, r)) => (h, r),
            None => (s, ""),
        };
        let starts: Vec<PathBuf> = if let Some(inner) = head.strip_prefix('{').and_then(|h| h.strip_suffix('}')) {
            if let Some(folder) = inner.strip_prefix("steam:") {
                // A game shown by hand is where its Steam folder would be.
                let by_hand = |pid: &str| crate::built_in().iter().any(|m| m.id == pid && m.detect.steam.iter().any(|s| s == folder));
                let given = self.given.iter().filter(|(pid, _)| by_hand(pid)).map(|(_, p)| p.clone());
                given.chain(self.steam.iter().map(|l| l.join("steamapps").join("common").join(folder))).collect()
            } else {
                self.named(inner).map(|p| vec![p.to_path_buf()]).unwrap_or_default()
            }
        } else if head.contains('{') {
            return vec![];
        } else if head.is_empty() {
            // An absolute path (`/Applications/...`).
            vec![PathBuf::from("/")]
        } else {
            vec![PathBuf::from(head)]
        };
        let mut out = starts;
        for seg in rest.split('/').filter(|x| !x.is_empty()) {
            if seg.contains('{') {
                return vec![];
            }
            let mut next = Vec::new();
            for base in &out {
                if seg.contains(['*', '?']) {
                    if let Ok(dir) = std::fs::read_dir(base) {
                        let mut found: Vec<PathBuf> = dir.flatten().filter(|d| wild(seg, &d.file_name().to_string_lossy())).map(|d| d.path()).collect();
                        found.sort();
                        next.extend(found.into_iter().take(16));
                    }
                } else {
                    next.push(base.join(seg));
                }
            }
            out = next;
        }
        out.retain(|p| p.exists());
        out
    }

    /// Where the game of plugin `id` is on this machine: the folder the user chose, else the first Steam folder or path that is there.
    pub fn detect(&self, id: &str, d: &Detect) -> Option<PathBuf> {
        if let Some((_, p)) = self.given.iter().find(|(pid, p)| pid == id && p.is_dir()) {
            return Some(p.clone());
        }
        for name in &d.steam {
            for lib in &self.steam {
                let p = lib.join("steamapps").join("common").join(name);
                if p.is_dir() {
                    return Some(p);
                }
            }
        }
        d.paths.iter().find_map(|p| self.expand(p).into_iter().next())
    }

    /// The replay folders of a plugin that are on this machine: (game, format, folder).
    pub fn replay_folders(&self, m: &Manifest) -> Vec<(String, String, PathBuf)> {
        let mut out: Vec<(String, String, PathBuf)> = Vec::new();
        for r in &m.replays {
            for f in &r.folders {
                for p in self.expand(f) {
                    if p.is_dir() && !out.iter().any(|(_, _, q)| q == &p) {
                        out.push((r.game.clone(), r.format.clone(), p));
                    }
                }
            }
        }
        out
    }
}

/// `*` and `?` against a name, ignoring case.
pub(crate) fn wild(pat: &str, name: &str) -> bool {
    let (p, n): (Vec<char>, Vec<char>) = (pat.to_lowercase().chars().collect(), name.to_lowercase().chars().collect());
    let (mut i, mut j, mut star, mut mark) = (0usize, 0usize, None::<usize>, 0usize);
    while j < n.len() {
        if i < p.len() && (p[i] == '?' || p[i] == n[j]) {
            i += 1;
            j += 1;
        } else if i < p.len() && p[i] == '*' {
            star = Some(i);
            mark = j;
            i += 1;
        } else if let Some(s) = star {
            i = s + 1;
            mark += 1;
            j = mark;
        } else {
            return false;
        }
    }
    p[i..].iter().all(|c| *c == '*')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn places_are_found() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let lib = root.join("lib");
        std::fs::create_dir_all(lib.join("steamapps/common/War Thunder/Replays")).unwrap();
        std::fs::create_dir_all(root.join("steam/steamapps")).unwrap();
        let vdf = format!("\"libraryfolders\"\n{{\n \"1\"\n {{\n  \"path\"  \"{}\"\n }}\n}}\n", lib.to_string_lossy().replace('\\', "\\\\"));
        std::fs::write(root.join("steam/steamapps/libraryfolders.vdf"), vdf).unwrap();
        std::fs::create_dir_all(root.join("c/Games/World_of_Tanks_EU/replays")).unwrap();
        let env = Env { os: "windows", systemdrive: Some(root.join("c")), steam: steam_libraries(&[root.join("steam")]), ..Default::default() };
        assert_eq!(env.steam.len(), 2);
        let wt = env.expand(&Place::Any("{steam:War Thunder}/Replays".into()));
        assert_eq!(wt, vec![lib.join("steamapps/common/War Thunder/Replays")]);
        let wot = env.expand(&Place::Any("{systemdrive}/Games/World_of_Tanks*/replays".into()));
        assert_eq!(wot, vec![root.join("c/Games/World_of_Tanks_EU").join("replays")]);
        assert!(env.expand(&Place::Any("{documents}/x".into())).is_empty(), "no value, no place");
        assert!(env.expand(&Place::On { path: "{systemdrive}/Games".into(), os: vec!["linux".into()] }).is_empty());
        let all = crate::built_in();
        let wtm = all.iter().find(|m| m.id == "warthunder").unwrap();
        assert!(env.detect("warthunder", &wtm.detect).is_some());
        assert_eq!(env.replay_folders(wtm).len(), 1);
        let wotm = all.iter().find(|m| m.id == "wot").unwrap();
        assert_eq!(env.replay_folders(wotm)[0].1, "wotreplay");
        assert!(env.detect("dcs", &all.iter().find(|m| m.id == "dcs").unwrap().detect).is_none());
    }

    #[test]
    fn a_folder_the_user_chose_comes_first() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("lib/steamapps/common/War Thunder/Replays")).unwrap();
        std::fs::create_dir_all(root.join("mine/WT/Replays")).unwrap();
        std::fs::create_dir_all(root.join("extractors")).unwrap();
        let mine = root.join("mine/WT");
        let text = serde_json::json!({ "games": [{ "plugin": "warthunder", "game": "warthunder", "path": mine }, { "plugin": "dcs", "game": "dcs", "path": root.join("gone") }] });
        std::fs::write(root.join("extractors/manager.json"), text.to_string()).unwrap();
        let env = Env { os: "windows", steam: vec![root.join("lib")], given: given_folders(root), ..Default::default() };
        let all = crate::built_in();
        let of = |id: &str| all.iter().find(|m| m.id == id).unwrap();
        assert_eq!(env.detect("warthunder", &of("warthunder").detect), Some(mine.clone()));
        assert_eq!(env.replay_folders(of("warthunder"))[0].2, mine.join("Replays"), "its replays are found there too");
        assert_eq!(env.detect("dcs", &of("dcs").detect), None, "a folder that went away is no game");
    }

    #[test]
    fn wildcards() {
        assert!(wild("World_of_Tanks*", "world_of_tanks_eu"));
        assert!(wild("*.wrpl", "a.wrpl") && !wild("*.wrpl", "a.wrpl.txt") && wild("a?c", "abc"));
    }
}

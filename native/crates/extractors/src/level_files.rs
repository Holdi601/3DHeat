//! Taking fetched maps out of the levels folder again (the Games page's "Remove the ticked"): the level
//! named by its path under the folder, and what the extractor wrote beside it for that level
//! (`<Level>.layouts.json`, `<Level>.terrain.bin`, `<Level>.movemap.bin`, `<Level>.png`). The game itself
//! is never touched: nothing outside the folder is, links included.

use std::path::{Component, Path, PathBuf};

use serde::Serialize;

#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Removed {
    pub levels: usize,
    pub bytes: u64,
}

fn is_level(p: &Path) -> bool {
    let name = p.file_name().unwrap_or_default().to_string_lossy().to_lowercase();
    name.ends_with(".glb") || name.ends_with(".gltf") || name.ends_with(".terrain.json")
}

/// `de_nuke` of `de_nuke.glb`, `Fields` of `Fields.terrain.json`.
fn stem(p: &Path) -> String {
    let name = p.file_name().unwrap_or_default().to_string_lossy().to_string();
    let low = name.to_lowercase();
    let cut = [".terrain.json", ".glb", ".gltf"].iter().find(|e| low.ends_with(**e)).map_or(0, |e| e.len());
    name[..name.len() - cut].to_string()
}

/// `path` under `root` (canonical), or nothing for a path that leaves it, names no level or is not there.
fn level_at(root: &Path, path: &str) -> Option<PathBuf> {
    let rel = Path::new(path);
    if path.contains('\\') || path.contains(':') || !rel.components().all(|c| matches!(c, Component::Normal(_))) || !is_level(rel) {
        return None;
    }
    let at = root.join(rel);
    // The folder it is in, past any link: still under the root.
    let dir = at.parent()?.canonicalize().ok()?;
    (dir.starts_with(root) && dir != *root && at.symlink_metadata().ok()?.is_file()).then(|| dir.join(at.file_name().unwrap_or_default()))
}

/// The files of the level at `at`: itself and what is named after it, but not another level's (`de_nuke_old.glb`, `de_nuke.night.glb` with its own).
fn files_of(at: &Path) -> Vec<PathBuf> {
    let Some(dir) = at.parent() else { return vec![] };
    let mine = stem(at);
    let all: Vec<PathBuf> = std::fs::read_dir(dir).into_iter().flatten().flatten().filter(|e| e.file_type().is_ok_and(|t| t.is_file())).map(|e| e.path()).collect();
    let longer: Vec<String> = all.iter().filter(|p| is_level(p)).map(|p| stem(p)).filter(|s| s.len() > mine.len() && s.starts_with(&format!("{mine}."))).collect();
    let named = |p: &Path, s: &str| p.file_name().unwrap_or_default().to_string_lossy().starts_with(&format!("{s}."));
    all.into_iter().filter(|p| named(p, &mine) && !longer.iter().any(|l| named(p, l))).collect()
}

/// Removes the levels at `paths` from the folder `root`. All of them are looked at first: with one that is
/// not a level of the folder nothing is removed.
pub fn remove_levels(root: &Path, paths: &[String]) -> Result<Removed, String> {
    let root = root.canonicalize().map_err(|e| format!("the levels folder cannot be read: {e}"))?;
    let mut levels = vec![];
    for p in paths {
        levels.push(level_at(&root, p).ok_or_else(|| format!("not a map of the levels folder: {p}"))?);
    }
    let mut out = Removed::default();
    for at in levels {
        for f in files_of(&at) {
            let bytes = f.metadata().map(|m| m.len()).unwrap_or(0);
            std::fs::remove_file(&f).map_err(|e| format!("{}: {e}", f.file_name().unwrap_or_default().to_string_lossy()))?;
            out.bytes += bytes;
        }
        out.levels += 1;
        // The level's own folder goes with it once it is empty; the game's stays.
        if let Some(dir) = at.parent().filter(|d| d.parent().is_some_and(|up| up != root)) {
            let _ = std::fs::remove_dir(dir);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder of its own under the system's temp folder, gone with the test.
    struct Dir(PathBuf);
    impl Dir {
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn folder(files: &[&str]) -> Dir {
        static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let d = Dir(std::env::temp_dir().join(format!("heat3d-levels-{}-{}", std::process::id(), N.fetch_add(1, std::sync::atomic::Ordering::Relaxed))));
        for f in files {
            let p = d.path().join("levels").join(f);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, b"1234").unwrap();
        }
        std::fs::write(d.path().join("outside.glb"), b"1234").unwrap();
        d
    }

    fn left(d: &Dir, dir: &str) -> Vec<String> {
        let mut v: Vec<String> =
            std::fs::read_dir(d.path().join("levels").join(dir)).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
        v.sort();
        v
    }

    #[test]
    fn a_map_goes_with_what_was_written_for_it_and_no_other() {
        let d = folder(&["a/mill.glb", "a/mill.layouts.json", "a/mill.terrain.bin", "a/mill_old.glb", "a/mill.night.glb", "a/mill.night.layouts.json", "a/farm.glb"]);
        let r = remove_levels(&d.path().join("levels"), &["a/mill.glb".into()]).unwrap();
        assert_eq!(r, Removed { levels: 1, bytes: 12 });
        assert_eq!(left(&d, "a"), ["farm.glb", "mill.night.glb", "mill.night.layouts.json", "mill_old.glb"]);
    }

    #[test]
    fn a_folder_of_its_own_goes_once_empty_and_the_game_folder_stays() {
        let d = folder(&["a/mill/mill.glb", "b/farm.glb"]);
        remove_levels(&d.path().join("levels"), &["a/mill/mill.glb".into(), "b/farm.glb".into()]).unwrap();
        assert!(!d.path().join("levels/a/mill").exists());
        assert!(d.path().join("levels/a").exists() && d.path().join("levels/b").exists());
    }

    #[test]
    fn nothing_outside_the_folder_and_nothing_that_is_no_map() {
        let d = folder(&["a/mill.glb", "a/catalog.json", "loose.glb"]);
        for p in ["../outside.glb", "a/../../outside.glb", "a/catalog.json", "a", "", "/a/mill.glb", "C:/x.glb", "a\\mill.glb", "loose.glb", "a/gone.glb"] {
            // A good one beside it stays too: all or nothing.
            assert!(remove_levels(&d.path().join("levels"), &["a/mill.glb".into(), p.into()]).is_err(), "{p}");
        }
        assert_eq!(left(&d, "a"), ["catalog.json", "mill.glb"]);
        assert!(d.path().join("outside.glb").exists());
    }
}

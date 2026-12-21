//! A folder the user points at ("Add a game folder...", docs/plugins.md): which
//! games it really holds, by the programs their manifests name
//! (`detect.processes`), and the folder each of them is installed in. Files are
//! only listed, never opened or started.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};

use crate::places::wild;
use crate::{Detect, Manifest};

/// Folders this far below the chosen one are still looked into (VALORANT's program is five down, and a folder of games holds it one further).
const DEEPEST: usize = 7;
/// Files and folders looked at before it gives up: a whole drive takes seconds, not minutes.
const MOST: usize = 80_000;

/// A game found in a folder.
#[derive(Clone, Debug, PartialEq)]
pub struct Hit {
    /// The plugin's id, and the game's within it.
    pub plugin: String,
    pub game: String,
    pub name: String,
    /// Its program, and the folders it may be installed in, the likeliest first.
    pub program: PathBuf,
    pub folders: Vec<PathBuf>,
}

/// The game each program of `detect.processes` is of: all the one game's, or in a plugin of several
/// games one program a game, in the same order. None where a manifest does neither.
pub fn game_of_process(m: &Manifest, i: usize) -> Option<&crate::GameRef> {
    match m.games.len() {
        1 => m.games.first(),
        n if n == m.detect.processes.len() => m.games.get(i),
        _ => None,
    }
}

/// The first file of each of these names (lower case) below `folder`, the nearest to it first. Links are not followed.
fn find_files(folder: &Path, names: &HashSet<String>) -> HashMap<String, PathBuf> {
    let mut out = HashMap::new();
    let mut seen = 0usize;
    let mut next = VecDeque::from([(folder.to_path_buf(), 0usize)]);
    while let Some((dir, depth)) = next.pop_front() {
        let Ok(list) = std::fs::read_dir(&dir) else { continue };
        for e in list.flatten() {
            seen += 1;
            if seen > MOST {
                return out;
            }
            let Ok(kind) = e.file_type() else { continue };
            if kind.is_dir() {
                if depth < DEEPEST {
                    next.push_back((e.path(), depth + 1));
                }
            } else if kind.is_file() {
                let name = e.file_name().to_string_lossy().to_lowercase();
                if names.contains(&name) && !out.contains_key(&name) {
                    out.insert(name, e.path());
                    if out.len() == names.len() {
                        return out;
                    }
                }
            }
        }
    }
    out
}

/// The names a game's own folder goes by: Steam's, and the last part of its usual places.
fn known_names(d: &Detect) -> Vec<String> {
    let last = d.paths.iter().filter_map(|p| p.path().rsplit('/').next().map(str::to_owned));
    d.steam.iter().cloned().chain(last).filter(|n| !n.contains('{') && !n.is_empty()).collect()
}

/// Where the game with this program may be installed: the folder around the program that has the game's
/// usual name, the chosen folder itself, and the folder in it that leads to the program.
fn folders_of(d: &Detect, program: &Path, chosen: &Path) -> Vec<PathBuf> {
    let names = known_names(d);
    let mut out: Vec<PathBuf> = Vec::new();
    let mut add = |p: &Path| {
        // A drive's top is no game's folder.
        if p.parent().is_some() && !out.iter().any(|q| q == p) {
            out.push(p.to_path_buf());
        }
    };
    if let Some(p) = program.ancestors().skip(1).find(|p| p.file_name().is_some_and(|n| names.iter().any(|w| wild(w, &n.to_string_lossy())))) {
        add(p);
    }
    add(chosen);
    if let Some(first) = program.strip_prefix(chosen).ok().filter(|r| r.components().count() > 1).and_then(|r| r.components().next()) {
        add(&chosen.join(first));
    }
    out
}

/// The games of `list` that `folder` holds. A folder of several games gives each of them.
pub fn games_in(folder: &Path, list: &[Manifest]) -> Vec<Hit> {
    // A program without an ending (Linux) is any file of that name on Windows.
    let counts = |p: &str| !cfg!(windows) || p.to_lowercase().ends_with(".exe");
    let names: HashSet<String> = list.iter().flat_map(|m| &m.detect.processes).filter(|p| counts(p)).map(|p| p.to_lowercase()).collect();
    let found = find_files(folder, &names);
    let mut out: Vec<Hit> = Vec::new();
    for m in list {
        for (i, p) in m.detect.processes.iter().enumerate() {
            let (Some(program), Some(g)) = (found.get(&p.to_lowercase()), game_of_process(m, i)) else { continue };
            if out.iter().any(|h| h.plugin == m.id && h.game == g.id) {
                continue;
            }
            let folders = folders_of(&m.detect, program, folder);
            if !folders.is_empty() {
                out.push(Hit { plugin: m.id.clone(), game: g.id.clone(), name: if m.games.len() > 1 { g.name.clone() } else { m.name.clone() }, program: program.clone(), folders });
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(root: &Path, file: &str) {
        let f = root.join(file);
        std::fs::create_dir_all(f.parent().unwrap()).unwrap();
        std::fs::write(f, b"").unwrap();
    }

    #[test]
    fn a_game_is_known_by_its_program_and_not_by_the_folders_name() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let all = crate::built_in();
        std::fs::create_dir_all(root.join("World_of_Tanks_EU/replays")).unwrap();
        assert!(games_in(root, &all).is_empty(), "a folder by the name alone is no game");
        put(root, "Spiele/WoT/win64/WorldOfTanks.exe");
        let h = games_in(&root.join("Spiele/WoT"), &all);
        assert_eq!(h.len(), 1);
        assert_eq!((h[0].plugin.as_str(), h[0].game.as_str(), &h[0].folders[0]), ("wot", "wot", &root.join("Spiele/WoT")));
        // Pointed at from above: the chosen folder, then the one in it that holds the game.
        assert_eq!(games_in(&root.join("Spiele"), &all)[0].folders, [root.join("Spiele"), root.join("Spiele").join("WoT")]);
    }

    #[test]
    fn a_folder_of_games_gives_each_its_own_and_one_too_deep_goes_up() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let all = crate::built_in();
        put(root, "Games/League of Legends/Game/League of Legends.exe");
        put(root, "Games/VALORANT/live/ShooterGame/Binaries/Win64/VALORANT-Win64-Shipping.exe");
        put(root, "Games/Battlefield 4/bf4.exe");
        let h = games_in(&root.join("Games"), &all);
        let of = |g: &str| h.iter().find(|x| x.game == g).unwrap_or_else(|| panic!("{g} in {h:?}"));
        assert_eq!(of("lol").folders[0], root.join("Games").join("League of Legends"));
        assert_eq!(of("valorant").folders[0], root.join("Games").join("VALORANT"));
        assert_eq!((of("bf4").plugin.as_str(), of("bf4").name.as_str()), ("battlefield", "Battlefield 4"));
        assert_eq!(h.len(), 3);
        let deep = games_in(&root.join("Games/League of Legends/Game"), &all);
        assert_eq!(deep[0].folders[0], root.join("Games").join("League of Legends"));
    }

    #[test]
    fn every_built_in_game_can_be_told_by_a_program() {
        for m in crate::built_in().iter().filter(|m| m.kind == "game") {
            assert!(!m.detect.processes.is_empty(), "{}: no program to know it by", m.id);
            for i in 0..m.detect.processes.len() {
                assert!(game_of_process(m, i).is_some(), "{}: several games need one program each, in the games' order", m.id);
            }
            assert!(m.detect.processes.iter().any(|p| p.ends_with(".exe")), "{}", m.id);
        }
        let bf = crate::built_in().into_iter().find(|m| m.id == "battlefield").unwrap();
        for (g, p) in [("bfv", "bfv.exe"), ("bc2", "bfbc2game.exe"), ("bf1942", "bf1942.exe")] {
            let i = bf.detect.processes.iter().position(|x| x == p).unwrap();
            assert_eq!(game_of_process(&bf, i).unwrap().id, g);
        }
    }
}

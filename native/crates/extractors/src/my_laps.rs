//! The user's own recorded laps on this computer, for the Race analysis tab's list (docs/race-loading-laps.md): what
//! lies in the lap folders of the programs that record laps, by name alone. Which course, car and time each is, the
//! viewer reads from the path (`src/race/myLaps.ts`), as it does for a picked folder. Nothing is read but what the
//! user opens, and nothing is ever written or sent anywhere.
//!
//! - FH Companion's lap library (`%LOCALAPPDATA%\FHCompanion\laps`): every `<lap>.json` with its `<lap>.json.tele.gz`.
//! - `<data>/laps`: a folder of the user's own, for lap files of every other game, sorted into any folders.

use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde_json::{json, Value};

/// So many files are listed at most, and so deep: a folder that is no lap folder ends here.
const MOST: usize = 50_000;
const DEEP: usize = 8;
/// The largest lap file handed out.
const MOST_BYTES: u64 = 512 << 20;

/// The lap folders of this computer: an id of their own, and where they are. Beside the app's own data, so a test copy
/// with a folder of its own sees none of the user's.
fn places(data: &Path) -> Vec<(&'static str, PathBuf)> {
    let mut v = vec![("own", data.join("laps"))];
    if let Some(d) = data.parent() {
        v.push(("fh-companion", d.join("FHCompanion").join("laps")));
    }
    v.retain(|(_, p)| p.is_dir());
    v
}

fn lap_file(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    (n.ends_with(".json") || n.ends_with(".json.tele.gz") || n.ends_with(".ibt") || n.ends_with(".csv")) && n != "course.json"
}

fn walk(dir: &Path, rel: &str, deep: usize, out: &mut Vec<Value>) {
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        if out.len() >= MOST {
            return;
        }
        let (Ok(kind), Ok(name)) = (e.file_type(), e.file_name().into_string()) else { continue };
        let path = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
        if kind.is_dir() {
            if deep > 0 {
                walk(&e.path(), &path, deep - 1, out);
            }
        } else if kind.is_file() && lap_file(&name) {
            let Ok(m) = e.metadata() else { continue };
            let when = m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
            out.push(json!([path, m.len(), when]));
        }
    }
}

/// `{"places": [{"id": "fh-companion", "files": [["<path>", <bytes>, <changed, ms>], ..]}]}`
pub fn list(data: &Path) -> Value {
    let places: Vec<Value> = places(data)
        .into_iter()
        .map(|(id, p)| {
            let mut files = vec![];
            walk(&p, "", DEEP, &mut files);
            json!({ "id": id, "files": files })
        })
        .filter(|p| p["files"].as_array().is_some_and(|f| !f.is_empty()))
        .collect();
    json!({ "places": places })
}

/// One listed file's bytes; nothing outside the lap folders, and nothing that is no lap file.
pub fn read(data: &Path, place: &str, path: &str) -> Option<Vec<u8>> {
    let root = places(data).into_iter().find(|(id, _)| *id == place)?.1;
    let rel = Path::new(path);
    if path.contains(['\\', ':']) || !rel.components().all(|c| matches!(c, Component::Normal(_))) || !lap_file(rel.file_name()?.to_str()?) {
        return None;
    }
    // A link out of the folder is not followed either.
    let (root, full) = (root.canonicalize().ok()?, root.join(rel).canonicalize().ok()?);
    let m = std::fs::metadata(&full).ok()?;
    (full.starts_with(root) && m.is_file() && m.len() <= MOST_BYTES).then(|| std::fs::read(full).ok())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_laps_of_this_computer_and_nothing_else() {
        let dir = std::env::temp_dir().join(format!("heat3d-my-laps-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let data = dir.join("3DHeat");
        assert_eq!(list(&data), json!({ "places": [] }), "no lap folder: nothing to show");
        let car = "Made-up Ring (course_0_0_to_0_0)/A/Some Car '20 (car7)/t/untagged";
        let put = |p: PathBuf, s: &str| {
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, s).unwrap();
        };
        let fh = dir.join("FHCompanion").join("laps");
        put(fh.join(car).join("a_61.5s.json"), "{}");
        put(fh.join(car).join("a_61.5s.json.tele.gz"), "zip");
        put(fh.join("Made-up Ring (course_0_0_to_0_0)/course.json"), "{}");
        put(fh.join("notes.txt"), "mine");
        put(dir.join("FHCompanion").join("secret.json"), "no");
        put(data.join("laps/ring/one.ibt"), "ibt");
        let l = list(&data);
        let paths = |k: usize| {
            let mut v: Vec<String> = l["places"][k]["files"].as_array().unwrap().iter().map(|f| f[0].as_str().unwrap().into()).collect();
            v.sort();
            v
        };
        assert_eq!((l["places"][0]["id"].as_str(), paths(0)), (Some("own"), vec!["ring/one.ibt".to_string()]));
        assert_eq!((l["places"][1]["id"].as_str(), paths(1)), (Some("fh-companion"), vec![format!("{car}/a_61.5s.json"), format!("{car}/a_61.5s.json.tele.gz")]));
        assert_eq!(read(&data, "fh-companion", &format!("{car}/a_61.5s.json.tele.gz")).as_deref(), Some(&b"zip"[..]));
        for (place, bad) in [("fh-companion", "../secret.json"), ("fh-companion", "notes.txt"), ("fh-companion", "/x.json"), ("fh-companion", "C:/x.json"), ("fh-companion", "..\\secret.json"), ("fh-companion", ""), ("other", "ring/one.ibt"), ("own", "two.ibt")] {
            assert!(read(&data, place, bad).is_none(), "{place} {bad}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}

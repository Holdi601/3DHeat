//! What an ended app left half extracted.
//!
//! The look for new content extracts what is new by itself, and ends with the app
//! (`leash.rs`). An extractor ended in the middle of a map leaves files of it behind, and
//! its next look takes such a map for one extracted long ago. So the look notes what it is
//! about to extract (`<levels>/.heat3d-status/<tool>.adding`) and takes the note away when
//! that ended well. A note still there at the next look names the suspects: one that is not
//! new any more and that no manifest of the tool records was cut off, and is extracted again.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::content_watch::{ToolContent, STATUS_DIR};

/// The kit's manifest of what was extracted (tools/extractor-kit/app/manifest.py).
const MANIFEST: &str = ".heat3d-extract.json";
const MAX_FILE: u64 = 64 << 20;

/// Map and content ids (`content:<id>`) by game.
pub type Ids = BTreeMap<String, BTreeSet<String>>;

fn note(levels: &Path, tool: &str) -> PathBuf {
    levels.join(STATUS_DIR).join(format!("{tool}.adding"))
}

fn json(p: &Path) -> Option<Value> {
    if std::fs::metadata(p).ok()?.len() > MAX_FILE {
        return None;
    }
    serde_json::from_slice(&std::fs::read(p).ok()?).ok()
}

/// What a look found new, as `extract` takes it.
pub fn new_ids(c: &ToolContent) -> Ids {
    c.games
        .iter()
        .filter(|g| g.skipped.is_none())
        .map(|g| (g.game.clone(), g.new_maps.iter().cloned().chain(g.new_content.iter().map(|x| format!("content:{x}"))).collect::<BTreeSet<_>>()))
        .filter(|(_, ids)| !ids.is_empty())
        .collect()
}

/// Notes what is about to be extracted.
pub fn begin(levels: &Path, tool: &str, ids: &Ids) -> std::io::Result<()> {
    let f = note(levels, tool);
    std::fs::create_dir_all(f.parent().unwrap_or(levels))?;
    std::fs::write(f, serde_json::to_vec(ids)?)
}

/// Notes these too, beside what is noted already: an extract that was stopped.
pub fn add(levels: &Path, tool: &str, ids: Ids) -> std::io::Result<()> {
    let mut all = json(&note(levels, tool)).and_then(|v| serde_json::from_value::<Ids>(v).ok()).unwrap_or_default();
    for (game, ids) in ids {
        all.entry(game).or_default().extend(ids);
    }
    begin(levels, tool, &all)
}

/// The extract ended well: nothing is half done.
pub fn done(levels: &Path, tool: &str) {
    let _ = std::fs::remove_file(note(levels, tool));
}

/// The noted ids that were cut off: not new any more (files of them exist), but recorded by no manifest of the tool.
pub fn half_done(levels: &Path, tool: &str, now: &ToolContent) -> Ids {
    let Some(noted) = json(&note(levels, tool)).and_then(|v| serde_json::from_value::<Ids>(v).ok()) else { return Ids::new() };
    let new = new_ids(now);
    let recorded = recorded(levels, tool);
    noted
        .into_iter()
        .map(|(game, ids)| {
            let still = new.get(&game);
            let ids = ids.into_iter().filter(|id| !id.starts_with('-') && !recorded.contains(&id.to_lowercase()) && !still.is_some_and(|n| n.contains(id))).collect::<BTreeSet<_>>();
            (game, ids)
        })
        .filter(|(game, ids)| !game.starts_with('-') && !ids.is_empty())
        .collect()
}

/// Every id the tool's manifests record, in lower case (a manifest lies in the levels folder or one below it).
fn recorded(levels: &Path, tool: &str) -> BTreeSet<String> {
    let below = std::fs::read_dir(levels).into_iter().flatten().flatten().map(|e| e.path());
    std::iter::once(levels.to_path_buf())
        .chain(below)
        .filter_map(|d| json(&d.join(MANIFEST)))
        .filter(|m| m.get("extractor").and_then(Value::as_str).is_none_or(|x| x == tool))
        .filter_map(|m| m.get("entries").and_then(Value::as_object).map(|e| e.keys().map(|k| k.to_lowercase()).collect::<Vec<_>>()))
        .flatten()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::content_watch::GameContent;

    #[test]
    fn only_what_was_cut_off_is_half_done() {
        let dir = std::env::temp_dir().join(format!("heat3d-cut-off-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("game")).unwrap();
        let found = |maps: &[&str]| ToolContent {
            tool: "t".into(),
            games: vec![GameContent { game: "g".into(), new_maps: maps.iter().map(|x| x.to_string()).collect(), ..Default::default() }],
            ..Default::default()
        };
        assert!(half_done(&dir, "t", &found(&[])).is_empty(), "nothing noted");
        begin(&dir, "t", &new_ids(&found(&["Done", "half", "later"]))).unwrap();
        std::fs::write(dir.join("game").join(MANIFEST), r#"{"extractor":"t","entries":{"done":{}}}"#).unwrap();
        // Another tool's record of the same name does not count.
        std::fs::write(dir.join(MANIFEST), r#"{"extractor":"other","entries":{"half":{}}}"#).unwrap();
        let cut = half_done(&dir, "t", &found(&["later"]));
        assert_eq!(cut, Ids::from([("g".to_string(), BTreeSet::from(["half".to_string()]))]));
        done(&dir, "t");
        assert!(half_done(&dir, "t", &found(&["later"])).is_empty());
        // Stopped by hand, or making room for another map: noted beside what is there.
        add(&dir, "t", new_ids(&found(&["half"]))).unwrap();
        add(&dir, "t", new_ids(&found(&["other"]))).unwrap();
        assert_eq!(half_done(&dir, "t", &found(&["later"]))["g"], BTreeSet::from(["half".to_string(), "other".to_string()]));
        done(&dir, "t");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

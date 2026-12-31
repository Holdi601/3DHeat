//! The manager's own settings, in `<data>/extractors/manager.json`: whether
//! updates are installed without asking, the versions the user chose to
//! skip, whether the first-start welcome was seen, and whether new content is
//! extracted without asking (`content_watch`), and the game folders they chose
//! by hand (`folders`). Nothing else, and nothing of it
//! goes into a session or shared file.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::folders::GivenGame;
use crate::version;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    /// Updates installed by a refresh without asking (off unless the user turns it on).
    #[serde(default)]
    pub auto_update: bool,
    /// Per extractor, a release version not to offer (until a newer one is out).
    #[serde(default)]
    pub skip: BTreeMap<String, String>,
    /// The first-start welcome ("Which games do you play?") was answered or skipped.
    #[serde(default)]
    pub welcomed: bool,
    /// "Extract new content automatically" (on unless the user turns it off): the regular check
    /// extracts what is new and was never extracted. It only ever adds files; anything that would
    /// replace one waits for the user's click.
    #[serde(default = "on")]
    pub auto_extract_new: bool,
    /// The extractors the user asked for every map of. Without it only the maps of their own matches
    /// come by themselves (`my_maps`).
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub all_maps: BTreeSet<String>,
    /// The games the user showed the folder of (`folders`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub games: Vec<GivenGame>,
}

fn on() -> bool {
    true
}

impl Default for Settings {
    fn default() -> Settings {
        Settings { auto_update: false, skip: BTreeMap::new(), welcomed: false, auto_extract_new: true, all_maps: BTreeSet::new(), games: vec![] }
    }
}

impl Settings {
    /// The settings in `file`, or the defaults when there are none (or they do not read).
    pub fn load(file: &Path) -> Settings {
        let mut s: Settings = std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        s.skip.retain(|id, v| id.len() <= 64 && version::from_tag(v).as_deref() == Some(v.as_str()));
        s
    }

    /// Writes them whole (a temporary file renamed over the old one).
    pub fn save(&self, file: &Path) -> Result<(), String> {
        let tmp = file.with_extension("json.tmp");
        let text = serde_json::to_string_pretty(self).map_err(|e| e.to_string())?;
        std::fs::create_dir_all(file.parent().unwrap_or(Path::new(".")))
            .and_then(|_| std::fs::write(&tmp, text))
            .and_then(|_| std::fs::rename(&tmp, file))
            .map_err(|e| format!("cannot keep the settings: {e}"))
    }

    /// Whether `latest` of `id` is the version the user skipped.
    pub fn skipped(&self, id: &str, latest: &str) -> bool {
        self.skip.get(id).is_some_and(|v| version::compare(v, latest).is_eq())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_round_trip_and_default_off() {
        let dir = std::env::temp_dir().join(format!("heat3d-settings-{}", std::process::id()));
        let file = dir.join("manager.json");
        assert_eq!(Settings::load(&file), Settings::default());
        assert!(!Settings::default().auto_update);
        assert!(Settings::default().auto_extract_new, "new content is extracted unless the user turns it off");
        let mut s = Settings::default();
        s.skip.insert("heat3d-x".into(), "1.2.0".into());
        s.save(&file).unwrap();
        let back = Settings::load(&file);
        assert_eq!(back, s);
        assert!(back.skipped("heat3d-x", "1.2.0") && !back.skipped("heat3d-x", "1.3.0") && !back.skipped("heat3d-y", "1.2.0"));
        std::fs::write(&file, r#"{"autoUpdate":true,"skip":{"heat3d-x":"../evil"}}"#).unwrap();
        let s = Settings::load(&file);
        assert!(s.auto_update && s.skip.is_empty() && s.auto_extract_new, "a file from before the setting keeps it on");
        std::fs::write(&file, r#"{"autoExtractNew":false}"#).unwrap();
        assert!(!Settings::load(&file).auto_extract_new);
        let _ = std::fs::remove_dir_all(dir);
    }
}

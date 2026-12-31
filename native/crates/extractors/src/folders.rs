//! "Add a game folder...": a game installed where nobody looks for it
//! (docs/plugins.md). The user points at a folder; which games are in it is
//! told by the games' own programs (`heat3d_plugins::folders`). Each game's
//! extractor then has to find the game there itself (`--check`) before the
//! folder is kept, so no folder is ever used that does not hold the game. Kept
//! are the folder (`manager.json`, `games`) and, for the extractor, its own
//! setting for it (`<data>/extractors/settings/<id>.json`, `games`), the one
//! its window writes too. The folder is only read.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use heat3d_plugins::folders::{games_in, Hit};
use heat3d_plugins::Manifest;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::content_watch::under;
use crate::manager::Manager;

/// A game the user showed the folder of.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct GivenGame {
    pub plugin: String,
    pub game: String,
    pub path: PathBuf,
    /// The extractors that found the game there, and what each calls it (its `game:<key>` checks).
    #[serde(default)]
    pub tools: BTreeMap<String, Vec<String>>,
}

/// Why a folder is not used, for the page to say in its language.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Refused {
    /// Not a folder of this computer.
    NoFolder,
    /// No game 3DHeat has an extractor for is in it.
    NoGame,
    /// A game is in it, not the one asked for.
    OtherGame,
    /// The game's program is in it, but its extractor cannot read a game there.
    NotInstall,
    /// The game's extractor works at the moment.
    Busy,
    /// The choice could not be kept.
    NotKept,
}

impl Refused {
    pub fn code(self) -> &'static str {
        match self {
            Refused::NoFolder => "noFolder",
            Refused::NoGame => "noGame",
            Refused::OtherGame => "otherGame",
            Refused::NotInstall => "notInstall",
            Refused::Busy => "busy",
            Refused::NotKept => "notKept",
        }
    }

    pub fn words(self) -> &'static str {
        match self {
            Refused::NoFolder => "there is no such folder on this computer",
            Refused::NoGame => "no game that 3DHeat knows is in this folder",
            Refused::OtherGame => "that game is not in this folder",
            Refused::NotInstall => "the game cannot be read there: choose the folder it is installed in",
            Refused::Busy => "it is busy",
            Refused::NotKept => "the folder could not be kept",
        }
    }
}

/// The extractors' settings folder, where they look for it themselves.
fn tools_settings_dir() -> Option<PathBuf> {
    let var = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    let data = if cfg!(windows) {
        var("LOCALAPPDATA")?.join("3DHeat")
    } else {
        var("XDG_DATA_HOME").or_else(|| var("HOME").map(|h| h.join(".local").join("share")))?.join("3dheat")
    };
    Some(crate::own_folders::guarded(data.join("extractors").join("settings")))
}

/// An extractor's settings with some of its game folders set (or, with none, taken out); all else in them stays.
fn write_games(file: &Path, change: &BTreeMap<String, Option<String>>) -> Result<(), String> {
    let old: Value = match std::fs::read_to_string(file) {
        Ok(t) => serde_json::from_str(t.trim_start_matches('\u{feff}')).ok().filter(Value::is_object).unwrap_or_else(|| json!({})),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => json!({}),
        // There, but not to be read now: not written over.
        Err(e) => return Err(e.to_string()),
    };
    let mut v = old.clone();
    if !v["games"].is_object() {
        v["games"] = json!({});
    }
    let games = v["games"].as_object_mut().expect("just made");
    for (k, to) in change {
        match to {
            Some(p) => games.insert(k.clone(), json!(p)),
            None => games.remove(k),
        };
    }
    if v == old || (games_of(&v).is_empty() && games_of(&old).is_empty()) {
        return Ok(());
    }
    let tmp = file.with_extension("json.new");
    std::fs::create_dir_all(file.parent().unwrap_or(Path::new(".")))
        .and_then(|_| std::fs::write(&tmp, v.to_string()))
        .and_then(|_| std::fs::rename(&tmp, file))
        .map_err(|e| e.to_string())
}

fn games_of(v: &Value) -> BTreeMap<String, String> {
    v["games"].as_object().into_iter().flatten().filter_map(|(k, p)| Some((k.clone(), p.as_str()?.to_owned()))).collect()
}

fn read_games(file: &Path) -> BTreeMap<String, String> {
    std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str::<Value>(t.trim_start_matches('\u{feff}')).ok()).map(|v| games_of(&v)).unwrap_or_default()
}

fn text(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

/// A folder a user can mean: whole, there, and on a drive of this computer (no `\\server`, no device).
fn usable(path: &str) -> Option<PathBuf> {
    let t = path.trim().trim_matches('"');
    if t.is_empty() || t.len() > 1000 || t.chars().any(char::is_control) || t.starts_with("\\\\") || t.starts_with("//") {
        return None;
    }
    let p = PathBuf::from(t);
    (p.is_absolute() && p.is_dir()).then(|| p.components().collect())
}

impl Manager {
    fn tool_file(&self, id: &str) -> Option<PathBuf> {
        let dir = self.tool_settings.read().unwrap().clone().or_else(tools_settings_dir)?;
        Some(dir.join(format!("{id}.json")))
    }

    /// The extractors' settings in this folder instead of the user's: for a test's.
    pub fn set_tool_settings(&self, dir: PathBuf) {
        *self.tool_settings.write().unwrap() = Some(dir);
    }

    /// Before an extractor runs: a chosen folder that went away (an unplugged drive) is taken from it, so it looks in
    /// the usual places again, and given back once it is there. A folder chosen in its own window since stays.
    pub(crate) fn settle_folders(&self, id: &str) {
        let given = self.settings().games;
        let mine: Vec<&GivenGame> = given.iter().filter(|g| g.tools.contains_key(id)).collect();
        if mine.is_empty() {
            return;
        }
        let Some(file) = self.tool_file(id) else { return };
        let now = read_games(&file);
        let mut change = BTreeMap::new();
        for g in mine {
            let (there, path) = (g.path.is_dir(), text(&g.path));
            for k in &g.tools[id] {
                match now.get(k) {
                    None if there => drop(change.insert(k.clone(), Some(path.clone()))),
                    Some(p) if !there && *p == path => drop(change.insert(k.clone(), None)),
                    _ => {}
                }
            }
        }
        let _ = write_games(&file, &change);
    }

    /// Whether the plugin's installed extractors find `game` in one of `folders`; if so, the choice, set in their settings.
    /// With none installed yet the first folder stands, and is tried once they are (`settle_plugin`).
    async fn try_folders(&self, m: &Manifest, game: &str, folders: &[PathBuf]) -> Result<GivenGame, Refused> {
        let programs: Vec<&str> = m.programs.iter().map(|p| p.id.as_str()).filter(|id| self.installed(id).is_some()).collect();
        if programs.iter().any(|id| self.busy(id) || self.extracting(id) || self.running(id)) {
            return Err(Refused::Busy);
        }
        let mut out = GivenGame { plugin: m.id.clone(), game: game.into(), path: folders.first().ok_or(Refused::NoGame)?.clone(), tools: BTreeMap::new() };
        if programs.is_empty() {
            return Ok(out);
        }
        for folder in folders {
            for id in &programs {
                let Some(file) = self.tool_file(id) else { continue };
                let before = read_games(&file);
                // What the extractor calls its games: in a plugin of several, only the one found.
                let keys: Vec<String> = self.check(id).await.checks.iter().filter_map(|c| c.id.strip_prefix("game:").map(str::to_owned)).collect();
                let keys: Vec<String> = keys.into_iter().filter(|k| m.games.len() == 1 || k == game).collect();
                if keys.is_empty() {
                    continue;
                }
                write_games(&file, &keys.iter().map(|k| (k.clone(), Some(text(folder)))).collect()).map_err(|_| Refused::NotKept)?;
                let found = crate::content_watch::installs_of(&self.check(id).await);
                // It may say the folder above or below the chosen one; one elsewhere is another install.
                let (ok, no): (Vec<String>, Vec<String>) =
                    keys.into_iter().partition(|k| found.iter().any(|(key, p)| key == k && (under(p, folder) || under(folder, p))));
                write_games(&file, &no.iter().map(|k| (k.clone(), before.get(k).cloned())).collect()).map_err(|_| Refused::NotKept)?;
                if !ok.is_empty() {
                    out.tools.insert(id.to_string(), ok);
                }
            }
            if !out.tools.is_empty() {
                out.path = folder.clone();
                return Ok(out);
            }
        }
        Err(Refused::NotInstall)
    }

    fn keep_folder(&self, g: GivenGame) -> Result<(), Refused> {
        let ids: Vec<String> = g.tools.keys().cloned().collect();
        self.change_settings(|s| {
            s.games.retain(|o| (&o.plugin, &o.game) != (&g.plugin, &g.game));
            s.games.push(g);
        })
        .map_err(|_| Refused::NotKept)?;
        self.look_anew(&ids);
        Ok(())
    }

    /// What was known of where the games are: asked again.
    fn look_anew(&self, ids: &[String]) {
        let mut inner = self.inner.lock().unwrap();
        inner.env = None;
        for id in ids {
            inner.status.remove(id);
        }
    }

    /// Uses the games in the folder the user chose, `only` the plugin asked for where one is; the games' plugins and
    /// names, and the folder of each.
    pub async fn add_game_folder(self: &Arc<Self>, path: &str, only: Option<&str>) -> Result<Vec<Value>, Refused> {
        let folder = usable(path).ok_or(Refused::NoFolder)?;
        let list: Vec<Manifest> = self.manifests().into_iter().filter(|m| m.kind == "game" && m.supports(&self.cfg.platform)).collect();
        let looked = list.clone();
        let hits: Vec<Hit> = tokio::task::spawn_blocking(move || games_in(&folder, &looked)).await.map_err(|_| Refused::NoFolder)?;
        if hits.is_empty() {
            return Err(Refused::NoGame);
        }
        let hits: Vec<Hit> = hits.into_iter().filter(|h| only.is_none_or(|p| p == h.plugin)).collect();
        if hits.is_empty() {
            return Err(Refused::OtherGame);
        }
        let mut added = Vec::new();
        let mut why = Refused::NotInstall;
        for h in &hits {
            let Some(m) = list.iter().find(|m| m.id == h.plugin) else { continue };
            match self.try_folders(m, &h.game, &h.folders).await {
                Ok(g) => {
                    let (path, tried) = (text(&g.path), !g.tools.is_empty());
                    self.keep_folder(g)?;
                    added.push(json!({ "plugin": h.plugin, "game": h.game, "name": h.name, "path": path, "checked": tried }));
                }
                Err(e) => why = e,
            }
        }
        if added.is_empty() { Err(why) } else { Ok(added) }
    }

    /// Once a plugin's extractors are installed: they are shown the folder chosen before they were.
    pub(crate) async fn settle_plugin(&self, m: &Manifest) {
        for g in self.settings().games.into_iter().filter(|g| g.plugin == m.id && g.path.is_dir()) {
            if m.programs.iter().all(|p| self.installed(&p.id).is_none() || g.tools.contains_key(&p.id)) {
                continue;
            }
            if let Ok(g) = self.try_folders(m, &g.game, std::slice::from_ref(&g.path)).await {
                let _ = self.keep_folder(g);
            }
        }
    }

    /// Forgets the folders chosen for a plugin: its games are looked for in the usual places again.
    pub fn forget_game_folders(&self, pid: &str) -> Result<(), String> {
        let (gone, stay): (Vec<GivenGame>, Vec<GivenGame>) = self.settings().games.into_iter().partition(|g| g.plugin == pid);
        let ids: Vec<String> = gone.iter().flat_map(|g| g.tools.keys().cloned()).collect();
        if ids.iter().any(|id| self.busy(id) || self.extracting(id) || self.running(id)) {
            return Err(Refused::Busy.words().into());
        }
        for g in &gone {
            for (id, keys) in &g.tools {
                let Some(file) = self.tool_file(id) else { continue };
                let now = read_games(&file);
                let mine = keys.iter().filter(|k| now.get(*k) == Some(&text(&g.path)));
                write_games(&file, &mine.map(|k| (k.clone(), None)).collect())?;
            }
        }
        self.change_settings(|s| s.games = stay)?;
        self.look_anew(&ids);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_extractors_other_settings_stay() {
        let dir = std::env::temp_dir().join(format!("heat3d-folders-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let file = dir.join("settings").join("heat3d-x.json");
        let set = |k: &str, v: Option<&str>| BTreeMap::from([(k.to_string(), v.map(str::to_owned))]);
        write_games(&file, &set("a", None)).unwrap();
        assert!(!file.exists(), "nothing to say, nothing written");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, r#"{"levels":"D:/l","games":{"b":"D:/b"}}"#).unwrap();
        write_games(&file, &set("a", Some("D:/a"))).unwrap();
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(v, json!({ "levels": "D:/l", "games": { "a": "D:/a", "b": "D:/b" } }));
        // Saved by an editor with a mark at its start: read all the same.
        std::fs::write(&file, "\u{feff}{\"levels\":\"D:/l\",\"games\":{\"b\":\"D:/b\"}}").unwrap();
        assert_eq!(read_games(&file), BTreeMap::from([("b".to_string(), "D:/b".to_string())]));
        write_games(&file, &set("a", Some("D:/a"))).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&std::fs::read_to_string(&file).unwrap()).unwrap(), v);
        write_games(&file, &set("a", None)).unwrap();
        assert_eq!(read_games(&file), BTreeMap::from([("b".to_string(), "D:/b".to_string())]));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn only_a_folder_of_this_computer_is_looked_into() {
        for bad in ["", "relative/folder", "\\\\server\\share", "//server/share", "\\\\.\\C:", "C:/no/such/folder/here"] {
            assert_eq!(usable(bad), None, "{bad}");
        }
        let here = std::env::temp_dir();
        assert!(usable(&format!("\"{}\"", here.display())).is_some(), "as Windows copies a path");
    }
}

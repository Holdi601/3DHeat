//! The game plugins of 3DHeat (docs/plugins.md).
//!
//! A plugin is everything 3DHeat can do for one game: its maps or courses, its
//! catalogue (vehicles, weapons, gadgets), its models, and its replays or
//! telemetry. It is one program (an extractor, released on GitHub) with a
//! manifest, `plugin.json`, beside it in the release archive. The manifest
//! says what the program does and how it is called; the Extractors manager
//! (`heat3d-extractors`) and the Library read it and drive the program by it.
//!
//! The manifests of the known plugins are built in (`src/plugins/manifests/` of
//! the viewer): they are used until an installed release brings its own, and
//! they are the only programs and repositories ever downloaded (with the
//! pinned index, `src/extractors/extractors.json`). A game whose work was once
//! split over two programs lists the older one as `legacy`, `until` the main
//! program's version that took the work over: the manager then needs only the
//! main program and tidies the old one away.
//!
//! Nothing here writes or sends anything: it reads manifests, and looks at
//! the folders of this machine to find the games and their replay folders.

#![forbid(unsafe_code)]

use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

pub mod folders;
pub mod places;

pub use places::{wild, Env};

include!(concat!(env!("OUT_DIR"), "/builtin.rs"));

/// The platforms a plugin can name.
pub const PLATFORMS: &[&str] = &["windows-x64", "linux-x64", "macos-arm64"];
/// The placeholders a verb's arguments may hold.
pub const ARGS: &[&str] = &["{input}", "{out}", "{maps}", "{levels}", "{game}"];
/// The verbs every extractor of the shared kit answers (tools/extractor-kit).
pub const VERBS: &[&str] = &["check", "status", "extract", "convert", "info", "catalog", "models", "checkNew"];

/// A plugin's manifest, `plugin.json`. Fields an older 3DHeat does not know are ignored.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    /// `3dheat-plugin`.
    pub format: String,
    /// The manifest's own format version: 1.
    pub version: u32,
    /// The oldest 3DHeat this release of the plugin works with; an older one does not install it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app: Option<String>,
    /// The plugin's id: `warthunder`, `r6`, ...
    pub id: String,
    pub name: String,
    /// `game` (one game, or a family of them) or `tool` (for many games).
    #[serde(default = "game_kind")]
    pub kind: String,
    /// What it does for the player, in a line.
    #[serde(default)]
    pub what: String,
    /// The games it is for, by the ids the viewer and the Library use (`bf6`, `lol`, ...).
    pub games: Vec<GameRef>,
    pub platforms: Vec<String>,
    /// A PNG beside the program in the release archive.
    #[serde(default)]
    pub icon: Option<String>,
    /// The program first that is not `legacy` is the plugin's main program.
    pub programs: Vec<Program>,
    /// Programs of other plugins this one uses (a racing game's laps come from `heat3d-gamecapture`).
    #[serde(default)]
    pub companions: Vec<String>,
    pub capabilities: Capabilities,
    #[serde(default)]
    pub replays: Vec<ReplaySpec>,
    #[serde(default)]
    pub new_content: Option<NewContent>,
    #[serde(default)]
    pub requirements: Vec<Requirement>,
    #[serde(default)]
    pub detect: Detect,
}

fn game_kind() -> String {
    "game".into()
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct GameRef {
    pub id: String,
    pub name: String,
}

/// One program of a plugin.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Program {
    /// The program's id in the pinned index, `heat3d-...`.
    pub id: String,
    /// `owner/name` on GitHub; must be the pinned index's for that id.
    pub repo: String,
    /// A program whose work the main program took over from version `until` on.
    #[serde(default)]
    pub legacy: bool,
    #[serde(default)]
    pub until: Option<String>,
    /// How each verb is called: the arguments after the program, with placeholders (`ARGS`).
    #[serde(default)]
    pub verbs: BTreeMap<String, Vec<String>>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Capabilities {
    /// Maps, levels or courses into the levels folder (`status` + `extract`).
    #[serde(default)]
    pub maps: Option<Capability>,
    /// Vehicles, weapons, gadgets (`catalog`).
    #[serde(default)]
    pub catalogue: Option<Capability>,
    /// Model packs (`models`).
    #[serde(default)]
    pub models: Option<Capability>,
    /// Replays, demos or telemetry into match tables (`convert`, `info`), or recorded live.
    #[serde(default)]
    pub replays: Option<Capability>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Capability {
    /// The program that does it (one of `programs`, or a companion).
    pub program: String,
    /// The verb that does it, where it is not the capability's usual one.
    #[serde(default)]
    pub verb: Option<String>,
    /// Recorded while playing (telemetry), not converted from a file.
    #[serde(default)]
    pub live: bool,
    /// Done from the program's own window only (asks for a lap or a file).
    #[serde(default)]
    pub manual: bool,
}

/// The kinds of work a plugin can do.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cap {
    Maps,
    Catalogue,
    Models,
    Replays,
}

impl Cap {
    pub const ALL: [Cap; 4] = [Cap::Maps, Cap::Catalogue, Cap::Models, Cap::Replays];

    pub fn as_str(self) -> &'static str {
        match self {
            Cap::Maps => "maps",
            Cap::Catalogue => "catalogue",
            Cap::Models => "models",
            Cap::Replays => "replays",
        }
    }
}

/// Where a game keeps its replays, which ones they are, and the converter that reads them.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct ReplaySpec {
    /// The game's id (one of `games`).
    pub game: String,
    /// The format's name as the Library calls it (`wrpl`, `dem`, `ue-replay`, ...).
    pub format: String,
    /// File names, `*.wrpl`.
    pub patterns: Vec<String>,
    /// Where the game writes them (`places`).
    #[serde(default)]
    pub folders: Vec<Place>,
    pub converter: Converter,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Converter {
    /// The converter names a converted match carries (`manifest.converter.name`).
    pub names: Vec<String>,
    /// What it writes: `parquet`, `3dheat`.
    #[serde(default)]
    pub output: String,
    /// Matches converted by this version or later need no new conversion; without it, any
    /// output older than the installed program is converted again.
    #[serde(default)]
    pub current_from: Option<String>,
}

/// A folder, on every system or on some (`windows`, `linux`, `macos`).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(untagged)]
pub enum Place {
    Any(String),
    On { path: String, os: Vec<String> },
}

impl Place {
    pub fn path(&self) -> &str {
        match self {
            Place::Any(p) | Place::On { path: p, .. } => p,
        }
    }

    pub fn on(&self, os: &str) -> bool {
        match self {
            Place::Any(_) => true,
            Place::On { os: list, .. } => list.iter().any(|o| o == os),
        }
    }
}

/// How new maps or content are looked for in the background.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NewContent {
    pub verb: String,
    pub every_hours: u32,
    /// Only while none of `detect.processes` runs.
    #[serde(default)]
    pub while_game_closed: bool,
    /// The map states extracted without asking, where the user turned that on (`new`).
    #[serde(default)]
    pub auto_extract: Vec<String>,
}

/// What the program needs; its `--check --json` reports each by `id`.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Requirement {
    pub id: String,
    pub label: String,
    /// The program sees to it itself (copies a library from the game, makes a folder).
    #[serde(default)]
    pub auto: bool,
}

/// How the manager tells whether the game is on this computer, before anything is installed.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Detect {
    /// Folder names under `steamapps/common` of any Steam library.
    #[serde(default)]
    pub steam: Vec<String>,
    /// Folders or files (`places`).
    #[serde(default)]
    pub paths: Vec<Place>,
    /// The game's process names (for "only while the game is closed").
    #[serde(default)]
    pub processes: Vec<String>,
}

// ------------------------------------------------------------------ checks

fn plain(s: &str, max: usize, extra: &[u8]) -> bool {
    !s.is_empty() && s.len() <= max && s.bytes().all(|b| b.is_ascii_alphanumeric() || extra.contains(&b))
}

/// `heat3d-...`, lower case.
pub fn program_id_ok(s: &str) -> bool {
    s.starts_with("heat3d-") && plain(s, 64, b"-") && !s.bytes().any(|b| b.is_ascii_uppercase())
}

fn repo_ok(s: &str) -> bool {
    matches!(s.split_once('/'), Some((o, n)) if plain(o, 100, b"-_.") && plain(n, 100, b"-_.") && o != ".." && n != "..")
}

fn arg_ok(a: &str) -> bool {
    if a.len() > 200 || a.chars().any(char::is_control) {
        return false;
    }
    let mut rest = a;
    while let Some(i) = rest.find('{') {
        let Some(j) = rest[i..].find('}') else { return false };
        if !ARGS.contains(&&rest[i..i + j + 1]) {
            return false;
        }
        rest = &rest[i + j + 1..];
    }
    !rest.contains('}')
}

fn pattern_ok(p: &str) -> bool {
    plain(p, 64, b"*?._-") && !p.contains("..")
}

impl Manifest {
    /// Reads and checks a manifest.
    pub fn parse(text: &str) -> Result<Manifest, String> {
        let m: Manifest = serde_json::from_str(text).map_err(|e| format!("plugin manifest: {e}"))?;
        m.check().map_err(|e| format!("plugin manifest {}: {e}", m.id))?;
        Ok(m)
    }

    fn check(&self) -> Result<(), String> {
        if self.format != "3dheat-plugin" || self.version != 1 {
            return Err("not a version 1 plugin manifest".into());
        }
        if self.app.as_deref().is_some_and(|v| parse_version(v).is_none()) {
            return Err("app is the oldest 3DHeat version it works with".into());
        }
        if !plain(&self.id, 40, b"-") || self.id.bytes().any(|b| b.is_ascii_uppercase()) {
            return Err("a bad id".into());
        }
        if self.name.trim().is_empty() || self.name.len() > 80 || self.what.len() > 300 {
            return Err("a bad name".into());
        }
        if !matches!(self.kind.as_str(), "game" | "tool") {
            return Err("kind is game or tool".into());
        }
        if self.games.is_empty() || self.games.iter().any(|g| !plain(&g.id, 40, b"-") || g.name.is_empty() || g.name.len() > 80) {
            return Err("a bad game".into());
        }
        if self.platforms.is_empty() || self.platforms.iter().any(|p| !PLATFORMS.contains(&p.as_str())) {
            return Err("a bad platform".into());
        }
        if self.icon.as_deref().is_some_and(|i| !plain(i, 64, b"-_.") || !i.ends_with(".png") || i.starts_with('.')) {
            return Err("the icon is a PNG file's name".into());
        }
        let mut seen = std::collections::HashSet::new();
        for p in &self.programs {
            if !program_id_ok(&p.id) || !seen.insert(p.id.as_str()) || !repo_ok(&p.repo) {
                return Err(format!("a bad program {}", p.id));
            }
            if p.legacy != p.until.is_some() || p.until.as_deref().is_some_and(|u| parse_version(u).is_none()) {
                return Err(format!("{}: a legacy program names the version that took it over (until)", p.id));
            }
            for (verb, args) in &p.verbs {
                if !plain(verb, 32, b"") || args.is_empty() && verb != "check" || args.iter().any(|a| !arg_ok(a)) {
                    return Err(format!("{}: a bad verb {verb}", p.id));
                }
            }
        }
        if !self.programs.iter().any(|p| !p.legacy) {
            return Err("no main program".into());
        }
        if self.companions.iter().any(|c| !program_id_ok(c) || seen.contains(c.as_str())) {
            return Err("a bad companion".into());
        }
        for cap in Cap::ALL {
            let Some(c) = self.capability(cap) else { continue };
            let own = self.programs.iter().find(|p| p.id == c.program);
            if own.is_none() && !self.companions.contains(&c.program) {
                return Err(format!("{}: no such program {}", cap.as_str(), c.program));
            }
            if let (Some(p), Some(v)) = (own, &c.verb) {
                if !p.verbs.contains_key(v) {
                    return Err(format!("{}: {} has no verb {v}", cap.as_str(), p.id));
                }
            }
        }
        for r in &self.replays {
            if !self.games.iter().any(|g| g.id == r.game) || !plain(&r.format, 32, b"-") {
                return Err(format!("replays: a bad game or format {}", r.format));
            }
            if r.patterns.is_empty() || r.patterns.iter().any(|p| !pattern_ok(p)) {
                return Err(format!("replays {}: bad patterns", r.format));
            }
            if r.folders.iter().any(|f| !places::place_ok(f)) {
                return Err(format!("replays {}: a bad folder", r.format));
            }
            if r.converter.names.is_empty() || r.converter.names.iter().any(|n| !plain(n, 64, b"-_.")) {
                return Err(format!("replays {}: a bad converter", r.format));
            }
            if r.converter.current_from.as_deref().is_some_and(|v| parse_version(v).is_none()) {
                return Err(format!("replays {}: currentFrom is a version", r.format));
            }
        }
        if let Some(n) = &self.new_content {
            if !plain(&n.verb, 32, b"") || n.every_hours == 0 || n.auto_extract.iter().any(|s| !matches!(s.as_str(), "new" | "changed" | "outdated")) {
                return Err("a bad newContent".into());
            }
        }
        if self.requirements.iter().any(|r| !plain(&r.id, 64, b"-_.") || r.label.len() > 200) {
            return Err("a bad requirement".into());
        }
        if self.detect.steam.iter().any(|s| s.is_empty() || s.len() > 120 || s.contains(['/', '\\']) || s == "..")
            || self.detect.paths.iter().any(|p| !places::place_ok(p))
            || self.detect.processes.iter().any(|p| !plain(p, 80, b"-_. "))
        {
            return Err("a bad detect".into());
        }
        Ok(())
    }

    /// The plugin's main program: the first that is not legacy.
    pub fn main(&self) -> &Program {
        self.programs.iter().find(|p| !p.legacy).expect("checked: a main program")
    }

    pub fn program(&self, id: &str) -> Option<&Program> {
        self.programs.iter().find(|p| p.id == id)
    }

    pub fn capability(&self, cap: Cap) -> Option<&Capability> {
        let c = &self.capabilities;
        match cap {
            Cap::Maps => c.maps.as_ref(),
            Cap::Catalogue => c.catalogue.as_ref(),
            Cap::Models => c.models.as_ref(),
            Cap::Replays => c.replays.as_ref(),
        }
    }

    pub fn caps(&self) -> Vec<&'static str> {
        Cap::ALL.iter().filter(|c| self.capability(**c).is_some()).map(|c| c.as_str()).collect()
    }

    /// Whether the main program, at the version `version_of` gives it, does `legacy`'s work.
    pub fn covered(&self, legacy: &Program, version_of: &dyn Fn(&str) -> Option<String>) -> bool {
        match (&legacy.until, version_of(&self.main().id)) {
            (Some(until), Some(v)) => compare_versions(&v, until) != Ordering::Less,
            _ => false,
        }
    }

    /// The programs needed now: the main program and the legacy ones it does not cover yet. A main
    /// program of which no version is known (none installed, no release out) is left out while
    /// legacy programs still do its work.
    pub fn needed(&self, version_of: &dyn Fn(&str) -> Option<String>) -> Vec<&Program> {
        let main = self.main();
        let legacy: Vec<&Program> = self.programs.iter().filter(|p| p.legacy && !self.covered(p, version_of)).collect();
        let mut out = Vec::new();
        if version_of(&main.id).is_some() || legacy.is_empty() {
            out.push(main);
        }
        out.extend(legacy);
        out
    }

    /// Legacy programs the main program covers now: to be removed once it is installed.
    pub fn retired(&self, version_of: &dyn Fn(&str) -> Option<String>) -> Vec<&Program> {
        self.programs.iter().filter(|p| p.legacy && self.covered(p, version_of)).collect()
    }

    /// The program doing `cap` now (a covered legacy program's work goes to the main program).
    pub fn program_for(&self, cap: Cap, version_of: &dyn Fn(&str) -> Option<String>) -> Option<&str> {
        let c = self.capability(cap)?;
        match self.program(&c.program) {
            Some(p) if p.legacy && self.covered(p, version_of) => Some(self.main().id.as_str()),
            _ => Some(c.program.as_str()),
        }
    }

    /// The arguments of `verb` for `program`, placeholders as written.
    pub fn verb(&self, program: &str, verb: &str) -> Option<&[String]> {
        self.program(program)?.verbs.get(verb).map(Vec::as_slice)
    }

    pub fn supports(&self, platform: &str) -> bool {
        self.platforms.iter().any(|p| p == platform)
    }
}

/// The built-in manifests, in file order. They are checked by this crate's tests; one that does
/// not read is left out.
pub fn built_in() -> Vec<Manifest> {
    BUILT_IN.iter().filter_map(|(_, text)| Manifest::parse(text).ok()).collect()
}

// ------------------------------------------------------------------ installed programs

/// `<data>/extractors/<id>`: where the manager installs a program.
pub fn program_root(data: &Path, id: &str) -> PathBuf {
    data.join("extractors").join(id)
}

/// The installed version of a program: `current` names it and its program file is there.
pub fn installed_version(data: &Path, id: &str) -> Option<String> {
    if !program_id_ok(id) {
        return None;
    }
    let root = program_root(data, id);
    let v = std::fs::read_to_string(root.join("current")).ok()?;
    let v = v.trim().trim_start_matches(['v', 'V']).to_string();
    if parse_version(&v).is_none() {
        return None;
    }
    let exe = root.join(&v).join(id).join(if cfg!(windows) { format!("{id}.exe") } else { id.to_string() });
    exe.is_file().then_some(v)
}

/// The folder an installed program's files are in (`<data>/extractors/<id>/<version>/<id>`).
pub fn installed_dir(data: &Path, id: &str) -> Option<PathBuf> {
    let v = installed_version(data, id)?;
    Some(program_root(data, id).join(v).join(id))
}

/// The manifest an installed program brought (`plugin.json` beside it), if it reads.
pub fn installed_manifest(data: &Path, id: &str) -> Option<Manifest> {
    let f = installed_dir(data, id)?.join("plugin.json");
    let text = std::fs::read_to_string(f).ok().filter(|t| t.len() <= 256 << 10)?;
    Manifest::parse(&text).ok()
}

/// Whether an installed manifest may stand for a built-in one: the same plugin, and only programs
/// and companions the built-in one names (an install never widens what is downloaded).
pub fn may_replace(built_in: &Manifest, installed: &Manifest) -> bool {
    installed.id == built_in.id
        && installed.programs.iter().all(|p| built_in.program(&p.id).is_some_and(|b| b.repo == p.repo))
        && installed.companions.iter().all(|c| built_in.companions.contains(c))
}

/// The manifest in force for `m`: the installed main program's own (else a legacy program's), where
/// it may replace the built-in one; else the built-in one.
pub fn effective_one(data: &Path, m: &Manifest) -> Manifest {
    for p in std::iter::once(m.main()).chain(m.programs.iter().filter(|p| p.legacy)) {
        if let Some(own) = installed_manifest(data, &p.id) {
            if may_replace(m, &own) {
                return own;
            }
        }
    }
    m.clone()
}

/// Every plugin's manifest in force on this machine.
pub fn effective(data: &Path) -> Vec<Manifest> {
    built_in().iter().map(|m| effective_one(data, m)).collect()
}

// ------------------------------------------------------------------ versions

/// `1.2.3` (a `v` before it allowed) as numbers; `None` for anything else.
pub fn parse_version(v: &str) -> Option<Vec<u64>> {
    let v = v.trim().trim_start_matches(['v', 'V']);
    let core = v.split(['-', '+']).next()?;
    let parts: Option<Vec<u64>> = core.split('.').map(|p| if p.is_empty() || p.len() > 9 { None } else { p.parse().ok() }).collect();
    parts.filter(|p| !p.is_empty() && p.len() <= 4)
}

/// Dotted versions compared number by number; what does not read counts as 0.
pub fn compare_versions(a: &str, b: &str) -> Ordering {
    let (x, y) = (parse_version(a).unwrap_or_default(), parse_version(b).unwrap_or_default());
    for i in 0..x.len().max(y.len()) {
        let o = x.get(i).copied().unwrap_or(0).cmp(&y.get(i).copied().unwrap_or(0));
        if o != Ordering::Equal {
            return o;
        }
    }
    Ordering::Equal
}

/// A verb's arguments with the placeholders filled; `{maps}` expands to many.
pub fn fill(args: &[String], input: Option<&str>, out: Option<&str>, maps: &[String], levels: Option<&str>, game: Option<&str>) -> Vec<String> {
    let mut v = Vec::new();
    for a in args {
        if a == "{maps}" {
            v.extend(maps.iter().cloned());
            continue;
        }
        v.push(
            a.replace("{input}", input.unwrap_or(""))
                .replace("{out}", out.unwrap_or(""))
                .replace("{levels}", levels.unwrap_or(""))
                .replace("{game}", game.unwrap_or("")),
        );
    }
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_built_in_manifest_reads() {
        assert!(BUILT_IN.len() >= 20);
        for (file, text) in BUILT_IN {
            let m = Manifest::parse(text).unwrap_or_else(|e| panic!("{file}: {e}"));
            assert_eq!(format!("{}.json", m.id), *file);
            assert!(m.programs.iter().all(|p| p.repo.starts_with("Holdi601/3DHeat-")), "{file}");
            // Never a tool that stays on this machine.
            assert!(m.programs.iter().all(|p| !p.id.contains("fetch")), "{file}");
            if m.capabilities.maps.as_ref().is_some_and(|c| !c.manual) {
                let p = m.program_for(Cap::Maps, &|_| None).unwrap();
                assert!(m.verb(p, "status").is_some() && m.verb(p, "extract").is_some(), "{file}: maps need status and extract");
            }
            for r in &m.replays {
                let p = m.program_for(Cap::Replays, &|_| None).unwrap();
                assert!(m.verb(p, "convert").is_some(), "{file}: {} needs convert", r.format);
            }
        }
        let ids: Vec<String> = built_in().into_iter().map(|m| m.id).collect();
        assert_eq!(ids.len(), BUILT_IN.len());
    }

    #[test]
    fn legacy_programs_until_the_main_one_takes_over() {
        let all = built_in();
        let r6 = all.iter().find(|m| m.id == "r6").unwrap();
        let names = |v: Vec<&Program>| v.iter().map(|p| p.id.clone()).collect::<Vec<_>>();
        // The replay program at 0.7.0: both are needed, maps by the old one.
        let old = |id: &str| (id == "heat3d-r6").then(|| "0.7.0".to_string());
        assert_eq!(names(r6.needed(&old)), ["heat3d-r6", "heat3d-r6-maps"]);
        assert_eq!(r6.program_for(Cap::Maps, &old), Some("heat3d-r6-maps"));
        assert!(r6.retired(&old).is_empty());
        // From 0.8.0 on, one program does all; the old one is retired.
        let new = |id: &str| (id == "heat3d-r6").then(|| "0.8.0".to_string());
        assert_eq!(names(r6.needed(&new)), ["heat3d-r6"]);
        assert_eq!(r6.program_for(Cap::Maps, &new), Some("heat3d-r6"));
        assert_eq!(names(r6.retired(&new)), ["heat3d-r6-maps"]);
        // Dota before the joined program is out: the two old ones.
        let dota = all.iter().find(|m| m.id == "dota2").unwrap();
        let none = |id: &str| (id != "heat3d-dota").then(|| "0.4.0".to_string());
        assert_eq!(names(dota.needed(&none)), ["heat3d-dota-maps", "heat3d-dota-replay"]);
        assert_eq!(dota.program_for(Cap::Replays, &none), Some("heat3d-dota-replay"));
        let joined = |_: &str| Some("0.5.0".to_string());
        assert_eq!(names(dota.needed(&joined)), ["heat3d-dota"]);
        assert_eq!(dota.program_for(Cap::Replays, &joined), Some("heat3d-dota"));
        assert_eq!(dota.verb("heat3d-dota", "convert").unwrap()[0], "convert");
        // A plugin of one program: that one, released or not.
        let wt = all.iter().find(|m| m.id == "warthunder").unwrap();
        assert_eq!(names(wt.needed(&|_| None)), ["heat3d-warthunder"]);
    }

    #[test]
    fn bad_manifests_are_refused() {
        let ok = BUILT_IN.iter().find(|(f, _)| *f == "warthunder.json").unwrap().1;
        assert!(Manifest::parse(ok).is_ok());
        for (from, to) in [
            ("\"version\": 1", "\"version\": 2"),
            ("\"id\": \"warthunder\"", "\"id\": \"War Thunder\""),
            ("\"Holdi601/3DHeat-Ext-WarThunder\"", "\"https://evil.example/x\""),
            ("\"id\": \"heat3d-warthunder\"", "\"id\": \"../x\""),
            ("\"{input}\"", "\"{home}\""),
            ("\"*.wrpl\"", "\"../*.wrpl\""),
            ("\"{steam:War Thunder}/Replays\"", "\"{steam:War Thunder}/../../x\""),
            ("\"{steam:War Thunder}/Replays\"", "\"{nope}/Replays\""),
            ("\"icon-64.png\"", "\"../icon.png\""),
            ("\"windows-x64\",", "\"windows-arm\","),
        ] {
            let bad = ok.replacen(from, to, 1);
            assert_ne!(bad, ok, "{from}");
            assert!(Manifest::parse(&bad).is_err(), "{to}");
        }
        // A field this version does not know is ignored.
        let newer = ok.replacen("\"kind\": \"game\",", "\"kind\": \"game\", \"somethingNew\": {\"x\": 1},", 1);
        assert!(Manifest::parse(&newer).is_ok());
        let needs = ok.replacen("\"kind\": \"game\",", "\"kind\": \"game\", \"app\": \"1.4.0\",", 1);
        assert_eq!(Manifest::parse(&needs).unwrap().app.as_deref(), Some("1.4.0"));
        assert!(Manifest::parse(&needs.replace("1.4.0", "new")).is_err());
    }

    #[test]
    fn an_installed_manifest_stands_in_only_for_its_own_plugin() {
        let dir = tempfile::tempdir().unwrap();
        let all = built_in();
        let r6 = all.iter().find(|m| m.id == "r6").unwrap();
        let root = program_root(dir.path(), "heat3d-r6");
        let prog = root.join("0.8.0").join("heat3d-r6");
        std::fs::create_dir_all(&prog).unwrap();
        std::fs::write(prog.join(if cfg!(windows) { "heat3d-r6.exe" } else { "heat3d-r6" }), b"x").unwrap();
        std::fs::write(root.join("current"), "0.8.0").unwrap();
        assert_eq!(installed_version(dir.path(), "heat3d-r6").as_deref(), Some("0.8.0"));
        // The joined release's own manifest: one program, maps and replays.
        let mut own = r6.clone();
        own.programs.retain(|p| !p.legacy);
        own.programs[0].verbs.insert("status".into(), vec!["status".into(), "--json".into()]);
        own.programs[0].verbs.insert("extract".into(), vec!["extract".into(), "{maps}".into(), "--progress-json".into()]);
        own.capabilities.maps.as_mut().unwrap().program = "heat3d-r6".into();
        std::fs::write(prog.join("plugin.json"), serde_json::to_string(&own).unwrap()).unwrap();
        let e = effective_one(dir.path(), r6);
        assert_eq!(e.programs.len(), 1);
        assert_eq!(e.program_for(Cap::Maps, &|_| None), Some("heat3d-r6"));
        // One that names a repository the built-in one does not is not taken.
        own.programs[0].repo = "Someone/Else".into();
        std::fs::write(prog.join("plugin.json"), serde_json::to_string(&own).unwrap()).unwrap();
        assert_eq!(effective_one(dir.path(), r6), *r6);
    }

    #[test]
    fn versions_and_fill() {
        assert_eq!(compare_versions("0.2.10", "0.2.9"), Ordering::Greater);
        assert_eq!(compare_versions("v1.0", "1.0.0"), Ordering::Equal);
        assert!(parse_version("1.2.x").is_none() && parse_version("").is_none());
        let args: Vec<String> = ["extract", "--game", "{game}", "{maps}", "-o", "{levels}"].map(String::from).to_vec();
        assert_eq!(fill(&args, None, None, &["a".into(), "b".into()], Some("L"), Some("wt")), ["extract", "--game", "wt", "a", "b", "-o", "L"]);
    }
}

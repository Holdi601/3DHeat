//! New content: the regular check of every installed extractor for new maps,
//! courses, vehicles, weapons and the like in the user's games
//! (docs/extractors.md, "New content").
//!
//! On start (after a short delay, unless a check ran in the last half hour) and
//! every 6 hours after (or what a plugin's manifest asks, `newContent.everyHours`),
//! each installed extractor is asked, at low priority and without a window:
//!
//! - `check-new --json [--auto-extract] [--game KEY]`, the kit's unattended
//!   check (tools/extractor-kit), with `--auto-extract` while the setting
//!   "Extract new content automatically" is on (`Settings::auto_extract_new`,
//!   on by default) and a plain look found something new. It only adds: what would replace files is listed in
//!   `replace_maps` / `replace_content` and waits for the user's click. The
//!   result is the tool's status file, `<levels>/.heat3d-status/<id>.json`.
//! - a tool from before that verb (its `--help` does not name it): `status --json`,
//!   nothing extracted.
//!
//! Before a tool is even started, each of its games is looked at, cheaply: is a
//! program running from the game's folder (the folder its last `--check --json`
//! named) or one the plugin's manifest names (`detect.processes`), or is the game
//! updating (Steam's app manifest, or a file of the install written in the last
//! ten minutes)? Such a game is left out (`--game` for the others); if all are,
//! the tool is not started and is looked at again in half an hour.
//!
//! The tools come from the pinned index (what the manager installed); their
//! plugin's manifest (built in, or the installed release's own `plugin.json`,
//! as plugins.rs reads them) adds the game's process names and its interval,
//! or says the program is a `legacy` one whose work its plugin's main program
//! does now (then it is not asked). The manifest also says how the program is
//! asked: `verbs.checkNew` (its arguments) or `newContent.verb: "checkNew"`
//! means `check-new` without starting the program for its `--help` first; a
//! `status` verb is the fallback when `--help` names neither. Where the
//! program's own check names no game folder, the manifest's `detect` (Steam
//! folders, paths) finds it, so the game is still looked at (running?
//! updating?) and the program still asked.
//!
//! What it keeps, `<data>/extractors/content.json`: when each tool was asked, how,
//! and which notices the user put away (one per set: a new set shows again). Two
//! 3DHeat windows share it, and a lock file lets only one of them check at a time.
//!
//! One look at a time: a round holds a lock in the manager's folder and one in the levels
//! folder, so a second window, or an app with a data folder of its own, waits. A program
//! started here is on a leash (`leash.rs`): idle priority, and it ends with the app. While
//! the page plays a match or shares a session (`POST /content/quiet`, said again every
//! half minute) no round begins, and one under way is held still, not ended. An app
//! started hidden for a test never looks by itself (`automatic`).
//!
//! What the notices offer (2026-12-23, after an app's older extractors had replaced maps newer ones
//! made): an entry a newer extractor than the installed one made (its record, `.heat3d-extract.json`,
//! or the tool's own `status --json`) is never offered to be replaced, only told (`newer`); an Update
//! whose look after it finds the same set with the same tool version and game build is put away by
//! itself and told once (`again`); a game that runs or updates offers nothing until it is done
//! (`waiting`). The manager's extracts wait their turn while the tool is busy, and the state says how
//! far one is (`progress`, `queued`).
//!
//! Served by `route` as `GET /content`, `POST /content/quiet[?why=playing|session]`, `POST /content/check[?id=]`,
//! `POST /content/dismiss?key=&sig=`, `POST /content/settings?autoExtractNew=0|1`.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::cut_off;
use crate::manager::{Check, Manager};
use crate::maps::Status;

/// Where the tools write their status files, under the levels folder.
pub const STATUS_DIR: &str = ".heat3d-status";
pub const STATUS_FORMAT: &str = "3dheat-content-status";
/// What the state answers with.
pub const STATE_FORMAT: &str = "3dheat-content-state";
const SAVED_FORMAT: &str = "3dheat-content-watch";

const HOUR: u64 = 3600;
/// A game's install counts as updating while one of its top files is younger than this.
const RECENT_WRITE: u64 = 600;
const MAX_STATUS_FILE: u64 = 8 << 20;
const MAX_IDS: usize = 5000;
const MAX_HELP_OUT: usize = 64 << 10;
/// How long `check-new` may take: a plain look, and one that extracts what is new.
const LOOK_TIMEOUT: Duration = Duration::from_secs(20 * 60);
const EXTRACT_TIMEOUT: Duration = Duration::from_secs(6 * 3600);
/// How long a page's "keep still" holds without being said again (the page closed, or stopped).
const QUIET_FOR: Duration = Duration::from_secs(90);

/// Why the look keeps still: what the page is doing.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Quiet {
    /// A match (or a lap) plays.
    Playing,
    /// Others are in the session.
    Session,
}

/// Whether this app looks by itself: not one started hidden for a test (`HEAT3D_HIDDEN_WINDOW`), nor with
/// `HEAT3D_NO_CONTENT_WATCH` set.
pub fn automatic(env: impl Fn(&str) -> Option<std::ffi::OsString>) -> bool {
    let set = |k: &str| env(k).is_some_and(|v| !v.is_empty() && v != "0");
    !set("HEAT3D_HIDDEN_WINDOW") && !set("HEAT3D_NO_CONTENT_WATCH")
}

pub(crate) fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn clip(s: &str, n: usize) -> String {
    s.chars().filter(|c| !c.is_control()).take(n).collect()
}

/// A game key, map or content id as a tool names it: plain, and never taken for an option.
fn key_ok(s: &str) -> bool {
    !s.is_empty() && s.len() <= 200 && !s.starts_with('-') && !s.chars().any(char::is_control)
}

// ------------------------------------------------------------------ the schedule

/// When the tools are asked. Times are seconds since 1970 (`now` is given, so a test runs a fake clock).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Schedule {
    /// After the app starts, how long it waits before the first round (the app's own start goes first).
    pub first_delay: u64,
    /// The interval of a tool whose manifest names none.
    pub every: u64,
    /// On start, a tool asked less than this long ago is not asked again (another window just did).
    pub start_gap: u64,
    /// A tool skipped (its game running or updating, the tool busy) is asked again after this.
    pub retry: u64,
}

impl Default for Schedule {
    fn default() -> Schedule {
        Schedule { first_delay: 90, every: 6 * HOUR, start_gap: HOUR / 2, retry: HOUR / 2 }
    }
}

/// When a tool was last asked, as the schedule needs it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Last {
    pub at: Option<u64>,
    /// It was skipped then (asked again after `retry`).
    pub skipped: bool,
}

impl Schedule {
    /// When the tool is next due: `started` is when this app started watching, `every` the tool's interval.
    pub fn due_at(&self, started: u64, last: Last, every: u64) -> u64 {
        let first = started + self.first_delay;
        let Some(at) = last.at else { return first };
        let wait = if last.skipped { self.retry.min(every) } else { every };
        let regular = at.saturating_add(wait);
        // Asked before this app started: due on start unless that was only just now.
        let on_start = if at < started { at.saturating_add(self.start_gap).max(first) } else { regular };
        regular.min(on_start).max(first)
    }

    /// Whether the tool is due at `now`.
    pub fn due(&self, started: u64, now: u64, last: Last, every: u64) -> bool {
        // A last time well ahead of the clock (the clock was set back): due now.
        if last.at.is_some_and(|at| at > now + HOUR) {
            return now >= started + self.first_delay;
        }
        now >= self.due_at(started, last, every)
    }

    /// How long to sleep before looking again: until the first tool is due, at least 30 s and
    /// at most 10 minutes (a machine that slept wakes up with the wall clock ahead).
    pub fn sleep_for(&self, started: u64, now: u64, tools: &[(Last, u64)]) -> u64 {
        let next = tools.iter().map(|(l, e)| self.due_at(started, *l, *e)).min().unwrap_or(now + 600);
        next.saturating_sub(now).clamp(30, 600)
    }
}

// ------------------------------------------------------------------ plugins and verbs

/// How a tool is asked.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Verb {
    /// `check-new --json`: the kit's unattended check, which may extract what is new.
    CheckNew,
    /// `status --json`: a tool from before `check-new`; nothing is extracted.
    Status,
}

/// What a tool's `--help` says it answers to.
pub fn verb_from_help(stdout: &[u8]) -> Option<Verb> {
    let t = String::from_utf8_lossy(stdout);
    if t.lines().any(|l| l.split_whitespace().any(|w| w == "check-new")) {
        Some(Verb::CheckNew)
    } else if t.lines().any(|l| l.contains("status --json") || l.split_whitespace().nth(1) == Some("status")) {
        Some(Verb::Status)
    } else {
        None
    }
}

/// What a plugin's manifest says about the regular check of one of its programs.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PluginInfo {
    pub name: Option<String>,
    /// A legacy program its plugin's main program took the work over from: not asked.
    pub legacy: bool,
    /// Nothing to look for: neither `newContent` nor maps, a catalogue or models.
    pub nothing: bool,
    pub every_hours: Option<u64>,
    /// The game's process names (lower case), for "only while the game is closed".
    pub processes: Vec<String>,
    /// `Some(CheckNew)`: the manifest says the program answers `check-new` (no `--help` asked).
    pub verb: Option<Verb>,
    /// The manifest's own arguments for `check-new` (`verbs.checkNew`), else the kit's.
    pub check_new: Option<Vec<String>>,
    /// The manifest names a `status` verb: asked with it when `--help` names neither verb.
    pub status: bool,
    /// The plugin's id and how its game is found on this machine (`detect`), for a program
    /// whose own check names no game folder.
    pub game: String,
    pub detect: heat3d_plugins::Detect,
}

/// The regular check's view of `man` for its program `id`; `needed`: the programs the plugin needs now.
pub fn plugin_info(man: &heat3d_plugins::Manifest, id: &str, needed: &[String]) -> Option<PluginInfo> {
    let prog = man.program(id)?;
    let caps = &man.capabilities;
    // `newContent` speaks for the plugin's main program.
    let main = !prog.legacy && man.main().id == id;
    Some(PluginInfo {
        name: Some(clip(&man.name, 100)),
        legacy: prog.legacy && !needed.iter().any(|n| n == id),
        nothing: man.new_content.is_none() && caps.maps.is_none() && caps.catalogue.is_none() && caps.models.is_none(),
        every_hours: man.new_content.as_ref().map(|n| u64::from(n.every_hours).clamp(1, 24 * 7)),
        processes: man.detect.processes.iter().filter(|p| !p.is_empty() && p.len() <= 200 && !p.contains(['/', '\\'])).take(64).map(|p| p.to_lowercase()).collect(),
        verb: (prog.verbs.contains_key("checkNew") || main && man.new_content.as_ref().is_some_and(|n| n.verb == "checkNew")).then_some(Verb::CheckNew),
        check_new: prog.verbs.get("checkNew").filter(|a| a.first().is_some_and(|f| f == "check-new")).cloned(),
        status: prog.verbs.contains_key("status") || main && man.new_content.as_ref().is_some_and(|n| n.verb == "status"),
        game: man.id.clone(),
        detect: man.detect.clone(),
    })
}

// ------------------------------------------------------------------ is the game running or updating?

/// The programs running on this machine: their exe paths and file names (lower case).
#[derive(Clone, Debug, Default)]
pub struct Procs {
    pub exes: Vec<PathBuf>,
    pub names: Vec<String>,
}

/// The programs running now, by their exe paths (`procs`: nothing but which programs run is read).
pub fn processes() -> Procs {
    let exes = crate::procs::exe_paths();
    let names = exes.iter().filter_map(|e| e.file_name()).map(|n| n.to_string_lossy().to_lowercase()).collect();
    Procs { exes, names }
}

fn norm(p: &Path) -> String {
    let s = p.to_string_lossy().replace('\\', "/");
    let s = s.strip_prefix("//?/").unwrap_or(&s).trim_end_matches('/').to_string();
    if cfg!(windows) {
        s.to_lowercase()
    } else {
        s
    }
}

/// Whether `exe` sits in the folder `root` (or below it).
pub fn under(exe: &Path, root: &Path) -> bool {
    let (e, r) = (norm(exe), norm(root));
    !r.is_empty() && (e == r || e.starts_with(&format!("{r}/")))
}

/// The game folders a `--check --json` found: its `game:<key>` lines that are ok name the folder.
pub fn installs_of(check: &Check) -> Vec<(String, PathBuf)> {
    check
        .checks
        .iter()
        .filter(|c| c.ok)
        .filter_map(|c| {
            let key = c.id.strip_prefix("game:")?;
            let p = PathBuf::from(c.detail.trim());
            (key_ok(key) && p.is_absolute()).then(|| (key.to_string(), p))
        })
        .collect()
}

/// A Steam game updating: its app manifest's `StateFlags` is not 4 (fully installed), or a download of it waits.
fn steam_updating(install: &Path) -> bool {
    let Some(dir) = install.ancestors().find(|d| {
        d.parent().is_some_and(|c| c.file_name().is_some_and(|n| n.eq_ignore_ascii_case("common")))
            && d.parent().and_then(Path::parent).is_some_and(|s| s.file_name().is_some_and(|n| n.eq_ignore_ascii_case("steamapps")))
    }) else {
        return false;
    };
    let (Some(name), Some(apps)) = (dir.file_name().map(|n| n.to_string_lossy().to_lowercase()), dir.parent().and_then(Path::parent)) else { return false };
    let Ok(list) = std::fs::read_dir(apps) else { return false };
    for f in list.flatten().take(2000) {
        let n = f.file_name().to_string_lossy().to_string();
        let Some(appid) = n.strip_prefix("appmanifest_").and_then(|r| r.strip_suffix(".acf")) else { continue };
        let Ok(text) = std::fs::read_to_string(f.path()) else { continue };
        let field = |k: &str| {
            text.lines().find_map(|l| {
                let mut parts = l.split('"').filter(|p| !p.trim().is_empty());
                (parts.next()?.eq_ignore_ascii_case(k)).then(|| parts.next().map(str::to_string)).flatten()
            })
        };
        if field("installdir").is_some_and(|d| d.to_lowercase() == name) {
            return field("StateFlags").is_some_and(|s| s.trim() != "4") || apps.join("downloading").join(appid).exists();
        }
    }
    false
}

/// A file or folder at the top of the install written in the last `within` seconds.
fn recently_written(install: &Path, now: SystemTime, within: u64) -> bool {
    let Ok(list) = std::fs::read_dir(install) else { return false };
    let limit = now.checked_sub(Duration::from_secs(within)).unwrap_or(UNIX_EPOCH);
    list.flatten().take(5000).any(|e| e.metadata().and_then(|m| m.modified()).is_ok_and(|t| t > limit))
}

/// Whether a program (other than this one) runs from the folder `install`.
pub(crate) fn runs_from(install: &Path, procs: &Procs) -> bool {
    let me = std::env::current_exe().ok();
    procs.exes.iter().any(|e| under(e, install) && me.as_deref().is_none_or(|m| norm(m) != norm(e)))
}

/// Why a game is left alone now: `running` (a program runs from its folder, or one of the
/// plugin's process names), `updating` (Steam says so, or its files were just written), else none.
pub fn game_busy(install: &Path, procs: &Procs, names: &[String], at: SystemTime) -> Option<&'static str> {
    if runs_from(install, procs) || procs.names.iter().any(|n| names.contains(n)) {
        return Some("running");
    }
    if steam_updating(install) || recently_written(install, at, RECENT_WRITE) {
        return Some("updating");
    }
    None
}

// ------------------------------------------------------------------ results

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Failed {
    pub id: String,
    pub detail: String,
}

/// One game of a tool's status file (or of its `status --json`, for an older tool).
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GameContent {
    pub game: String,
    pub label: String,
    pub found: bool,
    pub build: Option<String>,
    pub build_changed: bool,
    /// `running` or `updating`: not looked at this time.
    pub skipped: Option<String>,
    /// Maps (or courses) never extracted: adding them replaces nothing.
    pub new_maps: Vec<String>,
    /// Maps extracted before whose game files changed: extracting them again replaces files.
    pub replace_maps: Vec<String>,
    /// Content entries (`catalog`, `models`, ...) never extracted, and those that would be replaced.
    pub new_content: Vec<String>,
    pub replace_content: Vec<String>,
    /// Items the install holds that the extracted catalogue lacks, by kind (`vehicle`, `weapon`, ...;
    /// at most 50 a kind), and how many in all.
    pub new_items: BTreeMap<String, Vec<String>>,
    pub new_item_count: u64,
    /// What the check extracted by itself (new only), and what failed.
    pub auto_extracted: Vec<String>,
    pub failed: Vec<Failed>,
    /// Taken out of the replace lists here (`hold_back`): made by a newer extractor than the one
    /// installed, so never offered to be made again by the older one (map ids, `content:<id>`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub made_newer: Vec<String>,
    /// Taken out of the lists here (`hold_back`): its files are there, made by a version nothing tells
    /// (no record, or files newer than it), so neither extracted by itself nor offered.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub made_unknown: Vec<String>,
    /// Which version made an entry of the replace lists, where an older tool's `status --json` says so
    /// (map ids, `content:<id>`).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub made_by: BTreeMap<String, String>,
}

/// What one tool found, as the last check left it.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ToolContent {
    pub tool: String,
    pub tool_version: Option<String>,
    /// When the tool wrote it (ISO 8601, as the tool wrote it).
    pub at: Option<String>,
    pub games: Vec<GameContent>,
}

fn ids(v: Option<&Value>, prefix: Option<&str>) -> Vec<String> {
    v.and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(|s| clip(s, 200))
                .filter_map(|s| match prefix {
                    Some(p) => s.strip_prefix(p).map(str::to_string),
                    None => Some(s),
                })
                .filter(|s| key_ok(s))
                .take(MAX_IDS)
                .collect()
        })
        .unwrap_or_default()
}

/// Reads a status file (`<levels>/.heat3d-status/<tool>.json`) of the tool `tool`.
pub fn parse_status_file(bytes: &[u8], tool: &str) -> Result<ToolContent, String> {
    let v: Value = serde_json::from_slice(bytes).map_err(|_| "the status file is not readable".to_string())?;
    if v.get("format").and_then(Value::as_str) != Some(STATUS_FORMAT) || v.get("version").and_then(Value::as_u64) != Some(1) {
        return Err("not a version 1 status file".into());
    }
    if v.get("tool").and_then(Value::as_str) != Some(tool) {
        return Err("the status file is another tool's".into());
    }
    let s = |v: &Value, k: &str, n: usize| v.get(k).and_then(Value::as_str).map(|x| clip(x, n));
    let games = v
        .get("games")
        .and_then(Value::as_array)
        .map(|a| a.as_slice())
        .unwrap_or_default()
        .iter()
        .take(64)
        .filter_map(|g| {
            let game = s(g, "game", 200).filter(|k| key_ok(k))?;
            let items = g.get("items");
            let new_items: BTreeMap<String, Vec<String>> = items
                .and_then(|i| i.get("new"))
                .and_then(Value::as_object)
                .map(|o| {
                    o.iter()
                        .take(32)
                        .filter(|(k, _)| key_ok(k) && k.len() <= 40)
                        .map(|(k, v)| (k.clone(), ids(Some(v), None).into_iter().take(50).collect::<Vec<_>>()))
                        .filter(|(_, v)| !v.is_empty())
                        .collect()
                })
                .unwrap_or_default();
            let listed: u64 = new_items.values().map(|v| v.len() as u64).sum();
            let failed = g
                .get("failed")
                .and_then(Value::as_array)
                .map(|a| a.iter().take(200).map(|f| Failed { id: s(f, "id", 200).unwrap_or_default(), detail: s(f, "detail", 600).unwrap_or_default() }).collect())
                .unwrap_or_default();
            Some(GameContent {
                label: s(g, "label", 200).unwrap_or_else(|| game.clone()),
                game,
                found: g.get("found").and_then(Value::as_bool).unwrap_or(false),
                build: g.get("build").and_then(|b| b.as_str().map(|x| clip(x, 100)).or_else(|| b.as_u64().map(|n| n.to_string()))),
                build_changed: g.get("build_changed").and_then(Value::as_bool).unwrap_or(false),
                skipped: s(g, "skipped", 16).filter(|x| x == "running" || x == "updating"),
                new_maps: ids(g.get("new_maps"), None),
                replace_maps: ids(g.get("replace_maps"), None),
                new_content: ids(g.get("new_content"), Some("content:")),
                replace_content: ids(g.get("replace_content"), Some("content:")),
                new_item_count: items.and_then(|i| i.get("new_count")).and_then(Value::as_u64).unwrap_or(listed).max(listed),
                new_items,
                auto_extracted: ids(g.get("auto_extracted"), None),
                failed,
                ..Default::default()
            })
        })
        .collect();
    Ok(ToolContent { tool: tool.into(), tool_version: s(&v, "toolVersion", 64), at: s(&v, "at", 40), games })
}

/// What an older tool's `status --json` says, in the same form (it extracts nothing by itself).
pub fn from_map_status(tool: &str, s: &Status) -> ToolContent {
    let games = s
        .games
        .iter()
        .map(|g| {
            let of = |list: &[crate::maps::MapLine], states: &[&str]| list.iter().filter(|m| states.contains(&m.state.as_str())).map(|m| m.id.clone()).collect::<Vec<_>>();
            let replaced = |m: &&crate::maps::MapLine| m.state == "changed" || m.state == "outdated";
            let made_by = g.maps.iter().filter(replaced).filter_map(|m| Some((m.id.clone(), m.extracted_version.clone()?)))
                .chain(g.content.iter().filter(replaced).filter_map(|m| Some((format!("content:{}", m.id), m.extracted_version.clone()?))))
                .collect();
            GameContent {
                game: g.game.clone(),
                label: g.label.clone(),
                found: g.found,
                build: g.build.clone(),
                new_maps: of(&g.maps, &["new"]),
                replace_maps: of(&g.maps, &["changed", "outdated"]),
                new_content: of(&g.content, &["new"]),
                replace_content: of(&g.content, &["changed", "outdated"]),
                made_by,
                ..Default::default()
            }
        })
        .collect();
    ToolContent { tool: tool.into(), tool_version: s.version.clone(), at: None, games }
}

// ------------------------------------------------------------------ made by a newer extractor

/// The kit's record of what a tool extracted, `<levels>[/<folder>]/.heat3d-extract.json`.
pub const EXTRACT_RECORD: &str = ".heat3d-extract.json";
const MAX_RECORD: u64 = 64 << 20;

/// One entry of a record: the version that made it, the game's build then, when (seconds since 1970)
/// and the files it wrote (relative to the levels folder).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Entry {
    pub version: String,
    pub build: Option<String>,
    pub at: Option<u64>,
    pub outputs: Vec<String>,
}

/// One record: its folder's name, its tool, and its entries (map id or `content:<id>`, lower case).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Record {
    pub folder: String,
    pub extractor: Option<String>,
    pub entries: HashMap<String, Entry>,
}

/// `2026-12-23T00:06:24Z` as seconds since 1970.
fn iso_secs(s: &str) -> Option<u64> {
    let b = s.as_bytes();
    if b.len() < 19 || b[4] != b'-' || b[7] != b'-' || b[10] != b'T' {
        return None;
    }
    let n = |r: std::ops::Range<usize>| s.get(r)?.parse::<i64>().ok();
    let (y, m, d, hh, mm, ss) = (n(0..4)?, n(5..7)?, n(8..10)?, n(11..13)?, n(14..16)?, n(17..19)?);
    // Days from the civil date (H. Hinnant's algorithm).
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    u64::try_from(days * 86_400 + hh * 3600 + mm * 60 + ss).ok()
}

/// Reads a record (`folder`: the name of the folder it lies in, "" for the levels folder itself).
pub fn parse_record(folder: &str, bytes: &[u8]) -> Option<Record> {
    let v: Value = serde_json::from_slice(bytes).ok()?;
    let entries = v.get("entries")?.as_object()?;
    Some(Record {
        folder: folder.to_string(),
        extractor: v.get("extractor").and_then(Value::as_str).map(|x| clip(x, 200)),
        entries: entries
            .iter()
            .take(100_000)
            .filter_map(|(k, e)| {
                let version = clip(e.get("extractor_version").and_then(Value::as_str)?, 64);
                let build = e.get("game_build").and_then(|b| b.as_str().map(|x| clip(x, 100)).or_else(|| b.as_u64().map(|n| n.to_string())));
                let at = e.get("extracted_at").and_then(Value::as_str).and_then(iso_secs);
                let outputs = e.get("outputs").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).take(64).map(|o| clip(o, 400)).collect()).unwrap_or_default();
                Some((k.to_lowercase(), Entry { version, build, at, outputs }))
            })
            .collect(),
    })
}

/// Letters and digits only, lower case: a game key against a folder's name.
fn plain(s: &str) -> String {
    s.chars().filter(char::is_ascii_alphanumeric).map(|c| c.to_ascii_lowercase()).collect()
}

/// The record entry of `tool` for `id` (a map id or `content:<id>`) of `game`, whose build now is `build`.
/// Where several of the tool's records hold the id (one tool, several games), the one in the game's own
/// folder decides, else the one made on the game's current build, else the newest (so an older tool is
/// never offered to replace what a newer one may have made).
pub fn pick<'a>(records: &'a [Record], tool: &str, game: &str, build: Option<&str>, id: &str) -> Option<&'a Entry> {
    let id = id.to_lowercase();
    let held: Vec<(&Record, &Entry)> = records.iter().filter(|r| r.extractor.as_deref().is_none_or(|x| x == tool)).filter_map(|r| r.entries.get(&id).map(|e| (r, e))).collect();
    if held.len() <= 1 {
        return held.first().map(|(_, e)| *e);
    }
    let g = plain(game);
    if let Some((_, e)) = held.iter().find(|(r, _)| !g.is_empty() && plain(&r.folder) == g) {
        return Some(e);
    }
    let same_build: Vec<_> = held.iter().filter(|(_, e)| build.is_some() && e.build.as_deref() == build).collect();
    if same_build.len() == 1 {
        return Some(same_build[0].1);
    }
    held.iter().map(|(_, e)| *e).max_by(|a, b| heat3d_plugins::compare_versions(&a.version, &b.version))
}

/// Which version of `tool` made `id` of `game`, by the records (`pick`).
pub fn made_with(records: &[Record], tool: &str, game: &str, build: Option<&str>, id: &str) -> Option<String> {
    pick(records, tool, game, build, id).map(|e| e.version.clone())
}

/// A file of the entry written well after the record says it was made (an hour and more): something
/// else made it later, so the record's version says nothing about it.
pub fn rewritten(levels: &Path, e: &Entry) -> bool {
    let Some(at) = e.at else { return false };
    e.outputs.iter().filter(|o| !o.contains("..") && !Path::new(o).is_absolute()).any(|o| {
        std::fs::metadata(levels.join(o)).and_then(|m| m.modified()).ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).is_some_and(|t| t.as_secs() > at + HOUR)
    })
}

/// What made an entry, as far as can be told.
#[derive(Clone, Debug, PartialEq)]
pub enum Made {
    Version(String),
    /// Its files are there, but nothing says which version made them (no record, or files newer than it).
    Unknown,
}

/// Whether `made` is a newer version than `installed` (both have to read as versions).
pub fn newer_than(made: &str, installed: &str) -> bool {
    heat3d_plugins::parse_version(made).is_some()
        && heat3d_plugins::parse_version(installed).is_some()
        && heat3d_plugins::compare_versions(made, installed) == std::cmp::Ordering::Greater
}

/// Takes out of the lists what the installed tool (`installed`) must not make again (2026-12-23: an
/// app's older tools replaced maps newer ones had made):
/// - to replace: what a newer version made (`made_newer`), and what an unknown version made (`made_unknown`:
///   files newer than their record, or no record and no version from the tool at all);
/// - "new": what is there already without a record (`exists`), also `made_unknown`: never extracted by
///   itself, never offered as new.
///
/// `made(game, id)` says what made an entry (map id or `content:<id>`); else the tool's own answer
/// (`made_by`). Made by another but older version stays offered.
pub fn hold_back(c: &mut ToolContent, installed: &str, made: impl Fn(&GameContent, &str) -> Option<Made>, exists: impl Fn(&GameContent, &str) -> bool) {
    for g in &mut c.games {
        let (mut newer, mut unknown) = (vec![], vec![]);
        let view = g.clone();
        let mut keep = |id: String| match made(&view, &id).or_else(|| view.made_by.get(&id).cloned().map(Made::Version)) {
            Some(Made::Unknown) => {
                unknown.push(id);
                false
            }
            Some(Made::Version(v)) if newer_than(&v, installed) => {
                newer.push(id);
                false
            }
            Some(Made::Version(_)) => true,
            // Nothing names it (no record, no version from the tool): what made its files is unknown.
            None => {
                unknown.push(id);
                false
            }
        };
        g.replace_maps.retain(|id| keep(id.clone()));
        g.replace_content.retain(|id| keep(format!("content:{id}")));
        g.new_maps.retain(|id| {
            let there = exists(&view, id);
            if there {
                unknown.push(id.clone());
            }
            !there
        });
        g.made_newer.extend(newer);
        g.made_unknown.extend(unknown);
    }
}

/// The names of what lies in the levels folder (lower case), by the folder right below it ("" for the files
/// beside those folders).
#[derive(Clone, Debug, Default)]
pub struct Names(BTreeMap<String, BTreeSet<String>>);

impl Names {
    /// Whether something named `id` lies there that may be `tool`'s for `game`. A folder another tool keeps its
    /// record in is that tool's: two racing games have a `monza` each, and the one's says nothing about the other's.
    pub fn has(&self, records: &[Record], tool: &str, game: &str, id: &str) -> bool {
        let id = id.to_lowercase();
        let others = |folder: &str| {
            let theirs = |r: &&Record| r.folder.to_lowercase() == folder;
            !folder.is_empty()
                && plain(folder) != plain(game)
                && records.iter().any(|r| theirs(&r) && r.extractor.as_deref().is_some_and(|x| x != tool))
                && !records.iter().any(|r| theirs(&r) && r.extractor.as_deref().is_none_or(|x| x == tool))
        };
        self.0.iter().any(|(folder, names)| names.contains(&id) && !others(folder))
    }
}

/// Every `.glb` file's name without its extension and every folder's name, three folders deep below each
/// game's folder (not the packs).
pub fn level_names(levels: &Path) -> Names {
    fn walk(d: &Path, depth: u32, top: &str, out: &mut Names, budget: &mut usize) {
        let Ok(list) = std::fs::read_dir(d) else { return };
        for e in list.flatten() {
            if *budget == 0 {
                return;
            }
            *budget -= 1;
            let p = e.path();
            let name = e.file_name().to_string_lossy().to_lowercase();
            if p.is_dir() {
                if depth == 0 && (name.starts_with('.') || name == "model-packs" || name == "figure-packs" || name == "node_modules") {
                    continue;
                }
                let below = if depth == 0 { name.clone() } else { top.to_string() };
                if depth < 4 {
                    walk(&p, depth + 1, &below, out, budget);
                }
                if depth > 0 {
                    out.0.entry(below).or_default().insert(name);
                }
            } else if let Some(stem) = name.strip_suffix(".glb") {
                out.0.entry(top.to_string()).or_default().insert(stem.to_string());
            }
        }
    }
    let mut out = Names::default();
    walk(levels, 0, "", &mut out, &mut 200_000);
    out
}

/// The records in the levels folder and the folders right below it.
fn read_records(levels: &Path, cache: &mut HashMap<PathBuf, (SystemTime, u64, Option<Record>)>) -> Vec<Record> {
    let below = std::fs::read_dir(levels).into_iter().flatten().flatten().take(5000).map(|e| e.path());
    let mut out = vec![];
    let mut alive = BTreeSet::new();
    for d in std::iter::once(levels.to_path_buf()).chain(below) {
        let f = d.join(EXTRACT_RECORD);
        let Ok(meta) = std::fs::metadata(&f) else { continue };
        let (Ok(t), len) = (meta.modified(), meta.len()) else { continue };
        if len > MAX_RECORD {
            continue;
        }
        alive.insert(f.clone());
        if let Some((ct, cl, r)) = cache.get(&f) {
            if *ct == t && *cl == len {
                out.extend(r.clone());
                continue;
            }
        }
        let folder = if d == levels { String::new() } else { d.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default() };
        let r = std::fs::read(&f).ok().and_then(|b| parse_record(&folder, &b));
        cache.insert(f, (t, len, r.clone()));
        out.extend(r);
    }
    cache.retain(|k, _| alive.contains(k));
    out
}

// ------------------------------------------------------------------ notices

/// One thing to tell the user: what is new in a game, and what a click does.
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
    /// `<tool>:<game>:<kind>`; with `sig`, what "Not now" puts away.
    pub key: String,
    pub tool: String,
    pub game: String,
    pub label: String,
    /// `maps` (new maps or courses), `content` (a new catalogue or model pack), `items` (new
    /// vehicles, weapons ... in the install), `replace` (extracted ones whose game files
    /// changed), `added` (what the check extracted by itself). Told only, never with a button:
    /// `newer` (made by a newer extractor than the one installed: left as they are), `again` (updated,
    /// and the look after it found the same: this version cannot read those), `waiting` (the game runs
    /// or updates: what it offered waits until it is done, `waits`).
    pub kind: &'static str,
    pub count: u64,
    /// A few of the ids (the first 12), for the list under the line.
    pub ids: Vec<String>,
    /// The kinds of new items (`vehicle`, `weapon`, ...).
    pub item_kinds: Vec<String>,
    /// The click replaces files: it needs the user's own "Update" button.
    pub replaces: bool,
    /// The extract to start (`POST /extract/<tool>` with this as the body), or none for a notice that only tells.
    pub action: Option<Value>,
    pub sig: String,
    /// A `waiting` notice: `running` or `updating`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waits: Option<String>,
}

fn sig(parts: &[&str], list: &[String]) -> String {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p.as_bytes());
        h.update([0]);
    }
    let mut l: Vec<&String> = list.iter().collect();
    l.sort();
    for x in l {
        h.update(x.as_bytes());
        h.update([0]);
    }
    crate::verify::hex(&h.finalize())[..16].to_string()
}

/// The notices of one tool's result, without those the user put away (`seen`: key -> sig).
pub fn notices(c: &ToolContent, seen: &BTreeMap<String, String>) -> Vec<Notice> {
    let mut out = vec![];
    for g in c.games.iter().filter(|g| g.found) {
        let mut push = |kind: &'static str, count: usize, list: &[String], item_kinds: Vec<String>, replaces: bool, action: Option<Value>, salt: &str| {
            if count == 0 {
                return;
            }
            let key = format!("{}:{}:{kind}", c.tool, g.game);
            let sig = sig(&[kind, &count.to_string(), salt], list);
            if seen.get(&key) == Some(&sig) {
                return;
            }
            out.push(Notice {
                key,
                tool: c.tool.clone(),
                game: g.game.clone(),
                label: g.label.clone(),
                kind,
                count: count as u64,
                ids: list.iter().take(12).cloned().collect(),
                item_kinds,
                replaces,
                action,
                sig,
                waits: None,
            });
        };
        // By name where some of what the tool calls new is there already: "new" to it would replace those files.
        let left_alone = g.made_unknown.iter().any(|id| !id.starts_with("content:"));
        let maps = if left_alone { json!({ "game": g.game, "maps": g.new_maps }) } else { json!({ "game": g.game, "new": true }) };
        push("maps", g.new_maps.len(), &g.new_maps, vec![], false, Some(maps), "");
        push("content", g.new_content.len(), &g.new_content, vec![], false, Some(json!({ "game": g.game, "content": g.new_content })), "");
        // New vehicles, weapons ... reach the catalogue by extracting it again (that replaces it).
        let items: Vec<String> = g.new_items.values().flatten().cloned().collect();
        let item_action = (!g.replace_content.is_empty()).then(|| json!({ "game": g.game, "content": g.replace_content }));
        let items_take_content = item_action.is_some() && g.new_item_count > 0;
        push("items", g.new_item_count as usize, &items, g.new_items.keys().cloned().collect(), item_action.is_some(), item_action, "");
        let content = if items_take_content { vec![] } else { g.replace_content.clone() };
        let replace: Vec<String> = g.replace_maps.iter().chain(content.iter()).cloned().collect();
        push("replace", replace.len(), &replace, vec![], true, Some(json!({ "game": g.game, "maps": g.replace_maps, "content": content })), "");
        push("added", g.auto_extracted.len(), &g.auto_extracted, vec![], false, None, c.at.as_deref().unwrap_or(""));
        push("newer", g.made_newer.len(), &g.made_newer, vec![], false, None, "");
        push("unknown", g.made_unknown.len(), &g.made_unknown, vec![], false, None, "");
    }
    out
}

/// What an Update was tried on: the notice's set then, with the tool's version and the game's build.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Tried {
    pub sig: String,
    pub tool_version: Option<String>,
    pub build: Option<String>,
    /// When that extract ended (seconds since 1970): only a look after it counts.
    pub at: u64,
}

/// After an Update: a notice whose set the look after it (`looked`: when the tool was last asked, and
/// answered) found the same, with the same tool version and game build, is put away by itself and
/// said once as `again` ("extracted again; N could not be read by this version"). Anything else
/// changed (the game, the tool, the set): the notice is offered as before.
pub fn settle(list: Vec<Notice>, tried: &BTreeMap<String, Tried>, version: Option<&str>, build_of: impl Fn(&str) -> Option<String>, looked: Option<u64>, seen: &BTreeMap<String, String>) -> Vec<Notice> {
    list.into_iter()
        .filter_map(|n| {
            let same = n.action.is_some()
                && tried.get(&n.key).is_some_and(|t| t.sig == n.sig && t.tool_version.as_deref() == version && t.build == build_of(&n.game) && looked.is_some_and(|l| l >= t.at));
            if !same {
                return Some(n);
            }
            let key = format!("{}:again", n.key);
            let sig = sig(&["again", &n.count.to_string(), &n.sig], &[]);
            (seen.get(&key) != Some(&sig)).then(|| Notice { key, kind: "again", replaces: false, action: None, sig, ..n })
        })
        .collect()
}

/// Games that run or update (`busy`: game -> `running` / `updating`): what their notices offered waits,
/// told as one `waiting` notice per game, no button (the result may be one from before the game
/// changed, 2026-12-23).
pub fn wait_for_games(list: Vec<Notice>, busy: &BTreeMap<String, String>, seen: &BTreeMap<String, String>) -> Vec<Notice> {
    let mut out = vec![];
    let mut held: BTreeMap<String, Vec<Notice>> = BTreeMap::new();
    for n in list {
        if n.action.is_some() && busy.contains_key(&n.game) {
            held.entry(n.game.clone()).or_default().push(n);
        } else {
            out.push(n);
        }
    }
    for (game, list) in held {
        let why = busy[&game].clone();
        let first = &list[0];
        let key = format!("{}:{game}:waiting", first.tool);
        let sigs: Vec<String> = list.iter().map(|n| n.sig.clone()).collect();
        let sig = sig(&["waiting", &why], &sigs);
        if seen.get(&key) == Some(&sig) {
            continue;
        }
        out.push(Notice {
            key,
            tool: first.tool.clone(),
            game,
            label: first.label.clone(),
            kind: "waiting",
            count: list.iter().map(|n| n.count).sum(),
            ids: vec![],
            item_kinds: vec![],
            replaces: false,
            action: None,
            sig,
            waits: Some(why),
        });
    }
    out
}

// ------------------------------------------------------------------ what is kept

/// A run skipped for a while only (its game ran or updated, the tool was in use): asked again soon.
fn retry(r: &ToolRun) -> bool {
    matches!(r.skipped.as_deref(), Some("running" | "updating" | "busy"))
}

fn last_of(r: Option<&ToolRun>) -> Last {
    Last { at: r.map(|r| r.at), skipped: r.is_some_and(retry) }
}

/// How one tool was last asked.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ToolRun {
    pub at: u64,
    pub verb: Option<Verb>,
    /// `running` / `updating` (its games), `busy` (the tool was in use), `notFound` (no game found),
    /// `nothing` (it has nothing to look for).
    pub skipped: Option<String>,
    pub error: Option<String>,
    /// An older tool's result (it writes no status file).
    pub fallback: Option<ToolContent>,
    /// Its games that ran or updated then (game -> `running` / `updating`): left out of the look.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub busy_games: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
struct Saved {
    format: String,
    #[serde(default)]
    tools: BTreeMap<String, ToolRun>,
    /// Notices put away: key -> the set's sig.
    #[serde(default)]
    seen: BTreeMap<String, String>,
    #[serde(default)]
    last_round: Option<u64>,
    /// Notices an Update was tried on (`settle`): key -> what it was tried on.
    #[serde(default)]
    tried: BTreeMap<String, Tried>,
}

impl Saved {
    fn load(file: &Path) -> Saved {
        let s: Saved = std::fs::read(file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        if s.format == SAVED_FORMAT {
            s
        } else {
            Saved::default()
        }
    }

    /// Takes in what another window wrote: the newer run of each tool, every notice put away.
    fn merge(&mut self, other: Saved) {
        for (id, r) in other.tools {
            if self.tools.get(&id).is_none_or(|mine| r.at > mine.at) {
                self.tools.insert(id, r);
            }
        }
        for (k, v) in other.seen {
            self.seen.entry(k).or_insert(v);
        }
        for (k, t) in other.tried {
            if self.tried.get(&k).is_none_or(|mine| t.at > mine.at) {
                self.tried.insert(k, t);
            }
        }
        self.last_round = self.last_round.max(other.last_round);
    }
}

#[derive(Default)]
struct WatchInner {
    saved: Saved,
    /// The tools being asked now.
    checking: BTreeSet<String>,
    /// Per installed version, how the tool is asked (from its `--help`).
    verbs: HashMap<(String, String), Option<Verb>>,
    round: bool,
    /// Looks asked for after an extract, not begun yet (the state says "looking" meanwhile), and by tool.
    pending: usize,
    pending_tools: BTreeMap<String, usize>,
    /// The extract records as last read (`read_records`), by file.
    records: HashMap<PathBuf, (SystemTime, u64, Option<Record>)>,
    /// The round under way keeps still while the page asks for it (the regular one; not one the user started).
    yields: bool,
}

/// The watch's state, one per manager.
pub struct Watch {
    file: PathBuf,
    lock: PathBuf,
    started: AtomicBool,
    since: u64,
    pub schedule: Schedule,
    inner: Mutex<WatchInner>,
    wake: tokio::sync::Notify,
    quiet: Mutex<Option<(Quiet, Instant)>>,
}

impl Watch {
    /// The watch over `<dir>` (= `<data>/extractors`), with what it kept there.
    pub fn load(dir: &Path) -> Watch {
        let file = dir.join("content.json");
        let saved = Saved::load(&file);
        #[allow(unused_mut)]
        let mut schedule = Schedule::default();
        // Debug builds only (the smoke test, tools/smoke-content.mjs): a shorter wait after the start.
        #[cfg(debug_assertions)]
        if let Some(s) = std::env::var("HEAT3D_CONTENT_TEST_DELAY").ok().and_then(|v| v.parse().ok()) {
            schedule.first_delay = s;
        }
        Watch {
            lock: dir.join("content-watch.lock"),
            file,
            started: AtomicBool::new(false),
            since: now(),
            schedule,
            inner: Mutex::new(WatchInner { saved, ..Default::default() }),
            wake: tokio::sync::Notify::new(),
            quiet: Mutex::new(None),
        }
    }

    /// The page plays a match or shares a session (said again while it does), or no longer does (`None`).
    pub fn keep_still(&self, why: Option<Quiet>) {
        *self.quiet.lock().unwrap() = why.map(|w| (w, Instant::now()));
        if why.is_none() {
            self.wake.notify_one();
        }
    }

    /// Why the look has to keep still now.
    pub fn quiet(&self) -> Option<Quiet> {
        self.quiet_at(Instant::now())
    }

    fn quiet_at(&self, now: Instant) -> Option<Quiet> {
        self.quiet.lock().unwrap().filter(|(_, at)| now.saturating_duration_since(*at) < QUIET_FOR).map(|(w, _)| w)
    }

    /// Something changed what is installed: the regular check looks again now (a new tool is due).
    pub fn wake(&self) {
        self.wake.notify_one();
    }

    /// Whether the check is asking the tool now.
    pub fn checking(&self, id: &str) -> bool {
        self.inner.lock().unwrap().checking.contains(id)
    }

    fn save(&self) {
        let mut inner = self.inner.lock().unwrap();
        inner.saved.merge(Saved::load(&self.file));
        inner.saved.format = SAVED_FORMAT.into();
        let tmp = self.file.with_extension(format!("json.{}.tmp", std::process::id()));
        if let Ok(text) = serde_json::to_vec_pretty(&inner.saved) {
            let _ = std::fs::create_dir_all(self.file.parent().unwrap_or(Path::new(".")));
            if std::fs::write(&tmp, text).and_then(|_| std::fs::rename(&tmp, &self.file)).is_err() {
                let _ = std::fs::remove_file(&tmp);
            }
        }
    }

    fn reload(&self) {
        let other = Saved::load(&self.file);
        self.inner.lock().unwrap().saved.merge(other);
    }
}

// ------------------------------------------------------------------ the tools

/// An installed tool, as the check asks it.
#[derive(Clone, Debug)]
struct Tool {
    id: String,
    version: String,
    plugin: Option<PluginInfo>,
}

impl Tool {
    fn every(&self, s: &Schedule) -> u64 {
        self.plugin.as_ref().and_then(|p| p.every_hours).map(|h| h * HOUR).unwrap_or(s.every)
    }
}

fn tools(m: &Manager) -> Vec<Tool> {
    // The plugins' manifests (built in, or an installed release's own: plugins.rs).
    let manifests = m.manifests();
    m.cfg
        .index
        .entries
        .iter()
        .filter_map(|e| {
            let version = m.installed(&e.id)?;
            let plugin = manifests.iter().find(|p| p.program(&e.id).is_some()).and_then(|p| plugin_info(p, &e.id, &m.needed(p)));
            Some(Tool { id: e.id.clone(), version, plugin })
        })
        .collect()
}

fn status_path(m: &Manager, id: &str) -> PathBuf {
    m.levels().join(STATUS_DIR).join(format!("{id}.json"))
}

/// The tool's status file, if it wrote one.
fn read_status_file(m: &Manager, id: &str) -> Option<Result<ToolContent, String>> {
    let p = status_path(m, id);
    let meta = std::fs::metadata(&p).ok()?;
    if meta.len() > MAX_STATUS_FILE {
        return Some(Err("the status file is too large".into()));
    }
    Some(std::fs::read(&p).map_err(|e| e.to_string()).and_then(|b| parse_status_file(&b, id)))
}

/// Runs a program of the look at tool `id`; `yields`: held still while the page plays or shares. It ends when
/// somebody waits for a map of the tool (`Manager::hurried`).
async fn output(m: &Manager, id: &str, mut c: std::process::Command, timeout: Duration, limit: usize, yields: bool) -> Result<(bool, Vec<u8>), String> {
    c.env("HEAT3D_NO_UPDATE", "1");
    let said = crate::leash::run_until(c, true, timeout, limit, || yields && m.watch.quiet().is_some() && !m.hurried(id), || m.hurried(id)).await?;
    Ok((said.status.success(), said.stdout))
}

async fn verb_of(m: &Manager, t: &Tool, yields: bool) -> Option<Verb> {
    let key = (t.id.clone(), t.version.clone());
    if let Some(v) = m.watch.inner.lock().unwrap().verbs.get(&key) {
        return *v;
    }
    // The manifest says so: no need to start the program to ask.
    if let Some(v) = t.plugin.as_ref().and_then(|p| p.verb) {
        return Some(v);
    }
    let status = t.plugin.as_ref().is_some_and(|p| p.status);
    let verb = match m.command_as(&t.id, true) {
        Ok((_, mut c)) => {
            c.arg("--help");
            match output(m, &t.id, c, Duration::from_secs(60), MAX_HELP_OUT, yields).await {
                Ok((_, out)) => verb_from_help(&out).or(status.then_some(Verb::Status)),
                Err(_) => return None, // not kept: asked again next time
            }
        }
        Err(_) => return None,
    };
    m.watch.inner.lock().unwrap().verbs.insert(key, verb);
    verb
}

/// The tool's `check-new` for `games` (`None`: all of them at once), then its status file.
async fn check_new(m: &Arc<Manager>, t: &Tool, games: &[Option<String>], auto: bool, yields: bool) -> Result<ToolContent, String> {
    for game in games {
        let (_, mut c) = m.command_as(&t.id, true).map_err(|e| e.to_string())?;
        match t.plugin.as_ref().and_then(|p| p.check_new.as_deref()) {
            Some(args) => {
                let levels = m.levels();
                let levels = levels.to_string_lossy();
                c.args(heat3d_plugins::fill(args, None, None, &[], Some(&levels), None).into_iter().filter(|a| !a.is_empty()));
            }
            None => {
                c.args(["check-new", "--json"]);
            }
        }
        if auto {
            c.arg("--auto-extract");
        }
        if let Some(g) = game {
            c.args(["--game", g]);
        }
        let (ok, _) = output(m, &t.id, c, if auto { EXTRACT_TIMEOUT } else { LOOK_TIMEOUT }, 16 << 20, yields).await.map_err(|e| format!("the check: {e}"))?;
        if !ok {
            return Err("the check ended with an error".into());
        }
    }
    read_status_file(m, &t.id).unwrap_or_else(|| Err("the check wrote no status file".into()))
}

/// Extracts what the look just found new, and first again what an ended app left half done.
async fn add_new(m: &Arc<Manager>, t: &Tool, games: &[Option<String>], levels: &Path, yields: bool) -> Result<(), String> {
    let Some(Ok(found)) = read_status_file(m, &t.id) else { return Ok(()) };
    for (game, ids) in cut_off::half_done(levels, &t.id, &found) {
        if !games.iter().any(|g| g.as_ref().is_none_or(|g| *g == game)) {
            return Ok(()); // its game runs now: the note stays for the next look
        }
        let (_, mut c) = m.command_as(&t.id, true).map_err(|e| e.to_string())?;
        c.arg("extract").args(&ids).args(["--game", &game]);
        let (ok, _) = output(m, &t.id, c, EXTRACT_TIMEOUT, 16 << 20, yields).await.map_err(|e| format!("extracting again: {e}"))?;
        if !ok {
            return Err("extracting again what was cut off ended with an error".into());
        }
    }
    let mut new = cut_off::new_ids(&found);
    // What is there already without a record is not new (made by an unknown version): left alone.
    let there = !new.is_empty() && {
        let names = level_names(levels);
        let records = read_records(levels, &mut m.watch.inner.lock().unwrap().records);
        skip_existing(&mut new, |game, id| names.has(&records, &t.id, game, id))
    };
    // A game nobody asked for whole: only the maps of the user's own matches (`my_maps`).
    let left = only_wanted(m, t, &mut new).await;
    if !new.is_empty() {
        cut_off::begin(levels, &t.id, &new).map_err(|e| format!("the levels folder: {e}"))?;
        if there || left {
            // Only the truly new ones, by name; then the plain look again, so the status file follows.
            for (game, ids) in &new {
                let (_, mut c) = m.command_as(&t.id, true).map_err(|e| e.to_string())?;
                c.arg("extract").args(ids).args(["--game", game]);
                let (ok, _) = output(m, &t.id, c, EXTRACT_TIMEOUT, 16 << 20, yields).await.map_err(|e| format!("extracting what is new: {e}"))?;
                if !ok {
                    return Err("extracting what is new ended with an error".into());
                }
            }
            check_new(m, t, games, false, yields).await?;
        } else {
            check_new(m, t, games, true, yields).await?;
        }
    }
    cut_off::done(levels, &t.id);
    Ok(())
}

/// Takes out of `new` the maps that wait for the user's word (`Manager::come_by_themselves`): true when it took any.
async fn only_wanted(m: &Arc<Manager>, t: &Tool, new: &mut cut_off::Ids) -> bool {
    let maps = |ids: &BTreeSet<String>| ids.iter().filter(|id| !id.starts_with("content:")).count() as u64;
    if m.wants_all(&t.id) || new.values().all(|ids| maps(ids) <= crate::my_maps::FEW) {
        return false;
    }
    // How many of its maps are there: the tool's own count.
    let status = m.run_status_as(&t.id, true).await;
    let wanted = m.come_by_themselves(&t.id, &status);
    let mut took = false;
    for (game, ids) in new.iter_mut() {
        let before = ids.len();
        ids.retain(|id| id.starts_with("content:") || wanted.get(game).is_some_and(|w| w.contains(id)));
        took |= ids.len() != before;
    }
    new.retain(|_, ids| !ids.is_empty());
    took
}

/// An extract was stopped in the middle: the maps it did not finish are noted as an ended app's are (`cut_off`).
pub(crate) fn cut_short(m: &Manager, id: &str, req: &crate::maps::ExtractRequest) {
    let ids: cut_off::Ids = {
        let inner = m.inner.lock().unwrap();
        let done = |x: &str| inner.extracts.get(id).is_some_and(|e| e.maps.iter().any(|d| d.state == "ok" && d.id == x));
        let Some(status) = inner.status.get(id) else { return };
        let games = status.games.iter().filter(|g| req.game.as_ref().is_none_or(|k| *k == g.game));
        games
            .map(|g| (g.game.clone(), g.maps.iter().filter(|x| x.state == "new" && (req.new || req.maps.contains(&x.id)) && !done(&x.id)).map(|x| x.id.clone()).collect::<BTreeSet<_>>()))
            .filter(|(_, ids)| !ids.is_empty())
            .collect()
    };
    if !ids.is_empty() {
        let _ = cut_off::add(&m.levels(), id, ids);
    }
}

/// Takes out of `new` the map ids whose files are there already (`exists(game, id)`, `Names::has`): true when it took any.
pub fn skip_existing(new: &mut cut_off::Ids, exists: impl Fn(&str, &str) -> bool) -> bool {
    let mut took = false;
    for (game, ids) in new.iter_mut() {
        let before = ids.len();
        ids.retain(|id| id.starts_with("content:") || !exists(game, id));
        took |= ids.len() != before;
    }
    new.retain(|_, ids| !ids.is_empty());
    took
}

/// Asks one tool. `auto`: with `--auto-extract` (the setting, for a check-new tool); `yields`: the regular look.
async fn ask_tool(m: &Arc<Manager>, t: &Tool, auto: bool, yields: bool) -> ToolRun {
    let mut run = ToolRun { at: now(), ..Default::default() };
    let skip = |mut r: ToolRun, why: &str| {
        r.skipped = Some(why.into());
        r
    };
    if t.plugin.as_ref().is_some_and(|p| p.legacy || p.nothing) {
        return skip(run, "nothing");
    }
    if m.running(&t.id) || m.busy(&t.id) || m.inner.lock().unwrap().extracts.get(&t.id).is_some_and(|x| x.running) {
        return skip(run, "busy");
    }
    run.verb = verb_of(m, t, yields).await;
    let Some(verb) = run.verb else { return skip(run, "nothing") };
    let check = m.check_and_keep_as(&t.id, true).await;
    if let Some(e) = check.error {
        run.error = Some(e);
        return run;
    }
    let mut installs = installs_of(&check);
    if installs.is_empty() {
        // The program's check names no folder: the plugin's manifest may still find the game.
        if let Some(p) = &t.plugin {
            let (g, d, env) = (p.game.clone(), p.detect.clone(), m.env());
            if let Some(found) = tokio::task::spawn_blocking(move || env.detect(&g, &d)).await.ok().flatten() {
                installs.push((p.game.clone(), found));
            }
        }
    }
    if installs.is_empty() {
        return skip(run, "notFound");
    }
    let names = t.plugin.as_ref().map(|p| p.processes.clone()).unwrap_or_default();
    let procs = tokio::task::spawn_blocking(processes).await.unwrap_or_default();
    let at = SystemTime::now();
    let busy: Vec<(String, Option<&'static str>)> = installs.iter().map(|(k, p)| (k.clone(), game_busy(p, &procs, &names, at))).collect();
    run.busy_games = busy.iter().filter_map(|(k, b)| b.map(|b| (k.clone(), b.to_string()))).collect();
    let free: Vec<&String> = busy.iter().filter(|(_, b)| b.is_none()).map(|(k, _)| k).collect();
    if free.is_empty() {
        let why = if busy.iter().any(|(_, b)| *b == Some("running")) { "running" } else { "updating" };
        return skip(run, why);
    }
    if verb == Verb::Status && free.len() < busy.len() {
        return skip(run, "running"); // `status` looks at every game at once
    }
    m.watch.inner.lock().unwrap().checking.insert(t.id.clone());
    match verb {
        Verb::CheckNew => {
            // Every game at once, or each free one by itself (the tool keeps the others in its file).
            let games: Vec<Option<String>> = if free.len() == busy.len() { vec![None] } else { free.into_iter().cloned().map(Some).collect() };
            let levels = m.levels();
            // A plain look first; it extracts only where that found something new (`cut_off.rs` notes what).
            run.error = check_new(m, t, &games, false, yields).await.err();
            if run.error.is_none() && auto {
                run.error = add_new(m, t, &games, &levels, yields).await.err();
            }
            // The map status the panel keeps (if it took one) follows what was found and extracted.
            if m.inner.lock().unwrap().status.contains_key(&t.id) {
                let s = m.run_status_as(&t.id, true).await;
                m.inner.lock().unwrap().status.insert(t.id.clone(), s);
            }
        }
        Verb::Status => {
            let s = m.run_status_as(&t.id, true).await;
            match &s.error {
                Some(e) => run.error = Some(e.clone()),
                None => run.fallback = Some(from_map_status(&t.id, &s)),
            }
            m.inner.lock().unwrap().status.insert(t.id.clone(), s);
        }
    }
    m.watch.inner.lock().unwrap().checking.remove(&t.id);
    // It made room for a map somebody waits for: looked at again soon.
    if run.error.as_deref().is_some_and(|e| e.ends_with(crate::leash::ENDED_EARLY)) {
        run.error = None;
        run.skipped = Some("busy".into());
    }
    // An Update clicked while it looked waited for the look.
    m.start_queued(&t.id);
    run
}

/// Holds the lock files while it lives: one look at a time, for this data folder and for the levels folder.
pub(crate) struct RoundLock(#[allow(dead_code)] Vec<std::fs::File>);

fn round_lock(m: &Manager) -> Option<RoundLock> {
    let mut held = try_lock(&m.watch.lock)?;
    held.0.append(&mut try_lock(&m.levels().join(STATUS_DIR).join("look.lock"))?.0);
    Some(held)
}

pub(crate) fn try_lock(path: &Path) -> Option<RoundLock> {
    let _ = std::fs::create_dir_all(path.parent()?);
    let f = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(path).ok()?;
    f.try_lock().ok()?;
    Some(RoundLock(vec![f]))
}

/// Takes the round for the caller (false while one runs).
fn claim(m: &Manager) -> bool {
    let mut inner = m.watch.inner.lock().unwrap();
    !std::mem::replace(&mut inner.round, true)
}

/// Keeps the look for new content from starting while it lives (`update_watch` installs meanwhile).
pub(crate) struct Hold(Arc<Manager>);

/// Takes the round without looking; none while a look runs.
pub(crate) fn hold(m: &Arc<Manager>) -> Option<Hold> {
    claim(m).then(|| Hold(m.clone()))
}

impl Drop for Hold {
    fn drop(&mut self) {
        self.0.watch.inner.lock().unwrap().round = false;
        self.0.watch.wake();
    }
}

/// One round over `only` (or every due tool), once `claim`ed. `auto`: as the setting says (`None`) or as given.
/// `yields`: the regular look, which keeps still while the page plays or shares; one the user or an extract
/// asked for goes on.
async fn round(m: &Arc<Manager>, only: Option<Vec<String>>, auto: Option<bool>, yields: bool) {
    let lock = round_lock(m);
    m.watch.inner.lock().unwrap().yields = yields;
    if lock.is_some() {
        m.watch.reload();
        let auto = auto.unwrap_or_else(|| m.settings().auto_extract_new);
        let s = m.watch.schedule;
        for t in tools(m) {
            let due = match &only {
                Some(ids) => ids.contains(&t.id),
                None => {
                    let r = m.watch.inner.lock().unwrap().saved.tools.get(&t.id).cloned();
                    let last = last_of(r.as_ref());
                    s.due(m.watch.since, now(), last, t.every(&s))
                }
            };
            if !due {
                continue;
            }
            if yields && m.watch.quiet().is_some() {
                break; // the rest stay due
            }
            let run = ask_tool(m, &t, auto, yields).await;
            {
                let mut inner = m.watch.inner.lock().unwrap();
                let before = inner.saved.tools.get(&t.id).cloned();
                let run = match before {
                    // The tool was in use (an extract): what the last look found stays, asked again soon.
                    Some(b) if run.skipped.as_deref() == Some("busy") => ToolRun { at: run.at, skipped: run.skipped, ..b },
                    // Its games ran or updated: what it found before stays (shown as waiting), asked again soon.
                    Some(b) if retry(&run) => ToolRun { verb: b.verb, fallback: b.fallback, ..run },
                    b => {
                        let fallback = run.fallback.clone().or_else(|| b.and_then(|r| r.fallback).filter(|_| run.verb == Some(Verb::Status)));
                        ToolRun { fallback, ..run }
                    }
                };
                inner.saved.tools.insert(t.id.clone(), run);
            }
            m.watch.save();
        }
        m.watch.inner.lock().unwrap().saved.last_round = Some(now());
        m.watch.save();
    } else {
        // Another window is checking: take in what it wrote.
        m.watch.reload();
    }
    drop(lock);
    m.watch.inner.lock().unwrap().round = false;
}

/// Starts the regular check (once per manager; later calls do nothing).
pub fn start(m: &Arc<Manager>) {
    if !automatic(|k| std::env::var_os(k)) || m.watch.started.swap(true, Ordering::SeqCst) {
        return;
    }
    let m = m.clone();
    tokio::spawn(async move {
        loop {
            let s = m.watch.schedule;
            let t = tools(&m);
            let lasts: Vec<(Last, u64)> = {
                let inner = m.watch.inner.lock().unwrap();
                t.iter()
                    .map(|x| {
                        let r = inner.saved.tools.get(&x.id);
                        (last_of(r), x.every(&s))
                    })
                    .collect()
            };
            let n = now();
            let quiet = m.watch.quiet().is_some();
            if !quiet && lasts.iter().any(|(l, e)| s.due(m.watch.since, n, *l, *e)) && claim(&m) {
                round(&m, None, None, true).await;
                // Another window looks, or the page plays again: not asked in a loop.
                tokio::time::sleep(Duration::from_secs(1)).await;
                continue;
            }
            let wait = if quiet { 30 } else { s.sleep_for(m.watch.since, n, &lasts) };
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(wait)) => {}
                _ = m.watch.wake.notified() => {}
            }
        }
    });
}

/// "Check now": asks `only` (or every installed tool) in the background; false while a round runs.
pub fn check_now(m: &Arc<Manager>, only: Option<Vec<String>>) -> bool {
    if !claim(m) {
        return false;
    }
    let m = m.clone();
    tokio::spawn(async move {
        let only = Some(only.unwrap_or_else(|| tools(&m).into_iter().map(|t| t.id).collect()));
        round(&m, only, None, false).await;
    });
    true
}

/// The page plays a match or shares a session (`POST /content/quiet`), or no longer does.
pub fn keep_still(m: &Manager, why: Option<Quiet>) {
    m.watch.keep_still(why);
}

/// The regular look at `id` now, whenever it is due (the tests; the schedule has its own); false while a round runs.
#[doc(hidden)]
pub async fn look_as_scheduled(m: &Arc<Manager>, id: &str) -> bool {
    if !claim(m) {
        return false;
    }
    round(m, Some(vec![id.to_string()]), None, true).await;
    true
}

/// After an extract of `id` ended: looked at again (nothing extracted by itself), so its notices follow.
pub fn after_extract(m: &Arc<Manager>, id: &str) {
    let (m, id) = (m.clone(), id.to_string());
    {
        let mut inner = m.watch.inner.lock().unwrap();
        inner.pending += 1;
        *inner.pending_tools.entry(id.clone()).or_default() += 1;
    }
    tokio::spawn(async move {
        let _done = Pending(m.clone(), id.clone());
        // The extract is said to be over first (called just before, so the state never looks idle between).
        for _ in 0..600 {
            if !m.inner.lock().unwrap().extracts.get(&id).is_some_and(|x| x.running) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        // A round under way first finishes.
        for _ in 0..3600 {
            if claim(&m) {
                round(&m, Some(vec![id]), Some(false), false).await;
                return;
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    });
}

/// Counts a pending look down when it ends (or gives up).
struct Pending(Arc<Manager>, String);

impl Drop for Pending {
    fn drop(&mut self) {
        let mut inner = self.0.watch.inner.lock().unwrap();
        inner.pending = inner.pending.saturating_sub(1);
        if let Some(n) = inner.pending_tools.get_mut(&self.1) {
            *n -= 1;
            if *n == 0 {
                inner.pending_tools.remove(&self.1);
            }
        }
    }
}

/// The tool's result as the user sees it, and its notices before what the user put away, an Update
/// tried and a running game change them: what a newer or unknown version made held back (`hold_back`).
fn offered(m: &Manager, t: &Tool, run: Option<&ToolRun>, seen: &BTreeMap<String, String>) -> (Option<ToolContent>, Option<String>, Vec<Notice>) {
    let content = match run.and_then(|r| r.verb) {
        Some(Verb::Status) => run.and_then(|r| r.fallback.clone()).map(Ok),
        _ => read_status_file(m, &t.id),
    };
    let (mut content, error) = match content {
        Some(Ok(c)) => (Some(c), run.and_then(|r| r.error.clone())),
        Some(Err(e)) => (None, Some(e)),
        None => (None, run.and_then(|r| r.error.clone())),
    };
    let Some(c) = content.as_mut() else { return (None, error, vec![]) };
    if c.games.iter().any(|g| !g.replace_maps.is_empty() || !g.replace_content.is_empty() || !g.new_maps.is_empty()) {
        let kept = m.inner.lock().unwrap().status.get(&t.id).cloned();
        let levels = m.levels();
        let records = {
            let mut inner = m.watch.inner.lock().unwrap();
            read_records(&levels, &mut inner.records)
        };
        // Read now (only while something is called new): a button must never offer a file that is there.
        let names = c.games.iter().any(|g| !g.new_maps.is_empty()).then(|| level_names(&levels));
        hold_back(
            c,
            &t.version,
            |g, id| {
                let entry = pick(&records, &t.id, &g.game, g.build.as_deref(), id);
                // Files newer than their record: the record's version says nothing about them.
                if entry.is_some_and(|e| rewritten(&levels, e)) {
                    return Some(Made::Unknown);
                }
                // The tool's own `status --json`, as the panel keeps it, knows its games apart; else the records.
                let line = kept.as_ref().and_then(|s| s.games.iter().find(|x| x.game == g.game)).and_then(|x| match id.strip_prefix("content:") {
                    Some(cid) => x.content.iter().find(|l| l.id == cid),
                    None => x.maps.iter().find(|l| l.id == id),
                });
                line.and_then(|l| l.extracted_version.clone()).or_else(|| entry.map(|e| e.version.clone())).map(Made::Version)
            },
            |g, id| names.as_ref().is_some_and(|n| n.has(&records, &t.id, &g.game, id)),
        );
    }
    let list = notices(c, seen);
    (content, error, list)
}

/// The notices of the tool whose button starts exactly `req` (an extract about to start): what it is tried on.
pub(crate) fn acting_on(m: &Manager, id: &str, req: &crate::maps::ExtractRequest) -> Vec<(String, Tried)> {
    let Some(t) = tools(m).into_iter().find(|t| t.id == id) else { return vec![] };
    let run = m.watch.inner.lock().unwrap().saved.tools.get(id).cloned();
    let (content, _, list) = offered(m, &t, run.as_ref(), &BTreeMap::new());
    let build_of = |game: &str| content.as_ref().and_then(|c| c.games.iter().find(|g| g.game == game)).and_then(|g| g.build.clone());
    list.into_iter()
        .filter(|n| n.action.as_ref().and_then(|a| serde_json::from_value::<crate::maps::ExtractRequest>(a.clone()).ok()).is_some_and(|r| r == *req))
        .map(|n| (n.key.clone(), Tried { sig: n.sig.clone(), tool_version: Some(t.version.clone()), build: build_of(&n.game), at: 0 }))
        .collect()
}

/// The extract of those notices ended: kept, so the look after it can tell the same set from a new one.
pub(crate) fn tried(m: &Manager, list: Vec<(String, Tried)>) {
    if list.is_empty() {
        return;
    }
    let at = now();
    {
        let mut inner = m.watch.inner.lock().unwrap();
        for (k, t) in list {
            inner.saved.tried.insert(k, Tried { at, ..t });
        }
    }
    m.watch.save();
}

/// Puts a notice away until its set changes.
pub fn dismiss(m: &Manager, key: &str, sig: &str) -> Result<(), String> {
    if key.len() > 500 || sig.len() != 16 || !sig.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("not a notice".into());
    }
    m.watch.inner.lock().unwrap().saved.seen.insert(key.into(), sig.into());
    m.watch.save();
    Ok(())
}

/// "Extract new content automatically" on or off.
pub fn set_auto_extract(m: &Manager, on: bool) -> Result<(), String> {
    m.change(|s| s.auto_extract_new = on)
}

/// Everything the app shows about new content, as JSON (`GET /content`).
pub fn state(m: &Manager) -> Value {
    let s = m.watch.schedule;
    let inner_tools = tools(m);
    let (saved, checking, round, yields, pending) = {
        let i = m.watch.inner.lock().unwrap();
        (i.saved.clone(), i.checking.clone(), i.round || i.pending > 0, i.round && i.yields, i.pending_tools.clone())
    };
    let quiet = m.watch.quiet();
    let mut all = vec![];
    let mut next: Option<u64> = None;
    let list: Vec<Value> = inner_tools
        .iter()
        .map(|t| {
            let run = saved.tools.get(&t.id);
            let (content, error, list) = offered(m, t, run, &saved.seen);
            let (extracting, progress, queued) = {
                let inner = m.inner.lock().unwrap();
                let x = inner.extracts.get(&t.id).filter(|x| x.running);
                let progress = x.map(|x| json!({ "total": x.total, "done": x.ok + x.failed, "failed": x.failed, "last": x.maps.last().map(|d| d.id.clone()) }));
                (x.is_some(), progress, inner.queued.get(&t.id).map_or(0, |q| q.len()))
            };
            if let Some(c) = &content {
                // The look after an Update found the same: put away by itself, said once.
                let looked = run.filter(|r| r.skipped.is_none() && r.error.is_none()).map(|r| r.at);
                let build_of = |game: &str| c.games.iter().find(|g| g.game == game).and_then(|g| g.build.clone());
                let list = settle(list, &saved.tried, Some(&t.version), build_of, looked, &saved.seen);
                // Its game runs or updates: nothing offered until that is done.
                let mut busy: BTreeMap<String, String> = run.map(|r| r.busy_games.clone()).unwrap_or_default();
                for g in &c.games {
                    if let Some(why) = &g.skipped {
                        busy.entry(g.game.clone()).or_insert_with(|| why.clone());
                    }
                }
                all.extend(wait_for_games(list, &busy, &saved.seen));
            }
            let last = last_of(run);
            let due = s.due_at(m.watch.since, last, t.every(&s));
            next = Some(next.map_or(due, |n| n.min(due)));
            let name = m.cfg.index.get(&t.id).map(|e| e.name.clone()).unwrap_or_default();
            json!({
                "id": t.id, "name": t.plugin.as_ref().and_then(|p| p.name.clone()).unwrap_or(name),
                "source": if t.plugin.is_some() { "plugin" } else { "index" },
                "verb": run.and_then(|r| r.verb),
                "checkedAt": run.map(|r| r.at),
                "skipped": run.and_then(|r| r.skipped.clone()),
                "error": error,
                "checking": checking.contains(&t.id) || pending.contains_key(&t.id),
                "extracting": extracting,
                "progress": progress,
                "queued": queued,
                "everyHours": t.every(&s) / HOUR,
                "content": content,
            })
        })
        .collect();
    json!({
        "format": STATE_FORMAT,
        "autoExtractNew": m.settings().auto_extract_new,
        "everyHours": s.every / HOUR,
        "checking": round || !checking.is_empty(),
        // Held still: what the page is doing (`Quiet`), while a round under way waits for it.
        "paused": if yields { quiet } else { None },
        "lastRound": saved.last_round,
        "nextRound": next,
        "tools": list,
        "notices": all,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manager::CheckLine;

    const H: u64 = HOUR;

    #[test]
    fn the_schedule_runs_on_start_and_every_six_hours() {
        let s = Schedule::default();
        let start = 1_000_000;
        let never = Last::default();
        // On start: after the first delay, a tool never asked is due.
        assert!(!s.due(start, start + 10, never, 6 * H));
        assert!(s.due(start, start + 90, never, 6 * H));
        // Asked an hour before this app started: due on start too.
        let before = Last { at: Some(start - H), skipped: false };
        assert!(s.due(start, start + 90, before, 6 * H));
        // ... but not when another window asked it ten minutes ago: then 30 min after that.
        let just = Last { at: Some(start - 600), skipped: false };
        assert!(!s.due(start, start + 90, just, 6 * H));
        assert!(s.due(start, start - 600 + 30 * 60, just, 6 * H));
        // Asked by this app: every 6 hours, by the clock.
        let mine = Last { at: Some(start + 100), skipped: false };
        assert!(!s.due(start, start + 100 + 6 * H - 1, mine, 6 * H));
        assert!(s.due(start, start + 100 + 6 * H, mine, 6 * H));
        // A plugin's own interval.
        assert!(s.due(start, start + 100 + 2 * H, mine, 2 * H));
        // Skipped (the game was running): again after half an hour.
        let skipped = Last { at: Some(start + 100), skipped: true };
        assert!(!s.due(start, start + 100 + 29 * 60, skipped, 6 * H));
        assert!(s.due(start, start + 100 + 30 * 60, skipped, 6 * H));
        // A time ahead of the clock (the clock was set back): due.
        let ahead = Last { at: Some(start + 30 * 24 * H), skipped: false };
        assert!(s.due(start, start + 200, ahead, 6 * H));
        // The loop sleeps until the next one is due, within 30 s .. 10 min.
        assert_eq!(s.sleep_for(start, start + 100 + 6 * H - 120, &[(mine, 6 * H)]), 120);
        assert_eq!(s.sleep_for(start, start + 100, &[(mine, 6 * H)]), 600);
        assert_eq!(s.sleep_for(start, start + 100 + 6 * H, &[(mine, 6 * H)]), 30);
        assert_eq!(s.sleep_for(start, start, &[]), 600);
    }

    #[test]
    fn an_app_started_hidden_for_a_test_never_looks_by_itself() {
        let env = |set: &'static [(&str, &str)]| move |k: &str| set.iter().find(|(n, _)| *n == k).map(|(_, v)| std::ffi::OsString::from(v));
        assert!(automatic(env(&[])));
        assert!(automatic(env(&[("HEAT3D_HIDDEN_WINDOW", "0")])));
        assert!(!automatic(env(&[("HEAT3D_HIDDEN_WINDOW", "1")])));
        assert!(!automatic(env(&[("HEAT3D_NO_CONTENT_WATCH", "1")])));
    }

    #[test]
    fn keeping_still_ends_when_the_page_stops_asking_for_it() {
        let w = Watch::load(Path::new("no-such-folder"));
        assert_eq!(w.quiet(), None);
        w.keep_still(Some(Quiet::Playing));
        assert_eq!(w.quiet(), Some(Quiet::Playing));
        assert_eq!(w.quiet_at(Instant::now() + QUIET_FOR + Duration::from_secs(1)), None, "a page that is gone holds nothing up");
        w.keep_still(None);
        assert_eq!(w.quiet(), None);
    }

    #[test]
    fn a_fake_clock_over_a_day_asks_four_times() {
        let s = Schedule::default();
        let start = 5_000_000;
        let mut last = Last { at: Some(start - 7 * H), skipped: false };
        let mut asked = vec![];
        let mut t = start;
        while t < start + 24 * H {
            if s.due(start, t, last, 6 * H) {
                asked.push(t - start);
                last = Last { at: Some(t), skipped: false };
            }
            t += s.sleep_for(start, t, &[(last, 6 * H)]);
        }
        assert_eq!(asked.len(), 4, "{asked:?}");
        assert_eq!(asked[0], 90, "on start, after the first delay");
        assert!(asked.windows(2).all(|w| w[1] - w[0] >= 6 * H && w[1] - w[0] < 6 * H + 31), "{asked:?}");
    }

    fn procs(exes: &[&str], names: &[&str]) -> Procs {
        Procs { exes: exes.iter().map(PathBuf::from).collect(), names: names.iter().map(|n| n.to_string()).collect() }
    }

    #[test]
    fn a_running_game_is_found_by_its_folder_or_name() {
        let dir = std::env::temp_dir().join(format!("heat3d-cw-run-{}", std::process::id()));
        let game = dir.join("Games").join("Some Game");
        std::fs::create_dir_all(game.join("bin")).unwrap();
        let old = SystemTime::now() + Duration::from_secs(2 * RECENT_WRITE);
        let exe = game.join("bin").join("game.exe");
        let other = dir.join("Games").join("Some Game 2").join("game.exe");
        assert_eq!(game_busy(&game, &procs(&[exe.to_str().unwrap()], &[]), &[], old), Some("running"));
        assert_eq!(game_busy(&game, &procs(&[other.to_str().unwrap()], &[]), &[], old), None, "a folder whose name only starts the same");
        assert_eq!(game_busy(&game, &procs(&[], &["game_be.exe"]), &["game_be.exe".into()], old), Some("running"));
        assert_eq!(game_busy(&game, &procs(&[], &["notepad.exe"]), &["game_be.exe".into()], old), None);
        if cfg!(windows) {
            let upper = exe.to_str().unwrap().to_uppercase();
            assert!(under(Path::new(&upper), &game), "Windows paths in any case");
        }
        // Just written: updating; later (by the clock given), not.
        assert_eq!(game_busy(&game, &procs(&[], &[]), &[], SystemTime::now()), Some("updating"));
        // Steam: the app manifest says it is not fully installed.
        let lib = dir.join("lib");
        let sg = lib.join("steamapps").join("common").join("Fake Game");
        std::fs::create_dir_all(&sg).unwrap();
        let acf = lib.join("steamapps").join("appmanifest_123.acf");
        std::fs::write(&acf, "\"AppState\"\n{\n\t\"appid\"\t\t\"123\"\n\t\"StateFlags\"\t\t\"1026\"\n\t\"installdir\"\t\t\"Fake Game\"\n}\n").unwrap();
        assert_eq!(game_busy(&sg, &procs(&[], &[]), &[], old), Some("updating"));
        std::fs::write(&acf, "\"AppState\"\n{\n\t\"StateFlags\"\t\t\"4\"\n\t\"installdir\"\t\t\"Fake Game\"\n}\n").unwrap();
        assert_eq!(game_busy(&sg, &procs(&[], &[]), &[], old), None);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn installs_come_from_the_check() {
        let line = |id: &str, ok: bool, detail: &str| CheckLine { id: id.into(), label: String::new(), ok, detail: detail.into() };
        let abs = std::env::temp_dir().join("G").to_string_lossy().to_string();
        let c = Check {
            version: None,
            levels: None,
            checks: vec![line("game:g1", true, &abs), line("game:g2", false, "Not found"), line("disk", true, &abs), line("game:g3", true, "relative/path"), line("game:-x", true, &abs)],
            error: None,
        };
        let got = installs_of(&c);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].0, "g1");
    }

    #[test]
    fn verbs_come_from_the_help() {
        assert_eq!(verb_from_help(b"usage:\n  heat3d-x status --json\n  heat3d-x check-new [--json] [--auto-extract]\n"), Some(Verb::CheckNew));
        assert_eq!(verb_from_help(b"usage:\n  heat3d-x status --json   what is new\n  heat3d-x extract\n"), Some(Verb::Status));
        assert_eq!(verb_from_help(b"a capture tool\n  --record\n"), None);
        assert_eq!(verb_from_help(b""), None);
    }

    #[test]
    fn plugin_manifests_are_read() {
        let text = r#"{"format":"3dheat-plugin","version":1,"id":"g","name":"Some Game","kind":"game","games":[{"id":"g","name":"Some Game"}],
            "platforms":["windows-x64"],
            "programs":[{"id":"heat3d-g","repo":"a/b"},{"id":"heat3d-g-maps","repo":"a/c","legacy":true,"until":"1.0.0"}],
            "capabilities":{"maps":{"program":"heat3d-g"}},"newContent":{"verb":"check-new","everyHours":3},
            "detect":{"processes":["Game.exe","../evil"]}}"#;
        let man: heat3d_plugins::Manifest = serde_json::from_str(text).unwrap();
        let p = plugin_info(&man, "heat3d-g", &["heat3d-g".into()]).unwrap();
        assert_eq!((p.legacy, p.nothing, p.every_hours, p.name.as_deref()), (false, false, Some(3), Some("Some Game")));
        assert_eq!(p.processes, ["game.exe"]);
        assert!(plugin_info(&man, "heat3d-g-maps", &["heat3d-g".into()]).unwrap().legacy, "its work is the main program's now");
        assert!(!plugin_info(&man, "heat3d-g-maps", &["heat3d-g-maps".into()]).unwrap().legacy, "still needed: asked");
        assert_eq!(plugin_info(&man, "heat3d-other", &[]), None);
        // Verbs: `newContent.verb` "check-new" is not the manifest's verb key, so `--help` decides;
        // "checkNew" (or the program's `verbs.checkNew`) says it without asking.
        assert_eq!((p.verb, p.check_new.clone(), p.status), (None, None, false));
        assert_eq!((p.game.as_str(), p.detect.processes.len()), ("g", 2));
        let named: heat3d_plugins::Manifest = serde_json::from_str(&text.replace(r#""verb":"check-new""#, r#""verb":"checkNew""#)).unwrap();
        assert_eq!(plugin_info(&named, "heat3d-g", &[]).unwrap().verb, Some(Verb::CheckNew));
        assert_eq!(plugin_info(&named, "heat3d-g-maps", &[]).unwrap().verb, None, "newContent speaks for the main program");
        let own: heat3d_plugins::Manifest = serde_json::from_str(&text.replace(
            r#"{"id":"heat3d-g","repo":"a/b"}"#,
            r#"{"id":"heat3d-g","repo":"a/b","verbs":{"status":["status","--json"],"checkNew":["check-new","--json","--levels","{levels}"]}}"#,
        ))
        .unwrap();
        let o = plugin_info(&own, "heat3d-g", &[]).unwrap();
        assert_eq!((o.verb, o.status), (Some(Verb::CheckNew), true));
        assert_eq!(o.check_new.unwrap(), ["check-new", "--json", "--levels", "{levels}"]);
        let tool: heat3d_plugins::Manifest = serde_json::from_str(&text.replace(r#""maps":{"program":"heat3d-g"}"#, r#""replays":{"program":"heat3d-g"}"#).replace(r#","newContent":{"verb":"check-new","everyHours":3}"#, "")).unwrap();
        assert!(plugin_info(&tool, "heat3d-g", &[]).unwrap().nothing);
    }

    /// A synthetic status file, as the kit writes it.
    const FILE: &str = r#"{"format":"3dheat-content-status","version":1,"tool":"heat3d-fake","toolVersion":"2.0.0","at":"2026-11-28T10:00:00Z",
      "games":[
        {"game":"racer","label":"Fake Racer","found":true,"build":"123","build_changed":true,"skipped":null,
         "counts":{"new":3},"content_counts":{},"items":{"install":{"car":10},"extracted":{"car":7},"new":{"car":["c1","c2","c3"]},"new_count":3,"gone_count":0},
         "new_maps":["m1","m2","m3"],"replace_maps":["r1","r2"],"new_content":[],"replace_content":["content:catalog"],
         "auto_extracted":[],"failed":[]},
        {"game":"flyer","label":"Fake Flyer","found":true,"skipped":"running","new_maps":[],"replace_maps":[],"items":{"new":{},"new_count":0}},
        {"game":"gone","label":"Not installed","found":false,"new_maps":["x"]},
        {"game":"--evil","label":"x","found":true,"new_maps":["y"]},
        {"game":"tank","label":"Fake Tanks","found":true,"build":7,"new_maps":["--all","t1"],"new_content":["content:models"],
         "auto_extracted":["t0"],"failed":[{"id":"t9","detail":"no file"}],
         "items":{"new":{"vehicle":["v1"],"weapon":["w1","w2"]},"new_count":40}}
      ]}"#;

    #[test]
    fn status_files_are_read_and_checked() {
        let c = parse_status_file(FILE.as_bytes(), "heat3d-fake").unwrap();
        assert_eq!(c.tool_version.as_deref(), Some("2.0.0"));
        assert_eq!(c.games.iter().map(|g| g.game.as_str()).collect::<Vec<_>>(), ["racer", "flyer", "gone", "tank"], "an option-like key is dropped");
        let r = &c.games[0];
        assert_eq!((r.new_maps.len(), r.replace_maps.len(), r.new_item_count, r.build_changed), (3, 2, 3, true));
        assert_eq!(r.replace_content, ["catalog"], "the content: prefix taken off");
        assert_eq!(c.games[1].skipped.as_deref(), Some("running"));
        let t = &c.games[3];
        assert_eq!(t.new_maps, ["t1"], "an option-like id is dropped");
        assert_eq!(t.build.as_deref(), Some("7"));
        assert_eq!((t.new_item_count, t.new_items.len()), (40, 2), "the full count beside the listed ids");
        assert_eq!(t.failed[0].detail, "no file");
        assert!(parse_status_file(FILE.as_bytes(), "heat3d-other").is_err(), "another tool's file");
        assert!(parse_status_file(br#"{"format":"3dheat-content-status","version":2,"tool":"heat3d-fake"}"#, "heat3d-fake").is_err());
        assert!(parse_status_file(b"{", "heat3d-fake").is_err());
    }

    #[test]
    fn notices_say_what_is_new_and_ask_before_replacing() {
        let c = parse_status_file(FILE.as_bytes(), "heat3d-fake").unwrap();
        let all = notices(&c, &BTreeMap::new());
        let kinds: Vec<(&str, &str, u64)> = all.iter().map(|n| (n.game.as_str(), n.kind, n.count)).collect();
        assert_eq!(kinds, [("racer", "maps", 3), ("racer", "items", 3), ("racer", "replace", 2), ("tank", "maps", 1), ("tank", "content", 1), ("tank", "items", 40), ("tank", "added", 1)]);
        let maps = &all[0];
        assert!(!maps.replaces);
        assert_eq!(maps.action, Some(json!({ "game": "racer", "new": true })));
        let items = &all[1];
        assert!(items.replaces, "new cars reach the catalogue by extracting it again");
        assert_eq!(items.action, Some(json!({ "game": "racer", "content": ["catalog"] })));
        let replace = &all[2];
        assert!(replace.replaces);
        assert_eq!(replace.action, Some(json!({ "game": "racer", "maps": ["r1", "r2"], "content": [] })));
        assert_eq!(all[5].item_kinds, ["vehicle", "weapon"]);
        assert_eq!(all[5].action, None, "nothing to update yet: it only tells");
        assert_eq!(all[6].action, None);
        // Put away: gone until the set changes.
        let mut seen = BTreeMap::new();
        seen.insert(maps.key.clone(), maps.sig.clone());
        assert_eq!(notices(&c, &seen).len(), all.len() - 1);
        let mut more = c.clone();
        more.games[0].new_maps.push("m4".into());
        let again = notices(&more, &seen);
        assert_eq!(again.len(), all.len(), "a new map: the notice is back");
        assert_eq!(again[0].count, 4);
    }

    #[test]
    fn an_older_tools_status_counts_too() {
        let s = crate::maps::parse_status(br#"{"version":"1.0.0","games":[{"game":"g","label":"G","found":true,
            "maps":[{"id":"a","state":"new"},{"id":"b","state":"outdated"},{"id":"c","state":"current"}]}]}"#);
        let c = from_map_status("heat3d-old", &s);
        assert_eq!((c.games[0].new_maps.clone(), c.games[0].replace_maps.clone()), (vec!["a".to_string()], vec!["b".to_string()]));
        assert!(c.games[0].auto_extracted.is_empty());
        let n = notices(&c, &BTreeMap::new());
        assert_eq!(n.iter().map(|n| n.kind).collect::<Vec<_>>(), ["maps", "replace"]);
    }

    #[test]
    fn what_a_newer_extractor_made_is_never_offered_to_an_older_one() {
        assert!(newer_than("0.11.0", "0.9.0") && newer_than("1.7.0", "1.6.0") && newer_than("v2.0", "1.99.9"));
        assert!(!newer_than("0.9.0", "0.11.0") && !newer_than("1.6.0", "1.6.0") && !newer_than("dev", "1.0.0") && !newer_than("2.0.0", "?"));
        // One tool, several games, each its own folder: the game's own folder, else its build, else the newest.
        let rec = |folder: &str, entries: &[(&str, &str, Option<&str>)]| {
            let e: serde_json::Map<String, Value> = entries.iter().map(|(k, v, b)| (k.to_string(), json!({ "extractor_version": v, "game_build": b }))).collect();
            parse_record(folder, json!({ "schema": 1, "extractor": "heat3d-bf", "entries": e }).to_string().as_bytes()).unwrap()
        };
        let records = vec![
            rec("battlefield-4", &[("content:catalog", "0.6.0", Some("b4")), ("Zavod", "0.6.0", Some("b4"))]),
            rec("battlefield-6", &[("content:catalog", "0.12.0", Some("b6")), ("Cairo", "0.12.0", Some("b6"))]),
            rec("il2", &[("Kuban", "0.11.0", None)]),
        ];
        assert_eq!(made_with(&records, "heat3d-bf", "bf6", None, "cairo").as_deref(), Some("0.12.0"), "one record holds it");
        assert_eq!(made_with(&records, "heat3d-bf", "bf4", Some("b4"), "content:catalog").as_deref(), Some("0.6.0"), "by the game's build");
        assert_eq!(made_with(&records, "heat3d-bf", "battlefield4", None, "content:catalog").as_deref(), Some("0.6.0"), "by its folder");
        assert_eq!(made_with(&records, "heat3d-bf", "bf4", None, "content:catalog").as_deref(), Some("0.12.0"), "unsure: the newest");
        assert_eq!(made_with(&records, "heat3d-other", "bf6", None, "Cairo"), None, "another tool's record");
        // The check says Kuban changed (made by another version): 0.11.0 made it, 0.9.0 is installed.
        let mut c = ToolContent {
            tool: "heat3d-bf".into(),
            games: vec![GameContent { game: "il2".into(), label: "IL-2".into(), found: true, replace_maps: vec!["Kuban".into(), "Moscow".into()], ..Default::default() }],
            ..Default::default()
        };
        let made = |_: &GameContent, id: &str| made_with(&records, "heat3d-bf", "il2", None, id).or_else(|| (id == "Moscow").then(|| "0.8.0".into())).map(Made::Version);
        hold_back(&mut c, "0.9.0", made, |_, _| false);
        assert_eq!((c.games[0].replace_maps.clone(), c.games[0].made_newer.clone()), (vec!["Moscow".to_string()], vec!["Kuban".to_string()]), "made by an older one: offered");
        let n = notices(&c, &BTreeMap::new());
        assert_eq!(n.iter().map(|n| (n.kind, n.count, n.action.is_some())).collect::<Vec<_>>(), [("replace", 1, true), ("newer", 1, false)]);
        // An older tool's own status says which version made each.
        let s = crate::maps::parse_status(br#"{"version":"1.6.0","games":[{"game":"forza","label":"Forza","found":true,
            "maps":[{"id":"a","state":"outdated","extracted_version":"1.7.0"},{"id":"b","state":"outdated","extracted_version":"1.5.0"}]}]}"#);
        let mut c = from_map_status("heat3d-forza", &s);
        hold_back(&mut c, "1.6.0", |_, _| None, |_, _| false);
        assert_eq!((c.games[0].replace_maps.clone(), c.games[0].made_newer.clone()), (vec!["b".to_string()], vec!["a".to_string()]));
    }

    /// The coordinator's check of the user's levels (2026-12-30): folders without any record (52 R6 maps,
    /// 39 Ready or Not maps, six Battlefield games), and maps whose files are hours newer than their record
    /// (CS2, DCS). Neither may be made again by a tool that cannot tell what made them.
    #[test]
    fn what_an_unknown_version_made_is_left_alone() {
        assert_eq!(iso_secs("1970-01-02T00:00:01Z"), Some(86_401));
        assert_eq!(iso_secs("2026-12-23T00:06:24Z"), Some(1_797_984_384));
        assert_eq!(iso_secs("yesterday"), None);
        let dir = std::env::temp_dir().join(format!("heat3d-cw-unknown-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("cs2").join("de_nuke")).unwrap();
        std::fs::write(dir.join("cs2").join("de_nuke").join("de_nuke.glb"), b"glTF").unwrap();
        std::fs::create_dir_all(dir.join("r6").join("Bank")).unwrap();
        std::fs::write(dir.join("r6").join("Bank").join("bank_level.glb"), b"glTF").unwrap();
        std::fs::create_dir_all(dir.join("model-packs").join("pack")).unwrap();
        std::fs::write(dir.join("model-packs").join("pack").join("tank.glb"), b"glTF").unwrap();
        let rec = |at: &str| {
            parse_record("cs2", json!({ "extractor": "heat3d-cs2", "entries": { "de_nuke": { "extractor_version": "1.9.0", "extracted_at": at, "outputs": ["cs2/de_nuke/de_nuke.glb"] } } }).to_string().as_bytes()).unwrap()
        };
        // The file was written now: years after a record of 2020, not after one of a minute ago.
        let old = vec![rec("2020-01-01T00:00:00Z")];
        let e = pick(&old, "heat3d-cs2", "cs2", None, "de_nuke").unwrap();
        assert!(rewritten(&dir, e));
        let fresh = vec![rec(&{
            let t = now();
            let (d, s) = (t / 86_400, t % 86_400);
            // Civil date of `d` (the inverse of iso_secs), good enough for the test.
            let z = d as i64 + 719_468;
            let era = z.div_euclid(146_097);
            let doe = z - era * 146_097;
            let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
            let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
            let mp = (5 * doy + 2) / 153;
            let day = doy - (153 * mp + 2) / 5 + 1;
            let month = if mp < 10 { mp + 3 } else { mp - 9 };
            let year = yoe + era * 400 + i64::from(month <= 2);
            format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z", s / 3600, s / 60 % 60, s % 60)
        })];
        assert!(!rewritten(&dir, pick(&fresh, "heat3d-cs2", "cs2", None, "de_nuke").unwrap()));
        // The names in the levels folder: files and folders of the games, not the packs.
        let names = level_names(&dir);
        let has = |tool: &str, game: &str, id: &str| names.has(&old, tool, game, id);
        assert!(has("heat3d-cs2", "cs2", "de_nuke") && has("heat3d-cs2", "cs2", "bank") && has("heat3d-cs2", "cs2", "bank_level"));
        assert!(!has("heat3d-cs2", "cs2", "tank") && !has("heat3d-cs2", "cs2", "pack"));
        // De_nuke "to replace" but rewritten, de_dust2 "to replace" but named by no record, Bank "new" but
        // there: all left alone and told.
        let mut c = ToolContent {
            tool: "heat3d-cs2".into(),
            games: vec![GameContent {
                game: "cs2".into(),
                label: "CS2".into(),
                found: true,
                replace_maps: vec!["de_nuke".into(), "de_dust2".into()],
                new_maps: vec!["Bank".into(), "Oregon".into()],
                ..Default::default()
            }],
            ..Default::default()
        };
        hold_back(
            &mut c,
            "1.11.0",
            |g, id| {
                let e = pick(&old, "heat3d-cs2", &g.game, None, id)?;
                Some(if rewritten(&dir, e) { Made::Unknown } else { Made::Version(e.version.clone()) })
            },
            |g, id| has("heat3d-cs2", &g.game, id),
        );
        let g = &c.games[0];
        assert_eq!((g.replace_maps.clone(), g.new_maps.clone()), (vec![], vec!["Oregon".to_string()]));
        assert_eq!(g.made_unknown, ["de_nuke", "de_dust2", "Bank"]);
        let n = notices(&c, &BTreeMap::new());
        assert_eq!(n.iter().map(|n| (n.kind, n.count, n.action.is_some())).collect::<Vec<_>>(), [("maps", 1, true), ("unknown", 3, false)]);
        assert_eq!(n[0].action, Some(json!({ "game": "cs2", "maps": ["Oregon"] })), "its button makes no Bank again");
        // The look's own extract leaves out what is there.
        let mut new: cut_off::Ids = BTreeMap::new();
        new.insert("r6".into(), ["Bank".to_string(), "Oregon".to_string(), "content:catalog".to_string()].into_iter().collect());
        new.insert("cs2".into(), ["de_nuke".to_string()].into_iter().collect());
        assert!(skip_existing(&mut new, |game, id| has("heat3d-cs2", game, id)));
        assert_eq!(new.len(), 1);
        assert_eq!(new["r6"].iter().cloned().collect::<Vec<_>>(), ["Oregon", "content:catalog"]);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn another_games_map_of_the_same_name_does_not_stand_in_for_a_new_one() {
        let dir = std::env::temp_dir().join(format!("heat3d-names-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        for f in ["assetto-corsa/courses/monza.glb", "assetto-corsa/courses/spa.glb", "acc/courses/spa.glb", "old/imola/imola.glb", "loose.glb"] {
            std::fs::create_dir_all(dir.join(f).parent().unwrap()).unwrap();
            std::fs::write(dir.join(f), b"x").unwrap();
        }
        let of = |folder: &str, tool: &str| parse_record(folder, json!({ "extractor": tool, "entries": {} }).to_string().as_bytes()).unwrap();
        let records = [of("assetto-corsa", "heat3d-assettocorsa"), of("acc", "heat3d-old-acc")];
        let names = level_names(&dir);
        let has = |tool: &str, game: &str, id: &str| names.has(&records, tool, game, id);
        // Assetto Corsa's own Monza is there for its own tool, and says nothing about Competizione's.
        assert!(has("heat3d-assettocorsa", "ac", "Monza"));
        assert!(!has("heat3d-acc", "acc", "Monza"));
        // In the game's own folder whoever made it, in a folder nobody keeps a record in, or beside the folders: there.
        assert!(has("heat3d-acc", "acc", "Spa") && has("heat3d-acc", "acc", "imola") && has("heat3d-acc", "acc", "loose"));
        let mut new: cut_off::Ids = BTreeMap::new();
        new.insert("acc".into(), ["Monza".to_string(), "Spa".to_string()].into_iter().collect());
        assert!(skip_existing(&mut new, |game, id| has("heat3d-acc", game, id)));
        assert_eq!(new["acc"].iter().cloned().collect::<Vec<_>>(), ["Monza"]);
        let _ = std::fs::remove_dir_all(dir);
    }

    fn notice_of(kind: &'static str, sig: &str) -> Notice {
        Notice {
            key: format!("heat3d-f:forza:{kind}"),
            tool: "heat3d-f".into(),
            game: "forza".into(),
            label: "Forza".into(),
            kind,
            count: 14,
            ids: vec![],
            item_kinds: vec!["car".into()],
            replaces: true,
            action: Some(json!({ "game": "forza", "content": ["catalog"] })),
            sig: sig.into(),
            waits: None,
        }
    }

    #[test]
    fn after_an_update_the_same_set_is_put_away_by_itself() {
        let n = notice_of("items", "0123456789abcdef");
        let mut tried = BTreeMap::new();
        tried.insert(n.key.clone(), Tried { sig: n.sig.clone(), tool_version: Some("1.6.0".into()), build: Some("77".into()), at: 1000 });
        let none = BTreeMap::new();
        let b77 = |_: &str| Some("77".to_string());
        let got = settle(vec![n.clone()], &tried, Some("1.6.0"), b77, Some(1000), &none);
        assert_eq!((got[0].kind, got[0].count, got[0].action.is_none(), got[0].replaces), ("again", 14, true, false));
        assert_eq!(got[0].key, "heat3d-f:forza:items:again");
        // Not yet looked at after the extract, another tool version, another build, another set: offered as before.
        assert_eq!(settle(vec![n.clone()], &tried, Some("1.6.0"), b77, Some(999), &none)[0].kind, "items");
        assert_eq!(settle(vec![n.clone()], &tried, Some("1.7.0"), b77, Some(1000), &none)[0].kind, "items");
        assert_eq!(settle(vec![n.clone()], &tried, Some("1.6.0"), |_| Some("78".to_string()), Some(1000), &none)[0].kind, "items");
        assert_eq!(settle(vec![notice_of("items", "fedcba9876543210")], &tried, Some("1.6.0"), b77, Some(1000), &none)[0].kind, "items");
        // Put away: gone.
        let mut seen = BTreeMap::new();
        seen.insert(got[0].key.clone(), got[0].sig.clone());
        assert!(settle(vec![n], &tried, Some("1.6.0"), b77, Some(1000), &seen).is_empty());
    }

    #[test]
    fn while_the_game_runs_or_updates_nothing_is_offered() {
        let told = Notice { action: None, replaces: false, ..notice_of("added", "1111111111111111") };
        let list = vec![notice_of("items", "0123456789abcdef"), notice_of("replace", "fedcba9876543210"), told.clone()];
        let mut busy = BTreeMap::new();
        busy.insert("forza".to_string(), "updating".to_string());
        let got = wait_for_games(list.clone(), &busy, &BTreeMap::new());
        assert_eq!(got.iter().map(|n| (n.kind, n.action.is_some())).collect::<Vec<_>>(), [("added", false), ("waiting", false)]);
        assert_eq!((got[1].waits.as_deref(), got[1].count), (Some("updating"), 28));
        assert_eq!(wait_for_games(list.clone(), &BTreeMap::new(), &BTreeMap::new()), list, "a free game: as it was");
        let mut seen = BTreeMap::new();
        seen.insert(got[1].key.clone(), got[1].sig.clone());
        assert_eq!(wait_for_games(list, &busy, &seen), vec![told]);
    }

    #[test]
    fn what_is_kept_merges_two_windows() {
        let dir = std::env::temp_dir().join(format!("heat3d-cw-saved-{}", std::process::id()));
        let w = Watch::load(&dir);
        w.inner.lock().unwrap().saved.tools.insert("heat3d-a".into(), ToolRun { at: 100, ..Default::default() });
        w.save();
        // Another window wrote a newer run of b and put a notice away.
        let mut other = Saved::load(&dir.join("content.json"));
        other.tools.insert("heat3d-b".into(), ToolRun { at: 200, skipped: Some("running".into()), ..Default::default() });
        other.tools.insert("heat3d-a".into(), ToolRun { at: 50, ..Default::default() });
        other.seen.insert("k".into(), "0123456789abcdef".into());
        std::fs::write(dir.join("content.json"), serde_json::to_vec(&other).unwrap()).unwrap();
        w.reload();
        let s = w.inner.lock().unwrap().saved.clone();
        assert_eq!(s.tools["heat3d-a"].at, 100, "the newer run stays");
        assert_eq!(s.tools["heat3d-b"].skipped.as_deref(), Some("running"));
        assert_eq!(s.seen["k"], "0123456789abcdef");
        // One window at a time.
        let a = try_lock(&dir.join("content-watch.lock"));
        assert!(a.is_some());
        assert!(try_lock(&dir.join("content-watch.lock")).is_none());
        drop(a);
        assert!(try_lock(&dir.join("content-watch.lock")).is_some());
        let _ = std::fs::remove_dir_all(dir);
    }
}

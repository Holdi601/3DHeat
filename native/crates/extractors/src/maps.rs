//! New maps: what an installed map extractor finds in the user's install
//! against what it already extracted (`<exe> status --json`), and extracting
//! them (`<exe> extract ... --progress-json`), whose JSON lines the panel
//! follows map by map. The manager keeps the last status of each extractor
//! until a fresh refresh or an extract finishes; nothing of it is stored.

use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::BufReader;

use crate::manager::Manager;

const STATES: &[&str] = &["new", "changed", "outdated", "current", "missing"];
const MAX_MAPS: usize = 20_000;
const MAX_STATUS_OUT: usize = 16 << 20;
const MAX_LOG: usize = 500;
/// Extracts waiting for one tool at most.
const MAX_QUEUED: usize = 50;

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MapLine {
    pub id: String,
    pub title: String,
    /// `new`, `changed`, `outdated`, `current`, `missing`.
    pub state: String,
    pub extracted_version: Option<String>,
    /// Content that is not a map (`catalog`, `models`, `cars`, ...; `map` for a map).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, PartialEq)]
pub struct Counts {
    pub new: u64,
    pub changed: u64,
    pub outdated: u64,
    pub current: u64,
    pub missing: u64,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Game {
    pub game: String,
    pub label: String,
    pub found: bool,
    pub build: Option<String>,
    pub maps: Vec<MapLine>,
    pub counts: Counts,
    /// Content beside the maps (a catalogue, a model pack), by the same states; tools before the
    /// content kit list none.
    pub content: Vec<MapLine>,
}

/// What `status --json` said (or why it said nothing), and when (seconds since 1970).
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Status {
    pub version: Option<String>,
    pub levels: Option<String>,
    pub games: Vec<Game>,
    pub error: Option<String>,
    pub at: u64,
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn clip(s: &str, n: usize) -> String {
    s.chars().filter(|c| !c.is_control()).take(n).collect()
}

/// A map or game key as the extractor names it: plain, and never taken for an option.
fn key_ok(s: &str) -> bool {
    !s.is_empty() && s.len() <= 200 && !s.starts_with('-') && !s.chars().any(char::is_control)
}

fn failed(e: &str) -> Status {
    Status { version: None, levels: None, games: vec![], error: Some(e.into()), at: now() }
}

/// Reads an extractor's `status --json` answer.
pub fn parse_status(stdout: &[u8]) -> Status {
    let text = String::from_utf8_lossy(stdout);
    let Some(v) = text.find('{').and_then(|at| serde_json::from_str::<Value>(text[at..].trim()).ok()) else {
        return failed("the extractor's status said nothing readable");
    };
    let s = |v: &Value, k: &str, n: usize| v.get(k).and_then(Value::as_str).map(|x| clip(x, n));
    let Some(games) = v.get("games").and_then(Value::as_array) else { return failed("the extractor's status listed no games") };
    let mut total = 0;
    let games = games
        .iter()
        .take(64)
        .filter_map(|g| {
            let game = s(g, "game", 200).filter(|k| key_ok(k))?;
            let maps: Vec<MapLine> = g
                .get("maps")
                .and_then(Value::as_array)
                .map(|m| m.as_slice())
                .unwrap_or_default()
                .iter()
                .filter_map(|m| {
                    let state = s(m, "state", 16).filter(|x| STATES.contains(&x.as_str()))?;
                    let id = s(m, "id", 200).filter(|k| key_ok(k))?;
                    Some(MapLine { title: s(m, "title", 200).unwrap_or_else(|| id.clone()), id, state, extracted_version: s(m, "extracted_version", 64), kind: None })
                })
                .take(MAX_MAPS.saturating_sub(total))
                .collect();
            let content: Vec<MapLine> = g
                .get("content")
                .and_then(Value::as_array)
                .map(|m| m.as_slice())
                .unwrap_or_default()
                .iter()
                .take(256)
                .filter_map(|m| {
                    let state = s(m, "state", 16).filter(|x| STATES.contains(&x.as_str()))?;
                    let id = s(m, "id", 200).filter(|k| key_ok(k) && !k.contains(':'))?;
                    Some(MapLine {
                        title: s(m, "title", 200).unwrap_or_else(|| id.clone()),
                        id,
                        state,
                        extracted_version: s(m, "extracted_version", 64),
                        kind: s(m, "kind", 32),
                    })
                })
                .collect();
            total += maps.len();
            let mut counts = Counts::default();
            for m in &maps {
                *match m.state.as_str() {
                    "new" => &mut counts.new,
                    "changed" => &mut counts.changed,
                    "outdated" => &mut counts.outdated,
                    "current" => &mut counts.current,
                    _ => &mut counts.missing,
                } += 1;
            }
            // The extractor's own counts where it gives them (a list may be cut short here).
            if let Some(c) = g.get("counts") {
                let n = |k: &str, d: u64| c.get(k).and_then(Value::as_u64).unwrap_or(d);
                counts = Counts {
                    new: n("new", counts.new),
                    changed: n("changed", counts.changed),
                    outdated: n("outdated", counts.outdated),
                    current: n("current", counts.current),
                    missing: n("missing", counts.missing),
                };
            }
            Some(Game {
                label: s(g, "label", 200).unwrap_or_else(|| game.clone()),
                game,
                found: g.get("found").and_then(Value::as_bool).unwrap_or(false),
                build: s(g, "build", 100),
                maps,
                counts,
                content,
            })
        })
        .collect();
    Status { version: s(&v, "version", 64), levels: s(&v, "levels", 1024), games, error: None, at: now() }
}

/// Which maps to extract: those of some states, or named ones; of one game, or every game.
/// `content` names content entries (`catalog`, ...), extracted as `content:<id>`.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct ExtractRequest {
    pub game: Option<String>,
    pub new: bool,
    pub changed: bool,
    pub outdated: bool,
    pub maps: Vec<String>,
    pub content: Vec<String>,
    /// Someone waits for it (the map of the match on the screen): before what waits, and what runs makes room.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub first: bool,
}

impl ExtractRequest {
    /// Every new map of the tool or of one of its games.
    fn all_new(&self) -> bool {
        self.new && self.maps.is_empty() && self.content.is_empty()
    }

    /// What is left of it once `done` came out; none when that was all.
    fn rest(mut self, done: &[MapDone]) -> Option<ExtractRequest> {
        let ok = |id: &str| done.iter().any(|d| d.state == "ok" && d.id == id);
        self.maps.retain(|m| !ok(m));
        self.content.retain(|c| !ok(&format!("content:{c}")));
        let flags = self.new || self.changed || self.outdated;
        (flags || !self.maps.is_empty() || !self.content.is_empty()).then_some(self)
    }
}

/// The command line for an extract, every game key and map id one the last status listed.
pub fn extract_args(req: &ExtractRequest, status: &Status) -> Result<Vec<String>, String> {
    let mut args = vec!["extract".to_string()];
    let games: Vec<&Game> = match &req.game {
        Some(g) => vec![status.games.iter().find(|x| &x.game == g).ok_or("no such game in the extractor's status")?],
        None => status.games.iter().collect(),
    };
    if let Some(g) = &req.game {
        args.extend(["--game".to_string(), g.clone()]);
    }
    for (on, flag) in [(req.new, "--new"), (req.changed, "--changed"), (req.outdated, "--outdated")] {
        if on {
            args.push(flag.into());
        }
    }
    for m in &req.maps {
        if !key_ok(m) || !games.iter().any(|g| g.maps.iter().any(|x| &x.id == m)) {
            return Err("a map the extractor's status does not list".into());
        }
        args.push(m.clone());
    }
    for c in &req.content {
        if !key_ok(c) || c.contains(':') || !games.iter().any(|g| g.content.iter().any(|x| &x.id == c)) {
            return Err("content the extractor's status does not list".into());
        }
        args.push(format!("content:{c}"));
    }
    if args.len() == 1 + 2 * usize::from(req.game.is_some()) {
        return Err("nothing chosen to extract".into());
    }
    args.push("--progress-json".into());
    Ok(args)
}

/// One map an extract finished.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct MapDone {
    pub index: u64,
    pub id: String,
    /// `ok` or `failed`.
    pub state: String,
    pub detail: String,
}

/// An extract under way, or how the last one went.
#[derive(Clone, Debug, Default, Serialize, PartialEq)]
pub struct Extract {
    pub running: bool,
    pub total: u64,
    pub ok: u64,
    pub failed: u64,
    /// The maps finished so far, in order (the last few hundred).
    pub maps: Vec<MapDone>,
    pub error: Option<String>,
    pub finished: bool,
    /// How far the map under way is, when the tool says it (`{"event":"step"}`); none between maps.
    pub step: Option<Step>,
    /// Seconds the whole run is guessed to take, low and high, when the tool says it (`{"event":"plan"}`).
    pub plan: Option<[u64; 2]>,
}

/// The map under way: its stage ("read", "build", "write"), the share of it done, and the time left
/// for it and for the whole run as rough ranges in seconds (none until the tool can tell).
#[derive(Clone, Debug, Default, Serialize, PartialEq)]
pub struct Step {
    pub index: u64,
    pub id: String,
    pub stage: String,
    pub fraction: f64,
    pub left: Option<[u64; 2]>,
    #[serde(rename = "runLeft")]
    pub run_left: Option<[u64; 2]>,
}

/// `[low, high]` seconds from a JSON pair, low never above high.
fn span(v: Option<&Value>) -> Option<[u64; 2]> {
    let a = v?.as_array()?;
    let (lo, hi) = (a.first()?.as_f64()?, a.get(1)?.as_f64()?);
    if !(lo.is_finite() && hi.is_finite()) || lo < 0.0 || hi < lo {
        return None;
    }
    Some([lo.round() as u64, hi.round() as u64])
}

impl Extract {
    /// Takes one line of `--progress-json`; anything else is ignored.
    pub fn take(&mut self, line: &str) {
        let Ok(v) = serde_json::from_str::<Value>(line.trim()) else { return };
        let n = |k: &str| v.get(k).and_then(Value::as_u64);
        let s = |k: &str, len: usize| v.get(k).and_then(Value::as_str).map(|x| clip(x, len)).unwrap_or_default();
        match v.get("event").and_then(Value::as_str) {
            Some("start") => self.total = n("total").unwrap_or(0),
            Some("plan") => self.plan = span(v.get("seconds")),
            Some("step") => {
                let f = v.get("fraction").and_then(Value::as_f64).filter(|f| f.is_finite()).unwrap_or(0.0);
                self.step = Some(Step {
                    index: n("index").unwrap_or(self.ok + self.failed + 1),
                    id: s("id", 200),
                    stage: s("stage", 16),
                    fraction: f.clamp(0.0, 1.0),
                    left: span(v.get("left")),
                    run_left: span(v.get("runLeft")),
                });
            }
            Some("map") => {
                self.step = None;
                let state = if s("state", 16) == "ok" { "ok" } else { "failed" };
                if state == "ok" {
                    self.ok += 1;
                } else {
                    self.failed += 1;
                }
                self.maps.push(MapDone { index: n("index").unwrap_or(self.ok + self.failed), id: s("id", 200), state: state.into(), detail: s("detail", 600) });
                if self.maps.len() > MAX_LOG {
                    self.maps.remove(0);
                }
            }
            Some("done") => {
                self.finished = true;
                self.step = None;
                self.ok = n("ok").unwrap_or(self.ok);
                self.failed = n("failed").unwrap_or(self.failed);
            }
            _ => {}
        }
    }
}

impl Manager {
    /// The extractor's map status: the kept one unless `fresh` (or none is kept), else `status --json` now.
    pub async fn map_status(&self, id: &str, fresh: bool) -> Status {
        if !fresh {
            if let Some(s) = self.inner.lock().unwrap().status.get(id) {
                return s.clone();
            }
        }
        let s = self.run_status(id).await;
        self.inner.lock().unwrap().status.insert(id.into(), s.clone());
        s
    }

    async fn run_status(&self, id: &str) -> Status {
        self.run_status_as(id, false).await
    }

    /// `status --json` now, at low priority with `low` (the unattended content check).
    pub(crate) async fn run_status_as(&self, id: &str, low: bool) -> Status {
        let (_, mut c) = match self.command_as(id, low) {
            Ok(c) => c,
            Err(e) => return failed(&e),
        };
        c.args(["status", "--json"]).env("HEAT3D_NO_UPDATE", "1");
        let out = match crate::leash::run(c, low, self.cfg.status_timeout, MAX_STATUS_OUT, || false).await {
            Err(e) => return failed(&format!("the map status: {e}")),
            Ok(o) => o,
        };
        let mut s = parse_status(&out.stdout);
        if s.error.is_some() && !out.status.success() {
            s.error = Some(format!("the map status ended with {}", out.status));
        }
        s
    }

    /// Whether the extractor is extracting, or the content check runs it (either way, it is busy).
    pub(crate) fn extracting(&self, id: &str) -> bool {
        self.inner.lock().unwrap().extracts.get(id).is_some_and(|x| x.running) || self.watch.checking(id)
    }

    /// Whether any extractor extracts or is about to.
    pub(crate) fn any_extract(&self) -> bool {
        let inner = self.inner.lock().unwrap();
        inner.extracts.values().any(|x| x.running) || inner.queued.values().any(|q| !q.is_empty()) || inner.plugin_jobs.values().any(|j| matches!(j.phase, "installing" | "extracting"))
    }

    /// Takes fetched maps out of the levels folder again (`level_files.rs`), not while the extractor writes there.
    pub(crate) async fn remove_levels(&self, id: &str, paths: Vec<String>) -> Result<crate::level_files::Removed, String> {
        if self.busy(id) || self.extracting(id) || self.running(id) {
            return Err("it is busy".into());
        }
        let root = self.levels();
        let r = tokio::task::spawn_blocking(move || crate::level_files::remove_levels(&root, &paths)).await.map_err(|e| e.to_string())?;
        // What is there has changed: the next look asks the extractor.
        self.inner.lock().unwrap().status.remove(id);
        r
    }

    /// Starts extracting maps in the background; the state follows it map by map. While the tool
    /// extracts or the content check asks it, the extract waits its turn (`queued`).
    pub async fn extract(self: &Arc<Self>, id: &str, req: ExtractRequest) -> Result<(), String> {
        if self.running(id) {
            return Err("close the extractor's window first".into());
        }
        if self.busy(id) {
            return Err("it is busy".into());
        }
        let status = self.map_status(id, false).await;
        let args = extract_args(&req, &status)?;
        if req.all_new() && !self.wants_all(id) {
            self.change(|s| _ = s.all_maps.insert(id.into()))?;
        }
        if self.extracting(id) {
            return self.wait_in_line(id, req);
        }
        // The notices this starts (their sets, the tool's version, the games' builds), kept once it ended.
        let tried = crate::content_watch::acting_on(self, id, &req);
        // Behind the programs in use: nobody can wait for a whole game's maps, and a replay being converted comes first.
        let (_, c) = self.command_as(id, true)?;
        let mut c = tokio::process::Command::from(c);
        c.args(&args).env("HEAT3D_NO_UPDATE", "1").stdout(std::process::Stdio::piped()).kill_on_drop(true);
        let mut child = c.spawn().map_err(|e| format!("could not start it: {e}"))?;
        let stdout = child.stdout.take().ok_or("no output from the extractor")?;
        let cancel = Arc::new(tokio::sync::Notify::new());
        {
            let mut inner = self.inner.lock().unwrap();
            if inner.extracts.get(id).is_some_and(|x| x.running) {
                return Err("it is busy".into());
            }
            inner.extracts.insert(id.into(), Extract { running: true, ..Default::default() });
            inner.cancels.insert(id.into(), cancel.clone());
            inner.at_work.insert(id.into(), req.clone());
        }
        let (m, id) = (self.clone(), id.to_string());
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout);
            let mut cancelled = false;
            loop {
                tokio::select! {
                    l = crate::leash::said(&mut lines) => match l {
                        Some(l) => {
                            if let Some(x) = m.inner.lock().unwrap().extracts.get_mut(&id) {
                                x.take(&l);
                            }
                        }
                        None => break,
                    },
                    _ = cancel.notified() => {
                        cancelled = true;
                        let _ = child.start_kill();
                        break;
                    }
                }
            }
            let ended = tokio::time::timeout(Duration::from_secs(30), child.wait()).await;
            // Made room for a map someone waits for: what is left of it comes right after that one.
            let gave_way = {
                let mut inner = m.inner.lock().unwrap();
                inner.cancels.remove(&id);
                inner.at_work.remove(&id);
                let gave_way = inner.gave_way.remove(&id) && cancelled;
                let done = inner.extracts.get(&id).map(|x| x.maps.clone()).unwrap_or_default();
                if let Some(rest) = req.clone().rest(&done).filter(|_| gave_way) {
                    let q = inner.queued.entry(id.clone()).or_default();
                    let at = q.iter().take_while(|r| r.first).count();
                    q.insert(at, rest);
                }
                gave_way
            };
            if cancelled {
                // A map cut off in the middle left files behind: noted, so the next look makes it again.
                crate::content_watch::cut_short(&m, &id, &req);
            }
            // The counts after the extract, taken before it is said to be over: whoever follows the
            // extract (the panel) reads the new counts with its end.
            m.map_status(&id, true).await;
            let finished = m.inner.lock().unwrap().extracts.get(&id).is_some_and(|x| x.finished);
            if finished && !cancelled {
                crate::content_watch::tried(&m, tried);
            }
            // Its notices follow what was extracted (looked at again once the extract is over).
            crate::content_watch::after_extract(&m, &id);
            {
                let mut inner = m.inner.lock().unwrap();
                if let Some(x) = inner.extracts.get_mut(&id) {
                    x.running = false;
                    if gave_way {
                        x.error = None;
                    } else if cancelled {
                        x.error = Some("stopped".into());
                    } else if !x.finished {
                        x.error = Some(match ended {
                            Ok(Ok(s)) if s.success() => "the extract ended without saying it was done".into(),
                            Ok(Ok(s)) => format!("the extract ended with {s}"),
                            _ => "the extract did not end".into(),
                        });
                    }
                }
            }
            // The next one that waited.
            m.start_queued(&id);
        });
        Ok(())
    }

    /// The tool is in use: the extract waits, one somebody waits for (`first`) before all others; for that
    /// one the extract under way makes room, and goes on after it.
    fn wait_in_line(&self, id: &str, req: ExtractRequest) -> Result<(), String> {
        let mut inner = self.inner.lock().unwrap();
        let inner = &mut *inner;
        if inner.at_work.get(id) == Some(&req) {
            return Ok(());
        }
        let q = inner.queued.entry(id.into()).or_default();
        if q.contains(&req) {
            return Ok(());
        }
        if q.len() >= MAX_QUEUED {
            return Err("too many extracts wait already".into());
        }
        if !req.first {
            q.push_back(req);
            return Ok(());
        }
        q.insert(q.iter().take_while(|r| r.first).count(), req);
        if inner.at_work.get(id).is_some_and(|r| !r.first) && inner.gave_way.insert(id.into()) {
            if let Some(c) = inner.cancels.get(id) {
                c.notify_one();
            }
        }
        Ok(())
    }

    /// Whether somebody waits for a map of this tool while the regular look uses it.
    pub(crate) fn hurried(&self, id: &str) -> bool {
        self.inner.lock().unwrap().queued.get(id).is_some_and(|q| q.front().is_some_and(|r| r.first))
    }

    /// Starts the next extract that waited for the tool (none while it is still in use).
    pub(crate) fn start_queued(self: &Arc<Self>, id: &str) {
        if self.extracting(id) {
            return;
        }
        let Some(req) = self.inner.lock().unwrap().queued.get_mut(id).and_then(|q| q.pop_front()) else { return };
        let (m, id) = (self.clone(), id.to_string());
        tokio::spawn(async move {
            if let Err(e) = m.extract(&id, req).await {
                let mut inner = m.inner.lock().unwrap();
                inner.extracts.insert(id.clone(), Extract { error: Some(e), ..Default::default() });
            }
        });
    }

    /// How many extracts wait for the tool.
    pub fn queued(&self, id: &str) -> usize {
        self.inner.lock().unwrap().queued.get(id).map_or(0, |q| q.len())
    }

    /// Stops an extract under way (the map in progress is not finished), and the ones that waited for it. Every map of
    /// a game stopped is not wanted any more: the regular look does not go on with it by itself.
    pub fn cancel_extract(&self, id: &str) -> bool {
        let (stopped, all) = {
            let mut inner = self.inner.lock().unwrap();
            let waited = inner.queued.remove(id).unwrap_or_default();
            inner.gave_way.remove(id);
            let all = inner.at_work.get(id).into_iter().chain(&waited).any(|r| r.all_new());
            (inner.cancels.get(id).map(|c| c.notify_one()).is_some() || !waited.is_empty(), all)
        };
        if all && self.wants_all(id) {
            let _ = self.change(|s| _ = s.all_maps.remove(id));
        }
        stopped
    }

    /// Stops only the map somebody waited for (`first`); what made room for it goes on.
    pub fn cancel_first(&self, id: &str) -> bool {
        let mut inner = self.inner.lock().unwrap();
        let mut waited = false;
        if let Some(q) = inner.queued.get_mut(id) {
            let before = q.len();
            q.retain(|r| !r.first);
            waited = q.len() != before;
        }
        let at_work = inner.at_work.get(id).is_some_and(|r| r.first);
        (at_work && inner.cancels.get(id).map(|c| c.notify_one()).is_some()) || waited
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const STATUS: &str = r#"{"id":"heat3d-x","version":"1.0.0","levels":"L","games":[{"game":"g","label":"Game","found":true,"build":null,
        "maps":[{"id":"a","title":"A","state":"new","extracted_version":null},{"id":"b","title":"B","state":"current","extracted_version":"1.0.0"},
        {"id":"--all","title":"evil","state":"new"},{"id":"c","state":"bogus"}],"counts":{"new":1,"changed":0,"outdated":0,"current":1,"missing":0}}]}"#;

    #[test]
    fn status_is_read_and_checked() {
        let s = parse_status(STATUS.as_bytes());
        assert_eq!(s.error, None);
        assert_eq!(s.games.len(), 1);
        let g = &s.games[0];
        assert_eq!(g.maps.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["a", "b"], "an option-like id and a bad state are dropped");
        assert_eq!((g.counts.new, g.counts.current), (1, 1));
        assert!(parse_status(b"oops").error.is_some());
        let replay = parse_status(br#"{"games":[{"game":"r","label":"R","found":true,"maps":[]}]}"#);
        assert_eq!(replay.games[0].counts, Counts::default());
    }

    #[test]
    fn extract_args_name_only_listed_maps() {
        let s = parse_status(STATUS.as_bytes());
        let r = |game: Option<&str>, new: bool, maps: &[&str]| ExtractRequest { game: game.map(String::from), new, maps: maps.iter().map(|m| m.to_string()).collect(), ..Default::default() };
        assert_eq!(extract_args(&r(None, true, &[]), &s).unwrap(), ["extract", "--new", "--progress-json"]);
        assert_eq!(extract_args(&r(Some("g"), false, &["a"]), &s).unwrap(), ["extract", "--game", "g", "a", "--progress-json"]);
        assert!(extract_args(&r(None, false, &[]), &s).is_err(), "nothing chosen");
        assert!(extract_args(&r(Some("g"), false, &[]), &s).is_err(), "nothing chosen");
        assert!(extract_args(&r(None, false, &["--all"]), &s).is_err());
        assert!(extract_args(&r(None, false, &["zzz"]), &s).is_err());
        assert!(extract_args(&r(Some("other"), true, &[]), &s).is_err());
        let with = parse_status(br#"{"games":[{"game":"g","label":"G","found":true,"maps":[],
            "content":[{"id":"catalog","kind":"catalog","title":"Vehicles","state":"changed"},{"id":"x:y","state":"new"}]}]}"#);
        assert_eq!(with.games[0].content.len(), 1, "an id with a colon is dropped");
        let c = |ids: &[&str]| ExtractRequest { game: Some("g".into()), content: ids.iter().map(|m| m.to_string()).collect(), ..Default::default() };
        assert_eq!(extract_args(&c(&["catalog"]), &with).unwrap(), ["extract", "--game", "g", "content:catalog", "--progress-json"]);
        assert!(extract_args(&c(&["models"]), &with).is_err(), "only listed content");
        assert!(extract_args(&c(&["catalog"]), &s).is_err(), "a status without content");
    }

    #[test]
    fn progress_lines_are_followed() {
        let mut x = Extract::default();
        for l in [r#"{"event":"start","total":2}"#, "noise", r#"{"event":"map","index":1,"id":"a","state":"ok","detail":""}"#,
            r#"{"event":"map","index":2,"id":"b","state":"failed","detail":"no file"}"#, r#"{"event":"done","ok":1,"failed":1}"#] {
            x.take(l);
        }
        assert_eq!((x.total, x.ok, x.failed, x.finished), (2, 1, 1, true));
        assert_eq!(x.maps[1].detail, "no file");
        assert_eq!((x.step.clone(), x.plan), (None, None), "tools without steps as before");
    }

    #[test]
    fn steps_inside_a_map_and_the_run_plan_are_followed() {
        let mut x = Extract::default();
        x.take(r#"{"event":"start","total":2}"#);
        x.take(r#"{"event":"plan","total":2,"seconds":[300,900]}"#);
        assert_eq!(x.plan, Some([300, 900]));
        x.take(r#"{"event":"step","index":1,"id":"a","stage":"read","fraction":0.01}"#);
        let st = x.step.clone().unwrap();
        assert_eq!((st.index, st.id.as_str(), st.stage.as_str(), st.left, st.run_left), (1, "a", "read", None, None));
        x.take(r#"{"event":"step","index":1,"id":"a","stage":"build","fraction":7,"left":[40,90],"runLeft":[200,500]}"#);
        let st = x.step.clone().unwrap();
        assert_eq!((st.fraction, st.left, st.run_left), (1.0, Some([40, 90]), Some([200, 500])));
        x.take(r#"{"event":"step","index":1,"id":"a","stage":"build","fraction":0.5,"left":[90,40]}"#);
        assert_eq!(x.step.as_ref().unwrap().left, None, "a range upside down is no range");
        x.take(r#"{"event":"map","index":1,"id":"a","state":"ok","detail":""}"#);
        assert_eq!(x.step, None, "between maps no step");
        let json = serde_json::to_value(&Extract { step: Some(Step { run_left: Some([1, 2]), ..Default::default() }), ..Default::default() }).unwrap();
        assert_eq!(json["step"]["runLeft"], serde_json::json!([1, 2]));
    }
}

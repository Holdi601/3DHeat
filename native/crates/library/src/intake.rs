//! New replays, taken in by themselves: found where the games write them,
//! converted once their game has finished writing, checked, and the originals
//! then left, moved or put into the recycle bin, by each game's own rule
//! (`settings::Replays`).
//!
//! There is one queue (`jobs`) and one table of what came in (`intake`), both
//! in the catalogue, so any number of programs may look at the same folders at
//! once (the app, the Library's window, the companion the Watcher starts):
//! each replay is one row, and whoever changes its state first has it. A
//! program holds a lock file while it runs; what a program left half done is
//! taken up by another as soon as that lock is gone.
//!
//! The states of a row:
//!
//!   new        seen; perhaps still being written
//!   waiting    finished, but it cannot be converted now (`reason`)
//!   queued     a job has it
//!   converted  its match is in its place; what becomes of the original is next
//!   settling   being decided
//!   kept, moved, deleted   done
//!   doubtful   converted, but not surely whole: the original stays (`reason`)
//!   failed     not converted: the original stays (`reason`)
//!
//! Order on the disk: the match is written and synced, then the log says what
//! is about to happen, then the original goes. Power lost between any two of
//! them loses nothing: the match is checked again before the original is touched.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use anyhow::{anyhow, Context, Result};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::db::now_ms;
use crate::extractors::{self, Extractor};
use crate::settings::{After, Rule};
use crate::verify::{self, Doubt};
use crate::{jobs, normal_path, sys, Library};

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS intake (
  path TEXT PRIMARY KEY,
  game TEXT NOT NULL,
  format TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime INTEGER NOT NULL,
  oldest INTEGER NOT NULL,
  still INTEGER NOT NULL,
  state TEXT NOT NULL,
  reason TEXT,
  item INTEGER,
  job INTEGER,
  version TEXT,
  owner TEXT,
  updated INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS intake_state ON intake(state);
";

/// How long a file must stay as it is before it counts as finished (ms); while a game runs, longer:
/// some write in bursts. A match kept as one file a round waits for the next round.
#[derive(Debug, Clone, Copy)]
pub struct Patience {
    pub quiet: i64,
    pub playing: i64,
    pub rounds: i64,
}

impl Default for Patience {
    fn default() -> Self {
        Patience { quiet: 10_000, playing: 60_000, rounds: 600_000 }
    }
}

/// Seconds between two looks.
pub const EVERY: u64 = 15;
/// Room left on the matches' disk besides what a match may take.
const SPARE: u64 = 512 << 20;

/// `2026-01-02T03:04:05Z`.
pub fn iso(ms: i64) -> String {
    let s = ms.div_euclid(1000);
    let (d, t) = (s.div_euclid(86_400), s.rem_euclid(86_400));
    // Howard Hinnant's days to civil.
    let z = d + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let (day, month) = (doy - (153 * mp + 2) / 5 + 1, if mp < 10 { mp + 3 } else { mp - 9 });
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z", t / 3600, t / 60 % 60, t % 60)
}

/// One replay on the disk: a file, or a folder with a file a round.
#[derive(Debug, Clone)]
pub struct Replay {
    pub path: PathBuf,
    pub game: String,
    pub format: String,
    pub files: Vec<PathBuf>,
    pub size: i64,
    pub mtime: i64,
    pub oldest: i64,
}

impl Replay {
    fn rounds(&self) -> bool {
        self.format == "rec"
    }
}

/// The folder of the match a round file belongs to, where its game keeps a match as a folder with a file a round
/// (`Match-2026-01-02_20-15-00-12/Match-2026-01-02_20-15-00-12-R01.rec`); none for a file by itself.
pub fn rounds_folder(path: &Path, format: &str) -> Option<PathBuf> {
    let dir = path.parent().filter(|_| format == "rec" && !path.is_dir())?;
    dir.file_name().is_some_and(|n| n.to_string_lossy().to_lowercase().starts_with("match-")).then(|| dir.to_path_buf())
}

/// The catalogue's item of a match's first round, which stands for the match; `or` where it has none.
pub fn first_round(c: &rusqlite::Connection, dir: &Path, or: i64) -> Result<i64> {
    let Some(r) = replay_at(dir, "", "rec") else { return Ok(or) };
    Ok(c.query_row("SELECT id FROM items WHERE path = ?1 AND missing = 0", params![r.files[0].to_string_lossy()], |q| q.get(0)).optional()?.unwrap_or(or))
}

/// The replays of a place as they are now; none when it is gone.
fn replay_at(path: &Path, game: &str, format: &str) -> Option<Replay> {
    let files: Vec<PathBuf> = if path.is_dir() {
        let mut v: Vec<PathBuf> = std::fs::read_dir(path).ok()?.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x.eq_ignore_ascii_case(format)) && p.is_file()).collect();
        v.sort();
        v
    } else {
        vec![path.to_path_buf()]
    };
    let (mut size, mut mtime, mut oldest) = (0, 0, i64::MAX);
    for f in &files {
        let md = std::fs::metadata(f).ok()?;
        let t = crate::scan::mtime_ms(&md);
        size += md.len() as i64;
        mtime = mtime.max(t);
        oldest = oldest.min(t);
    }
    (!files.is_empty()).then(|| Replay { path: path.to_path_buf(), game: game.into(), format: format.into(), files, size, mtime, oldest })
}

/// A game whose replays a converter reads.
#[derive(Debug, Clone)]
pub struct Game {
    pub id: String,
    pub name: String,
    pub format: String,
    pub patterns: Vec<String>,
    /// Where the game writes them on this machine.
    pub folders: Vec<PathBuf>,
    /// The game is on this machine.
    pub found: bool,
}

/// The games with replay files, from the plugins' manifests.
pub fn games(data_dir: &Path) -> Vec<Game> {
    let env = heat3d_plugins::Env::current(Some(data_dir));
    // An app started for a test: it never looks where this machine's games write.
    let test = std::env::var_os("HEAT3D_NO_CONTENT_WATCH").is_some_and(|v| v == "1");
    let mut out: Vec<Game> = Vec::new();
    for m in heat3d_plugins::effective(data_dir) {
        let dirs = if test { Vec::new() } else { env.replay_folders(&m) };
        let here = env.detect(&m.id, &m.detect).is_some();
        for r in &m.replays {
            if out.iter().any(|g| g.id == r.game && g.format == r.format) {
                continue;
            }
            let folders: Vec<PathBuf> = dirs.iter().filter(|(g, f, _)| *g == r.game && *f == r.format).map(|(_, _, p)| p.clone()).collect();
            out.push(Game {
                id: r.game.clone(),
                name: m.games.iter().find(|g| g.id == r.game).map_or_else(|| m.name.clone(), |g| g.name.clone()),
                format: r.format.clone(),
                patterns: r.patterns.clone(),
                // A family of games: only the one whose folder is there is found.
                found: if m.games.len() > 1 { !folders.is_empty() } else { here || !folders.is_empty() },
                folders,
            });
        }
    }
    out
}

/// Every game's readable folder name, by its id.
pub fn game_folders(data_dir: &Path) -> BTreeMap<String, String> {
    heat3d_plugins::effective(data_dir).iter().flat_map(|m| m.games.iter()).filter(|g| g.id != "many" && g.id != "racing").map(|g| (g.id.clone(), crate::settings::folder_name(&g.name))).collect()
}

/// The folders looked at for a game: its own, and the ones the user added.
pub fn folders_of(g: &Game, rule: &Rule) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = Vec::new();
    for p in g.folders.iter().chain(&rule.folders) {
        let p = normal_path(p);
        if !v.contains(&p) {
            v.push(p);
        }
    }
    v
}

/// The replays in a game's folders written at `since` or later.
fn replays_in(g: &Game, rule: &Rule, skip: &[PathBuf]) -> Vec<Replay> {
    let mut paths: BTreeSet<PathBuf> = BTreeSet::new();
    for f in folders_of(g, rule) {
        // What the game writes itself lies at most a folder deep; a folder the user added may be sorted.
        let deep = if g.folders.iter().any(|x| normal_path(x) == f) { 2 } else { 5 };
        for e in walkdir::WalkDir::new(&f).max_depth(deep).into_iter().filter_entry(|e| e.depth() == 0 || !crate::kinds::skip_dir(&e.file_name().to_string_lossy())).flatten() {
            if !e.file_type().is_file() || !g.patterns.iter().any(|p| heat3d_plugins::wild(p, &e.file_name().to_string_lossy())) || skip.iter().any(|s| e.path().starts_with(s)) {
                continue;
            }
            // Read from the file, not from the folder's list: Windows keeps the list's time and size of an
            // open file as they were when it was opened.
            if std::fs::metadata(e.path()).is_ok_and(|m| crate::scan::mtime_ms(&m) >= rule.since) {
                paths.insert(if g.format == "rec" && e.depth() > 1 { e.path().parent().unwrap().to_path_buf() } else { e.path().to_path_buf() });
            }
        }
    }
    paths.iter().filter_map(|p| replay_at(p, &g.id, &g.format)).collect()
}

/// The folders no replay is new in: the library's own, an original moved there is no new replay.
fn own_folders_of(s: &crate::Settings) -> Vec<PathBuf> {
    let mut skip = vec![normal_path(&s.output_dir)];
    skip.extend(s.originals_of("x").parent().map(normal_path));
    skip
}

/// The replays from before converting came on that have no match yet, of the games that are converted now (`only`:
/// of these). They are left alone until the user says so (`take_older`).
fn older_replays(lib: &Library, only: Option<&[String]>) -> Result<Vec<(Game, i64, Vec<Replay>)>> {
    let s = lib.settings();
    let all = lib.extractors();
    let skip = own_folders_of(&s);
    let mut known: BTreeSet<String> = rows(lib, "1")?.into_iter().map(|r| r.path).collect();
    {
        let c = lib.reader()?;
        let mut st = c.prepare("SELECT path FROM items WHERE missing = 0 AND conv IN ('current', 'outdated')")?;
        for p in st.query_map([], |r| r.get::<_, String>(0))? {
            known.insert(p?);
        }
    }
    let mut out = Vec::new();
    for g in games(&lib.data_dir) {
        let mut rule = s.replays.rule(&g.id);
        let since = rule.since;
        if !rule.active() || only.is_some_and(|o| !o.contains(&g.id)) || !extractors::converter_for(&all, Some(&g.id), &g.format).is_some_and(|x| x.installed && !x.convert.is_empty()) {
            continue;
        }
        rule.since = i64::MIN;
        let mut v = replays_in(&g, &rule, &skip);
        v.retain(|r| r.mtime < since && !known.contains(&*r.path.to_string_lossy()) && !r.files.iter().any(|f| known.contains(&*f.to_string_lossy())));
        if !v.is_empty() {
            out.push((g, since, v));
        }
    }
    Ok(out)
}

/// How many replays from before converting came on wait for the user's word, by game, and since when it is on there:
/// a "no" of the user holds until it is switched on anew.
pub fn older(lib: &Library) -> Result<Value> {
    let v = older_replays(lib, None)?;
    let sum = |v: &[Replay]| (v.len(), v.iter().map(|r| r.size).sum::<i64>());
    let games: Vec<Value> = v.iter().map(|(g, since, v)| json!({ "id": g.id, "name": g.name, "since": since, "count": sum(v).0, "bytes": sum(v).1 })).collect();
    Ok(json!({ "games": games, "count": v.iter().map(|x| x.2.len()).sum::<usize>(), "bytes": v.iter().map(|x| sum(&x.2).1).sum::<i64>() }))
}

/// The user said yes: they are taken in like new ones. No original of theirs is deleted: that began later (`delete_since`).
pub fn take_older(lib: &Library, only: Option<&[String]>) -> Result<Value> {
    let v = older_replays(lib, only)?;
    let mut taken = 0;
    {
        let mut c = lib.writer()?;
        let tx = c.transaction()?;
        for r in v.iter().flat_map(|x| &x.2) {
            taken += tx.execute(
                "INSERT INTO intake(path, game, format, size, mtime, oldest, still, state, updated) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?5, 'new', ?7) ON CONFLICT(path) DO NOTHING",
                params![r.path.to_string_lossy(), r.game, r.format, r.size, r.mtime, r.oldest, now_ms()],
            )?;
        }
        tx.commit()?;
    }
    lib.jobs.wake();
    Ok(json!({ "taken": taken }))
}

// ---------------------------------------------------------------------------
// Who does it
// ---------------------------------------------------------------------------

/// This program's mark on what it works at: a lock file it holds while it runs.
pub struct Owner {
    pub name: String,
    dir: PathBuf,
    _file: std::fs::File,
}

impl Owner {
    pub fn new(data_dir: &Path) -> Result<Self> {
        let dir = data_dir.join("library").join("run");
        std::fs::create_dir_all(&dir)?;
        let mut r = [0u8; 6];
        getrandom::fill(&mut r).map_err(|e| anyhow!("{e}"))?;
        let name = format!("{}-{}", std::process::id(), r.iter().map(|b| format!("{b:02x}")).collect::<String>());
        let f = std::fs::File::create(dir.join(format!("{name}.lock")))?;
        f.try_lock().map_err(|e| anyhow!("{e}"))?;
        Ok(Owner { name, dir, _file: f })
    }

    /// Whether the program of that mark still runs; what it left behind is tidied.
    pub fn alive(&self, name: &str) -> bool {
        if name == self.name {
            return true;
        }
        if name.contains(['/', '\\']) {
            return false;
        }
        let p = self.dir.join(format!("{name}.lock"));
        let Ok(f) = std::fs::File::open(&p) else { return false };
        match f.try_lock() {
            Ok(()) => {
                drop(f);
                let _ = std::fs::remove_file(&p);
                false
            }
            Err(_) => true,
        }
    }
}

impl Drop for Owner {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(self.dir.join(format!("{}.lock", self.name)));
    }
}

/// Jobs and replays of programs that are gone, taken up again.
pub fn take_up(lib: &Library) -> Result<()> {
    let owners: Vec<String> = {
        let c = lib.reader()?;
        let mut st = c.prepare("SELECT DISTINCT coalesce(owner, '') FROM jobs WHERE state = 'running' UNION SELECT DISTINCT coalesce(owner, '') FROM intake WHERE state = 'settling'")?;
        let v = st.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        v
    };
    for o in owners.iter().filter(|o| !lib.owner.alive(o)) {
        let c = lib.writer()?;
        c.execute("UPDATE jobs SET state = 'queued', progress = NULL, owner = NULL WHERE state = 'running' AND coalesce(owner, '') = ?1", params![o])?;
        c.execute("UPDATE intake SET state = 'converted', owner = NULL WHERE state = 'settling' AND coalesce(owner, '') = ?1", params![o])?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// The log
// ---------------------------------------------------------------------------

pub fn log_file(data_dir: &Path) -> PathBuf {
    data_dir.join("library").join("originals.jsonl")
}

/// One line of the log of what became of replays (`<data>/library/originals.jsonl`), on the disk before it returns.
fn write_log(lib: &Library, mut line: Value) -> Result<()> {
    use std::io::Write;
    line["at"] = json!(iso(now_ms()));
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(log_file(&lib.data_dir))?;
    // One write: lines of two programs never mix.
    f.write_all(format!("{line}\n").as_bytes())?;
    f.sync_data()?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Looking
// ---------------------------------------------------------------------------

/// What one look did, and whether something is still to come.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Look {
    pub queued: usize,
    pub settled: usize,
    /// Rows a later look may move on: being written, waiting, queued.
    pub open: usize,
}

fn set(lib: &Library, path: &str, state: &str, reason: Option<&str>) -> Result<()> {
    lib.writer()?.execute("UPDATE intake SET state = ?2, reason = ?3, owner = NULL, updated = ?4 WHERE path = ?1", params![path, state, reason, now_ms()])?;
    Ok(())
}

struct Row {
    path: String,
    game: String,
    format: String,
    size: i64,
    mtime: i64,
    oldest: i64,
    still: i64,
    state: String,
    /// Why it waits, failed or stays.
    reason: Option<String>,
    job: Option<i64>,
    version: Option<String>,
}

fn rows(lib: &Library, wher: &str) -> Result<Vec<Row>> {
    let c = lib.reader()?;
    let mut st = c.prepare(&format!("SELECT path, game, format, size, mtime, oldest, still, state, reason, job, version FROM intake WHERE {wher}"))?;
    let v = st
        .query_map([], |r| {
            Ok(Row { path: r.get(0)?, game: r.get(1)?, format: r.get(2)?, size: r.get(3)?, mtime: r.get(4)?, oldest: r.get(5)?, still: r.get(6)?, state: r.get(7)?, reason: r.get(8)?, job: r.get(9)?, version: r.get(10)? })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(v)
}

/// One look at every game's folders: new replays noted, finished ones queued, converted ones settled.
pub fn look(lib: &Library, patience: Patience) -> Result<Look> {
    let _one = lib.looking.lock().unwrap_or_else(|e| e.into_inner());
    take_up(lib)?;
    let mut out = Look::default();
    let s = lib.settings();
    let all = lib.extractors();
    let skip = own_folders_of(&s);
    let playing = sys::a_game_runs(&lib.data_dir);
    let known: HashMap<String, Row> = rows(lib, "1")?.into_iter().map(|r| (r.path.clone(), r)).collect();
    for g in games(&lib.data_dir) {
        let rule = s.replays.rule(&g.id);
        if !rule.active() {
            continue;
        }
        let mut here = replays_in(&g, &rule, &skip);
        // Taken in once, it goes on, also where converting was switched off and on again meanwhile, or the user took
        // in what was there before (`take_older`).
        let begun = known.values().filter(|h| h.game == g.id && h.format == g.format && matches!(h.state.as_str(), "new" | "waiting"));
        let more: Vec<Replay> = begun.filter(|h| !here.iter().any(|r| r.path == Path::new(&h.path))).filter_map(|h| replay_at(Path::new(&h.path), &g.id, &g.format)).collect();
        here.extend(more);
        for r in here {
            let path = r.path.to_string_lossy().into_owned();
            let now = now_ms();
            let had = known.get(&path);
            // Three games write `.dem`: whose it is, its header says (`queue`).
            let other = had.is_some_and(|h| h.game != g.id);
            if other && had.is_some_and(|h| h.reason.as_deref() != Some("otherGame")) {
                continue;
            }
            let same = !other && had.is_some_and(|h| h.size == r.size && h.mtime == r.mtime);
            if let (Some(h), true) = (had, same) {
                let retry = match h.state.as_str() {
                    "new" | "waiting" => true,
                    // A newer converter may read what the last one could not.
                    "failed" | "doubtful" => extractors::converter_for(&all, Some(&g.id), &g.format).filter(|x| x.installed).is_some_and(|x| match (&x.version, &h.version) {
                        (Some(n), Some(o)) => extractors::compare_versions(n, o) == std::cmp::Ordering::Greater,
                        _ => false,
                    }),
                    _ => false,
                };
                if retry && now - h.still >= wait(&r, patience, playing) && !r.files.iter().any(|f| sys::being_written(f)) {
                    out.queued += queue(lib, &all, &r, &rule)? as usize;
                }
            } else if had.is_none_or(|h| !matches!(h.state.as_str(), "queued" | "settling" | "converted")) {
                // New, or written on since. One that changes while a job has it is seen when the job ends (`settle`).
                lib.writer()?.execute(
                    "INSERT INTO intake(path, game, format, size, mtime, oldest, still, state, updated) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'new', ?7)
                     ON CONFLICT(path) DO UPDATE SET game = excluded.game, format = excluded.format, size = excluded.size, mtime = excluded.mtime, oldest = excluded.oldest, still = excluded.still, state = 'new', reason = NULL, updated = excluded.updated
                     WHERE state NOT IN ('queued', 'settling', 'converted')",
                    params![path, r.game, r.format, r.size, r.mtime, r.oldest, now],
                )?;
            }
        }
    }
    for r in rows(lib, "state = 'converted'")? {
        match settle(lib, &r) {
            Ok(done) => out.settled += done as usize,
            // One that cannot be decided holds up no other; its original stays.
            Err(e) => {
                let why = format!("{e:#}");
                let _ = write_log(lib, json!({ "what": "kept", "game": r.game, "replay": r.path, "job": r.job, "reason": why }));
                set(lib, &r.path, "kept", Some(&why))?;
            }
        }
    }
    // A replay taken away before it was converted.
    for r in rows(lib, "state IN ('new', 'waiting')")? {
        let p = Path::new(&r.path);
        if !p.exists() && p.parent().is_some_and(Path::is_dir) {
            lib.writer()?.execute("DELETE FROM intake WHERE path = ?1 AND state IN ('new', 'waiting')", params![r.path])?;
        }
    }
    out.open = lib.reader()?.query_row("SELECT count(*) FROM intake WHERE state IN ('new', 'queued', 'converted', 'settling')", [], |r| r.get::<_, i64>(0))? as usize;
    Ok(out)
}

fn wait(r: &Replay, p: Patience, playing: bool) -> i64 {
    match (playing, r.rounds()) {
        (true, true) => p.rounds,
        (true, false) => p.playing,
        (false, _) => p.quiet,
    }
}

/// Queues a finished replay, or says why it waits.
fn queue(lib: &Library, all: &[Extractor], r: &Replay, rule: &Rule) -> Result<bool> {
    let path = r.path.to_string_lossy().into_owned();
    let Some(x) = extractors::converter_for(all, Some(&r.game), &r.format).filter(|x| x.installed && !x.convert.is_empty()) else {
        set(lib, &path, "waiting", Some("noConverter"))?;
        return Ok(false);
    };
    let out = rule.output.clone().unwrap_or_else(|| lib.settings().matches_of(&r.game));
    if sys::free_bytes(&out).is_some_and(|f| f < SPARE + 3 * r.size as u64) {
        set(lib, &path, "waiting", Some("diskFull"))?;
        return Ok(false);
    }
    let ids = crate::scan::add_files(lib, &r.files)?;
    let Some(item) = ids.first().copied() else {
        set(lib, &path, "failed", Some("unreadable"))?;
        return Ok(false);
    };
    let says: Option<String> = lib.reader()?.query_row("SELECT game FROM items WHERE id = ?1", params![item], |q| q.get(0))?;
    match says {
        Some(g) if g != r.game => {
            set(lib, &path, "kept", Some("otherGame"))?;
            return Ok(false);
        }
        Some(_) => {}
        // Its folder says it, where the file does not.
        None => drop(lib.writer()?.execute("UPDATE items SET game = ?2 WHERE id = ?1 AND game IS NULL", params![item, r.game])?),
    }
    let label = r.path.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let mut c = lib.writer()?;
    // Both or neither, and only for whoever finds the row as it was: two programs never queue one replay twice.
    let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let mine = tx.execute(
        "UPDATE intake SET state = 'queued', reason = NULL, item = ?2, version = ?3, updated = ?4 WHERE path = ?1 AND state IN ('new', 'waiting', 'failed', 'doubtful') AND size = ?5 AND mtime = ?6",
        params![path, item, x.version, now_ms(), r.size, r.mtime],
    )?;
    if mine == 0 {
        return Ok(false);
    }
    let busy: Option<i64> = tx.query_row("SELECT id FROM jobs WHERE kind = 'convert' AND item = ?1 AND state IN ('queued', 'running')", params![item], |q| q.get(0)).optional()?;
    let job = match busy {
        // The user queued it by hand already: that job serves.
        Some(j) => {
            tx.execute("UPDATE jobs SET intake = ?2 WHERE id = ?1", params![j, path])?;
            j
        }
        None => {
            tx.execute(
                "INSERT INTO jobs(kind, item, extractor, extractor_version, game, label, args, state, created, auto, intake) VALUES ('convert', ?1, ?2, ?3, ?4, ?5, ?6, 'queued', ?7, 1, ?8)",
                params![item, x.id, x.version, r.game, label, json!({ "input": r.path }).to_string(), now_ms(), path],
            )?;
            tx.last_insert_rowid()
        }
    };
    tx.execute("UPDATE intake SET job = ?2 WHERE path = ?1", params![path, job])?;
    tx.commit()?;
    drop(c);
    lib.jobs.wake();
    Ok(true)
}

// ---------------------------------------------------------------------------
// What becomes of the original
// ---------------------------------------------------------------------------

/// The match files a job wrote, as they lie on the disk.
fn outputs(lib: &Library, job: i64) -> Result<Vec<PathBuf>> {
    let c = lib.reader()?;
    let ids: Vec<i64> = c.query_row("SELECT outputs FROM jobs WHERE id = ?1", params![job], |r| r.get::<_, Option<String>>(0)).optional()?.flatten().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
    let mut v = Vec::new();
    for id in ids {
        v.extend(c.query_row("SELECT path FROM items WHERE id = ?1", params![id], |r| r.get::<_, String>(0)).optional()?.map(PathBuf::from));
    }
    Ok(v)
}

/// The doubts that keep an original from being moved or named done; the others only keep it from being deleted.
fn grave(d: Doubt) -> bool {
    matches!(d, Doubt::Nobody | Doubt::Length | Doubt::Lost | Doubt::Incomplete)
}

/// All matches of a replay checked: their doubts, or why one is broken.
fn check(lib: &Library, files: &[PathBuf], game: &str, item: Option<i64>) -> Result<(Vec<Doubt>, String)> {
    if files.is_empty() {
        return Err(anyhow!("its match is not there"));
    }
    let length: Option<f64> = match item {
        Some(i) => lib.reader()?.query_row("SELECT duration FROM items WHERE id = ?1", params![i], |r| r.get(0)).optional()?.flatten(),
        None => None,
    };
    let (mut all, mut said) = (Vec::new(), String::new());
    for f in files {
        let c = verify::check(f, Some(game), length.filter(|_| files.len() == 1)).with_context(|| f.file_name().unwrap_or_default().to_string_lossy().into_owned())?;
        if let (true, Some(r)) = (said.is_empty(), c.reason) {
            // After the codes, for the page to show as it is.
            said = format!("|{r}");
        }
        for d in c.doubts {
            if !all.contains(&d) {
                all.push(d);
            }
        }
    }
    Ok((all, said))
}

/// Decides one converted replay, by its game's rule as it is now. True when it is decided.
fn settle(lib: &Library, r: &Row) -> Result<bool> {
    let mine = lib.writer()?.execute("UPDATE intake SET state = 'settling', owner = ?2, updated = ?3 WHERE path = ?1 AND state = 'converted'", params![r.path, lib.owner.name, now_ms()])?;
    if mine == 0 {
        return Ok(false);
    }
    let path = Path::new(&r.path);
    let s = lib.settings();
    let rule = s.replays.rule(&r.game);
    let files = outputs(lib, r.job.unwrap_or(-1))?;
    let item: Option<i64> = lib.reader()?.query_row("SELECT item FROM intake WHERE path = ?1", params![r.path], |q| q.get(0)).optional()?.flatten();
    let line = |what: &str, more: Value| {
        let mut l = json!({ "what": what, "game": r.game, "replay": r.path, "size": r.size, "matches": files, "converter": r.version, "job": r.job });
        crate::settings::merge(&mut l, &more);
        l
    };
    // What a program that ended in the middle had begun with the original (the log says it before it happens).
    let begun = last_word(lib, &r.path);
    let word = begun.as_ref().and_then(|l| l["what"].as_str()).unwrap_or("");
    let Some(now) = replay_at(path, &r.game, &r.format) else {
        // Gone: by that step, or by the user.
        let state = match word {
            "deleting" | "deleted" => "deleted",
            "moving" | "moved" => "moved",
            _ => "kept",
        };
        set(lib, &r.path, state, (state == "kept").then_some("gone"))?;
        return Ok(true);
    };
    if r.job.is_some() && begun.as_ref().is_some_and(|l| l["job"] == json!(r.job)) && now.size < r.size && matches!(word, "deleting" | "moving") {
        // Half of a match's rounds are gone already. Never converted again from the other half: the rest follows.
        if word == "deleting" {
            delete_original(lib, &now, &files, &line)?;
            set(lib, &r.path, "deleted", None)?;
        } else {
            let to = begun.as_ref().and_then(|l| l["to"].as_str()).map(PathBuf::from).ok_or_else(|| anyhow!("the log does not say where to"))?;
            move_files(lib, &now, &to)?;
            write_log(lib, line("moved", json!({ "to": to })))?;
            set(lib, &r.path, "moved", None)?;
        }
        return Ok(true);
    }
    if now.size != r.size || now.mtime != r.mtime {
        // Written on while it was converted: from the start.
        lib.writer()?.execute(
            "UPDATE intake SET state = 'new', reason = NULL, owner = NULL, size = ?2, mtime = ?3, oldest = ?4, still = ?5, updated = ?5 WHERE path = ?1",
            params![r.path, now.size, now.mtime, now.oldest, now_ms()],
        )?;
        return Ok(false);
    }
    let (doubts, said) = match check(lib, &files, &r.game, item) {
        Ok(d) => d,
        Err(e) => {
            let why = format!("{e:#}");
            write_log(lib, line("failed", json!({ "reason": why })))?;
            set(lib, &r.path, "failed", Some(&why))?;
            return Ok(true);
        }
    };
    let words = |d: &[Doubt]| d.iter().map(|x| x.code()).collect::<Vec<_>>().join(",") + &said;
    let done = |state: &str, reason: Option<&str>, more: Value| -> Result<bool> {
        let mut l = line(state, more);
        if let Some(w) = reason {
            l["reason"] = json!(w);
        }
        write_log(lib, l)?;
        set(lib, &r.path, state, reason)?;
        Ok(true)
    };
    let bad: Vec<Doubt> = doubts.iter().copied().filter(|d| grave(*d)).collect();
    if !bad.is_empty() {
        return done("doubtful", Some(&words(&bad)), json!({}));
    }
    // Switched off meanwhile: the match is there, the original is left alone.
    if !rule.watch || rule.after == After::Keep {
        return done("kept", None, json!({}));
    }
    if rule.after == After::Move {
        return match move_original(lib, &now, &s.originals_of(&r.game), &line) {
            Ok(_) => {
                set(lib, &r.path, "moved", None)?;
                Ok(true)
            }
            Err(e) => {
                half_gone(lib, &r.path, &now)?;
                done("kept", Some(&format!("{e:#}")), json!({}))
            }
        };
    }
    if !doubts.is_empty() {
        return done("doubtful", Some(&words(&doubts)), json!({}));
    }
    // Only what was written after both deleting and converting were switched on for the game: one the user took in later
    // (`take_older`) may be from between the two.
    if !rule.delete_since.is_some_and(|d| r.oldest >= d.max(rule.since)) {
        return done("kept", Some("before"), json!({}));
    }
    match delete_original(lib, &now, &files, &line) {
        Ok(()) => {
            set(lib, &r.path, "deleted", None)?;
            Ok(true)
        }
        Err(e) => {
            half_gone(lib, &r.path, &now)?;
            let e = format!("{e:#}");
            done("kept", Some(e.strip_prefix("not deleted: ").unwrap_or(&e)), json!({}))
        }
    }
}

/// Some of a match's rounds went, the others could not: what is left is known as it is now, or the next look
/// would take it for a changed replay and convert the half match over the whole one.
fn half_gone(lib: &Library, path: &str, was: &Replay) -> Result<()> {
    if let Some(now) = replay_at(&was.path, &was.game, &was.format).filter(|n| n.files.len() < was.files.len()) {
        lib.writer()?.execute("UPDATE intake SET size = ?2, mtime = ?3, oldest = ?4 WHERE path = ?1", params![path, now.size, now.mtime, now.oldest])?;
    }
    Ok(())
}

/// Whether the matches were made from these very files. A game may write its next replay under the same name, and a
/// match names its replay by that name only: what is not converted yet must not go with it. A match that does not say
/// what it was made from is believed only where it is newer than the files.
fn made_of(matches: &[PathBuf], files: &[PathBuf], hashes: &[String]) -> bool {
    let time = |p: &Path| std::fs::metadata(p).map(|m| crate::scan::mtime_ms(&m)).unwrap_or(0);
    matches.iter().all(|m| {
        let of = crate::provenance::replays_of(m);
        if of.is_empty() { files.iter().all(|f| time(f) <= time(m)) } else { hashes.iter().all(|h| of.contains(h)) }
    })
}

/// The log's last line on a replay.
fn last_word(lib: &Library, path: &str) -> Option<Value> {
    let text = std::fs::read_to_string(log_file(&lib.data_dir)).ok()?;
    text.lines().rev().filter_map(|l| serde_json::from_str::<Value>(l).ok()).find(|l| l["replay"] == path)
}

/// Into the recycle bin: the matches on the disk first, then the log, then the original.
fn delete_original(lib: &Library, r: &Replay, matches: &[PathBuf], line: &dyn Fn(&str, Value) -> Value) -> Result<()> {
    for f in &r.files {
        if let Some(why) = sys::no_bin(f) {
            return Err(anyhow!("{why}"));
        }
    }
    for m in matches {
        // What the system still held in memory: a power cut must not find the match empty and the original gone.
        std::fs::OpenOptions::new().read(true).write(true).open(m)?.sync_all()?;
    }
    let mut hashes = Vec::new();
    for f in &r.files {
        hashes.push(crate::meta::full_hash(f)?);
    }
    if !made_of(matches, &r.files, &hashes) {
        return Err(anyhow!("notConverted"));
    }
    write_log(lib, line("deleting", json!({ "sha256": hashes })))?;
    for f in &r.files {
        sys::trash(f)?;
        gone(lib, f)?;
    }
    if r.path.is_dir() {
        // The match's folder, when nothing else is in it.
        let _ = std::fs::remove_dir(&r.path);
    }
    write_log(lib, line("deleted", json!({ "sha256": hashes })))
}

/// A replay's item after its file went to the bin: out of the catalogue, unless the user wrote something on it.
fn gone(lib: &Library, f: &Path) -> Result<()> {
    let p = f.to_string_lossy();
    let c = lib.writer()?;
    c.execute(
        "DELETE FROM items WHERE path = ?1 AND rating = 0 AND flag = 0 AND label IS NULL AND coalesce(note, '') = ''
           AND NOT EXISTS (SELECT 1 FROM collection_items x WHERE x.item = items.id)",
        params![p],
    )?;
    c.execute("UPDATE items SET missing = 1 WHERE path = ?1", params![p])?;
    c.execute("DELETE FROM items_fts WHERE rowid NOT IN (SELECT id FROM items)", [])?;
    Ok(())
}

/// Into the Originals folder, the catalogue with it. Gives where it went.
fn move_original(lib: &Library, r: &Replay, dir: &Path, line: &dyn Fn(&str, Value) -> Value) -> Result<PathBuf> {
    std::fs::create_dir_all(dir)?;
    // There already (moved before, or a copy of it picked): the same file, not a second one of the same name.
    if r.path.parent().is_some_and(|p| normal_path(p) == normal_path(dir)) {
        return Ok(r.path.clone());
    }
    let own = normal_path(dir).join(r.path.file_name().unwrap_or_default());
    let mut to = free_name(&own);
    write_log(lib, line("moving", json!({ "to": to })))?;
    move_files(lib, r, &to)?;
    if to != own {
        match take_name(lib, &to, &own) {
            Ok(true) => to = own,
            Ok(false) => {}
            // Both files stay.
            Err(e) => eprintln!("3DHeat Library: {} keeps its name: {e:#}", to.display()),
        }
    }
    write_log(lib, line("moved", json!({ "to": to })))?;
    Ok(to)
}

/// Gives an original that was just moved to `now` its own name `own`, where the Watcher's safety copy of it has it: the
/// copy goes into the recycle bin, so there is one file, not two. Only once the original is there under a name of its
/// own, so that it cannot be the very file that goes, however its path was written; only where every byte is the same
/// and nothing was written on the copy in the catalogue. False where the copy stays.
fn take_name(lib: &Library, now: &Path, own: &Path) -> Result<bool> {
    let files = |p: &Path| -> Result<Vec<PathBuf>> { if p.is_dir() { std::fs::read_dir(p)?.map(|e| Ok(e?.path())).collect() } else { Ok(vec![p.to_path_buf()]) } };
    let mine = files(now)?;
    // Not there any more: it was the file that was moved, under another spelling of its path.
    if std::fs::symlink_metadata(own).is_ok() {
        let copies = files(own)?;
        if copies.len() != mine.len() || own.is_dir() != now.is_dir() {
            return Ok(false);
        }
        for f in &mine {
            let copy = if own.is_dir() { own.join(f.file_name().unwrap_or_default()) } else { own.to_path_buf() };
            if sys::no_bin(&copy).is_some() || noted(lib, &copy)? || !sys::second_file(f, &copy)? {
                return Ok(false);
            }
        }
        for copy in &copies {
            sys::trash(copy)?;
            gone(lib, copy)?;
        }
        if own.is_dir() {
            std::fs::remove_dir(own)?;
        }
    }
    // Asked again, as the name must be free: a rename puts one file over another without a word.
    if std::fs::symlink_metadata(own).is_ok() {
        return Ok(false);
    }
    std::fs::rename(now, own)?;
    for f in &mine {
        let to = if own.is_dir() { own.join(f.file_name().unwrap_or_default()) } else { own.to_path_buf() };
        crate::db::follow(&*lib.writer()?, f, &to)?;
    }
    Ok(true)
}

/// Whether the user wrote something on this file in the catalogue.
fn noted(lib: &Library, f: &Path) -> Result<bool> {
    Ok(lib
        .reader()?
        .prepare(
            "SELECT 1 FROM items WHERE path = ?1 AND (rating <> 0 OR flag <> 0 OR label IS NOT NULL OR coalesce(note, '') <> ''
               OR EXISTS (SELECT 1 FROM collection_items x WHERE x.item = items.id))",
        )?
        .exists(params![f.to_string_lossy()])?)
}

/// `to`: the file's new name, or the folder for a match of several files.
fn move_files(lib: &Library, r: &Replay, to: &Path) -> Result<()> {
    let folder = r.path.is_dir();
    for f in &r.files {
        let dest = if folder { to.join(f.file_name().unwrap_or_default()) } else { to.to_path_buf() };
        sys::move_file(f, &dest)?;
        crate::db::follow(&*lib.writer()?, f, &dest)?;
    }
    if folder {
        let _ = std::fs::remove_dir(&r.path);
    }
    Ok(())
}

/// `name.ext`, `name (1).ext`, ... : the first that is not taken.
fn free_name(p: &Path) -> PathBuf {
    let stem = crate::meta::display_stem(p);
    let name = p.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let ext = name.get(stem.len()..).unwrap_or_default().to_owned();
    (0..).map(|k| if k == 0 { p.to_path_buf() } else { p.with_file_name(format!("{stem} ({k}){ext}")) }).find(|q| !q.exists()).unwrap()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Pick {
    Move,
    Delete,
}

/// The originals of converted matches the user picked by hand, moved or put into the recycle bin: the same checks,
/// but no question of when they were written.
pub fn originals(lib: &Library, ids: &[i64], what: Pick) -> Result<Value> {
    let mut targets: BTreeSet<i64> = BTreeSet::new();
    {
        let c = lib.reader()?;
        for id in ids {
            if let Some((kind, source)) = c.query_row("SELECT kind, source FROM items WHERE id = ?1", params![id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<i64>>(1)?))).optional()? {
                match (kind.as_str(), source) {
                    ("replay", _) => drop(targets.insert(*id)),
                    ("match", Some(s)) => drop(targets.insert(s)),
                    _ => {}
                }
            }
        }
    }
    let (mut done, mut kept) = (0, Vec::new());
    let mut places: BTreeSet<PathBuf> = BTreeSet::new();
    for id in targets {
        let (path, game, format, kind, missing): (String, Option<String>, String, String, bool) =
            lib.reader()?.query_row("SELECT path, game, format, kind, missing FROM items WHERE id = ?1", params![id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?;
        if kind != "replay" || missing {
            continue;
        }
        let game = game.unwrap_or_else(|| "other".into());
        // A match of round files goes whole, and once however many of its rounds were picked.
        let place = rounds_folder(Path::new(&path), &format).unwrap_or_else(|| PathBuf::from(&path));
        if !places.insert(place.clone()) {
            continue;
        }
        let path = place.to_string_lossy().into_owned();
        let r = (|| -> Result<()> {
            let r = replay_at(&place, &game, &format).ok_or_else(|| anyhow!("the file is not there"))?;
            // The newest match made of any of its files.
            let files: Vec<PathBuf> = {
                let c = lib.reader()?;
                let mut st = c.prepare("SELECT m.path, m.mtime FROM items m JOIN items r ON r.id = m.source WHERE r.path = ?1 AND m.missing = 0 AND m.kind = 'match'")?;
                let mut v: Vec<(i64, String)> = Vec::new();
                for f in &r.files {
                    v.extend(st.query_map(params![f.to_string_lossy()], |q| Ok((q.get(1)?, q.get(0)?)))?.collect::<rusqlite::Result<Vec<_>>>()?);
                }
                v.into_iter().max().map(|(_, p)| PathBuf::from(p)).into_iter().collect()
            };
            if files.is_empty() {
                return Err(anyhow!("notConverted"));
            }
            let (doubts, said) = check(lib, &files, &game, Some(id))?;
            let bad: Vec<Doubt> = doubts.into_iter().filter(|d| what == Pick::Delete || grave(*d)).collect();
            if !bad.is_empty() {
                return Err(anyhow!("{}{said}", bad.iter().map(|d| d.code()).collect::<Vec<_>>().join(",")));
            }
            if !made_of(&files, &r.files, &r.files.iter().map(|f| crate::meta::full_hash(f)).collect::<Result<Vec<_>>>()?) {
                return Err(anyhow!("notConverted"));
            }
            let line = |w: &str, more: Value| {
                let mut l = json!({ "what": w, "game": game, "replay": path, "size": r.size, "matches": files, "picked": true });
                crate::settings::merge(&mut l, &more);
                l
            };
            let gone = match what {
                Pick::Move => move_original(lib, &r, &lib.settings().originals_of(&game), &line).map(drop),
                Pick::Delete => delete_original(lib, &r, &files, &line),
            };
            if gone.is_err() {
                half_gone(lib, &path, &r)?;
            }
            gone
        })();
        match r {
            Ok(()) => done += 1,
            Err(e) => {
                let e = format!("{e:#}");
                kept.push(json!({ "id": id, "name": Path::new(&path).file_name().unwrap_or_default().to_string_lossy(), "reason": e.strip_prefix("not deleted: ").unwrap_or(&e) }));
            }
        }
    }
    Ok(json!({ "done": done, "kept": kept }))
}

// ---------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------

/// Looks every few seconds for as long as the program runs.
pub fn start(lib: &std::sync::Arc<Library>) {
    let l = lib.clone();
    let _ = std::thread::Builder::new().name("heat3d-library-intake".into()).spawn(move || {
        let mut mark = None;
        loop {
            mark = mark.or_else(|| app_mark(&l.data_dir));
            if let Err(e) = crate::setup::follow_root(&l).and_then(|_| look(&l, Patience::default())).and_then(|_| publish(&l)) {
                eprintln!("3DHeat Library: new replays: {e:#}");
            }
            l.jobs.rest(Duration::from_secs(EVERY));
        }
    });
}

/// The lock file an open app holds: while it is held the Watcher needs no companion.
pub fn app_mark(data_dir: &Path) -> Option<std::fs::File> {
    let dir = data_dir.join("library").join("run");
    std::fs::create_dir_all(&dir).ok()?;
    let f = std::fs::OpenOptions::new().create(true).truncate(false).read(true).write(true).open(dir.join("app.lock")).ok()?;
    f.try_lock().ok().map(|()| f)
}

/// The games as the Library shows them, for the Watcher's own window (`<data>/library/games.json`).
pub fn publish(lib: &Library) -> Result<()> {
    let p = lib.data_dir.join("library").join("games.json");
    let v = overview(lib)?.to_string();
    if std::fs::read(&p).ok().as_deref() != Some(v.as_bytes()) {
        crate::settings::write_whole(&p, v.as_bytes())?;
    }
    Ok(())
}

/// Tells the Watcher where the app is (`<data>/library/app.json`): it starts the companion from there.
pub fn announce(data_dir: &Path, version: &str) -> Result<()> {
    // An AppImage runs from a mount that goes with it: the file itself is what can be started again.
    let exe = std::env::var_os("APPIMAGE").map(PathBuf::from).map_or_else(std::env::current_exe, Ok)?;
    let v = json!({ "exe": exe, "version": version });
    let p = data_dir.join("library").join("app.json");
    if std::fs::read(&p).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).as_ref() != Some(&v) {
        crate::settings::write_whole(&p, v.to_string().as_bytes())?;
    }
    Ok(())
}

/// The companion the Watcher starts (`3dheat-app --library-intake`, `3dheat library intake`): no window, no
/// server, only the intake and the queue. It ends when its input is closed, so with the Watcher; with `once`,
/// when nothing is left to do.
pub fn companion(data_dir: &Path, once: bool) -> Result<()> {
    let lib = std::sync::Arc::new(Library::open(data_dir)?);
    jobs::start(&lib);
    let ended = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    if !once {
        let (e, l) = (ended.clone(), lib.clone());
        std::thread::spawn(move || {
            let _ = std::io::copy(&mut std::io::stdin().lock(), &mut std::io::sink());
            e.store(true, std::sync::atomic::Ordering::SeqCst);
            l.jobs.wake();
        });
    }
    let began = Instant::now();
    loop {
        // The converters installed since, the settings another window changed.
        lib.reload_extractors()?;
        crate::setup::follow_root(&lib)?;
        let l = look(&lib, Patience::default())?;
        publish(&lib)?;
        if once && (l.open == 0 || jobs::paused(&lib) || began.elapsed() > Duration::from_secs(4 * 3600)) {
            break;
        }
        if ended.load(std::sync::atomic::Ordering::SeqCst) {
            break;
        }
        lib.jobs.rest(Duration::from_secs(if once { 2 } else { EVERY }));
    }
    // A conversion that runs is let finish; no new one starts.
    lib.jobs.shutdown();
    while lib.jobs.running.load(std::sync::atomic::Ordering::SeqCst) > 0 {
        std::thread::sleep(Duration::from_millis(200));
    }
    look(&lib, Patience::default())?;
    publish(&lib)
}

// ---------------------------------------------------------------------------
// What the pages show
// ---------------------------------------------------------------------------

/// One row a game, the found ones first: its rule, its folders, its converter, and how its replays stand.
pub fn overview(lib: &Library) -> Result<Value> {
    let s = lib.settings();
    let all = lib.extractors();
    let mut counts: HashMap<(String, String), i64> = HashMap::new();
    {
        let c = lib.reader()?;
        let mut st = c.prepare("SELECT game, state, count(*) FROM intake GROUP BY game, state")?;
        for r in st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)))? {
            let (g, st, n) = r?;
            counts.insert((g, st), n);
        }
    }
    let n = |g: &str, states: &[&str]| -> i64 { states.iter().map(|s| counts.get(&(g.to_owned(), (*s).to_owned())).copied().unwrap_or(0)).sum() };
    let mut out: Vec<Value> = Vec::new();
    for g in games(&lib.data_dir) {
        let rule = s.replays.rule(&g.id);
        let x = extractors::converter_for(&all, Some(&g.id), &g.format);
        out.push(json!({
            "id": g.id, "name": g.name, "found": g.found, "files": true, "rule": rule,
            "converter": x.map(|x| json!({ "id": x.id, "name": x.name, "installed": x.installed, "version": x.version })),
            "folders": g.folders,
            "output": s.output_dir.join(s.game_folder(&g.id)), "originals": s.originals_of(&g.id),
            "waiting": n(&g.id, &["new", "waiting", "queued", "converted", "settling"]), "doubtful": n(&g.id, &["doubtful"]), "failed": n(&g.id, &["failed"]),
            "done": n(&g.id, &["kept", "moved", "deleted"]),
        }));
    }
    // The games the Watcher records while they are played (it lists them here): only watched or not.
    let live: Value = std::fs::read(lib.data_dir.join("library").join("watcher-games.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null);
    for g in live["games"].as_array().into_iter().flatten() {
        let (Some(id), Some(name)) = (g["id"].as_str(), g["name"].as_str()) else { continue };
        if let Some(row) = out.iter_mut().find(|r| r["id"] == id) {
            row["live"] = json!(true);
            // A game that deletes its own replays: what the Watcher's safety copies would hold, and hold.
            row["copies"] = g["copies"].clone();
            continue;
        }
        out.push(json!({ "id": id, "name": name, "found": g["found"].as_bool().unwrap_or(false), "files": false, "live": true, "rule": s.replays.rule(id), "folders": [], "waiting": 0, "doubtful": 0, "failed": 0, "done": 0 }));
    }
    out.sort_by_key(|g| (!g["found"].as_bool().unwrap_or(false), g["name"].as_str().unwrap_or("").to_lowercase()));
    Ok(json!({ "games": out, "default": s.replays.default, "log": log_file(&lib.data_dir) }))
}

/// The replays that did not simply come through, newest first: what waits, what failed, what stays in doubt, and why.
pub fn notes(lib: &Library, limit: i64) -> Result<Value> {
    let c = lib.reader()?;
    let mut st = c.prepare(
        "SELECT path, game, size, state, reason, item, updated FROM intake WHERE state IN ('new', 'waiting', 'doubtful', 'failed') OR (state = 'kept' AND reason IS NOT NULL AND reason <> 'otherGame')
         ORDER BY updated DESC LIMIT ?1",
    )?;
    let v: Vec<Value> = st
        .query_map(params![limit], |r| {
            let p: String = r.get(0)?;
            Ok(json!({ "path": p, "name": Path::new(&p).file_name().unwrap_or_default().to_string_lossy(), "game": r.get::<_, String>(1)?, "size": r.get::<_, i64>(2)?, "state": r.get::<_, String>(3)?, "reason": r.get::<_, Option<String>>(4)?, "item": r.get::<_, Option<i64>>(5)?, "at": r.get::<_, i64>(6)? }))
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(json!({ "replays": v }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_the_watcher_reads_and_the_mark_of_an_open_app() {
        let t = tempfile::tempdir().unwrap();
        let lib = Library::open(t.path()).unwrap();
        std::fs::write(t.path().join("library/watcher-games.json"), r#"{"games":[{"id":"some-sim","name":"Some Sim","found":true}]}"#).unwrap();
        publish(&lib).unwrap();
        let f = t.path().join("library/games.json");
        let v: Value = serde_json::from_slice(&std::fs::read(&f).unwrap()).unwrap();
        let row = v["games"].as_array().unwrap().iter().find(|g| g["id"] == "some-sim").unwrap();
        assert_eq!((row["live"].as_bool(), row["files"].as_bool()), (Some(true), Some(false)));
        let first = app_mark(t.path()).unwrap();
        assert!(app_mark(t.path()).is_none(), "one app open is enough");
        drop(first);
        assert!(app_mark(t.path()).is_some());
    }

    #[test]
    fn dates_out() {
        assert_eq!(iso(0), "1970-01-01T00:00:00Z");
        for s in ["2026-12-30T23:59:58Z", "2028-02-29T00:00:01Z", "2000-03-01T12:00:00Z"] {
            assert_eq!(iso(crate::meta::parse_iso(s).unwrap()), s);
        }
    }

    #[test]
    fn a_program_that_ended_holds_nothing() {
        let t = tempfile::tempdir().unwrap();
        let a = Owner::new(t.path()).unwrap();
        let b = Owner::new(t.path()).unwrap();
        assert!(a.alive(&b.name) && b.alive(&a.name));
        let name = b.name.clone();
        drop(b);
        assert!(!a.alive(&name) && !a.alive("") && !a.alive("1-x"));
        // Ended without tidying up: the file is there, nobody holds it.
        std::fs::write(t.path().join("library/run/77-dead.lock"), b"").unwrap();
        assert!(!a.alive("77-dead"));
        assert!(!t.path().join("library/run/77-dead.lock").exists());
    }
}

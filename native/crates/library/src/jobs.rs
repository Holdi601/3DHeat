//! The conversion queue: jobs kept in the catalogue (so the history survives a
//! restart), run by a few workers as separate processes of the installed
//! converters: a replay somebody waits for gets its part of a busy computer, all
//! else steps back (`Pace`). Pause stops new jobs from starting;
//! cancel ends a running one; a failed job keeps its log and the reason in
//! words, and can be retried.
//!
//! A converter writes into a staging folder of its own job; only when it ends
//! well are its files moved into `converted\<game>\...`, replacing an older
//! output of the same match (the newest converter's output wins), so a half
//! written file never shows up in the library.

use std::collections::VecDeque;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use anyhow::{anyhow, Context, Result};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};

use crate::db::{self, now_ms};
use crate::extractors::{self, Extractor};
use crate::Library;

#[derive(Default)]
pub struct Queue {
    wake: Condvar,
    lock: Mutex<()>,
    pub running: AtomicUsize,
    stop: AtomicBool,
}

impl Queue {
    pub fn wake(&self) {
        self.wake.notify_all();
    }

    /// Waits until a job begins or ends, at most `at_most`.
    pub fn rest(&self, at_most: Duration) {
        let g = self.lock.lock().unwrap();
        let _ = self.wake.wait_timeout(g, at_most);
    }

    pub fn shutdown(&self) {
        self.stop.store(true, Ordering::SeqCst);
        self.wake();
    }
}

/// How many jobs may run at once: the setting, else half the cores, and never
/// more than one per 4 GB of memory (a converter can hold a large replay).
pub fn job_limit(setting: usize) -> usize {
    let cpus = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
    let by_ram = (heat3d_core::memory::total_bytes() / (4 << 30)).max(1) as usize;
    let want = if setting == 0 { (cpus / 2).max(1) } else { setting };
    want.min(by_ram).clamp(1, 16)
}

/// Starts the workers.
pub fn start(lib: &Arc<Library>) {
    // A job of a program that ended in the middle of it runs again; one another program is at stays its own.
    if let Err(e) = crate::intake::take_up(lib) {
        eprintln!("3DHeat Library: jobs left open: {e:#}");
    }
    for _ in 0..16 {
        let lib = lib.clone();
        std::thread::Builder::new().name("heat3d-library-job".into()).spawn(move || worker(&lib)).expect("a job worker thread");
    }
}

fn worker(lib: &Library) {
    let q = &lib.jobs;
    loop {
        if q.stop.load(Ordering::SeqCst) {
            return;
        }
        let limit = job_limit(lib.settings().max_jobs);
        let claimed = if !paused(lib) { claim(lib, limit).ok().flatten() } else { None };
        let Some(job) = claimed else {
            let g = q.lock.lock().unwrap();
            let _ = q.wake.wait_timeout(g, Duration::from_millis(1500));
            continue;
        };
        let id = job.id;
        let result = run(lib, &job);
        let cancelled = result.is_err() && stop_asked(lib, id);
        let (state, message, hint) = match (&result, cancelled) {
            (_, true) => ("cancelled", Some("Cancelled".to_owned()), None),
            (Ok(n), _) => ("done", Some(format!("{n} file{} written", if *n == 1 { "" } else { "s" })), None),
            (Err(e), _) => {
                let (m, h) = explain(e, &job.log.lock().unwrap());
                ("failed", Some(m), h)
            }
        };
        let log: Vec<String> = job.log.lock().unwrap().iter().cloned().collect();
        // The job's end and what it changed (each replay's conversion state, which reads the job's state) in one
        // transaction: a reader never sees the job done while its replay still reads "none".
        let all = lib.extractors();
        if let Ok(mut c) = lib.writer() {
            if let Ok(tx) = c.transaction() {
                let _ = tx.execute(
                    "UPDATE jobs SET state = ?1, message = ?2, hint = ?3, log = ?4, finished = ?5, progress = CASE WHEN ?1 = 'done' THEN 1 ELSE progress END WHERE id = ?6",
                    params![state, message, hint, log.join("\n"), now_ms(), id],
                );
                if let Some(p) = &job.intake {
                    let full = state == "failed" && disk_full(lib, job.game.as_deref());
                    let (to, why) = match state {
                        "done" => ("converted", None),
                        "cancelled" => ("kept", Some("cancelled".to_owned())),
                        _ if full => ("waiting", Some("diskFull".to_owned())),
                        _ => ("failed", message.clone()),
                    };
                    let _ = tx.execute("UPDATE intake SET state = ?2, reason = ?3, job = ?4, version = ?5, owner = NULL, updated = ?6 WHERE path = ?1", params![p, to, why, id, job.version, now_ms()]);
                }
                let _ = crate::same_match::refresh(&tx);
                let _ = db::relink(&tx, &|conv, ver| extractors::output_current(&all, conv, ver));
                let _ = tx.commit();
            }
        }
        q.running.fetch_sub(1, Ordering::SeqCst);
        q.wake();
    }
}

/// The queue rests: no program starts a new job. Kept in the catalogue, so it counts for every program.
pub fn paused(lib: &Library) -> bool {
    lib.reader().ok().and_then(|c| db::kv_get(&c, "queue-paused")).as_deref() == Some("1")
}

pub fn pause(lib: &Library, on: bool) -> Result<()> {
    db::kv_set(&*lib.writer()?, "queue-paused", if on { "1" } else { "0" })?;
    lib.jobs.wake();
    Ok(())
}

/// Somebody, in this program or another, asked the job to stop.
fn stop_asked(lib: &Library, id: i64) -> bool {
    lib.reader().ok().and_then(|c| c.query_row("SELECT stop FROM jobs WHERE id = ?1", params![id], |r| r.get::<_, bool>(0)).ok()).unwrap_or(false)
}

fn disk_full(lib: &Library, game: Option<&str>) -> bool {
    crate::sys::free_bytes(&lib.settings().matches_of(game.unwrap_or("other"))).is_some_and(|f| f < 256 << 20)
}

/// How a job shares the processor with other programs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Pace {
    /// As any program: somebody pressed a button and waits for this replay.
    Usual,
    /// Behind the programs in use.
    Behind,
    /// Only what nobody else wants.
    Spare,
}

/// So many replays asked for by hand at once still count as waited for; more is a batch, which leaves the computer usable.
const WAITED_FOR: i64 = 3;

/// 2026-12-31: every conversion stepped back while the map fetch beside it did not. On a busy computer a replay of
/// 1 MB, which takes a minute, took seven and a half. `by_hand`: the conversions somebody asked for, waiting and running.
fn pace(kind: &str, auto: bool, by_hand: i64, playing: bool) -> Pace {
    match (kind, auto, playing) {
        (_, true, true) => Pace::Spare,
        ("convert", false, false) if by_hand <= WAITED_FOR => Pace::Usual,
        _ => Pace::Behind,
    }
}

fn pace_of(lib: &Library, job: &Job) -> Pace {
    let by_hand = || lib.reader().ok().and_then(|c| c.query_row("SELECT count(*) FROM jobs WHERE kind = 'convert' AND auto = 0 AND state IN ('queued', 'running')", [], |r| r.get(0)).ok()).unwrap_or(i64::MAX);
    pace(&job.kind, job.auto, by_hand(), playing(lib))
}

/// Whether a game runs, asked again after a while.
fn playing(lib: &Library) -> bool {
    static LAST: Mutex<Option<(Instant, bool)>> = Mutex::new(None);
    let mut l = LAST.lock().unwrap();
    if let Some((_, v)) = l.filter(|(t, _)| t.elapsed() < Duration::from_secs(15)) {
        return v;
    }
    let v = crate::sys::a_game_runs(&lib.data_dir);
    *l = Some((Instant::now(), v));
    v
}

/// A job being run.
struct Job {
    id: i64,
    kind: String,
    item: Option<i64>,
    extractor: String,
    game: Option<String>,
    args: Value,
    log: Mutex<VecDeque<String>>,
    version: Option<String>,
    /// Queued by itself.
    auto: bool,
    /// The replay it is for, as `intake` names it.
    intake: Option<String>,
}

/// The next job, for this program alone: what the user asked for first, then what came in by itself, and of
/// that only one at a time while a game runs. The limit counts the jobs of every program.
fn claim(lib: &Library, limit: usize) -> Result<Option<Job>> {
    // Asked without writing first: the workers look every moment.
    let waits: Option<bool> = lib.reader()?.query_row("SELECT min(auto) FROM jobs WHERE state = 'queued' HAVING count(*) > 0", [], |r| r.get(0)).optional()?;
    let Some(only_auto) = waits else { return Ok(None) };
    let one = only_auto && playing(lib);
    let c = lib.writer()?;
    let row = c
        .query_row(
            "UPDATE jobs SET state = 'running', started = ?1, attempts = attempts + 1, progress = NULL, message = NULL, hint = NULL, owner = ?2, stop = 0
             WHERE id = (SELECT id FROM jobs WHERE state = 'queued' ORDER BY auto, id LIMIT 1) AND state = 'queued'
               AND (SELECT count(*) FROM jobs WHERE state = 'running') < ?3
             RETURNING id, kind, item, extractor, game, args, auto, intake",
            params![now_ms(), lib.owner.name, if one { 1 } else { limit as i64 }],
            |r| {
                let args: Option<String> = r.get(5)?;
                Ok(Job {
                    id: r.get(0)?,
                    kind: r.get(1)?,
                    item: r.get(2)?,
                    extractor: r.get(3)?,
                    game: r.get(4)?,
                    args: args.and_then(|a| serde_json::from_str(&a).ok()).unwrap_or(Value::Null),
                    log: Mutex::new(VecDeque::new()),
                    version: None,
                    auto: r.get(6)?,
                    intake: r.get(7)?,
                })
            },
        )
        .optional()?;
    drop(c);
    if row.is_some() {
        lib.jobs.running.fetch_add(1, Ordering::SeqCst);
    }
    Ok(row.map(|j| Job { version: lib.extractors().iter().find(|x| x.id == j.extractor).and_then(|x| x.version.clone()), ..j }))
}

/// What a converter needs from the internet and may not fetch unasked: its line `{"needsDownload": {...}}`, checked
/// and put together again. `bytes`: how much is fetched; `disk`: how much it takes unpacked; `parts`: what it is
/// (`engine`, `game`, `map`, ...) with a name and a size each; `folder`: where it is kept; `optional`: it can do without.
fn needs_download(log: &VecDeque<String>) -> Option<Value> {
    let v = log.iter().rev().filter(|l| l.starts_with('{')).find_map(|l| serde_json::from_str::<Value>(l).ok()?.get("needsDownload").cloned())?;
    let text = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").chars().take(200).collect::<String>();
    let parts: Vec<Value> = v.get("parts")?.as_array()?.iter().take(20).map(|p| json!({ "what": text(p, "what"), "name": text(p, "name"), "bytes": p.get("bytes").and_then(Value::as_u64).unwrap_or(0) })).collect();
    let bytes = v.get("bytes")?.as_u64()?;
    Some(json!({ "bytes": bytes, "disk": v.get("disk").and_then(Value::as_u64).unwrap_or(bytes), "parts": parts, "folder": text(&v, "folder"), "optional": v.get("optional").and_then(Value::as_bool).unwrap_or(false) }))
}

/// Whether a converter may fetch what it needs, as `HEAT3D_DOWNLOAD` says it: `yes` and `no` are the user's answer to
/// this job; `ask` ends it with the question. Nobody is there to ask for a job that came in by itself.
fn may_download(job: &Job) -> &'static str {
    match job.args.get("download").and_then(Value::as_bool) {
        Some(true) => "yes",
        Some(false) => "no",
        None if job.auto => "no",
        None => "ask",
    }
}

/// Why a job failed, in words, and what to do: `install:<id>`, `download:<what, as JSON>`, `oodle`, `game`.
fn explain(e: &anyhow::Error, log: &VecDeque<String>) -> (String, Option<String>) {
    let text = format!("{e:#}");
    let all = format!("{text}\n{}", log.iter().cloned().collect::<Vec<_>>().join("\n")).to_ascii_lowercase();
    if let Some(id) = text.strip_prefix("not installed: ") {
        return (format!("The converter {id} is not installed"), Some(format!("install:{id}")));
    }
    if let Some(d) = needs_download(log) {
        return (format!("Needs a download of {:.1} GB first", d["bytes"].as_u64().unwrap_or(0) as f64 / 1e9), Some(format!("download:{d}")));
    }
    if all.contains("oodle") {
        return ("Needs the Oodle library from your own game install (the converter says where to point it)".into(), Some("oodle".into()));
    }
    if all.contains("game install") || all.contains("install not found") || all.contains("--game") {
        return ("The converter did not find the game's install; set its folder in the Extractors panel".into(), Some("game".into()));
    }
    // The converter's own words: its last error line, else its last line (not the library's markers).
    let own = || log.iter().rev().filter(|l| !l.trim().is_empty() && !l.starts_with("> ") && !l.starts_with("exit "));
    let last = own().find(|l| l.to_ascii_lowercase().contains("error")).or_else(|| own().next()).cloned().unwrap_or_default();
    let msg = if last.is_empty() { text } else { format!("{text}: {}", last.chars().take(300).collect::<String>()) };
    (msg, None)
}

fn push_log(job: &Job, line: String) {
    let mut l = job.log.lock().unwrap();
    if l.len() >= 200 {
        l.pop_front();
    }
    l.push_back(line);
}

/// A progress figure a converter printed: `{"progress": 0.4}`, `40%`, or `3/10`.
pub fn parse_progress(line: &str) -> Option<f64> {
    let t = line.trim();
    if t.starts_with('{') {
        if let Ok(v) = serde_json::from_str::<Value>(t) {
            if let Some(p) = v.get("progress").and_then(Value::as_f64) {
                return Some(if p > 1.0 { p / 100.0 } else { p }.clamp(0.0, 1.0));
            }
        }
    }
    for w in t.split_whitespace() {
        if let Some(n) = w.strip_suffix('%').and_then(|n| n.parse::<f64>().ok()) {
            return Some((n / 100.0).clamp(0.0, 1.0));
        }
        if let Some((a, b)) = w.trim_matches(|c: char| !c.is_ascii_digit() && c != '/').split_once('/') {
            if let (Ok(a), Ok(b)) = (a.parse::<f64>(), b.parse::<f64>()) {
                if b > 0.0 && a <= b {
                    return Some(a / b);
                }
            }
        }
    }
    None
}

/// Runs a process to its end, logging its output; ends it on cancel.
fn run_process(lib: &Library, job: &Job, x: &Extractor, args: &[String], cwd: Option<&Path>) -> Result<()> {
    let mut cmd = Command::new(&x.command[0]);
    cmd.args(&x.command[1..]).args(args).envs(x.env.iter().map(|(k, v)| (k.as_str(), v.as_str()))).env("HEAT3D_LEVELS", lib.levels_dir()).env("HEAT3D_DOWNLOAD", may_download(job)).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    if let Some(d) = cwd {
        cmd.current_dir(d);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // No console window; the priority classes normal, below normal and idle. Normal is named too: a program
        // started by one below normal is below normal itself.
        cmd.creation_flags(
            0x0800_0000
                | match pace_of(lib, job) {
                    Pace::Usual => 0x0000_0020,
                    Pace::Behind => 0x0000_4000,
                    Pace::Spare => 0x0000_0040,
                },
        );
    }
    push_log(job, format!("> {} {}", x.id, args.join(" ")));
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(anyhow!("not installed: {}", x.id)),
        Err(e) => return Err(e).context("starting the converter"),
    };
    let progress = Arc::new(Mutex::new(None::<f64>));
    let mut readers = Vec::new();
    for stream in [child.stdout.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>), child.stderr.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>)].into_iter().flatten() {
        let (tx, progress) = (std::sync::mpsc::channel::<String>(), progress.clone());
        let (send, recv) = tx;
        readers.push((
            std::thread::spawn(move || {
                // As bytes: a program may write its own code page (`M\xfcller`), and the pipe has to be read to its end
                // whatever it says, or the converter's next word breaks it.
                for line in BufReader::new(stream).split(b'\n').map_while(Result::ok) {
                    let line = String::from_utf8_lossy(line.strip_suffix(b"\r").unwrap_or(&line)).into_owned();
                    if let Some(p) = parse_progress(&line) {
                        *progress.lock().unwrap() = Some(p);
                    }
                    if send.send(line).is_err() {
                        break;
                    }
                }
            }),
            recv,
        ));
    }
    let t0 = Instant::now();
    let mut last_write = Instant::now();
    let status = loop {
        for (_, r) in &readers {
            while let Ok(l) = r.try_recv() {
                push_log(job, l);
            }
        }
        if let Some(s) = child.try_wait()? {
            break s;
        }
        if last_write.elapsed() > Duration::from_millis(700) {
            last_write = Instant::now();
            if stop_asked(lib, job.id) {
                let _ = child.kill();
                let _ = child.wait();
                return Err(anyhow!("cancelled"));
            }
            let p = *progress.lock().unwrap();
            let last = job.log.lock().unwrap().back().cloned();
            if let Ok(c) = lib.writer() {
                let _ = c.execute("UPDATE jobs SET progress = ?1, message = ?2 WHERE id = ?3", params![p, last.map(|l| l.chars().take(200).collect::<String>()), job.id]);
            }
        }
        std::thread::sleep(Duration::from_millis(150));
    };
    for (h, r) in readers {
        let _ = h.join();
        while let Ok(l) = r.try_recv() {
            push_log(job, l);
        }
    }
    push_log(job, format!("exit {} after {:.1} s", status.code().map(|c| c.to_string()).unwrap_or_else(|| "signal".into()), t0.elapsed().as_secs_f64()));
    if !status.success() {
        return Err(anyhow!("the converter ended with code {}", status.code().unwrap_or(-1)));
    }
    Ok(())
}

fn run(lib: &Library, job: &Job) -> Result<usize> {
    // Updated since the list was read (by itself, or in the Extractors panel): the version in place now, not the one
    // that was taken away.
    let of = |all: &[Extractor]| all.iter().find(|x| x.id == job.extractor).map(|x| (x.version.clone(), x.command.clone()));
    if of(&extractors::load(&lib.data_dir)) != of(&lib.extractors()) {
        lib.reload_extractors()?;
    }
    let all = lib.extractors();
    let x = all.iter().find(|x| x.id == job.extractor).cloned().ok_or_else(|| anyhow!("not installed: {}", job.extractor))?;
    if !x.installed || x.command.is_empty() {
        return Err(anyhow!("not installed: {}", x.id));
    }
    match job.kind.as_str() {
        "convert" => convert(lib, job, &x),
        "extract" => extract(lib, job, &x),
        k => Err(anyhow!("unknown job kind {k}")),
    }
}

/// Held while a job's folder under `.staging` is made and while `.staging` is taken away: Windows refuses
/// ("Access is denied") a new folder in one that is being deleted, and a job that ended took it from under the next.
static STAGING: Mutex<()> = Mutex::new(());

/// A job's own new folder under `.staging`; what earlier tries of the job left there goes.
fn enter_staging(out_root: &Path, job: i64) -> Result<PathBuf> {
    let all = out_root.join(".staging");
    let staging = all.join(format!("job-{job}-{}", now_ms()));
    let old: Vec<PathBuf> = {
        let _held = STAGING.lock().unwrap_or_else(|e| e.into_inner());
        let old = std::fs::read_dir(&all).into_iter().flatten().flatten().filter(|e| e.file_name().to_string_lossy().starts_with(&format!("job-{job}-"))).map(|e| e.path()).collect();
        crate::sys::patiently(|| std::fs::create_dir_all(&staging)).with_context(|| format!("creating {}", staging.display()))?;
        old
    };
    for p in old {
        let _ = std::fs::remove_dir_all(p);
    }
    Ok(staging)
}

/// Takes a job's folder away, and `.staging` with the last one.
fn leave_staging(out_root: &Path, staging: &Path) {
    let _ = crate::sys::patiently(|| if staging.exists() { std::fs::remove_dir_all(staging) } else { Ok(()) });
    let _held = STAGING.lock().unwrap_or_else(|e| e.into_inner());
    let _ = std::fs::remove_dir(out_root.join(".staging"));
}

fn convert(lib: &Library, job: &Job, x: &Extractor) -> Result<usize> {
    if x.convert.is_empty() {
        return Err(anyhow!("{} does not convert replays", x.id));
    }
    let item = job.item.ok_or_else(|| anyhow!("the replay is no longer in the library"))?;
    let (path, game): (String, Option<String>) = lib.reader()?.query_row("SELECT path, game FROM items WHERE id = ?1", params![item], |r| Ok((r.get(0)?, r.get(1)?)))?;
    // A match its game keeps as a folder, one file a round, is converted as that folder.
    let input = job.args.get("input").and_then(Value::as_str).map_or_else(|| path.clone(), str::to_owned);
    if !Path::new(&input).exists() {
        return Err(anyhow!("the replay is missing (its drive offline?): {input}"));
    }
    let game = game.or_else(|| job.game.clone()).unwrap_or_else(|| "other".into());
    let out_root = lib.settings().matches_of(&game);
    // A folder of its own for each try: the converter of a program that crashed may still write into the last one.
    let staging = enter_staging(&out_root, job.id)?;
    let args = extractors::fill(&x.convert, Some(&input), Some(&staging.to_string_lossy()), &[], Some(&lib.levels_dir().to_string_lossy()));
    let r = run_process(lib, job, x, &args, Some(&staging));
    let moved = r.and_then(|_| finish(lib, job, x, &game, Path::new(&input), &staging)).and_then(|_| move_outputs(lib, item, Path::new(&input), &staging, &out_root));
    leave_staging(&out_root, &staging);
    let moved = moved?;
    if moved.is_empty() {
        return Err(anyhow!("the converter wrote nothing"));
    }
    let ids = crate::scan::add_files(lib, &moved)?;
    let c = lib.writer()?;
    for id in &ids {
        c.execute("UPDATE items SET source = ?1 WHERE id = ?2", params![item, id])?;
    }
    c.execute("UPDATE jobs SET outputs = ?1 WHERE id = ?2", params![serde_json::to_string(&ids)?, job.id])?;
    Ok(moved.len())
}

/// Before a job's matches go to their place: what they were made from is written into them, and one that is
/// broken ends the job here, so it never takes the place of an older good one.
fn finish(lib: &Library, job: &Job, x: &Extractor, game: &str, input: &Path, staging: &Path) -> Result<()> {
    let files: Vec<PathBuf> = if input.is_dir() { std::fs::read_dir(input)?.flatten().map(|e| e.path()).filter(|p| p.is_file()).collect() } else { vec![input.to_path_buf()] };
    let made = crate::provenance::made_from(&lib.data_dir, game, (&x.id, x.version.as_deref()), &files);
    let all: Vec<PathBuf> = walkdir::WalkDir::new(staging).into_iter().flatten().filter(|e| e.file_type().is_file()).map(|e| e.into_path()).collect();
    for p in all.iter().filter(|p| crate::kinds::classify(p).is_some_and(|c| c.kind == crate::kinds::Kind::Match && c.format != "csv")) {
        let name = p.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let c = crate::verify::check(p, Some(game), None).with_context(|| format!("the converted match is broken: {name}"))?;
        push_log(job, format!("checked {name}: {} rows, {} people or units, {:.0} s{}", c.rows, c.units, c.seconds, c.doubts.iter().map(|d| format!(", {}", d.code())).collect::<String>()));
        crate::provenance::stamp(p, &made)?;
    }
    Ok(())
}

/// Moves a job's outputs from staging to their place, replacing older ones; returns where they went. A match of
/// another replay is never replaced: games and servers use names again, and that match's original may be long gone.
/// Then the new one, with all its files, gets the next free name.
fn move_outputs(lib: &Library, item: i64, input: &Path, staging: &Path, out_root: &Path) -> Result<Vec<PathBuf>> {
    let time = |p: &Path| std::fs::metadata(p).map(|m| crate::scan::mtime_ms(&m)).unwrap_or(i64::MAX);
    // The catalogue names this replay as the one `q` was made from, and the replay was not written to since.
    let linked = |q: &Path| {
        let of = lib.reader().ok().and_then(|c| c.query_row("SELECT source FROM items WHERE path = ?1", params![crate::normal_path(q).to_string_lossy()], |r| r.get::<_, Option<i64>>(0)).ok()).flatten();
        of == Some(item) && time(input) <= time(q)
    };
    let all: Vec<PathBuf> = walkdir::WalkDir::new(staging).into_iter().filter_map(|e| e.ok()).filter(|e| e.file_type().is_file()).map(|e| e.into_path()).collect();
    // The matches whose name is taken by another replay's: folder and stem -> the stem they get.
    let mut names: Vec<(PathBuf, String, String)> = Vec::new();
    for p in all.iter().filter(|p| crate::kinds::classify(p).is_some_and(|c| c.kind == crate::kinds::Kind::Match)) {
        let (dir, name) = (p.parent().unwrap_or(staging), p.file_name().unwrap_or_default().to_string_lossy().into_owned());
        let stem = crate::meta::display_stem(p);
        let at = out_root.join(dir.strip_prefix(staging)?);
        let taken = |s: &str| {
            let q = at.join(format!("{s}{}", &name[stem.len()..]));
            q.exists() && crate::provenance::of_another(p, &q, || linked(&q))
        };
        if taken(&stem) {
            // The first that is free, or this replay's own from an earlier time.
            let new = (1..).map(|k| format!("{stem} ({k})")).find(|s| !taken(s)).unwrap();
            names.push((dir.to_path_buf(), stem, new));
        }
    }
    let mut out = Vec::new();
    for from in &all {
        let rel = from.strip_prefix(staging)?;
        let mut dest = out_root.join(rel);
        let name = from.file_name().unwrap_or_default().to_string_lossy().into_owned();
        if let Some((_, stem, new)) = names.iter().find(|(d, s, _)| from.parent() == Some(d) && name.starts_with(&format!("{s}."))) {
            dest = dest.with_file_name(format!("{new}{}", &name[stem.len()..]));
        }
        if let Some(d) = dest.parent() {
            std::fs::create_dir_all(d)?;
        }
        if std::fs::rename(from, &dest).is_err() {
            // Another disk: under another name until it is whole, so a full disk leaves the older match as it was.
            crate::sys::copy_checked(from, &dest)?;
        }
        // One match, one file: only what the library keeps is added (side files stay beside it).
        if crate::kinds::classify(&dest).is_some() {
            out.push(dest);
        }
    }
    Ok(out)
}

fn extract(lib: &Library, job: &Job, x: &Extractor) -> Result<usize> {
    if x.extract.is_empty() {
        return Err(anyhow!("{} does not extract maps", x.id));
    }
    let maps: Vec<String> = job.args.get("maps").and_then(Value::as_array).map(|a| a.iter().filter_map(|m| m.as_str().map(str::to_owned)).collect()).unwrap_or_default();
    let levels = lib.levels_dir();
    let game = job.game.clone().or_else(|| x.games.first().cloned()).unwrap_or_else(|| "other".into());
    let out = levels.join(&game);
    std::fs::create_dir_all(&out)?;
    let args = extractors::fill(&x.extract, None, Some(&out.to_string_lossy()), &maps, Some(&out.to_string_lossy()));
    run_process(lib, job, x, &args, None)?;
    // The new levels into the catalogue, and the map status checked again.
    let found: Vec<PathBuf> = walkdir::WalkDir::new(&out).into_iter().filter_map(|e| e.ok()).filter(|e| e.file_type().is_file() && crate::kinds::classify(e.path()).is_some()).map(|e| e.path().to_path_buf()).collect();
    crate::scan::add_files(lib, &found)?;
    let _ = map_status(lib, x);
    Ok(maps.len().max(1))
}

/// Queues conversions of items; returns (queued, skipped with reasons).
pub fn queue_convert(lib: &Library, ids: &[i64], force: bool) -> Result<Value> {
    let all = lib.extractors();
    let c = lib.writer()?;
    let mut queued = 0;
    let mut skipped: Vec<Value> = Vec::new();
    for id in ids {
        let row: Option<(String, String, Option<String>, Option<String>, String)> =
            c.query_row("SELECT kind, format, game, conv, name FROM items WHERE id = ?1", params![id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))).optional()?;
        let Some((kind, format, game, conv, name)) = row else { continue };
        // A converted match: convert its replay again.
        let (target, format, game, conv) = if kind == "match" {
            let src: Option<(i64, String, Option<String>, Option<String>)> = c
                .query_row("SELECT r.id, r.format, r.game, r.conv FROM items m JOIN items r ON r.id = m.source WHERE m.id = ?1", params![id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
                .optional()?;
            match src {
                Some((rid, f, g, cv)) => (rid, f, g, cv),
                None => {
                    skipped.push(json!({ "id": id, "name": name, "reason": "already a match file" }));
                    continue;
                }
            }
        } else if kind != "replay" {
            skipped.push(json!({ "id": id, "name": name, "reason": "opens as it is" }));
            continue;
        } else {
            (*id, format, game, conv)
        };
        if !force && conv.as_deref() == Some("current") {
            skipped.push(json!({ "id": id, "name": name, "reason": "converted already" }));
            continue;
        }
        // One round of a match kept as a folder: the whole match, or the round alone would take its place.
        let file: String = c.query_row("SELECT path FROM items WHERE id = ?1", params![target], |r| r.get(0))?;
        let (input, target) = match crate::intake::rounds_folder(Path::new(&file), &format) {
            Some(d) => (Some(d.to_string_lossy().into_owned()), crate::intake::first_round(&c, &d, target)?),
            None => (None, target),
        };
        let name = input.as_deref().and_then(|d| Path::new(d).file_name()).map_or(name, |n| n.to_string_lossy().into_owned());
        let busy: i64 = c.query_row("SELECT count(*) FROM jobs WHERE item = ?1 AND state IN ('queued', 'running')", params![target], |r| r.get(0))?;
        if busy > 0 {
            skipped.push(json!({ "id": id, "name": name, "reason": "in the queue" }));
            continue;
        }
        let Some(x) = extractors::converter_for(&all, game.as_deref(), &format) else {
            skipped.push(json!({ "id": id, "name": name, "reason": "no converter for this format" }));
            continue;
        };
        // Asked and written in one step: another program may queue the same replay at this moment.
        queued += c.execute(
            "INSERT INTO jobs(kind, item, extractor, extractor_version, game, label, state, created, args) SELECT 'convert', ?1, ?2, ?3, ?4, ?5, 'queued', ?6, ?7
             WHERE NOT EXISTS (SELECT 1 FROM jobs WHERE item = ?1 AND state IN ('queued', 'running'))",
            params![target, x.id, x.version, game, name, now_ms(), input.map(|d| json!({ "input": d }).to_string())],
        )?;
    }
    drop(c);
    lib.jobs.wake();
    Ok(json!({ "queued": queued, "skipped": skipped }))
}

/// Queues an extraction of maps (all new, changed and outdated ones when `maps` is empty).
pub fn queue_extract(lib: &Library, extractor: &str, game: Option<&str>, maps: &[String]) -> Result<i64> {
    let all = lib.extractors();
    let x = all.iter().find(|x| x.id == extractor).ok_or_else(|| anyhow!("unknown extractor {extractor}"))?;
    let maps: Vec<String> = if maps.is_empty() {
        let st = lib.reader()?.query_row("SELECT json FROM map_status WHERE extractor = ?1", params![extractor], |r| r.get::<_, String>(0)).optional()?;
        let v: Value = st.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(Value::Null);
        status_maps(&v).into_iter().filter(|m| m.1 != "current" && game.is_none_or(|g| m.2.as_deref().is_none_or(|mg| mg == g))).map(|m| m.0).collect()
    } else {
        maps.to_vec()
    };
    let label = if maps.len() == 1 { maps[0].clone() } else { format!("{} maps", maps.len()) };
    let c = lib.writer()?;
    c.execute(
        "INSERT INTO jobs(kind, extractor, extractor_version, game, label, args, state, created) VALUES ('extract', ?1, ?2, ?3, ?4, ?5, 'queued', ?6)",
        params![x.id, x.version, game.map(str::to_owned).or_else(|| x.games.first().cloned()), label, json!({ "maps": maps }).to_string(), now_ms()],
    )?;
    let id = c.last_insert_rowid();
    drop(c);
    lib.jobs.wake();
    Ok(id)
}

/// The maps of a `status --json` answer: (id, state, game, name). Tolerant of
/// `maps` or `levels`, `state` or `status`.
pub fn status_maps(v: &Value) -> Vec<(String, String, Option<String>, Option<String>)> {
    let list = v.get("maps").or_else(|| v.get("levels")).and_then(Value::as_array).cloned().unwrap_or_default();
    list.iter()
        .filter_map(|m| {
            let id = m.get("id").or_else(|| m.get("map")).or_else(|| m.get("name")).and_then(Value::as_str)?.to_owned();
            let state = m.get("state").or_else(|| m.get("status")).and_then(Value::as_str).unwrap_or("new").to_ascii_lowercase();
            let game = m.get("game").and_then(Value::as_str).or_else(|| v.get("game").and_then(Value::as_str)).map(str::to_owned);
            let name = m.get("name").and_then(Value::as_str).map(str::to_owned);
            Some((id, state, game, name))
        })
        .collect()
}

/// Runs an extractor's `status --json` and keeps the answer.
pub fn map_status(lib: &Library, x: &Extractor) -> Result<Value> {
    if !x.installed || x.status.is_empty() {
        return Err(anyhow!("not installed: {}", x.id));
    }
    let mut cmd = Command::new(&x.command[0]);
    cmd.args(&x.command[1..]).args(&x.status).envs(x.env.iter().map(|(k, v)| (k.as_str(), v.as_str()))).env("HEAT3D_LEVELS", lib.levels_dir()).stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000 | 0x0000_4000);
    }
    let out = cmd.output().with_context(|| format!("running {} status", x.id))?;
    if !out.status.success() {
        return Err(anyhow!("{} status ended with code {}: {}", x.id, out.status.code().unwrap_or(-1), String::from_utf8_lossy(&out.stderr).lines().last().unwrap_or("")));
    }
    let text = String::from_utf8_lossy(&out.stdout);
    // The JSON document: the whole output, or its last line that is one.
    let v: Value = serde_json::from_str(text.trim()).or_else(|_| text.lines().rev().find_map(|l| serde_json::from_str::<Value>(l.trim()).ok()).ok_or(())).map_err(|_| anyhow!("{} status gave no JSON", x.id))?;
    lib.writer()?.execute(
        "INSERT INTO map_status(extractor, json, checked) VALUES (?1, ?2, ?3) ON CONFLICT(extractor) DO UPDATE SET json = excluded.json, checked = excluded.checked",
        params![x.id, v.to_string(), now_ms()],
    )?;
    Ok(v)
}

/// The queue, newest first, with counts by state.
pub fn list(lib: &Library, limit: i64) -> Result<Value> {
    let c = lib.reader()?;
    let mut st = c.prepare("SELECT id, kind, item, extractor, extractor_version, game, label, state, progress, message, hint, attempts, created, started, finished FROM jobs ORDER BY CASE state WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END, id DESC LIMIT ?1")?;
    let jobs: Vec<Value> = st
        .query_map(params![limit], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?, "kind": r.get::<_, String>(1)?, "item": r.get::<_, Option<i64>>(2)?, "extractor": r.get::<_, String>(3)?, "extractorVersion": r.get::<_, Option<String>>(4)?,
                "game": r.get::<_, Option<String>>(5)?, "label": r.get::<_, Option<String>>(6)?, "state": r.get::<_, String>(7)?, "progress": r.get::<_, Option<f64>>(8)?, "message": r.get::<_, Option<String>>(9)?,
                "hint": r.get::<_, Option<String>>(10)?, "attempts": r.get::<_, i64>(11)?, "created": r.get::<_, i64>(12)?, "started": r.get::<_, Option<i64>>(13)?, "finished": r.get::<_, Option<i64>>(14)?,
            }))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut counts = serde_json::Map::new();
    let mut st = c.prepare("SELECT state, count(*) FROM jobs GROUP BY state")?;
    for r in st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? {
        let (s, n) = r?;
        counts.insert(s, json!(n));
    }
    Ok(json!({ "jobs": jobs, "counts": counts, "paused": paused(lib), "limit": job_limit(lib.settings().max_jobs), "running": lib.jobs.running.load(Ordering::SeqCst) }))
}

/// The last `n` conversions, for a problem report: what ran, how it ended and its log without the command lines (they
/// hold the user's files). Reads the catalogue at `db`, never makes one.
pub fn recent_logs(db: &std::path::Path, n: usize) -> Option<String> {
    let c = rusqlite::Connection::open_with_flags(db, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX).ok()?;
    c.busy_timeout(std::time::Duration::from_secs(2)).ok()?;
    let mut q = c.prepare("SELECT kind, extractor, extractor_version, game, state, message, log, started, label FROM jobs WHERE started IS NOT NULL ORDER BY id DESC LIMIT ?1").ok()?;
    let rows = q
        .query_map(params![n as i64], |r| {
            let t = |i: usize| r.get::<_, Option<String>>(i).map(Option::unwrap_or_default);
            let log: String = t(6)?.lines().filter(|l| !l.starts_with("> ")).map(|l| format!("  {l}\n")).collect();
            let text = format!("{} {} {} {} {}: {} ({} ms)\n{log}", t(0)?, t(1)?, t(2)?, t(3)?, t(4)?, t(5)?, r.get::<_, Option<i64>>(7)?.unwrap_or(0));
            // A replay's name often names people.
            let label = t(8)?;
            let stem = std::path::Path::new(&label).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
            Ok([label, stem].iter().filter(|n| n.chars().count() > 3).fold(text, |t, n| t.replace(n.as_str(), "<file>")))
        })
        .ok()?;
    Some(rows.flatten().collect())
}

pub fn job_log(lib: &Library, id: i64) -> Result<Option<String>> {
    Ok(lib.reader()?.query_row("SELECT log FROM jobs WHERE id = ?1", params![id], |r| r.get::<_, Option<String>>(0)).optional()?.flatten())
}

/// Runs a job again. `download`: the user's answer to what it wants to fetch (`needs_download`), kept with the job.
pub fn retry(lib: &Library, id: i64, download: Option<bool>) -> Result<()> {
    let c = lib.writer()?;
    if let Some(yes) = download {
        c.execute("UPDATE jobs SET args = json_set(COALESCE(args, '{}'), '$.download', json(?2)) WHERE id = ?1 AND state IN ('failed', 'cancelled')", params![id, if yes { "true" } else { "false" }])?;
    }
    if c.execute("UPDATE jobs SET state = 'queued', progress = NULL, message = NULL, hint = NULL, finished = NULL WHERE id = ?1 AND state IN ('failed', 'cancelled')", params![id])? > 0 {
        c.execute("UPDATE intake SET state = 'queued', reason = NULL, updated = ?2 WHERE path = (SELECT intake FROM jobs WHERE id = ?1)", params![id, now_ms()])?;
    }
    drop(c);
    lib.jobs.wake();
    Ok(())
}

/// Cancels a job: a queued one at once, a running one when its process has ended.
pub fn cancel(lib: &Library, id: i64) -> Result<()> {
    let n = lib.writer()?.execute("UPDATE jobs SET state = 'cancelled', finished = ?1 WHERE id = ?2 AND state = 'queued'", params![now_ms(), id])?;
    if n == 0 {
        lib.writer()?.execute("UPDATE jobs SET stop = 1 WHERE id = ?1 AND state = 'running'", params![id])?;
    } else {
        lib.writer()?.execute("UPDATE intake SET state = 'kept', reason = 'cancelled', updated = ?2 WHERE job = ?1 AND state = 'queued'", params![id, now_ms()])?;
    }
    Ok(())
}

pub fn clear_finished(lib: &Library) -> Result<usize> {
    Ok(lib.writer()?.execute("DELETE FROM jobs WHERE state IN ('done', 'cancelled') AND NOT EXISTS (SELECT 1 FROM intake i WHERE i.job = jobs.id AND i.state IN ('converted', 'settling'))", [])?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_lines() {
        assert_eq!(parse_progress(r#"{"progress": 0.25}"#), Some(0.25));
        assert_eq!(parse_progress("reading 40% done"), Some(0.4));
        assert_eq!(parse_progress("[3/12] battle.wrpl"), Some(0.25));
        assert_eq!(parse_progress("ok out/a/b.3dheat"), None);
    }

    #[test]
    fn a_download_a_converter_asks_for_is_checked() {
        let log = |l: &str| VecDeque::from(["reading".to_owned(), l.to_owned(), "exit 1 after 0.4 s".to_owned()]);
        let e = anyhow!("the converter ended with code 1");
        let (m, h) = explain(&e, &log(r#"{"needsDownload":{"bytes":2100000000,"disk":3400000000,"folder":"D:/g","parts":[{"what":"game","name":"A game","bytes":2100000000,"x":1}]}}"#));
        assert_eq!(m, "Needs a download of 2.1 GB first");
        let v: Value = serde_json::from_str(h.unwrap().strip_prefix("download:").unwrap()).unwrap();
        assert_eq!(v, json!({ "bytes": 2_100_000_000u64, "disk": 3_400_000_000u64, "folder": "D:/g", "optional": false, "parts": [{ "what": "game", "name": "A game", "bytes": 2_100_000_000u64 }] }));
        // No size, no question: the converter's own words stand.
        assert_eq!(explain(&e, &log(r#"{"needsDownload":{"parts":[]}}"#)).1, None);
    }

    #[test]
    fn status_answers() {
        let v: Value = serde_json::from_str(r#"{"game":"warthunder","maps":[{"id":"avg_a","state":"new"},{"id":"avg_b","status":"Changed","name":"B"},{"map":"avg_c","state":"current"}]}"#).unwrap();
        let m = status_maps(&v);
        assert_eq!(m.len(), 3);
        assert_eq!(m[1], ("avg_b".into(), "changed".into(), Some("warthunder".into()), Some("B".into())));
        assert_eq!(m[2].1, "current");
    }

    #[test]
    fn a_replay_somebody_waits_for_comes_before_the_rest_and_all_behind_a_game() {
        assert_eq!(pace("convert", false, 1, false), Pace::Usual);
        assert_eq!(pace("convert", false, WAITED_FOR + 1, false), Pace::Behind, "a batch");
        assert_eq!(pace("extract", false, 1, false), Pace::Behind, "maps");
        assert_eq!(pace("convert", true, 1, false), Pace::Behind, "came in by itself");
        assert_eq!(pace("convert", false, 1, true), Pace::Behind, "a game runs");
        assert_eq!(pace("convert", true, 1, true), Pace::Spare);
    }

    #[test]
    fn jobs_that_end_do_not_take_the_staging_folder_from_those_that_begin() {
        let t = tempfile::tempdir().unwrap();
        std::thread::scope(|s| {
            for job in 0..4 {
                let root = t.path();
                s.spawn(move || {
                    for _ in 0..500 {
                        let mine = enter_staging(root, job).unwrap();
                        std::fs::write(mine.join("match"), "x").unwrap();
                        leave_staging(root, &mine);
                    }
                });
            }
        });
        assert!(!t.path().join(".staging").exists());
    }
}

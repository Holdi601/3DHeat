//! Crash, error and freeze reports (FB12-R3), kept on this machine and sent by the page.
//!
//! A test run (`test_run`) keeps its reports as not to be sent, and its end says nothing later.
//!
//! Every report is a file in `<data dir>/crash-reports` (`%LOCALAPPDATA%\3DHeat\crash-reports`):
//! `{ id, savedAt, seen, issue, attempts, report }`, where `report` is the relay's schema
//! (`src/crash/report.ts`, technical only: version, OS, GPU, the error, the last actions and
//! log lines). The page sends the ones not sent yet to the report relay (when sending is on,
//! Settings) and scrubs them first; the relay scrubs again. What the app writes here itself:
//! - a panic, from the panic hook (any thread);
//! - the page's renderer process ending (crashed, out of memory) or the WebView's own process,
//!   from WebView2's `ProcessFailed` - and the page is loaded again at once, so the window never
//!   stays grey (FB12-R2; the page puts the workspace back itself);
//! - the page not answering (`FREEZE_REPORT_S`), from a watchdog that asks it every few seconds,
//!   and loaded again once it stays stuck (`FREEZE_RELOAD_S`);
//! - an end without closing (killed, a crash Windows ended), from a marker file each run holds
//!   open and removes when it closes: found on the next start, it is reported then;
//! - native errors that are not panics (`heat3d_viewport::report_error`: a chunk or level that did
//!   not build, a GPU validation error, a buffer the card refused, the core server not starting),
//!   through the hook `install_error_hook` sets.
//!
//! What the app writes is scrubbed here already (`scrub`: paths, web addresses, IPs, e-mails,
//! tokens), and the page scrubs again before sending. The same problem is written once a run, and
//! at most `PER_RUN` problems a run (`RunLimit`), so a failure repeated every frame is one report.
//!
//! The page writes its own (JavaScript errors, GPU device losses, a stalled viewport) with
//! `crash_save`, lists them with `crash_list` (the "closed unexpectedly" note) and marks them.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

/// The folder of the reports.
pub fn dir() -> PathBuf {
    heat3d_library::data_dir().join("crash-reports")
}

/// Whether this run is a test's or a developer's, not a user's: its reports are kept, never sent (until 2026-12-30
/// our own probes sent about as many as everybody else together). Said by what only such a run has: the variable
/// `HEAT3D_NO_REPORTS=1` (`tools/own-app-env.mjs`), a hidden window, a page driven from outside, or a program started
/// out of cargo's build folder. `HEAT3D_SEND_REPORTS=1` sends all the same (a test of the sending).
pub fn test_run() -> bool {
    static TEST: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *TEST.get_or_init(|| test_run_of(|k| std::env::var(k).ok(), std::env::current_exe().ok().as_deref().and_then(Path::parent)))
}

pub fn test_run_of(var: impl Fn(&str) -> Option<String>, exe_dir: Option<&Path>) -> bool {
    let on = |k: &str| var(k).is_some_and(|v| !v.is_empty() && v != "0");
    if on("HEAT3D_SEND_REPORTS") {
        return false;
    }
    let driven = var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").is_some_and(|a| a.contains("--remote-debugging-") || a.contains("*.workers.dev"));
    on("HEAT3D_NO_REPORTS") || on("HEAT3D_HIDDEN_WINDOW") || driven || exe_dir.is_some_and(|d| d.join(".fingerprint").is_dir() && d.join("deps").is_dir())
}

/// Kept at most; the oldest sent ones go first.
const KEEP: usize = 60;
/// A page that stopped answering for this long is reported once...
pub const FREEZE_REPORT_S: u64 = 15;
/// ...and loaded again (its workspace comes back) when it stays stuck this long.
pub const FREEZE_RELOAD_S: u64 = 45;
/// Renderer ends within `RELOAD_WINDOW` past which the page is no longer loaded again by itself.
const MAX_RELOADS: usize = 4;
const RELOAD_WINDOW: Duration = Duration::from_secs(600);

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

/// `YYYY-MM-DDTHH:MM:SSZ` of a Unix time in seconds.
pub fn iso(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

/// The app's version as reports name it: the package's, and the build's commit (`VERSION.txt`
/// beside the program, written by the build: `main 49f190fe, built ...`) where there is one.
pub fn app_version() -> String {
    let base = env!("CARGO_PKG_VERSION");
    let build = std::env::current_exe()
        .ok()
        .and_then(|e| std::fs::read_to_string(e.parent()?.join("VERSION.txt")).ok())
        .and_then(|t| commit_of(&t));
    match build {
        Some(c) => format!("{base}+{c}"),
        None => base.to_string(),
    }
}

/// The commit in a `VERSION.txt` line (`main 49f190fe, built 2026-12-07 14:05`).
pub fn commit_of(text: &str) -> Option<String> {
    text.trim_start_matches('\u{feff}')
        .split(|c: char| c.is_whitespace() || c == ',')
        .find(|w| w.len() >= 7 && w.len() <= 40 && w.chars().all(|c| c.is_ascii_hexdigit()))
        .map(|w| w[..8.min(w.len())].to_string())
}

fn os() -> String {
    format!("{} {}", std::env::consts::OS, std::env::consts::ARCH)
}

/// A report of the relay's schema (`src/crash/report.ts`), written by the app itself, scrubbed.
pub fn report(kind: &str, context: &str, ex_type: &str, message: &str, frames: Vec<String>) -> Value {
    let notes = heat3d_viewport::recent_notes();
    let log: String = notes.iter().rev().take(80).rev().map(|l| scrub(l)).collect::<Vec<_>>().join("\n");
    // How bad, as the relay labels it: the app or its page ended, something failed, or only said.
    let severity = match kind {
        "crash" => "fatal",
        "gpu" => "warning",
        _ => "error",
    };
    let (context, message) = (scrub(context), scrub(message));
    let frames: Vec<String> = frames.iter().map(|f| scrub(f)).collect();
    json!({
        "schema": 1,
        "kind": kind,
        "severity": severity,
        "appVersion": app_version(),
        "platform": "app",
        "os": os(),
        "created": iso(now_ms() / 1000),
        "context": cut(&context, 300),
        "exception": {
            "type": cut(ex_type, 200),
            "message": cut(&message, 2000),
            "frames": frames.into_iter().take(40).map(|f| cut(&f, 400)).collect::<Vec<_>>(),
        },
        "log": tail(&log, 12_000),
    })
}

fn cut(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

fn tail(s: &str, n: usize) -> String {
    let count = s.chars().count();
    s.chars().skip(count.saturating_sub(n)).collect()
}

// ------------------------------------------------------------------ scrubbing

/// By rule, as the page's `scrub` (`src/crash/report.ts`) and the relay's; order matters (whole
/// web addresses before paths). Rust's regex has no look-behind: a leading character is kept as `$1`.
fn scrubbers() -> &'static [(regex::Regex, &'static str)] {
    static RULES: std::sync::OnceLock<Vec<(regex::Regex, &'static str)>> = std::sync::OnceLock::new();
    RULES.get_or_init(|| {
        [
            // A web address keeps its path (a script and line), never its host, port, query or fragment.
            (r#"(?i)\b(?:https?|wss?|ftp)://[^\s/"'<>)]+([^\s?#"'<>)]*)(?:[?#][^\s"'<>)]*)?"#, "<origin>$1"),
            (r#"(?i)\bfile:///?[^\s"'<>)]+"#, "<path>"),
            // Windows paths (also JSON-escaped), UNC paths, home folders and mounts elsewhere.
            // Folders may hold spaces; a last name with spaces needs its extension. A colon ends a path (no name has one).
            (r#"(^|[^A-Za-z0-9])[A-Za-z]:(?:\\\\|\\|/)(?:[^\s"'<>|*?;:\\/]+(?: +[^\s"'<>|*?;:\\/]+)*(?:\\\\|\\|/))*[^\s"'<>|*?;:\\/]*(?:(?: +[^\s"'<>|*?;:\\/]+)*\.[A-Za-z0-9]{1,8}\b)?"#, "$1<path>"),
            (r#"\\\\(?:\\\\)?[A-Za-z0-9._$-]+(?:\\\\|\\)(?:[^\s"'<>|*?;:\\/]+(?: +[^\s"'<>|*?;:\\/]+)*(?:\\\\|\\))*[^\s"'<>|*?;:\\/]*(?:(?: +[^\s"'<>|*?;:\\/]+)*\.[A-Za-z0-9]{1,8}\b)?"#, "<path>"),
            (r#"(^|[^\w.<])/(?:home|Users|mnt|media|run/media|var/home|tmp)/(?:[^\s"'<>):;/]+(?: +[^\s"'<>):;/]+)*/)*[^\s"'<>):;/]*(?:(?: +[^\s"'<>):;/]+)*\.[A-Za-z0-9]{1,8}\b)?"#, "$1<path>"),
            (r#"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}"#, "<email>"),
            (r#"\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16})\b"#, "<redacted>"),
            (r#"(?i)\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}"#, "$1 <redacted>"),
            // As JSON writes it (also escaped), and as `access_token=...`.
            (r#"(?i)(\\*")([\w-]*(?:password|passwd|pwd|secret|token|key|auth))(\\*"\s*:\s*\\*")[^"\\]*"#, "$1$2$3<redacted>"),
            (r#"(?i)\b((?:[\w-]+[_-])?(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|auth|key))(\s*[:=]\s*)("?)[^\s"';,&]+"#, "$1$2$3<redacted>"),
            // Long hex or base64 runs: keys, tokens, fingerprints of files.
            (r#"(?i)\b[0-9a-f]{32,}\b"#, "<hex>"),
            (r#"\b[A-Za-z0-9+/]{40,}={0,2}"#, "<redacted>"),
            // Addresses: IPv4 (with a port), IPv6.
            (r#"\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b"#, "<ip>"),
            (r#"(?i)\b(?:[0-9a-f]{1,4}:){4,7}[0-9a-f]{1,4}\b|\[[0-9a-f:]{3,}\](?::\d{1,5})?"#, "<ip>"),
        ]
        .into_iter()
        .map(|(re, to)| (regex::Regex::new(re).expect("a scrub rule"), to))
        .collect()
    })
}

/// A text with paths, web addresses, IPs, e-mails and tokens taken out (technical words stay).
pub fn scrub(text: &str) -> String {
    let mut out = text.to_owned();
    for (re, to) in scrubbers() {
        out = re.replace_all(&out, *to).into_owned();
    }
    out
}

// ------------------------------------------------------------------ once a run

/// Problems the app reports itself in a run: the same once, at most `PER_RUN` (as the page's `PER_LOAD`).
pub const PER_RUN: usize = 25;

#[derive(Default)]
pub struct RunLimit {
    seen: std::collections::HashSet<String>,
}

impl RunLimit {
    /// Whether a problem (`source`: what tells it from another) is reported: not when it was this
    /// run already, nor past `PER_RUN`.
    pub fn admit(&mut self, source: &str) -> bool {
        if self.seen.len() >= PER_RUN || self.seen.contains(source) {
            return false;
        }
        self.seen.insert(source.to_owned());
        true
    }
}

static LIMIT: Mutex<Option<RunLimit>> = Mutex::new(None);

/// What tells one problem from another: its kind, what was being done, and the error's words
/// without its numbers (a chunk index, a size), so a failure repeated with other numbers is one.
pub fn source_of(kind: &str, context: &str, message: &str) -> String {
    let words: String = message.chars().filter(|c| !c.is_ascii_digit()).take(160).collect();
    format!("{kind}|{context}|{words}")
}

fn admit(source: &str) -> bool {
    // `try_lock`: a panic while a report is being admitted must not wait on itself.
    match LIMIT.try_lock() {
        Ok(mut l) => l.get_or_insert_with(RunLimit::default).admit(source),
        Err(_) => false,
    }
}

/// A native error worth a report (`heat3d_viewport::report_error`): written, once a run.
pub fn save_error(kind: &str, context: &str, message: &str) -> Option<String> {
    let (kind, ex_type) = error_kind(kind);
    if !admit(&source_of(kind, context, message)) {
        return None;
    }
    save(report(kind, context, ex_type, message, vec![]))
}

/// The report's kind and error type for a native error's kind.
fn error_kind(kind: &str) -> (&'static str, &'static str) {
    match kind {
        "gpu" => ("gpu", "GpuError"),
        "memory" => ("memory", "OutOfMemory"),
        "session" => ("session", "SessionError"),
        _ => ("error", "NativeError"),
    }
}

/// `save_error` with its own limit and folder (tests).
#[cfg(test)]
pub fn save_error_in(dir: &Path, limit: &mut RunLimit, kind: &str, context: &str, message: &str) -> Option<String> {
    let (kind, ex_type) = error_kind(kind);
    if !limit.admit(&source_of(kind, context, message)) {
        return None;
    }
    save_in(dir, report(kind, context, ex_type, message, vec![]))
}

/// An error of the app's own (not the viewport's), said in the log and written as a report, once a run.
pub fn native_error(kind: &str, context: &str, message: &str) {
    heat3d_viewport::note(&format!("{context}: {message}"));
    save_error(kind, context, message);
}

/// Native errors written as reports from now on (and those said before: `heat3d_viewport` kept them).
pub fn install_error_hook() {
    heat3d_viewport::set_error_hook(std::sync::Arc::new(|kind, context, message| {
        save_error(kind, context, message);
    }));
}

static SEQ: AtomicU64 = AtomicU64::new(0);

/// Keeps a report; its id. Never fails loudly: a report that cannot be written is only said.
pub fn save(report: Value) -> Option<String> {
    keep_in(&dir(), report, test_run())
}


#[cfg(test)]
pub fn save_in(dir: &Path, report: Value) -> Option<String> {
    keep_in(dir, report, false)
}

/// `unsent`: kept as one that is not to be sent (issue 0, as the page marks a refused one).
fn keep_in(dir: &Path, report: Value, unsent: bool) -> Option<String> {
    std::fs::create_dir_all(dir).ok()?;
    let kind: String = report.get("kind").and_then(Value::as_str).unwrap_or("error").chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(20).collect();
    let id = format!("{}-{}-{}-{kind}", now_ms(), std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed));
    let entry = json!({ "id": id, "savedAt": now_ms(), "seen": false, "issue": if unsent { json!(0) } else { Value::Null }, "attempts": 0, "report": report });
    let path = dir.join(format!("{id}.json"));
    match std::fs::write(&path, serde_json::to_vec_pretty(&entry).unwrap_or_default()) {
        Ok(()) => {
            prune(dir);
            Some(id)
        }
        Err(e) => {
            eprintln!("crash report not written: {e}");
            None
        }
    }
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() < 80 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// Every report kept, newest first.
pub fn list_in(dir: &Path) -> Vec<Value> {
    let mut all: Vec<Value> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .filter_map(|e| serde_json::from_slice::<Value>(&std::fs::read(e.path()).ok()?).ok())
        .filter(|v| v.get("id").and_then(Value::as_str).is_some_and(valid_id))
        .collect();
    all.sort_by_key(|v| std::cmp::Reverse(v.get("savedAt").and_then(Value::as_u64).unwrap_or(0)));
    all
}

/// The oldest go once there are more than `KEEP`: sent ones first.
fn prune(dir: &Path) {
    let all = list_in(dir);
    if all.len() <= KEEP {
        return;
    }
    let mut old: Vec<&Value> = all.iter().collect();
    // Oldest last in `all`: drop sent ones from the end first, then any.
    old.sort_by_key(|v| (v.get("issue").is_some_and(|i| !i.is_null()), std::cmp::Reverse(v.get("savedAt").and_then(Value::as_u64).unwrap_or(0))));
    let extra = all.len() - KEEP;
    let mut dropped = 0;
    for v in old.iter().rev() {
        if dropped == extra {
            break;
        }
        if let Some(id) = v.get("id").and_then(Value::as_str) {
            let _ = std::fs::remove_file(dir.join(format!("{id}.json")));
            dropped += 1;
        }
    }
}

/// Changes a kept report's state: seen, sent (its issue), one more attempt.
pub fn update_in(dir: &Path, id: &str, seen: Option<bool>, issue: Option<u64>, attempt: bool) -> bool {
    if !valid_id(id) {
        return false;
    }
    let path = dir.join(format!("{id}.json"));
    let Some(mut v) = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()) else { return false };
    if let Some(s) = seen {
        v["seen"] = json!(s);
    }
    if let Some(i) = issue {
        v["issue"] = json!(i);
    }
    if attempt {
        v["attempts"] = json!(v.get("attempts").and_then(Value::as_u64).unwrap_or(0) + 1);
    }
    std::fs::write(&path, serde_json::to_vec_pretty(&v).unwrap_or_default()).is_ok()
}

// ------------------------------------------------------------------ commands

/// The reports kept, newest first (`{ id, savedAt, seen, issue, attempts, report }`). The page asks at its start, so
/// this start worked (`report_kit::page_runs`).
#[tauri::command]
pub async fn crash_list() -> Vec<Value> {
    tauri::async_runtime::spawn_blocking(|| {
        crate::report_kit::page_runs();
        list_in(&dir())
    })
    .await
    .unwrap_or_default()
}

/// A report the page made (a JavaScript error, a GPU device lost, the viewport stalled); its id.
#[tauri::command]
pub fn crash_save(report: Value) -> Option<String> {
    // The page's report goes as it is (its schema is checked by the relay); only its size is held.
    if serde_json::to_vec(&report).map_or(true, |b| b.len() > 64 * 1024) {
        return None;
    }
    save(report)
}

#[tauri::command]
pub fn crash_update(id: String, seen: Option<bool>, issue: Option<u64>, attempt: Option<bool>) -> bool {
    update_in(&dir(), &id, seen, issue, attempt.unwrap_or(false))
}

/// The folder in the file explorer ("Open the folder" in the report window).
/// Async: the folder made off the window's thread (a busy disk holds even that for seconds).
#[tauri::command]
pub async fn crash_folder() {
    let _ = tauri::async_runtime::spawn_blocking(|| {
        let d = dir();
        let _ = std::fs::create_dir_all(&d);
        #[cfg(windows)]
        let _ = std::process::Command::new("explorer").arg(&d).spawn();
        #[cfg(target_os = "linux")]
        let _ = std::process::Command::new("xdg-open").arg(&d).spawn();
    })
    .await;
}

// ------------------------------------------------------------------ panics

/// Every panic written as a report (the previous hook still prints it).
pub fn install_panic_hook() {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        prev(info);
        let message = info.payload().downcast_ref::<&str>().map(|s| (*s).to_owned()).or_else(|| info.payload().downcast_ref::<String>().cloned()).unwrap_or_else(|| "panic".into());
        let at = info.location().map(|l| format!("{}:{}", l.file(), l.line())).unwrap_or_default();
        let thread = std::thread::current().name().unwrap_or("unnamed").to_owned();
        // A panic caught and repeated (a helper thread's piece of work, `guard_panic`) is one report.
        if admit(&source_of("crash", &at, &message)) {
            let bt = std::backtrace::Backtrace::force_capture().to_string();
            let frames = frames_of(&bt);
            let mut frames_all = vec![at];
            frames_all.extend(frames);
            save(report("crash", &format!("a panic in the thread {thread}"), "panic", &message, frames_all));
        }
        mark_reported();
    }));
}

/// The frames of a Rust backtrace, the app's own (`heat3d`) first, without the panic machinery.
pub fn frames_of(bt: &str) -> Vec<String> {
    let fns: Vec<String> = bt
        .lines()
        .map(str::trim)
        .filter_map(|l| l.split_once(": ").map(|(n, f)| (n, f)))
        .filter(|(n, _)| n.chars().all(|c| c.is_ascii_digit()))
        .map(|(_, f)| f.to_owned())
        .filter(|f| !f.starts_with("std::panic") && !f.starts_with("std::panicking") && !f.starts_with("core::panicking") && !f.contains("rust_begin_unwind") && !f.contains("__rust"))
        .collect();
    let own: Vec<String> = fns.iter().filter(|f| f.starts_with("heat3d")).cloned().collect();
    if own.is_empty() { fns.into_iter().take(40).collect() } else { own.into_iter().take(40).collect() }
}

// ------------------------------------------------------------------ an end without closing

/// The marker this run holds open (Windows: no one else may delete it while it is open).
static MARKER: Mutex<Option<(std::fs::File, PathBuf)>> = Mutex::new(None);

fn marker_path(dir: &Path, pid: u32) -> PathBuf {
    dir.join(format!("running-{pid}.lock"))
}

/// A report was written for this run already (a panic): its marker found on the next start says nothing more.
fn mark_reported() {
    // `try_lock`: a panic while the marker is being changed must not wait on itself.
    let p = MARKER.try_lock().ok().and_then(|m| m.as_ref().map(|(_, p)| p.clone()));
    if let Some(p) = p {
        let _ = std::fs::write(p.with_extension("reported"), b"");
    }
}

/// At the start of a window app: a run that ended without closing is reported, and this one marked.
pub fn start_run() {
    let d = dir();
    if std::fs::create_dir_all(&d).is_err() {
        return;
    }
    for ended in stale_markers(&d) {
        // A test run's end (probes end the app by force) is nobody's crash.
        if let Some(r) = ended_report(&ended) {
            save(r);
        }
    }
    let path = marker_path(&d, std::process::id());
    if let Ok(f) = open_exclusive(&path) {
        *MARKER.lock().unwrap() = Some((f, path));
    }
    let started = now_ms();
    write_marker(started);
    let _ = std::thread::Builder::new().name("3dheat-alive".into()).spawn(move || loop {
        std::thread::sleep(ALIVE_EVERY);
        if !write_marker(started) {
            return;
        }
    });
}

/// How often a run writes that it is still there: what is known of one that ended without a word is that old at most.
const ALIVE_EVERY: Duration = Duration::from_secs(10);

/// This run's marker: its version, since when, when last alive, what the machine could still give, its last lines. False once closed.
fn write_marker(started: u64) -> bool {
    use std::io::{Seek, Write};
    let notes = heat3d_viewport::recent_notes();
    let lines: Vec<String> = notes.iter().rev().take(40).rev().map(|l| scrub(l)).collect();
    let text = json!({ "version": app_version(), "test": test_run(), "started": started, "alive": now_ms(), "freeMB": free_commit_mb(), "log": lines }).to_string();
    let Ok(mut m) = MARKER.lock() else { return false };
    let Some((f, _)) = m.as_mut() else { return false };
    let _ = f.set_len(0).and_then(|()| f.rewind()).and_then(|()| f.write_all(text.as_bytes()));
    true
}

/// Memory the system can still promise to programs (Windows' commit), in MB.
#[cfg(windows)]
fn free_commit_mb() -> Option<u64> {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut m = MEMORYSTATUSEX { dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
    // SAFETY: a plain structure of the size it says, filled by the call.
    unsafe { GlobalMemoryStatusEx(&mut m) }.ok().map(|()| m.ullAvailPageFile / 1_048_576)
}

#[cfg(not(windows))]
fn free_commit_mb() -> Option<u64> {
    None
}

/// The report of a run that ended without closing, from what its marker said last; none for a test run.
pub fn ended_report(marker: &Value) -> Option<Value> {
    if marker["test"] == json!(true) {
        return None;
    }
    let (started, alive) = (marker["started"].as_u64(), marker["alive"].as_u64());
    let said = match (started, alive) {
        (Some(s), Some(a)) => {
            let memory = marker["freeMB"].as_u64().map(|m| format!(", {m} MB of memory left on the machine then")).unwrap_or_default();
            format!("the last run did not close normally: ran {} s, last alive {}{memory}", a.saturating_sub(s) / 1000, iso(a / 1000))
        }
        _ => "the last run did not close normally".to_owned(),
    };
    let mut r = report("crash", "3DHeat ended without closing (it was stopped, or Windows ended it after a crash)", "unexpected-exit", &said, vec![]);
    // The run that ended, not the one that found it: its version and its last lines.
    if let Some(v) = marker["version"].as_str() {
        r["appVersion"] = json!(cut(v, 40));
    }
    if let Some(l) = marker["log"].as_array() {
        r["log"] = json!(tail(&l.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("\n"), 12_000));
    }
    if let (Some(s), Some(a)) = (started, alive) {
        r["uptimeS"] = json!(a.saturating_sub(s) / 1000);
    }
    Some(r)
}

/// Closed normally: the marker goes.
pub fn end_run() {
    if let Some((f, p)) = MARKER.lock().ok().and_then(|mut m| m.take()) {
        drop(f);
        let _ = std::fs::remove_file(&p);
        let _ = std::fs::remove_file(p.with_extension("reported"));
    }
}

/// What the markers of runs that are gone say (removed here); those already reported are only removed.
pub fn stale_markers(dir: &Path) -> Vec<Value> {
    let mut out = Vec::new();
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let p = e.path();
        let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if !(name.starts_with("running-") && name.ends_with(".lock")) {
            continue;
        }
        let Some(pid) = name.trim_start_matches("running-").trim_end_matches(".lock").parse::<u32>().ok() else { continue };
        if pid == std::process::id() || still_running(&p, pid) {
            continue;
        }
        let reported = p.with_extension("reported").exists();
        // An earlier version's marker is empty: only that its run is gone.
        let said = std::fs::read(&p).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null);
        if std::fs::remove_file(&p).is_ok() && !reported {
            out.push(said);
        }
        let _ = std::fs::remove_file(p.with_extension("reported"));
    }
    out
}

#[cfg(windows)]
fn open_exclusive(path: &Path) -> std::io::Result<std::fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    // Shared for reading only: another run cannot delete it while this one holds it.
    std::fs::OpenOptions::new().write(true).create(true).truncate(true).share_mode(1).open(path)
}

#[cfg(not(windows))]
fn open_exclusive(path: &Path) -> std::io::Result<std::fs::File> {
    std::fs::OpenOptions::new().write(true).create(true).truncate(true).open(path)
}

/// Windows: a marker that cannot be deleted is held open by its run. Elsewhere: its process exists.
#[cfg(windows)]
fn still_running(path: &Path, _pid: u32) -> bool {
    std::fs::OpenOptions::new().write(true).open(path).is_err()
}

#[cfg(not(windows))]
fn still_running(_path: &Path, pid: u32) -> bool {
    Path::new(&format!("/proc/{pid}")).exists()
}

// ------------------------------------------------------------------ the page's process

/// What to do when WebView2 says one of its processes failed.
#[derive(Debug, PartialEq, Eq)]
pub enum Failed {
    /// The page's renderer ended: report, load the page again.
    Renderer,
    /// The WebView's own process ended: report, start the app again.
    Browser,
    /// The GPU process ended (Chromium starts it again; the page sees a device lost).
    Gpu,
    /// A helper process: only said.
    Other,
}

/// WebView2's `COREWEBVIEW2_PROCESS_FAILED_KIND`.
pub fn failed_kind(kind: i32) -> Failed {
    match kind {
        0 => Failed::Browser,
        1 | 3 => Failed::Renderer,
        6 => Failed::Gpu,
        _ => Failed::Other,
    }
}

/// WebView2's `COREWEBVIEW2_PROCESS_FAILED_REASON`, in words.
pub fn reason_text(reason: i32) -> &'static str {
    match reason {
        1 => "unresponsive",
        2 => "terminated",
        3 => "crashed",
        4 => "launch failed",
        5 => "out of memory",
        6 => "profile deleted",
        _ => "unexpected",
    }
}

/// A process' exit code with the word for it, where Windows or Chromium has one.
pub fn exit_text(code: i32) -> String {
    let word = match code as u32 {
        0xE000_0008 | 0xC000_0017 | 0xC000_012D => "out of memory",
        0xC000_0005 => "access violation",
        0xC000_0409 => "stopped itself, a check failed",
        0x8000_0003 => "stopped itself, a breakpoint",
        0xC000_013A => "ended from outside",
        _ => return format!("exit code {code}"),
    };
    format!("exit code {code}, {word}")
}

/// Why a WebView process ended: its exit code knows of memory where WebView2 says only "unexpected".
fn why_ended(reason: i32, code: i32) -> &'static str {
    if exit_text(code).ends_with("out of memory") { "out of memory" } else { reason_text(reason) }
}

/// Makes the window's page, tried again while the last run's web engine still holds its folder (an app that starts
/// itself again after a crash comes up within a second; "The requested resource is in use" ended it, 2026-12-12).
pub fn while_busy<T, E: std::fmt::Display>(mut make: impl FnMut() -> Result<T, E>, tries: u32, wait: Duration) -> Result<T, E> {
    let mut left = tries;
    loop {
        match make() {
            Err(e) if left > 1 && e.to_string().to_ascii_uppercase().contains("0X800700AA") => {
                left -= 1;
                heat3d_viewport::note(&format!("webview: its folder is still in use by the last run; tried again ({left} left)"));
                std::thread::sleep(wait);
            }
            other => return other,
        }
    }
}

/// Windows shutting down or signing out ends the app without its own closing: that is no crash.
#[cfg(windows)]
fn watch_shutdown(window: &tauri::WebviewWindow) {
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::WM_ENDSESSION;
    unsafe extern "system" fn step(h: HWND, msg: u32, w: WPARAM, l: LPARAM, _id: usize, _data: usize) -> LRESULT {
        if msg == WM_ENDSESSION && w.0 != 0 {
            end_run();
        }
        // SAFETY: the message handed on as it came.
        unsafe { DefSubclassProc(h, msg, w, l) }
    }
    if let Ok(h) = window.hwnd() {
        // SAFETY: the window's own thread (setup and commands run there), a static procedure.
        let _ = unsafe { SetWindowSubclass(HWND(h.0), Some(step), 0x3D_4EA7, 0) };
    }
}

/// Whether the page may be loaded again by itself after one more renderer end (not in a loop).
pub struct Reloads(Mutex<Vec<std::time::Instant>>);

impl Default for Reloads {
    fn default() -> Self {
        Self(Mutex::new(Vec::new()))
    }
}

impl Reloads {
    pub fn allow(&self, now: std::time::Instant) -> bool {
        let mut r = self.0.lock().unwrap();
        r.retain(|t| now.duration_since(*t) < RELOAD_WINDOW);
        if r.len() >= MAX_RELOADS {
            return false;
        }
        r.push(now);
        true
    }
}

/// The freeze watchdog's verdict from the seconds since the page last answered.
#[derive(Debug, PartialEq, Eq)]
pub enum Hang {
    Fine,
    /// Stuck long enough to report (once a hang).
    Report,
    /// Stuck for good: load the page again.
    Reload,
}

pub fn hang_step(stuck_s: u64, reported: bool, reloaded: bool) -> Hang {
    if stuck_s >= FREEZE_RELOAD_S && !reloaded {
        Hang::Reload
    } else if stuck_s >= FREEZE_REPORT_S && !reported {
        Hang::Report
    } else {
        Hang::Fine
    }
}

/// The oldest ask still unanswered: `waiting` (an earlier one) unless answered since, else `asked` unless answered
/// since. Asks are answered in order, so an answer at `done` answers every ask made before it.
pub fn oldest_unanswered(waiting: Option<u64>, asked: Option<u64>, done: u64) -> Option<u64> {
    waiting.filter(|&t| done < t).or(asked.filter(|&t| done < t))
}

#[cfg(windows)]
pub fn attach(window: &tauri::WebviewWindow) {
    use tauri::Manager;
    let app = window.app_handle().clone();
    let _ = window.with_webview(move |wv| {
        // SAFETY: WebView2 COM calls on the thread that owns the controller.
        unsafe { install(wv.controller(), app) }.unwrap_or_else(|e| native_error("error", "app: the page's crash watch is not available", &e.to_string()));
    });
    watch_shutdown(window);
    watchdog(window.clone());
}

#[cfg(not(windows))]
pub fn attach(_window: &tauri::WebviewWindow) {}

#[cfg(windows)]
unsafe fn install(controller: webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller, app: tauri::AppHandle) -> windows_core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2ProcessFailedEventArgs2, COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_REASON};
    use webview2_com::ProcessFailedEventHandler;
    use windows_core::Interface;

    let webview = controller.CoreWebView2()?;
    let reloads = std::sync::Arc::new(Reloads::default());
    let mut token = 0i64;
    webview.add_ProcessFailed(
        &ProcessFailedEventHandler::create(Box::new(move |sender, args| {
            let (Some(sender), Some(args)) = (sender, args) else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            args.ProcessFailedKind(&mut kind)?;
            let (mut reason, mut code) = (COREWEBVIEW2_PROCESS_FAILED_REASON::default(), 0i32);
            if let Ok(a2) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
                let _ = a2.Reason(&mut reason);
                let _ = a2.ExitCode(&mut code);
            }
            let why = why_ended(reason.0, code);
            let exit = exit_text(code);
            heat3d_viewport::note(&format!("webview: process failed (kind {}, {why}, {exit})", kind.0));
            match failed_kind(kind.0) {
                Failed::Renderer => {
                    // Unresponsive is the watchdog's to judge (it waits longer); an end is reported and the page loaded again.
                    if reason.0 == 1 {
                        return Ok(());
                    }
                    save(report("crash", &format!("the page's renderer process ended ({why})"), "renderer-exited", &format!("{why}, {exit}"), vec![]));
                    if reloads.allow(std::time::Instant::now()) {
                        let _ = sender.Reload();
                    } else {
                        heat3d_viewport::note("webview: the page ended again and again; not loaded again by itself");
                    }
                }
                Failed::Browser => {
                    save(report("crash", &format!("the WebView's process ended ({why})"), "browser-exited", &format!("{why}, {exit}"), vec![]));
                    end_run();
                    app.restart();
                }
                Failed::Gpu => {
                    save(report("gpu", &format!("the WebView's GPU process ended ({why})"), "gpu-process-exited", &format!("{why}, {exit}"), vec![]));
                }
                Failed::Other => {}
            }
            Ok(())
        })),
        &mut token,
    )?;
    Ok(())
}

/// Asks the page every few seconds to answer (a one-line script): a page stuck for
/// `FREEZE_REPORT_S` is reported, for `FREEZE_RELOAD_S` loaded again. A window thread that does
/// not even run the asking is reported too (it cannot be loaded again from here).
#[cfg(windows)]
fn watchdog(window: tauri::WebviewWindow) {
    use std::sync::Arc;
    // When the window's thread last ran an ask, when it last asked the page, and when the page last answered.
    let ran = Arc::new(AtomicU64::new(0));
    let page_asked = Arc::new(AtomicU64::new(0));
    let answered = Arc::new(AtomicU64::new(0));
    let _ = std::thread::Builder::new().name("3dheat-page-watch".into()).spawn(move || {
        let (mut reported, mut reloaded, mut ui_reported) = (false, false, false);
        // The oldest ask the window's thread has not run yet, and the oldest the page has not answered.
        let (mut ui_waiting, mut page_waiting): (Option<u64>, Option<u64>) = (None, None);
        loop {
            std::thread::sleep(Duration::from_secs(3));
            let now = now_ms();
            ui_waiting = oldest_unanswered(ui_waiting, None, ran.load(Ordering::Relaxed));
            page_waiting = oldest_unanswered(page_waiting, Some(page_asked.load(Ordering::Relaxed)).filter(|&t| t > 0), answered.load(Ordering::Relaxed));
            let ui_stuck = ui_waiting.map_or(0, |t| now.saturating_sub(t) / 1000);
            let stuck = page_waiting.map_or(0, |t| now.saturating_sub(t) / 1000);
            if ui_stuck >= FREEZE_REPORT_S && !ui_reported {
                ui_reported = true;
                save(report("freeze", &format!("the app's window thread did not run for {ui_stuck} s"), "window-thread-stuck", "the window's thread is stuck", vec![]));
            } else if ui_stuck == 0 {
                ui_reported = false;
            }
            // While the window's thread is stuck the page cannot be asked: its silence says nothing.
            if ui_stuck < 3 {
                match hang_step(stuck, reported, reloaded) {
                    Hang::Report => {
                        reported = true;
                        heat3d_viewport::note(&format!("webview: the page did not answer for {stuck} s"));
                        save(report("freeze", &format!("the page did not answer for {stuck} s"), "page-unresponsive", "the page's main thread is stuck", vec![]));
                    }
                    Hang::Reload => {
                        reloaded = true;
                        heat3d_viewport::note(&format!("webview: the page stayed stuck for {stuck} s; loaded again"));
                        let _ = window.with_webview(|wv| unsafe {
                            if let Ok(w) = wv.controller().CoreWebView2() {
                                let _ = w.Reload();
                            }
                        });
                        // Counted from the reload: the new page gets its time to come up.
                        page_waiting = None;
                        page_asked.store(0, Ordering::Relaxed);
                    }
                    Hang::Fine => {
                        if stuck < 3 {
                            reported = false;
                            reloaded = false;
                        }
                    }
                }
            }
            // Ask again: the window's thread runs the ask, which asks the page.
            let (r, pa, a) = (ran.clone(), page_asked.clone(), answered.clone());
            let asked = window.with_webview(move |wv| {
                let t = now_ms();
                r.store(t, Ordering::Relaxed);
                // SAFETY: on the thread that owns the controller (`with_webview`).
                unsafe {
                    if let Ok(w) = wv.controller().CoreWebView2() {
                        let a2 = a.clone();
                        let done = webview2_com::ExecuteScriptCompletedHandler::create(Box::new(move |_, _| {
                            a2.store(now_ms(), Ordering::Relaxed);
                            Ok(())
                        }));
                        pa.store(t, Ordering::Relaxed);
                        let _ = w.ExecuteScript(windows_core::w!("1"), &done);
                    }
                }
            });
            if asked.is_err() {
                // The window is gone.
                return;
            }
            ui_waiting = oldest_unanswered(ui_waiting, Some(now_ms()), ran.load(Ordering::Relaxed));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    // FB12-R3: what the app writes, and where.
    #[test]
    fn dates_versions_and_frames() {
        assert_eq!(iso(0), "1970-01-01T00:00:00Z");
        assert_eq!(iso(1_796_860_800), "2026-12-10T00:00:00Z");
        assert_eq!(iso(951_782_400 + 3661), "2000-02-29T01:01:01Z");
        assert_eq!(commit_of("\u{feff}main 49f190fe, built 2026-12-07 14:05").as_deref(), Some("49f190fe"));
        assert_eq!(commit_of("local build").as_deref(), None);
        let bt = "   0: std::backtrace::Backtrace::force_capture\n   1: std::panicking::begin_panic_handler\n   2: heat3d_viewport::viewport::run\n             at src\\viewport.rs:900\n   3: std::rt::lang_start\n";
        assert_eq!(frames_of(bt), vec!["heat3d_viewport::viewport::run".to_string()]);
    }

    #[test]
    fn reports_are_kept_listed_and_marked() {
        let d = std::env::temp_dir().join(format!("heat3d-crash-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let id = save_in(&d, json!({ "schema": 1, "kind": "crash", "appVersion": "0.2.0" })).unwrap();
        let all = list_in(&d);
        assert_eq!(all.len(), 1);
        assert_eq!(all[0]["seen"], json!(false));
        assert!(update_in(&d, &id, Some(true), Some(12), true));
        let all = list_in(&d);
        assert_eq!((all[0]["seen"].clone(), all[0]["issue"].clone(), all[0]["attempts"].clone()), (json!(true), json!(12), json!(1)));
        assert!(!update_in(&d, "../evil", Some(true), None, false));
        for _ in 0..(KEEP + 5) {
            save_in(&d, json!({ "kind": "error" }));
        }
        assert_eq!(list_in(&d).len(), KEEP);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_run_that_did_not_close_is_found_once() {
        let d = std::env::temp_dir().join(format!("heat3d-crash-marker-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        // A run long gone (no process holds its marker), one that reported itself, and this one (held).
        std::fs::write(marker_path(&d, 999_999_001), b"").unwrap();
        std::fs::write(marker_path(&d, 999_999_002), b"").unwrap();
        std::fs::write(marker_path(&d, 999_999_002).with_extension("reported"), b"").unwrap();
        let _mine = open_exclusive(&marker_path(&d, std::process::id())).unwrap();
        let gone = stale_markers(&d);
        assert_eq!(gone, vec![Value::Null]);
        assert!(stale_markers(&d).is_empty());
        assert!(marker_path(&d, std::process::id()).exists());
        drop(_mine);
        let _ = std::fs::remove_dir_all(&d);
    }

    // 2026-12-30: 38 "ended without closing" reports, none with a word about the run that ended, most of them probes'.
    #[test]
    fn a_run_that_ended_is_reported_with_what_it_last_said_and_a_test_run_is_not() {
        let last = json!({ "version": "0.3.0+abcdef12", "test": false, "started": 1_796_860_800_000u64, "alive": 1_796_860_934_000u64, "freeMB": 900, "log": ["1 viewport: pipelines made", "2 webview: gone"] });
        let r = ended_report(&last).unwrap();
        assert_eq!(r["appVersion"], json!("0.3.0+abcdef12"));
        assert_eq!(r["uptimeS"], json!(134));
        assert_eq!(r["log"], json!("1 viewport: pipelines made\n2 webview: gone"));
        let said = r["exception"]["message"].as_str().unwrap();
        assert!(said.contains("ran 134 s, last alive 2026-12-10T00:02:14Z") && said.contains("900 MB"), "{said}");
        // An earlier version's empty marker still counts; a test run's does not.
        assert_eq!(ended_report(&Value::Null).unwrap()["exception"]["message"], json!("the last run did not close normally"));
        assert!(ended_report(&json!({ "test": true, "started": 1, "alive": 2 })).is_none());
    }

    #[test]
    fn test_runs_are_told_by_what_only_they_have() {
        let env = |k: &'static str, v: &'static str| move |q: &str| (q == k).then(|| v.to_owned());
        let user = std::env::temp_dir().join(format!("heat3d-user-app-{}", std::process::id()));
        let built = std::env::temp_dir().join(format!("heat3d-built-app-{}", std::process::id()));
        std::fs::create_dir_all(&user).unwrap();
        for d in ["deps", ".fingerprint"] {
            std::fs::create_dir_all(built.join(d)).unwrap();
        }
        // A user's: nothing set, or something of their own.
        assert!(!test_run_of(|_| None, Some(&user)));
        assert!(!test_run_of(env("HEAT3D_LEVELS", "D:/maps"), Some(&user)));
        assert!(!test_run_of(env("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "--disable-gpu"), Some(&user)));
        assert!(!test_run_of(env("HEAT3D_NO_REPORTS", "0"), Some(&user)));
        // Ours.
        assert!(test_run_of(env("HEAT3D_NO_REPORTS", "1"), Some(&user)));
        assert!(test_run_of(env("HEAT3D_HIDDEN_WINDOW", "1"), Some(&user)));
        assert!(test_run_of(env("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "--remote-debugging-port=9333"), Some(&user)));
        assert!(test_run_of(|_| None, Some(&built)));
        assert!(!test_run_of(env("HEAT3D_SEND_REPORTS", "1"), Some(&built)));
        // Kept, but as not to be sent.
        let id = keep_in(&user, json!({ "kind": "error" }), true).unwrap();
        assert_eq!(list_in(&user)[0]["issue"], json!(0), "{id}");
        for d in [user, built] {
            let _ = std::fs::remove_dir_all(d);
        }
    }

    #[test]
    fn exit_codes_have_words_and_memory_is_named() {
        assert_eq!(exit_text(-536_870_904), "exit code -536870904, out of memory");
        assert_eq!(exit_text(-1_073_741_819), "exit code -1073741819, access violation");
        assert_eq!(exit_text(7), "exit code 7");
        // WebView2 said only "unexpected" (reason 0) of a browser process that had run out of memory.
        assert_eq!(why_ended(0, -536_870_904), "out of memory");
        assert_eq!(why_ended(3, -1_073_741_819), "crashed");
    }

    #[test]
    fn a_folder_still_in_use_is_waited_for_and_other_errors_are_not() {
        let mut n = 0;
        let r: Result<u32, String> = while_busy(|| { n += 1; if n < 4 { Err("WebView2 error: WindowsError(Error { code: HRESULT(0x800700AA) })".into()) } else { Ok(n) } }, 10, Duration::ZERO);
        assert_eq!(r, Ok(4));
        let mut n = 0;
        assert!(while_busy(|| -> Result<(), &str> { n += 1; Err("HRESULT(0x800700AA)") }, 3, Duration::ZERO).is_err());
        assert_eq!(n, 3);
        let mut n = 0;
        assert!(while_busy(|| -> Result<(), &str> { n += 1; Err("no WebView2 on this machine") }, 3, Duration::ZERO).is_err());
        assert_eq!(n, 1);
    }

    // FB12-R stability: native errors that are not panics are reports, scrubbed, once a run.
    #[test]
    fn scrub_takes_out_paths_addresses_and_tokens() {
        let cases = [
            (r"failed to open C:\Users\someone\Documents\maps\level.glb: denied", "failed to open <path>: denied"),
            (r#"{"path":"D:\\data\\match 1.parquet"}"#, r#"{"path":"<path>"}"#),
            ("read /home/someone/maps/a.glb failed", "read <path> failed"),
            (r"\\nas\share\x.parquet gone", "<path> gone"),
            // A match's name often names people: nothing of it stays, wherever a space stands.
            (r"failed to open C:\Users\Jane Doe\My Replays\Jane vs Max final.dem: denied", "failed to open <path>: denied"),
            (r"\\nas\share\Jane Doe\clan war.dem gone", "<path> gone"),
            ("read /home/jane/My Docs/clan war of jane.dem failed", "read <path> failed"),
            (r"started C:\Program Files\tool\a.exe and went on. Then 3 more", "started <path> and went on. Then 3 more"),
            ("at /home/jane/x y/a.rs:12 in src/main.rs", "at <path>:12 in src/main.rs"),
            ("GET https://relay.example.com:8443/v1/report?id=7&k=1 refused", "GET <origin>/v1/report refused"),
            ("peer 203.0.113.9:443 and [fe80::1:2:3]:9 and 2001:db8:0:0:1:2:3:4", "peer <ip> and <ip> and <ip>"),
            ("mail someone@example.org now", "mail <email> now"),
            ("token=abcdef123456 next", "token=<redacted> next"),
            (r#"{"accessToken":"abc.def","n":1}"#, r#"{"accessToken":"<redacted>","n":1}"#),
            ("access_token=abcdef next", "access_token=<redacted> next"),
            ("Bearer abcdefghijklmnopqrstuvwxyz", "Bearer <redacted>"),
            ("fingerprint 0123456789abcdef0123456789abcdef01 seen", "fingerprint <hex> seen"),
            ("blob QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWZnaGlq== end", "blob <redacted> end"),
        ];
        for (input, want) in cases {
            assert_eq!(scrub(input), want, "{input}");
        }
        // Technical words stay: a frame, a source line, a size.
        let tech = "heat3d_viewport::viewport::run at crates/viewport/src/viewport.rs:900: buffer of 268435456 bytes";
        assert_eq!(scrub(tech), tech);
    }

    #[test]
    fn the_same_error_is_one_report_and_a_run_makes_at_most_per_run() {
        let d = std::env::temp_dir().join(format!("heat3d-crash-errors-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let mut limit = RunLimit::default();
        // The same failure each frame, with other numbers: one report.
        for i in 0..50 {
            let id = save_error_in(&d, &mut limit, "error", "viewport: a chunk did not upload", &format!("chunk {i}: buffer of {} bytes", i * 1000));
            assert_eq!(id.is_some(), i == 0);
        }
        // Another kind of the same words is another problem; past PER_RUN nothing more.
        assert!(save_error_in(&d, &mut limit, "gpu", "viewport: a chunk did not upload", "chunk 1").is_some());
        for i in 0..(PER_RUN * 2) {
            save_error_in(&d, &mut limit, "error", &format!("context {}", (b'a' + (i % 26) as u8) as char), &format!("e{}", "x".repeat(i)));
        }
        let all = list_in(&d);
        assert_eq!(all.len(), PER_RUN);
        // Written scrubbed, of the relay's schema.
        let first = all.iter().find(|r| r["report"]["context"] == json!("viewport: a chunk did not upload") && r["report"]["kind"] == json!("error")).unwrap();
        assert_eq!(first["report"]["exception"]["type"], json!("NativeError"));
        assert_eq!(first["report"]["severity"], json!("error"));
        let id = save_error_in(&d, &mut RunLimit::default(), "memory", "viewport: no room", r"C:\Users\someone\x.bin at 10.0.0.2").unwrap();
        let text = std::fs::read_to_string(d.join(format!("{id}.json"))).unwrap();
        assert!(!text.contains("someone") && !text.contains("10.0.0.2"), "{text}");
        assert!(text.contains("OutOfMemory"));
        let _ = std::fs::remove_dir_all(&d);
    }

    // FB12-R2: the grey window - a renderer that ended was never loaded again.
    #[test]
    fn a_dead_page_is_loaded_again_but_not_in_a_loop() {
        assert_eq!(failed_kind(1), Failed::Renderer);
        assert_eq!(failed_kind(3), Failed::Renderer);
        assert_eq!(failed_kind(0), Failed::Browser);
        assert_eq!(failed_kind(6), Failed::Gpu);
        assert_eq!(reason_text(5), "out of memory");
        let r = Reloads::default();
        let t = std::time::Instant::now();
        for i in 0..MAX_RELOADS {
            assert!(r.allow(t + Duration::from_secs(i as u64)));
        }
        assert!(!r.allow(t + Duration::from_secs(30)));
        assert!(r.allow(t + RELOAD_WINDOW + Duration::from_secs(10)));
    }

    // FB12-R1: a stuck page is reported, then loaded again; a short hitch is not.
    #[test]
    fn the_freeze_watchdog() {
        assert_eq!(hang_step(5, false, false), Hang::Fine);
        assert_eq!(hang_step(FREEZE_REPORT_S, false, false), Hang::Report);
        assert_eq!(hang_step(FREEZE_REPORT_S + 3, true, false), Hang::Fine);
        assert_eq!(hang_step(FREEZE_RELOAD_S, true, false), Hang::Reload);
        assert_eq!(hang_step(FREEZE_RELOAD_S + 30, true, true), Hang::Fine);
    }

    // FB12-R1: the watchdog times a hang from the oldest unanswered ask, not from the last answer: it asks every 3 s,
    // so "since the last ask ran" was always about 3 s and a stuck page was never judged.
    #[test]
    fn hangs_are_timed_from_the_oldest_unanswered_ask() {
        // Asked at 1000, answered at 1005: nothing waits.
        assert_eq!(oldest_unanswered(None, Some(1000), 1005), None);
        // Asked at 1000, no answer: it waits; asked again at 4000, still the one from 1000.
        let w = oldest_unanswered(None, Some(1000), 900);
        assert_eq!(w, Some(1000));
        assert_eq!(oldest_unanswered(w, Some(4000), 900), Some(1000));
        // An answer at 4100 answers both.
        assert_eq!(oldest_unanswered(Some(1000), Some(4000), 4100), None);
        // A page held 20 s with asks every 3 s: stuck 20 s, reported.
        let mut w = None;
        for t in (0..=20_000u64).step_by(3000) {
            w = oldest_unanswered(w, Some(10_000 + t), 9_000);
        }
        assert_eq!(hang_step((30_000 - w.unwrap()) / 1000, false, false), Hang::Report);
    }
}

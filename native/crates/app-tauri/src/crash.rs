//! Crash, error and freeze reports (FB12-R3), kept on this machine and sent by the page.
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
//!   open and removes when it closes: found on the next start, it is reported then.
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

/// A report of the relay's schema (`src/crash/report.ts`), written by the app itself.
pub fn report(kind: &str, context: &str, ex_type: &str, message: &str, frames: Vec<String>) -> Value {
    let notes = heat3d_viewport::recent_notes();
    let log: String = notes.iter().rev().take(80).rev().cloned().collect::<Vec<_>>().join("\n");
    // How bad, as the relay labels it: the app or its page ended, something failed, or only said.
    let severity = match kind {
        "crash" => "fatal",
        "gpu" => "warning",
        _ => "error",
    };
    json!({
        "schema": 1,
        "kind": kind,
        "severity": severity,
        "appVersion": app_version(),
        "platform": "app",
        "os": os(),
        "created": iso(now_ms() / 1000),
        "context": cut(context, 300),
        "exception": {
            "type": cut(ex_type, 200),
            "message": cut(message, 2000),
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

static SEQ: AtomicU64 = AtomicU64::new(0);

/// Keeps a report; its id. Never fails loudly: a report that cannot be written is only said.
pub fn save(report: Value) -> Option<String> {
    save_in(&dir(), report)
}

pub fn save_in(dir: &Path, report: Value) -> Option<String> {
    std::fs::create_dir_all(dir).ok()?;
    let kind: String = report.get("kind").and_then(Value::as_str).unwrap_or("error").chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(20).collect();
    let id = format!("{}-{}-{}-{kind}", now_ms(), std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed));
    let entry = json!({ "id": id, "savedAt": now_ms(), "seen": false, "issue": null, "attempts": 0, "report": report });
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

/// The reports kept, newest first (`{ id, savedAt, seen, issue, attempts, report }`).
#[tauri::command]
pub fn crash_list() -> Vec<Value> {
    list_in(&dir())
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
#[tauri::command]
pub fn crash_folder() {
    let d = dir();
    let _ = std::fs::create_dir_all(&d);
    #[cfg(windows)]
    let _ = std::process::Command::new("explorer").arg(&d).spawn();
    #[cfg(target_os = "linux")]
    let _ = std::process::Command::new("xdg-open").arg(&d).spawn();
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
        let bt = std::backtrace::Backtrace::force_capture().to_string();
        let frames = frames_of(&bt);
        let mut frames_all = vec![at];
        frames_all.extend(frames);
        save(report("crash", &format!("a panic in the thread {thread}"), "panic", &message, frames_all));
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
    for _ended in stale_markers(&d) {
        save(report(
            "crash",
            "3DHeat ended without closing (it was stopped, or Windows ended it after a crash)",
            "unexpected-exit",
            "the last run did not close normally",
            vec![],
        ));
    }
    let path = marker_path(&d, std::process::id());
    if let Ok(f) = open_exclusive(&path) {
        *MARKER.lock().unwrap() = Some((f, path));
    }
}

/// Closed normally: the marker goes.
pub fn end_run() {
    if let Some((f, p)) = MARKER.lock().ok().and_then(|mut m| m.take()) {
        drop(f);
        let _ = std::fs::remove_file(&p);
        let _ = std::fs::remove_file(p.with_extension("reported"));
    }
}

/// Markers of runs that are gone (removed here); those already reported are only removed.
pub fn stale_markers(dir: &Path) -> Vec<PathBuf> {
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
        if std::fs::remove_file(&p).is_ok() && !reported {
            out.push(p.clone());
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
        unsafe { install(wv.controller(), app) }.unwrap_or_else(|e| eprintln!("crash watch not available: {e}"));
    });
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
            let why = reason_text(reason.0);
            heat3d_viewport::note(&format!("webview: process failed (kind {}, {why}, exit code {code})", kind.0));
            match failed_kind(kind.0) {
                Failed::Renderer => {
                    // Unresponsive is the watchdog's to judge (it waits longer); an end is reported and the page loaded again.
                    if reason.0 == 1 {
                        return Ok(());
                    }
                    save(report("crash", &format!("the page's renderer process ended ({why})"), "renderer-exited", &format!("{why}, exit code {code}"), vec![]));
                    if reloads.allow(std::time::Instant::now()) {
                        let _ = sender.Reload();
                    } else {
                        heat3d_viewport::note("webview: the page ended again and again; not loaded again by itself");
                    }
                }
                Failed::Browser => {
                    save(report("crash", &format!("the WebView's process ended ({why})"), "browser-exited", &format!("{why}, exit code {code}"), vec![]));
                    end_run();
                    app.restart();
                }
                Failed::Gpu => {
                    save(report("gpu", &format!("the WebView's GPU process ended ({why})"), "gpu-process-exited", &format!("{why}, exit code {code}"), vec![]));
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
        assert_eq!(gone, vec![marker_path(&d, 999_999_001)]);
        assert!(stale_markers(&d).is_empty());
        assert!(marker_path(&d, std::process::id()).exists());
        drop(_mine);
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

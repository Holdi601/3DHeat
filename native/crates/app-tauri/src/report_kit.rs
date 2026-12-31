//! What "Reports" in the page (`src/reports/`) needs from this machine: the logs and settings for a report's ZIP, the
//! ZIPs waiting to be sent, and a way to make a ZIP when the page never came up. docs/crash-reports.md.
//!
//! Nothing is sent from here. Every text handed out is scrubbed (`crash::scrub`, and the user's and the computer's names);
//! the page takes out the names of the loaded data too and shows the user the list before anything goes. Settings: only
//! switches, numbers and plain words; an address, a name or a key is "(set)". What a web page's crash left in memory
//! (`report_dumps`) cannot be scrubbed: the page offers it unticked and says so.

use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde::Serialize;
use serde_json::{json, Value};

use crate::crash;

/// Of a log at most its last part, and of all logs together.
const LOG_BYTES: u64 = 2 << 20;
const LOGS_BYTES: usize = 8 << 20;
const DAYS: u64 = 7;
/// ZIPs waiting to be sent: all of them together (the relay takes 2 GB in one).
const OUTBOX_BYTES: u64 = 4 << 30;
/// A piece the page hands over or reads.
const PIECE: usize = 16 << 20;

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Part {
    /// In the ZIP.
    pub path: String,
    /// What the page's list calls it: `versions`, `logs`, `settings`, `system`, `windows`.
    pub group: &'static str,
    pub text: String,
}

fn part(path: &str, group: &'static str, text: String) -> Part {
    Part { path: path.into(), group, text }
}

/// The user's and the computer's names, as they may stand in a log.
pub fn own_names() -> Vec<String> {
    let mut v: Vec<String> = ["USERNAME", "USER", "COMPUTERNAME", "HOSTNAME", "USERDOMAIN"].iter().filter_map(|k| std::env::var(k).ok()).collect();
    if let Ok(h) = std::fs::read_to_string("/etc/hostname") {
        v.push(h.trim().to_owned());
    }
    v.retain(|n| n.chars().count() >= 3 && !["user", "users", "admin", "administrator", "root", "localhost", "workgroup", "desktop"].contains(&n.to_lowercase().as_str()));
    v.sort();
    v.dedup();
    v
}

/// `crash::scrub`, and `names` as whole words, whatever their case.
pub fn clean(text: &str, names: &[String]) -> String {
    let mut out = text.to_owned();
    // A user's folder with a space in its name, last in a path: the rules cannot tell where that path ends.
    for n in names.iter().filter(|n| n.contains(' ')) {
        if let Ok(re) = regex::Regex::new(&format!(r"(?i)([\\/]){}", regex::escape(n))) {
            out = re.replace_all(&out, "${1}me").into_owned();
        }
    }
    out = crash::scrub(&out);
    for n in names {
        if let Ok(re) = regex::Regex::new(&format!(r"(?i)(^|[^\p{{L}}\p{{N}}]){}($|[^\p{{L}}\p{{N}}])", regex::escape(n))) {
            // Twice: of two names side by side the first match takes the space between them.
            out = re.replace_all(&out, "$1<me>$2").into_owned();
            out = re.replace_all(&out, "$1<me>$2").into_owned();
        }
    }
    out
}

/// Settings as a report may show them: switches, numbers and plain lower-case words stay, everything else is "(set)".
pub fn plain_settings(v: &Value) -> Value {
    match v {
        Value::Object(m) => Value::Object(
            m.iter()
                .filter(|(k, _)| k.len() <= 40 && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'))
                .map(|(k, v)| {
                    let l = k.to_lowercase();
                    let secret = ["token", "secret", "password", "key", "url", "host", "name", "path", "dir"].iter().any(|s| l.contains(s));
                    (k.clone(), if secret && !v.is_boolean() && !v.is_null() { json!("(set)") } else { plain_settings(v) })
                })
                .collect(),
        ),
        Value::Array(a) => json!(format!("({} entries)", a.len())),
        Value::String(s) if s.is_empty() || (s.len() <= 20 && s.chars().all(|c| c.is_ascii_lowercase() || c == '-')) => v.clone(),
        Value::String(_) => json!("(set)"),
        _ => v.clone(),
    }
}

/// The last `max` bytes of a text file, from the start of a line.
pub fn tail_of(p: &Path, max: u64) -> Option<String> {
    let mut f = std::fs::File::open(p).ok()?;
    let len = f.metadata().ok()?.len();
    let from = len.saturating_sub(max);
    f.seek(SeekFrom::Start(from)).ok()?;
    let mut b = Vec::new();
    f.take(max).read_to_end(&mut b).ok()?;
    let t = String::from_utf8_lossy(&b).into_owned();
    Some(if from == 0 { t } else { format!("(the last {} KB)\n{}", max >> 10, t.split_once('\n').map_or("", |x| x.1)) })
}

fn recent(p: &Path, now: SystemTime) -> Option<SystemTime> {
    let t = std::fs::metadata(p).ok().filter(|m| m.is_file())?.modified().ok()?;
    (now.duration_since(t).unwrap_or_default() < Duration::from_secs(DAYS * 86_400)).then_some(t)
}

/// Everything of `data` (the app's data folder) and `config` (its settings) a report may hold, scrubbed.
pub fn parts_in(data: &Path, config: Option<&Path>, names: &[String], now: SystemTime) -> Vec<Part> {
    let mut out = Vec::new();
    // Versions: of the app, and of every extractor and converter installed.
    let mut tools = serde_json::Map::new();
    for e in std::fs::read_dir(data.join("extractors")).into_iter().flatten().flatten() {
        let id = e.file_name().to_string_lossy().into_owned();
        if let Ok(v) = std::fs::read_to_string(e.path().join("current")) {
            tools.insert(id, json!(v.trim().chars().take(40).collect::<String>()));
        }
    }
    let versions = json!({ "app": crash::app_version(), "os": std::env::consts::OS, "arch": std::env::consts::ARCH, "tools": tools });
    out.push(part("versions.json", "versions", serde_json::to_string_pretty(&versions).unwrap_or_default()));
    // Logs, newest first, while there is room.
    let mut logs: Vec<(SystemTime, PathBuf)> = std::fs::read_dir(data.join("logs"))
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .chain([data.join("Watcher").join("watcher.log")])
        .filter(|p| p.extension().is_some_and(|x| x == "log"))
        .filter_map(|p| Some((recent(&p, now)?, p)))
        .collect();
    logs.sort_by(|a, b| b.cmp(a));
    let mut room = LOGS_BYTES;
    let mut push_log = |name: String, text: String| {
        let text = clean(&text, names);
        if !text.trim().is_empty() && text.len() <= room {
            room -= text.len();
            out.push(part(&format!("logs/{name}"), "logs", text));
        }
    };
    for (_, p) in logs {
        let name: String = p.file_name().unwrap_or_default().to_string_lossy().chars().filter(|c| c.is_ascii_alphanumeric() || "-_.".contains(*c)).collect();
        if let Some(t) = tail_of(&p, LOG_BYTES) {
            push_log(name, t);
        }
    }
    if let Some(t) = heat3d_library::jobs::recent_logs(&data.join("library").join("library.sqlite"), 30).filter(|t| !t.is_empty()) {
        push_log("converters.txt".into(), t);
    }
    for (name, p) in [("extractors", Some(data.join("extractors").join("manager.json"))), ("hosting", config.map(|c| c.join("hosting.json"))), ("update", config.map(|c| c.join("update.json")))] {
        let Some(v) = p.and_then(|p| std::fs::read(p).ok()).and_then(|b| serde_json::from_slice::<Value>(&b).ok()) else { continue };
        out.push(part(&format!("settings/{name}.json"), "settings", serde_json::to_string_pretty(&plain_settings(&v)).unwrap_or_default()));
    }
    out
}

/// The system check, in a process of its own: a graphics driver that breaks takes only that with it.
pub fn system_part() -> Option<Part> {
    let exe = std::env::current_exe().ok()?;
    let to = std::env::temp_dir().join(format!("3dheat-system-{}.json", std::process::id()));
    let mut c = std::process::Command::new(exe);
    c.args(["--check-requirements", "--json", "--report"]).arg(&to).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut c, 0x0800_0000);
    let mut child = c.spawn().ok()?;
    let until = std::time::Instant::now() + Duration::from_secs(20);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if std::time::Instant::now() < until => std::thread::sleep(Duration::from_millis(100)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break;
            }
        }
    }
    let text = std::fs::read_to_string(&to).ok();
    let _ = std::fs::remove_file(&to);
    Some(part("system.json", "system", text.unwrap_or_else(|| "{\"error\":\"the system check did not come back\"}".into())))
}

fn config_dir<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<PathBuf> {
    tauri::Manager::path(app).app_config_dir().ok()
}

async fn off<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())
}

/// `{ parts, names }`; `names`: this user's and computer's, which the page takes out of its own texts.
#[tauri::command]
pub async fn report_parts(app: tauri::AppHandle) -> Result<Value, String> {
    let config = config_dir(&app);
    off(move || {
        let names = own_names();
        let mut parts = parts_in(&heat3d_library::data_dir(), config.as_deref(), &names, SystemTime::now());
        parts.extend(system_part());
        parts.extend(crate::wincrash::recent().map(|t| part("windows-errors.json", "windows", t)));
        json!({ "parts": parts, "names": names })
    })
    .await
}

// ------------------------------------------------------------------ the page's crash dumps

/// The newest dumps the web engine left, at most two of the last week.
fn dumps(app: &tauri::AppHandle) -> Vec<(PathBuf, u64)> {
    let Ok(base) = tauri::Manager::path(app).app_local_data_dir() else { return vec![] };
    dumps_in(&base.join("EBWebView").join("Crashpad").join("reports"), SystemTime::now())
}

pub fn dumps_in(dir: &Path, now: SystemTime) -> Vec<(PathBuf, u64)> {
    let mut v: Vec<(SystemTime, PathBuf, u64)> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "dmp"))
        .filter_map(|p| Some((recent(&p, now)?, p.clone(), std::fs::metadata(&p).ok()?.len())))
        .collect();
    v.sort_by(|a, b| b.cmp(a));
    v.into_iter().take(2).map(|(_, p, n)| (p, n)).collect()
}

/// The dumps' sizes, newest first.
#[tauri::command]
pub async fn report_dumps(app: tauri::AppHandle) -> Result<Vec<u64>, String> {
    off(move || dumps(&app).into_iter().map(|d| d.1).collect()).await
}

#[tauri::command]
pub async fn report_dump(app: tauri::AppHandle, index: usize) -> Result<tauri::ipc::Response, String> {
    off(move || {
        let d = dumps(&app);
        let (p, n) = d.get(index).ok_or("no such dump")?;
        if *n > 200 << 20 {
            return Err("too large".to_string());
        }
        std::fs::read(p).map_err(|e| e.to_string())
    })
    .await?
    .map(tauri::ipc::Response::new)
}

// ------------------------------------------------------------------ the user's reports and the ZIPs waiting

fn store() -> PathBuf {
    heat3d_library::data_dir().join("reports")
}

/// Written whole or not at all: a restart in between leaves the old one.
fn write_whole(p: &Path, b: &[u8]) -> std::io::Result<()> {
    std::fs::create_dir_all(p.parent().unwrap_or(Path::new(".")))?;
    let new = p.with_extension("new");
    let mut f = std::fs::File::create(&new)?;
    f.write_all(b)?;
    f.sync_all()?;
    drop(f);
    std::fs::rename(new, p)
}

fn store_file(name: &str) -> Result<PathBuf, String> {
    match name {
        // The page's list of its reports (`src/reports/store.ts`), and the secret that proves they are this PC's.
        "mine" | "reporter" => Ok(store().join(format!("{name}.json"))),
        _ => Err("no such file".into()),
    }
}

#[tauri::command]
pub async fn reports_read(name: String) -> Result<Option<String>, String> {
    let p = store_file(&name)?;
    off(move || match std::fs::read_to_string(&p) {
        Ok(t) => Ok(Some(t)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    })
    .await?
}

#[tauri::command]
pub async fn reports_write(name: String, text: String) -> Result<(), String> {
    let p = store_file(&name)?;
    if text.len() > 8 << 20 {
        return Err("too large".into());
    }
    off(move || write_whole(&p, text.as_bytes()).map_err(|e| e.to_string())).await?
}

fn valid_id(id: &str) -> bool {
    (8..=40).contains(&id.len()) && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// A piece of a ZIP, at `at` (0 begins it anew).
pub fn zip_add(dir: &Path, id: &str, at: u64, bytes: &[u8]) -> Result<u64, String> {
    if !valid_id(id) || bytes.len() > PIECE {
        return Err("not a piece of a ZIP".into());
    }
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let p = dir.join(format!("{id}.zip"));
    let others: u64 = std::fs::read_dir(dir).into_iter().flatten().flatten().filter(|e| e.path() != p).filter_map(|e| Some(e.metadata().ok()?.len())).sum();
    if others + at + bytes.len() as u64 > OUTBOX_BYTES {
        return Err("too much is waiting to be sent".into());
    }
    let mut f = std::fs::OpenOptions::new().create(true).write(true).truncate(at == 0).open(&p).map_err(|e| e.to_string())?;
    if f.metadata().map_err(|e| e.to_string())?.len() < at {
        return Err("a piece is missing".into());
    }
    f.set_len(at).and_then(|_| f.seek(SeekFrom::Start(at))).and_then(|_| f.write_all(bytes)).map_err(|e| e.to_string())?;
    Ok(at + bytes.len() as u64)
}

pub fn zip_read(dir: &Path, id: &str, from: u64, len: usize) -> Result<Vec<u8>, String> {
    if !valid_id(id) || len > PIECE {
        return Err("no such ZIP".into());
    }
    let mut f = std::fs::File::open(dir.join(format!("{id}.zip"))).map_err(|e| e.to_string())?;
    f.seek(SeekFrom::Start(from)).map_err(|e| e.to_string())?;
    let mut b = Vec::with_capacity(len);
    f.take(len as u64).read_to_end(&mut b).map_err(|e| e.to_string())?;
    Ok(b)
}

/// Every ZIP but these goes: sent, or its report is deleted.
pub fn zip_keep(dir: &Path, ids: &[String]) {
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let p = e.path();
        let id = p.file_stem().unwrap_or_default().to_string_lossy().into_owned();
        if p.extension().is_some_and(|x| x == "zip") && !ids.contains(&id) {
            let _ = std::fs::remove_file(p);
        }
    }
}

/// Raw bytes; the headers `x-id` and `x-at` say whose and where.
#[tauri::command]
pub async fn reports_zip_add(request: tauri::ipc::Request<'_>) -> Result<u64, String> {
    let head = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).unwrap_or("").to_owned();
    let (id, at) = (head("x-id"), head("x-at").parse::<u64>().map_err(|_| "no place")?);
    let b = crate::viewport::raw_body(request.body()).into_owned();
    if b.is_empty() {
        return Err("no bytes".into());
    }
    off(move || zip_add(&store().join("zip"), &id, at, &b)).await?
}

#[tauri::command]
pub async fn reports_zip_read(id: String, from: u64, len: usize) -> Result<tauri::ipc::Response, String> {
    off(move || zip_read(&store().join("zip"), &id, from, len)).await?.map(tauri::ipc::Response::new)
}

#[tauri::command]
pub async fn reports_zip_keep(ids: Vec<String>) -> Result<(), String> {
    off(move || zip_keep(&store().join("zip"), &ids)).await
}

// ------------------------------------------------------------------ when the page never came up

/// The report's ZIP without the page: logs, versions, system, settings and the reports the app wrote itself.
pub fn rescue_zip(to: &Path, parts: &[Part], reports: &[Value]) -> Result<(), String> {
    let run = || -> zip::result::ZipResult<()> {
        let mut z = zip::ZipWriter::new(std::fs::File::create(to)?);
        let o = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        z.start_file("report.txt", o)?;
        z.write_all(format!("A problem report made without 3DHeat's window, {}, version {}.\n", crash::iso(SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs())), crash::app_version()).as_bytes())?;
        for p in parts {
            z.start_file(p.path.as_str(), o)?;
            z.write_all(p.text.as_bytes())?;
        }
        z.start_file("automatic-reports.json", o)?;
        z.write_all(&serde_json::to_vec_pretty(reports).unwrap_or_default())?;
        z.finish()?.sync_all()?;
        Ok(())
    };
    run().map_err(|e| e.to_string())
}

#[cfg(windows)]
fn german() -> bool {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetUserDefaultUILanguage() -> u16;
    }
    // SAFETY: no arguments. The low ten bits are the language, 7 is German.
    unsafe { GetUserDefaultUILanguage() & 0x3ff == 7 }
}

#[cfg(not(windows))]
fn german() -> bool {
    ["LC_ALL", "LC_MESSAGES", "LANG"].iter().find_map(|k| std::env::var(k).ok().filter(|v| !v.is_empty())).is_some_and(|v| v.starts_with("de"))
}

/// Asks, then saves the ZIP where the user says. `why`: the first sentence.
fn rescue(why: &str) {
    let de = german();
    let say = |en: &'static str, d: &'static str| if de { d } else { en };
    let title = say("3DHeat problem report", "3DHeat-Problembericht");
    let ask = format!(
        "{why}\n\n{}",
        say(
            "Save a problem report as a ZIP file?\n\nIt holds 3DHeat's logs, versions and settings and your computer's hardware. Folders, addresses and names are taken out. Nothing is sent now.",
            "Einen Problembericht als ZIP-Datei speichern?\n\nEr enthält die Protokolle, Versionen und Einstellungen von 3DHeat und die Hardware deines Computers. Ordner, Adressen und Namen sind entfernt. Es wird jetzt nichts gesendet.",
        )
    );
    if rfd::MessageDialog::new().set_title(title).set_description(ask).set_buttons(rfd::MessageButtons::YesNo).set_level(rfd::MessageLevel::Info).show() != rfd::MessageDialogResult::Yes {
        return;
    }
    let Some(to) = rfd::FileDialog::new().set_title(title).set_file_name("3dheat-report.zip").add_filter("ZIP", &["zip"]).save_file() else { return };
    let done = save_rescue(&to);
    let (level, text) = match done {
        Ok(()) => (
            rfd::MessageLevel::Info,
            say(
                "Saved. To send it: open 3DHeat here or in a browser on any computer, press Reports and add the saved ZIP.",
                "Gespeichert. Zum Senden: 3DHeat hier oder im Browser auf irgendeinem Computer öffnen, auf Berichte klicken und das gespeicherte ZIP hinzufügen.",
            )
            .to_string(),
        ),
        Err(e) => (rfd::MessageLevel::Error, format!("{} {e}", say("It could not be saved:", "Das Speichern ging nicht:"))),
    };
    let _ = rfd::MessageDialog::new().set_title(title).set_description(text).set_level(level).show();
}

fn save_rescue(to: &Path) -> Result<(), String> {
    let data = heat3d_library::data_dir();
    // The same folder tauri gives the app (`app_config_dir`), which is not running here.
    #[cfg(windows)]
    let config = std::env::var_os("APPDATA").map(|d| PathBuf::from(d).join("io.github.holdi601.heat3d"));
    #[cfg(not(windows))]
    let config = std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config"))).map(|d| d.join("io.github.holdi601.heat3d"));
    let names = own_names();
    let mut parts = parts_in(&data, config.as_deref(), &names, SystemTime::now());
    parts.extend(system_part());
    let reports: Vec<Value> = crash::list_in(&crash::dir()).into_iter().take(20).map(|r| serde_json::from_str(&clean(&r.to_string(), &names)).unwrap_or(Value::Null)).collect();
    rescue_zip(to, &parts, &reports)
}

/// `3dheat-app problem-report [--out FILE]`: the start menu's "3DHeat Problem Report". With a file: no window, no question.
pub fn cli(args: &[String]) -> i32 {
    match args.iter().position(|a| a == "--out").map(|i| args.get(i + 1)) {
        Some(Some(f)) => match save_rescue(Path::new(f)) {
            Ok(()) => 0,
            Err(e) => {
                eprintln!("{e}");
                1
            }
        },
        Some(None) => 2,
        None => {
            rescue(if german() { "Startet 3DHeat nicht oder geht etwas nicht?" } else { "Does 3DHeat not start, or is something broken?" });
            0
        }
    }
}

fn starts_file() -> PathBuf {
    heat3d_library::data_dir().join("crash-reports").join("starts.txt")
}

/// One more start; how many before it never got as far as the page.
pub fn count_start(p: &Path) -> u32 {
    let n = std::fs::read_to_string(p).ok().and_then(|t| t.trim().parse().ok()).unwrap_or(0u32);
    if let Some(d) = p.parent() {
        let _ = std::fs::create_dir_all(d);
    }
    let _ = std::fs::write(p, (n + 1).min(99).to_string());
    n
}

/// The page is up (it asked for the crash reports): the starts before it worked.
pub fn page_runs() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        let _ = std::fs::remove_file(starts_file());
    });
}

fn hidden() -> bool {
    std::env::var_os("HEAT3D_HIDDEN_WINDOW").is_some()
}

/// At a start of the window: after two that never showed the page, offers the ZIP, then starts all the same.
pub fn offer_after_failed_starts() {
    let p = starts_file();
    if count_start(&p) >= 2 && !hidden() {
        // Asked once, not at every start from now on.
        let _ = std::fs::remove_file(&p);
        rescue(if german() { "3DHeat ist die letzten Male nicht richtig gestartet." } else { "3DHeat did not start properly the last times." });
    }
}

/// The window could not be made at all.
pub fn start_failed(e: &str) -> ! {
    crash::native_error("error", "app: 3DHeat did not start", e);
    if !hidden() {
        rescue(if german() { "3DHeat konnte nicht starten." } else { "3DHeat could not start." });
    }
    crash::end_run();
    std::process::exit(1);
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Folder(PathBuf);
    impl Folder {
        fn new(name: &str) -> Self {
            let d = std::env::temp_dir().join(format!("heat3d-kit-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&d);
            std::fs::create_dir_all(&d).unwrap();
            Self(d)
        }
        fn put(&self, p: &str, t: &str) {
            let p = self.0.join(p);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, t).unwrap();
        }
    }
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn the_parts_hold_logs_versions_and_settings_and_no_names() {
        let f = Folder::new("parts");
        f.put("logs/app-20261230.log", "for janedoe from 203.0.113.4 opened C:\\Users\\Jane Doe\\maps\\a.glb\n");
        f.put("logs/extractor-heat3d-x.log", "warning: no palette\n");
        f.put("logs/other.txt", "not a log");
        f.put("Watcher/watcher.log", "watching\n");
        f.put("extractors/heat3d-x/current", "1.2.3\n");
        f.put("extractors/manager.json", r#"{"autoUpdate":true,"levelsDir":"D:\\maps","skip":{"heat3d-x":"1.0"}}"#);
        f.put("config/hosting.json", r#"{"autostart":true,"resume":false,"token":"abc"}"#);
        f.put("config/session-keep.json", r#"{"token":"never"}"#);
        let parts = parts_in(&f.0, Some(&f.0.join("config")), &["JaneDoe".into()], SystemTime::now());
        let get = |p: &str| parts.iter().find(|x| x.path == p).unwrap_or_else(|| panic!("{p}")).text.clone();
        assert_eq!(get("logs/app-20261230.log"), "for <me> from <ip> opened <path>\n");
        assert!(get("versions.json").contains("1.2.3"));
        assert_eq!(get("logs/watcher.log"), "watching\n");
        assert!(get("logs/extractor-heat3d-x.log").contains("palette"));
        let all: String = parts.iter().map(|p| p.text.clone()).collect();
        for no in ["Jane", "maps", "abc", "never", "not a log"] {
            assert!(!all.contains(no), "{no}");
        }
        assert!(get("settings/hosting.json").contains("\"resume\": false"));
        // A week later the logs are of no use to a report.
        let later = parts_in(&f.0, None, &[], SystemTime::now() + Duration::from_secs(8 * 86_400));
        assert!(later.iter().all(|p| p.group != "logs"));
    }

    #[test]
    fn a_long_log_keeps_its_end_and_names_go_whatever_their_case() {
        let f = Folder::new("tail");
        f.put("a.log", &(0..1000).map(|i| format!("line {i}\n")).collect::<String>());
        let t = tail_of(&f.0.join("a.log"), 1024).unwrap();
        assert!(t.starts_with("(the last 1 KB)\nline ") && t.ends_with("line 999\n"));
        let n = vec!["Max".to_string()];
        assert_eq!(clean("max MAX Maximum climax, Max's", &n), "<me> <me> Maximum climax, <me>'s");
        assert_eq!(clean(r"nothing in C:\Users\Jane Doe for Jane Doe", &["Jane Doe".to_string()]), "nothing in <path> for <me>");
    }

    #[test]
    fn zips_wait_in_pieces_and_go_when_sent() {
        let f = Folder::new("zip");
        let id = "report-0001";
        assert_eq!(zip_add(&f.0, id, 0, b"hello "), Ok(6));
        assert_eq!(zip_add(&f.0, id, 6, b"world"), Ok(11));
        // The same piece again after a lost answer.
        assert_eq!(zip_add(&f.0, id, 6, b"world"), Ok(11));
        assert!(zip_add(&f.0, id, 50, b"x").is_err());
        assert!(zip_add(&f.0, "../evil-id", 0, b"x").is_err());
        assert_eq!(zip_read(&f.0, id, 4, 4).unwrap(), b"o wo");
        zip_add(&f.0, "report-0002", 0, b"x").unwrap();
        zip_keep(&f.0, &[id.to_string()]);
        assert!(zip_read(&f.0, id, 0, 4).is_ok() && zip_read(&f.0, "report-0002", 0, 4).is_err());
    }

    #[test]
    fn the_rescue_zip_and_the_count_of_starts() {
        let f = Folder::new("rescue");
        let to = f.0.join("r.zip");
        rescue_zip(&to, &[part("logs/app.log", "logs", "a line".into())], &[json!({ "kind": "crash" })]).unwrap();
        let mut z = zip::ZipArchive::new(std::fs::File::open(&to).unwrap()).unwrap();
        let mut t = String::new();
        z.by_name("logs/app.log").unwrap().read_to_string(&mut t).unwrap();
        assert_eq!((t.as_str(), z.len()), ("a line", 3));
        let s = f.0.join("x").join("starts.txt");
        assert_eq!([count_start(&s), count_start(&s), count_start(&s)], [0, 1, 2]);
    }

    #[test]
    fn at_most_two_dumps_of_the_last_week() {
        let f = Folder::new("dumps");
        for i in 0..3 {
            f.put(&format!("{i}.dmp"), "MDMP");
        }
        f.put("x.meta", "x");
        assert_eq!(dumps_in(&f.0, SystemTime::now()).len(), 2);
        assert!(dumps_in(&f.0, SystemTime::now() + Duration::from_secs(8 * 86_400)).is_empty());
    }
}

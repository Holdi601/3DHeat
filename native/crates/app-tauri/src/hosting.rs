//! The session the app hosts by itself (docs/multiplayer.md, "The app hosts by itself"):
//! the session server starts in the background shortly after the window, on this
//! machine's loopback only, and the main window joins it as its host. Nobody else
//! reaches it until the host invites people (the session panel opens it to the
//! network then: `--network-later`), and even then only with an invite link, the
//! password, or when the host lets them in from the waiting room.
//!
//! The port is 7878, or the next free one when another program has it (said in
//! plain words). Should the server stop by itself, it is started again (with the
//! same host token, so the window joins it again) and the panel says so.
//! "Host a session when the app starts" (`hosting.json`, on by default) and
//! Stop / Start hosting are the host's.
//!
//! When a 3DHeat session server already runs on this PC (3dheat.exe, started first), the app
//! hosts no second session beside it: the window joins that one as its host (the host's place
//! a page on this PC may take, through a bridge as for anyone else's server), so there is one
//! session, and the panel says so. Should that server end, the app hosts the session itself.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use heat3d_core::service::Core;
use heat3d_session::server::Keeper;
use serde::{Deserialize, Serialize};

/// The port tried first (a session server's usual one), and how many after it.
pub const FIRST_PORT: u16 = 7878;
const PORTS: u16 = 20;

/// The port tried first: `FIRST_PORT`, or `HEAT3D_SESSION_PORT` (tests beside a session already on 7878).
fn first_port() -> u16 {
    std::env::var("HEAT3D_SESSION_PORT").ok().and_then(|v| v.parse().ok()).filter(|p| *p > 0).unwrap_or(FIRST_PORT)
}
/// After the window: the server's start keeps out of the window's first second.
pub const START_DELAY: Duration = Duration::from_millis(1500);

fn yes() -> bool {
    true
}

/// The host's choices (`hosting.json` in the app's config folder).
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    /// Host a session when the app starts.
    #[serde(default = "yes")]
    pub autostart: bool,
    /// The session was opened to the network once (Windows asked then, if it asks at all).
    #[serde(default)]
    pub network_asked: bool,
    /// The session is taken up again at the next start (after a restart, a crash or quitting): the
    /// page's "put my last level, data and session back" (`src/session/restorePref.ts`).
    #[serde(default = "yes")]
    pub resume: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self { autostart: true, network_asked: false, resume: true }
    }
}

/// Where the session's lasting part is kept between runs (`--keep-session`).
const KEEP_FILE: &str = "session-keep.json";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Off,
    Starting,
    On,
    Failed,
}

#[derive(Default)]
struct Inner {
    phase: Option<Phase>,
    port: Option<u16>,
    token: String,
    note: Option<String>,
    error: Option<String>,
    stop: Option<Arc<tokio::sync::Notify>>,
    stopping: bool,
    /// Joined a session server already running on this PC: the bridge's address and that server's host token.
    running: Option<(String, String)>,
    /// Ended by the host: the kept session is removed once the server is gone.
    forget: bool,
    /// What keeps the running server's session on disk; without one, what last deleted the kept session.
    kept: Option<Arc<Keeper>>,
    /// Bumped on every change (`wait`).
    gen: u64,
}

pub struct Hosting {
    core: Arc<Core>,
    web: Option<PathBuf>,
    /// The window's own origin, let in to the session (`--allow-origin`) and to a bridge.
    origin: String,
    file: Option<PathBuf>,
    settings: Mutex<Settings>,
    inner: Mutex<Inner>,
    changed: tokio::sync::watch::Sender<u64>,
}

/// What the page is told (`host_status`).
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub phase: Phase,
    pub url: Option<String>,
    pub token: Option<String>,
    pub port: Option<u16>,
    pub note: Option<String>,
    pub error: Option<String>,
    pub autostart: bool,
    pub network_asked: bool,
    /// The session is taken up again at the next start (`Settings::resume`).
    pub resume: bool,
    pub gen: u64,
    /// The window asking is the app's main window (the one that hosts).
    pub main: bool,
    /// The session is a 3DHeat session server that already ran on this PC (3dheat.exe), joined as its host.
    pub running: bool,
}

impl Hosting {
    pub fn new(core: Arc<Core>, web: Option<PathBuf>, origin: String, config_dir: Option<PathBuf>) -> Arc<Self> {
        let file = config_dir.map(|d| d.join("hosting.json"));
        let settings = file.as_ref().and_then(|p| std::fs::read(p).ok()).and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Arc::new(Self {
            core,
            web,
            origin,
            file,
            settings: Mutex::new(settings),
            inner: Mutex::new(Inner { token: crate::random_key(), ..Default::default() }),
            changed: tokio::sync::watch::channel(0).0,
        })
    }

    pub fn settings(&self) -> Settings {
        self.settings.lock().unwrap().clone()
    }

    pub fn set_settings(&self, autostart: Option<bool>, network_asked: Option<bool>, resume: Option<bool>) -> Result<(), String> {
        let s = {
            let mut s = self.settings.lock().unwrap();
            if let Some(a) = autostart {
                s.autostart = a;
            }
            if let Some(n) = network_asked {
                s.network_asked = n;
            }
            if let Some(r) = resume {
                s.resume = r;
            }
            s.clone()
        };
        if let Some(f) = self.keep_file().filter(|_| !s.resume) {
            // The file only: the session itself goes on (`forget_kept` would end its keeping for good).
            Keeper::new(Some(f)).forget();
        }
        if let Some(p) = &self.file {
            if let Some(d) = p.parent() {
                std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
            }
            std::fs::write(p, serde_json::to_vec_pretty(&s).unwrap_or_default()).map_err(|e| e.to_string())?;
        }
        self.bump(|_| {});
        Ok(())
    }

    pub fn status(&self, main: bool) -> Status {
        let s = self.settings();
        let i = self.inner.lock().unwrap();
        let phase = i.phase.unwrap_or(Phase::Off);
        let on = phase == Phase::On;
        let running = i.running.as_ref().filter(|_| on);
        Status {
            phase,
            // Always this PC's loopback: the app's own server, or the bridge to the one already running here.
            url: match running {
                Some((url, _)) => Some(url.clone()),
                None => i.port.filter(|_| on).map(|p| format!("http://127.0.0.1:{p}")),
            },
            token: on.then(|| running.map(|(_, t)| t.clone()).unwrap_or_else(|| i.token.clone())),
            port: i.port,
            note: i.note.clone(),
            error: i.error.clone(),
            autostart: s.autostart,
            network_asked: s.network_asked,
            resume: s.resume,
            gen: i.gen,
            main,
            running: running.is_some(),
        }
    }

    fn bump(&self, f: impl FnOnce(&mut Inner)) {
        let gen = {
            let mut i = self.inner.lock().unwrap();
            f(&mut i);
            i.gen += 1;
            i.gen
        };
        self.changed.send_replace(gen);
    }

    /// Until something changes after `gen` (or `limit` passes).
    pub async fn wait(&self, gen: u64, limit: Duration) {
        let mut rx = self.changed.subscribe();
        let _ = tokio::time::timeout(limit, rx.wait_for(|g| *g > gen)).await;
    }

    /// Starts hosting (nothing when it runs or starts already); the server runs in the background.
    pub fn start(self: &Arc<Self>) {
        {
            let mut i = self.inner.lock().unwrap();
            if matches!(i.phase, Some(Phase::Starting | Phase::On)) {
                return;
            }
            i.phase = Some(Phase::Starting);
            i.error = None;
            i.stopping = false;
            i.forget = false;
        }
        self.bump(|_| {});
        let me = self.clone();
        tauri::async_runtime::spawn(async move { me.supervise().await });
    }

    /// Stops hosting: the server ends, nobody can reach the session any more.
    pub fn stop(&self) {
        let stop = {
            let mut i = self.inner.lock().unwrap();
            i.stopping = true;
            i.stop.clone()
        };
        if let Some(s) = stop {
            s.notify_one();
        }
        self.bump(|i| {
            if i.phase == Some(Phase::Starting) && i.stop.is_none() {
                i.phase = Some(Phase::Off);
            }
        });
    }

    /// The kept session's file (`--keep-session`), when there is a config folder.
    fn keep_file(&self) -> Option<PathBuf> {
        self.file.as_ref().and_then(|f| f.parent()).map(|d| d.join(KEEP_FILE))
    }

    /// Nothing for the next start: the running server's keeper forgets its session (it may just be writing it), or
    /// the file goes. One that another program holds is deleted off to the side, and not taken up meanwhile.
    fn forget_kept(&self) {
        let kept = self.inner.lock().unwrap().kept.clone();
        let Some(kept) = kept.or_else(|| self.keep_file().map(|f| Keeper::new(Some(f)))) else { return };
        kept.forget();
        self.inner.lock().unwrap().kept = Some(kept);
    }

    /// Until the kept session's file is written or deleted: the next server's is the same one.
    async fn kept_settled(&self) {
        let kept = self.inner.lock().unwrap().kept.clone();
        if let Some(k) = kept {
            k.settled().await;
        }
    }

    /// Ends the session for good (the host's Stop hosting): stopped, and nothing kept for the next start.
    pub fn end(&self) {
        self.inner.lock().unwrap().forget = true;
        // Forgotten first: the server, told to stop, then tells everyone in it that the session is over.
        self.forget_kept();
        self.stop();
    }

    /// Stops hosting and waits (at most `limit`) until the server ended: what it opened on the
    /// router and to the internet is closed by then (the app's exit).
    pub async fn stop_and_wait(&self, limit: Duration) {
        self.stop();
        let end = Instant::now() + limit;
        loop {
            let st = self.status(true);
            let left = end.saturating_duration_since(Instant::now());
            if matches!(st.phase, Phase::Off | Phase::Failed) || left.is_zero() {
                return;
            }
            self.wait(st.gen, left).await;
        }
    }

    /// Until the server runs (its address and the host's token) or why it does not.
    pub async fn ready(self: &Arc<Self>) -> Result<Status, String> {
        loop {
            let st = self.status(true);
            match st.phase {
                Phase::On => return Ok(st),
                Phase::Failed => return Err(st.error.unwrap_or_else(|| "the session server did not start".into())),
                Phase::Off => return Err("hosting is stopped".into()),
                Phase::Starting => self.wait(st.gen, Duration::from_secs(30)).await,
            }
        }
    }

    /// Runs the server, and runs it again should it stop by itself.
    async fn supervise(self: Arc<Self>) {
        let mut failures: Vec<Instant> = Vec::new();
        let mut restarted = false;
        // One session on this PC: a 3DHeat session server already running here is joined, not doubled.
        if let Some(Ended::Stopped) = self.join_running().await {
            self.bump(|i| {
                i.phase = Some(Phase::Off);
                i.stop = None;
                i.note = None;
            });
            return;
        }
        loop {
            if self.inner.lock().unwrap().stopping {
                break;
            }
            // The port it had (invite links keep working after a restart), else the first free one.
            let had = self.inner.lock().unwrap().port;
            let (port, note) = match pick_port(had).await {
                Ok(p) => p,
                Err(e) => {
                    self.bump(|i| {
                        i.phase = Some(Phase::Failed);
                        i.error = Some(e);
                    });
                    return;
                }
            };
            let token = self.inner.lock().unwrap().token.clone();
            let stop = Arc::new(tokio::sync::Notify::new());
            let (tx, rx) = tokio::sync::oneshot::channel();
            let mut args: Vec<String> = ["--port", &port.to_string(), "--host-token", &token, "--network-later", "--no-local-claim", "--no-update-check"]
                .iter()
                .map(|s| s.to_string())
                .collect();
            args.extend(["--allow-origin".to_string(), self.origin.clone()]);
            self.kept_settled().await;
            self.inner.lock().unwrap().kept = None;
            // The session kept while it runs, and taken up again after a restart or a crash (unless switched off).
            match self.keep_file() {
                Some(f) if self.settings().resume => args.extend(["--keep-session".to_string(), f.to_string_lossy().into_owned()]),
                _ => self.forget_kept(),
            }
            self.bump(|i| {
                i.stop = Some(stop.clone());
                i.port = Some(port);
            });
            if self.inner.lock().unwrap().stopping {
                break;
            }
            let hooks = heat3d_server::cli::AppHooks { stop: stop.clone(), ready: Some(tx) };
            let task = tauri::async_runtime::spawn(heat3d_server::cli::serve_app(args, self.core.clone(), self.web.clone(), hooks));
            let server = rx.await.ok();
            let started = server.is_some();
            if let Some(s) = server {
                self.inner.lock().unwrap().kept = Some(s.keeper);
            }
            if started {
                let gone = self.inner.lock().unwrap().note.as_deref() == Some(RUNNING_GONE);
                let note = if gone {
                    Some(RUNNING_GONE.to_string())
                } else if restarted {
                    Some(match note {
                        Some(n) => format!("{n} {}", RESTARTED),
                        None => RESTARTED.to_string(),
                    })
                } else {
                    note
                };
                self.bump(|i| {
                    i.phase = Some(Phase::On);
                    i.error = None;
                    i.note = note;
                });
            }
            let ended = task.await.unwrap_or_else(|e| Err(format!("the session server ended unexpectedly ({e})")));
            if self.inner.lock().unwrap().stopping {
                break;
            }
            // Stopped from the host's own panel (the server card's Stop): hosting is off.
            let why = match ended {
                Ok(()) if started => break,
                Ok(()) => "the session server did not start".to_string(),
                Err(e) => e,
            };
            let now = Instant::now();
            failures.retain(|t| now.duration_since(*t) < Duration::from_secs(600));
            failures.push(now);
            // A server that never started fails again the same way: said after a second try.
            if failures.len() > 5 || (!started && failures.len() >= 2) {
                self.bump(|i| {
                    i.phase = Some(Phase::Failed);
                    i.error = Some(format!("{why}. 3DHeat tried to start it again; use Start hosting to try once more."));
                    i.stop = None;
                });
                return;
            }
            crate::crash::native_error("session", "app: the session server stopped and is started again", &why);
            restarted = true;
            self.bump(|i| {
                i.phase = Some(Phase::Starting);
                i.note = Some(format!("The session server stopped ({why}); 3DHeat is starting it again."));
            });
            tokio::time::sleep(Duration::from_secs(1 << failures.len().min(5))).await;
        }
        // Ended by the host: what the server kept until its last moment goes too.
        if self.inner.lock().unwrap().forget {
            self.forget_kept();
            self.kept_settled().await;
        }
        self.bump(|i| {
            i.phase = Some(Phase::Off);
            i.stop = None;
            i.note = None;
        });
    }
}

const RESTARTED: &str = "The session server had stopped by itself; 3DHeat started it again.";
const RUNNING_GONE: &str = "The 3DHeat session server that ran on this PC was closed, so 3DHeat now hosts your session itself.";

/// How joining the session server already running on this PC ended.
enum Ended {
    /// Stop hosting.
    Stopped,
    /// That server is gone: the app hosts the session itself now.
    Gone,
}

impl Hosting {
    /// Joins the 3DHeat session server already running on this PC (3dheat.exe on the usual port)
    /// as its host, and stays with it until it ends or hosting stops; none when there is none, or
    /// it does not give this PC the host's place (another app's session, or one on the internet).
    async fn join_running(self: &Arc<Self>) -> Option<Ended> {
        let first = first_port();
        let (tls, token) = tauri::async_runtime::spawn_blocking(move || {
            let tls = server_tls(first)?;
            claim_host(first, tls).map(|t| (tls, t))
        })
        .await
        .ok()
        .flatten()?;
        let scheme = if tls { "https" } else { "http" };
        let bridge = match heat3d_session::bridge::start(&format!("{scheme}://127.0.0.1:{first}"), &self.origin, None).await {
            Ok(b) => b,
            Err(e) => {
                crate::crash::native_error("session", "app: the session server already running could not be joined (another is hosted beside it)", &e.to_string());
                return None;
            }
        };
        let stop = Arc::new(tokio::sync::Notify::new());
        self.bump(|i| {
            i.phase = Some(Phase::On);
            i.port = Some(first);
            i.running = Some((format!("http://{}", bridge.local), token));
            i.stop = Some(stop.clone());
            i.error = None;
            i.note = None;
        });
        loop {
            tokio::select! {
                _ = stop.notified() => {}
                _ = tokio::time::sleep(Duration::from_secs(3)) => {}
            }
            if self.inner.lock().unwrap().stopping {
                self.bump(|i| i.running = None);
                return Some(Ended::Stopped);
            }
            let alive = tauri::async_runtime::spawn_blocking(move || server_tls(first).is_some()).await.unwrap_or(false);
            if !alive {
                self.bump(|i| {
                    i.running = None;
                    i.phase = Some(Phase::Starting);
                    i.stop = None;
                    i.note = Some(RUNNING_GONE.to_string());
                });
                return Some(Ended::Gone);
            }
        }
    }
}

/// Whether a program answers on this machine's `port`.
fn answers(port: u16) -> bool {
    std::net::TcpStream::connect_timeout(&std::net::SocketAddr::from(([127, 0, 0, 1], port)), Duration::from_millis(200)).is_ok()
}

/// Whether `port` is free: nothing answers there and this machine's loopback takes it (on loopback
/// only: listening on the network is what makes Windows ask, which waits for the host's invite).
fn free(port: u16) -> bool {
    !answers(port) && std::net::TcpListener::bind(("127.0.0.1", port)).is_ok()
}

/// One HTTP exchange with this PC's `port` (plain HTTP: a session server speaks it on loopback):
/// the status and the body, or none when nothing answers in time.
fn exchange(port: u16, request: &str) -> Option<(u16, String)> {
    use std::io::{Read, Write};
    let mut s = std::net::TcpStream::connect_timeout(&std::net::SocketAddr::from(([127, 0, 0, 1], port)), Duration::from_millis(300)).ok()?;
    let _ = s.set_read_timeout(Some(Duration::from_millis(1500)));
    let _ = s.set_write_timeout(Some(Duration::from_millis(300)));
    s.write_all(request.as_bytes()).ok()?;
    let mut buf = Vec::new();
    let _ = s.take(64 * 1024).read_to_end(&mut buf);
    let text = String::from_utf8_lossy(&buf).into_owned();
    let status = text.split_whitespace().nth(1)?.parse().ok()?;
    let body = text.split_once("\r\n\r\n").map(|(_, b)| b.to_string()).unwrap_or_default();
    Some((status, body))
}

/// Whether a 3DHeat session server answers on `port` (its `session.json`), and whether it speaks TLS.
fn server_tls(port: u16) -> Option<bool> {
    let (status, body) = exchange(port, &format!("GET /session.json HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\n\r\n"))?;
    let j: serde_json::Value = serde_json::from_str(body.trim()).ok().filter(|_| status == 200)?;
    (j["app"] == "3dheat").then(|| j["tls"] == true)
}

fn is_3dheat(port: u16) -> bool {
    server_tls(port).is_some()
}

/// The host's token of the session server on this PC's `port`, as its own page on this PC takes it
/// ("Host this session"); none when that server does not give it (another app's, or one on the internet).
fn claim_host(port: u16, tls: bool) -> Option<String> {
    let scheme = if tls { "https" } else { "http" };
    let req = format!(
        "POST /api/host-claim HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nOrigin: {scheme}://127.0.0.1:{port}\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{{}}"
    );
    let (status, body) = exchange(port, &req)?;
    let j: serde_json::Value = serde_json::from_str(body.trim()).ok().filter(|_| status == 200)?;
    j["token"].as_str().filter(|t| !t.is_empty()).map(str::to_string)
}

/// The port to host on, and what to tell the host when it is not the usual one.
async fn pick_port(had: Option<u16>) -> Result<(u16, Option<String>), String> {
    let first = first_port();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(p) = had {
            if free(p) {
                return Ok((p, if p == first { None } else { Some(moved(first, p)) }));
            }
        }
        for p in first..first.saturating_add(PORTS) {
            if free(p) {
                return Ok((p, if p == first { None } else { Some(moved(first, p)) }));
            }
        }
        Err(format!(
            "ports {first} to {} are all in use by other programs, so 3DHeat cannot host a session. Close the other program (another 3DHeat?) and press Start hosting.",
            first.saturating_add(PORTS - 1)
        ))
    })
    .await
    .unwrap_or_else(|e| Err(e.to_string()))
}

/// Says why the session is not on the usual port.
fn moved(first: u16, p: u16) -> String {
    let who = if is_3dheat(first) { "another 3DHeat session server (3dheat.exe or a second 3DHeat window)" } else { "another program" };
    format!("Port {first} is used by {who}, so your session uses port {p}. Invite links already contain the right port.")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_default_to_hosting() {
        let s: Settings = serde_json::from_str("{}").unwrap();
        assert!(s.autostart);
        assert!(!s.network_asked);
        // An older hosting.json without it: the session is taken up again after a restart.
        assert!(s.resume);
    }

    /// Another program (a virus scanner, a backup) has the kept session's file open when the host ends the session: it
    /// is not taken up again, not while the file is held nor by what the server still reports, and the file goes.
    #[test]
    fn a_held_file_does_not_bring_an_ended_session_back() {
        let dir = std::env::temp_dir().join(format!("heat3d-hosting-end-{}", crate::random_key()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join(KEEP_FILE);
        let now = || std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
        let until = |what: &str, f: &dyn Fn() -> bool| {
            let since = Instant::now();
            while !f() {
                assert!(since.elapsed() < Duration::from_secs(10), "{what}");
                std::thread::sleep(Duration::from_millis(20));
            }
        };
        let h = Hosting::new(Arc::new(Core::new()), None, String::new(), Some(dir.clone()));
        // With its server running (whose keeper writes the file), and with none (only the file is left).
        for running in [true, false] {
            let keeper = Keeper::new(Some(file.clone()));
            keeper.put_network(true);
            until("kept", &|| Keeper::load(&file, now()).is_some());
            h.inner.lock().unwrap().kept = running.then(|| keeper.clone());

            let mut o = std::fs::OpenOptions::new();
            o.read(true);
            #[cfg(windows)]
            std::os::windows::fs::OpenOptionsExt::share_mode(&mut o, 1);
            let reader = o.open(&file).unwrap();
            h.end();
            if cfg!(windows) {
                assert!(file.exists(), "the reader really is in the way");
            }
            assert!(Keeper::load(&file, now()).is_none(), "ended, though the file is still there");
            if running {
                keeper.set_extra("late", Some(true.into()));
            }
            drop(reader);
            until("deleted", &|| std::fs::read_dir(&dir).unwrap().count() == 0);
            std::thread::sleep(Duration::from_millis(200));
            assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0, "and stays so");
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_taken_port_is_not_free() {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let p = l.local_addr().unwrap().port();
        assert!(!free(p));
        drop(l);
    }

    /// A session server on this PC as 3dheat.exe answers on loopback: its `session.json`, and the
    /// host's token to a page of its own origin (`https://127.0.0.1:PORT` for one with TLS) only.
    fn fake_server(answers: usize) -> u16 {
        use std::io::{Read, Write};
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for _ in 0..answers {
                let Ok((mut s, _)) = l.accept() else { return };
                let _ = s.set_read_timeout(Some(Duration::from_millis(500)));
                let mut buf = [0u8; 4096];
                let n = s.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                let (status, body) = if req.starts_with("GET /session.json") {
                    ("200 OK", r#"{"app":"3dheat","proto":1,"tls":true}"#.to_string())
                } else if req.starts_with("POST /api/host-claim") && req.contains(&format!("Origin: https://127.0.0.1:{port}\r\n")) && req.contains("Content-Type: application/json") {
                    ("200 OK", r#"{"token":"abc123"}"#.to_string())
                } else {
                    ("403 Forbidden", String::new())
                };
                let _ = write!(s, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            }
        });
        port
    }

    #[test]
    fn a_session_server_already_running_here_is_found_and_hands_this_pc_the_host_token() {
        let port = fake_server(3);
        assert_eq!(server_tls(port), Some(true));
        assert_eq!(claim_host(port, true).as_deref(), Some("abc123"));
        // Asked as another origin (the wrong scheme), it gives nothing.
        assert_eq!(claim_host(port, false), None);
    }

    #[test]
    fn nothing_running_is_no_session_server() {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let p = l.local_addr().unwrap().port();
        drop(l);
        assert_eq!(server_tls(p), None);
        assert!(!is_3dheat(p));
    }
}

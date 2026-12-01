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

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use heat3d_core::service::Core;
use serde::{Deserialize, Serialize};

/// The port tried first, and how many after it.
pub const FIRST_PORT: u16 = 7878;
const PORTS: u16 = 20;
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
}

impl Default for Settings {
    fn default() -> Self {
        Self { autostart: true, network_asked: false }
    }
}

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
    /// Bumped on every change (`wait`).
    gen: u64,
}

pub struct Hosting {
    core: Arc<Core>,
    web: Option<PathBuf>,
    /// The window's own origin, let in to the session (`--allow-origin`).
    origin: Option<String>,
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
    pub gen: u64,
    /// The window asking is the app's main window (the one that hosts).
    pub main: bool,
}

impl Hosting {
    pub fn new(core: Arc<Core>, web: Option<PathBuf>, origin: Option<String>, config_dir: Option<PathBuf>) -> Arc<Self> {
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

    pub fn set_settings(&self, autostart: Option<bool>, network_asked: Option<bool>) -> Result<(), String> {
        let s = {
            let mut s = self.settings.lock().unwrap();
            if let Some(a) = autostart {
                s.autostart = a;
            }
            if let Some(n) = network_asked {
                s.network_asked = n;
            }
            s.clone()
        };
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
        Status {
            phase,
            url: i.port.filter(|_| on).map(|p| format!("http://127.0.0.1:{p}")),
            token: on.then(|| i.token.clone()),
            port: i.port,
            note: i.note.clone(),
            error: i.error.clone(),
            autostart: s.autostart,
            network_asked: s.network_asked,
            gen: i.gen,
            main,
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
            if let Some(o) = &self.origin {
                args.extend(["--allow-origin".to_string(), o.clone()]);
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
            let started = rx.await.is_ok();
            if started {
                let note = if restarted { Some(match note { Some(n) => format!("{n} {}", RESTARTED), None => RESTARTED.to_string() }) } else { note };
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
            eprintln!("3DHeat: {why}; starting the session server again");
            restarted = true;
            self.bump(|i| {
                i.phase = Some(Phase::Starting);
                i.note = Some(format!("The session server stopped ({why}); 3DHeat is starting it again."));
            });
            tokio::time::sleep(Duration::from_secs(1 << failures.len().min(5))).await;
        }
        self.bump(|i| {
            i.phase = Some(Phase::Off);
            i.stop = None;
            i.note = None;
        });
    }
}

const RESTARTED: &str = "The session server had stopped by itself; 3DHeat started it again.";

/// Whether a program answers on this machine's `port`.
fn answers(port: u16) -> bool {
    std::net::TcpStream::connect_timeout(&std::net::SocketAddr::from(([127, 0, 0, 1], port)), Duration::from_millis(200)).is_ok()
}

/// Whether `port` is free: nothing answers there and this machine's loopback takes it (on loopback
/// only: listening on the network is what makes Windows ask, which waits for the host's invite).
fn free(port: u16) -> bool {
    !answers(port) && std::net::TcpListener::bind(("127.0.0.1", port)).is_ok()
}

/// Whether a 3DHeat session server answers on `port` (its `session.json`).
fn is_3dheat(port: u16) -> bool {
    use std::io::{Read, Write};
    let Ok(mut s) = std::net::TcpStream::connect_timeout(&std::net::SocketAddr::from(([127, 0, 0, 1], port)), Duration::from_millis(300)) else {
        return false;
    };
    let _ = s.set_read_timeout(Some(Duration::from_millis(700)));
    let _ = s.set_write_timeout(Some(Duration::from_millis(300)));
    if s.write_all(format!("GET /session.json HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\n\r\n").as_bytes()).is_err() {
        return false;
    }
    let mut buf = Vec::new();
    let _ = s.take(64 * 1024).read_to_end(&mut buf);
    let text = String::from_utf8_lossy(&buf);
    text.contains("\"3dheat\"")
}

/// The port to host on, and what to tell the host when it is not the usual one.
async fn pick_port(had: Option<u16>) -> Result<(u16, Option<String>), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(p) = had {
            if free(p) {
                return Ok((p, if p == FIRST_PORT { None } else { Some(moved(p)) }));
            }
        }
        for p in FIRST_PORT..FIRST_PORT + PORTS {
            if free(p) {
                return Ok((p, if p == FIRST_PORT { None } else { Some(moved(p)) }));
            }
        }
        Err(format!(
            "ports {FIRST_PORT} to {} are all in use by other programs, so 3DHeat cannot host a session. Close the other program (another 3DHeat?) and press Start hosting.",
            FIRST_PORT + PORTS - 1
        ))
    })
    .await
    .unwrap_or_else(|e| Err(e.to_string()))
}

/// Says why the session is not on the usual port.
fn moved(p: u16) -> String {
    let who = if is_3dheat(FIRST_PORT) { "another 3DHeat session server (3dheat.exe or a second 3DHeat window)" } else { "another program" };
    format!("Port {FIRST_PORT} is used by {who}, so your session uses port {p}. Invite links already contain the right port.")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_default_to_hosting() {
        let s: Settings = serde_json::from_str("{}").unwrap();
        assert!(s.autostart);
        assert!(!s.network_asked);
    }

    #[test]
    fn a_taken_port_is_not_free() {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let p = l.local_addr().unwrap().port();
        assert!(!free(p));
        drop(l);
    }
}

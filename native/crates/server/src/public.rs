//! Making a session public: reachable from the internet through the host's
//! own domain (a reverse proxy the host runs), a Cloudflare Tunnel
//! (`cloudflared`, user level: no admin, no service), Direct (router): the
//! router asked to forward the port for a while (`direct.rs`), with the
//! server's own certificate (its fingerprint in the invite link) or a trusted
//! one for the public address or name where the host wants one (`acme.rs`), or
//! a port forward the host made by hand (expert). Direct needs nothing but the
//! router: its public address comes from the router (UPnP / NAT-PMP), or the
//! host types it; no website is asked, and the router is asked again every
//! minute so a new address shows at once. The host's
//! own browser asks for it (`/__heat3d/public`, forwarded with the host's
//! token only); `3dheat serve --direct` asks for Direct on a headless server.
//!
//! What it needs comes from the host's **local configuration**
//! (`local.json` in the server's state folder, or `--local-config`), which
//! never belongs in a repository:
//!
//! ```json
//! {
//!   "trustedProxies": ["192.168.1.20"],
//!   "ownDomain": {
//!     "url": "https://sessions.example.org:8443",
//!     "upstream": "192.168.1.10",
//!     "start": ["ssh", "-o", "BatchMode=yes", "me@proxy-box", "~/heat3d-proxy/ctl.sh start {upstream}"],
//!     "stop": ["ssh", "-o", "BatchMode=yes", "me@proxy-box", "~/heat3d-proxy/ctl.sh stop"],
//!     "checkVia": "192.168.1.20:8443"
//!   },
//!   "cloudflared": { "path": "C:/tools/cloudflared.exe", "tunnel": "my-tunnel", "hostname": "sessions.example.org" },
//!   "portForward": { "url": "https://sessions.example.org:7878" },
//!   "direct": { "leaseMinutes": 120, "certificate": "ip", "acme": { "email": "me@example.org" } },
//!   "share": { "catalog": "D:/levels", "blocked": ["D:/levels/secret"], "blockedWords": ["codename"] }
//! }
//! ```
//!
//! - `ownDomain.start` / `stop`: commands that start and stop the proxy
//!   (`{upstream}` becomes this machine's address and the server's port; the
//!   server's certificate is written to the start command's input, so the
//!   proxy can check it is talking to this server).
//! - `cloudflared`: without `tunnel`, a quick tunnel (a random
//!   `trycloudflare.com` address, no account); with `tunnel` and `hostname`,
//!   that named tunnel. While it runs the server believes `CF-Connecting-IP`
//!   from loopback (`heat3d_session::proxy`).
//!
//! After starting, a **self-test** fetches `/session.json` through the public
//! address (and through the proxy on the local network where `checkVia`
//! names it), so the host knows before sending the link. Stopping (or ending
//! the server) stops the proxy or the tunnel.

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use heat3d_session::proxy::{Net, TrustedProxies};
use heat3d_session::server::Control;
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;

/// The host's local configuration (see the module doc).
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalConfig {
    #[serde(default)]
    pub trusted_proxies: Vec<Net>,
    pub own_domain: Option<OwnDomain>,
    pub cloudflared: Option<Cloudflared>,
    pub port_forward: Option<PortForward>,
    /// Direct (router): see `direct.rs` and `acme.rs`.
    pub direct: Option<crate::direct::DirectLocal>,
    pub share: Option<ShareLocal>,
    /// `true`: the headless server updates itself (as `serve --auto-update`); else it only says so.
    pub auto_update: Option<bool>,
    /// `false`: no update check at all (as `serve --no-update-check`).
    pub update_check: Option<bool>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnDomain {
    pub url: String,
    /// This machine's address the proxy forwards to (the server's port is added); default: its first LAN address.
    pub upstream: Option<IpAddr>,
    pub start: Vec<String>,
    pub stop: Vec<String>,
    /// The proxy's own address on the local network, for a self-test through it.
    pub check_via: Option<SocketAddr>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cloudflared {
    pub path: Option<PathBuf>,
    pub tunnel: Option<String>,
    pub hostname: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct PortForward {
    pub url: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareLocal {
    pub catalog: Option<PathBuf>,
    #[serde(default)]
    pub blocked: Vec<String>,
    #[serde(default)]
    pub blocked_words: Vec<String>,
    /// "I hold the rights to the items below and want to share them": for a server without a host at its page.
    #[serde(default)]
    pub rights_confirmed: bool,
    /// The items that is said of, by their place under the catalogue folder (a model pack by its folder).
    #[serde(default)]
    pub items: Vec<String>,
}

impl LocalConfig {
    /// `file`, or `local.json` in `state_dir`; empty when there is none. A broken file is an error.
    pub fn load(file: Option<&Path>, state_dir: &Path) -> Result<Self, String> {
        let p = file
            .map(Path::to_path_buf)
            .unwrap_or_else(|| state_dir.join("local.json"));
        match std::fs::read_to_string(&p) {
            Ok(text) => serde_json::from_str(&text).map_err(|e| format!("{}: {e}", p.display())),
            Err(_) if file.is_none() => Ok(Self::default()),
            Err(e) => Err(format!("{}: {e}", p.display())),
        }
    }
}

/// The ways to make a session public.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Mode {
    OwnDomain,
    Cloudflare,
    PortForward,
    Direct,
}

/// One self-test: what was tried, whether it worked, in a few words.
#[derive(Clone, Debug, Serialize)]
pub struct Check {
    pub what: &'static str,
    pub ok: bool,
    pub detail: String,
}

#[derive(Default)]
struct Now {
    mode: Option<Mode>,
    /// `off`, `starting`, `on`, `failed`.
    phase: &'static str,
    url: Option<String>,
    checks: Vec<Check>,
    error: Option<String>,
    tunnel: Option<tokio::process::Child>,
    /// What Direct opened, for the host's panel.
    direct: Option<DirectView>,
    /// The last start failed because nobody could say the public address: the host types it.
    needs_address: bool,
}

/// Direct, as the host's panel shows it: which address and port are open, how, until when, which certificate.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectView {
    pub address: Option<String>,
    pub port: u16,
    /// "UPnP", "NAT-PMP", "PCP"; None: nothing forwarded (IPv6 only, or the host forwarded by hand).
    pub how: Option<&'static str>,
    /// When the forward ends unless renewed (ms since 1970); None: until it is removed.
    pub until: Option<u64>,
    pub v4: Option<String>,
    /// The router's own address is shared (carrier-grade NAT): IPv4 does not reach this machine.
    pub v4_shared: bool,
    pub v6: Option<crate::direct::V6>,
    pub v6_address: Option<String>,
    /// The host typed the address (the router did not say it).
    pub typed: bool,
    /// The address guests used before the router's address changed (home addresses change).
    pub previous_address: Option<String>,
    /// When it changed (ms since 1970).
    pub address_changed: Option<u64>,
    pub cert: CertView,
    pub firewall: FirewallView,
    pub renew_error: Option<String>,
    /// The host's own internet name (DynDNS) guests use, when the host gave one.
    pub name: Option<String>,
    /// Why the router forwards nothing (it did not answer, or refused): the host forwards by hand.
    pub router_error: Option<String>,
    /// Where a forward by hand points: this PC's LAN address and the server's port (`192.168.1.20:7878`).
    pub lan: Option<String>,
    /// The router's own address on the LAN (its settings page), for a forward by hand.
    pub gateway: Option<String>,
    /// A forward made by hand reaches this server: tested now, or remembered from a test before.
    pub manual_ok: bool,
}

/// A forward the host made by hand that was seen working (`manual-forward.json` in the state folder):
/// the panel does not ask for it again while the router's port and this PC's address are the same.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct ManualForward {
    port: u16,
    lan: String,
}

fn manual_file(state_dir: &Path) -> PathBuf {
    state_dir.join("manual-forward.json")
}

fn manual_remembered(state_dir: &Path, port: u16, lan: Option<&str>) -> bool {
    let Some(lan) = lan else { return false };
    std::fs::read(manual_file(state_dir)).ok().and_then(|b| serde_json::from_slice::<ManualForward>(&b).ok()).is_some_and(|m| m.port == port && m.lan == lan)
}

fn manual_remember(state_dir: &Path, port: u16, lan: &str) {
    let m = ManualForward { port, lan: lan.to_string() };
    let _ = std::fs::create_dir_all(state_dir);
    let _ = std::fs::write(manual_file(state_dir), serde_json::to_vec(&m).unwrap_or_default());
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CertView {
    pub kind: crate::acme::CertKind,
    pub subject: Option<String>,
    pub until: Option<u64>,
    pub fingerprint: Option<String>,
    /// Browsers trust it without a warning.
    pub trusted: bool,
    /// The certificate asked for could not be had (the self-signed one is used).
    pub error: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FirewallView {
    pub platform: &'static str,
    /// Our Windows firewall rule for the port is in place.
    pub added: bool,
    /// The command a Linux host runs, when a firewall tool is there.
    pub hint: Option<String>,
}

fn ms_of(t: std::time::SystemTime) -> u64 {
    t.duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// What the server tells the controller about itself.
pub struct ServerFacts {
    pub port: u16,
    pub bind: IpAddr,
    pub tls: bool,
    pub expose: bool,
    /// The server's certificate (PEM file), for the proxy to check.
    pub cert_file: Option<PathBuf>,
    pub base: TrustedProxies,
    /// The server's state folder: Direct's record of what is open, the ACME keys.
    pub state_dir: PathBuf,
}

pub struct Public {
    cfg: LocalConfig,
    facts: ServerFacts,
    control: OnceLock<Arc<Control>>,
    /// The server's own certificate's fingerprint (once it runs).
    fingerprint: OnceLock<String>,
    now: Mutex<Now>,
    /// What Direct opened on the router; closed by `shut`.
    opened: Mutex<Option<crate::direct::Opened>>,
    /// The certificate issued for Direct.
    issued: Mutex<Option<crate::acme::Issued>>,
    /// Our Windows firewall rule's port, while it is in place.
    firewall_added: Mutex<Option<u16>>,
    renewer: std::sync::Mutex<Option<tokio::task::AbortHandle>>,
    /// Asks the router for its public address now and then while Direct is on.
    watcher: std::sync::Mutex<Option<tokio::task::AbortHandle>>,
    /// The ACME settings Direct runs with: the local configuration's, with the host's own name.
    acme_now: std::sync::Mutex<Option<crate::acme::AcmeLocal>>,
    /// The session's lasting part (`heat3d_session::server::Keeper`): how it went public, so a session the
    /// host goes on with after a restart goes public the same way (`resume_public`).
    keeper: OnceLock<Arc<heat3d_session::server::Keeper>>,
    /// Shared by the servers that run with this state folder: what is open on the router is theirs (`cleanup`).
    running: std::sync::Mutex<Option<std::fs::File>>,
}

/// The key the way public is kept under, beside the session.
pub const KEPT_PUBLIC: &str = "public";

impl StartReq {
    /// What is kept of it: never the DuckDNS token (the certificate keeps its own copy).
    pub fn kept(&self) -> serde_json::Value {
        serde_json::json!({ "mode": self.mode, "consent": self.consent, "address": self.address, "cert": self.cert, "name": self.name, "publicPort": self.public_port })
    }
}

/// Where the host's browser asks to go public and to stop.
pub const PUBLIC_ROUTE: &str = "/__heat3d/public";

impl Public {
    pub fn new(cfg: LocalConfig, facts: ServerFacts) -> Arc<Self> {
        Arc::new(Self {
            cfg,
            facts,
            control: OnceLock::new(),
            fingerprint: OnceLock::new(),
            now: Mutex::new(Now {
                phase: "off",
                ..Default::default()
            }),
            opened: Mutex::new(None),
            issued: Mutex::new(None),
            firewall_added: Mutex::new(None),
            renewer: std::sync::Mutex::new(None),
            watcher: std::sync::Mutex::new(None),
            acme_now: std::sync::Mutex::new(None),
            keeper: OnceLock::new(),
            running: std::sync::Mutex::new(None),
        })
    }

    /// The running server's control (whom it believes about addresses, what
    /// it shows the internet) and its certificate's fingerprint, once it runs.
    pub fn attach(&self, control: Arc<Control>, fingerprint: Option<String>) {
        let _ = self.control.set(control);
        if let Some(f) = fingerprint {
            let _ = self.fingerprint.set(f);
        }
    }

    /// Keeps how the session goes public from now on (`KEPT_PUBLIC`).
    pub fn keep_with(&self, keeper: Arc<heat3d_session::server::Keeper>) {
        let _ = self.keeper.set(keeper);
    }

    /// The host goes on with a session from before: public again the way it was (`KEPT_PUBLIC`), in the background; true
    /// when it does. Never by itself: only the host's word (`/kept/go-on`) comes here.
    pub fn resume_public(self: &Arc<Self>, kept: &heat3d_session::server::KeepState) -> bool {
        let Some(req) = kept.extra.get(KEPT_PUBLIC).and_then(|v| serde_json::from_value::<StartReq>(v.clone()).ok()) else { return false };
        if req.mode == Mode::Direct && !req.consent {
            return false;
        }
        let p = self.clone();
        tokio::spawn(async move {
            let st = p.start_now(req).await;
            eprintln!("3dheat: the kept session went public again: {}", st["phase"].as_str().unwrap_or("?"));
        });
        true
    }

    /// What a crash left open on the router is removed (nothing is asked of the
    /// router when the record is empty). Said on the error stream. Nothing while another
    /// server runs with the same state folder (a second 3DHeat): what is open may be its own.
    pub async fn cleanup(&self) {
        let _ = std::fs::create_dir_all(&self.facts.state_dir);
        let lock = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(self.facts.state_dir.join("running.lock")).ok();
        if !lock.as_ref().is_some_and(|f| matches!(f.try_lock(), Err(std::fs::TryLockError::WouldBlock))) {
            let cfg = self.cfg.direct.clone().unwrap_or_default();
            for what in crate::direct::cleanup(&cfg, &self.facts.state_dir).await {
                eprintln!("3dheat: removed what an earlier run left open: {what}");
            }
        }
        let Some(f) = lock else { return };
        let held = tokio::task::spawn_blocking(move || {
            let _ = f.unlock();
            f.lock_shared().is_ok().then_some(f)
        });
        *self.running.lock().unwrap() = held.await.ok().flatten();
    }

    pub fn router(self: &Arc<Self>) -> Router {
        Router::new()
            .route("/", get(status))
            .route("/start", post(start))
            .route("/stop", post(stop))
            .route("/check", post(check))
            .route("/firewall", post(firewall))
            .route("/video", get(video_udp))
            .with_state(self.clone())
    }

    fn cloudflared_path(&self) -> Option<PathBuf> {
        if let Some(p) = self.cfg.cloudflared.as_ref().and_then(|c| c.path.clone()) {
            return p.is_file().then_some(p);
        }
        let exe = if cfg!(windows) {
            "cloudflared.exe"
        } else {
            "cloudflared"
        };
        let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
            .map(|p| std::env::split_paths(&p).collect())
            .unwrap_or_default();
        if let Some(d) = std::env::current_exe()
            .ok()
            .and_then(|e| e.parent().map(Path::to_path_buf))
        {
            dirs.push(d);
        }
        dirs.into_iter().map(|d| d.join(exe)).find(|p| p.is_file())
    }

    fn upstream(&self) -> Result<String, String> {
        let ip = match self.cfg.own_domain.as_ref().and_then(|o| o.upstream) {
            Some(ip) => ip,
            None if !self.facts.bind.is_unspecified() => self.facts.bind,
            // The LAN's address, as the join list ranks them (not a VPN's or a virtual switch's).
            None => crate::joins::rank(heat3d_session::tls::local_ips(), &crate::joins::adapters(), None)
                .into_iter()
                .find(|a| a.is_ipv4() && !a.is_loopback() && heat3d_session::lan::is_local(*a))
                .ok_or("no local network address for the proxy to reach")?,
        };
        if self.facts.bind.is_loopback() && !ip.is_loopback() {
            return Err("the server listens on this machine only: start it on the local network (--bind 0.0.0.0) for the proxy to reach it".into());
        }
        Ok(SocketAddr::new(ip, self.facts.port).to_string())
    }

    async fn status_json(&self) -> serde_json::Value {
        let now = self.now.lock().await;
        serde_json::json!({
            "phase": now.phase,
            "mode": now.mode,
            "url": now.url,
            "checks": now.checks,
            "error": now.error,
            "needsAddress": now.needs_address,
            "modes": {
                "own-domain": { "available": self.cfg.own_domain.is_some(), "url": self.cfg.own_domain.as_ref().map(|o| o.url.clone()), "showsAddress": true },
                "cloudflare": { "available": self.cloudflared_path().is_some(), "named": self.cfg.cloudflared.as_ref().and_then(|c| c.tunnel.as_ref()).is_some(), "showsAddress": false },
                "port-forward": { "available": self.facts.expose, "url": self.cfg.port_forward.as_ref().and_then(|p| p.url.clone()), "port": self.facts.port, "showsAddress": true },
                "direct": {
                    "available": self.facts.tls && !self.facts.bind.is_loopback(),
                    "showsAddress": true,
                    "port": self.facts.port,
                    "certChoices": self.cert_choices(),
                    "certificate": self.cfg.direct.as_ref().and_then(|d| d.certificate).unwrap_or_default(),
                    "platform": crate::firewall::platform(),
                    "firewallLeft": crate::direct::firewall_left(&self.facts.state_dir).into_iter().map(|(_, p)| p).collect::<Vec<_>>(),
                    "duckdnsToken": self.duckdns_token_kept(),
                    "lan": crate::direct::lan_v4().first().map(|a| a.to_string()),
                },
            },
            "direct": now.direct,
        })
    }

    /// Where the DuckDNS token the host entered once is kept (readable by this user only).
    fn duckdns_token_file(&self) -> PathBuf {
        self.facts.state_dir.join("acme").join("duckdns-token")
    }

    /// Whether a DuckDNS token is at hand (entered once, or in the local configuration or the environment).
    fn duckdns_token_kept(&self) -> bool {
        let configured = self.cfg.direct.as_ref().and_then(|d| d.acme.as_ref()).and_then(|a| a.duckdns.as_ref()).is_some_and(|d| d.token.is_some() || d.token_file.is_some());
        configured || self.duckdns_token_file().is_file() || std::env::var_os("HEAT3D_DUCKDNS_TOKEN").is_some()
    }

    /// The certificates the host may pick for Direct: a name only when the local configuration names one.
    fn cert_choices(&self) -> Vec<crate::acme::CertKind> {
        use crate::acme::CertKind;
        let acme = self.cfg.direct.as_ref().and_then(|d| d.acme.clone()).unwrap_or_default();
        let mut v = vec![CertKind::SelfSigned, CertKind::Ip];
        if acme.domain.is_some() {
            v.push(CertKind::Domain);
        }
        if acme.duckdns.is_some() {
            v.push(CertKind::Duckdns);
        }
        v
    }

    async fn go(self: &Arc<Self>, req: &StartReq) -> Result<(String, Vec<Check>), String> {
        if self.control.get().is_some_and(|c| c.waiting().is_some()) {
            return Err(heat3d_session::server::KEPT_WAITS.into());
        }
        match req.mode {
            Mode::Direct => self.go_direct(req).await,
            Mode::OwnDomain => {
                let od = self
                    .cfg
                    .own_domain
                    .clone()
                    .ok_or("no own domain in the local configuration")?;
                if !self.facts.tls {
                    return Err("the proxy needs the server on TLS (drop --plain-http)".into());
                }
                let up = self.upstream()?;
                if !up.starts_with("127.") {
                    // A proxy on another machine reaches this one's network address.
                    if let Some(c) = self.control.get() {
                        c.open_lan().await?;
                    }
                }
                let stdin = self
                    .facts
                    .cert_file
                    .as_ref()
                    .and_then(|f| std::fs::read(f).ok())
                    .ok_or("the server's certificate is missing")?;
                run(&od.start, &up, Some(&stdin), Duration::from_secs(90))
                    .await
                    .map_err(|e| format!("starting the proxy: {e}"))?;
                let url = od.url.trim_end_matches('/').to_string();
                let mut checks = Vec::new();
                if let Some(via) = od.check_via {
                    checks.push(self_test("proxy", &url, Some(via), 15).await);
                }
                checks.push(
                    self_test("public", &url, None, if checks.is_empty() { 15 } else { 4 }).await,
                );
                Ok((url, checks))
            }
            Mode::Cloudflare => {
                let exe = self
                    .cloudflared_path()
                    .ok_or("cloudflared not found (put it on the PATH or next to 3dheat)")?;
                let scheme = if self.facts.tls { "https" } else { "http" };
                let origin = format!("{scheme}://127.0.0.1:{}", self.facts.port);
                let named = self.cfg.cloudflared.clone().unwrap_or_default();
                let mut cmd = tokio::process::Command::new(&exe);
                cmd.arg("tunnel").arg("--no-autoupdate");
                if self.facts.tls {
                    // The last hop is this machine's loopback, to its self-signed certificate.
                    cmd.arg("--no-tls-verify");
                }
                match &named.tunnel {
                    Some(t) => {
                        cmd.args(["run", "--url", &origin, t]);
                    }
                    None => {
                        cmd.args(["--url", &origin]);
                    }
                }
                cmd.stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::piped())
                    .stderr(std::process::Stdio::piped())
                    .kill_on_drop(true);
                let mut child = cmd.spawn().map_err(|e| format!("cloudflared: {e}"))?;
                let url = match (&named.tunnel, &named.hostname) {
                    (Some(_), Some(h)) => format!("https://{}", h.trim_end_matches('/')),
                    (Some(_), None) => {
                        return Err(
                            "a named tunnel needs its hostname in the local configuration".into(),
                        )
                    }
                    (None, _) => wait_quick_url(&mut child).await?,
                };
                // From now on loopback's CF-Connecting-IP names the visitor.
                if let Some(c) = self.control.get() {
                    c.set_proxies(TrustedProxies {
                        cloudflared: true,
                        ..self.facts.base.clone()
                    });
                }
                self.now.lock().await.tunnel = Some(child);
                let checks = vec![self_test("public", &url, None, 40).await];
                Ok((url, checks))
            }
            Mode::PortForward => {
                if !self.facts.expose {
                    return Err("start the server with --expose-internet (and forward the port on your router) for this".into());
                }
                let url = self
                    .cfg
                    .port_forward
                    .as_ref()
                    .and_then(|p| p.url.clone())
                    .unwrap_or_default();
                let checks = if url.is_empty() {
                    vec![]
                } else {
                    vec![self_test("public", url.trim_end_matches('/'), None, 6).await]
                };
                Ok((url.trim_end_matches('/').to_string(), checks))
            }
        }
    }

    /// Stops whatever is public; quiet when nothing is.
    pub async fn shut(&self) {
        let (mode, tunnel) = {
            let mut now = self.now.lock().await;
            let m = now.mode.take();
            now.phase = "off";
            now.url = None;
            now.checks.clear();
            now.error = None;
            now.direct = None;
            (m, now.tunnel.take())
        };
        if let Some(mut t) = tunnel {
            let _ = t.kill().await;
        }
        if let Some(c) = self.control.get() {
            c.set_proxies(self.facts.base.clone());
        }
        // Direct: the internet shut out first, then the router's forward and pinhole removed.
        for h in [self.renewer.lock().unwrap().take(), self.watcher.lock().unwrap().take()].into_iter().flatten() {
            h.abort();
        }
        if let Some(c) = self.control.get() {
            let _ = c.set_open(false);
            if self.issued.lock().await.take().is_some() {
                let _ = c.set_public_tls(None);
            }
        }
        if let Some(o) = self.opened.lock().await.take() {
            let _ = heat3d_video::host().set_public_udp(None);
            if let Err(e) = o.close().await {
                eprintln!("3dheat: closing the router's forward: {e} (it ends with its lease)");
            }
        }
        if let Some(port) = self.firewall_added.lock().await.take() {
            match crate::firewall::remove(port).await {
                Ok(()) => crate::direct::forget(&crate::direct::state_file(&self.facts.state_dir), |s| matches!(s, crate::direct::Saved::Firewall { port: p, .. } if *p == port)),
                Err(e) => eprintln!("3dheat: the Windows firewall rule for port {port} stays: {e}"),
            }
        }
        if mode == Some(Mode::OwnDomain) {
            if let Some(od) = &self.cfg.own_domain {
                if let Err(e) = run(&od.stop, "", None, Duration::from_secs(60)).await {
                    eprintln!("3dheat: stopping the proxy: {e}");
                }
            }
        }
    }
}

impl Public {
    /// Direct (router): the router asked for the address and the forward, the
    /// internet let in (TLS only), the certificate picked, the way in tested.
    async fn go_direct(self: &Arc<Self>, req: &StartReq) -> Result<(String, Vec<Check>), String> {
        use crate::acme::CertKind;
        use crate::direct;
        if !req.consent {
            return Err("Direct needs the host's OK first".into());
        }
        if !self.facts.tls {
            return Err("Direct needs the server on TLS (drop --plain-http)".into());
        }
        if self.facts.bind.is_loopback() {
            return Err("the server listens on this machine only: start it on the local network (--bind 0.0.0.0) for the router to reach it".into());
        }
        // The host's own internet name (DynDNS): where guests go, whatever the router says.
        let name = match req.name.as_deref().map(|n| n.trim().trim_end_matches('.').to_ascii_lowercase()).filter(|n| !n.is_empty()) {
            Some(n) if !crate::acme::valid_name(&n) => return Err(format!("\"{n}\" is not an internet name (one like yourname.duckdns.org)")),
            n => n,
        };
        // The name's address first, from this PC's own DNS (nobody else is asked): a wrong name changes nothing on the router.
        let named = match &name {
            Some(n) => Some(resolve_v4(n).await.map_err(|e| format!("{n} has no address on the internet ({e}): check the name"))?),
            None => None,
        };
        // The address the host typed (when the router does not say it): an internet address only.
        let typed = match req.address.as_deref().map(str::trim).filter(|a| !a.is_empty()) {
            None => None,
            Some(a) => Some(typed_address(a)?),
        };
        let control = self.control.get().cloned().ok_or("the server is not running yet")?;
        // The router forwards to this machine's network address: the server listens there from now on.
        control.open_lan().await?;
        let mut cfg = self.cfg.direct.clone().unwrap_or_default();
        if let Some(p) = req.public_port.filter(|p| *p > 0) {
            cfg.external_port = Some(p);
        }
        // A router that does not answer or refuses is no failure: a forward by hand works too.
        let opened = direct::open_with(&cfg, self.facts.port, &self.facts.state_dir, true).await?;
        let shared = opened.v4_shared;
        let router_v4 = opened.external_v4;
        let router_error = opened.router_error.clone();
        let lan = opened.router.as_ref().map(|r| r.local()).or_else(|| direct::lan_v4().first().copied());
        // Where guests go: the host's name, else what the router says (forwarded by it, or by hand
        // when it refused; the router's answer is the fresh one), else the address the host typed,
        // else this machine's IPv6 address (opened in the router's firewall by hand).
        let by_hand = router_v4.filter(|r| direct::is_public_v4(*r)).map(IpAddr::V4);
        let auto = match opened.address() {
            Some(IpAddr::V6(_)) if opened.v6 == direct::V6::Manual => by_hand.or(typed).or(opened.address()),
            Some(a) => Some(a),
            None => by_hand,
        };
        let addr = named.map(IpAddr::V4).or(auto).or(typed);
        let from_typed = name.is_none() && typed.is_some() && addr == typed;
        // Members' video may come over UDP on the same port number where the router forwards it
        // (UPnP did, or the host by hand); the browser falls back to the TCP port by itself.
        if let Err(e) = heat3d_video::host().set_public_udp(Some(self.facts.port)) {
            eprintln!("3dheat: {e}; members' video over the internet goes over TCP");
        }
        *self.opened.lock().await = Some(opened);
        let mut checks = Vec::new();
        if let (Some(n), Some(a)) = (&name, named) {
            if let Some(r) = router_v4.filter(|r| direct::is_public_v4(*r)) {
                let ok = r == a;
                let detail = if ok { String::new() } else { format!("{n} points at {a}, but your router's internet address is {r}: the name is not up to date (your router or your DynDNS service keeps it current)") };
                checks.push(Check { what: "name", ok, detail });
            }
        }
        let Some(addr) = addr else {
            if !shared {
                self.now.lock().await.needs_address = true;
            }
            return Err(if shared {
                "your router's own internet address is shared with other customers (carrier-grade NAT) and this machine has no IPv6 address: guests cannot reach it this way. Use the Cloudflare tunnel instead".into()
            } else {
                "your router did not say your internet address. Type it in below: your router's settings page shows it (often as \"WAN\" or \"public IP\")".into()
            });
        };
        control.set_open(true)?;
        // The certificate: for the host's name (DuckDNS: its token, entered once), else as configured.
        let mut acme_cfg = cfg.acme.clone().unwrap_or_default();
        let token_file = self.duckdns_token_file();
        let given = req.duckdns_token.as_deref().map(str::trim).filter(|t| !t.is_empty());
        if let Some(t) = given {
            if !t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
                return Err("the DuckDNS token looks wrong (copy it from your duckdns.org page)".into());
            }
            crate::acme::write_private(&token_file, t.as_bytes())?;
        }
        let mut missing_token = false;
        let mut other_name = false;
        let kind = match &name {
            Some(n) if n.ends_with(".duckdns.org") => {
                let same = acme_cfg.duckdns.as_ref().filter(|d| d.names().1 == *n).cloned();
                let kept = token_file.is_file().then(|| token_file.clone());
                let (token, file) = match (given, same) {
                    (Some(_), _) => (None, kept),
                    (None, Some(d)) => (d.token, d.token_file.or(kept)),
                    (None, None) => (None, kept),
                };
                missing_token = token.is_none() && file.is_none() && std::env::var_os("HEAT3D_DUCKDNS_TOKEN").is_none();
                acme_cfg.duckdns = Some(crate::acme::DuckDns { domain: n.clone(), token, token_file: file });
                CertKind::Duckdns
            }
            // Another name: a certificate only for the own domain the local configuration names (it
            // needs port 80 forwarded for the CA's check); else the server's own, said plainly.
            Some(n) if acme_cfg.domain.as_deref().map(|d| d.trim().trim_end_matches('.').to_ascii_lowercase()) == Some(n.clone()) => CertKind::Domain,
            Some(_) => {
                other_name = true;
                CertKind::SelfSigned
            }
            None => req.cert.or(cfg.certificate).unwrap_or_default(),
        };
        *self.acme_now.lock().unwrap() = Some(acme_cfg);
        let base_fp = self.fingerprint.get().cloned().unwrap_or_default();
        let mut cert = CertView { kind: CertKind::SelfSigned, fingerprint: Some(base_fp.clone()), until: self.facts.cert_file.as_ref().and_then(|f| std::fs::read(f).ok()).and_then(|b| heat3d_session::tls::not_after_of_pem(&b)).map(ms_of), ..Default::default() };
        if missing_token {
            cert.error = Some("no DuckDNS token yet: enter it once (from your duckdns.org page) for a certificate guests' browsers trust; until then they see a warning".into());
        } else if other_name {
            cert.error = Some("a trusted certificate comes by itself for a DuckDNS name; for another name set it up as your own domain (docs: Direct, the certificate guests see); until then guests' browsers warn".into());
        } else if kind != CertKind::SelfSigned {
            match self.certificate(kind).await {
                Ok(i) => {
                    control.set_public_tls(Some((&i.cert_pem, &i.key_pem, i.name())))?;
                    cert = CertView { kind, subject: Some(i.subject.clone()), until: Some(ms_of(i.not_after)), fingerprint: Some(i.fingerprint.clone()), trusted: true, error: None };
                    *self.issued.lock().await = Some(i);
                }
                Err(e) => cert.error = Some(e),
            }
        }
        let cert_name = self.issued.lock().await.as_ref().and_then(|i| i.name());
        // The router's own address on the LAN (its settings page), from the adapter that reaches it.
        let gateway = lan.and_then(|a| crate::joins::adapters().into_iter().find(|ad| ad.ips.contains(&IpAddr::V4(a)))).and_then(|ad| ad.gateway).filter(|g| !g.is_unspecified()).map(|g| g.to_string());
        let (port, mut view) = {
            let g = self.opened.lock().await;
            let o = g.as_ref().ok_or("closed while starting")?;
            // Over IPv4 guests reach the router's port (forwarded by it or by hand); over IPv6 this PC's own.
            let port = if addr.is_ipv4() { o.port } else { self.facts.port };
            let view = DirectView {
                address: Some(addr.to_string()),
                port,
                how: o.forward.as_ref().map(|f| f.how),
                until: o.until().map(ms_of),
                v4: o.external_v4.map(|a| a.to_string()),
                v4_shared: shared,
                v6: (!o.v6_addrs.is_empty()).then_some(o.v6),
                v6_address: o.v6_addrs.first().map(|a| a.to_string()),
                typed: from_typed,
                previous_address: None,
                address_changed: None,
                cert,
                firewall: FirewallView { platform: crate::firewall::platform(), added: crate::firewall::present(self.facts.port).await, hint: crate::firewall::hint(self.facts.port) },
                renew_error: None,
                name: name.clone(),
                router_error: router_error.clone(),
                lan: lan.map(|a| SocketAddr::new(IpAddr::V4(a), self.facts.port).to_string()),
                gateway,
                manual_ok: false,
            };
            (port, view)
        };
        let host = match (&name, &cert_name, addr) {
            (Some(n), _, _) => n.clone(),
            (None, Some(n), _) => n.clone(),
            (None, None, IpAddr::V6(a)) => format!("[{a}]"),
            (None, None, IpAddr::V4(a)) => a.to_string(),
        };
        let url = format!("https://{host}:{port}");
        if let Some(e) = &router_error {
            let to = view.lan.clone().unwrap_or_else(|| format!("this PC:{}", self.facts.port));
            checks.push(Check { what: "router", ok: false, detail: format!("{e}. Forward port {port} on your router to {to} by hand; a forward already in place works too.") });
        }
        checks.extend(self.direct_checks(addr, port, name.as_deref().or(cert_name.as_deref())).await);
        if router_error.is_some() {
            // A forward by hand: remembered once it is seen working, so the panel does not ask again.
            let works = checks.iter().any(|c| c.what == "public" && c.ok);
            if let (true, Some(l)) = (works, view.lan.as_deref()) {
                manual_remember(&self.facts.state_dir, port, l);
            }
            view.manual_ok = works || manual_remembered(&self.facts.state_dir, port, view.lan.as_deref());
        }
        let watch = name.is_none() && !from_typed && addr.is_ipv4();
        self.now.lock().await.direct = Some(view);
        let every = Duration::from_secs(cfg.address_check_secs.unwrap_or(60).clamp(1, 3600));
        self.renew_later(cfg);
        if watch {
            self.watch_address(every);
        }
        Ok((url, checks))
    }

    /// The way in tested again (the panel's Test button): the address and port Direct shows.
    pub async fn recheck(&self) -> Result<(), String> {
        let (addr, port, name) = {
            let now = self.now.lock().await;
            let d = now.direct.as_ref().ok_or("the session is not open to the internet")?;
            let addr: IpAddr = d.address.as_deref().and_then(|a| a.parse().ok()).ok_or("no address to test")?;
            (addr, d.port, d.name.clone().or_else(|| d.cert.subject.clone().filter(|s| s.parse::<IpAddr>().is_err())))
        };
        let fresh = self.direct_checks(addr, port, name.as_deref()).await;
        let works = fresh.iter().any(|c| c.what == "public" && c.ok);
        let mut now = self.now.lock().await;
        now.checks.retain(|c| c.what != "public");
        now.checks.extend(fresh.into_iter().filter(|c| c.what == "public"));
        if let Some(d) = now.direct.as_mut().filter(|d| d.router_error.is_some()) {
            if let (true, Some(l)) = (works, d.lan.as_deref()) {
                manual_remember(&self.facts.state_dir, port, l);
                d.manual_ok = true;
            }
        }
        Ok(())
    }

    /// The certificate for Direct: the one kept while it is good, else a new one from the CA.
    async fn certificate(&self, kind: crate::acme::CertKind) -> Result<crate::acme::Issued, String> {
        use crate::acme::{self, CertKind, Reach};
        let acme_cfg = self.acme_now.lock().unwrap().clone().or_else(|| self.cfg.direct.as_ref().and_then(|d| d.acme.clone())).unwrap_or_default();
        let g = self.opened.lock().await;
        let o = g.as_ref().ok_or("nothing open")?;
        let public_v4 = o.external_v4.filter(|a| crate::direct::is_public_v4(*a) && o.forward.is_some());
        let subject = acme::subject(kind, &acme_cfg, if kind == CertKind::Ip { public_v4.map(IpAddr::V4) } else { o.address() })?;
        if let Some(i) = acme::stored(&self.facts.state_dir, kind, &subject) {
            return Ok(i);
        }
        let record = crate::direct::state_file(&self.facts.state_dir);
        let reach = match (acme_cfg.challenge_listen, &o.router, kind) {
            (Some(a), _, _) => Reach::Listen(a),
            (None, _, CertKind::Duckdns) => Reach::Listen(SocketAddr::from(([0, 0, 0, 0], 0))),
            (None, Some(r), _) => Reach::Router { router: r, record: &record },
            (None, None, _) => return Err("the certificate check needs port 80, and no router answered to open it".into()),
        };
        acme::issue(kind, &acme_cfg, &self.facts.state_dir, &subject, public_v4, reach).await
    }

    /// The router lists the forward; the public address answers with this server's certificate.
    async fn direct_checks(&self, addr: IpAddr, port: u16, name: Option<&str>) -> Vec<Check> {
        let mut checks = Vec::new();
        {
            let g = self.opened.lock().await;
            if let Some((r, f)) = g.as_ref().and_then(|o| Some((o.router.as_ref()?, o.forward.as_ref()?))) {
                if let Some(ok) = crate::direct::listed(r, f.external_port, f.internal).await {
                    checks.push(Check { what: "router", ok, detail: if ok { String::new() } else { "the router does not list the forward".into() } });
                }
            }
        }
        let mut fps: Vec<String> = self.fingerprint.get().cloned().into_iter().collect();
        if let Some(i) = self.issued.lock().await.as_ref() {
            fps.push(i.fingerprint.clone());
        }
        if addr.is_ipv6() {
            // This machine reaches its own IPv6 address without the router: a test here proves nothing.
            let manual = self.opened.lock().await.as_ref().is_some_and(|o| o.v6 == crate::direct::V6::Manual);
            if manual {
                checks.push(Check { what: "public", ok: false, detail: "the router's IPv6 firewall may block guests and cannot be tested from this machine; open the port for this address in the router, or ask a friend to try the link".into() });
            }
            return checks;
        }
        let via = self.cfg.direct.as_ref().and_then(|d| d.check_via).unwrap_or(addr);
        let r = crate::probe::probe(SocketAddr::new(via, port), name, &fps, Duration::from_secs(8)).await;
        checks.push(match r {
            Ok(v) => Check { what: "public", ok: true, detail: v },
            // Not every router lets a connection from inside reach its own public address ("hairpin NAT").
            Err(e) => Check { what: "public", ok: false, detail: format!("could not be reached from this PC ({e}). Many routers do not let a PC reach its own internet address from inside (no \"hairpin NAT\"), so this can fail even when guests get in: ask someone outside your network (a phone on mobile data) to open the link") },
        });
        checks
    }

    /// Home addresses change: the router is asked for its public address every `every` while
    /// Direct is on (it answers on the local network; nobody else is asked). A new one becomes the
    /// address and the link; the old one is kept for the panel ("your address changed").
    fn watch_address(self: &Arc<Self>, every: Duration) {
        let me = self.clone();
        let h = tokio::spawn(async move {
            loop {
                tokio::time::sleep(every).await;
                let Some(router) = me.opened.lock().await.as_ref().and_then(|o| o.router.clone()) else { return };
                let Ok(v4) = crate::direct::external_v4(&router).await else { continue };
                if !crate::direct::is_public_v4(v4) {
                    continue;
                }
                if let Some(o) = me.opened.lock().await.as_mut() {
                    o.external_v4 = Some(v4);
                }
                let mut now = me.now.lock().await;
                let Some(d) = now.direct.as_mut() else { return };
                d.v4 = Some(v4.to_string());
                let fresh = v4.to_string();
                if d.address.as_deref() == Some(fresh.as_str()) {
                    continue;
                }
                d.previous_address = d.address.replace(fresh);
                d.address_changed = Some(crate::direct::now_ms());
                let port = d.port;
                now.url = Some(format!("https://{v4}:{port}"));
                eprintln!("3dheat: the router's internet address changed; invite links made before it no longer reach this PC");
            }
        });
        if let Some(old) = self.watcher.lock().unwrap().replace(h.abort_handle()) {
            old.abort();
        }
    }

    /// Renews the forward (at half its lease) and the certificate (with a third of its life left) while Direct is on.
    fn renew_later(self: &Arc<Self>, cfg: crate::direct::DirectLocal) {
        let me = self.clone();
        let every = cfg.lease_minutes.map(|m| Duration::from_secs(m.clamp(5, 24 * 60) as u64 * 30)).unwrap_or(crate::direct::LEASE / 2);
        let h = tokio::spawn(async move {
            loop {
                tokio::time::sleep(every.min(Duration::from_secs(3600))).await;
                let (err, until) = {
                    let mut g = me.opened.lock().await;
                    let Some(o) = g.as_mut() else { return };
                    let r = o.renew(&cfg).await;
                    (r.err(), o.until().map(ms_of))
                };
                let due = me.issued.lock().await.as_ref().map(|i| (i.kind, i.due()));
                let mut cert_err = None;
                if let Some((kind, true)) = due {
                    match me.certificate(kind).await {
                        Ok(i) => {
                            if let Some(c) = me.control.get() {
                                if let Err(e) = c.set_public_tls(Some((&i.cert_pem, &i.key_pem, i.name()))) {
                                    cert_err = Some(e);
                                }
                            }
                            let mut now = me.now.lock().await;
                            if let Some(d) = now.direct.as_mut() {
                                d.cert.until = Some(ms_of(i.not_after));
                                d.cert.fingerprint = Some(i.fingerprint.clone());
                            }
                            drop(now);
                            *me.issued.lock().await = Some(i);
                        }
                        Err(e) => cert_err = Some(format!("renewing the certificate: {e}")),
                    }
                }
                let mut now = me.now.lock().await;
                if let Some(d) = now.direct.as_mut() {
                    d.until = until;
                    d.renew_error = err.or(cert_err);
                }
            }
        });
        if let Some(old) = self.renewer.lock().unwrap().replace(h.abort_handle()) {
            old.abort();
        }
    }
}

/// Runs a configured command (`{upstream}` filled in), its input `stdin`; the error in a line.
async fn run(
    argv: &[String],
    upstream: &str,
    stdin: Option<&[u8]>,
    limit: Duration,
) -> Result<(), String> {
    let Some((exe, args)) = argv.split_first() else {
        return Err("no command configured".into());
    };
    let args: Vec<String> = args
        .iter()
        .map(|a| a.replace("{upstream}", upstream))
        .collect();
    let mut cmd = tokio::process::Command::new(exe);
    cmd.args(&args)
        .stdin(if stdin.is_some() {
            std::process::Stdio::piped()
        } else {
            std::process::Stdio::null()
        })
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    cmd.stdout(std::process::Stdio::null());
    let mut child = cmd.spawn().map_err(|e| format!("{exe}: {e}"))?;
    if let (Some(data), Some(mut w)) = (stdin, child.stdin.take()) {
        let _ = w.write_all(data).await;
        drop(w);
    }
    // Its error stream, read alongside (a process it leaves running may hold the pipe open: not waited for).
    let mut err_pipe = child.stderr.take();
    let reader = tokio::spawn(async move {
        use tokio::io::AsyncReadExt;
        let mut buf = Vec::new();
        if let Some(e) = err_pipe.as_mut() {
            let _ = e.take(64 * 1024).read_to_end(&mut buf).await;
        }
        buf
    });
    let status = tokio::time::timeout(limit, child.wait())
        .await
        .map_err(|_| "timed out".to_string())?
        .map_err(|e| e.to_string())?;
    if status.success() {
        reader.abort();
        return Ok(());
    }
    let err = tokio::time::timeout(Duration::from_secs(2), reader)
        .await
        .ok()
        .and_then(|r| r.ok())
        .unwrap_or_default();
    let err = String::from_utf8_lossy(&err);
    Err(err
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("failed")
        .chars()
        .take(200)
        .collect())
}

/// The quick tunnel's address from cloudflared's log lines.
pub fn quick_url(line: &str) -> Option<String> {
    let i = line.find("https://")?;
    let url: String = line[i..]
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '/' | '.' | '-'))
        .collect();
    let host = url.strip_prefix("https://")?;
    (host.ends_with(".trycloudflare.com")
        && host.len() > ".trycloudflare.com".len()
        && !host.starts_with("api."))
    .then_some(url)
}

async fn wait_quick_url(child: &mut tokio::process::Child) -> Result<String, String> {
    use tokio::io::AsyncBufReadExt;
    let (Some(err), Some(out)) = (child.stderr.take(), child.stdout.take()) else {
        return Err("cloudflared: no output".into());
    };
    let (tx, mut rx) = tokio::sync::mpsc::channel::<String>(1);
    for stream in [
        Box::new(err) as Box<dyn tokio::io::AsyncRead + Unpin + Send>,
        Box::new(out),
    ] {
        let tx = tx.clone();
        tokio::spawn(async move {
            let mut lines = tokio::io::BufReader::new(stream).lines();
            let mut sent = false;
            // Read on to the end, so cloudflared never blocks on a full pipe.
            while let Ok(Some(l)) = lines.next_line().await {
                if !sent {
                    if let Some(u) = quick_url(&l) {
                        let _ = tx.send(u).await;
                        sent = true;
                    }
                }
            }
        });
    }
    drop(tx);
    match tokio::time::timeout(Duration::from_secs(40), rx.recv()).await {
        Ok(Some(u)) => Ok(u),
        _ => Err("cloudflared gave no address (is the internet reachable?)".into()),
    }
}

/// Fetches `<url>/session.json` (through `via` when given) until it answers as a 3DHeat server or `secs` pass.
async fn self_test(what: &'static str, url: &str, via: Option<SocketAddr>, secs: u64) -> Check {
    let end = tokio::time::Instant::now() + Duration::from_secs(secs);
    loop {
        let last = match fetch_info(url, via).await {
            Ok(()) => {
                return Check {
                    what,
                    ok: true,
                    detail: String::new(),
                }
            }
            Err(e) => e,
        };
        if tokio::time::Instant::now() + Duration::from_secs(2) > end {
            return Check {
                what,
                ok: false,
                detail: last,
            };
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

/// One fetch with the system's `curl` (Windows 10 and later, macOS and Linux have it): the certificate is checked.
async fn fetch_info(url: &str, via: Option<SocketAddr>) -> Result<(), String> {
    let mut cmd = tokio::process::Command::new("curl");
    cmd.args(["-sS", "--max-time", "8", "-H", "Accept: application/json"]);
    if let Some(v) = via {
        let host = url.strip_prefix("https://").unwrap_or(url);
        let host = host.split('/').next().unwrap_or(host);
        let (name, port) = match host.rsplit_once(':') {
            Some((n, p)) => (n.to_string(), p.to_string()),
            None => (host.to_string(), "443".into()),
        };
        cmd.arg("--resolve")
            .arg(format!("{name}:{port}:{}", v.ip()));
    }
    cmd.arg(format!("{url}/session.json"))
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true);
    let out = tokio::time::timeout(Duration::from_secs(10), cmd.output())
        .await
        .map_err(|_| "timed out".to_string())?
        .map_err(|e| format!("curl: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(err.trim().chars().take(160).collect());
    }
    let v: serde_json::Value =
        serde_json::from_slice(&out.stdout).map_err(|_| "not a 3DHeat server".to_string())?;
    if v["app"] == "3dheat" {
        Ok(())
    } else {
        Err("not a 3DHeat server".into())
    }
}

fn json(v: serde_json::Value) -> Response {
    (
        [
            (header::CONTENT_TYPE, "application/json"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        v.to_string(),
    )
        .into_response()
}

async fn status(State(p): State<Arc<Public>>) -> Response {
    json(p.status_json().await)
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartReq {
    pub mode: Mode,
    /// Direct: the host read what it opens and agreed. Nothing is asked of the router without it.
    #[serde(default)]
    pub consent: bool,
    /// Direct: the public address, typed by the host when the router does not say it.
    #[serde(default)]
    pub address: Option<String>,
    /// Direct: the certificate guests are shown (default: the local configuration's, else self-signed).
    #[serde(default)]
    pub cert: Option<crate::acme::CertKind>,
    /// Direct: the host's own internet name (DynDNS) guests use; the router is still asked to
    /// forward, and when it does not, a forward by hand does the same.
    #[serde(default)]
    pub name: Option<String>,
    /// Direct: the port on the router guests use (default: the server's).
    #[serde(default)]
    pub public_port: Option<u16>,
    /// Direct with a DuckDNS name: the account's token, kept (readable by this user only) for the
    /// certificate. Never logged.
    #[serde(default)]
    pub duckdns_token: Option<String>,
}

impl std::fmt::Debug for StartReq {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("StartReq").field("mode", &self.mode).field("consent", &self.consent).field("public_port", &self.public_port).finish_non_exhaustive()
    }
}

async fn start(State(p): State<Arc<Public>>, body: Bytes) -> Response {
    let Ok(req) = serde_json::from_slice::<StartReq>(&body) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    if req.mode == Mode::Direct && !req.consent {
        // Nothing on the router without the host's OK.
        return StatusCode::BAD_REQUEST.into_response();
    }
    {
        let mut now = p.now.lock().await;
        if now.phase == "starting" {
            return StatusCode::CONFLICT.into_response();
        }
        now.phase = "starting";
        now.error = None;
        now.needs_address = false;
        now.checks.clear();
    }
    // Started in the background: the host's browser asks for the status until it is on or failed.
    let task = p.clone();
    tokio::spawn(async move { task.begin(req).await });
    json(p.status_json().await)
}

impl Public {
    /// Goes public as `req` says and waits until it is on or failed (the headless server's `--direct`).
    pub async fn start_now(self: &Arc<Self>, req: StartReq) -> serde_json::Value {
        {
            let mut now = self.now.lock().await;
            now.phase = "starting";
            now.needs_address = false;
        }
        self.clone().begin(req).await;
        self.status_json().await
    }

    async fn begin(self: Arc<Self>, req: StartReq) {
        let mode = req.mode;
        let p = self;
        // Whatever was public before ends first (one way at a time).
        let prev = p.now.lock().await.mode;
        if prev.is_some() {
            p.shut().await;
            p.now.lock().await.phase = "starting";
        }
        let r = p.go(&req).await;
        {
            let mut now = p.now.lock().await;
            now.mode = Some(mode);
            match r {
                Ok((url, checks)) => {
                    if let Some(k) = p.keeper.get() {
                        k.set_extra(KEPT_PUBLIC, Some(req.kept()));
                    }
                    now.phase = "on";
                    now.url = Some(url).filter(|u| !u.is_empty());
                    now.checks = checks;
                    now.error = None;
                }
                Err(e) => {
                    now.phase = "failed";
                    now.error = Some(e);
                }
            }
        }
        // A start that failed leaves nothing running.
        if p.now.lock().await.phase == "failed" {
            let err = p.now.lock().await.error.clone();
            p.shut().await;
            let mut now = p.now.lock().await;
            now.phase = "failed";
            now.error = err;
        }
    }
}

/// The way in tested again from this PC (the panel's Test button).
async fn check(State(p): State<Arc<Public>>) -> Response {
    if let Err(e) = p.recheck().await {
        return (StatusCode::CONFLICT, e).into_response();
    }
    json(p.status_json().await)
}

/// An address the host typed: an internet address (IPv4, or IPv6 in or out of brackets), never one
/// of the local network's.
pub fn typed_address(a: &str) -> Result<IpAddr, String> {
    let ip: IpAddr = a
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .parse()
        .map_err(|_| format!("\"{a}\" is not an internet address (one looks like 203.0.113.25)"))?;
    let public = match ip {
        IpAddr::V4(v4) => crate::direct::is_public_v4(v4),
        IpAddr::V6(v6) => crate::direct::is_global_v6(v6),
    };
    if !public {
        return Err(format!("{ip} is an address inside your network, not your internet address (your router's settings page shows that one, often as \"WAN\" or \"public IP\")"));
    }
    Ok(ip)
}

/// The name's IPv4 address, from this machine's own resolver.
async fn resolve_v4(name: &str) -> Result<std::net::Ipv4Addr, String> {
    let found = tokio::time::timeout(Duration::from_secs(8), tokio::net::lookup_host((name, 443)))
        .await
        .map_err(|_| "the name lookup took too long".to_string())?
        .map_err(|e| e.to_string())?;
    found
        .filter_map(|a| match a.ip() {
            IpAddr::V4(v4) => Some(v4),
            IpAddr::V6(_) => None,
        })
        .next()
        .ok_or_else(|| "no IPv4 address".to_string())
}

async fn stop(State(p): State<Arc<Public>>) -> Response {
    // Stopped by the host: a session taken up again later stays private.
    if let Some(k) = p.keeper.get() {
        k.set_extra(KEPT_PUBLIC, None);
    }
    p.shut().await;
    json(p.status_json().await)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FirewallReq {
    /// Add our Windows firewall rule for the server's port (Windows asks for permission).
    #[serde(default)]
    add: bool,
    /// Remove the rules an earlier run left (Windows asks for permission).
    #[serde(default)]
    remove_left: bool,
    /// Add the video's UDP rule (this program, any UDP port; Windows asks for permission).
    #[serde(default)]
    video_udp: bool,
}

/// The video's faster way (UDP) as the host's panel shows it: members whose video comes over
/// TCP because UDP did not get through (on this network, from the internet), and whether our
/// Windows firewall rule for it is there.
async fn video_udp(State(_p): State<Arc<Public>>) -> Response {
    let (lan, internet) = heat3d_video::host().udp_blocked();
    // The rule is only looked up while someone's video is affected (netsh takes a moment).
    let rule = if lan + internet > 0 { crate::firewall::video_udp_present().await } else { false };
    json(serde_json::json!({ "platform": crate::firewall::platform(), "blocked": { "lan": lan, "internet": internet }, "rule": rule }))
}

/// The host's own firewall, for Direct: our Windows rule added (then the way in tested again), or earlier ones removed.
async fn firewall(State(p): State<Arc<Public>>, body: Bytes) -> Response {
    let Ok(req) = serde_json::from_slice::<FirewallReq>(&body) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let record = crate::direct::state_file(&p.facts.state_dir);
    let mut error = None;
    if req.remove_left {
        for (_, port) in crate::direct::firewall_left(&p.facts.state_dir) {
            if *p.firewall_added.lock().await == Some(port) {
                continue;
            }
            match crate::firewall::remove(port).await {
                Ok(()) => crate::direct::forget(&record, |s| matches!(s, crate::direct::Saved::Firewall { port: q, .. } if *q == port)),
                Err(e) => error = Some(e),
            }
        }
    }
    if req.add {
        let on = p.now.lock().await.direct.is_some();
        if !on {
            return StatusCode::CONFLICT.into_response();
        }
        let port = p.facts.port;
        let exe = std::env::current_exe().unwrap_or_default();
        // Written down first: a crash cannot leave the rule unknown.
        crate::direct::remember(&record, crate::direct::Saved::Firewall { rule: crate::firewall::rule_name(port), port });
        let r = if crate::firewall::present(port).await { Ok(()) } else { crate::firewall::add(port, &exe).await };
        match r {
            Ok(()) => {
                *p.firewall_added.lock().await = Some(port);
                let (addr, port, name) = {
                    let now = p.now.lock().await;
                    let d = now.direct.as_ref();
                    (d.and_then(|d| d.address.as_ref()?.parse::<IpAddr>().ok()), d.map(|d| d.port).unwrap_or(port), d.and_then(|d| d.cert.subject.clone()).filter(|s| s.parse::<IpAddr>().is_err()))
                };
                let checks = match addr {
                    Some(a) => p.direct_checks(a, port, name.as_deref()).await,
                    None => vec![],
                };
                let mut now = p.now.lock().await;
                if let Some(d) = now.direct.as_mut() {
                    d.firewall.added = true;
                }
                if !checks.is_empty() {
                    now.checks = checks;
                }
            }
            Err(e) => {
                crate::direct::forget(&record, |s| matches!(s, crate::direct::Saved::Firewall { port: q, .. } if *q == port));
                error = Some(e);
            }
        }
    }
    if req.video_udp {
        let exe = std::env::current_exe().unwrap_or_default();
        let r = if crate::firewall::video_udp_present().await { Ok(()) } else { crate::firewall::add_video_udp(&exe).await };
        if let Err(e) = r {
            error = Some(e);
        }
    }
    let mut v = p.status_json().await;
    v["firewallError"] = serde_json::json!(error);
    json(v)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_quick_tunnels_address_from_its_log() {
        let l = "2026-11-21T19:00:00Z INF |  https://brave-lion-sun-moon.trycloudflare.com                                 |";
        assert_eq!(
            quick_url(l).as_deref(),
            Some("https://brave-lion-sun-moon.trycloudflare.com")
        );
        assert_eq!(
            quick_url("INF Requesting new quick Tunnel on trycloudflare.com..."),
            None
        );
        assert_eq!(quick_url("see https://developers.cloudflare.com/x"), None);
        assert_eq!(quick_url("https://api.trycloudflare.com/tunnel"), None);
        assert_eq!(quick_url("https://.trycloudflare.com"), None);
    }

    #[test]
    fn the_local_configuration_reads_and_refuses_what_is_broken() {
        let dir =
            std::env::temp_dir().join(format!("heat3d-local-{}", heat3d_session::auth::token()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(LocalConfig::load(None, &dir).unwrap().own_domain.is_none());
        std::fs::write(
            dir.join("local.json"),
            r#"{ "trustedProxies": ["192.168.1.20"], "ownDomain": { "url": "https://x.example:8443", "start": ["a"], "stop": ["b"], "checkVia": "192.168.1.20:8443" } }"#,
        )
        .unwrap();
        let c = LocalConfig::load(None, &dir).unwrap();
        assert_eq!(c.trusted_proxies.len(), 1);
        assert_eq!(c.own_domain.unwrap().check_via.unwrap().port(), 8443);
        std::fs::write(
            dir.join("local.json"),
            r#"{ "trustedProxies": ["not an address"] }"#,
        )
        .unwrap();
        assert!(LocalConfig::load(None, &dir).is_err());
        assert!(LocalConfig::load(Some(&dir.join("none.json")), &dir).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

//! The session server's core: the part with the user's rights. It listens
//! on the port, keeps the files (the web build, what the host published,
//! uploads), mounts the native core's data API, writes the audit log, and
//! starts the **gateway** (`gateway.rs`), which does everything else: TLS,
//! HTTP, the WebSocket and the session's rules.
//!
//! With a sandbox (`ServeConfig::gateway`, what `3dheat serve` does) the
//! gateway is a locked-down process of its own (`heat3d-sandbox`): the core
//! accepts each TCP connection and relays its bytes over the channel
//! (`ipc.rs`), and serves the gateway's requests for files on streams of the
//! same channel, never trusting what they claim beyond what any member
//! could ask. Without one (tests, `--no-sandbox`) the gateway runs in this
//! process, the same code.
//!
//! By default only this machine and the local network get an answer; the
//! internet (expert mode) has to be asked for, and needs TLS.

use axum::body::Body;
use axum::extract::{ConnectInfo, Path, Query, Request, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use futures_util::StreamExt;
use hyper_util::rt::TokioIo;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::Write as _;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::sync::watch;
use tower::ServiceExt;
use tower_http::services::ServeFile;

use crate::auth;
use crate::gateway::{self, Gateway, GatewayConfig, HostLink, NetLimits, StartData};
use crate::ipc::Mux;
use crate::limits::PerIp;
use crate::proxy::TrustedProxies;
use crate::share::{self, Blocklist};
use crate::session::Config;
use crate::tls::{self, TlsMode};

pub use crate::gateway::{now_ms, MAX_BACKLOG, MAX_CLIENT_MSG, MAX_LOAD};

/// How to start the gateway as its own process: this program, with these arguments.
#[derive(Clone, Debug)]
pub struct GatewayCommand {
    pub exe: PathBuf,
    pub args: Vec<String>,
}

impl GatewayCommand {
    /// This very program, `gateway`: what `3dheat serve` (and the app) answer to.
    pub fn this_program() -> Result<Self, String> {
        Ok(Self {
            exe: std::env::current_exe().map_err(|e| format!("this program's path: {e}"))?,
            args: vec!["gateway".into()],
        })
    }
}

#[derive(Clone, Debug)]
pub struct ServeConfig {
    pub bind: SocketAddr,
    /// The web build (`dist/`); without it the server says how to make one.
    pub web_root: Option<PathBuf>,
    pub tls: TlsMode,
    /// Answer addresses outside the local network (expert mode; needs TLS).
    pub expose: bool,
    /// Origins besides the server's own allowed to open the WebSocket (a dev server).
    pub allow_origins: Vec<String>,
    /// The host's browser on this machine may take the host's place without the host
    /// address ("Host this session" in the panel; `gateway::host_claim`). On by default.
    pub local_claim: bool,
    /// Listen on this machine only (loopback, same port) until the host opens the
    /// session to the network (`Control::open_lan`): a session that is always there
    /// (the app's) reaches nobody, and Windows asks nothing, before the host invites.
    pub network_later: bool,
    pub session: Config,
    pub password: Option<String>,
    /// The host's token; a random one when none.
    pub host_token: Option<String>,
    /// Where the certificate, published uploads and the audit log are kept.
    pub state_dir: PathBuf,
    /// Files published for download from the start (the first one is the session's data).
    pub publish: Vec<PathBuf>,
    /// An upload the host publishes, at most, bytes.
    pub max_upload: u64,
    /// More services under paths of their own (`3dheat serve` mounts the native
    /// core's data API at `/v1`, crates/server). Members reach them with their
    /// token, by POST, with a member's rights only.
    pub mount: Vec<(String, Router)>,
    /// Services for the host's own browser only (`3dheat serve` mounts its local
    /// usage statistics at `/__heat3d/usage`): the gateway forwards them with the
    /// host's token only; they see such a request as from this machine.
    pub host_mount: Vec<(String, Router)>,
    /// Services for joined members that need to know who asks (the video fallback's
    /// signalling at `/__heat3d/video`): the gateway forwards them with a member's token
    /// only, naming member, role, the role's video limit and the member's address.
    pub member_mount: Vec<(String, Router)>,
    /// The network's limits.
    pub limits: NetLimits,
    /// The gateway as a locked-down process of its own; None: in this process.
    pub gateway: Option<GatewayCommand>,
    /// Reverse proxies and tunnels trusted to name the client (`proxy.rs`);
    /// `Running::set_proxies` changes it while the server runs.
    pub proxies: TrustedProxies,
    /// The catalogue folder the host may share items of, and what is blocked (`share.rs`); None: no sharing.
    pub share: Option<ShareConfig>,
    /// Where the session's lasting part is kept while it runs (`Keeper`): a server started with a
    /// file written within `KEEP_FOR` takes that session up again (the app's session after a restart
    /// or a crash: members, invites, bans, the password, and whether it was open to the network).
    pub keep_file: Option<PathBuf>,
}

/// Sharing from the host's catalogue folder.
#[derive(Clone, Debug)]
pub struct ShareConfig {
    pub root: PathBuf,
    pub blocklist: Blocklist,
    /// Items (or a pack's folder) the machine's own configuration agrees to share, for a server without a host at
    /// its page (`share.rightsConfirmed` with `share.items`): on offer from the start. Empty: nothing without the
    /// host's agreement in the session.
    pub agreed: Vec<String>,
}

impl ServeConfig {
    pub fn new(bind: SocketAddr, state_dir: PathBuf) -> Self {
        Self {
            bind,
            web_root: None,
            tls: TlsMode::SelfSigned(state_dir.join("tls")),
            expose: false,
            allow_origins: Vec::new(),
            local_claim: true,
            network_later: false,
            session: Config::default(),
            password: None,
            host_token: None,
            state_dir,
            publish: Vec::new(),
            max_upload: 8 * 1024 * 1024 * 1024,
            mount: Vec::new(),
            host_mount: Vec::new(),
            member_mount: Vec::new(),
            limits: NetLimits::default(),
            gateway: None,
            proxies: TrustedProxies::default(),
            share: None,
            keep_file: None,
        }
    }
}

/// A kept session older than this is not taken up again: a new one starts.
pub const KEEP_FOR: Duration = Duration::from_secs(24 * 3600);

/// The line prefix a gateway in this process marks its kept session with on the audit hook.
pub(crate) const KEEP_MARK: &str = "\u{1}keep:";

/// The session's lasting part, kept by the core (`ServeConfig::keep_file`): what the gateway last
/// reported (`Session::kept`), whether the server listened on the network, and what the host's side
/// keeps beside it (`set_extra`: how it went public). Written on every change, atomically: one writer
/// at a time, off the session's way, always of the newest state (changes meanwhile share its next write).
///
/// A session somebody else could come in to is not simply taken up again: it waits for the host's word (`hold`). Until
/// `go_on` or `end_waiting` the file stays as it was, its age counts on, and what it holds lets nobody in.
pub struct Keeper {
    keep: Arc<Keep>,
}

struct Keep {
    file: Option<PathBuf>,
    state: Mutex<Keeping>,
    /// Held while the file changes (never waited for with `state` held).
    disk: Mutex<()>,
    audit: Option<Arc<AuditLog>>,
    /// The file is this server's alone while it runs (`only_mine`).
    mine: Mutex<Option<std::fs::File>>,
}

#[derive(Default)]
struct Keeping {
    st: KeepState,
    /// Counts the changes: which of them a write is of.
    change: u64,
    /// A writer is under way, and takes up what changes meanwhile.
    writer: bool,
    /// Forgotten (`Keeper::forget`), for good: nothing is kept any more.
    ended: bool,
    /// The session from before that waits for the host's word; nothing is written meanwhile.
    waiting: Option<KeepState>,
}

/// How long the file may be held by another program (a virus scanner, a backup) before a write is given up.
const KEEP_TRY_FOR: Duration = Duration::from_secs(5);
const KEEP_PAUSE: Duration = Duration::from_millis(50);

impl Keep {
    /// Writes until the newest state is on disk (or could not be put there, which is logged).
    fn write_down(&self, file: &std::path::Path) {
        let tmp = file.with_extension(format!("tmp{}", std::process::id()));
        let mut done = None;
        loop {
            let (change, snapshot) = {
                let mut k = self.state.lock().unwrap();
                if done == Some(k.change) {
                    k.writer = false;
                    return;
                }
                (k.change, k.st.clone())
            };
            let since = std::time::Instant::now();
            loop {
                match self.put(file, &tmp, &snapshot) {
                    Ok(()) => break,
                    // Changed since: that state is tried instead.
                    Err(_) if self.state.lock().unwrap().change != change => break,
                    Err(e) if since.elapsed() >= KEEP_TRY_FOR => {
                        let _ = std::fs::remove_file(&tmp);
                        eprintln!("3dheat: the session could not be kept on disk: {e}");
                        if let Some(a) = &self.audit {
                            a.write(&serde_json::json!({ "t": now_ms(), "event": "keep_failed", "why": e.to_string() }).to_string());
                        }
                        break;
                    }
                    Err(_) => std::thread::sleep(KEEP_PAUSE),
                }
            }
            done = Some(change);
        }
    }

    /// One try: the state in the file's place, or no file for a session that is forgotten.
    fn put(&self, file: &std::path::Path, tmp: &std::path::Path, st: &KeepState) -> std::io::Result<()> {
        if !self.state.lock().unwrap().ended {
            if let Some(d) = file.parent() {
                std::fs::create_dir_all(d)?;
            }
            std::fs::write(tmp, serde_json::to_vec_pretty(st)?)?;
        }
        let _disk = self.disk.lock().unwrap();
        // Forgotten, perhaps only just now (`forget`): nothing to write down.
        if self.state.lock().unwrap().ended {
            let _ = std::fs::remove_file(tmp);
            gone(file)?;
        } else {
            std::fs::rename(tmp, file)?;
        }
        // The file is gone, or of a new session.
        let _ = std::fs::remove_file(ended_mark(file));
        Ok(())
    }
}

/// How long a server that just ended may still hold the kept session, before it is taken for another one's.
const KEEP_MINE_WITHIN: Duration = Duration::from_secs(3);

/// The kept session is one running server's: a second one beside it (another 3DHeat window with a session of its own)
/// would take the same session up again, go public with it and write over what the first keeps. The lock ends with
/// the server, also when that crashes. `Ok(None)`: no lock can be made there, so nobody is kept from it.
async fn only_mine(file: &std::path::Path) -> Result<Option<std::fs::File>, ()> {
    if let Some(d) = file.parent() {
        let _ = std::fs::create_dir_all(d);
    }
    let Ok(f) = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(file.with_extension("lock")) else { return Ok(None) };
    let since = std::time::Instant::now();
    loop {
        match f.try_lock() {
            Ok(()) => return Ok(Some(f)),
            Err(std::fs::TryLockError::WouldBlock) if since.elapsed() < KEEP_MINE_WITHIN => tokio::time::sleep(KEEP_PAUSE).await,
            Err(std::fs::TryLockError::WouldBlock) => return Err(()),
            Err(std::fs::TryLockError::Error(_)) => return Ok(None),
        }
    }
}

/// Beside the kept session's file while that could not be deleted: what it holds is ended, not to be taken up again.
fn ended_mark(file: &std::path::Path) -> PathBuf {
    file.with_extension("ended")
}

/// Deletes a file that may be gone already.
fn gone(file: &std::path::Path) -> std::io::Result<()> {
    match std::fs::remove_file(file) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

#[derive(Default, Clone, serde::Serialize, serde::Deserialize)]
pub struct KeepState {
    #[serde(default)]
    pub v: u32,
    /// Last used: when it last changed, or was open to others (`Keeper::used`).
    #[serde(default, rename = "savedAt")]
    pub saved_at: i64,
    /// When the session began (0: kept by a version that did not say).
    #[serde(default)]
    pub since: i64,
    #[serde(default)]
    pub network: bool,
    #[serde(default)]
    pub session: Option<crate::session::Kept>,
    #[serde(default)]
    pub extra: serde_json::Map<String, serde_json::Value>,
}

impl KeepState {
    /// Whether taking it up again could bring somebody in: it was open to the network or public, or somebody besides
    /// the host has a way in. Such a session waits for the host's word.
    pub fn asks(&self, now_ms: i64) -> bool {
        self.network || !self.extra.is_empty() || self.session.as_ref().is_some_and(|s| s.lets_in(now_ms))
    }
}

/// An open session's kept state is written again after this long without a change: its age counts from its last use.
const USED_EVERY_MS: i64 = 10 * 60_000;

impl Keeper {
    pub fn new(file: Option<PathBuf>) -> Arc<Self> {
        Self::audited(file, None)
    }

    /// As `new`; a write that had to be given up is noted in the audit log too.
    pub fn audited(file: Option<PathBuf>, audit: Option<Arc<AuditLog>>) -> Arc<Self> {
        Self::held(file, audit, None)
    }

    /// The keeper of a running server, with the lock that makes the file its own.
    fn held(file: Option<PathBuf>, audit: Option<Arc<AuditLog>>, mine: Option<std::fs::File>) -> Arc<Self> {
        let state = Mutex::new(Keeping { st: KeepState { v: 1, since: now_ms(), ..Default::default() }, ..Default::default() });
        Arc::new(Self { keep: Arc::new(Keep { file, state, disk: Mutex::default(), audit, mine: Mutex::new(mine) }) })
    }

    /// What `file` holds, when it was written within `KEEP_FOR` of `now_ms` and its session was not ended.
    pub fn load(file: &std::path::Path, now_ms: i64) -> Option<KeepState> {
        if ended_mark(file).exists() {
            return None;
        }
        let mut k: KeepState = serde_json::from_slice(&std::fs::read(file).ok()?).ok()?;
        if k.since == 0 {
            k.since = k.saved_at;
        }
        (k.v == 1 && now_ms - k.saved_at < KEEP_FOR.as_millis() as i64 && k.saved_at <= now_ms + 60_000).then_some(k)
    }

    pub fn state(&self) -> KeepState {
        self.keep.state.lock().unwrap().st.clone()
    }

    /// Starts from what was kept (a server taking a session up again).
    pub fn seed(&self, k: KeepState) {
        let mut k = k;
        if let Some(s) = &mut k.session {
            s.waits = false;
        }
        self.keep.state.lock().unwrap().st = KeepState { v: 1, ..k };
    }

    /// `k` waits for the host's word (`go_on`, `end_waiting`); its host's own part alone is taken up.
    pub fn hold(&self, k: KeepState) {
        let mut s = self.keep.state.lock().unwrap();
        s.st = KeepState { v: 1, since: now_ms(), session: k.session.as_ref().map(|s| s.host_only()), ..Default::default() };
        s.waiting = Some(k);
    }

    /// The session from before that waits for the host's word.
    pub fn waiting(&self) -> Option<KeepState> {
        self.keep.state.lock().unwrap().waiting.clone()
    }

    /// The host goes on with it: kept again from now on, as it was.
    pub fn go_on(&self) -> Option<KeepState> {
        let mut k = self.keep.state.lock().unwrap();
        let old = k.waiting.take()?;
        k.st = KeepState { v: 1, saved_at: now_ms(), ..old.clone() };
        k.change += 1;
        self.write_soon(k);
        Some(old)
    }

    /// The host ended it: gone, the session running now is kept in its place.
    pub fn end_waiting(&self) -> Option<KeepState> {
        let mut k = self.keep.state.lock().unwrap();
        let old = k.waiting.take()?;
        k.st.saved_at = now_ms();
        if let Some(s) = &mut k.st.session {
            s.waits = false;
        }
        k.change += 1;
        self.write_soon(k);
        Some(old)
    }

    /// The session is open to others now: its age counts from here (written every few minutes).
    pub fn used(&self) {
        self.change(|st| now_ms() - st.saved_at >= USED_EVERY_MS);
    }

    fn change(&self, f: impl FnOnce(&mut KeepState) -> bool) {
        let mut k = self.keep.state.lock().unwrap();
        if k.ended || !f(&mut k.st) {
            return;
        }
        if k.waiting.is_some() {
            return;
        }
        k.st.saved_at = now_ms();
        k.change += 1;
        self.write_soon(k);
    }

    /// Off the session's way: a writer under way takes this change up too, else one starts.
    fn write_soon(&self, mut k: std::sync::MutexGuard<Keeping>) {
        let Some(file) = self.keep.file.clone() else { return };
        if !std::mem::replace(&mut k.writer, true) {
            let keep = self.keep.clone();
            std::thread::spawn(move || keep.write_down(&file));
        }
    }

    /// The gateway's report (JSON of `Session::kept`).
    pub fn put_session(&self, json: &str) {
        let Ok(k) = serde_json::from_str::<crate::session::Kept>(json) else { return };
        self.change(|st| {
            if st.session.as_ref() == Some(&k) {
                return false;
            }
            st.session = Some(k);
            true
        });
    }

    pub fn put_network(&self, on: bool) {
        self.change(|st| std::mem::replace(&mut st.network, on) != on);
    }

    /// Something the host's side keeps beside the session (None: forgotten).
    pub fn set_extra(&self, key: &str, v: Option<serde_json::Value>) {
        self.change(|st| match v {
            Some(v) => st.extra.insert(key.into(), v.clone()).as_ref() != Some(&v),
            None => st.extra.remove(key).is_some(),
        });
    }

    /// The session ended on purpose (Stop hosting, the host ended it): nothing to take up again, and nothing this
    /// session still reports is kept. A file another program holds is deleted off to the side (`settled`).
    pub fn forget(&self) {
        {
            let mut k = self.keep.state.lock().unwrap();
            k.st = KeepState { v: 1, ..Default::default() };
            k.change += 1;
            k.ended = true;
            k.waiting = None;
        }
        let Some(f) = &self.keep.file else { return };
        let _disk = self.keep.disk.lock().unwrap();
        if gone(f).is_ok() {
            let _ = std::fs::remove_file(ended_mark(f));
        } else {
            // Held by another program just now: marked as ended, and tried again off to the side.
            let _ = std::fs::write(ended_mark(f), b"");
            self.write_soon(self.keep.state.lock().unwrap());
        }
    }

    /// Whether the session is over once the server stops: nothing is kept for a next start to take up.
    pub fn over(&self) -> bool {
        self.keep.file.is_none() || self.keep.state.lock().unwrap().ended
    }

    /// The server is gone: the next one may take the session up (`only_mine`).
    fn let_go(&self) {
        *self.keep.mine.lock().unwrap() = None;
    }

    /// Until what changed is on disk, or was given up (a few seconds, when another program holds the file).
    pub async fn settled(&self) {
        let since = std::time::Instant::now();
        while self.keep.state.lock().unwrap().writer && since.elapsed() < KEEP_TRY_FOR + Duration::from_secs(1) {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }
}

/// A running server.
pub struct Running {
    pub addr: SocketAddr,
    pub host_token: String,
    /// The certificate's SHA-256 fingerprint, with TLS.
    pub fingerprint: Option<String>,
    pub scheme: &'static str,
    /// What the gateway gave up, in words (with a sandbox).
    pub sandbox: Option<String>,
    stop: watch::Sender<bool>,
    task: tokio::task::JoinHandle<std::io::Result<()>>,
    control: Arc<Control>,
    /// The session's lasting part (`ServeConfig::keep_file`), and what was taken up again at the start.
    pub keeper: Arc<Keeper>,
    pub restored: Option<KeepState>,
}

/// What the core changes in the running gateway: whom to believe about clients' addresses.
pub struct Control {
    proxies: RwLock<TrustedProxies>,
    /// A router port is open for this server (Direct): internet addresses may connect.
    open: std::sync::atomic::AtomicBool,
    /// The server runs with TLS (Direct needs it).
    tls: bool,
    /// The public certificate given while running (PEM chain, key, the name it is for),
    /// kept for a gateway started again.
    public_tls: Mutex<Option<(String, String, Option<String>)>>,
    link: Mutex<Option<CtlLink>>,
    /// Listening on loopback only until opened (`ServeConfig::network_later`).
    lan_later: bool,
    lan_open: std::sync::atomic::AtomicBool,
    /// Asks the accept loop to listen on the network; it answers when it does.
    lan_ask: Mutex<Option<LanAsks>>,
    files: Arc<SessionFiles>,
    keeper: Arc<Keeper>,
}

/// Why nothing opens while a session from before waits for the host's word.
pub const KEPT_WAITS: &str = "your session from before is still there: go on with it or end it first (session panel)";

type LanAsk = tokio::sync::oneshot::Sender<Result<(), String>>;
type LanAsks = tokio::sync::mpsc::UnboundedSender<LanAsk>;

enum CtlLink {
    Local(Arc<Gateway>),
    Remote(Mux),
}

impl Control {
    fn new(p: TrustedProxies, tls: bool, lan_later: bool, files: Arc<SessionFiles>, keeper: Arc<Keeper>) -> Arc<Self> {
        Arc::new(Self {
            proxies: RwLock::new(p),
            open: Default::default(),
            tls,
            public_tls: Mutex::new(None),
            link: Mutex::new(None),
            lan_later,
            lan_open: Default::default(),
            lan_ask: Mutex::new(None),
            files,
            keeper,
        })
    }

    /// Who can reach the server now: "local" (this machine only, until `open_lan`) or "network".
    pub fn network(&self) -> &'static str {
        if self.lan_later && !self.lan_open.load(std::sync::atomic::Ordering::Relaxed) {
            "local"
        } else {
            "network"
        }
    }

    /// The session from before that waits for the host's word (`Keeper::hold`).
    pub fn waiting(&self) -> Option<KeepState> {
        self.keeper.waiting()
    }

    /// The host goes on with the session from before: its members, invites and password hold again, and it is open to
    /// the network if it was. How it went public is the caller's (`KeepState::extra`). None: none waits.
    pub async fn go_on(&self) -> Option<(KeepState, Result<(), String>)> {
        let k = self.keeper.go_on()?;
        self.tell_go_on(k.session.clone().unwrap_or_default()).await;
        let opened = if k.network { self.open_lan().await } else { Ok(()) };
        Some((k, opened))
    }

    /// The host ended the session from before: nobody comes in by it any more. False: none waited.
    pub async fn end_waiting(&self) -> bool {
        if self.keeper.end_waiting().is_none() {
            return false;
        }
        // Nothing of it, but the one running now is open to people again.
        self.tell_go_on(crate::session::Kept::default()).await;
        true
    }

    async fn tell_go_on(&self, k: crate::session::Kept) {
        let msg = serde_json::json!({ "goOn": &k }).to_string();
        let mux = match &*self.link.lock().unwrap() {
            Some(CtlLink::Local(gw)) => {
                gw.go_on(k);
                None
            }
            Some(CtlLink::Remote(mux)) => Some(mux.clone()),
            None => None,
        };
        if let Some(m) = mux {
            m.control(msg.as_bytes()).await;
        }
    }

    /// From now on the server listens on the network too (`ServeConfig::network_later`),
    /// on the same port; nothing to do when it does already. Says why when it cannot.
    pub async fn open_lan(&self) -> Result<(), String> {
        if self.keeper.waiting().is_some() {
            return Err(KEPT_WAITS.into());
        }
        if self.network() == "network" {
            return Ok(());
        }
        let (tx, rx) = tokio::sync::oneshot::channel();
        let sent = self.lan_ask.lock().unwrap().as_ref().map(|a| a.send(tx).is_ok()).unwrap_or(false);
        if !sent {
            return Err("the session server is not running".into());
        }
        rx.await.unwrap_or_else(|_| Err("the session server stopped".into()))
    }

    /// Whether a router port is open for this server now.
    pub fn is_open(&self) -> bool {
        self.open.load(std::sync::atomic::Ordering::Relaxed)
    }

    /// The host opened (true) or closed (false) a port on the router: from
    /// now on internet addresses may (or may not) connect straight. Refused
    /// without TLS: the internet never gets plain HTTP.
    pub fn set_open(&self, on: bool) -> Result<(), String> {
        if on && !self.tls {
            return Err("a router port needs the server on TLS (drop --plain-http)".into());
        }
        if on && self.network() == "local" {
            return Err("the server listens on this machine only: open it to the network first".into());
        }
        self.open.store(on, std::sync::atomic::Ordering::Relaxed);
        self.send(|gw| gw.set_open(on), serde_json::json!({ "open": on }));
        Ok(())
    }

    /// The public certificate (PEM chain, key, the name it is for) from now
    /// on: shown to clients outside the local network and to whoever asks
    /// for that name (`Gateway::set_public_tls`); None: the server's own
    /// only. Checked here first, so a broken one never reaches the gateway.
    pub fn set_public_tls(&self, public: Option<(&str, &str, Option<String>)>) -> Result<(), String> {
        if !self.tls {
            return Err("the server runs without TLS".into());
        }
        if let Some((c, k, _)) = &public {
            crate::gateway::check_tls(c.as_bytes(), k.as_bytes())?;
        }
        let kept = public.map(|(c, k, n)| (c.to_string(), k.to_string(), n));
        *self.public_tls.lock().unwrap() = kept.clone();
        let msg = match &kept {
            Some((c, k, n)) => serde_json::json!({ "publicTls": { "cert": c, "key": k, "name": n } }),
            None => serde_json::json!({ "publicTls": null }),
        };
        self.send(
            move |gw| {
                let r = match &kept {
                    Some((c, k, n)) => gw.set_public_tls(Some((c.as_bytes(), k.as_bytes(), n.clone()))),
                    None => gw.set_public_tls(None),
                };
                if let Err(e) = r {
                    eprintln!("3dheat: public certificate refused: {e}");
                }
            },
            msg,
        );
        Ok(())
    }

    fn send(&self, local: impl FnOnce(&Arc<Gateway>), msg: serde_json::Value) {
        match &*self.link.lock().unwrap() {
            Some(CtlLink::Local(gw)) => local(gw),
            Some(CtlLink::Remote(mux)) => {
                let mux = mux.clone();
                let msg = msg.to_string();
                tokio::spawn(async move { mux.control(msg.as_bytes()).await });
            }
            None => {}
        }
    }

    /// The host ended the session for good: everyone in it hears so before the server stops. Without this word a
    /// member's viewer takes the silence for a dropped line and keeps trying to come back.
    pub async fn say_ended(&self) {
        self.send(|gw| gw.end(), serde_json::json!({ "ended": true }));
        tokio::time::sleep(Duration::from_millis(500)).await;
    }

    /// The server is about to end with its program: the files published in the session go now.
    pub fn clear_files(&self) {
        self.files.clear();
    }

    pub fn proxies(&self) -> TrustedProxies {
        self.proxies.read().unwrap().clone()
    }

    /// From now on, in the core and the gateway (and a gateway started again).
    pub fn set_proxies(&self, p: TrustedProxies) {
        *self.proxies.write().unwrap() = p.clone();
        match &*self.link.lock().unwrap() {
            Some(CtlLink::Local(gw)) => gw.set_proxies(p),
            Some(CtlLink::Remote(mux)) => {
                let mux = mux.clone();
                let msg = serde_json::json!({ "proxies": p }).to_string();
                tokio::spawn(async move { mux.control(msg.as_bytes()).await });
            }
            None => {}
        }
    }
}

impl Running {
    /// Whom the server believes about clients' addresses, changeable while it runs.
    pub fn control(&self) -> Arc<Control> {
        self.control.clone()
    }

    /// The address to open as the host (the token in the fragment never reaches a server log).
    pub fn host_url(&self, host: &str) -> String {
        format!("{}://{}:{}/#host={}", self.scheme, host, self.addr.port(), self.host_token)
    }

    pub fn join_url(&self, host: &str) -> String {
        format!("{}://{}:{}/#join", self.scheme, host, self.addr.port())
    }

    pub async fn stop(self) {
        let _ = self.stop.send(true);
        let _ = tokio::time::timeout(Duration::from_secs(3), self.task).await;
        self.control.clear_files();
        self.keeper.let_go();
    }

    pub async fn wait(self) -> std::io::Result<()> {
        let r = self.task.await.unwrap_or(Ok(()));
        self.control.clear_files();
        self.keeper.let_go();
        r
    }
}

#[derive(Clone, Debug)]
struct Asset {
    path: PathBuf,
    size: u64,
    name: String,
    /// A file of an item the host shares: served only while the host's agreement stands. None: published by the host.
    from: Option<Origin>,
}

/// Which shared item a file is of, and what has to be so for it to be served.
#[derive(Clone, Debug)]
struct Origin {
    item: String,
    agreed: Arc<Agreed>,
    /// The catalogue's file it is, or was taken out of (a pack's body, its index), and where that really was.
    source: PathBuf,
    real: PathBuf,
}

impl Origin {
    /// The host's agreement stands, and the folder and the file still are where they were.
    fn stands(&self) -> bool {
        self.agreed.stands() && self.agreed.grant.file(&self.source).is_some_and(|r| r == self.real)
    }
}

/// The host's agreement to share one item in this session: never written down, gone with the server or at the host's word.
#[derive(Debug)]
struct Agreed {
    grant: share::Grant,
    withdrawn: std::sync::atomic::AtomicBool,
}

impl Agreed {
    fn stands(&self) -> bool {
        !self.withdrawn.load(std::sync::atomic::Ordering::SeqCst)
    }
}

/// The files put on offer in this session - what the host published, the lists of what it shares: in a folder of their
/// own under `session-files`, made when the first comes and deleted when the server stops. The lock beside it is held
/// while the server runs, so what a crash left is known at the next start (`sweep`) and another server's is not touched.
pub(crate) struct SessionFiles {
    root: PathBuf,
    mine: Mutex<Mine>,
}

enum Mine {
    None,
    Open { dir: PathBuf, lock: PathBuf, _held: std::fs::File },
    Over,
}

impl SessionFiles {
    fn new(state_dir: &std::path::Path) -> Self {
        Self { root: state_dir.join("session-files"), mine: Mutex::new(Mine::None) }
    }

    /// The folder, made when it is not there yet; an error once the session is over.
    fn dir(&self) -> std::io::Result<PathBuf> {
        let mut mine = self.mine.lock().unwrap();
        match &*mine {
            Mine::Open { dir, .. } => return Ok(dir.clone()),
            Mine::Over => return Err(std::io::Error::other("the session is over")),
            Mine::None => {}
        }
        std::fs::create_dir_all(&self.root)?;
        for _ in 0..5 {
            let id = hex::encode(Sha256::digest(auth::token().as_bytes()))[..24].to_string();
            let (dir, lock) = (self.root.join(&id), self.root.join(format!("{id}.lock")));
            let held = std::fs::OpenOptions::new().write(true).create_new(true).open(&lock)?;
            // Another server's start may have looked at it between the two steps: then under another name.
            if held.try_lock().is_err() || !lock.exists() {
                continue;
            }
            std::fs::create_dir(&dir)?;
            *mine = Mine::Open { dir: dir.clone(), lock, _held: held };
            return Ok(dir);
        }
        Err(std::io::Error::other("no folder for the session's files"))
    }

    /// The session is over: its files go, and none comes any more.
    pub(crate) fn clear(&self) {
        let was = std::mem::replace(&mut *self.mine.lock().unwrap(), Mine::Over);
        if let Mine::Open { dir, lock, _held } = was {
            // One a member is just being sent may stay a moment (Windows): the next start takes it, its lock is free then.
            let gone = std::fs::remove_dir_all(&dir).is_ok();
            drop(_held);
            if gone {
                let _ = std::fs::remove_file(lock);
            }
        }
    }

    /// Deletes what sessions that ended without a word left (never one whose server still runs, nor anything else here).
    fn sweep(&self) {
        let ours = |n: &str| n.len() == 24 && n.bytes().all(|b| b.is_ascii_hexdigit());
        for e in std::fs::read_dir(&self.root).into_iter().flatten().flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            let id = name.strip_suffix(".lock").unwrap_or(&name).to_string();
            if !ours(&id) {
                continue;
            }
            let (dir, lock) = (self.root.join(&id), self.root.join(format!("{id}.lock")));
            let held = match std::fs::OpenOptions::new().write(true).open(&lock) {
                Ok(f) if f.try_lock().is_err() => continue,
                Ok(f) => Some(f),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
                Err(_) => continue,
            };
            let gone = !dir.exists() || std::fs::remove_dir_all(&dir).is_ok();
            drop(held);
            if gone {
                let _ = std::fs::remove_file(&lock);
            }
        }
    }
}

impl Drop for SessionFiles {
    fn drop(&mut self) {
        self.clear();
    }
}

/// What the core keeps for the gateway's requests.
struct Store {
    /// By hash: the same file may be of more than one shared item.
    assets: RwLock<HashMap<String, Vec<Asset>>>,
    files: Arc<SessionFiles>,
    state_dir: PathBuf,
    max_upload: u64,
    /// Uploads at once, at most.
    uploading: tokio::sync::Semaphore,
    /// Bytes uploaded since the start: at most `UPLOADS_TOTAL` (a gateway someone
    /// took over cannot fill the disk through the host's uploads).
    uploaded: std::sync::atomic::AtomicU64,
    /// Items of the catalogue the host shares (`share.rs`).
    shared: RwLock<Vec<Shared>>,
    /// What the host agreed to share, by the item's place under the catalogue folder. Nothing else is ever on offer.
    agreed: RwLock<HashMap<String, Arc<Agreed>>>,
    /// Held while an item is shared, and while pieces no item has are deleted.
    sharing: tokio::sync::Mutex<()>,
}

impl Store {
    fn new(state_dir: PathBuf, max_upload: u64, uploads: usize, assets: HashMap<String, Vec<Asset>>) -> Self {
        Self {
            assets: RwLock::new(assets),
            files: Arc::new(SessionFiles::new(&state_dir)),
            state_dir,
            max_upload,
            uploading: tokio::sync::Semaphore::new(uploads),
            uploaded: std::sync::atomic::AtomicU64::new(0),
            shared: RwLock::new(Vec::new()),
            agreed: RwLock::new(HashMap::new()),
            sharing: tokio::sync::Mutex::new(()),
        }
    }

    /// Ends the agreement for the items `gone` names: from here on none of their files is served, also not the rest of
    /// one a member is fetching. The items' names.
    fn withdraw(&self, gone: impl Fn(&str, &Agreed) -> bool) -> Vec<String> {
        let paths: Vec<String> = {
            let mut agreed = self.agreed.write().unwrap();
            let paths: Vec<String> = agreed.iter().filter(|(p, a)| gone(p, a)).map(|(p, _)| p.clone()).collect();
            for p in &paths {
                if let Some(a) = agreed.remove(p) {
                    a.withdrawn.store(true, std::sync::atomic::Ordering::SeqCst);
                }
            }
            paths
        };
        if paths.is_empty() {
            return Vec::new();
        }
        self.shared.write().unwrap().retain(|s| !paths.contains(&s.path));
        self.assets.write().unwrap().retain(|_, of| {
            of.retain(|a| a.from.as_ref().is_none_or(|f| f.agreed.stands()));
            !of.is_empty()
        });
        paths
    }

    /// Where the bodies taken out of one-file packs are kept (`pieces.rs`), by hash: only while an item has them.
    fn pieces(&self) -> PathBuf {
        self.state_dir.join("pieces")
    }

    /// Deletes the pieces no shared item has (also those a run before this one left).
    async fn drop_pieces(&self) {
        let _one = self.sharing.lock().await;
        let keep: std::collections::HashSet<String> = self.shared.read().unwrap().iter().flat_map(|s| s.hashes.clone()).collect();
        let dir = self.pieces();
        let _ = tokio::task::spawn_blocking(move || {
            for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
                if !keep.contains(e.file_name().to_string_lossy().as_ref()) {
                    // A member still fetching it (Windows): the next time.
                    let _ = std::fs::remove_file(e.path());
                }
            }
        })
        .await;
    }
}

/// An item the host shares: what members see of it, and the hashes it put on offer.
#[derive(Clone, Debug, serde::Serialize)]
struct Shared {
    id: String,
    kind: share::Kind,
    game: String,
    name: String,
    size: u64,
    files: usize,
    /// The manifest's hash: members fetch it first, then each file it names.
    manifest: String,
    /// Marked confidential: members are told it is for people entitled to see it only.
    confidential: bool,
    #[serde(skip)]
    hashes: Vec<String>,
    /// Where it is under the catalogue folder: the host's own list only, never a member's.
    #[serde(skip)]
    path: String,
    /// Some of a pack's units only (the ones the session's data needs, and those the host added): how many,
    /// and of how many the pack has. None: the whole item.
    #[serde(skip_serializing_if = "Option::is_none")]
    units: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    of: Option<usize>,
    /// Those units' ids: the host's own list only.
    #[serde(skip)]
    unit_ids: Vec<String>,
}

/// What may be uploaded in all while the server runs, bytes.
const UPLOADS_TOTAL: u64 = 32 * 1024 * 1024 * 1024;

/// The audit log: one JSON line per event in `audit.log` in the state
/// folder, at most a thousand lines a minute (then one line saying how many
/// were left out), the file rolled over at 10 MB. Never a password or a token.
pub struct AuditLog {
    path: PathBuf,
    state: Mutex<(i64, u32, u64)>,
}

impl AuditLog {
    pub fn new(dir: &std::path::Path) -> Self {
        Self {
            path: dir.join("audit.log"),
            state: Mutex::new((0, 0, 0)),
        }
    }

    pub fn write(&self, line: &str) {
        let now = now_ms();
        let mut st = self.state.lock().unwrap();
        let minute = now / 60_000;
        let mut out = String::new();
        if st.0 != minute {
            if st.2 > 0 {
                out.push_str(&serde_json::json!({ "t": now, "event": "audit_suppressed", "lines": st.2 }).to_string());
                out.push('\n');
            }
            *st = (minute, 0, 0);
        }
        if st.1 >= 1000 {
            st.2 += 1;
            return;
        }
        st.1 += 1;
        // The gateway's line, checked and stamped here: one line of JSON, nothing else.
        let v = match serde_json::from_str::<serde_json::Value>(line) {
            Ok(serde_json::Value::Object(mut m)) => {
                m.insert("at".into(), now.into());
                serde_json::Value::Object(m)
            }
            _ => serde_json::json!({ "t": now, "event": "audit_malformed" }),
        };
        out.push_str(&v.to_string());
        out.push('\n');
        if std::fs::metadata(&self.path).map(|m| m.len() > 10 * 1024 * 1024).unwrap_or(false) {
            let _ = std::fs::rename(&self.path, self.path.with_extension("log.1"));
        }
        if let Some(d) = self.path.parent() {
            let _ = std::fs::create_dir_all(d);
        }
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&self.path) {
            let _ = f.write_all(out.as_bytes());
        }
    }
}

/// Starts the server; it runs until `stop`.
pub async fn start(cfg: ServeConfig) -> Result<Running, String> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    if cfg.expose && matches!(cfg.tls, TlsMode::Off) {
        return Err("reaching the server from the internet needs TLS (drop --plain-http)".into());
    }
    if matches!(cfg.tls, TlsMode::Off) && !cfg.bind.ip().is_loopback() {
        return Err("plain HTTP only on this machine (bind 127.0.0.1): browsers on other machines need TLS".into());
    }
    let material = tls::material(&cfg.tls)?;
    let host_token = cfg.host_token.clone().unwrap_or_else(auth::token);
    let mut scfg = cfg.session.clone();
    scfg.tls = material.is_some();
    scfg.exposed = cfg.expose;
    let password_phc = match &cfg.password {
        Some(pw) if pw.chars().count() < auth::MIN_PASSWORD => {
            return Err(format!("the session password needs at least {} characters", auth::MIN_PASSWORD));
        }
        Some(pw) => Some(auth::hash_password(pw, scfg.cost)),
        None => None,
    };
    let mut assets = HashMap::new();
    let mut dataset = None;
    for (i, p) in cfg.publish.iter().enumerate() {
        let (hash, size) = hash_file(p).await.map_err(|e| format!("{}: {e}", p.display()))?;
        let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        if i == 0 {
            dataset = Some(StartData { name: name.clone(), hash: hash.clone(), size });
        }
        assets.insert(hash, vec![Asset { path: p.clone(), size, name, from: None }]);
    }
    let store = Arc::new(Store::new(cfg.state_dir.clone(), cfg.max_upload, 2, assets));
    let files = store.files.clone();
    {
        let files = files.clone();
        tokio::task::spawn_blocking(move || files.sweep());
    }
    let audit = Arc::new(AuditLog::new(&cfg.state_dir));
    // Sharing from the catalogue: the host's browser only (the gateway forwards it with the host's token).
    let mut host_mount = cfg.host_mount.clone();
    let sharing = ShareState { store: store.clone(), audit: audit.clone(), cfg: cfg.share.clone() };
    if cfg.share.as_ref().is_some_and(|s| !s.agreed.is_empty()) {
        tokio::spawn(share_configured(sharing.clone()));
    }
    host_mount.push((SHARE_ROUTE.into(), share_router(sharing)));
    let core = core_router(store, cfg.web_root.clone(), &cfg.mount, &host_mount, &cfg.member_mount);
    let gcfg = GatewayConfig {
        expose: cfg.expose,
        allow_origins: cfg.allow_origins.clone(),
        session: scfg,
        password_phc,
        host_token: host_token.clone(),
        dataset,
        tls_cert_pem: material.as_ref().map(|m| String::from_utf8_lossy(&m.cert_pem).to_string()),
        tls_key_pem: material.as_ref().map(|m| String::from_utf8_lossy(&m.key_pem).to_string()),
        hsts: matches!(cfg.tls, TlsMode::Files { .. }),
        mounts: cfg.mount.iter().map(|(p, _)| p.clone()).collect(),
        host_mounts: host_mount.iter().map(|(p, _)| p.clone()).collect(),
        member_mounts: cfg.member_mount.iter().map(|(p, _)| p.clone()).collect(),
        limits: cfg.limits.clone(),
        proxies: cfg.proxies.clone(),
        local_claim: cfg.local_claim && !cfg.expose,
        restore: None,
    };
    let mut gcfg = gcfg;
    // A session kept from the last run (the app's, after a restart or a crash): taken up again.
    let (keep_file, mine) = match cfg.keep_file.clone() {
        Some(f) => match only_mine(&f).await {
            Ok(lock) => (Some(f), lock),
            Err(()) => {
                eprintln!("3dheat: another 3DHeat on this PC keeps its session; this one is not taken up again after a restart");
                (None, None)
            }
        },
        None => (None, None),
    };
    let keeper = Keeper::held(keep_file.clone(), Some(audit.clone()), mine);
    let restored = keep_file.as_deref().and_then(|f| Keeper::load(f, now_ms()));
    let later = cfg.network_later && cfg.bind.ip().is_unspecified();
    if let Some(k) = &restored {
        // The app's session (`network_later`) that others could come in to waits for the host's word; one started by
        // hand on the network goes on as it was.
        let waits = later && k.asks(now_ms());
        if waits {
            keeper.hold(k.clone());
        } else {
            keeper.seed(k.clone());
        }
        gcfg.restore = keeper.state().session;
        audit.write(&serde_json::json!({ "t": now_ms(), "event": "session_restored", "members": k.session.as_ref().map(|s| s.members.len()).unwrap_or(0), "network": k.network, "waits": waits }).to_string());
    }
    // Loopback only until the host opens it (`network_later`): the same port, the network's address later.
    let control = Control::new(cfg.proxies.clone(), material.is_some(), later, files.clone(), keeper.clone());
    let first = if later { SocketAddr::new(loopback_of(cfg.bind.ip()), cfg.bind.port()) } else { cfg.bind };
    let listener = listen(first)?;
    let addr = listener.local_addr().map_err(|e| e.to_string())?;
    let wide = SocketAddr::new(cfg.bind.ip(), addr.port());
    let lan = if later {
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        *control.lan_ask.lock().unwrap() = Some(tx);
        Some(Lan { rx, wide, control: control.clone() })
    } else {
        None
    };
    let (stop_tx, stop_rx) = watch::channel(false);
    audit.write(&serde_json::json!({ "t": now_ms(), "event": "start", "addr": addr.to_string(), "exposed": cfg.expose, "tls": material.is_some(), "sandbox": cfg.gateway.is_some() }).to_string());

    let (task, sandbox) = match cfg.gateway.clone() {
        None => {
            let a = audit.clone();
            let kp = keeper.clone();
            let link = HostLink::Local {
                router: core,
                audit: Arc::new(move |l: String| match l.strip_prefix(KEEP_MARK) {
                    Some(k) => kp.put_session(k),
                    None => a.write(&l),
                }),
            };
            let gw = Gateway::new(gcfg, link)?;
            *control.link.lock().unwrap() = Some(CtlLink::Local(gw.clone()));
            (tokio::spawn(accept_local(listener, lan, gw, stop_rx)), None)
        }
        Some(cmd) => {
            let (mux, how) = spawn_gateway(&cmd, &gcfg, core.clone(), audit.clone(), keeper.clone()).await?;
            *control.link.lock().unwrap() = Some(CtlLink::Remote(mux.clone()));
            let sup = Supervisor {
                cmd,
                gcfg,
                core,
                audit: audit.clone(),
                limits: PerIp::new(NetLimits { conns: cfg.limits.conns * 4, ..cfg.limits.clone() }),
                control: control.clone(),
                keeper: keeper.clone(),
            };
            (tokio::spawn(sup.run(listener, lan, mux, stop_rx)), Some(how))
        }
    };
    // Whether the server listens on the network is kept too (checked every two seconds: it opens from
    // several places). A session taken up again never opens by itself.
    {
        let (control, keeper) = (control.clone(), keeper.clone());
        let mut stop = stop_tx.subscribe();
        tokio::spawn(async move {
            loop {
                let open = control.network() == "network";
                keeper.put_network(open);
                if open {
                    keeper.used();
                }
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_secs(2)) => {}
                    _ = stopped(&mut stop) => return,
                }
            }
        });
    }
    Ok(Running {
        addr,
        host_token,
        fingerprint: material.map(|m| m.fingerprint),
        scheme: if matches!(cfg.tls, TlsMode::Off) { "http" } else { "https" },
        sandbox,
        stop: stop_tx,
        task,
        control,
        keeper,
        restored,
    })
}

fn loopback_of(ip: std::net::IpAddr) -> std::net::IpAddr {
    match ip {
        std::net::IpAddr::V4(_) => std::net::Ipv4Addr::LOCALHOST.into(),
        std::net::IpAddr::V6(_) => std::net::Ipv6Addr::LOCALHOST.into(),
    }
}

fn listen(at: SocketAddr) -> Result<tokio::net::TcpListener, String> {
    let l = std::net::TcpListener::bind(at).map_err(|e| format!("bind {at}: {e}"))?;
    l.set_nonblocking(true).map_err(|e| e.to_string())?;
    tokio::net::TcpListener::from_std(l).map_err(|e| e.to_string())
}

/// A server listening on loopback until the host opens it to the network (`ServeConfig::network_later`).
struct Lan {
    rx: tokio::sync::mpsc::UnboundedReceiver<LanAsk>,
    /// Where it listens once open: all addresses, the same port.
    wide: SocketAddr,
    control: Arc<Control>,
}

impl Lan {
    /// The next ask to open; never, without the way to ask.
    async fn next(lan: &mut Option<Lan>) -> LanAsk {
        match lan {
            Some(l) => match l.rx.recv().await {
                Some(ask) => ask,
                None => std::future::pending().await,
            },
            None => std::future::pending().await,
        }
    }

    /// Listens on the network instead of loopback only. Some systems let the network's listener
    /// open beside the loopback one, some only once it is gone: then loopback again if the network refuses.
    fn widen(&self, listener: &mut tokio::net::TcpListener) -> Result<(), String> {
        if self.control.network() == "network" {
            return Ok(());
        }
        let wide = match listen(self.wide) {
            Ok(l) => l,
            Err(_) => {
                let local = listener.local_addr().map_err(|e| e.to_string())?;
                *listener = listen(SocketAddr::new(loopback_of(local.ip()), 0))?;
                match listen(self.wide) {
                    Ok(l) => l,
                    Err(e) => {
                        *listener = listen(local).map_err(|e2| format!("{e}; and this machine's own port is gone too ({e2})"))?;
                        return Err(format!("port {} cannot be opened to the network: {e}", self.wide.port()));
                    }
                }
            }
        };
        *listener = wide;
        self.control.lan_open.store(true, std::sync::atomic::Ordering::Relaxed);
        Ok(())
    }
}

/// The gateway in this process: each connection straight to it.
async fn accept_local(mut listener: tokio::net::TcpListener, mut lan: Option<Lan>, gw: Arc<Gateway>, mut stop: watch::Receiver<bool>) -> std::io::Result<()> {
    loop {
        tokio::select! {
            ask = Lan::next(&mut lan) => {
                let r = lan.as_ref().map(|l| l.widen(&mut listener)).unwrap_or(Ok(()));
                let _ = ask.send(r);
            }
            a = listener.accept() => {
                let Ok((tcp, peer)) = a else {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                    continue;
                };
                let _ = tcp.set_nodelay(true);
                let gw = gw.clone();
                tokio::spawn(async move {
                    // The video's ICE-TCP to its own place (`divert.rs`), the rest to the gateway.
                    if let Some(tcp) = crate::divert::sniff(tcp, peer).await {
                        gw.serve_conn(tcp, peer).await;
                    }
                });
            }
            _ = stopped(&mut stop) => return Ok(()),
        }
    }
}

/// Until the server is told to stop.
async fn stopped(rx: &mut watch::Receiver<bool>) {
    while !*rx.borrow_and_update() {
        if rx.changed().await.is_err() {
            return;
        }
    }
}

/// The gateway process: started, told its settings, its requests served,
/// and started again should it end.
struct Supervisor {
    cmd: GatewayCommand,
    gcfg: GatewayConfig,
    core: Router,
    audit: Arc<AuditLog>,
    /// The core's own cap on connections, before a byte is relayed.
    limits: PerIp,
    control: Arc<Control>,
    keeper: Arc<Keeper>,
}

/// The gateway as its own process, and the channel to it: its settings
/// sent, its requests and audit lines served, until it is ready.
async fn spawn_gateway(cmd: &GatewayCommand, gcfg: &GatewayConfig, core: Router, audit: Arc<AuditLog>, keeper: Arc<Keeper>) -> Result<(Mux, String), String> {
    let args: Vec<&str> = cmd.args.iter().map(String::as_str).collect();
    let mut child = heat3d_sandbox::spawn(&cmd.exe, &args).map_err(|e| format!("starting the gateway: {e}"))?;
    let stdout = std::mem::replace(&mut child.stdout, Box::new(tokio::io::empty()));
    let stdin = std::mem::replace(&mut child.stdin, Box::new(tokio::io::sink()));
    let mut stderr = std::mem::replace(&mut child.stderr, Box::new(tokio::io::empty()));
    // What the gateway says on its error stream: the core's error stream, line by line.
    tokio::spawn(async move {
        use tokio::io::AsyncBufReadExt;
        let mut lines = tokio::io::BufReader::new(&mut stderr).lines();
        while let Ok(Some(l)) = lines.next_line().await {
            eprintln!("3dheat gateway: {}", l.chars().take(500).collect::<String>());
        }
    });
    let (mux, mut incoming) = Mux::new(stdout, stdin, true);
    mux.control(serde_json::to_string(gcfg).map_err(|e| e.to_string())?.as_bytes()).await;
    // Ready, or what went wrong.
    let ready = tokio::time::timeout(Duration::from_secs(20), incoming.control.recv()).await;
    let how = match ready {
        Ok(Some(b)) => match serde_json::from_slice::<serde_json::Value>(&b) {
            Ok(v) if v["ready"] == true => {
                let said = v["sandbox"].as_str().unwrap_or("").chars().take(300).collect::<String>();
                match heat3d_sandbox::started_as() {
                    "" => said,
                    how => how.to_string(),
                }
            }
            _ => return Err("the gateway did not start".into()),
        },
        _ => return Err("the gateway did not start (see its messages above)".into()),
    };
    // The gateway's requests (files, uploads, the data API) and audit lines.
    tokio::spawn(async move {
        loop {
            tokio::select! {
                s = incoming.streams.recv() => {
                    let Some((meta, io)) = s else { break };
                    if &meta[..] != b"http" { continue; }
                    tokio::spawn(serve_core(io, core.clone()));
                }
                c = incoming.control.recv() => {
                    let Some(b) = c else { break };
                    if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&b) {
                        if let Some(line) = v["audit"].as_str() {
                            audit.write(line);
                        }
                        if let Some(k) = v["keep"].as_str() {
                            keeper.put_session(k);
                        }
                    }
                }
            }
        }
    });
    // The child lives as long as the channel; it is killed when the channel ends.
    let m3 = mux.clone();
    tokio::spawn(async move {
        tokio::select! {
            _ = child.wait() => {}
            _ = m3.closed() => { child.kill(); child.wait().await; }
        }
    });
    Ok((mux, how))
}

impl Supervisor {
    async fn run(self, mut listener: tokio::net::TcpListener, mut lan: Option<Lan>, mut mux: Mux, mut stop: watch::Receiver<bool>) -> std::io::Result<()> {
        let mut restarts = 0u32;
        loop {
            tokio::select! {
                ask = Lan::next(&mut lan) => {
                    let r = lan.as_ref().map(|l| l.widen(&mut listener)).unwrap_or(Ok(()));
                    let _ = ask.send(r);
                }
                a = listener.accept() => {
                    let Ok((tcp, peer)) = a else {
                        tokio::time::sleep(Duration::from_millis(50)).await;
                        continue;
                    };
                    if !self.gcfg.expose && !self.control.is_open() && !crate::lan::is_local(peer.ip()) {
                        continue;
                    }
                    // A trusted proxy carries many clients: its connections count against the total only.
                    let shared = self.control.proxies.read().unwrap().trusts(peer.ip());
                    let slot = if shared { self.limits.connect_shared() } else { self.limits.connect(peer.ip()) };
                    let Some(slot) = slot else { continue };
                    let _ = tcp.set_nodelay(true);
                    let mux = mux.clone();
                    tokio::spawn(async move {
                        let _slot = slot;
                        // The video's ICE-TCP to its own place (`divert.rs`), the rest to the gateway.
                        let Some(mut tcp) = crate::divert::sniff(tcp, peer).await else { return };
                        let Ok(mut stream) = mux.open(peer.to_string().as_bytes()).await else { return };
                        let _ = tokio::io::copy_bidirectional(&mut tcp, &mut stream).await;
                    });
                }
                _ = mux.closed() => {
                    restarts += 1;
                    self.audit.write(&serde_json::json!({ "t": now_ms(), "event": "gateway_ended", "restarts": restarts }).to_string());
                    eprintln!("3dheat: the gateway ended; starting it again (the session as it was last kept)");
                    tokio::time::sleep(Duration::from_millis(500 * restarts.min(20) as u64)).await;
                    // The session as the gateway last reported it: members come back with their resume tokens.
                    let gcfg = GatewayConfig { proxies: self.control.proxies(), restore: self.keeper.state().session, ..self.gcfg.clone() };
                    let public = self.control.public_tls.lock().unwrap().clone();
                    match spawn_gateway(&self.cmd, &gcfg, self.core.clone(), self.audit.clone(), self.keeper.clone()).await {
                        Ok((m, _)) => {
                            *self.control.link.lock().unwrap() = Some(CtlLink::Remote(m.clone()));
                            // What the host set while running holds for the new gateway too.
                            if let Some((c, k, n)) = public {
                                let msg = serde_json::json!({ "publicTls": { "cert": c, "key": k, "name": n } }).to_string();
                                m.control(msg.as_bytes()).await;
                            }
                            if self.control.is_open() {
                                let msg = serde_json::json!({ "open": true }).to_string();
                                m.control(msg.as_bytes()).await;
                            }
                            mux = m;
                        }
                        Err(e) => {
                            eprintln!("3dheat: {e}");
                            if restarts > 20 { return Err(std::io::Error::other(e)); }
                        }
                    }
                }
                _ = stopped(&mut stop) => return Ok(()),
            }
        }
    }
}

/// One request of the gateway's, on its stream: HTTP/1.1 to the core's router.
async fn serve_core(io: tokio::io::DuplexStream, core: Router) {
    let svc = hyper::service::service_fn(move |req: hyper::Request<hyper::body::Incoming>| {
        let r = core.clone();
        async move { r.oneshot(req.map(Body::new)).await }
    });
    let _ = hyper::server::conn::http1::Builder::new()
        .max_buf_size(gateway::MAX_HEAD)
        .serve_connection(TokioIo::new(io), svc)
        .await;
}

/// What the core serves the gateway: the web build, published files by
/// hash, uploads, and the mounted services, which see every request as a
/// remote one (no address of this machine: never files by path).
fn core_router(store: Arc<Store>, web_root: Option<PathBuf>, mounts: &[(String, Router)], host_mounts: &[(String, Router)], member_mounts: &[(String, Router)]) -> Router {
    let mut r = Router::new()
        .route("/a/{hash}", get(asset))
        .route("/api/publish", post(publish).layer(axum::extract::DefaultBodyLimit::disable()))
        .route("/shared", get(shared_list))
        .with_state(store);
    for (path, service) in mounts {
        r = r.nest_service(path, service.clone());
    }
    for (path, service) in host_mounts {
        r = r.nest_service(path, service.clone().layer(middleware::from_fn(host_marked)));
    }
    for (path, service) in member_mounts {
        r = r.nest_service(path, service.clone().layer(middleware::from_fn(member_marked)));
    }
    r = match web_root {
        // Asked again on every load (a 304 when unchanged) and kept per build (`web`): a member's
        // browser never keeps an older or newer viewer than the host's after an update.
        Some(root) => r.fallback_service(crate::web::service(&root)),
        None => r.fallback(|| async { (StatusCode::NOT_FOUND, "No web build: run `npm run build` and pass --web dist") }),
    };
    r.layer(middleware::from_fn(remote_only))
}

/// A service for the host's own browser: only what the gateway marked as the
/// host's (after checking the host's token) is seen as from this machine;
/// anything else is refused.
async fn host_marked(mut req: Request, next: Next) -> Response {
    if req.headers().get(gateway::HOST_MARK).and_then(|v| v.to_str().ok()) != Some("1") {
        return StatusCode::FORBIDDEN.into_response();
    }
    req.extensions_mut().insert(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 0))));
    next.run(req).await
}

/// A service for joined members: only what the gateway named (after checking the member's
/// token) reaches it; anything else is refused.
async fn member_marked(req: Request, next: Next) -> Response {
    if !req.headers().contains_key(gateway::MEMBER_MARK) || !req.headers().contains_key(gateway::VIDEO_LIMIT_MARK) {
        return StatusCode::FORBIDDEN.into_response();
    }
    next.run(req).await
}

/// Every request the core serves is a stranger's, whatever it says.
async fn remote_only(mut req: Request, next: Next) -> Response {
    req.extensions_mut().insert(ConnectInfo(SocketAddr::from(([192, 0, 2, 1], 0))));
    req.headers_mut().remove("x-heat3d-key");
    next.run(req).await
}

/// A published file by its hash (the gateway checked the member's token).
async fn asset(State(store): State<Arc<Store>>, Path(hash): Path<String>, req: Request) -> Response {
    if !gateway::hex64(&hash) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let of = store.assets.read().unwrap().get(&hash).cloned().unwrap_or_default();
    // A shared item's file: while the host's agreement stands and its links lead where they did (asked of the disk).
    let Ok(Some(a)) = tokio::task::spawn_blocking(move || of.into_iter().find(|a| a.from.as_ref().is_none_or(Origin::stands))).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    // No guest's to keep in the browser's own cache: a page keeps the host's recordings while it is in the session
    // (`src/session/sessionCache.ts`), shared maps and models in its memory only.
    let mut res = match ServeFile::new(&a.path).oneshot(req).await {
        Ok(r) => match a.from {
            Some(from) => r.map(|b| while_agreed(Body::new(b), from.agreed)),
            None => r.map(Body::new),
        },
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/octet-stream"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if let Ok(v) = HeaderValue::from_str(&format!(
        "attachment; filename=\"{}\"",
        a.name.replace(|c: char| !c.is_ascii_alphanumeric() && c != '.' && c != '-' && c != '_', "_")
    )) {
        h.insert(header::CONTENT_DISPOSITION, v);
    }
    let _ = a.size;
    res
}

/// A shared file on its way: cut off where it is when the host withdraws the agreement.
fn while_agreed(body: Body, agreed: Arc<Agreed>) -> Body {
    Body::from_stream(body.into_data_stream().map(move |c| if agreed.stands() { c } else { Err(axum::Error::new("no longer shared")) }))
}

#[derive(serde::Deserialize)]
struct PublishQuery {
    name: Option<String>,
}

/// The host publishes a file (the gateway checked the host's token): kept by its hash, never by a name.
async fn publish(State(store): State<Arc<Store>>, Query(q): Query<PublishQuery>, body: Body) -> Response {
    let Ok(_permit) = store.uploading.try_acquire() else {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    };
    let name = crate::text::clean(q.name.as_deref().unwrap_or("data"), 200, false);
    let Ok(dir) = store.files.dir() else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let tmp = dir.join(format!("upload-{}.part", auth::token()));
    let Ok(mut f) = tokio::fs::File::create(&tmp).await else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let mut hasher = Sha256::new();
    let mut size = 0u64;
    // What kind of file it is, by its name and how it begins: only what a match is made of goes on offer.
    let mut head: Vec<u8> = Vec::new();
    let mut stream = body.into_data_stream();
    while let Some(chunk) = stream.next().await {
        let Ok(chunk) = chunk else {
            let _ = tokio::fs::remove_file(&tmp).await;
            return StatusCode::BAD_REQUEST.into_response();
        };
        size += chunk.len() as u64;
        let all = store.uploaded.fetch_add(chunk.len() as u64, std::sync::atomic::Ordering::Relaxed) + chunk.len() as u64;
        if size > store.max_upload || all > UPLOADS_TOTAL || f.write_all(&chunk).await.is_err() {
            drop(f);
            let _ = tokio::fs::remove_file(&tmp).await;
            return StatusCode::PAYLOAD_TOO_LARGE.into_response();
        }
        hasher.update(&chunk);
        if head.len() < share::HEAD {
            head.extend_from_slice(&chunk[..chunk.len().min(share::HEAD - head.len())]);
            if head.len() == share::HEAD && !share::may_be_a_match(&name, &head) {
                break;
            }
        }
    }
    let _ = f.flush().await;
    drop(f);
    if !share::may_be_a_match(&name, &head) {
        let _ = tokio::fs::remove_file(&tmp).await;
        return StatusCode::UNSUPPORTED_MEDIA_TYPE.into_response();
    }
    let hash = hex::encode(hasher.finalize());
    let path = dir.join(&hash);
    if tokio::fs::rename(&tmp, &path).await.is_err() {
        let _ = tokio::fs::remove_file(&tmp).await;
    }
    {
        let mut assets = store.assets.write().unwrap();
        let of = assets.entry(hash.clone()).or_default();
        of.retain(|a| a.from.is_some());
        of.push(Asset { path, size, name, from: None });
    }
    ([(header::CONTENT_TYPE, "application/json")], serde_json::json!({ "hash": hash, "size": size }).to_string()).into_response()
}

/// Where the host's browser lists, shares and stops sharing catalogue items.
pub const SHARE_ROUTE: &str = "/__heat3d/share";

/// The shared items as members see them: names, kinds, sizes, the manifest's hash; never a path.
async fn shared_list(State(store): State<Arc<Store>>) -> Response {
    let items = store.shared.read().unwrap().clone();
    json(serde_json::json!({ "items": items }))
}

#[derive(Clone)]
struct ShareState {
    store: Arc<Store>,
    audit: Arc<AuditLog>,
    cfg: Option<ShareConfig>,
}

fn share_router(state: ShareState) -> Router {
    Router::new()
        .route("/", get(share_index).post(share_item))
        .route("/agree", post(share_agree))
        .route("/withdraw", post(share_withdraw))
        .route("/stop", post(share_stop))
        .route("/pack", post(share_pack))
        .with_state(state)
}

fn json(v: serde_json::Value) -> Response {
    ([(header::CONTENT_TYPE, "application/json"), (header::CACHE_CONTROL, "no-store")], v.to_string()).into_response()
}

#[derive(serde::Deserialize)]
struct AgreeReq {
    /// The items the host was shown, by their place under the catalogue folder.
    paths: Vec<String>,
    /// The host ticked that it holds the rights to them and wants to share them in this session.
    #[serde(default)]
    rights: bool,
}

/// The host agrees to share these items in this session: each one's folder is followed through its links now, once.
/// Nothing is on offer yet (`share_item`); without this no item can be.
async fn share_agree(State(st): State<ShareState>, body: axum::body::Bytes) -> Response {
    let Ok(req) = serde_json::from_slice::<AgreeReq>(&body) else {
        return refuse(StatusCode::BAD_REQUEST, "shape");
    };
    if !req.rights {
        return refuse(StatusCode::FORBIDDEN, "rights");
    }
    let (agreed, refused) = match agree(&st, req.paths, "host").await {
        Ok(r) => r,
        Err(why) => return refuse(StatusCode::NOT_FOUND, why),
    };
    json(serde_json::json!({ "agreed": agreed, "refused": refused }))
}

/// The agreement for `paths`, given by `by`: which it is for now, and which are no items to share.
async fn agree(st: &ShareState, paths: Vec<String>, by: &'static str) -> Result<(Vec<String>, Vec<String>), &'static str> {
    let cfg = st.cfg.clone().ok_or("no-catalogue")?;
    let found = tokio::task::spawn_blocking(move || {
        paths.into_iter().take(1000).map(|p| (share::Grant::of(&cfg.root, &p), p)).collect::<Vec<_>>()
    })
    .await
    .map_err(|_| "failed")?;
    let (mut yes, mut no) = (Vec::new(), Vec::new());
    for (grant, path) in found {
        let Ok(grant) = grant else {
            no.push(path);
            continue;
        };
        let mut agreed = st.store.agreed.write().unwrap();
        // Agreed to before, and still the same place: as it was (files on their way go on).
        if agreed.get(&path).is_none_or(|a| a.grant != grant) {
            if let Some(old) = agreed.insert(path.clone(), Arc::new(Agreed { grant, withdrawn: Default::default() })) {
                old.withdrawn.store(true, std::sync::atomic::Ordering::SeqCst);
            }
            let (kind, game, name) = share::classify(&path).unwrap_or((share::Kind::Other, String::new(), String::new()));
            st.audit.write(&serde_json::json!({ "t": now_ms(), "event": "rights_agreed", "by": by, "kind": kind, "game": game, "name": name }).to_string());
        }
        yes.push(path);
    }
    Ok((yes, no))
}

/// The host takes the agreement back: every item, at once.
async fn share_withdraw(State(st): State<ShareState>) -> Response {
    let gone = st.store.withdraw(|_, _| true);
    st.store.drop_pieces().await;
    st.audit.write(&serde_json::json!({ "t": now_ms(), "event": "rights_withdrawn", "items": gone.len() }).to_string());
    StatusCode::NO_CONTENT.into_response()
}

/// A server without a host at its page: the items its machine's configuration agrees to, agreed to and shared.
async fn share_configured(st: ShareState) {
    let Some(cfg) = st.cfg.clone() else { return };
    let mut n = 0;
    for name in &cfg.agreed {
        // A pack by its folder.
        let name = name.trim_matches('/');
        let path = if share::classify(name).is_some() { name.to_string() } else { format!("{name}/model-pack.json") };
        let done = match agree(&st, vec![path.clone()], "configuration").await {
            Ok((yes, _)) if !yes.is_empty() => offer(&st, ShareReq { path, confidential_ok: false, units: None }).await.map_err(|(_, why)| why),
            Ok(_) => Err("no such item".into()),
            Err(why) => Err(why.to_string()),
        };
        match done {
            Ok(_) => n += 1,
            Err(why) => eprintln!("3dheat: share.items: {name}: {why}"),
        }
    }
    println!("  Sharing {n} item(s) of the catalogue, as this machine's configuration agrees to");
}

/// The catalogue's items the host could share (blocked ones only counted), and what is shared.
async fn share_index(State(st): State<ShareState>) -> Response {
    // An item whose link leads elsewhere since the host agreed: no longer agreed to, nor shared.
    let store = st.store.clone();
    let moved = tokio::task::spawn_blocking(move || store.withdraw(|_, a| !a.grant.holds())).await.unwrap_or_default();
    if !moved.is_empty() {
        st.store.drop_pieces().await;
        st.audit.write(&serde_json::json!({ "t": now_ms(), "event": "unshared", "reason": "moved", "items": moved.len() }).to_string());
    }
    let agreed: Vec<String> = st.store.agreed.read().unwrap().keys().cloned().collect();
    // The host's own list: with each shared item's place, so the panel can tell what is shared already.
    let shared: Vec<serde_json::Value> = st
        .store
        .shared
        .read()
        .unwrap()
        .iter()
        .map(|s| {
            let mut v = serde_json::to_value(s).unwrap_or_default();
            v["path"] = serde_json::Value::String(s.path.clone());
            if s.units.is_some() {
                v["unitIds"] = serde_json::json!(s.unit_ids);
            }
            v
        })
        .collect();
    let Some(cfg) = st.cfg.clone() else {
        return json(serde_json::json!({ "available": false, "items": [], "blocked": 0, "shared": shared, "agreed": agreed }));
    };
    let (items, blocked) = tokio::task::spawn_blocking(move || share::list(&cfg.blocklist, &cfg.root)).await.unwrap_or_default();
    json(serde_json::json!({ "available": true, "items": items, "blocked": blocked, "shared": shared, "agreed": agreed }))
}

#[derive(serde::Deserialize)]
struct ShareReq {
    /// An item the host agreed to share (`share_agree`); any other is refused.
    path: String,
    /// The host confirms sharing this item marked confidential, warned (only with people entitled to see it).
    #[serde(default)]
    confidential_ok: bool,
    /// A model pack, a car file or a figure pack: only these units, cars or figures (by the pack's ids), with the
    /// pack's own files; replaces an earlier share of some of them. None: the whole item.
    #[serde(default)]
    units: Option<Vec<String>>,
}

#[derive(serde::Deserialize)]
struct PackReq {
    path: String,
}

/// A pack's units, cars or figures with their sizes, for the host to see what sharing some of them sends.
async fn share_pack(State(st): State<ShareState>, body: axum::body::Bytes) -> Response {
    let Ok(req) = serde_json::from_slice::<PackReq>(&body) else {
        return refuse(StatusCode::BAD_REQUEST, "shape");
    };
    let Some(cfg) = st.cfg.clone() else {
        return refuse(StatusCode::NOT_FOUND, "no-catalogue");
    };
    match tokio::task::spawn_blocking(move || share::pack_listing(&cfg.root, &req.path)).await {
        Ok(Ok(v)) => json(v),
        Ok(Err(why)) => refuse(StatusCode::NOT_FOUND, why),
        Err(_) => refuse(StatusCode::INTERNAL_SERVER_ERROR, "failed"),
    }
}

fn refuse(code: StatusCode, why: &str) -> Response {
    let mut r = json(serde_json::json!({ "error": why }));
    *r.status_mut() = code;
    r
}

async fn share_item(State(st): State<ShareState>, body: axum::body::Bytes) -> Response {
    let Ok(req) = serde_json::from_slice::<ShareReq>(&body) else {
        return refuse(StatusCode::BAD_REQUEST, "shape");
    };
    match offer(&st, req).await {
        Ok(item) => json(serde_json::json!({ "item": item })),
        Err((code, why)) => refuse(code, &why),
    }
}

/// Shares one item the host agreed to: checked against the block list, its files hashed and put on offer, its manifest made.
async fn offer(st: &ShareState, req: ShareReq) -> Result<Shared, (StatusCode, String)> {
    let Some(cfg) = st.cfg.clone() else {
        return Err((StatusCode::NOT_FOUND, "no-catalogue".into()));
    };
    let refused = |why: &str| {
        st.audit.write(&serde_json::json!({ "t": now_ms(), "event": "share_refused", "reason": why }).to_string());
        Err((StatusCode::FORBIDDEN, why.to_string()))
    };
    let Some(agreed) = st.store.agreed.read().unwrap().get(&req.path).cloned() else {
        return refused("not-agreed");
    };
    let (verdict, what) = share::verdict(&cfg.blocklist, &cfg.root, &req.path);
    let Some((kind, game, name)) = what else {
        return refused("blocked");
    };
    match verdict {
        share::Verdict::Blocked(why) => return refused(why),
        share::Verdict::Confidential(_) if !req.confidential_ok => return refused("confidential"),
        _ => {}
    }
    let (bl, root, rel) = (cfg.blocklist.clone(), cfg.root.clone(), req.path.clone());
    let confidential_ok = req.confidential_ok;
    let marked = matches!(verdict, share::Verdict::Confidential(_));
    let units = match (&req.units, kind) {
        (Some(u), k) if k.extracted() && !u.is_empty() && u.len() <= share::MAX_FILES => Some(u.clone()),
        (Some(_), _) => return refused("units"),
        (None, _) => None,
    };
    let of = if units.is_some() {
        let (root, rel) = (cfg.root.clone(), req.path.clone());
        tokio::task::spawn_blocking(move || share::pack_listing(&root, &rel).ok().and_then(|l| l["units"].as_array().map(|a| a.len())))
            .await
            .ok()
            .flatten()
    } else {
        None
    };
    // One share at a time: the pieces it writes are not dropped as unused before the item stands.
    let sharing = st.store.sharing.lock().await;
    let pieces = st.store.pieces();
    let grant = agreed.grant.clone();
    let hashed = tokio::task::spawn_blocking(move || -> Result<(PathBuf, Vec<HashedFile>, bool, Option<Vec<String>>), String> {
        // Each file from where the host agreed to: its real place is what is hashed and served.
        let source = root.join(&rel);
        let main = grant.file(&source).ok_or("moved")?;
        let (files, conf, found) = match &units {
            Some(u) => {
                let (f, c, found) = share::files_of_units(&bl, &root, &rel, Some(u), &pieces).map_err(|e| e.to_string())?;
                if found.is_empty() {
                    return Err("units".into());
                }
                (f, c, Some(found))
            }
            // All of a figure pack: a file per figure too, as the members' pages read them.
            None if kind == share::Kind::FigurePack => {
                let (f, c, _) = share::files_of_units(&bl, &root, &rel, None, &pieces).map_err(|e| e.to_string())?;
                (f, c, None)
            }
            None => {
                let (f, c) = share::files_of(&bl, &root, &rel, kind).map_err(|e| e.to_string())?;
                (f, c, None)
            }
        };
        // One confidential file (in a pack's folder) makes the item confidential.
        if conf.is_some() && !confidential_ok {
            return Err("confidential".into());
        }
        let mut out = Vec::with_capacity(files.len());
        let mut total = 0u64;
        for (path, disk) in files {
            // A body taken out of a one-file pack lies among the pieces, and stands for the pack's file.
            let (source, real, disk) = if disk.starts_with(&pieces) {
                (source.clone(), main.clone(), disk)
            } else {
                let real = grant.file(&disk).ok_or("moved")?;
                (disk, real.clone(), real)
            };
            let (hash, size) = share::hash_file(&disk).map_err(|_| "unreadable".to_string())?;
            total += size;
            if total > share::MAX_BYTES {
                return Err("too-large".into());
            }
            out.push(HashedFile { path, disk, source, real, hash, size });
        }
        Ok((main, out, conf.is_some(), found))
    })
    .await
    .unwrap_or_else(|_| Err("failed".into()));
    let (main, files, confidential, found) = match hashed {
        Ok((m, f, c, found)) => (m, f, c || marked, found),
        Err(why) => {
            drop(sharing);
            st.store.drop_pieces().await;
            return refused(&why);
        }
    };
    let manifest = share::Manifest {
        format: "3dheat-share".into(),
        version: 1,
        kind,
        game: crate::text::clean(&game, 80, false),
        name: crate::text::clean(&name, 200, false),
        files: files.iter().map(|f| share::ManifestFile { path: f.path.clone(), hash: f.hash.clone(), size: f.size }).collect(),
    };
    let bytes = serde_json::to_vec(&manifest).unwrap_or_default();
    let mhash = hex::encode(Sha256::digest(&bytes));
    let failed = |_| (StatusCode::INTERNAL_SERVER_ERROR, "state".to_string());
    let mpath = st.store.files.dir().map_err(failed)?.join(&mhash);
    tokio::fs::write(&mpath, &bytes).await.map_err(failed)?;
    let size: u64 = files.iter().map(|f| f.size).sum();
    let item = Shared {
        id: mhash[..16].to_string(),
        kind,
        game: manifest.game.clone(),
        name: manifest.name.clone(),
        size,
        files: files.len(),
        manifest: mhash.clone(),
        confidential,
        hashes: files.iter().map(|f| f.hash.clone()).chain([mhash.clone()]).collect(),
        path: req.path.clone(),
        units: found.as_ref().map(|f| f.len()),
        of: found.as_ref().and(of),
        unit_ids: found.clone().unwrap_or_default(),
    };
    let withdrawn = {
        let mut shared = st.store.shared.write().unwrap();
        // The host took the agreement back while the files were hashed: nothing goes on offer.
        if agreed.stands() {
            let mut assets = st.store.assets.write().unwrap();
            // The same item again, or some of a pack's units again (more of them): the new share takes the earlier one's place.
            let gone = |s: &Shared| s.id == item.id || (item.units.is_some() && s.units.is_some() && s.path == item.path);
            let old: Vec<String> = shared.iter().filter(|s| gone(s)).map(|s| s.id.clone()).collect();
            assets.retain(|_, of| {
                of.retain(|a| a.from.as_ref().is_none_or(|f| !old.contains(&f.item)));
                !of.is_empty()
            });
            let mut put = |hash: &str, path: PathBuf, size: u64, name: String, source: PathBuf, real: PathBuf| {
                let from = Some(Origin { item: item.id.clone(), agreed: agreed.clone(), source, real });
                assets.entry(hash.to_string()).or_default().push(Asset { path, size, name, from });
            };
            put(&mhash, mpath, bytes.len() as u64, "manifest.json".into(), cfg.root.join(&req.path), main);
            for f in &files {
                let leaf = f.path.rsplit('/').next().unwrap_or(&f.path).to_string();
                put(&f.hash, f.disk.clone(), f.size, leaf, f.source.clone(), f.real.clone());
            }
            shared.retain(|s| !gone(s));
            shared.push(item.clone());
        }
        !agreed.stands()
    };
    if withdrawn {
        drop(sharing);
        st.store.withdraw(|_, a| !a.stands());
        st.store.drop_pieces().await;
        return refused("not-agreed");
    }
    drop(sharing);
    st.store.drop_pieces().await;
    // What was shared, with the time, never where it is.
    st.audit.write(
        &serde_json::json!({ "t": now_ms(), "event": "shared", "id": item.id, "kind": kind, "name": item.name, "files": item.files, "bytes": size, "confidential_confirmed": confidential, "units": item.units })
            .to_string(),
    );
    Ok(item)
}

/// A file of an item being shared: its place in the item, the file served, and the catalogue's file it comes from.
struct HashedFile {
    path: String,
    disk: PathBuf,
    source: PathBuf,
    real: PathBuf,
    hash: String,
    size: u64,
}

#[derive(serde::Deserialize)]
struct StopReq {
    id: String,
}

/// Stops sharing an item: its files are no longer on offer, and sharing it again needs the host's agreement again.
async fn share_stop(State(st): State<ShareState>, body: axum::body::Bytes) -> Response {
    let Ok(req) = serde_json::from_slice::<StopReq>(&body) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let Some(path) = st.store.shared.read().unwrap().iter().find(|s| s.id == req.id).map(|s| s.path.clone()) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    st.store.withdraw(|p, _| p == path);
    st.store.drop_pieces().await;
    st.audit.write(&serde_json::json!({ "t": now_ms(), "event": "unshared", "id": req.id }).to_string());
    StatusCode::NO_CONTENT.into_response()
}

async fn hash_file(p: &std::path::Path) -> std::io::Result<(String, u64)> {
    use tokio::io::AsyncReadExt;
    let mut f = tokio::fs::File::open(p).await?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    let mut size = 0u64;
    loop {
        let n = f.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        size += n as u64;
        h.update(&buf[..n]);
    }
    Ok((hex::encode(h.finalize()), size))
}

/// A gateway in this process over a core serving `web_root` (plain HTTP, no
/// request budget, `publish` published by hash), for tests and the fuzzer;
/// inside a Tokio runtime.
pub fn test_gateway(web_root: PathBuf, state_dir: PathBuf, host_token: String, publish: Vec<(String, PathBuf)>) -> Result<Arc<Gateway>, String> {
    let assets = publish.into_iter().map(|(hash, path)| (hash, vec![Asset { path, size: 0, name: "data".into(), from: None }])).collect();
    let store = Arc::new(Store::new(state_dir, 1 << 20, 2, assets));
    let core = core_router(store, Some(web_root), &[], &[], &[]);
    let mut session = Config::default();
    session.cost = auth::Cost::TEST;
    let gcfg = GatewayConfig {
        expose: false,
        allow_origins: vec![],
        session,
        password_phc: None,
        host_token,
        dataset: None,
        tls_cert_pem: None,
        tls_key_pem: None,
        hsts: false,
        mounts: vec![],
        host_mounts: vec![],
        member_mounts: vec![],
        limits: NetLimits { requests_burst: 1e12, requests_per_sec: 1e12, ..NetLimits::default() },
        proxies: TrustedProxies::default(),
        local_claim: true,
        restore: None,
    };
    Gateway::new(gcfg, HostLink::Local { router: core, audit: Arc::new(|_| {}) })
}

/// The gateway's process: `3dheat gateway`, started by the core only.
pub async fn gateway_main() -> i32 {
    let r = gateway::run_child(tokio::io::stdin(), tokio::io::stdout(), heat3d_sandbox::lockdown).await;
    match r {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("{e}");
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// However many changes come while the disk is slow, one writer waits, and it writes the newest state.
    #[test]
    fn waiting_changes_share_one_write() {
        let dir = std::env::temp_dir().join(format!("heat3d-keep-one-{}", auth::token()));
        let file = dir.join("k.json");
        let k = Keeper::new(Some(file.clone()));
        {
            let _slow = k.keep.disk.lock().unwrap();
            for n in 0..50 {
                k.set_extra("n", Some(n.into()));
            }
            assert_eq!(Arc::strong_count(&k.keep), 2, "the keeper and one writer");
        }
        let since = std::time::Instant::now();
        while Arc::strong_count(&k.keep) > 1 && since.elapsed() < Duration::from_secs(10) {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(Keeper::load(&file, now_ms()).map(|s| s.extra["n"].clone()), Some(49.into()));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A session's published files are its own folder's: gone when it ends, what a crash left at the next start, never a
    /// running server's, and never the folder earlier versions used.
    #[tokio::test]
    async fn published_files_go_with_the_session() {
        let state = std::env::temp_dir().join(format!("heat3d-session-files-{}", auth::token()));
        let old = state.join("assets").join("a".repeat(64));
        std::fs::create_dir_all(old.parent().unwrap()).unwrap();
        std::fs::write(&old, "from before").unwrap();
        let root = state.join("session-files");
        // A folder whose server is gone (its lock free), one without a lock, and something that is not ours.
        for d in ["0123456789abcdef01234567", "1123456789abcdef01234567", "keep me"] {
            std::fs::create_dir_all(root.join(d)).unwrap();
            std::fs::write(root.join(d).join("x"), "x").unwrap();
        }
        std::fs::write(root.join("0123456789abcdef01234567.lock"), "").unwrap();
        let store = Arc::new(Store::new(state.clone(), 1 << 20, 1, HashMap::new()));
        let other = SessionFiles::new(&state);
        let theirs = other.dir().unwrap();
        store.files.sweep();
        let left = || {
            let mut l: Vec<String> = std::fs::read_dir(&root).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).filter(|n| !n.ends_with(".lock")).collect();
            l.sort();
            l
        };
        assert_eq!(left(), { let mut l = vec!["keep me".to_string(), theirs.file_name().unwrap().to_string_lossy().to_string()]; l.sort(); l });
        let r = Router::new().route("/api/publish", post(publish)).route("/a/{hash}", get(asset)).with_state(store.clone());
        let put = |name: &str, body: &[u8]| {
            let (r, req) = (r.clone(), Request::builder().method("POST").uri(format!("/api/publish?name={name}")).body(Body::from(body.to_vec())).unwrap());
            async move { r.oneshot(req).await.unwrap() }
        };
        let res = put("m.parquet", b"PAR1 a match PAR1").await;
        assert_eq!(res.status(), StatusCode::OK);
        let hash = hex::encode(Sha256::digest(b"PAR1 a match PAR1"));
        // Not a match: refused, nothing kept and nothing served.
        for (name, body) in [("letter.pdf", &b"%PDF-1.7 ..."[..]), ("letter.csv", b"%PDF-1.7 ..."), ("m.parquet", b"something else"), ("town.glb", b"glTF\x02\0\0\0")] {
            assert_eq!(put(name, body).await.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE, "{name}");
        }
        let long = [&b"%PDF-1.7 "[..], &vec![b'x'; 100_000][..]].concat();
        assert_eq!(put("notes.txt", &long).await.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);
        let mine = store.files.dir().unwrap();
        assert_eq!(std::fs::read_dir(&mine).unwrap().count(), 1);
        let get = r.clone().oneshot(Request::builder().uri(format!("/a/{hash}")).body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!((get.status(), get.headers()[header::CACHE_CONTROL].to_str().unwrap()), (StatusCode::OK, "no-store"));
        drop(get);
        store.files.clear();
        assert!(!mine.exists());
        assert!(theirs.exists());
        assert_eq!(put("m.parquet", b"PAR1 a match PAR1").await.status(), StatusCode::INTERNAL_SERVER_ERROR, "the session is over");
        other.clear();
        assert_eq!(left(), ["keep me"]);
        assert_eq!(std::fs::read_to_string(&old).unwrap(), "from before");
        let _ = std::fs::remove_dir_all(&state);
    }

    async fn call(r: &Router, path: &str, body: serde_json::Value) -> (StatusCode, serde_json::Value) {
        let req = Request::builder().method("POST").uri(path).body(Body::from(body.to_string())).unwrap();
        let res = r.clone().oneshot(req).await.unwrap();
        let code = res.status();
        let bytes = axum::body::to_bytes(res.into_body(), 1 << 20).await.unwrap();
        (code, serde_json::from_slice(&bytes).unwrap_or_default())
    }

    /// The host shares some of a car file and a figure pack (made up: `native/vectors/share`), then more of them, then
    /// stops: members are offered a file per body and an index, only of what was named; what no item has is deleted.
    #[tokio::test]
    async fn cars_and_figures_are_shared_body_by_body() {
        let base = std::env::temp_dir().join(format!("heat3d-share-pieces-{}", auth::token()));
        let vectors = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../vectors/share");
        let root = base.join("levels");
        std::fs::create_dir_all(root.join("racer")).unwrap();
        std::fs::create_dir_all(root.join("figure-packs/mine")).unwrap();
        std::fs::copy(vectors.join("cars.h3dcars"), root.join("racer/racer.h3dcars")).unwrap();
        std::fs::copy(vectors.join("figures.json"), root.join("figure-packs/mine/figures.json")).unwrap();
        let state = base.join("state");
        std::fs::create_dir_all(&state).unwrap();
        let store = Arc::new(Store::new(state.clone(), 1 << 20, 1, HashMap::new()));
        let cfg = ShareConfig { root, blocklist: share::Blocklist::default(), agreed: Vec::new() };
        let r = share_router(ShareState { store: store.clone(), audit: Arc::new(AuditLog::new(&state)), cfg: Some(cfg) });
        let pieces = || std::fs::read_dir(state.join("pieces")).map(|d| d.count()).unwrap_or(0);
        for (path, first, more, wrong) in [
            ("racer/racer.h3dcars", "syn_saloon_1", "syn_saloon_2", "syn_saloon_9"),
            ("figure-packs/mine/figures.json", "t-72b3", "tiger-i-e@synth one", "nothing"),
        ] {
            let (_, list) = call(&r, "/pack", serde_json::json!({ "path": path })).await;
            let units = list["units"].as_array().unwrap();
            assert_eq!(units.len(), 3, "{path}");
            let size = |id: &str| units.iter().find(|u| u["id"] == id).unwrap()["size"].as_u64().unwrap();
            // Nothing without the host's agreement, also not to a page that says it otherwise.
            let (code, e) = call(&r, "/", serde_json::json!({ "path": path, "rights": true, "allow_extracted": true, "units": [first] })).await;
            assert_eq!((code, e["error"].as_str().unwrap()), (StatusCode::FORBIDDEN, "not-agreed"));
            assert_eq!(call(&r, "/agree", serde_json::json!({ "paths": [path] })).await.0, StatusCode::FORBIDDEN);
            let (_, a) = call(&r, "/agree", serde_json::json!({ "paths": [path, "nothing/here.glb"], "rights": true })).await;
            assert_eq!((&a["agreed"], &a["refused"]), (&serde_json::json!([path]), &serde_json::json!(["nothing/here.glb"])));
            let ask = |units: serde_json::Value| serde_json::json!({ "path": path, "units": units });
            let (_, e) = call(&r, "/", ask(serde_json::json!([wrong]))).await;
            assert_eq!(e["error"], "units");
            assert_eq!(pieces(), 0, "nothing is left of a refused share");
            let (_, a) = call(&r, "/", ask(serde_json::json!([first.to_uppercase()]))).await;
            assert_eq!((&a["item"]["units"], &a["item"]["of"], &a["item"]["files"]), (&serde_json::json!(1), &serde_json::json!(3), &serde_json::json!(2)), "{a}");
            assert_eq!(a["item"]["size"].as_u64().unwrap(), list["base"].as_u64().unwrap() + size(first));
            assert_eq!(pieces(), 2);
            let (_, b) = call(&r, "/", ask(serde_json::json!([first, more]))).await;
            assert_eq!(b["item"]["size"].as_u64().unwrap(), list["base"].as_u64().unwrap() + size(first) + size(more));
            // One item still, its first body the same file as before (members keep it), every file on offer and there.
            let shared = store.shared.read().unwrap().clone();
            assert_eq!(shared.len(), 1);
            assert_eq!((shared[0].unit_ids.len(), pieces()), (2, 3));
            let on = store.assets.read().unwrap().clone();
            for h in &shared[0].hashes {
                assert_eq!((on[h].len(), share::hash_file(&on[h][0].path).unwrap().0), (1, h.clone()));
            }
            let (code, _) = call(&r, "/stop", serde_json::json!({ "id": b["item"]["id"] })).await;
            assert_eq!(code, StatusCode::NO_CONTENT);
            assert_eq!((pieces(), store.assets.read().unwrap().len()), (0, 0));
        }
        // All of a figure pack is a file per figure too; all of a car file is the file itself.
        for (path, files) in [("figure-packs/mine/figures.json", 4), ("racer/racer.h3dcars", 1)] {
            // Stopping it took the agreement back too.
            assert_eq!(call(&r, "/", serde_json::json!({ "path": path })).await.1["error"], "not-agreed");
            call(&r, "/agree", serde_json::json!({ "paths": [path], "rights": true })).await;
            let (_, a) = call(&r, "/", serde_json::json!({ "path": path })).await;
            assert_eq!((a["item"]["files"].as_u64(), a["item"]["units"].is_null()), (Some(files), true), "{a}");
        }
        let _ = std::fs::remove_dir_all(&base);
    }
}

//! `3dheat serve`: hosts a multiplayer session from the web build, with the
//! native core's data API at `/v1`. Open the host address it prints in a browser
//! to be the host; others open the join address. See docs/multiplayer.md and
//! docs/native-app.md. Headless (`3dheat`) or from the app (`3dheat-app serve`,
//! `3dheat-app --host ...` beside the window).

use heat3d_session::auth::Cost;
use heat3d_session::proxy::{Net, TrustedProxies};
use heat3d_session::server::{start, GatewayCommand, ServeConfig, ShareConfig};
use heat3d_session::share::Blocklist;
use heat3d_session::tls::{local_ips, TlsMode};
use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::Arc;

use heat3d_core::service::Core;

const USAGE: &str = "\
3dheat serve - host a 3DHeat multiplayer session

USAGE:
    3dheat serve [OPTIONS]

OPTIONS:
    --port N               Port (default 7878)
    --bind ADDR            Address to listen on (default 0.0.0.0; 127.0.0.1 with --plain-http)
    --web DIR              The web build to serve (default: ./dist, or dist next to the program)
    --name NAME            The session's name
    --password-env VAR     The session password, from an environment variable (at least 12 characters)
    --password-file FILE   The session password, from the first line of a file
    --no-waiting-room      Members with the password join at once (invite links always do)
    --max-clients N        Members at most (default: no fixed number; the connection limit and
                           the per-member budgets bound it)
    --max-per-addr N       Clients from one address not let in yet (waiting room) at most (default 3)
    --max-members-per-addr N
                           Members from one address once in (invite link, admitted) at most
                           (default 256: a team behind one office address)
    --max-waiting N        Clients in the waiting room at most (default 64)
    --max-connections N    TCP connections at most, all clients together (default 4096)
    --publish FILE         Publish a file for members to fetch by its hash (repeatable; the first is the session's data)
    --cert FILE --key FILE Use this certificate (PEM) instead of the self-signed one
    --plain-http           No TLS: only on this machine (binds 127.0.0.1)
    --allow-origin ORIGIN  Also accept the WebSocket from this origin (a dev server; repeatable)
    --state-dir DIR        Where the certificate and uploads are kept
    --host-token HEX       The host's token (default: a new random one each start)
    --network-later        Listen on this machine only until the host opens the session to the
                           network (the session panel's Invite people does); the app's own session
    --keep-session FILE    Keep the session's lasting part (members, invites, bans, the password, whether
                           it was open to the network or public) in FILE while it runs, and take it up
                           again at the start when it was used within a day (the app's session after a
                           restart or a crash). With --network-later one that others could come in to
                           waits for the host: nobody gets in before the host goes on with it
    --no-sandbox           Run the network gateway inside this process, not as its own
                           locked-down process (for debugging; not with --expose-internet)
    --expose-internet      EXPERT: answer addresses outside the local network (needs TLS).
                           Use a strong password, invite links and the waiting room.
    --direct               Make the session public through this machine's router once it runs:
                           the router is asked (UPnP, NAT-PMP or PCP) to forward the port for
                           two hours at a time, renewed while it runs and removed when it stops.
                           No filtering proxy in front: use a password and invite links.
                           Giving this flag is your OK to it (see docs/multiplayer.md)
    --direct-cert KIND     The certificate guests see with --direct: self-signed (default; browsers
                           warn, the link carries its fingerprint), ip (Let's Encrypt for the public
                           address), domain or duckdns (named in the local config)
    --direct-address IP    With --direct: the public address guests use, when the router does not
                           say it (you forwarded the port by hand); no website is asked for it
    --trusted-proxy ADDR   A reverse proxy (address or network) whose X-Forwarded-For /
                           X-Real-IP name the client (repeatable); nobody else's are believed
    --trust-cloudflared    Believe CF-Connecting-IP from cloudflared on this machine (a tunnel
                           you run yourself; the server's own tunnel does this by itself)
    --local-config FILE    This machine's settings for going public and sharing (default:
                           local.json in the state folder; never put it in a repository)
    --catalog DIR          The catalogue folder items may be shared from (default: HEAT3D_LEVELS)
    --video-streams N      Video views of their own for members whose device cannot draw
                           the data, at most (default: as many as the GPU and encoders take;
                           followers of the host share one; 0: none). Needs the app's native
                           viewport; LAN only
    --auto-update          Update by itself when a newer release is out (signature checked;
                           used from the next start). Without it the server only says so.
                           Also `\"autoUpdate\": true` in the local config
    --no-update-check      Do not ask GitHub for a newer release (also HEAT3D_NO_UPDATE=1)
    --open                 Open the host page in this machine's browser once the server runs
    --no-local-claim       The host's browser on this machine may not take the host's place
                           without the host address (Host this session, in the panel)

OTHER COMMANDS:
    3dheat --check-update  Say whether a newer release is out
    3dheat update [--yes]  Update this copy (asks first, unless --yes)
    3dheat healthcheck [--port N]
                           Exit 0 when a server answers on this machine (for containers)
    3dheat --version       This program's version
";

pub const HELP: &str = USAGE;

/// Where the host's panel reads the server's card (join links) and stops the server: the host's token only.
pub const SERVER_ROUTE: &str = "/__heat3d/server";

/// What `--direct` opened, for the console: address, port, how long, the certificate, what to check.
fn print_direct(s: &serde_json::Value) {
    let until = |ms: &serde_json::Value| {
        ms.as_u64()
            .map(|m| {
                let left = m.saturating_sub(crate::direct::now_ms()) / 60_000;
                if left >= 48 * 60 {
                    format!("{} days", left / 1440)
                } else {
                    format!("{} h {} min", left / 60, left % 60)
                }
            })
            .unwrap_or_else(|| "until it is removed".into())
    };
    if s["phase"] != "on" {
        println!("  Direct (router): FAILED - {}", s["error"].as_str().unwrap_or("unknown"));
        return;
    }
    let d = &s["direct"];
    println!("  Direct (router): ON - the internet reaches this server without a filtering proxy");
    // The server's own certificate: its fingerprint rides in the link (the app checks it; a browser warns once).
    let fp = match d["cert"]["kind"].as_str() {
        Some("self-signed") | None => d["cert"]["fingerprint"].as_str().map(|f| format!("&fp={}", f.replace(':', "").to_ascii_lowercase())).unwrap_or_default(),
        _ => String::new(),
    };
    println!("    Join (send this): {}/#join{fp}", s["url"].as_str().unwrap_or(""));
    match d["how"].as_str() {
        Some(how) => println!("    Router forward: {} port {} -> this machine ({how}), lease left {}, renewed while running", d["v4"].as_str().unwrap_or("?"), d["port"], until(&d["until"])),
        None if d["typed"] == true => println!("    Address as you gave it; the port is forwarded by hand (nothing renewed)"),
        None if d["routerError"].is_string() => println!("    The router forwards nothing ({}): forward TCP port {} to this machine by hand", d["routerError"].as_str().unwrap_or(""), d["port"]),
        None => println!("    No IPv4 forward (IPv6 only)"),
    }
    if d["v4Shared"] == true {
        println!("    NOTE: the router's own address is shared (carrier-grade NAT): IPv4 guests cannot reach you");
    }
    match d["v6"].as_str() {
        Some("pinhole") => println!("    IPv6: {} port {} open in the router's firewall (pinhole)", d["v6Address"].as_str().unwrap_or("?"), s["modes"]["direct"]["port"]),
        Some("open") => println!("    IPv6: {} (the router's IPv6 firewall is off)", d["v6Address"].as_str().unwrap_or("?")),
        Some("manual") => println!("    IPv6: {} - open TCP port {} for it in the router's IPv6 firewall to use it", d["v6Address"].as_str().unwrap_or("?"), s["modes"]["direct"]["port"]),
        _ => {}
    }
    let c = &d["cert"];
    match c["kind"].as_str() {
        Some("self-signed") | None => {
            println!("    Certificate: self-signed, ends in {} - guests' browsers warn; they compare this fingerprint:", until(&c["until"]));
            println!("      SHA-256 {}", c["fingerprint"].as_str().unwrap_or("?"));
        }
        Some(k) => println!("    Certificate: {k} for {} (trusted by browsers), ends in {}, renewed by itself", c["subject"].as_str().unwrap_or("?"), until(&c["until"])),
    }
    if let Some(e) = c["error"].as_str() {
        println!("    The certificate asked for could not be had: {e}");
    }
    for ch in s["checks"].as_array().into_iter().flatten() {
        let ok = ch["ok"] == true;
        println!("    Check {}: {}{}", ch["what"].as_str().unwrap_or(""), if ok { "ok " } else { "NOT OK " }, ch["detail"].as_str().unwrap_or(""));
    }
    if let Some(h) = d["firewall"]["hint"].as_str() {
        println!("    This machine's firewall: if guests cannot connect, run: {h}");
    } else if d["firewall"]["platform"] == "windows" && d["firewall"]["added"] != true {
        println!("    Windows firewall: if guests cannot connect, allow 3dheat for this port (the session panel can add the rule)");
    }
}

/// The join addresses of a server on `ip`: every local network's when it listens on all of them.
pub fn join_links(scheme: &str, ip: IpAddr, port: u16) -> Vec<String> {
    let fmt = |a: IpAddr| if a.is_ipv6() { format!("[{a}]") } else { a.to_string() };
    if ip.is_unspecified() {
        let v: Vec<IpAddr> = local_ips().into_iter().filter(|a| !a.is_loopback() && heat3d_session::lan::is_local(*a)).collect();
        crate::joins::rank(v, &crate::joins::adapters(), outward_ip()).into_iter().map(|a| format!("{scheme}://{}:{port}/#join", fmt(a))).collect()
    } else {
        vec![format!("{scheme}://{}:{port}/#join", fmt(ip))]
    }
}

/// The log's join lines: the addresses that answer, or, on this machine only, where people join once invited.
pub fn join_lines(joins: &[String], local_only: bool) -> Vec<String> {
    if !local_only {
        return joins.iter().map(|j| format!("  Join: {j}")).collect();
    }
    let mut v = vec!["  Nobody else can join yet: the session panel's Invite people opens it to your network (and Open to the internet beyond).".to_string()];
    v.extend(joins.iter().map(|j| format!("  Join, once you invite people: {j}")));
    v
}

/// This machine's address on the network its traffic leaves by (the default route; a VPN's, when one
/// is on, which is why it only breaks ties: `joins::rank`). A UDP socket "connected" to an outside
/// address says it; nothing is sent.
fn outward_ip() -> Option<IpAddr> {
    let s = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    s.connect("192.0.2.1:9").ok()?;
    s.local_addr().ok().map(|a| a.ip()).filter(|a| !a.is_unspecified())
}

/// The log's lines for a session taken up again: one that waits for the host's word lets nobody in and is on this
/// machine only; else who may come back.
pub fn kept_lines(k: &heat3d_session::server::KeepState, waits: bool) -> Vec<String> {
    let (members, invites) = guests(k);
    if waits {
        return vec![format!(
            "  Your session from before is still there ({members} member(s), {invites} invite link(s)), but nobody can come in: it waits until you go on with it or end it (session panel)."
        )];
    }
    if members == 0 {
        return vec!["  The session from before is taken up again: nobody else was in it".into()];
    }
    vec![format!("  The session from before is taken up again: {members} member(s) may come back by themselves")]
}

/// The members besides the host, and the invite links that still hold.
fn guests(k: &heat3d_session::server::KeepState) -> (usize, usize) {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
    k.session.as_ref().map_or((0, 0), |s| {
        let left = |i: &&heat3d_session::session::KeptInvite| i.expires > now && (i.redeemed.len() as u32) < i.uses;
        (s.members.iter().filter(|m| m.role != heat3d_session::proto::Role::Host as i32).count(), s.invites.iter().filter(left).count())
    })
}

/// The session from before that waits for the host's word, for the host's panel: what it is and what going on opens. No names, no links.
fn kept_json(k: Option<&heat3d_session::server::KeepState>) -> serde_json::Value {
    let Some(k) = k else { return serde_json::Value::Null };
    let (members, invites) = guests(k);
    serde_json::json!({
        "since": k.since, "used": k.saved_at, "members": members, "invites": invites,
        "password": k.session.as_ref().is_some_and(|s| s.password_phc.is_some()),
        "network": k.network, "public": k.extra.contains_key(crate::public::KEPT_PUBLIC),
    })
}

/// The card's JSON: `joins` are the addresses that answer now (none while the server listens on this
/// machine only, `--network-later`), `lanJoins` the network's addresses once the host opens it.
pub fn card_json(name: &str, lan_joins: &[String], fingerprint: Option<&str>, network: &str) -> serde_json::Value {
    let joins: &[String] = if network == "local" { &[] } else { lan_joins };
    serde_json::json!({ "name": name, "joins": joins, "lanJoins": lan_joins, "fingerprint": fingerprint, "version": crate::update::current(), "network": network, "firewall": crate::firewall::platform() })
}

/// The server's card for the host's panel: its name and join links (GET), and Stop (POST `/stop`).
/// The certificate's fingerprint once the server runs (for the card: people joining from the app compare it).
type Fingerprint = Arc<std::sync::Mutex<Option<String>>>;

/// The running server's control, once it runs (the card answers who can reach it, and opens it).
type ControlCell = Arc<std::sync::OnceLock<Arc<heat3d_session::server::Control>>>;

fn server_router(name: String, joins: Vec<String>, fingerprint: Fingerprint, control: ControlCell, stop: Arc<tokio::sync::Notify>, by_host: Arc<std::sync::atomic::AtomicBool>, public: Arc<crate::public::Public>) -> axum::Router {
    use axum::routing::{get, post};
    let json = || [(axum::http::header::CONTENT_TYPE, "application/json"), (axum::http::header::CACHE_CONTROL, "no-store")];
    let (c2, c3, c4) = (control.clone(), control.clone(), control.clone());
    let (j2, j3) = (joins.clone(), joins.clone());
    axum::Router::new()
        .route(
            "/",
            get(move || {
                let fp = fingerprint.lock().unwrap().clone();
                // "local": this machine only until the host opens it (`--network-later`); "network": the local network too.
                let network = control.get().map(|c| c.network()).unwrap_or("local");
                let mut info = card_json(&name, &joins, fp.as_deref(), network);
                info["kept"] = kept_json(control.get().and_then(|c| c.waiting()).as_ref());
                async move { (json(), info.to_string()) }
            }),
        )
        // The session from before, after a restart: the host goes on with it (open again as it was) or ends it.
        .route(
            "/kept/go-on",
            post(move || {
                let (control, joins, public) = (c3.clone(), j3.clone(), public.clone());
                async move {
                    let done = match control.get() {
                        Some(c) => c.go_on().await,
                        None => None,
                    };
                    let network = control.get().map(|c| c.network()).unwrap_or("local");
                    let mut error = None;
                    let mut goes_public = false;
                    if let Some((k, opened)) = done {
                        goes_public = opened.is_ok() && public.resume_public(&k);
                        println!("  You go on with your session from before: its members and invite links work again{}", if network == "local" { ", on this PC only until you invite people" } else { ", open to the network now:" });
                        if network != "local" {
                            for j in &joins {
                                println!("  Join: {j}");
                            }
                        }
                        if goes_public {
                            println!("  Going public again the way it was");
                        }
                        error = opened.err();
                    }
                    (json(), serde_json::json!({ "network": network, "public": goes_public, "error": error }).to_string())
                }
            }),
        )
        .route(
            "/kept/end",
            post(move || {
                let control = c4.clone();
                async move {
                    let ended = match control.get() {
                        Some(c) => c.end_waiting().await,
                        None => false,
                    };
                    if ended {
                        println!("  Your session from before is ended: its members and invite links do not work any more");
                    }
                    (json(), serde_json::json!({ "network": control.get().map(|c| c.network()).unwrap_or("local") }).to_string())
                }
            }),
        )
        .route(
            "/network",
            post(move || {
                let control = c2.clone();
                let joins = j2.clone();
                async move {
                    let was = control.get().map(|c| c.network()).unwrap_or("local");
                    let r = match control.get() {
                        Some(c) => c.open_lan().await,
                        None => Err("the session server is starting".into()),
                    };
                    if r.is_ok() && was == "local" {
                        // The log says it as it is: from now on the network's addresses answer.
                        println!("  Open to the network now (the host invited people):");
                        for j in &joins {
                            println!("  Join: {j}");
                        }
                    }
                    let status = if r.is_ok() { axum::http::StatusCode::OK } else { axum::http::StatusCode::CONFLICT };
                    (status, json(), serde_json::json!({ "network": control.get().map(|c| c.network()).unwrap_or("local"), "error": r.err() }).to_string())
                }
            }),
        )
        .route(
            "/stop",
            post(move || {
                let stop = stop.clone();
                by_host.store(true, std::sync::atomic::Ordering::SeqCst);
                async move {
                    // After the answer is out: the page is told before the connection goes.
                    tokio::spawn(async move {
                        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
                        stop.notify_one();
                    });
                    axum::http::StatusCode::NO_CONTENT
                }
            }),
        )
}

/// Opens an address in this machine's browser (the host page: the server's own machine only).
pub fn open_in_browser(url: &str) {
    // This machine's own page over plain HTTP: the server answers it on loopback, and the browser then
    // shows no warning about the session's self-signed certificate.
    let local = url.strip_prefix("https://127.0.0.1:").map(|rest| format!("http://127.0.0.1:{rest}"));
    let url = local.as_deref().unwrap_or(url);
    // Windows: ShellExecute hands the address to the default browser as it is. `explorer <url>` drops an
    // address with a `#` part (the host page's key) and opens the Documents folder instead.
    #[cfg(windows)]
    let r = {
        #[link(name = "shell32")]
        unsafe extern "system" {
            fn ShellExecuteW(
                hwnd: *mut std::ffi::c_void,
                op: *const u16,
                file: *const u16,
                params: *const u16,
                dir: *const u16,
                show: i32,
            ) -> isize;
        }
        let wide = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
        let (op, file) = (wide("open"), wide(url));
        // SAFETY: NUL-terminated UTF-16 strings that outlive the call; no owner window; SW_SHOWNORMAL.
        let h = unsafe { ShellExecuteW(std::ptr::null_mut(), op.as_ptr(), file.as_ptr(), std::ptr::null(), std::ptr::null(), 1) };
        // ShellExecute reports success with a value above 32.
        if h > 32 { Ok(()) } else { Err(std::io::Error::other(format!("ShellExecute returned {h}"))) }
    };
    #[cfg(target_os = "macos")]
    let r = std::process::Command::new("open").arg(url).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let r = std::process::Command::new("xdg-open").arg(url).spawn();
    if let Err(e) = r {
        eprintln!("3dheat: could not open the browser ({e}); open the host address yourself");
    }
}

/// The server's small window (Windows, started by a double-click): what runs,
/// the join address, the host page again, and Stop. A message box on its own
/// thread, shown again after each "open the host page".
#[cfg(windows)]
fn server_window(name: String, host_url: String, join: String, stop: Arc<tokio::sync::Notify>) {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn MessageBoxW(owner: *mut std::ffi::c_void, text: *const u16, caption: *const u16, kind: u32) -> i32;
    }
    let wide = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    std::thread::spawn(move || loop {
        let text = wide(&format!(
            "Your 3DHeat session \"{name}\" is running on this PC.\n\n\
             The host page is open in your browser. Invite people from there: \
             open the Session panel and press Invite people.\n\n\
             Others on your network can also join at:\n{join}\n\n\
             Yes: open the host page again.\nNo: stop the session server."
        ));
        let caption = wide("3DHeat session server");
        // MB_YESNO | MB_ICONINFORMATION
        // SAFETY: both strings are NUL-terminated UTF-16 that outlive the call; no owner window.
        let answer = unsafe { MessageBoxW(std::ptr::null_mut(), text.as_ptr(), caption.as_ptr(), 0x4 | 0x40) };
        if answer == 6 {
            open_in_browser(&host_url);
            continue;
        }
        stop.notify_one();
        break;
    });
}

#[cfg(not(windows))]
fn server_window(_name: String, _host_url: String, _join: String, _stop: Arc<tokio::sync::Notify>) {}

/// `healthcheck [--port N]`: whether a server listens on this machine's port.
pub fn healthcheck(args: &[String]) -> ! {
    let port = args
        .iter()
        .position(|a| a == "--port")
        .and_then(|i| args.get(i + 1))
        .and_then(|p| p.parse::<u16>().ok())
        .unwrap_or(7878);
    let to = SocketAddr::from(([127, 0, 0, 1], port));
    match std::net::TcpStream::connect_timeout(&to, std::time::Duration::from_secs(3)) {
        Ok(_) => std::process::exit(0),
        Err(e) => {
            eprintln!("3dheat: nothing answers on {to}: {e}");
            std::process::exit(1)
        }
    }
}

/// Before the server starts: what would make it fail, said plainly. The port is
/// tried (and let go again), the certificate files read, the web build looked for.
pub fn preflight(bind: SocketAddr, tls: &TlsMode, web: Option<&std::path::Path>, web_given: bool) -> Result<(), String> {
    if let TlsMode::Files { cert, key } = tls {
        for (what, file, marker) in [("--cert", cert, "CERTIFICATE"), ("--key", key, "PRIVATE KEY")] {
            let text = std::fs::read_to_string(file).map_err(|e| match e.kind() {
                std::io::ErrorKind::NotFound => format!("{what} {}: there is no such file", file.display()),
                std::io::ErrorKind::PermissionDenied => format!("{what} {}: this user may not read it", file.display()),
                _ => format!("{what} {}: {e}", file.display()),
            })?;
            if !text.contains("-----BEGIN") || !text.contains(marker) {
                return Err(format!("{what} {}: not a PEM file with a {} in it", file.display(), marker.to_lowercase()));
            }
        }
    }
    if web_given && !web.is_some_and(|w| w.join("index.html").is_file()) {
        return Err(format!(
            "--web {}: no index.html there (the web build: run `npm run build` and pass its dist folder)",
            web.map(|w| w.display().to_string()).unwrap_or_default()
        ));
    }
    match std::net::TcpListener::bind(bind) {
        Ok(l) => drop(l),
        Err(e) => {
            let port = bind.port();
            return Err(match e.kind() {
                std::io::ErrorKind::AddrInUse => format!(
                    "port {port} on {} is in use by another program (another `3dheat serve`?): stop it, or pick another port with --port N",
                    bind.ip()
                ),
                std::io::ErrorKind::PermissionDenied => format!(
                    "port {port} may not be opened by this user (ports below 1024 need rights on Linux; or another program holds it exclusively): use --port N from 1024 up"
                ),
                std::io::ErrorKind::AddrNotAvailable => format!("--bind {}: not an address of this machine", bind.ip()),
                _ => format!("port {port} on {} could not be opened: {e}", bind.ip()),
            });
        }
    }
    Ok(())
}

/// Whether a session could start on `port` (all addresses) with this web build: what would stop it, said plainly.
/// For the app's "Host a session", which must not end the app the way `serve` ends `3dheat` on such an error.
pub fn can_serve(port: u16, web: Option<&std::path::Path>) -> Result<(), String> {
    preflight(SocketAddr::from(([0, 0, 0, 0], port)), &TlsMode::Off, web, false)
}

/// `gateway`: the session server's network gateway, started by `serve` only
/// (its settings and connections come over standard input).
pub async fn gateway() -> ! {
    std::process::exit(heat3d_session::server::gateway_main().await)
}

/// `sandbox-check`: starts a gateway process locked down as `serve` does and
/// has it try what a gateway someone took over would try: read and list the
/// user's files, write there, connect to this machine, listen, start a
/// program. Prints each, and fails when any was allowed.
pub async fn sandbox_check() -> ! {
    let dir = std::env::temp_dir().join(format!("heat3d-sandbox-check-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    let file = dir.join("secret.txt");
    let _ = std::fs::write(&file, "a file of the user's");
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap_or_else(|e| fail(&format!("listen: {e}")));
    let port = listener.local_addr().map(|a| a.port()).unwrap_or(0);
    let exe = std::env::current_exe().unwrap_or_else(|e| fail(&e.to_string()));
    let (f, d, p) = (file.display().to_string(), dir.display().to_string(), port.to_string());
    let mut child = heat3d_sandbox::spawn(&exe, &["gateway-probe", &quote(&f), &quote(&d), &p]).unwrap_or_else(|e| fail(&format!("starting the gateway: {e}")));
    let mut out = String::new();
    use tokio::io::AsyncBufReadExt;
    let mut lines = tokio::io::BufReader::new(&mut child.stdout).lines();
    let read = async {
        while let Ok(Some(l)) = lines.next_line().await {
            // The gateway listens: try to reach it, as a client on this machine would.
            if let Some(p) = l.strip_prefix("PORT ").and_then(|p| p.trim().parse::<u16>().ok()) {
                let to = std::net::SocketAddr::from(([127, 0, 0, 1], p));
                let _ = tokio::time::timeout(std::time::Duration::from_secs(2), tokio::net::TcpStream::connect(to)).await;
                continue;
            }
            out.push_str(&l);
            out.push('\n');
        }
    };
    let _ = tokio::time::timeout(std::time::Duration::from_secs(30), read).await;
    child.wait().await;
    let _ = std::fs::remove_dir_all(&dir);
    let how = heat3d_sandbox::started_as();
    if !how.is_empty() {
        println!("{how}");
    }
    print!("{out}");
    let lines: Vec<&str> = out.lines().filter(|l| l.ends_with(": ALLOWED") || l.ends_with(": blocked")).collect();
    let allowed = lines.iter().filter(|l| l.ends_with("ALLOWED")).count();
    std::process::exit(if lines.len() == 6 && allowed == 0 { 0 } else { 1 })
}

/// `gateway-probe FILE DIR PORT`: the inside of `sandbox-check`.
pub fn gateway_probe(args: &[String]) -> ! {
    let said = heat3d_sandbox::lockdown().unwrap_or_else(|e| format!("lockdown failed: {e}"));
    println!("{said}");
    let port = args.get(2).and_then(|p| p.parse().ok()).unwrap_or(9);
    for l in heat3d_sandbox::probe(args.first().map(String::as_str).unwrap_or(""), args.get(1).map(String::as_str).unwrap_or(""), port) {
        println!("{l}");
    }
    std::process::exit(0)
}

/// An argument with spaces, quoted for the Windows command line (paths here have no quotes).
fn quote(s: &str) -> String {
    if cfg!(windows) && s.contains(' ') {
        format!("\"{s}\"")
    } else {
        s.to_string()
    }
}

fn fail(msg: &str) -> ! {
    eprintln!("3dheat: {msg}\n\n{USAGE}");
    std::process::exit(2);
}

fn state_dir() -> PathBuf {
    // A test beside the user's own server keeps its own (as `--state-dir`).
    if let Some(d) = std::env::var_os("HEAT3D_STATE_DIR").filter(|d| !d.is_empty()) {
        return PathBuf::from(d);
    }
    let base = std::env::var_os("APPDATA")
        .or_else(|| std::env::var_os("XDG_STATE_HOME"))
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/state")));
    crate::own_folders::guarded(base.unwrap_or_else(|| PathBuf::from(".")).join("3dheat").join("serve"))
}

fn web_root() -> Option<PathBuf> {
    let here = PathBuf::from("dist");
    if here.join("index.html").is_file() {
        return Some(here);
    }
    let exe = std::env::current_exe().ok()?;
    let near = exe.parent()?.join("dist");
    near.join("index.html").is_file().then_some(near)
}

/// Runs `serve` with `rest` (the options after it) until stopped. The data API
/// answers from `core`, which the app shares with its window. `default_web` is
/// the viewer to serve when `--web` is not given (the app's bundled one).
pub async fn serve(rest: Vec<String>, core: Arc<Core>, default_web: Option<PathBuf>) {
    match run(rest, core, default_web, None).await {
        Ok(0) => {}
        Ok(code) => std::process::exit(code),
        Err(e) => {
            eprintln!("3dheat: {e}");
            std::process::exit(2);
        }
    }
}

/// The session the app hosts by itself (`serve_app`), once it runs.
pub struct AppServer {
    pub port: u16,
    pub fingerprint: Option<String>,
    pub control: Arc<heat3d_session::server::Control>,
    /// The session's lasting part: forgotten when the host ends the session.
    pub keeper: Arc<heat3d_session::server::Keeper>,
}

/// What the app holds of the session it hosts: Stop, and word when it runs.
pub struct AppHooks {
    pub stop: Arc<tokio::sync::Notify>,
    pub ready: Option<tokio::sync::oneshot::Sender<AppServer>>,
}

/// `serve` inside the app: never ends the app. Returns when the server stops
/// (`Ok`) or, said plainly, why it could not start or ended (`Err`).
pub async fn serve_app(rest: Vec<String>, core: Arc<Core>, default_web: Option<PathBuf>, hooks: AppHooks) -> Result<(), String> {
    match run(rest, core, default_web, Some(hooks)).await {
        Ok(0) => Ok(()),
        Ok(_) => Err("the session server stopped with an error".into()),
        Err(e) => Err(e),
    }
}

async fn run(rest: Vec<String>, core: Arc<Core>, default_web: Option<PathBuf>, mut hooks: Option<AppHooks>) -> Result<i32, String> {
    let mut port = 7878u16;
    let mut bind: Option<IpAddr> = None;
    let mut web: Option<PathBuf> = None;
    let mut plain = false;
    let mut no_sandbox = false;
    let mut trusted: Vec<Net> = Vec::new();
    let mut trust_cloudflared = false;
    let mut local_config: Option<PathBuf> = None;
    let mut catalog: Option<PathBuf> = None;
    let mut auto_update = false;
    let mut update_check = true;
    let mut open = false;
    let mut window = false;
    let mut direct = false;
    let mut direct_cert: Option<crate::acme::CertKind> = None;
    let mut direct_address: Option<String> = None;
    let (mut cert, mut key) = (None, None);
    let mut cfg = ServeConfig::new("0.0.0.0:7878".parse().unwrap(), state_dir());
    let mut i = 0;
    let val = |i: &mut usize, name: &str| -> String {
        *i += 1;
        rest.get(*i)
            .cloned()
            .unwrap_or_else(|| fail(&format!("{name} needs a value")))
    };
    while i < rest.len() {
        match rest[i].as_str() {
            "--port" => {
                port = val(&mut i, "--port")
                    .parse()
                    .unwrap_or_else(|_| fail("--port: a number"))
            }
            "--bind" => {
                bind = Some(
                    val(&mut i, "--bind")
                        .parse()
                        .unwrap_or_else(|_| fail("--bind: an IP address")),
                )
            }
            "--web" => web = Some(PathBuf::from(val(&mut i, "--web"))),
            "--name" => cfg.session.name = val(&mut i, "--name"),
            "--password-env" => {
                let var = val(&mut i, "--password-env");
                cfg.password = Some(
                    std::env::var(&var).unwrap_or_else(|_| fail(&format!("{var} is not set"))),
                );
            }
            "--password-file" => {
                let f = val(&mut i, "--password-file");
                let text =
                    std::fs::read_to_string(&f).unwrap_or_else(|e| fail(&format!("{f}: {e}")));
                cfg.password = Some(text.lines().next().unwrap_or("").trim_end().to_string());
            }
            "--no-waiting-room" => cfg.session.waiting_room = false,
            "--max-clients" => {
                cfg.session.max_clients = val(&mut i, "--max-clients")
                    .parse()
                    .unwrap_or_else(|_| fail("--max-clients: a number"))
            }
            "--max-per-addr" => {
                cfg.session.max_per_addr = val(&mut i, "--max-per-addr")
                    .parse()
                    .unwrap_or_else(|_| fail("--max-per-addr: a number"))
            }
            "--max-members-per-addr" => {
                cfg.session.max_members_per_addr = val(&mut i, "--max-members-per-addr")
                    .parse()
                    .unwrap_or_else(|_| fail("--max-members-per-addr: a number"))
            }
            "--max-waiting" => {
                cfg.session.max_waiting = val(&mut i, "--max-waiting")
                    .parse()
                    .unwrap_or_else(|_| fail("--max-waiting: a number"))
            }
            "--max-connections" => {
                cfg.limits.conns = val(&mut i, "--max-connections")
                    .parse()
                    .unwrap_or_else(|_| fail("--max-connections: a number"))
            }
            "--no-sandbox" => no_sandbox = true,
            "--publish" => cfg.publish.push(PathBuf::from(val(&mut i, "--publish"))),
            "--cert" => cert = Some(PathBuf::from(val(&mut i, "--cert"))),
            "--key" => key = Some(PathBuf::from(val(&mut i, "--key"))),
            "--plain-http" => plain = true,
            "--allow-origin" => cfg.allow_origins.push(val(&mut i, "--allow-origin")),
            "--state-dir" => cfg.state_dir = PathBuf::from(val(&mut i, "--state-dir")),
            "--host-token" => {
                let t = val(&mut i, "--host-token");
                if t.len() < 32 || !t.bytes().all(|b| b.is_ascii_hexdigit()) {
                    fail("--host-token: at least 32 hex digits");
                }
                cfg.host_token = Some(t.to_lowercase());
            }
            "--expose-internet" => cfg.expose = true,
            "--direct" => direct = true,
            "--direct-cert" => {
                let v = val(&mut i, "--direct-cert");
                direct_cert = Some(crate::acme::CertKind::parse(&v).unwrap_or_else(|| fail("--direct-cert: self-signed, ip, domain or duckdns")));
            }
            "--direct-address" => {
                let v = val(&mut i, "--direct-address");
                crate::public::typed_address(&v).unwrap_or_else(|e| fail(&format!("--direct-address: {e}")));
                direct_address = Some(v);
            }
            "--trusted-proxy" => trusted.push(
                val(&mut i, "--trusted-proxy")
                    .parse()
                    .unwrap_or_else(|e: String| fail(&format!("--trusted-proxy: {e}"))),
            ),
            "--trust-cloudflared" => trust_cloudflared = true,
            "--local-config" => local_config = Some(PathBuf::from(val(&mut i, "--local-config"))),
            "--catalog" => catalog = Some(PathBuf::from(val(&mut i, "--catalog"))),
            "--video-streams" => {
                let n: usize = val(&mut i, "--video-streams").parse().unwrap_or_else(|_| fail("--video-streams: a number"));
                heat3d_video::host().set_max_streams(n);
            }
            "--auto-update" => auto_update = true,
            "--no-update-check" => update_check = false,
            "--open" => open = true,
            // Started by a double-click: a small window instead of a console (Windows).
            "--window" => {
                window = true;
                open = true;
            }
            "--no-local-claim" => cfg.local_claim = false,
            "--network-later" => cfg.network_later = true,
            "--keep-session" => cfg.keep_file = Some(PathBuf::from(val(&mut i, "--keep-session"))),
            // Tests only: a cheap password hash.
            "--test-cost" => cfg.session.cost = Cost::TEST,
            "-h" | "--help" => {
                println!("{USAGE}");
                return Ok(0);
            }
            other => fail(&format!("unknown option `{other}`")),
        }
        i += 1;
    }
    cfg.tls = match (plain, cert, key) {
        (true, None, None) => TlsMode::Off,
        (false, Some(c), Some(k)) => TlsMode::Files { cert: c, key: k },
        (false, None, None) => TlsMode::SelfSigned(cfg.state_dir.join("tls")),
        _ => fail("--cert and --key go together, and not with --plain-http"),
    };
    let ip = bind.unwrap_or_else(|| {
        if plain {
            "127.0.0.1".parse().unwrap()
        } else {
            "0.0.0.0".parse().unwrap()
        }
    });
    cfg.bind = SocketAddr::new(ip, port);
    let web_given = web.is_some();
    cfg.web_root = web.or(default_web).or_else(web_root);
    if hooks.is_none() {
        // The app checks its port itself (on loopback: the network's address is opened later).
        preflight(cfg.bind, &cfg.tls, cfg.web_root.as_deref(), web_given)?;
    }
    // This machine's own settings: the proxy it trusts, how it goes public, what it may share.
    let local = crate::public::LocalConfig::load(local_config.as_deref(), &cfg.state_dir)?;
    if update_check && local.update_check != Some(false) {
        // Beside the session, never in its way: a notice, or with auto-update the new version on disk.
        tokio::spawn(crate::update::serve_check(auto_update || local.auto_update == Some(true)));
    }
    trusted.extend(local.trusted_proxies.iter().copied());
    cfg.proxies = TrustedProxies { proxies: trusted, cloudflared: trust_cloudflared };
    let share = local.share.clone().unwrap_or_default();
    let catalog = catalog
        .or(share.catalog.clone())
        .or_else(|| std::env::var_os("HEAT3D_LEVELS").map(PathBuf::from))
        .filter(|d| d.is_dir());
    // Items agreed to in the configuration are for a server without a host at its page: the app always asks its host.
    let agreed = if share.rights_confirmed && hooks.is_none() { share.items.clone() } else { Vec::new() };
    cfg.share = catalog.map(|root| ShareConfig { root, blocklist: Blocklist::new(&share.blocked, &share.blocked_words), agreed });
    let cert_file = match &cfg.tls {
        TlsMode::SelfSigned(dir) => Some(dir.join("cert.pem")),
        TlsMode::Files { cert, .. } => Some(cert.clone()),
        TlsMode::Off => None,
    };
    // The native core's data API beside the session: a member's browser reads the
    // host's data through it, with the member's token (the gateway checks it) and a
    // member's rights only: never files by path. The owner's key is one nobody is told.
    cfg.mount.push(("/v1".into(), crate::data_router(core, Some(heat3d_session::auth::token()), false)));
    // The local usage statistics (off unless switched on, docs/usage-statistics.md):
    // the host's own browser only, by its token; members never reach them.
    cfg.host_mount.push((
        "/__heat3d/usage".into(),
        crate::usage::usage_router(crate::usage::UsageConfig::find(None, cfg.web_root.as_deref())),
    ));
    // The Extractors panel's route (docs/extractors.md): installs and starts programs on
    // this machine, so the host's own browser only, by its token, as the statistics.
    // With it, the regular look for new maps and content (docs/extractors.md, "New content").
    let manager = heat3d_extractors::Manager::shared();
    if let Some(m) = &manager {
        heat3d_extractors::content_watch::start(m);
        // And, with "Update automatically" on, for newer extractors.
        heat3d_extractors::update_watch::start(m);
    }
    cfg.host_mount.push(("/__heat3d/extractors".into(), heat3d_extractors::router(manager, heat3d_extractors::Auth::Host)));
    // The video fallback's signalling (Stage 8, docs/multiplayer.md): joined members only, the
    // gateway naming member, role and limit; the pictures come from the app's native viewport
    // (headless there is none, and offers are refused).
    cfg.member_mount.push(("/__heat3d/video".into(), heat3d_video::router::router(heat3d_video::host())));
    // A member on the internet gets the video over this same port (ICE-TCP; the core tells its
    // connections from TLS and HTTP by their first bytes): no second port to open on the router.
    heat3d_session::divert::set(Some(std::sync::Arc::new(|s, peer| heat3d_video::tcp::accept(&heat3d_video::host(), s, peer))));
    if no_sandbox && cfg.expose {
        fail("--no-sandbox and --expose-internet do not go together");
    }
    if !no_sandbox {
        cfg.gateway = Some(GatewayCommand::this_program()?);
    }
    // Going public: the host's browser asks (`/__heat3d/public`, the host's token only).
    let public = crate::public::Public::new(
        local.clone(),
        crate::public::ServerFacts {
            port,
            bind: ip,
            tls: !matches!(cfg.tls, TlsMode::Off),
            expose: cfg.expose,
            cert_file,
            base: cfg.proxies.clone(),
            state_dir: cfg.state_dir.clone(),
        },
    );
    if direct && plain {
        fail("--direct needs TLS: not with --plain-http");
    }
    cfg.host_mount.push((crate::public::PUBLIC_ROUTE.into(), public.router()));
    // The server's own card in the host's panel: the join links to copy, and Stop.
    let scheme = if matches!(cfg.tls, TlsMode::Off) { "http" } else { "https" };
    let joins = join_links(scheme, ip, port);
    let stop = hooks.as_ref().map(|h| h.stop.clone()).unwrap_or_else(|| Arc::new(tokio::sync::Notify::new()));
    // Ended by the host from the panel: nothing is kept for the next start either.
    let by_host: Arc<std::sync::atomic::AtomicBool> = Arc::default();
    let fingerprint: Fingerprint = Arc::default();
    let control_cell: ControlCell = Arc::default();
    cfg.host_mount.push((SERVER_ROUTE.into(), server_router(cfg.session.name.clone(), joins.clone(), fingerprint.clone(), control_cell.clone(), stop.clone(), by_host.clone(), public.clone())));
    if cfg.web_root.is_none() {
        eprintln!("3dheat: no web build found (run `npm run build`, then pass --web dist); serving the session only");
    }
    if cfg.expose {
        eprintln!(
            "\n  NOTE: --expose-internet answers the whole internet. The server is hardened for it (see the\n  \
             security notes in docs/multiplayer.md), but your address is visible and nothing filters floods\n  \
             in front of it. Use a strong password, prefer invite links, keep the waiting room on, and stop\n  \
             the server when the session ends.\n"
        );
    }
    let running = start(cfg.clone()).await?;
    let _ = control_cell.set(running.control());
    public.attach(running.control(), running.fingerprint.clone());
    let keeper = running.keeper.clone();
    public.keep_with(keeper.clone());
    if let Some(tx) = hooks.as_mut().and_then(|h| h.ready.take()) {
        let _ = tx.send(AppServer { port: running.addr.port(), fingerprint: running.fingerprint.clone(), control: running.control(), keeper: keeper.clone() });
    }
    // What a crash left open on the router goes first (nothing is asked when the record is empty).
    public.cleanup().await;
    // A session taken up again: said. It opens nothing by itself; that is the host's word (`/kept/go-on`).
    if let Some(k) = &running.restored {
        for line in kept_lines(k, running.control().waiting().is_some()) {
            println!("{line}");
        }
    }
    let host = if ip.is_unspecified() {
        "127.0.0.1".to_string()
    } else {
        ip.to_string()
    };
    // Listening on this machine only (`--network-later`, the app's session before the host invites): the
    // network's join links do not answer yet, and the log says so instead of listing them as if they did.
    let local_only = running.control().network() == "local";
    println!(
        "3DHeat session \"{}\" on {}{}",
        cfg.session.name,
        running.addr,
        if local_only { " (this PC only until you invite people)" } else { "" }
    );
    println!(
        "  Host (open this yourself, keep it private): {}",
        running.host_url(&host)
    );
    for line in join_lines(&joins, local_only) {
        println!("{line}");
    }
    match &running.sandbox {
        Some(how) => println!("  Gateway sandbox: {how}"),
        None => println!("  Gateway: in this process (--no-sandbox)"),
    }
    fingerprint.lock().unwrap().clone_from(&running.fingerprint);
    if let Some(fp) = &running.fingerprint {
        println!("  Certificate SHA-256: {fp}");
        println!(
            "  (self-signed: browsers warn once; compare this fingerprint before you accept it)"
        );
    }
    if cfg.password.is_none() {
        println!("  No password: everyone waits in the waiting room until you let them in, or joins by an invite link.");
    }
    if cfg.proxies.any() {
        let names: Vec<String> = cfg.proxies.proxies.iter().map(|n| n.to_string()).collect();
        println!(
            "  Client addresses believed from: {}{}",
            names.join(", "),
            if cfg.proxies.cloudflared { " cloudflared (loopback)" } else { "" }
        );
    }
    if cfg.share.is_some() {
        println!("  Sharing: only the catalogue items the host agrees to share, for this session (session panel)");
    }
    if direct {
        let s = public
            .start_now(crate::public::StartReq { mode: crate::public::Mode::Direct, consent: true, address: direct_address, cert: direct_cert, name: None, public_port: None, duckdns_token: None })
            .await;
        print_direct(&s);
    }
    let host_url = running.host_url(&host);
    if open {
        open_in_browser(&host_url);
    }
    if window {
        server_window(cfg.session.name.clone(), host_url.clone(), joins.first().cloned().unwrap_or_default(), stop.clone());
    }
    let mut ended = None;
    // The host ended it (or nothing is kept for a next start): everyone in it is told, while the server still runs.
    let control = running.control();
    let goodbye = || async {
        if by_host.load(std::sync::atomic::Ordering::SeqCst) {
            keeper.forget();
        }
        if keeper.over() {
            control.say_ended().await;
        }
    };
    let code = tokio::select! {
        r = running.wait() => match r { Err(e) => { eprintln!("3dheat: {e}"); ended = Some(format!("the session server stopped: {e}")); 1 } Ok(()) => 0 },
        _ = async { let _ = tokio::signal::ctrl_c().await; goodbye().await } => { println!("stopping"); 0 }
        _ = async { stop.notified().await; goodbye().await } => { println!("stopped from the host's panel"); 0 }
    };
    // The files published in the session end with it.
    control.clear_files();
    // Nothing stays public after the server: the proxy or tunnel ends with it.
    public.shut().await;
    // Nor is the session's last change lost with the program.
    keeper.settled().await;
    match ended {
        Some(e) if hooks.is_some() => Err(e),
        _ => Ok(code),
    }
}

#[cfg(test)]
mod reach_tests {
    use super::*;

    /// The log of a start that finds an open session with an invite link from before (seen 2026-12-31: "open to the
    /// network as before", and two lines later "this PC only").
    fn lines_of_kept() -> Vec<String> {
        let k: heat3d_session::server::KeepState = serde_json::from_value(serde_json::json!({ "v": 1, "network": true })).unwrap();
        kept_lines(&k, true)
    }

    /// The app's session listens on this PC only until the host invites people (`--network-later`): its card and
    /// its log never hand out the network's join links as if they answered (seen 2026-12-20: "on 127.0.0.1:7878"
    /// with `Join: https://192.168.x.x:7878/#join` printed under it).
    #[test]
    fn a_session_on_this_pc_only_lists_no_join_link_that_does_not_answer() {
        let lan = vec!["https://10.20.30.40:7878/#join".to_string()];
        let local = card_json("s", &lan, None, "local");
        assert_eq!(local["joins"].as_array().map(Vec::len), Some(0));
        assert_eq!(local["lanJoins"][0], lan[0]);
        assert!(lines_of_kept().iter().all(|l| !l.contains("as before") && !l.contains("by themselves")));
        let open = card_json("s", &lan, None, "network");
        assert_eq!(open["joins"][0], lan[0]);
        let lines = join_lines(&lan, true);
        assert!(lines.iter().all(|l| !l.starts_with("  Join: ")), "{lines:?}");
        assert!(lines[0].contains("Invite people"));
        assert!(lines[1].contains("once you invite people"));
        assert_eq!(join_lines(&lan, false), vec!["  Join: https://10.20.30.40:7878/#join".to_string()]);
    }
}

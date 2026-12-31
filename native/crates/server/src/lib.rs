//! The 3DHeat server: the native core's data API, with the web viewer and the
//! multiplayer session server (`heat3d-session`) around it.
//!
//! - `data_router`: the protocol (`heat3d-proto`) over HTTP and WebSocket:
//!   `POST /` one frame in, one frame out; `GET /ws` a WebSocket of frames.
//!   Mounted at `/v1`.
//! - `spawn_local`: the app window's own server, on a loopback port: the viewer,
//!   `/v1` and the Extractors panel's route (`heat3d-extractors`), the owner
//!   known by a key only the window is told.
//! - `cli`: `3dheat serve`, the session server with `/v1` mounted, headless or
//!   from the app (`3dheat-app serve`, or `3dheat-app --host` beside the window).
//! - `library`: the Library's catalogue at `/__heat3d/library`, on the window's
//!   server only (and `3dheat library serve` for the development server).
//!
//! Who may do what (`Access`): the owner may name files by path; everyone else
//! uses only files the host shared. Without a key, a request from this machine
//! is the owner's; with one, only a request carrying it.

#[path = "../../say.rs"]
#[macro_use]
mod say;
#[path = "../../own_folders.rs"]
mod own_folders;

pub mod acme;
pub mod catalog;
pub mod cli;
pub mod direct;
pub mod firewall;
pub mod joins;
pub mod levels;
pub mod library;
pub mod packs;
pub mod probe;
pub mod public;
pub mod update;
pub mod usage;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

use anyhow::{Context, Result};
use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, DefaultBodyLimit, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use heat3d_core::service::{Access, Core};

#[derive(Clone)]
struct Shared {
    core: Arc<Core>,
    owner_key: Option<Arc<str>>,
    /// Others than the owner answered too (with a member's rights): the session server's mount.
    remote: bool,
}

impl Shared {
    fn access(&self, peer: SocketAddr, headers: &HeaderMap) -> Option<Access> {
        match &self.owner_key {
            Some(k) => {
                let given = headers.get("x-heat3d-key").and_then(|v| v.to_str().ok()).unwrap_or("");
                if heat3d_session::auth::same_token(given, k) {
                    Some(Access::OWNER)
                } else if self.remote {
                    Some(Access::REMOTE)
                } else {
                    // The window's own server: its window only. Any other page on this
                    // machine (a website reaching for loopback ports) gets nothing.
                    None
                }
            }
            None if peer.ip().is_loopback() => Some(Access::OWNER),
            None => Some(Access::REMOTE),
        }
    }
}

/// The data API, to mount at `/v1`. `cors` answers pages of other origins (the
/// app's `heat3d` scheme fallback); `owner_key` see the module doc.
pub fn data_router(core: Arc<Core>, owner_key: Option<String>, cors: bool) -> Router {
    // CORS is the app window's server (other origins: its scheme fallback): the owner only there.
    let shared = Shared { core, owner_key: owner_key.map(Arc::from), remote: !cors };
    // A session's members name a heat and its tiles, nothing larger.
    let most = if shared.remote && shared.owner_key.is_some() { 64 << 10 } else { 64 << 20 };
    let mut r = Router::new()
        .route("/", post(frame))
        .route("/ws", get(socket))
        .layer(DefaultBodyLimit::max(most))
        .with_state(shared);
    if cors {
        r = r.layer(
            tower_http::cors::CorsLayer::new()
                .allow_origin(tower_http::cors::Any)
                .allow_methods([axum::http::Method::POST])
                .allow_headers([header::CONTENT_TYPE, axum::http::HeaderName::from_static("x-heat3d-key")])
                .max_age(std::time::Duration::from_secs(86_400)),
        );
    }
    r
}

/// `?page=`: the app window's page load that asks (`Core::page_opened`; `core.ts`).
#[derive(serde::Deserialize)]
struct Asker {
    page: Option<u64>,
}

async fn frame(State(s): State<Shared>, ConnectInfo(peer): ConnectInfo<SocketAddr>, Query(asker): Query<Asker>, headers: HeaderMap, body: Bytes) -> Response {
    let Some(mut access) = s.access(peer, &headers) else {
        return StatusCode::FORBIDDEN.into_response();
    };
    if access.paths {
        access.page = asker.page.unwrap_or(0);
    }
    let core = s.core.clone();
    // A session's member: the heat the session shows now, as its gateway names it; none named, none shown.
    let shown: Option<Vec<String>> = (s.remote && !access.paths)
        .then(|| headers.get(heat3d_session::gateway::SHOWN_MARK).and_then(|v| v.to_str().ok()).unwrap_or("").split(',').filter(|k| !k.is_empty()).map(str::to_string).collect());
    match tokio::task::spawn_blocking(move || core.handle_shown(&body, access, shown.as_deref())).await {
        Ok(out) => ([(header::CONTENT_TYPE, "application/x-heat3d-frame")], out).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn socket(ws: WebSocketUpgrade, State(s): State<Shared>, ConnectInfo(peer): ConnectInfo<SocketAddr>, headers: HeaderMap) -> Response {
    let Some(access) = s.access(peer, &headers) else {
        return StatusCode::FORBIDDEN.into_response();
    };
    let core = s.core.clone();
    ws.max_message_size(64 << 20).on_upgrade(move |w| session(w, core, access))
}

async fn session(mut s: WebSocket, core: Arc<Core>, access: Access) {
    while let Some(Ok(msg)) = s.recv().await {
        let Message::Binary(req) = msg else { continue };
        let core = core.clone();
        let Ok(out) = tokio::task::spawn_blocking(move || core.handle_as(&req, access)).await else { break };
        if s.send(Message::Binary(out.into())).await.is_err() {
            break;
        }
    }
}

/// The app window's own server: on `127.0.0.1` at a free port, the viewer from
/// `web` at `/` and the data API at `/v1`, owner by `owner_key`. Serves in the
/// background of the current Tokio runtime; returns where it listens.
///
/// The window loads the viewer from here rather than from Tauri's scheme: the
/// page, its workers and their workers are then plain HTTP of one origin
/// (WebView2 does not hand a custom scheme to nested workers, and hands its
/// answers over at about 0.1 GB/s, a loopback port at several times that).
pub async fn spawn_local(core: Arc<Core>, web: Option<PathBuf>, owner_key: String) -> Result<SocketAddr> {
    spawn_local_with(core, web, owner_key, None).await
}

/// `spawn_local`, with the Library's catalogue at `/__heat3d/library` (by the same key).
pub async fn spawn_local_with(core: Arc<Core>, web: Option<PathBuf>, owner_key: String, library: Option<Arc<heat3d_library::Library>>) -> Result<SocketAddr> {
    let levels = levels::Levels::for_window(library.clone());
    spawn_local_levels(core, web, owner_key, library, levels, None).await
}

/// The window's loopback port: the one in `keep` when it is free, else any free one, then noted in `keep`. The
/// same port from one start to the next keeps the window's origin, and with it what the page saved (its settings).
/// Taken by another 3DHeat that is open, its note stays: this one keeps a port of its own beside it (`-2`, `-3`).
async fn bind_window(keep: Option<&std::path::Path>) -> Result<tokio::net::TcpListener> {
    let mut note = None;
    for n in 1..=4 {
        let Some(f) = keep.map(|f| if n == 1 { f.to_path_buf() } else { f.with_file_name(format!("{}-{n}.txt", f.file_stem().unwrap_or_default().to_string_lossy())) }) else { break };
        let Some(port) = std::fs::read_to_string(&f).ok().and_then(|s| s.trim().parse::<u16>().ok()).filter(|p| *p >= 1024) else {
            note = Some(f);
            break;
        };
        if let Ok(l) = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], port))).await {
            return Ok(l);
        }
    }
    let l = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0))).await.context("binding a loopback port")?;
    if let (Some(f), Ok(a)) = (note, l.local_addr()) {
        if let Some(d) = f.parent() {
            let _ = std::fs::create_dir_all(d);
        }
        let _ = std::fs::write(f, a.port().to_string());
    }
    Ok(l)
}

/// `spawn_local_with`, with the levels folder the window reads its maps, unit catalogues and models from
/// (`levels.rs`: the user's pick, which may change while the window is open), on the port noted in `keep_port`
/// when it is free (`bind_window`).
pub async fn spawn_local_levels(
    core: Arc<Core>,
    web: Option<PathBuf>,
    owner_key: String,
    library: Option<Arc<heat3d_library::Library>>,
    levels: Arc<levels::Levels>,
    keep_port: Option<PathBuf>,
) -> Result<SocketAddr> {
    let listener = bind_window(keep_port.as_deref()).await?;
    let addr = listener.local_addr()?;
    // The Extractors panel's route (docs/extractors.md): this window only, by the same key.
    let manager = heat3d_extractors::Manager::shared();
    // With it, the regular look for new maps and content (docs/extractors.md, "New content").
    if let Some(m) = &manager {
        heat3d_extractors::content_watch::start(m);
        // And, with "Update automatically" on, for newer extractors.
        heat3d_extractors::update_watch::start(m);
    }
    let extractors = heat3d_extractors::router(manager, heat3d_extractors::Auth::Key(Arc::from(owner_key.as_str())));
    let mut app = Router::new().nest_service("/v1", data_router(core.clone(), Some(owner_key.clone()), true)).nest_service("/__heat3d/extractors", extractors);
    // The levels folder for the page: the automatic level and the Catalogue section (`catalog.rs`), the unit
    // models and catalogues (`packs.rs`), as in the browser; asked at each request, as the user may change it.
    let root = levels.clone();
    app = app
        .nest("/__heat3d/catalog", catalog::router_with(Arc::new(move || root.current()), addr))
        .nest("/__heat3d/model-pack", packs::model_pack_router(levels.clone(), addr))
        .nest("/__heat3d/figure-pack", packs::figure_pack_router(levels.clone(), addr))
        .nest("/__heat3d/unit-catalogs", packs::unit_catalogs_router(levels, addr));
    if let Some(lib) = library {
        // Answered to other origins too (the development server's page in `tauri dev`): only with the window's key.
        let cors = tower_http::cors::CorsLayer::new()
            .allow_origin(tower_http::cors::Any)
            .allow_methods([axum::http::Method::GET, axum::http::Method::POST, axum::http::Method::PUT, axum::http::Method::DELETE])
            .allow_headers([header::CONTENT_TYPE, header::RANGE, axum::http::HeaderName::from_static("x-heat3d-key"), axum::http::HeaderName::from_static("x-heat3d-library")])
            .expose_headers([axum::http::HeaderName::from_static("x-heat3d-token"), axum::http::HeaderName::from_static("x-heat3d-name")])
            .max_age(std::time::Duration::from_secs(86_400));
        app = app.nest("/__heat3d/library", library::router(lib, core, Some(owner_key)).layer(cors));
    }
    if let Some(dir) = web {
        // Asked again on every load and kept per build (`heat3d_session::web`): every build keeps this
        // origin (the port above), and the web engine's cache is shared by all builds using one data folder.
        app = app.fallback_service(heat3d_session::web::service(&dir));
    }
    let svc = app.into_make_service_with_connect_info::<SocketAddr>();
    // Kept running: should it ever stop, it listens again at the same address (the window's origin).
    tokio::spawn(async move {
        let mut listener = listener;
        loop {
            match axum::serve(listener, svc.clone()).await {
                Ok(()) => return,
                Err(e) => eprintln!("3DHeat: the window's server stopped ({e}); starting it again"),
            }
            listener = loop {
                tokio::time::sleep(std::time::Duration::from_millis(500)).await;
                if let Ok(l) = tokio::net::TcpListener::bind(addr).await {
                    break l;
                }
            };
        }
    });
    Ok(addr)
}

#[cfg(test)]
mod window_port {
    use super::bind_window;

    /// Two apps open at once: the second must not take the first one's place at the next start.
    #[tokio::test]
    async fn a_second_app_leaves_the_first_ones_port_alone() {
        let dir = std::env::temp_dir().join(format!("heat3d-window-port-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let keep = dir.join("window-port.txt");
        let first = bind_window(Some(&keep)).await.unwrap();
        let second = bind_window(Some(&keep)).await.unwrap();
        let (a, b) = (first.local_addr().unwrap().port(), second.local_addr().unwrap().port());
        assert_ne!(a, b);
        drop((first, second));
        let first = bind_window(Some(&keep)).await.unwrap();
        assert_eq!(first.local_addr().unwrap().port(), a, "the next start finds the settings its page saved");
        let second = bind_window(Some(&keep)).await.unwrap();
        assert_eq!(second.local_addr().unwrap().port(), b, "and so does a second app beside it");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

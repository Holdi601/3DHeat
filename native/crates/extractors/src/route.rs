//! `/__heat3d/extractors`: the Extractors panel's route, for the owner of this
//! machine only.
//!
//! - In the app window's own server (`heat3d_server::spawn_local`): a request
//!   from this machine carrying the window's key (`x-heat3d-key`), which only
//!   the window is told.
//! - In `3dheat serve`: mounted as a host-only service (`ServeConfig::host_mount`).
//!   The gateway forwards a request only with the host's token and marks it as
//!   the host's; the core then sees it as from this machine. Members of a
//!   session and strangers get 403 from the gateway and never reach it.
//!
//! - `GET /` the state (`Manager::state`).
//! - `POST /refresh` looks up the latest releases (`?fresh=1`: past the cache, and the map
//!   status forgotten), then the state. With "Update automatically" on it also starts the
//!   updates it found (not to a skipped version); off, nothing is installed without asking.
//! - `POST /install/{id}[?version=<v>]` installs or updates in the background (202); with a
//!   version, only while that is still the latest (the one the user confirmed).
//! - `POST /update-all?only=<id>@<v>,...` the updates the user confirmed; without `only`,
//!   refused unless "Update automatically" is on.
//! - `POST /settings?autoUpdate=0|1`, `POST /skip/{id}?version=<v>`, `POST /unskip/{id}`.
//! - `POST /remove/{id}`, `POST /run/{id}`, `POST /check/{id}`.
//! - `POST /status/{id}[?fresh=1]` the map status (`status --json`, kept until a fresh refresh
//!   or an extract finishes); `POST /extract/{id}` with `{"game","new","changed","outdated","maps"}`
//!   as JSON starts an extract (202; `"content":["catalog"]` names content entries; while the tool extracts or
//!   the content check asks it, the extract waits its turn, with `"first":true` before all others: what runs
//!   makes room for it and goes on after it); `POST /cancel/{id}` stops it and the ones waiting,
//!   with `?first=1` only the one asked for with `first`.
//! - `POST /levels/remove/{id}` with `{"paths":["cs2/de_nuke.glb"]}` takes fetched maps out of the levels
//!   folder again (`level_files.rs`): `{"levels","bytes"}`. The game is not touched, and they can be fetched again.
//! - New content (`content_watch`, docs/extractors.md "New content"): `GET /content` its state
//!   and notices; `POST /content/check[?id=<id>]` asks now (202); `POST /content/dismiss?key=&sig=`
//!   puts a notice away until its set changes; `POST /content/settings?autoExtractNew=0|1` (also
//!   taken by `POST /settings`).
//!
//! - The user's own laps (`my_laps.rs`): `GET /laps` what lies in the lap folders of this computer; `GET /laps/file?place=&path=` one of them.
//! - Lap tools (`lap_tool.rs`): `GET /lap-tool` the tools here and the one at work; `POST /lap-tool/start/{id}[?lap=n]`
//!   with the recording as the body (202); `POST /lap-tool/cancel`; `GET /lap-tool/result` the lap file it made.
//!
//! By game (the Games page, plugins.rs):
//! - `GET /plugins` every plugin: found on this computer, installed, updates, maps, replay folders.
//! - `POST /plugins/refresh[?fresh=1]` looks up the releases (as `/refresh`), then the plugins.
//! - `POST /plugins/install/{plugin}[?extract=1][&only=<id>@<v>,...]` installs what the plugin needs
//!   (with `only`, exactly the updates the user confirmed), then extracts its new maps (202).
//! - `POST /plugins/setup` with `{"plugins":[...],"extract":true}`: the welcome's one click (202).
//! - `POST /plugins/folder` with `{"path","plugin"?}`: the games in a folder the user chose (`folders.rs`), as
//!   `{"added":[{"plugin","game","name","path","checked"}]}`, or 422 `{"error","code"}` where it holds none that can be read.
//!   `POST /plugins/folder/forget/{plugin}` looks in the usual places again.
//! - `POST /plugins/remove/{plugin}`, `POST /plugins/welcome?done=0|1`, `GET /plugins/icon/{plugin}`.

use std::net::SocketAddr;
use std::sync::Arc;

use axum::extract::{ConnectInfo, Path, Query, Request, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::json;

use crate::content_watch;
use crate::manager::Manager;
use crate::maps::ExtractRequest;

/// Who may use the route (see the module doc).
#[derive(Clone)]
pub enum Auth {
    /// The app window: from this machine, with this key.
    Key(Arc<str>),
    /// Behind the session server's gateway: what it marked as the host's (seen as from this machine).
    Host,
}

fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

async fn guard(State(auth): State<Auth>, req: Request, next: Next) -> Response {
    let local = req.extensions().get::<ConnectInfo<SocketAddr>>().is_some_and(|c| c.0.ip().is_loopback());
    let ok = local
        && match &auth {
            Auth::Key(k) => req.headers().get("x-heat3d-key").is_some_and(|v| same(v.as_bytes(), k.as_bytes())),
            Auth::Host => true,
        };
    if !ok {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut res = next.run(req).await;
    res.headers_mut().insert(header::CACHE_CONTROL, header::HeaderValue::from_static("no-store"));
    res
}

type M = Arc<Manager>;

fn refused(code: StatusCode, why: String) -> Response {
    (code, Json(json!({ "error": why }))).into_response()
}

async fn state(State(m): State<M>) -> Response {
    Json(m.state()).into_response()
}

#[derive(serde::Deserialize)]
struct Fresh {
    fresh: Option<String>,
}

async fn refresh(State(m): State<M>, Query(q): Query<Fresh>) -> Response {
    m.refresh(q.fresh.as_deref() == Some("1")).await;
    Json(m.state()).into_response()
}

#[derive(serde::Deserialize)]
struct Want {
    version: Option<String>,
}

async fn install(State(m): State<M>, Path(id): Path<String>, Query(q): Query<Want>) -> Response {
    match m.install(&id, q.version) {
        Ok(()) => (StatusCode::ACCEPTED, Json(m.state())).into_response(),
        Err(e) => refused(StatusCode::CONFLICT, e),
    }
}

#[derive(serde::Deserialize)]
struct Only {
    only: Option<String>,
}

async fn update_all(State(m): State<M>, Query(q): Query<Only>) -> Response {
    let only: Option<Vec<(String, String)>> =
        q.only.map(|o| o.split(',').filter_map(|p| p.split_once('@')).map(|(i, v)| (i.to_string(), v.to_string())).collect());
    if only.is_none() && !m.settings().auto_update {
        return refused(StatusCode::CONFLICT, "updates are installed only when you confirm them, or with Update automatically on".into());
    }
    let started = m.updates(only).await;
    (StatusCode::ACCEPTED, Json(json!({ "started": started }))).into_response()
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SettingsQuery {
    auto_update: Option<String>,
    auto_extract_new: Option<String>,
}

async fn settings(State(m): State<M>, Query(q): Query<SettingsQuery>) -> Response {
    let mut r = match q.auto_update.as_deref() {
        Some("1") => m.set_auto_update(true),
        Some("0") => m.set_auto_update(false),
        _ => Ok(()),
    };
    if r.is_ok() {
        r = match q.auto_extract_new.as_deref() {
            Some("1") => content_watch::set_auto_extract(&m, true),
            Some("0") => content_watch::set_auto_extract(&m, false),
            _ => Ok(()),
        };
    }
    match r {
        Ok(()) => Json(m.state()).into_response(),
        Err(e) => refused(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn skip(State(m): State<M>, Path(id): Path<String>, Query(q): Query<Want>) -> Response {
    match m.skip(&id, q.version.as_deref().unwrap_or("")) {
        Ok(()) => Json(m.state()).into_response(),
        Err(e) => refused(StatusCode::BAD_REQUEST, e),
    }
}

async fn unskip(State(m): State<M>, Path(id): Path<String>) -> Response {
    match m.unskip(&id) {
        Ok(()) => Json(m.state()).into_response(),
        Err(e) => refused(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn status(State(m): State<M>, Path(id): Path<String>, Query(q): Query<Fresh>) -> Response {
    Json(m.map_status(&id, q.fresh.as_deref() == Some("1")).await).into_response()
}

async fn extract(State(m): State<M>, Path(id): Path<String>, body: axum::body::Bytes) -> Response {
    let req: ExtractRequest = match serde_json::from_slice(&body) {
        Ok(r) => r,
        Err(_) => return refused(StatusCode::BAD_REQUEST, "which maps to extract, as JSON".into()),
    };
    match m.extract(&id, req).await {
        Ok(()) => (StatusCode::ACCEPTED, Json(m.state())).into_response(),
        Err(e) => refused(StatusCode::CONFLICT, e),
    }
}

#[derive(serde::Deserialize)]
struct CancelQuery {
    first: Option<String>,
}

async fn cancel(State(m): State<M>, Path(id): Path<String>, Query(q): Query<CancelQuery>) -> Response {
    if q.first.is_some() {
        m.cancel_first(&id);
    } else {
        m.cancel_extract(&id);
    }
    Json(m.state()).into_response()
}

#[derive(serde::Deserialize)]
struct Paths {
    paths: Vec<String>,
}

async fn levels_remove(State(m): State<M>, Path(id): Path<String>, Json(b): Json<Paths>) -> Response {
    match m.remove_levels(&id, b.paths).await {
        Ok(r) => Json(r).into_response(),
        Err(e) => refused(StatusCode::CONFLICT, e),
    }
}

async fn remove(State(m): State<M>, Path(id): Path<String>) -> Response {
    match m.remove(&id) {
        Ok(()) => Json(m.state()).into_response(),
        Err(e) => refused(StatusCode::CONFLICT, e),
    }
}

async fn run(State(m): State<M>, Path(id): Path<String>) -> Response {
    match m.run(&id) {
        Ok(()) => Json(m.state()).into_response(),
        Err(e) => refused(StatusCode::CONFLICT, e),
    }
}

async fn check(State(m): State<M>, Path(id): Path<String>) -> Response {
    Json(m.check_and_keep(&id).await).into_response()
}

fn only(q: Option<String>) -> Option<Vec<(String, String)>> {
    q.map(|o| o.split(',').filter_map(|p| p.split_once('@')).map(|(i, v)| (i.to_string(), v.to_string())).collect())
}

async fn plugins(State(m): State<M>) -> Response {
    Json(m.plugins_state()).into_response()
}

async fn plugins_refresh(State(m): State<M>, Query(q): Query<Fresh>) -> Response {
    m.refresh(q.fresh.as_deref() == Some("1")).await;
    Json(m.plugins_state()).into_response()
}

#[derive(serde::Deserialize)]
struct PluginInstall {
    extract: Option<String>,
    only: Option<String>,
}

async fn plugin_install(State(m): State<M>, Path(pid): Path<String>, Query(q): Query<PluginInstall>) -> Response {
    // Programs' latest releases first: what the plugin needs depends on them (a joined program replaces two).
    if let Ok(p) = m.manifest(&pid) {
        for prog in &p.programs {
            let _ = m.latest(&prog.id, false).await;
        }
    }
    match m.install_plugin(&pid, only(q.only), q.extract.as_deref() == Some("1")) {
        Ok(started) => (StatusCode::ACCEPTED, Json(json!({ "started": started }))).into_response(),
        Err(e) => refused(StatusCode::CONFLICT, e),
    }
}

#[derive(serde::Deserialize)]
struct Setup {
    plugins: Vec<String>,
    #[serde(default)]
    extract: bool,
}

async fn plugin_setup(State(m): State<M>, body: axum::body::Bytes) -> Response {
    let Ok(req) = serde_json::from_slice::<Setup>(&body) else { return refused(StatusCode::BAD_REQUEST, "which plugins, as JSON".into()) };
    let mut started = vec![];
    let mut errors = vec![];
    for pid in req.plugins.iter().take(64) {
        if let Ok(p) = m.manifest(pid) {
            for prog in &p.programs {
                let _ = m.latest(&prog.id, false).await;
            }
        }
        match m.install_plugin(pid, None, req.extract) {
            Ok(s) => started.extend(s),
            Err(e) => errors.push(json!({ "plugin": pid, "error": e })),
        }
    }
    let _ = m.set_welcomed(true);
    (StatusCode::ACCEPTED, Json(json!({ "started": started, "errors": errors }))).into_response()
}

async fn plugin_remove(State(m): State<M>, Path(pid): Path<String>) -> Response {
    match m.remove_plugin(&pid) {
        Ok(_) => Json(m.plugins_state()).into_response(),
        Err(e) => refused(StatusCode::CONFLICT, e),
    }
}

#[derive(serde::Deserialize)]
struct GameFolder {
    path: String,
    /// The plugin whose game it should hold; none: whatever is in it.
    #[serde(default)]
    plugin: Option<String>,
}

async fn game_folder(State(m): State<M>, Json(b): Json<GameFolder>) -> Response {
    match m.add_game_folder(&b.path, b.plugin.as_deref()).await {
        Ok(added) => Json(json!({ "added": added })).into_response(),
        Err(e) => (StatusCode::UNPROCESSABLE_ENTITY, Json(json!({ "error": e.words(), "code": e.code() }))).into_response(),
    }
}

async fn game_folder_forget(State(m): State<M>, Path(pid): Path<String>) -> Response {
    match m.forget_game_folders(&pid) {
        Ok(()) => Json(m.plugins_state()).into_response(),
        Err(e) => refused(StatusCode::CONFLICT, e),
    }
}

#[derive(serde::Deserialize)]
struct Done {
    done: Option<String>,
}

async fn plugin_welcome(State(m): State<M>, Query(q): Query<Done>) -> Response {
    match m.set_welcomed(q.done.as_deref() != Some("0")) {
        Ok(()) => Json(json!({ "welcomed": m.settings().welcomed })).into_response(),
        Err(e) => refused(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn content(State(m): State<M>) -> Response {
    Json(content_watch::state(&m)).into_response()
}

#[derive(serde::Deserialize)]
struct One {
    id: Option<String>,
}

async fn content_check(State(m): State<M>, Query(q): Query<One>) -> Response {
    if q.id.as_ref().is_some_and(|id| m.installed(id).is_none()) {
        return refused(StatusCode::NOT_FOUND, "that extractor is not installed".into());
    }
    if !content_watch::check_now(&m, q.id.map(|i| vec![i])) {
        return refused(StatusCode::CONFLICT, "it is already looking for new content".into());
    }
    (StatusCode::ACCEPTED, Json(content_watch::state(&m))).into_response()
}

#[derive(serde::Deserialize)]
struct Dismiss {
    key: String,
    sig: String,
}

async fn content_dismiss(State(m): State<M>, Query(q): Query<Dismiss>) -> Response {
    match content_watch::dismiss(&m, &q.key, &q.sig) {
        Ok(()) => Json(content_watch::state(&m)).into_response(),
        Err(e) => refused(StatusCode::BAD_REQUEST, e),
    }
}

#[derive(serde::Deserialize)]
struct Still {
    why: Option<content_watch::Quiet>,
}

/// The page plays a match or shares a session (said again every half minute while it does), or no longer.
async fn content_quiet(State(m): State<M>, Query(q): Query<Still>) -> Response {
    m.watch.keep_still(q.why);
    StatusCode::NO_CONTENT.into_response()
}

async fn content_settings(State(m): State<M>, Query(q): Query<SettingsQuery>) -> Response {
    let r = match q.auto_extract_new.as_deref() {
        Some("1") => content_watch::set_auto_extract(&m, true),
        Some("0") => content_watch::set_auto_extract(&m, false),
        _ => Ok(()),
    };
    match r {
        Ok(()) => Json(content_watch::state(&m)).into_response(),
        Err(e) => refused(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn plugin_icon(State(m): State<M>, Path(pid): Path<String>) -> Response {
    match m.plugin_icon(&pid) {
        Some(b) => ([(header::CONTENT_TYPE, "image/png")], b).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn my_laps(State(m): State<M>) -> Response {
    let data = m.config().data.clone();
    Json(tokio::task::spawn_blocking(move || crate::my_laps::list(&data)).await.unwrap_or_default()).into_response()
}

#[derive(serde::Deserialize)]
struct MyLap {
    place: String,
    path: String,
}

async fn my_lap(State(m): State<M>, Query(q): Query<MyLap>) -> Response {
    let data = m.config().data.clone();
    match tokio::task::spawn_blocking(move || crate::my_laps::read(&data, &q.place, &q.path)).await.ok().flatten() {
        Some(b) => ([(header::CONTENT_TYPE, "application/octet-stream")], b).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn lap_tools(State(m): State<M>) -> Response {
    Json(m.lap_tools()).into_response()
}

#[derive(serde::Deserialize)]
struct LapQuery {
    lap: Option<i64>,
}

async fn lap_start(State(m): State<M>, Path(id): Path<String>, Query(q): Query<LapQuery>, body: axum::body::Body) -> Response {
    match m.lap_start(&id, q.lap, body).await {
        Ok(()) => (StatusCode::ACCEPTED, Json(m.lap_tools())).into_response(),
        Err(e) => refused(StatusCode::CONFLICT, e),
    }
}

async fn lap_cancel(State(m): State<M>) -> Response {
    m.lap_cancel();
    Json(m.lap_tools()).into_response()
}

async fn lap_result(State(m): State<M>) -> Response {
    match m.lap_result() {
        Some(b) => ([(header::CONTENT_TYPE, "application/json")], b).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn unavailable(_: HeaderMap) -> Response {
    refused(StatusCode::SERVICE_UNAVAILABLE, "the extractors manager does not work on this system".into())
}

/// The route, to mount at `/__heat3d/extractors`; without a manager (`Manager::shared` gave none) every request gets 503.
pub fn router(manager: Option<Arc<Manager>>, auth: Auth) -> Router {
    let r = match manager {
        Some(m) => Router::new()
            .route("/", get(state))
            .route("/refresh", post(refresh))
            .route("/install/{id}", post(install))
            .route("/update-all", post(update_all))
            .route("/settings", post(settings))
            .route("/skip/{id}", post(skip))
            .route("/unskip/{id}", post(unskip))
            .route("/status/{id}", post(status))
            .route("/extract/{id}", post(extract).layer(axum::extract::DefaultBodyLimit::max(1 << 20)))
            .route("/cancel/{id}", post(cancel))
            .route("/remove/{id}", post(remove))
            .route("/levels/remove/{id}", post(levels_remove).layer(axum::extract::DefaultBodyLimit::max(1 << 20)))
            .route("/run/{id}", post(run))
            .route("/check/{id}", post(check))
            .route("/plugins", get(plugins))
            .route("/plugins/refresh", post(plugins_refresh))
            .route("/plugins/install/{pid}", post(plugin_install))
            .route("/plugins/setup", post(plugin_setup).layer(axum::extract::DefaultBodyLimit::max(64 << 10)))
            .route("/plugins/remove/{pid}", post(plugin_remove))
            .route("/plugins/folder", post(game_folder).layer(axum::extract::DefaultBodyLimit::max(16 << 10)))
            .route("/plugins/folder/forget/{pid}", post(game_folder_forget))
            .route("/plugins/welcome", post(plugin_welcome))
            .route("/plugins/icon/{pid}", get(plugin_icon))
            .route("/laps", get(my_laps))
            .route("/laps/file", get(my_lap))
            .route("/lap-tool", get(lap_tools))
            .route("/lap-tool/start/{id}", post(lap_start))
            .route("/lap-tool/cancel", post(lap_cancel))
            .route("/lap-tool/result", get(lap_result))
            .route("/content", get(content))
            .route("/content/check", post(content_check))
            .route("/content/quiet", post(content_quiet))
            .route("/content/dismiss", post(content_dismiss))
            .route("/content/settings", post(content_settings))
            .with_state(m),
        None => Router::new().fallback(unavailable),
    };
    r.layer(middleware::from_fn_with_state(auth, guard))
}

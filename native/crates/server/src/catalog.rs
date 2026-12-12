//! `/__heat3d/catalog`: the levels folder for the app window's page, as the
//! development server's catalogue route answers it (vite.config.ts,
//! `catalogFolder`), so the automatic level and the Catalogue section work in
//! the app as in the browser.
//!
//! - `GET /`: the folder's files as `{ version: 1, root, files: [{ path, bytes, mtime }] }`;
//!   the page tells the items apart itself (`src/data/catalogIndex.ts`,
//!   `catalogIndexFrom`), so the rules live in one place. No hashing here: the
//!   items' fingerprints stay null.
//! - `GET /file?path=`: one file under the folder, with byte ranges (a tiled
//!   terrain's tiles).
//!
//! Only the window's own page: a request whose `Host` is not this loopback
//! address and port gets nothing (a website reaching for loopback ports by a
//! name of its own), and nothing outside the folder is served.

use std::net::SocketAddr;
use std::path::{Path, PathBuf};

use axum::body::Body;
use axum::extract::{Query, State};
use axum::http::{header, HeaderMap, Request, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use serde::Deserialize;
use tower::ServiceExt;
use tower_http::services::ServeFile;

#[derive(Clone)]
struct Shared {
    /// The folder, asked at each request: the app's may change (`levels.rs`).
    root: std::sync::Arc<dyn Fn() -> PathBuf + Send + Sync>,
    port: u16,
}

/// The folder's files listed at most (a folder of everything is not a levels folder).
const MAX_FILES: usize = 200_000;
/// How deep the folder is walked, as the development server does.
const MAX_DEPTH: usize = 5;

/// The route, to nest at `/__heat3d/catalog`: the files of `root`, for pages of `addr` only.
pub fn router(root: PathBuf, addr: SocketAddr) -> Router {
    router_with(std::sync::Arc::new(move || root.clone()), addr)
}

/// `router`, with the folder asked at each request (the app's levels folder, which the user may change).
pub fn router_with(root: std::sync::Arc<dyn Fn() -> PathBuf + Send + Sync>, addr: SocketAddr) -> Router {
    Router::new().route("/", get(index)).route("/file", get(file)).with_state(Shared { root, port: addr.port() })
}

/// The window's own page: `Host` is this loopback port, by address or as `localhost`.
fn own_page(headers: &HeaderMap, port: u16) -> bool {
    let host = headers.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("");
    host == format!("127.0.0.1:{port}") || host == format!("localhost:{port}")
}

/// Files the page may ask for: what the catalogue lists, a tiled terrain's tiles, a level's pictures.
pub fn servable(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    [".glb", ".gltf", ".json", ".h3dcars", ".parquet", ".3dheat", ".csv", ".png", ".jpg", ".jpeg", ".webp", ".terrain.bin", ".movemap.bin"].iter().any(|e| lower.ends_with(e))
}

/// A path as the page names it (`game/Level.glb`): forward slashes, no `..`, no hidden parts.
pub fn safe_relative(path: &str) -> Option<PathBuf> {
    let p = path.replace('\\', "/");
    if p.is_empty() || p.starts_with('/') || p.contains(':') {
        return None;
    }
    let mut out = PathBuf::new();
    for part in p.split('/') {
        if part.is_empty() || part == ".." || part.starts_with('.') {
            return None;
        }
        out.push(part);
    }
    Some(out)
}

fn walk(root: &Path, rel: &str, depth: usize, out: &mut Vec<serde_json::Value>) {
    if depth > MAX_DEPTH || out.len() >= MAX_FILES {
        return;
    }
    let Ok(dir) = std::fs::read_dir(if rel.is_empty() { root.to_path_buf() } else { root.join(rel) }) else { return };
    for e in dir.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let path = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
        // Through a link or junction the user put in the folder (a theatre on another disk), as the
        // development server lists it: the entry's own metadata is the link's, not a folder's.
        let Ok(meta) = std::fs::metadata(e.path()) else { continue };
        if meta.is_dir() {
            walk(root, &path, depth + 1, out);
        } else if servable(&name) && out.len() < MAX_FILES {
            let mtime = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0);
            out.push(serde_json::json!({ "path": path, "bytes": meta.len(), "mtime": mtime }));
        }
    }
}

async fn index(State(s): State<Shared>, headers: HeaderMap) -> Response {
    if !own_page(&headers, s.port) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let root = (s.root)();
    if !root.is_dir() {
        // No levels folder is not an error, as on the development server.
        return StatusCode::NO_CONTENT.into_response();
    }
    let at = root.clone();
    let files = tokio::task::spawn_blocking(move || {
        let mut out = Vec::new();
        walk(&root, "", 0, &mut out);
        out
    })
    .await
    .unwrap_or_default();
    let body = serde_json::json!({ "version": 1, "root": at.to_string_lossy(), "files": files });
    ([(header::CONTENT_TYPE, "application/json"), (header::CACHE_CONTROL, "no-cache")], body.to_string()).into_response()
}

#[derive(Deserialize)]
struct FileQuery {
    path: Option<String>,
}

async fn file(State(s): State<Shared>, Query(q): Query<FileQuery>, req: Request<Body>) -> Response {
    if !own_page(req.headers(), s.port) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some(rel) = q.path.as_deref().filter(|p| servable(p)).and_then(safe_relative) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let full = (s.root)().join(rel);
    // A file the listing names: under the folder by its path (`safe_relative`: no `..`, no hidden
    // parts), through the links the user put in it (a theatre kept on another disk), as listed.
    if !full.is_file() {
        return StatusCode::NOT_FOUND.into_response();
    }
    match ServeFile::new(full).oneshot(req).await {
        Ok(r) => r.map(Body::new).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_stay_in_the_folder() {
        assert!(safe_relative("wt/spain/spain.glb").is_some());
        assert!(safe_relative("wt\\spain\\spain.glb").is_some());
        assert!(safe_relative("../x.glb").is_none());
        assert!(safe_relative("a/../../x.glb").is_none());
        assert!(safe_relative("/etc/x.glb").is_none());
        assert!(safe_relative("C:/x.glb").is_none());
        assert!(safe_relative("a/.hidden/x.glb").is_none());
        assert!(safe_relative("").is_none());
    }

    #[test]
    fn only_extracts_are_served() {
        assert!(servable("a/B.glb") && servable("a/B.terrain.bin") && servable("a/B_tankmap.png") && servable("a/B.layouts.json") && servable("a/B.movemap.bin"));
        assert!(!servable("a/notes.txt") && !servable("a/x.exe") && !servable("a/log"));
    }

    #[test]
    fn levels_through_a_link_are_listed() {
        // A theatre kept on another disk, linked into the levels folder (a junction on Windows).
        let base = std::env::temp_dir().join(format!("heat3d-catalog-{}", std::process::id()));
        let (root, away) = (base.join("levels"), base.join("away"));
        std::fs::create_dir_all(root.join("game")).unwrap();
        std::fs::create_dir_all(away.join("Map")).unwrap();
        std::fs::write(away.join("Map").join("Map.glb"), b"glTF").unwrap();
        #[cfg(windows)]
        let linked = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(root.join("game").join("Map"))
            .arg(away.join("Map"))
            .output()
            .is_ok_and(|o| o.status.success());
        #[cfg(unix)]
        let linked = std::os::unix::fs::symlink(away.join("Map"), root.join("game").join("Map")).is_ok();
        if linked {
            let mut out = Vec::new();
            walk(&root, "", 0, &mut out);
            assert!(out.iter().any(|v| v["path"] == "game/Map/Map.glb" && v["bytes"] == 4), "{out:?}");
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn the_window_page_only() {
        let mut h = HeaderMap::new();
        h.insert(header::HOST, "127.0.0.1:4100".parse().unwrap());
        assert!(own_page(&h, 4100));
        assert!(!own_page(&h, 4101));
        h.insert(header::HOST, "evil.example:4100".parse().unwrap());
        assert!(!own_page(&h, 4100));
        assert!(!own_page(&HeaderMap::new(), 4100));
    }
}

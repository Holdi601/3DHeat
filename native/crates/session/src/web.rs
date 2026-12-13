//! The viewer's files (`dist`) as the app window's server and the session server hand them out.
//!
//! Every build of the app keeps the window on the same loopback origin from one start to the next
//! (so the page keeps its settings), and the web engine keeps one HTTP cache per data folder, shared
//! by every build that uses it. Files sent without caching rules were kept and reused by the engine
//! on its own guess (a page built days ago counts as "fresh" for hours), so a newer or older app
//! showed another build's viewer.
//!
//! Here each file is asked for again on every load (`Cache-Control: no-cache`) and its validator is
//! the file's tag prefixed with this build's id (`build_id`): an answer kept from another build never
//! matches, so the engine gets this build's file, and a file of this build that it already has is
//! confirmed with a short 304. Dates are never used to decide (`Last-Modified` is not sent and
//! `If-Modified-Since` is ignored): another build's file may be older or newer.

use axum::extract::{Request, State};
use axum::http::{header, HeaderMap, HeaderValue};
use axum::middleware::{self, Next};
use axum::response::Response;
use axum::Router;
use std::path::Path;
use std::sync::Arc;
use tower_http::services::{ServeDir, ServeFile};

/// One build of the viewer as served from `web`: the app's version, the folder, the page itself
/// (it names every bundle by its content's hash) and the program serving it, hashed (FNV-1a 64, hex).
pub fn build_id(web: &Path) -> String {
    let mut h = Fnv::default();
    h.add(env!("CARGO_PKG_VERSION").as_bytes());
    h.add(std::fs::canonicalize(web).unwrap_or_else(|_| web.to_path_buf()).to_string_lossy().as_bytes());
    h.add(&std::fs::read(web.join("index.html")).unwrap_or_default());
    if let Some(m) = std::env::current_exe().ok().and_then(|e| std::fs::metadata(e).ok()) {
        h.add(&m.len().to_le_bytes());
        let t = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_nanos()).unwrap_or(0);
        h.add(&t.to_le_bytes());
    }
    format!("{:016x}", h.0)
}

/// The files of `web` (unknown paths get `index.html`), under this build's id (`build_id`).
pub fn service(web: &Path) -> Router {
    service_as(web, build_id(web))
}

/// `service` with the build id given (tests: two builds of one folder).
pub fn service_as(web: &Path, build: String) -> Router {
    let files = ServeDir::new(web).append_index_html_on_directories(true).fallback(ServeFile::new(web.join("index.html")));
    Router::new().fallback_service(files).layer(middleware::from_fn_with_state(Arc::<str>::from(build), keyed))
}

async fn keyed(State(build): State<Arc<str>>, mut req: Request, next: Next) -> Response {
    own_request(req.headers_mut(), &build);
    let mut res = next.run(req).await;
    own_response(res.headers_mut(), &build);
    res
}

/// What the engine asks with, in the file server's terms: only tags of this build count.
fn own_request(h: &mut HeaderMap, build: &str) {
    h.remove(header::IF_MODIFIED_SINCE);
    h.remove(header::IF_UNMODIFIED_SINCE);
    h.remove(header::IF_MATCH);
    if let Some(v) = h.remove(header::IF_NONE_MATCH) {
        let mine: Vec<String> = v.to_str().unwrap_or("").split(',').filter_map(|t| inner_tag(t, build)).collect();
        if let Ok(v) = HeaderValue::from_str(&mine.join(", ")) {
            if !mine.is_empty() {
                h.insert(header::IF_NONE_MATCH, v);
            }
        }
    }
    // A part of a file kept from another build (or by date) must not be completed from this one: the whole file then.
    if let Some(v) = h.remove(header::IF_RANGE) {
        if v.to_str().ok().and_then(|t| inner_tag(t, build)).is_none() {
            h.remove(header::RANGE);
        }
    }
}

/// The answer under this build's id; asked again on every load.
fn own_response(h: &mut HeaderMap, build: &str) {
    h.remove(header::LAST_MODIFIED);
    if let Some(tag) = h.get(header::ETAG).and_then(|v| v.to_str().ok()).map(|t| outer_tag(t, build)) {
        match HeaderValue::from_str(&tag) {
            Ok(v) => {
                h.insert(header::ETAG, v);
            }
            Err(_) => {
                h.remove(header::ETAG);
            }
        }
    }
    h.entry(header::CACHE_CONTROL).or_insert(HeaderValue::from_static("no-cache"));
}

/// `"x"` (or `W/"x"`) from the file server as this build's tag: `"<build>:x"`.
fn outer_tag(tag: &str, build: &str) -> String {
    let t = tag.trim();
    let t = t.strip_prefix("W/").unwrap_or(t);
    format!("\"{build}:{}\"", t.trim_matches('"'))
}

/// This build's tag back to the file server's (`"x"`); `None` for another build's, a date or `*`.
fn inner_tag(tag: &str, build: &str) -> Option<String> {
    let t = tag.trim();
    let t = t.strip_prefix("W/").unwrap_or(t);
    let t = t.strip_prefix('"')?.strip_suffix('"')?;
    let rest = t.strip_prefix(build)?.strip_prefix(':')?;
    Some(format!("\"{rest}\""))
}

#[derive(Clone, Copy)]
struct Fnv(u64);

impl Default for Fnv {
    fn default() -> Self {
        Fnv(0xcbf29ce484222325)
    }
}

impl Fnv {
    fn add(&mut self, b: &[u8]) {
        for x in b {
            self.0 ^= *x as u64;
            self.0 = self.0.wrapping_mul(0x100000001b3);
        }
        // A separator, so ("ab","c") and ("a","bc") differ.
        self.0 ^= 0xff;
        self.0 = self.0.wrapping_mul(0x100000001b3);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tags_are_kept_per_build() {
        let outer = outer_tag("\"6123.0000abcd-1f\"", "aaaa");
        assert_eq!(outer, "\"aaaa:6123.0000abcd-1f\"");
        assert_eq!(inner_tag(&outer, "aaaa").as_deref(), Some("\"6123.0000abcd-1f\""));
        assert_eq!(inner_tag(&format!("W/{outer}"), "aaaa").as_deref(), Some("\"6123.0000abcd-1f\""));
        assert_eq!(inner_tag(&outer, "bbbb"), None);
        assert_eq!(inner_tag("\"6123.0000abcd-1f\"", "aaaa"), None);
        assert_eq!(inner_tag("*", "aaaa"), None);
    }

    #[test]
    fn another_builds_validators_are_dropped() {
        let mut h = HeaderMap::new();
        h.insert(header::IF_NONE_MATCH, HeaderValue::from_static("\"bbbb:1.2-3\", \"aaaa:4.5-6\""));
        h.insert(header::IF_MODIFIED_SINCE, HeaderValue::from_static("Sun, 13 Dec 2026 10:00:00 GMT"));
        h.insert(header::RANGE, HeaderValue::from_static("bytes=0-9"));
        h.insert(header::IF_RANGE, HeaderValue::from_static("\"bbbb:1.2-3\""));
        own_request(&mut h, "aaaa");
        assert_eq!(h.get(header::IF_NONE_MATCH).unwrap(), "\"4.5-6\"");
        assert!(h.get(header::IF_MODIFIED_SINCE).is_none());
        assert!(h.get(header::RANGE).is_none() && h.get(header::IF_RANGE).is_none());
    }

    #[test]
    fn the_build_id_follows_the_page() {
        let dir = std::env::temp_dir().join(format!("heat3d-web-id-{}", crate::auth::token()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("index.html"), "<script src=/assets/a-1.js>").unwrap();
        let a = build_id(&dir);
        assert_eq!(a, build_id(&dir));
        std::fs::write(dir.join("index.html"), "<script src=/assets/a-2.js>").unwrap();
        assert_ne!(a, build_id(&dir));
        let _ = std::fs::remove_dir_all(&dir);
    }
}

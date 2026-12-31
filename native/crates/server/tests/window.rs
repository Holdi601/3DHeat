//! The app window's own server answers its window only: a request without
//! the window's key (another page of this machine reaching for loopback
//! ports, say) gets nothing, not even a stranger's rights.

use std::sync::Arc;

use heat3d_core::service::Core;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// The window's server looks into the app's data folder: here one of the test's own.
fn own_data() {
    std::env::set_var("HEAT3D_DATA_DIR", std::env::temp_dir().join(format!("heat3d-window-data-{}", std::process::id())));
}

async fn status(addr: std::net::SocketAddr, key: Option<&str>) -> u16 {
    let mut s = tokio::net::TcpStream::connect(addr).await.unwrap();
    let key = key.map(|k| format!("x-heat3d-key: {k}\r\n")).unwrap_or_default();
    let req = format!("POST /v1 HTTP/1.1\r\nHost: x\r\nOrigin: https://evil.example\r\nContent-Type: text/plain\r\n{key}Content-Length: 4\r\nConnection: close\r\n\r\nabcd");
    s.write_all(req.as_bytes()).await.unwrap();
    let mut b = Vec::new();
    s.read_to_end(&mut b).await.unwrap();
    String::from_utf8_lossy(&b).split(' ').nth(1).and_then(|c| c.parse().ok()).unwrap_or(0)
}

#[tokio::test]
async fn the_window_server_wants_its_key() {
    own_data();
    let addr = heat3d_server::spawn_local(Arc::new(Core::new()), None, "k".repeat(48)).await.unwrap();
    assert_eq!(status(addr, None).await, 403);
    assert_eq!(status(addr, Some("guess")).await, 403);
    // With the key: the core answers (a malformed frame is still an answer).
    assert_eq!(status(addr, Some(&"k".repeat(48))).await, 200);
}

/// The window's viewer is asked again on every load and tagged by this build: every build of the app
/// keeps the same port (the page's origin) and shares the web engine's cache, so a file another build
/// left there must never be used (seen 2026-12-13: an installed app showed a newer build's viewer).
#[tokio::test]
async fn the_window_viewer_is_never_taken_from_another_builds_cache() {
    own_data();
    let dir = std::env::temp_dir().join(format!("heat3d-window-web-{}", heat3d_session::auth::token()));
    std::fs::create_dir_all(dir.join("assets")).unwrap();
    std::fs::write(dir.join("index.html"), "<!doctype html><script src=/assets/a-1.js></script>").unwrap();
    std::fs::write(dir.join("assets").join("a-1.js"), "1").unwrap();
    let addr = heat3d_server::spawn_local(Arc::new(Core::new()), Some(dir.clone()), "k".repeat(48)).await.unwrap();
    for path in ["/", "/index.html", "/assets/a-1.js", "/library"] {
        let mut s = tokio::net::TcpStream::connect(addr).await.unwrap();
        // A tag another build gave out, and a date after every file: neither may answer "unchanged".
        let req = format!("GET {path} HTTP/1.1\r\nHost: x\r\nIf-None-Match: \"0000000000000000:1.2-3\"\r\nIf-Modified-Since: Fri, 31 Dec 2100 00:00:00 GMT\r\nConnection: close\r\n\r\n");
        s.write_all(req.as_bytes()).await.unwrap();
        let mut b = Vec::new();
        s.read_to_end(&mut b).await.unwrap();
        let res = String::from_utf8_lossy(&b).to_ascii_lowercase();
        assert!(res.starts_with("http/1.1 200"), "{path}: {res}");
        assert!(res.contains("cache-control: no-cache"), "{path}: {res}");
        assert!(!res.contains("last-modified:"), "{path}: {res}");
        let id = heat3d_session::web::build_id(&dir);
        assert!(res.contains(&format!("etag: \"{id}:")), "{path}: {res}");
    }
    let _ = std::fs::remove_dir_all(&dir);
}

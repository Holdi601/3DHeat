//! The web build a member's browser loads: asked again on every load (`no-cache`, a 304 when it
//! has not changed), so a browser never keeps an older viewer than the host's after an update.

use heat3d_session::auth::{self, Cost};
use heat3d_session::server::{start, ServeConfig};
use heat3d_session::tls::TlsMode;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

async fn get(addr: std::net::SocketAddr, path: &str) -> String {
    let mut s = TcpStream::connect(addr).await.unwrap();
    let req = format!("GET {path} HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n");
    s.write_all(req.as_bytes()).await.unwrap();
    let mut b = Vec::new();
    let _ = tokio::time::timeout(Duration::from_secs(5), s.read_to_end(&mut b)).await;
    String::from_utf8_lossy(&b).to_ascii_lowercase()
}

#[tokio::test]
async fn the_page_and_its_files_are_checked_on_every_load() {
    let dir = std::env::temp_dir().join(format!("heat3d-web-cache-{}", auth::token()));
    let web = dir.join("web");
    std::fs::create_dir_all(web.join("assets")).unwrap();
    std::fs::write(web.join("index.html"), "<!doctype html><title>3DHeat</title>").unwrap();
    std::fs::write(web.join("assets").join("app-1a2b.js"), "console.log(1)").unwrap();
    let mut cfg = ServeConfig::new("127.0.0.1:0".parse().unwrap(), dir.join("state"));
    cfg.tls = TlsMode::Off;
    cfg.host_token = Some("ab".repeat(32));
    cfg.session.cost = Cost::TEST;
    cfg.web_root = Some(web);
    let r = start(cfg).await.expect("server");
    for path in ["/", "/index.html", "/assets/app-1a2b.js", "/#join"] {
        let res = get(r.addr, path).await;
        assert!(res.starts_with("http/1.1 200"), "{path}: {}", &res[..res.len().min(200)]);
        assert!(res.contains("cache-control: no-cache"), "{path}: {}", &res[..res.len().min(600)]);
    }
    let _ = std::fs::remove_dir_all(&dir);
}

async fn get_with(addr: std::net::SocketAddr, path: &str, extra: &str) -> String {
    let mut s = TcpStream::connect(addr).await.unwrap();
    let req = format!("GET {path} HTTP/1.1\r\nHost: {addr}\r\n{extra}Connection: close\r\n\r\n");
    s.write_all(req.as_bytes()).await.unwrap();
    let mut b = Vec::new();
    let _ = tokio::time::timeout(Duration::from_secs(5), s.read_to_end(&mut b)).await;
    String::from_utf8_lossy(&b).into_owned()
}

fn header<'a>(res: &'a str, name: &str) -> Option<&'a str> {
    res.split("\r\n\r\n").next()?.lines().find_map(|l| {
        let (k, v) = l.split_once(':')?;
        k.trim().eq_ignore_ascii_case(name).then(|| v.trim())
    })
}

async fn serve(router: axum::Router) -> std::net::SocketAddr {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(l, router).await.unwrap() });
    addr
}

/// Two builds of the app on one origin share the web engine's cache (one data folder, the same
/// window port): what one build's files were kept as must never be confirmed by the other build,
/// even when the other build's file is older (dates are not used) or the very same file.
#[tokio::test]
async fn two_builds_never_share_a_cached_file() {
    let dir = std::env::temp_dir().join(format!("heat3d-web-builds-{}", auth::token()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("index.html"), "<!doctype html><title>3DHeat</title>").unwrap();
    let old = serve(heat3d_session::web::service_as(&dir, "0123456789abcdef".into())).await;
    let new = serve(heat3d_session::web::service_as(&dir, "fedcba9876543210".into())).await;

    let first = get_with(old, "/index.html", "").await;
    assert!(first.starts_with("HTTP/1.1 200"), "{first}");
    assert_eq!(header(&first, "cache-control"), Some("no-cache"));
    assert_eq!(header(&first, "last-modified"), None, "a date would let another build's file pass");
    let tag = header(&first, "etag").expect("a tag").to_string();
    assert!(tag.starts_with("\"0123456789abcdef:"), "{tag}");

    // The same build confirms what the engine kept: a 304, the same tag.
    let again = get_with(old, "/index.html", &format!("If-None-Match: {tag}\r\nIf-Modified-Since: Fri, 31 Dec 2100 00:00:00 GMT\r\n")).await;
    assert!(again.starts_with("HTTP/1.1 304"), "{again}");
    assert_eq!(header(&again, "etag"), Some(tag.as_str()));

    // The other build never does: its own file, whole, under its own tag; also a part asked for "if still that file".
    let other = get_with(new, "/index.html", &format!("If-None-Match: {tag}\r\nIf-Modified-Since: Fri, 31 Dec 2100 00:00:00 GMT\r\n")).await;
    assert!(other.starts_with("HTTP/1.1 200"), "{other}");
    assert!(other.ends_with("<title>3DHeat</title>"));
    assert!(header(&other, "etag").unwrap().starts_with("\"fedcba9876543210:"));
    let part = get_with(new, "/index.html", &format!("Range: bytes=0-3\r\nIf-Range: {tag}\r\n")).await;
    assert!(part.starts_with("HTTP/1.1 200"), "{part}");
    let _ = std::fs::remove_dir_all(&dir);
}

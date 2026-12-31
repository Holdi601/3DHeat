//! The desktop app's window and a session over TLS: its own session over plain HTTP on loopback
//! (it cannot accept the self-signed certificate), and someone else's through the bridge
//! (`heat3d_session::bridge`), which speaks for the window with the server's origin.

use heat3d_session::auth::{self, Cost};
use heat3d_session::bridge;
use heat3d_session::server::{start, Running, ServeConfig};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

/// A session server with its self-signed certificate (the default), on loopback.
async fn tls_server() -> Running {
    let dir = std::env::temp_dir().join(format!("heat3d-app-window-test-{}", auth::token()));
    let mut cfg = ServeConfig::new("127.0.0.1:0".parse().unwrap(), dir);
    cfg.session.cost = Cost::TEST;
    start(cfg).await.expect("server")
}

/// A plain HTTP request: the status line's code and the whole answer.
async fn plain(addr: std::net::SocketAddr, host: &str, headers: &str, path: &str) -> (u16, String) {
    let mut s = TcpStream::connect(addr).await.unwrap();
    let req = format!("GET {path} HTTP/1.1\r\nHost: {host}\r\n{headers}Connection: close\r\n\r\n");
    s.write_all(req.as_bytes()).await.unwrap();
    let mut out = Vec::new();
    let _ = tokio::time::timeout(Duration::from_secs(5), s.read_to_end(&mut out)).await;
    let text = String::from_utf8_lossy(&out).to_string();
    let code = text.split(' ').nth(1).and_then(|c| c.parse().ok()).unwrap_or(0);
    (code, text)
}

#[tokio::test]
async fn a_tls_session_answers_plain_http_from_this_machine() {
    let r = tls_server().await;
    assert!(r.fingerprint.is_some(), "the server runs with TLS");
    let (code, text) = plain(r.addr, &r.addr.to_string(), "", "/session.json").await;
    assert_eq!(code, 200, "{text}");
    assert!(text.contains("\"app\":\"3dheat\""), "{text}");
}

#[tokio::test]
async fn the_bridge_speaks_for_the_app_window() {
    let r = tls_server().await;
    let page = "http://127.0.0.1:1";
    let b = bridge::start(&format!("https://{}/#join", r.addr), page, None).await.expect("bridge");
    assert_eq!(b.fingerprint, r.fingerprint, "the certificate the bridge took is the server's");
    assert!(!b.pinned);
    let local = b.local.to_string();
    // The window's page: answered, with CORS for its origin.
    let (code, text) = plain(b.local, &local, &format!("Origin: {page}\r\n"), "/session.json").await;
    assert_eq!(code, 200, "{text}");
    assert!(text.to_ascii_lowercase().contains(&format!("access-control-allow-origin: {page}")), "{text}");
    // Another page: refused at the bridge.
    let (code, _) = plain(b.local, &local, "Origin: https://example.org\r\n", "/session.json").await;
    assert_eq!(code, 403);
    // Pictures and video of the session load; its pages, frames and scripts do not: here they would be this computer's.
    for (dest, mode, want) in [("empty", "cors", 200), ("image", "no-cors", 200), ("video", "no-cors", 200), ("document", "navigate", 403), ("iframe", "navigate", 403), ("empty", "navigate", 403), ("script", "no-cors", 403), ("worker", "same-origin", 403), ("object", "no-cors", 403)] {
        let (code, text) = plain(b.local, &local, &format!("Sec-Fetch-Dest: {dest}\r\nSec-Fetch-Mode: {mode}\r\n"), "/session.json").await;
        assert_eq!(code, want, "{dest} {mode}: {text}");
    }
    // The WebSocket goes through with the server's own origin (the server refuses the window's).
    let mut s = TcpStream::connect(b.local).await.unwrap();
    let req = format!(
        "GET /ws HTTP/1.1\r\nHost: {local}\r\nOrigin: {page}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"
    );
    s.write_all(req.as_bytes()).await.unwrap();
    let mut buf = vec![0u8; 512];
    let n = tokio::time::timeout(Duration::from_secs(5), s.read(&mut buf)).await.unwrap().unwrap();
    let head = String::from_utf8_lossy(&buf[..n]);
    assert!(head.starts_with("HTTP/1.1 101"), "{head}");
}

#[tokio::test]
async fn the_bridge_lets_through_only_the_certificate_the_invite_link_names() {
    let r = tls_server().await;
    let page = "http://127.0.0.1:1";
    let fp = r.fingerprint.clone().unwrap();
    // As the link carries it: 64 hex digits, lower case, no colons.
    let link_fp = fp.replace(':', "").to_ascii_lowercase();
    let url = format!("https://{}/#invite=00&fp={link_fp}", r.addr);
    let b = bridge::start(&url, page, Some(&link_fp)).await.expect("the host's own certificate");
    assert!(b.pinned);
    assert_eq!(b.fingerprint.as_deref(), Some(fp.as_str()));
    let (code, _) = plain(b.local, &b.local.to_string(), &format!("Origin: {page}\r\n"), "/session.json").await;
    assert_eq!(code, 200);
    // Another machine answering at that address (a changed home address now someone else's): refused.
    let other = "ab".repeat(32);
    let e = bridge::start(&url, page, Some(&other)).await.expect_err("another certificate");
    assert!(e.contains("not the host's computer"), "{e}");
    assert!(bridge::start(&url, page, Some("12ab")).await.is_err(), "a damaged fingerprint");
}

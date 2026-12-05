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

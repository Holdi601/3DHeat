//! The app window's own server hands its page the local figure pack, as the development server does: from the levels
//! folder in use, an index first and each figure by itself, and only to the window's own page. A test of its own file:
//! it names the levels folder by the environment, which the other tests must not see.

use std::sync::Arc;

use heat3d_core::service::Core;
use heat3d_server::levels::Levels;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

async fn get(addr: std::net::SocketAddr, path: &str, host: &str, more: &str) -> (u16, String, Vec<u8>) {
    let mut s = tokio::net::TcpStream::connect(addr).await.unwrap();
    s.write_all(format!("GET {path} HTTP/1.1\r\nHost: {host}\r\n{more}Connection: close\r\n\r\n").as_bytes()).await.unwrap();
    let mut b = Vec::new();
    s.read_to_end(&mut b).await.unwrap();
    let cut = b.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
    let head = String::from_utf8_lossy(&b[..cut]).to_ascii_lowercase();
    (head.split(' ').nth(1).unwrap().parse().unwrap(), head, b[cut + 4..].to_vec())
}

#[tokio::test]
async fn the_windows_page_gets_the_figure_pack_of_the_levels_folder() {
    let text = std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../vectors/share/figures.json")).unwrap();
    let doc: serde_json::Value = serde_json::from_str(&text).unwrap();
    let root = std::env::temp_dir().join(format!("heat3d-window-packs-{}", heat3d_session::auth::token()));
    std::fs::create_dir_all(&root).unwrap();
    // Before the server starts and alone in this process.
    std::env::set_var("HEAT3D_LEVELS", &root);
    std::env::set_var("HEAT3D_DATA_DIR", root.join("data")); // never the app's own
    std::env::remove_var("HEAT3D_FIGURE_PACK");
    let addr = heat3d_server::spawn_local_levels(Arc::new(Core::new()), None, "k".repeat(48), None, Levels::new(None, None), None).await.unwrap();
    let own = format!("127.0.0.1:{}", addr.port());
    let at = "/__heat3d/figure-pack";

    // No pack in the folder: 204, as the development server says it.
    assert_eq!(get(addr, at, &own, "").await.0, 204);
    // One put there while the app runs is found; another page's request for it is not answered.
    std::fs::create_dir_all(root.join("figure-packs/mine")).unwrap();
    std::fs::write(root.join("figure-packs/mine/figures.json"), &text).unwrap();
    assert_eq!(get(addr, at, "evil.example", "").await.0, 403);
    let (status, head, body) = get(addr, at, &own, "").await;
    assert_eq!(status, 200);
    assert!(head.contains("application/json"), "{head}");
    let index: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(index["units"], doc["units"]);
    for (name, figure) in doc["figures"].as_object().unwrap() {
        let tag = index["figures"][name].as_str().unwrap();
        let url = format!("{at}/f/{}", name.replace('@', "%40").replace(' ', "%20"));
        let path = format!("{url}?v={tag}");
        let (status, head, body) = get(addr, &path, &own, "").await;
        assert_eq!(status, 200, "{name}");
        assert!(head.contains("application/json") && head.contains("immutable"), "{head}");
        assert_eq!(&serde_json::from_slice::<serde_json::Value>(&body).unwrap(), figure, "{name}");
        // Its old tag is checked, not kept for good; its own unchanged is not sent again; another page gets nothing.
        assert!(get(addr, &format!("{url}?v=old"), &own, "").await.1.contains("no-cache"));
        assert_eq!(get(addr, &path, &own, &format!("If-None-Match: \"{tag}\"\r\n")).await.0, 304);
        assert_eq!(get(addr, &path, "evil.example", "").await.0, 403);
    }
    // Names only: nothing beside the pack's figures is reachable.
    for no in ["nothing", "..%2Ffigures.json", "%2e%2e%2f%2e%2e%2fcatalog.json"] {
        assert_eq!(get(addr, &format!("{at}/f/{no}"), &own, "").await.0, 404, "{no}");
    }
    // A pack written anew is read anew.
    let one = doc["figures"].as_object().unwrap().keys().next().unwrap().clone();
    let less = serde_json::json!({ "version": 1, "figures": { one.clone(): doc["figures"][&one] } });
    std::fs::write(root.join("figure-packs/mine/figures.json"), less.to_string()).unwrap();
    let index: serde_json::Value = serde_json::from_slice(&get(addr, at, &own, "").await.2).unwrap();
    assert_eq!(index["figures"].as_object().unwrap().len(), 1);
    let _ = std::fs::remove_dir_all(&root);
}

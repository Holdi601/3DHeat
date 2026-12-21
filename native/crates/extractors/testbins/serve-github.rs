//! For the plugins smoke test against real GitHub (tools/smoke-plugins-github.mjs): the
//! Extractors route on 127.0.0.1 with a manager as the app makes it (the shipped index, the
//! built-in manifests, api.github.com), but with its data and levels in a scratch folder.
//! Prints `listening <port>` and serves until killed.
//!
//!   cargo run -p heat3d-extractors --example serve-github -- <scratch folder>

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use heat3d_extractors::index::{platform, Index};
use heat3d_extractors::{router, Auth, Config, Manager};

#[tokio::main]
async fn main() {
    let dir = std::path::PathBuf::from(std::env::args().nth(1).expect("a scratch folder"));
    let m = Manager::new(Config {
        data: dir.join("data"),
        levels: dir.join("levels"),
        index: Index::shipped(),
        api: "https://api.github.com".into(),
        platform: platform().expect("a platform 3DHeat builds for").into(),
        cache_for: Duration::from_secs(3600),
        check_timeout: Duration::from_secs(60),
        status_timeout: Duration::from_secs(600),
        app: "1.0.0".into(),
    })
    .unwrap();
    let app = Router::new().nest_service("/__heat3d/extractors", router(Some(Arc::new(m)), Auth::Host));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    println!("listening {}", listener.local_addr().unwrap().port());
    axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>()).await.unwrap();
}

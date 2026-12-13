//! The app window's own server alone (`spawn_local_levels`, the viewer from a folder), for
//! `native/tools/probe-web-cache.mjs`: `window_web <web dir> <port>`. Run it with the extractors'
//! test variables (the probe sets them), so nothing of the user's is read or asked for.

use std::sync::Arc;

#[tokio::main]
async fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let (Some(web), Some(port)) = (a.first(), a.get(1)) else {
        eprintln!("usage: window_web <web dir> <port>");
        std::process::exit(2);
    };
    // The port the window keeps from one start to the next (`bind_window`), as the app does.
    let keep = std::env::temp_dir().join(format!("heat3d-window-web-{port}.txt"));
    std::fs::write(&keep, port).expect("the port file");
    let levels = heat3d_server::levels::Levels::for_window(None);
    let core = Arc::new(heat3d_core::service::Core::new());
    let addr = heat3d_server::spawn_local_levels(core, Some(web.into()), "k".repeat(48), None, levels, Some(keep)).await.expect("the window's server");
    println!("listening {addr}");
    std::future::pending::<()>().await;
}

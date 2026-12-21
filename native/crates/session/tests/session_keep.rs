//! The session kept while the server runs (`ServeConfig::keep_file`) and taken up again by a server
//! started with the same file (the app's session after a restart or a crash, 2026-12-20).

use heat3d_session::auth::{self, Cost};
use heat3d_session::server::{start, Keeper, ServeConfig};
use heat3d_session::tls::TlsMode;
use std::time::Duration;

fn cfg(dir: &std::path::Path) -> ServeConfig {
    let mut cfg = ServeConfig::new("127.0.0.1:0".parse().unwrap(), dir.to_path_buf());
    cfg.tls = TlsMode::Off;
    cfg.session.cost = Cost::TEST;
    cfg.keep_file = Some(dir.join("session-keep.json"));
    cfg
}

async fn until(f: impl Fn() -> bool) -> bool {
    for _ in 0..50 {
        if f() {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    false
}

#[tokio::test]
async fn a_server_started_again_takes_the_kept_session_up() {
    let dir = std::env::temp_dir().join(format!("heat3d-keep-test-{}", auth::token()));
    let file = dir.join("session-keep.json");
    let first = start(cfg(&dir)).await.expect("server");
    assert!(first.restored.is_none(), "nothing kept yet");
    first.keeper.set_extra("public", Some(serde_json::json!({ "mode": "direct", "consent": true })));
    // The gateway reports its session within a second; the core writes it down.
    assert!(until(|| Keeper::load(&file, now()).is_some_and(|k| k.session.is_some())).await, "kept on disk");
    first.stop().await;

    let again = start(cfg(&dir)).await.expect("server again");
    let k = again.restored.clone().expect("taken up again");
    assert!(k.session.is_some());
    assert_eq!(k.extra["public"]["mode"], "direct", "how it went public is kept beside it");
    // Ended for good by the host: nothing for the next start.
    again.keeper.forget();
    assert!(!file.exists());
    again.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn an_old_or_broken_file_starts_a_new_session() {
    let dir = std::env::temp_dir().join(format!("heat3d-keep-old-{}", auth::token()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("k.json");
    std::fs::write(&file, r#"{"v":1,"savedAt":1000,"network":true}"#).unwrap();
    assert!(Keeper::load(&file, 1000 + 25 * 3600 * 1000).is_none(), "older than a day");
    assert!(Keeper::load(&file, 2000).is_some_and(|k| k.network));
    std::fs::write(&file, "not json").unwrap();
    assert!(Keeper::load(&file, 2000).is_none());
    let _ = std::fs::remove_dir_all(dir);
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64
}

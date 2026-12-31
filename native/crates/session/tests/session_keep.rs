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
    assert!(!again.keeper.over(), "kept: whoever is in it is not told that it ended");
    assert_eq!(k.extra["public"]["mode"], "direct", "how it went public is kept beside it");
    // Ended for good by the host: nothing for the next start.
    again.keeper.forget();
    assert!(again.keeper.over() && Keeper::new(None).over(), "ended, or never kept: everyone is told");
    assert!(!file.exists());
    again.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

/// The app's server (`network_later`) with a session that was open to the network: taken up again on this machine only.
#[tokio::test]
async fn a_kept_session_is_on_this_machine_only_until_it_is_opened() {
    let dir = std::env::temp_dir().join(format!("heat3d-keep-local-{}", auth::token()));
    let mut c = cfg(&dir);
    c.bind = "0.0.0.0:0".parse().unwrap();
    c.tls = TlsMode::SelfSigned(dir.join("tls"));
    c.network_later = true;
    let k = Keeper::new(c.keep_file.clone());
    k.put_network(true);
    k.settled().await;
    let r = start(c).await.expect("server");
    assert!(r.restored.as_ref().is_some_and(|k| k.network), "it was open");
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert!(r.addr.ip().is_loopback(), "{}", r.addr);
    assert_eq!(r.control().network(), "local", "not opened by itself");
    r.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

/// Many changes in a row, each written off to the side: the file ends with the last one, and stays gone once forgotten.
#[test]
fn the_last_change_is_the_one_on_disk() {
    let dir = std::env::temp_dir().join(format!("heat3d-keep-order-{}", auth::token()));
    let file = dir.join("k.json");
    let k = Keeper::new(Some(file.clone()));
    for round in 0..5 {
        for n in 0..50 {
            k.set_extra("n", Some(serde_json::json!(round * 100 + n)));
        }
        settled(&file, Some(serde_json::json!(round * 100 + 49)));
    }
    k.set_extra("n", Some(serde_json::json!("late")));
    k.forget();
    settled(&file, None);
    let _ = std::fs::remove_dir_all(dir);
}

/// Another program (a virus scanner, a backup) has the file open while the last change is written, or while the session
/// is forgotten: it is done as soon as the file is let go. Only Windows refuses that at all.
#[test]
fn a_file_held_open_is_written_once_it_is_let_go() {
    let dir = std::env::temp_dir().join(format!("heat3d-keep-held-{}", auth::token()));
    let file = dir.join("k.json");
    let k = Keeper::new(Some(file.clone()));
    k.set_extra("n", Some(serde_json::json!("first")));
    settled(&file, Some(serde_json::json!("first")));

    let reader = held(&file);
    k.set_extra("n", Some(serde_json::json!("last")));
    std::thread::sleep(Duration::from_millis(700));
    if cfg!(windows) {
        assert_eq!(last(&file), Some(serde_json::json!("first")), "the reader really is in the way");
    }
    drop(reader);
    settled(&file, Some(serde_json::json!("last")));

    let reader = held(&file);
    k.forget();
    if cfg!(windows) {
        assert!(file.exists(), "the reader really is in the way");
    }
    assert!(Keeper::load(&file, now()).is_none(), "ended, though the file is still there");
    // What the ended session still reports is not kept.
    k.set_extra("n", Some(serde_json::json!("late")));
    drop(reader);
    settled(&file, None);
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0, "nothing left beside it either");

    // Held for longer than it is tried: still ended, and a new session is kept in its place.
    let k = Keeper::new(Some(file.clone()));
    k.set_extra("n", Some(serde_json::json!("second")));
    settled(&file, Some(serde_json::json!("second")));
    let reader = held(&file);
    k.forget();
    std::thread::sleep(Duration::from_millis(5500));
    drop(reader);
    assert!(Keeper::load(&file, now()).is_none(), "given up, but ended all the same");
    let k = Keeper::new(Some(file.clone()));
    k.set_extra("n", Some(serde_json::json!("third")));
    settled(&file, Some(serde_json::json!("third")));
    assert!(Keeper::load(&file, now()).is_some(), "a new session is taken up as ever");
    let _ = std::fs::remove_dir_all(dir);
}

/// Open for reading, as a program that lets others read it but not replace or delete it.
fn held(file: &std::path::Path) -> std::fs::File {
    let mut o = std::fs::OpenOptions::new();
    o.read(true);
    #[cfg(windows)]
    std::os::windows::fs::OpenOptionsExt::share_mode(&mut o, 1);
    o.open(file).unwrap()
}

/// The change (`n`) on disk.
fn last(file: &std::path::Path) -> Option<serde_json::Value> {
    let v: serde_json::Value = serde_json::from_slice(&std::fs::read(file).ok()?).ok()?;
    Some(v["extra"]["n"].clone())
}

/// `want` is on disk within 10 s, and stays.
fn settled(file: &std::path::Path, want: Option<serde_json::Value>) {
    for _ in 0..500 {
        if last(file) == want {
            break;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(last(file), want);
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

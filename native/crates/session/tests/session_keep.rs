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

fn invited(file: &std::path::Path, saved_at: i64, network: bool) {
    let invite = serde_json::json!({ "id": 1, "token": "t".repeat(48), "role": 2, "uses": 1, "expires": now() + 3_600_000, "label": "" });
    let session = serde_json::json!({ "v": 1, "next_member": 3, "next_ban": 1, "next_invite": 2, "invites": [invite] });
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(file, serde_json::json!({ "v": 1, "savedAt": saved_at, "network": network, "session": session }).to_string()).unwrap();
}

/// The app's server (`network_later`) with a session that was open to the network: it waits for the host's word, on
/// this machine only, and looking at it does not make it younger.
#[tokio::test]
async fn a_kept_session_is_on_this_machine_only_until_the_host_goes_on() {
    let dir = std::env::temp_dir().join(format!("heat3d-keep-local-{}", auth::token()));
    let mut c = cfg(&dir);
    c.bind = "0.0.0.0:0".parse().unwrap();
    c.tls = TlsMode::SelfSigned(dir.join("tls"));
    c.network_later = true;
    let file = c.keep_file.clone().unwrap();
    let saved = now() - 20 * 3_600_000;
    invited(&file, saved, true);
    let r = start(c.clone()).await.expect("server");
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert!(r.addr.ip().is_loopback(), "{}", r.addr);
    assert_eq!(r.control().network(), "local", "not opened by itself");
    assert!(r.control().open_lan().await.is_err(), "nor by an invitation before the question is answered");
    assert_eq!(r.control().waiting().map(|k| (k.saved_at, k.since)), Some((saved, saved)));
    r.stop().await;
    let k = Keeper::load(&file, now()).expect("still there, after a crash too");
    assert_eq!((k.saved_at, k.network), (saved, true), "as old as it was");
    assert_eq!(k.session.unwrap().invites.len(), 1);
    assert!(Keeper::load(&file, saved + 24 * 3_600_000).is_none(), "a day after its last use it is gone");

    // Ended instead: its link is gone, the session running now is the one kept, and it may be opened.
    let r = start(c).await.expect("server");
    assert!(r.control().end_waiting().await);
    assert!(r.control().waiting().is_none() && !r.control().end_waiting().await);
    assert!(until(|| Keeper::load(&file, now()).is_some_and(|k| !k.network && k.session.is_none_or(|s| s.invites.is_empty()))).await);
    r.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

/// The host goes on with it: kept again from now on, with its links. One nobody else could come in to is not asked about.
#[tokio::test]
async fn the_host_goes_on_with_a_kept_session() {
    let dir = std::env::temp_dir().join(format!("heat3d-keep-on-{}", auth::token()));
    let mut c = cfg(&dir);
    c.bind = "0.0.0.0:0".parse().unwrap();
    c.tls = TlsMode::SelfSigned(dir.join("tls"));
    c.network_later = true;
    let file = c.keep_file.clone().unwrap();
    let saved = now() - 20 * 3_600_000;
    // Not open to the network before (opening it here would make Windows ask the person at the screen).
    invited(&file, saved, false);
    let r = start(c.clone()).await.expect("server");
    let (k, opened) = r.control().go_on().await.expect("it waited");
    assert!(opened.is_ok() && k.saved_at == saved);
    assert!(r.control().go_on().await.is_none(), "once");
    // The gateway reports the whole session again.
    tokio::time::sleep(Duration::from_millis(1500)).await;
    assert!(until(|| Keeper::load(&file, now()).is_some_and(|k| k.saved_at > saved && k.since == saved && k.session.is_some_and(|s| s.invites.len() == 1))).await);
    r.keeper.forget();
    r.stop().await;

    let k = Keeper::new(Some(file.clone()));
    k.put_network(true);
    k.put_network(false);
    k.settled().await;
    let r = start(c).await.expect("server");
    assert!(r.restored.is_some() && r.control().waiting().is_none(), "the host was alone in it");
    r.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

/// Two at once (a second 3DHeat window with a session of its own): the kept session stays the first one's.
#[tokio::test]
async fn a_second_server_leaves_the_kept_session_alone() {
    let dir = std::env::temp_dir().join(format!("heat3d-keep-two-{}", auth::token()));
    let file = dir.join("session-keep.json");
    let first = start(cfg(&dir)).await.expect("server");
    first.keeper.set_extra("public", Some(serde_json::json!("first")));
    assert!(until(|| Keeper::load(&file, now()).is_some_and(|k| k.session.is_some())).await, "kept on disk");

    let second = start(cfg(&dir)).await.expect("a second one");
    assert!(second.restored.is_none(), "it starts a session of its own");
    second.keeper.set_extra("public", Some(serde_json::json!("second")));
    second.keeper.forget();
    second.stop().await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(Keeper::load(&file, now()).expect("still kept").extra["public"], "first");

    first.stop().await;
    let again = start(cfg(&dir)).await.expect("after the first");
    assert!(again.restored.is_some(), "the first one's is taken up again");
    again.stop().await;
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

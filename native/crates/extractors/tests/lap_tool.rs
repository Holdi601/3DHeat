//! Lap tools (`lap_tool.rs`): found in their folder, started on a recording, ended by Cancel, with their
//! progress, their result and their reasons. The tool is `testbins/fake-extractor.rs` (`lap`).

mod fake;

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use heat3d_extractors::index::Index;
use heat3d_extractors::{Config, Manager};
use serde_json::json;

fn manager(dir: &Path) -> Arc<Manager> {
    Arc::new(
        Manager::new(Config {
            data: dir.join("data"),
            levels: dir.join("levels"),
            index: Index::parse(&fake::index(&["heat3d-a"])).unwrap(),
            api: "http://127.0.0.1:9".into(),
            platform: fake::PLATFORM.into(),
            cache_for: Duration::from_secs(3600),
            check_timeout: Duration::from_secs(60),
            status_timeout: Duration::from_secs(60),
            app: "1.0.0".into(),
        })
        .unwrap(),
    )
}

fn put(dir: &Path, id: &str, change: impl Fn(&mut serde_json::Value)) {
    let d = dir.join("data").join("lap-tools").join(id);
    std::fs::create_dir_all(&d).unwrap();
    let program = format!("tool{}", std::env::consts::EXE_SUFFIX);
    std::fs::copy(fake::fake_exe(), d.join(&program)).unwrap();
    let mut v = json!({ "format": "3dheat-lap-tool", "version": 1, "name": "A tool", "games": ["some-game"], "program": program, "args": ["lap", "{in}", "{out}", "{threads}"], "lapArgs": ["{lap}"] });
    change(&mut v);
    std::fs::write(d.join("lap-tool.json"), v.to_string()).unwrap();
}

async fn ended(m: &Manager) -> serde_json::Value {
    for _ in 0..600 {
        let j = m.lap_tools()["job"].clone();
        if j["state"] != "running" {
            return j;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("the tool did not end");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_lap_goes_in_and_its_answer_comes_out() {
    let dir = std::env::temp_dir().join(format!("heat3d-lap-tool-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let m = manager(&dir);
    assert_eq!(m.lap_tools(), json!({ "tools": [], "job": null }), "none here: nothing to offer");

    put(&dir, "good", |_| {});
    put(&dir, "laps-only", |v| v["anyGame"] = json!(true));
    // Not one of ours, or a program outside its folder: not offered.
    put(&dir, "other", |v| v["format"] = json!("something-else"));
    put(&dir, "outside", |v| v["program"] = json!("../good/tool"));
    assert_eq!(m.lap_tools()["tools"], json!([{ "id": "good", "name": "A tool", "games": ["some-game"], "anyGame": false }, { "id": "laps-only", "name": "A tool", "games": ["some-game"], "anyGame": true }]));

    assert!(m.lap_start("outside", None, Body::from("{}")).await.is_err());
    m.lap_start("good", Some(7), Body::from("a recording")).await.unwrap();
    let j = ended(&m).await;
    assert_eq!((j["state"].as_str(), j["progress"].as_f64(), j["step"].as_str()), (Some("done"), Some(0.5), Some("half")), "{j}");
    let r = String::from_utf8(m.lap_result().unwrap()).unwrap();
    assert!(r.starts_with("a recording, lap 7, threads "), "{r}");
    let threads: usize = r.rsplit(' ').next().unwrap().parse().unwrap();
    assert!((1..=8).contains(&threads));

    // Its own reason, and no old result in its place.
    m.lap_start("good", None, Body::from("fail")).await.unwrap();
    let j = ended(&m).await;
    assert_eq!((j["state"].as_str(), j["error"]["code"].as_str()), (Some("failed"), Some("noCar")), "{j}");
    assert!(m.lap_result().is_none());

    // Cancelled while it works; one at a time meanwhile.
    m.lap_start("good", None, Body::from("wait")).await.unwrap();
    assert!(m.lap_start("good", None, Body::from("x")).await.is_err());
    let at = std::time::Instant::now();
    m.lap_cancel();
    assert_eq!(ended(&m).await["state"], "cancelled");
    assert!(at.elapsed() < Duration::from_secs(20));
    assert!(m.lap_result().is_none());
    // The program is gone: its file can be removed.
    for k in 0.. {
        match std::fs::remove_dir_all(&dir) {
            Ok(()) => break,
            Err(e) => assert!(k < 100, "still running: {e}"),
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_page_closed_while_it_sends_the_lap_leaves_no_job_behind() {
    let dir = std::env::temp_dir().join(format!("heat3d-lap-tool-gone-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let m = manager(&dir);
    put(&dir, "good", |_| {});
    // The server drops the request when its page is gone, in the middle of the recording.
    let never = Body::from_stream(futures_util::stream::pending::<Result<Vec<u8>, std::io::Error>>());
    assert!(tokio::time::timeout(Duration::from_millis(500), m.lap_start("good", None, never)).await.is_err());
    assert_eq!(m.lap_tools()["job"]["state"], "failed");
    m.lap_start("good", None, Body::from("a recording")).await.unwrap();
    assert_eq!(ended(&m).await["state"], "done");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(flavor = "multi_thread")]
async fn cancel_ends_a_lap_still_on_its_way_in() {
    let dir = std::env::temp_dir().join(format!("heat3d-lap-tool-stop-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let m = manager(&dir);
    put(&dir, "good", |_| {});
    let never = Body::from_stream(futures_util::stream::pending::<Result<Vec<u8>, std::io::Error>>());
    let start = tokio::spawn({
        let m = m.clone();
        async move { m.lap_start("good", None, never).await }
    });
    tokio::time::sleep(Duration::from_millis(300)).await;
    m.lap_cancel();
    tokio::time::timeout(Duration::from_secs(10), start).await.expect("it ends").unwrap().unwrap();
    assert_eq!(m.lap_tools()["job"]["state"], "cancelled");
    let _ = std::fs::remove_dir_all(&dir);
}

/// 2026-12-31: at the priority of work nobody asked for, a lap search stood at 3 % for minutes on a busy computer.
#[cfg(windows)]
#[tokio::test(flavor = "multi_thread")]
async fn a_lap_someone_waits_for_gets_its_part_of_a_busy_computer() {
    use windows_sys::Win32::System::Threading::BELOW_NORMAL_PRIORITY_CLASS;
    let dir = std::env::temp_dir().join(format!("heat3d-lap-tool-share-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let m = manager(&dir);
    put(&dir, "good", |_| {});
    m.lap_start("good", None, Body::from("priority")).await.unwrap();
    assert_eq!(ended(&m).await["state"], "done");
    assert_eq!(String::from_utf8(m.lap_result().unwrap()).unwrap(), BELOW_NORMAL_PRIORITY_CLASS.to_string());
    let _ = std::fs::remove_dir_all(&dir);
}

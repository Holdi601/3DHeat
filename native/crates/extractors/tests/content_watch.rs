//! The regular look for new content end to end, with the fake extractor
//! installed from a stand-in GitHub: a tool from before `check-new` (asked
//! `status --json`, nothing extracted), one of the content kit (`check-new`,
//! new maps and a new catalogue extracted by itself while the setting is on),
//! the notices and what their buttons start, a notice put away, and a game
//! that runs (its program in the game's folder) left alone.

mod fake;

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use heat3d_extractors::content_watch;
use heat3d_extractors::index::Index;
use heat3d_extractors::maps::ExtractRequest;
use heat3d_extractors::{Config, Manager};
use serde_json::Value;

fn manager(api: String, dir: &Path) -> Arc<Manager> {
    Arc::new(
        Manager::new(Config {
            data: dir.join("data"),
            levels: dir.join("levels"),
            index: Index::parse(&fake::index(&["heat3d-old", "heat3d-new"])).unwrap(),
            api,
            platform: fake::PLATFORM.into(),
            cache_for: Duration::from_secs(3600),
            check_timeout: Duration::from_secs(60),
            status_timeout: Duration::from_secs(60),
            app: "1.0.0".into(),
        })
        .unwrap(),
    )
}

async fn until(what: &str, mut f: impl FnMut() -> bool) {
    for _ in 0..600 {
        if f() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("timed out waiting for {what}");
}

/// Asks the tools now and waits for the round to end.
async fn check(m: &Arc<Manager>, only: Option<&str>) -> Value {
    until("a round to be free", || content_watch::check_now(m, only.map(|i| vec![i.to_string()]))).await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    until("the round", || content_watch::state(m)["checking"] == false).await;
    content_watch::state(m)
}

fn notices<'a>(s: &'a Value, tool: &str) -> Vec<&'a Value> {
    s["notices"].as_array().unwrap().iter().filter(|n| n["tool"] == tool).collect()
}

fn kinds(s: &Value, tool: &str) -> Vec<(String, u64)> {
    notices(s, tool).iter().map(|n| (n["kind"].as_str().unwrap().to_string(), n["count"].as_u64().unwrap())).collect()
}

fn tool<'a>(s: &'a Value, id: &str) -> &'a Value {
    s["tools"].as_array().unwrap().iter().find(|t| t["id"] == id).unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn new_content_is_found_extracted_and_offered() {
    let program = fake::fake_exe();
    let dir = std::env::temp_dir().join(format!("heat3d-content-it-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let releases: fake::Shared = Arc::new(Mutex::new(Default::default()));
    releases.lock().unwrap().by_repo.insert("Holdi601/Fake-heat3d-old".into(), fake::release("heat3d-old", "1.0.0", &program));
    releases.lock().unwrap().by_repo.insert("Holdi601/Fake-heat3d-new".into(), fake::release("heat3d-new", "2.0.0", &program));
    let addr = fake::serve(releases.clone()).await;
    let m = manager(format!("http://{addr}"), &dir);
    let levels = dir.join("levels");
    std::fs::create_dir_all(&levels).unwrap();
    std::fs::create_dir_all(dir.join("fake-game")).unwrap();
    std::fs::write(levels.join(".fake-install.txt"), "m1\nm2\n").unwrap();
    std::fs::write(levels.join(".fake-items.txt"), "car:c1\ncar:c2\n").unwrap();

    // Nothing installed: nothing to ask.
    let s = check(&m, None).await;
    assert_eq!(s["format"], content_watch::STATE_FORMAT);
    assert_eq!(s["autoExtractNew"], true, "on unless the user turns it off");
    assert!(s["tools"].as_array().unwrap().is_empty());

    // A tool from before check-new: its status says what is new, nothing is extracted.
    m.install_now("heat3d-old").await.unwrap();
    let s = check(&m, None).await;
    let old = tool(&s, "heat3d-old");
    assert_eq!(old["verb"], "status", "{old}");
    assert_eq!(old["error"], Value::Null, "{old}");
    assert_eq!(kinds(&s, "heat3d-old"), [("maps".to_string(), 2), ("content".to_string(), 1)]);
    assert!(!levels.join("fakegame").join("m1.glb").exists(), "an older tool extracts nothing by itself");
    assert!(!levels.join(content_watch::STATUS_DIR).join("heat3d-old.json").exists(), "it writes no status file");
    m.remove("heat3d-old").unwrap();

    // A tool of the content kit: check-new with --auto-extract adds the new maps and the catalogue.
    m.install_now("heat3d-new").await.unwrap();
    let s = check(&m, None).await;
    let new = tool(&s, "heat3d-new");
    assert_eq!(new["verb"], "check-new", "{new}");
    assert_eq!(new["error"], Value::Null, "{new}");
    assert!(levels.join("fakegame").join("m1.glb").is_file() && levels.join("fakegame").join("m2.glb").is_file());
    assert!(levels.join("fakegame").join("catalog.json").is_file());
    assert_eq!(kinds(&s, "heat3d-new"), [("added".to_string(), 3)], "only what it added is told");
    let added = notices(&s, "heat3d-new")[0].clone();

    // Put away: gone, and kept so (the file is what a second window reads).
    content_watch::dismiss(&m, added["key"].as_str().unwrap(), added["sig"].as_str().unwrap()).unwrap();
    assert!(notices(&content_watch::state(&m), "heat3d-new").is_empty());
    let kept = std::fs::read_to_string(dir.join("data").join("extractors").join("content.json")).unwrap();
    assert!(kept.contains(added["sig"].as_str().unwrap()));

    // The setting off: a new map is told, not extracted; "Extract now" extracts it and the notice goes.
    content_watch::set_auto_extract(&m, false).unwrap();
    std::fs::write(levels.join(".fake-install.txt"), "m1\nm2\nm3\n").unwrap();
    let s = check(&m, Some("heat3d-new")).await;
    assert!(!levels.join("fakegame").join("m3.glb").exists());
    let n = notices(&s, "heat3d-new").into_iter().find(|n| n["kind"] == "maps").cloned().expect("a maps notice");
    assert_eq!((n["count"].as_u64(), n["replaces"].as_bool(), n["label"].as_str()), (Some(1), Some(false), Some("Fake game")));
    let req: ExtractRequest = serde_json::from_value(n["action"].clone()).unwrap();
    m.extract("heat3d-new", req).await.unwrap();
    until("the extract and the look after it", || {
        let s = content_watch::state(&m);
        levels.join("fakegame").join("m3.glb").is_file() && s["checking"] == false && !notices(&s, "heat3d-new").iter().any(|n| n["kind"] == "maps")
    })
    .await;

    // New items in the install: the catalogue is made again only by the user's own click (it replaces a file).
    std::fs::write(levels.join(".fake-items.txt"), "car:c1\ncar:c2\ncar:c3\ncar:c4\n").unwrap();
    content_watch::set_auto_extract(&m, true).unwrap();
    let s = check(&m, Some("heat3d-new")).await;
    let n = notices(&s, "heat3d-new").into_iter().find(|n| n["kind"] == "items").cloned().expect("an items notice");
    assert_eq!((n["count"].as_u64(), n["replaces"].as_bool()), (Some(2), Some(true)), "{n}");
    assert_eq!(n["itemKinds"], serde_json::json!(["car"]));
    assert!(!std::fs::read_to_string(levels.join("fakegame").join("catalog.json")).unwrap().contains("c3"), "auto-extract never replaces");
    let req: ExtractRequest = serde_json::from_value(n["action"].clone()).unwrap();
    assert_eq!(req.content, ["catalog"]);
    m.extract("heat3d-new", req).await.unwrap();
    until("the catalogue and the look after it", || {
        let s = content_watch::state(&m);
        s["checking"] == false && !notices(&s, "heat3d-new").iter().any(|n| n["kind"] == "items")
    })
    .await;
    assert!(std::fs::read_to_string(levels.join("fakegame").join("catalog.json")).unwrap().contains("c4"));

    // The game runs (a program in its folder): the tool is not even started.
    let game_exe = dir.join("fake-game").join(format!("game{}", std::env::consts::EXE_SUFFIX));
    std::fs::copy(&program, &game_exe).unwrap();
    let mut game = std::process::Command::new(&game_exe).args(["sleep", "30"]).spawn().unwrap();
    std::fs::write(levels.join(".fake-install.txt"), "m1\nm2\nm3\nm4\n").unwrap();
    let file = levels.join(content_watch::STATUS_DIR).join("heat3d-new.json");
    let before = std::fs::metadata(&file).unwrap().modified().unwrap();
    let s = check(&m, Some("heat3d-new")).await;
    assert_eq!(tool(&s, "heat3d-new")["skipped"], "running", "{}", tool(&s, "heat3d-new"));
    assert_eq!(std::fs::metadata(&file).unwrap().modified().unwrap(), before, "the tool was not started");
    assert!(!levels.join("fakegame").join("m4.glb").exists());
    let _ = game.kill();
    let _ = game.wait();
    let _ = std::fs::remove_dir_all(&dir);
}

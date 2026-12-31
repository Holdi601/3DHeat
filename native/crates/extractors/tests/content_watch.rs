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
    let mut s = check(&m, Some("heat3d-new")).await;
    // The look after the extract may still have been under way, from before the new items: asked again.
    for _ in 0..20 {
        if notices(&s, "heat3d-new").iter().any(|n| n["kind"] == "items") {
            break;
        }
        s = check(&m, Some("heat3d-new")).await;
    }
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

fn notice<'a>(s: &'a Value, tool: &str, kind: &str) -> Option<&'a Value> {
    notices(s, tool).into_iter().find(|n| n["kind"] == kind)
}

/// Clicks a notice's button as the card does (`POST /extract/<tool>` with its action).
async fn click(m: &Arc<Manager>, n: &Value) {
    let req: ExtractRequest = serde_json::from_value(n["action"].clone()).unwrap();
    m.extract(n["tool"].as_str().unwrap(), req).await.unwrap();
}

/// The look after an extract is over: nothing runs, nothing is about to.
async fn settled(m: &Arc<Manager>, tool_id: &str) -> Value {
    until("the extract and the look after it", || {
        let s = content_watch::state(m);
        s["checking"] == false && tool(&s, tool_id)["extracting"] == false && tool(&s, tool_id)["checking"] == false
    })
    .await;
    content_watch::state(m)
}

/// 2026-12-23: the user pressed Update on every card. The app's older extractors made again what newer
/// ones had made (a downgrade), cards came back after the Update (what this version cannot read), a
/// card offered Update from a look before the game's update, and nothing showed how far an extract was.
#[tokio::test(flavor = "multi_thread")]
async fn updates_never_downgrade_put_away_the_same_wait_for_the_game_and_show_progress() {
    let program = fake::fake_exe();
    let dir = std::env::temp_dir().join(format!("heat3d-content-it2-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let releases: fake::Shared = Arc::new(Mutex::new(Default::default()));
    releases.lock().unwrap().by_repo.insert("Holdi601/Fake-heat3d-new".into(), fake::release("heat3d-new", "2.0.0", &program));
    let addr = fake::serve(releases.clone()).await;
    let m = manager(format!("http://{addr}"), &dir);
    let levels = dir.join("levels");
    let game = levels.join("fakegame");
    std::fs::create_dir_all(&game).unwrap();
    std::fs::create_dir_all(dir.join("fake-game")).unwrap();
    std::fs::write(levels.join(".fake-install.txt"), "m1\nm2\nm3\n").unwrap();
    std::fs::write(levels.join(".fake-items.txt"), "car:c1\ncar:unreadable1\ncar:unreadable2\n").unwrap();
    // m1 was made by a newer extractor than the one installed (3.0.0 > 2.0.0), m2 by an older one.
    std::fs::write(game.join("m1.glb"), b"glTF").unwrap();
    std::fs::write(game.join("m2.glb"), b"glTF").unwrap();
    let record = serde_json::json!({ "schema": 1, "extractor": "heat3d-new", "entries": {
        "m1": { "extractor_version": "3.0.0", "outputs": ["fakegame/m1.glb"] },
        "m2": { "extractor_version": "1.0.0", "outputs": ["fakegame/m2.glb"] } } });
    std::fs::write(game.join(content_watch::EXTRACT_RECORD), record.to_string()).unwrap();
    content_watch::set_auto_extract(&m, false).unwrap();
    m.install_now("heat3d-new").await.unwrap();

    // 1. Made by a newer extractor: told, never offered to be made again by the older one.
    let s = check(&m, None).await;
    let replace = notice(&s, "heat3d-new", "replace").expect("m2 is offered").clone();
    assert_eq!(replace["action"]["maps"], serde_json::json!(["m2"]), "{replace}");
    let newer = notice(&s, "heat3d-new", "newer").expect("m1 is told").clone();
    assert_eq!((newer["count"].as_u64(), newer["ids"].clone(), newer["action"].clone()), (Some(1), serde_json::json!(["m1"]), Value::Null));
    assert!(notice(&s, "heat3d-new", "maps").is_some() && notice(&s, "heat3d-new", "content").is_some());

    // 2. Progress while it extracts, a second Update waits its turn, Cancel stops both.
    let many: String = (1..=20).map(|i| format!("n{i}\n")).collect();
    std::fs::write(levels.join(".fake-install.txt"), format!("m1\nm2\nm3\n{many}")).unwrap();
    let s = check(&m, None).await;
    let maps = notice(&s, "heat3d-new", "maps").unwrap().clone();
    assert_eq!(maps["count"], 21);
    click(&m, &maps).await;
    until("the extract's progress", || tool(&content_watch::state(&m), "heat3d-new")["progress"]["total"] == 21).await;
    click(&m, &replace).await;
    let s = content_watch::state(&m);
    assert_eq!(tool(&s, "heat3d-new")["queued"], 1, "{}", tool(&s, "heat3d-new"));
    until("a map done", || tool(&content_watch::state(&m), "heat3d-new")["progress"]["done"].as_u64().unwrap_or(0) >= 1).await;
    assert!(m.cancel_extract("heat3d-new"));
    let s = settled(&m, "heat3d-new").await;
    assert_eq!(tool(&s, "heat3d-new")["queued"], 0);
    assert!(!game.join("n20.glb").exists(), "stopped before the end");
    let rec: Value = serde_json::from_slice(&std::fs::read(game.join(content_watch::EXTRACT_RECORD)).unwrap()).unwrap();
    assert_eq!(rec["entries"]["m2"]["extractor_version"], "1.0.0", "the Update that waited was cancelled too");
    assert_eq!(rec["entries"]["m1"]["extractor_version"], "3.0.0", "never made again by the older one");

    // An Update pressed while the regular look asks the tool waits for the look, then runs.
    std::fs::write(levels.join(".fake-slow.txt"), "20").unwrap();
    assert!(content_watch::check_now(&m, Some(vec!["heat3d-new".into()])));
    until("the look to ask the tool", || tool(&content_watch::state(&m), "heat3d-new")["checking"] == true).await;
    click(&m, &replace).await;
    assert_eq!(tool(&content_watch::state(&m), "heat3d-new")["queued"], 1);
    until("the Update that waited", || {
        let rec: Value = serde_json::from_slice(&std::fs::read(game.join(content_watch::EXTRACT_RECORD)).unwrap()).unwrap();
        rec["entries"]["m2"]["extractor_version"] == "2.0.0"
    })
    .await;
    std::fs::remove_file(levels.join(".fake-slow.txt")).unwrap();
    let s = settled(&m, "heat3d-new").await;

    // 3. The catalogue made, the items this version cannot read stay new: Update, and the same comes back.
    click(&m, notice(&s, "heat3d-new", "content").unwrap()).await;
    let s = settled(&m, "heat3d-new").await;
    let items = notice(&s, "heat3d-new", "items").expect("2 cars it cannot read").clone();
    assert_eq!((items["count"].as_u64(), items["replaces"].as_bool()), (Some(2), Some(true)), "{items}");
    click(&m, &items).await;
    let s = settled(&m, "heat3d-new").await;
    assert!(notice(&s, "heat3d-new", "items").is_none(), "the same set with the same tool and build is not offered again");
    let again = notice(&s, "heat3d-new", "again").expect("said once instead").clone();
    assert_eq!((again["count"].as_u64(), again["action"].clone()), (Some(2), Value::Null), "{again}");
    content_watch::dismiss(&m, again["key"].as_str().unwrap(), again["sig"].as_str().unwrap()).unwrap();
    assert!(notice(&content_watch::state(&m), "heat3d-new", "again").is_none());
    // The game changed (a new build): offered again.
    std::fs::write(levels.join(".fake-build.txt"), "2").unwrap();
    let s = check(&m, None).await;
    assert!(notice(&s, "heat3d-new", "items").is_some_and(|n| !n["action"].is_null()), "a new build: try again");

    // 4. Files whose version nothing tells (2026-12-30, the user's levels): a map there without a record,
    // which a naive tool calls new, and one whose file is years newer than its record. Neither is made
    // again, by the look itself or by a button.
    std::fs::write(levels.join(".fake-naive.txt"), "1").unwrap();
    std::fs::write(game.join("old1.glb"), b"made long ago").unwrap();
    std::fs::write(game.join("m5.glb"), b"made later by hand").unwrap();
    let mut rec: Value = serde_json::from_slice(&std::fs::read(game.join(content_watch::EXTRACT_RECORD)).unwrap()).unwrap();
    rec["entries"]["m5"] = serde_json::json!({ "extractor_version": "1.0.0", "extracted_at": "2020-01-01T00:00:00Z", "outputs": ["fakegame/m5.glb"] });
    std::fs::write(game.join(content_watch::EXTRACT_RECORD), rec.to_string()).unwrap();
    let install = std::fs::read_to_string(levels.join(".fake-install.txt")).unwrap();
    std::fs::write(levels.join(".fake-install.txt"), format!("{install}old1\nm5\n")).unwrap();
    content_watch::set_auto_extract(&m, true).unwrap();
    let s = check(&m, None).await;
    assert_eq!(std::fs::read(game.join("old1.glb")).unwrap(), b"made long ago", "the look did not make it again");
    assert_eq!(std::fs::read(game.join("m5.glb")).unwrap(), b"made later by hand");
    let unknown = notice(&s, "heat3d-new", "unknown").expect("told").clone();
    let ids: Vec<&str> = unknown["ids"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
    assert!(ids.contains(&"old1") && ids.contains(&"m5") && unknown["action"].is_null(), "{unknown}");
    for n in notices(&s, "heat3d-new") {
        let list = serde_json::to_string(&n["action"]).unwrap();
        assert!(!list.contains("old1") && !list.contains("\"m5\""), "offered: {n}");
    }
    std::fs::remove_file(levels.join(".fake-naive.txt")).unwrap();
    content_watch::set_auto_extract(&m, false).unwrap();

    // 5. The game runs: what the last look offered waits, no button.
    let game_exe = dir.join("fake-game").join(format!("game{}", std::env::consts::EXE_SUFFIX));
    std::fs::copy(&program, &game_exe).unwrap();
    // Linux: another test starting a program at this moment holds the fresh copy open for writing until it runs.
    let mut tries = 0;
    let mut running = loop {
        match std::process::Command::new(&game_exe).args(["sleep", "30"]).spawn() {
            Err(e) if e.kind() == std::io::ErrorKind::ExecutableFileBusy && tries < 100 => tries += 1,
            started => break started.unwrap(),
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    };
    let s = check(&m, None).await;
    assert_eq!(tool(&s, "heat3d-new")["skipped"], "running");
    assert!(notices(&s, "heat3d-new").iter().all(|n| n["action"].is_null()), "no Update while the game runs: {}", s["notices"]);
    let wait = notice(&s, "heat3d-new", "waiting").expect("says it waits").clone();
    assert_eq!(wait["waits"], "running");
    assert!(notice(&s, "heat3d-new", "newer").is_some(), "what only tells stays");
    let _ = running.kill();
    let _ = running.wait();
    let _ = std::fs::remove_dir_all(&dir);
}

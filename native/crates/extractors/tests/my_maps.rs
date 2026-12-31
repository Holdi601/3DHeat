//! Which maps come, and in what order: after a game is added and at the regular look only those of the user's own
//! matches; the map somebody waits for before all others, also in the middle of an extract of everything
//! (2026-12-31: a first War Thunder replay stood on no map while 158 were fetched in the order of the alphabet).

mod fake;

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use heat3d_extractors::content_watch;
use heat3d_extractors::index::Index;
use heat3d_extractors::maps::ExtractRequest;
use heat3d_extractors::{Config, Manager};

async fn until(what: &str, mut f: impl FnMut() -> bool) {
    for _ in 0..600 {
        if f() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("timed out waiting for {what}");
}

fn here(levels: &Path) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(levels.join("fakegame"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().to_string_lossy().strip_suffix(".glb").map(String::from))
        .collect();
    v.sort();
    v
}

/// A game of thirty maps, none fetched, its program ready to be added.
async fn thirty(name: &str) -> (std::path::PathBuf, std::path::PathBuf, Arc<Manager>) {
    let dir = std::env::temp_dir().join(format!("heat3d-my-maps-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let releases: fake::Shared = Arc::new(Mutex::new(Default::default()));
    releases.lock().unwrap().by_repo.insert("Holdi601/Fake-heat3d-new".into(), fake::release("heat3d-new", "2.0.0", &fake::fake_exe()));
    let levels = dir.join("levels");
    std::fs::create_dir_all(&levels).unwrap();
    // Where the plugin finds the game, and where the fake tool has it.
    std::fs::create_dir_all(dir.join("data/fake-game")).unwrap();
    std::fs::create_dir_all(dir.join("fake-game")).unwrap();
    let all: Vec<String> = (1..=30).map(|i| format!("m{i:02}")).collect();
    std::fs::write(levels.join(".fake-install.txt"), all.join("\n")).unwrap();
    let m = Arc::new(
        Manager::new(Config {
            data: dir.join("data"),
            levels: levels.clone(),
            index: Index::parse(&fake::index(&["heat3d-new"])).unwrap(),
            api: format!("http://{}", fake::serve(releases).await),
            platform: fake::PLATFORM.into(),
            cache_for: Duration::from_secs(3600),
            check_timeout: Duration::from_secs(60),
            status_timeout: Duration::from_secs(60),
            app: "1.0.0".into(),
        })
        .unwrap(),
    );
    m.set_manifests(vec![fake::plugin("fakegame", "Fake game", "heat3d-new", "{data}/fake-game")]);
    (dir, levels, m)
}

#[tokio::test(flavor = "multi_thread")]
async fn the_maps_of_the_users_matches_come_first_and_all_only_when_asked_for() {
    let (dir, levels, m) = thirty("first").await;
    let played = Arc::new(Mutex::new(vec![("fake-game".to_string(), "M_28".to_string()), ("another".to_string(), "m02".to_string())]));
    m.set_played(Arc::new({
        let played = played.clone();
        move || played.lock().unwrap().clone()
    }));

    // Added with "the maps of my matches": the one with a replay, not the thirty.
    m.install_plugin("fakegame", None, true).unwrap();
    until("the game added", || matches!(m.plugins_state()["plugins"][0]["setup"]["phase"].as_str(), Some("done" | "failed"))).await;
    assert_eq!(m.plugins_state()["plugins"][0]["setup"]["error"], serde_json::Value::Null);
    assert_eq!(here(&levels), ["m28"]);

    // The regular look: another match since, and its map.
    played.lock().unwrap().push(("fakegame".into(), "m17".into()));
    until("the look", || !m.plugins_state()["plugins"][0]["maps"]["extract"]["running"].as_bool().unwrap_or(false)).await;
    while !content_watch::look_as_scheduled(&m, "heat3d-new").await {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert_eq!(here(&levels), ["m17", "m28"], "{}", content_watch::state(&m));
    assert!(m.settings().all_maps.is_empty());

    // All of them asked for, and then a match opened on the last: that one next, the others after it.
    until("the tool free", || content_watch::state(&m)["checking"] == false).await;
    m.extract("heat3d-new", ExtractRequest { new: true, ..Default::default() }).await.unwrap();
    m.extract("heat3d-new", ExtractRequest { game: Some("fakegame".into()), maps: vec!["m30".into()], first: true, ..Default::default() }).await.unwrap();
    until("the map waited for", || here(&levels).contains(&"m30".to_string())).await;
    assert!(here(&levels).len() < 25, "it came after the others: {:?}", here(&levels));
    until("the others", || here(&levels).len() == 30).await;
    until("the end of it", || !m.plugins_state()["plugins"][0]["maps"]["extract"]["running"].as_bool().unwrap_or(true)).await;
    assert_eq!(m.plugins_state()["plugins"][0]["maps"]["extract"]["error"], serde_json::Value::Null);
    assert!(m.settings().all_maps.contains("heat3d-new"), "what an update brings later comes by itself");
    let _ = std::fs::remove_dir_all(&dir);
}

/// "Get all maps" stopped, and the regular look fetched the other gigabytes all the same; and Stop at the map of the
/// match ended "Get all maps" with it (2026-12-31).
#[tokio::test(flavor = "multi_thread")]
async fn stopped_is_stopped_and_only_what_was_stopped() {
    let (dir, levels, m) = thirty("stop").await;
    m.install_plugin("fakegame", None, false).unwrap();
    until("the game added", || matches!(m.plugins_state()["plugins"][0]["setup"]["phase"].as_str(), Some("done" | "failed"))).await;
    let running = || m.plugins_state()["plugins"][0]["maps"]["extract"]["running"].as_bool().unwrap_or(false);

    m.extract("heat3d-new", ExtractRequest { new: true, ..Default::default() }).await.unwrap();
    until("the first maps", || here(&levels).len() > 1).await;
    m.cancel_extract("heat3d-new");
    until("the stop", || !running()).await;
    assert!(m.settings().all_maps.is_empty());
    let had = here(&levels).len();
    while !content_watch::look_as_scheduled(&m, "heat3d-new").await {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    // (The one cut off in the middle may be made again.)
    assert!(here(&levels).len() <= had + 1, "{had}, then {:?}", here(&levels));
    until("the tool free", || content_watch::state(&m)["checking"] == false).await;

    m.extract("heat3d-new", ExtractRequest { new: true, ..Default::default() }).await.unwrap();
    m.extract("heat3d-new", ExtractRequest { game: Some("fakegame".into()), maps: vec!["m30".into()], first: true, ..Default::default() }).await.unwrap();
    m.cancel_first("heat3d-new");
    until("the others", || here(&levels).len() >= 29).await;
    assert!(m.settings().all_maps.contains("heat3d-new"));
    m.cancel_extract("heat3d-new");
    until("the end", || !running()).await;
    let _ = std::fs::remove_dir_all(&dir);
}

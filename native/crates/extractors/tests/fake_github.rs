//! The manager end to end against a stand-in GitHub on 127.0.0.1: install,
//! check, start, update, remove a fake extractor; and the downloads it must
//! refuse (a checksum or digest that does not match, a redirect away, no
//! release published).

mod fake;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use heat3d_extractors::index::Index;
use heat3d_extractors::{Config, Manager};

fn manager(api: String, dir: &Path) -> Arc<Manager> {
    let ids = ["heat3d-a", "heat3d-b", "heat3d-c", "heat3d-d", "heat3d-e", "heat3d-watcher"];
    Arc::new(
        Manager::new(Config {
            data: dir.join("data"),
            levels: dir.join("levels"),
            index: Index::parse(&fake::index(&ids)).unwrap(),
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
    // A minute: a loaded machine (CI) starts the fake extractor slowly.
    for _ in 0..600 {
        if f() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("timed out waiting for {what}");
}

fn exe_at(dir: &Path, id: &str, v: &str) -> PathBuf {
    dir.join("data").join("extractors").join(id).join(v).join(id).join(format!("{id}{}", std::env::consts::EXE_SUFFIX))
}

#[tokio::test(flavor = "multi_thread")]
async fn install_check_run_update_remove() {
    let program = fake::fake_exe();
    let dir = std::env::temp_dir().join(format!("heat3d-extractors-it-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let releases: fake::Shared = Arc::new(Mutex::new(Default::default()));
    {
        let mut r = releases.lock().unwrap();
        r.by_repo.insert("Holdi601/Fake-heat3d-a".into(), fake::release("heat3d-a", "1.0.0", &program));
        // b: SHA256SUMS names another hash.
        let mut b = fake::release("heat3d-b", "1.0.0", &program);
        b.files[1].1 = format!("{}  {}\n", "0".repeat(64), b.files[0].0).into_bytes();
        b.digests.clear();
        r.by_repo.insert("Holdi601/Fake-heat3d-b".into(), b);
        // c: the API's digest disagrees.
        let mut c = fake::release("heat3d-c", "1.0.0", &program);
        let name = c.files[0].0.clone();
        c.digests.insert(name, format!("sha256:{}", "1".repeat(64)));
        r.by_repo.insert("Holdi601/Fake-heat3d-c".into(), c);
        // d: the archive's address redirects to another host.
        let mut d = fake::release("heat3d-d", "1.0.0", &program);
        d.redirect_away.push(d.files[0].0.clone());
        r.by_repo.insert("Holdi601/Fake-heat3d-d".into(), d);
        // e: nothing published.
    }
    let addr = fake::serve(releases.clone()).await;
    let m = manager(format!("http://{addr}"), &dir);

    // Nothing installed; the latest release is looked up once and kept.
    assert_eq!(m.installed("heat3d-a"), None);
    assert_eq!(m.latest("heat3d-a", false).await.unwrap().version, "1.0.0");
    assert_eq!(m.latest("heat3d-a", false).await.unwrap().version, "1.0.0");
    assert_eq!(releases.lock().unwrap().api_calls, 1, "cached");

    // Install: verified, unpacked into <data>/extractors/<id>/<version>, `current` switched.
    m.install_now("heat3d-a").await.unwrap();
    assert_eq!(m.installed("heat3d-a").as_deref(), Some("1.0.0"));
    assert!(exe_at(&dir, "heat3d-a", "1.0.0").is_file());
    let root = dir.join("data").join("extractors").join("heat3d-a");
    let mut left: Vec<String> = std::fs::read_dir(&root).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
    left.sort();
    assert_eq!(left, ["1.0.0", "current"], "no download or staging left behind");

    // Its requirements, from `--check --json`, with the panel's environment.
    let c = m.check("heat3d-a").await;
    assert_eq!(c.error, None);
    assert_eq!(c.version.as_deref(), Some("1.0.0"));
    assert_eq!(c.levels.as_deref(), Some(dir.join("levels").to_string_lossy().as_ref()));
    assert!(c.checks.iter().any(|l| l.id == "managed" && l.ok));
    assert!(c.checks.iter().any(|l| l.id == "game" && !l.ok));

    // Started as a program of its own, told it is managed and where the levels go.
    m.run("heat3d-a").unwrap();
    let ran = dir.join("levels").join("ran-heat3d-a.txt");
    until("the fake extractor to start", || ran.is_file()).await;
    assert_eq!(std::fs::read_to_string(&ran).unwrap(), "1.0.0 managed=true");
    assert_eq!(m.state()["extractors"][0]["running"], true);
    assert!(m.remove("heat3d-a").is_err(), "not removed while open");
    assert!(m.install("heat3d-a", None).is_err(), "not updated while open");
    until("the fake extractor to close", || m.state()["extractors"][0]["running"] == false).await;

    // New maps: the status finds them, an extract takes them map by map, the counts follow.
    let levels = dir.join("levels");
    std::fs::write(levels.join(".fake-install.txt"), "m1\nm2\nbroken\n").unwrap();
    let s = m.map_status("heat3d-a", false).await;
    assert_eq!(s.error, None);
    assert_eq!(s.games[0].counts.new, 3);
    assert_eq!(m.state()["extractors"][0]["status"]["games"][0]["counts"]["new"], 3, "the status is in the state");
    use heat3d_extractors::maps::ExtractRequest;
    assert!(m.extract("heat3d-a", ExtractRequest::default()).await.is_err(), "nothing chosen");
    assert!(m.extract("heat3d-a", ExtractRequest { maps: vec!["nope".into()], ..Default::default() }).await.is_err(), "not a listed map");
    m.extract("heat3d-a", ExtractRequest { new: true, ..Default::default() }).await.unwrap();
    assert!(m.remove("heat3d-a").is_err(), "not removed while extracting");
    until("the extract", || m.state()["extractors"][0]["extract"]["running"] == false).await;
    let x = &m.state()["extractors"][0]["extract"];
    assert_eq!((x["total"].as_u64(), x["ok"].as_u64(), x["failed"].as_u64()), (Some(3), Some(2), Some(1)), "{x}");
    assert_eq!(x["maps"][2]["detail"], "unreadable");
    until("the status after the extract", || m.state()["extractors"][0]["status"]["games"][0]["counts"]["current"] == 2).await;
    assert!(levels.join("fakegame").join("m1.glb").is_file());
    // Behind the programs in use: a map fetch at the usual priority held up the replay being converted beside it.
    #[cfg(windows)]
    assert_eq!(std::fs::read_to_string(levels.join(".fake-priority.txt")).unwrap(), 0x4000.to_string());
    // A map added to the install: the kept status says nothing new until a fresh refresh.
    std::fs::write(levels.join(".fake-install.txt"), "m1\nm2\nbroken\nm3\n").unwrap();
    assert_eq!(m.map_status("heat3d-a", false).await.games[0].counts.new, 1, "kept");
    m.refresh(true).await;
    assert!(m.state()["extractors"][0]["status"].is_null(), "forgotten by a fresh refresh");
    assert_eq!(m.map_status("heat3d-a", false).await.games[0].counts.new, 2);
    m.extract("heat3d-a", ExtractRequest { game: Some("fakegame".into()), maps: vec!["m3".into()], ..Default::default() }).await.unwrap();
    until("the single map's extract", || m.state()["extractors"][0]["extract"]["running"] == false).await;
    let x = m.state()["extractors"][0]["extract"].clone();
    assert_eq!((x["total"].as_u64(), x["ok"].as_u64()), (Some(1), Some(1)), "{x}");
    until("the single map", || m.state()["extractors"][0]["status"]["games"][0]["counts"]["current"] == 3).await;

    // A new release: found past the cache; never installed without asking.
    releases.lock().unwrap().by_repo.insert("Holdi601/Fake-heat3d-a".into(), fake::release("heat3d-a", "1.1.0", &program));
    assert_eq!(m.latest("heat3d-a", true).await.unwrap().version, "1.1.0");
    let st = m.state();
    assert_eq!(st["extractors"][0]["latest"], "1.1.0");
    assert_eq!(st["extractors"][0]["notes"], "Release notes of v1.1.0.");
    assert_eq!(st["settings"]["autoUpdate"], false, "off by default");
    assert!(m.updates(None).await.is_empty(), "no update without asking");
    assert!(m.refresh(false).await.is_empty(), "nor by a refresh");
    assert!(m.updates(Some(vec![("heat3d-a".into(), "1.0.5".into())])).await.is_empty(), "not a version that is not the latest");
    // Skipped, a version is not installed automatically either.
    m.skip("heat3d-a", "1.1.0").unwrap();
    m.set_auto_update(true).unwrap();
    assert_eq!(m.state()["extractors"][0]["skipped"], true);
    assert!(m.refresh(false).await.is_empty(), "skipped");
    let kept = std::fs::read_to_string(dir.join("data").join("extractors").join("manager.json")).unwrap();
    assert!(kept.contains("\"autoUpdate\": true") && kept.contains("1.1.0"), "{kept}");
    m.unskip("heat3d-a").unwrap();
    // With "Update automatically" on, a refresh updates; the old version is deleted.
    assert_eq!(m.refresh(false).await, ["heat3d-a"]);
    until("the update", || m.state()["extractors"][0]["job"].is_null()).await;
    assert_eq!(m.installed("heat3d-a").as_deref(), Some("1.1.0"));
    // A file of it still in use for a moment (Windows): cleaned with a later state.
    until("the old version to go", || !m.state().is_null() && !root.join("1.0.0").exists()).await;
    assert!(m.state()["extractors"][0]["check"]["checks"].is_array(), "checked after installing");
    assert!(m.refresh(false).await.is_empty(), "nothing newer");
    m.set_auto_update(false).unwrap();
    // The confirmed one: exactly the version shown.
    releases.lock().unwrap().by_repo.insert("Holdi601/Fake-heat3d-a".into(), fake::release("heat3d-a", "1.2.0", &program));
    m.latest("heat3d-a", true).await.unwrap();
    assert_eq!(m.updates(Some(vec![("heat3d-a".into(), "1.2.0".into())])).await, ["heat3d-a"]);
    until("the confirmed update", || m.state()["extractors"][0]["job"].is_null()).await;
    assert_eq!(m.installed("heat3d-a").as_deref(), Some("1.2.0"));

    // Removed: its folder is gone.
    m.remove("heat3d-a").unwrap();
    assert!(!root.exists());
    assert_eq!(m.installed("heat3d-a"), None);

    // Refused downloads leave nothing behind.
    let e = m.install_now("heat3d-b").await.unwrap_err();
    assert!(e.contains("checksum"), "{e}");
    let e = m.install_now("heat3d-c").await.unwrap_err();
    assert!(e.contains("digest"), "{e}");
    let e = m.install_now("heat3d-d").await.unwrap_err();
    assert!(e.contains("GitHub could not be reached"), "{e}");
    let e = m.install_now("heat3d-e").await.unwrap_err();
    assert!(e.contains("no release"), "{e}");
    for id in ["heat3d-b", "heat3d-c", "heat3d-d", "heat3d-e"] {
        assert_eq!(m.installed(id), None);
        let r = dir.join("data").join("extractors").join(id);
        assert!(!r.exists() || std::fs::read_dir(&r).unwrap().next().is_none(), "{id} left files");
    }
    // Background installs report their failure.
    m.install("heat3d-b", None).unwrap();
    until("the failed install", || m.state()["extractors"][1]["job"]["phase"] == "failed").await;
    assert!(m.state()["extractors"][1]["job"]["error"].as_str().unwrap().contains("checksum"));
    let _ = std::fs::remove_dir_all(&dir);
}

/// The Library converts with an installed extractor's program: an update beside it leaves the version that runs whole
/// (its parts are read as it goes) and takes it away once it is through.
#[tokio::test(flavor = "multi_thread")]
async fn an_update_leaves_a_version_that_still_converts_alone() {
    let program = fake::fake_exe();
    let dir = std::env::temp_dir().join(format!("heat3d-extractors-inuse-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let releases: fake::Shared = Arc::new(Mutex::new(Default::default()));
    releases.lock().unwrap().by_repo.insert("Holdi601/Fake-heat3d-a".into(), fake::release("heat3d-a", "1.0.0", &program));
    let addr = fake::serve(releases.clone()).await;
    let m = manager(format!("http://{addr}"), &dir);
    m.install_now("heat3d-a").await.unwrap();
    let old = exe_at(&dir, "heat3d-a", "1.0.0");
    let part = old.with_file_name("a-part.dat");
    std::fs::write(&part, "read later").unwrap();
    let mut works = std::process::Command::new(&old).args(["sleep", "60"]).spawn().unwrap();

    releases.lock().unwrap().by_repo.insert("Holdi601/Fake-heat3d-a".into(), fake::release("heat3d-a", "1.1.0", &program));
    m.latest("heat3d-a", true).await.unwrap();
    m.install_now("heat3d-a").await.unwrap();
    assert_eq!(m.installed("heat3d-a").as_deref(), Some("1.1.0"));
    assert!(part.is_file(), "the running version keeps its parts");
    assert!(m.state()["extractors"][0]["installed"] == "1.1.0" && part.is_file());
    assert!(m.remove("heat3d-a").is_err() && part.is_file(), "nor is it deleted while it converts");

    works.kill().unwrap();
    works.wait().unwrap();
    until("the old version to go", || !m.state().is_null() && !old.parent().unwrap().parent().unwrap().exists()).await;
    m.remove("heat3d-a").unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}

/// A release that asks for a newer 3DHeat stays away from this one (version 1.0.0): the newest that
/// works here is offered and installed, and the state says what waits for which 3DHeat.
#[tokio::test(flavor = "multi_thread")]
async fn a_release_for_a_newer_3dheat_is_held_back() {
    let program = fake::fake_exe();
    let dir = std::env::temp_dir().join(format!("heat3d-extractors-needs-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let releases: fake::Shared = Arc::new(Mutex::new(Default::default()));
    let needing = |id: &str, v: &str, app: &str| fake::Release { needs_app: Some(app.into()), prerelease: true, ..fake::release(id, v, &program) };
    {
        let mut r = releases.lock().unwrap();
        // a: 1.1.0 for everyone; 1.2.0 asks for a newer 3DHeat; 9.0.0 is a trial version.
        r.by_repo.insert("Holdi601/Fake-heat3d-a".into(), needing("heat3d-a", "1.2.0", "1.1.0"));
        let trial = fake::Release { prerelease: true, ..fake::release("heat3d-a", "9.0.0", &program) };
        r.more.insert("Holdi601/Fake-heat3d-a".into(), vec![trial, fake::release("heat3d-a", "1.1.0", &program), fake::release("heat3d-a", "1.0.0", &program)]);
        // b: the only release asks for a newer 3DHeat.
        r.by_repo.insert("Holdi601/Fake-heat3d-b".into(), needing("heat3d-b", "2.0.0", "1.0.1"));
        // c: asks for this very version, which is enough.
        r.by_repo.insert("Holdi601/Fake-heat3d-c".into(), needing("heat3d-c", "3.0.0", "1.0.0"));
        // d: the notes forgot it, its manifest did not.
        let manifest = serde_json::to_string(&heat3d_plugins::Manifest { app: Some("1.0.1".into()), ..fake::plugin("d", "Game D", "heat3d-d", "{data}/d") }).unwrap();
        r.by_repo.insert("Holdi601/Fake-heat3d-d".into(), fake::release_of("heat3d-d", "1.0.0", fake::archive_with("heat3d-d", &program, Some(&manifest))));
    }
    let addr = fake::serve(releases.clone()).await;
    let m = manager(format!("http://{addr}"), &dir);
    m.set_manifests(vec![fake::plugin("a", "Game A", "heat3d-a", "{data}/a"), fake::plugin("b", "Game B", "heat3d-b", "{data}/b")]);

    m.refresh(true).await;
    let st = m.state();
    assert_eq!(st["extractors"][0]["latest"], "1.1.0");
    assert_eq!(st["extractors"][0]["held"], serde_json::json!({ "version": "1.2.0", "app": "1.1.0" }));
    assert_eq!(m.plugins_state()["plugins"][0]["programs"][0]["held"]["app"], "1.1.0");
    assert_eq!(st["extractors"][2]["latest"], "3.0.0");
    assert!(st["extractors"][2]["held"].is_null());
    m.install_now("heat3d-a").await.unwrap();
    assert_eq!(m.installed("heat3d-a").as_deref(), Some("1.1.0"));
    m.set_auto_update(true).unwrap();
    assert!(m.refresh(true).await.is_empty(), "never updated to it by itself");
    assert!(m.updates(Some(vec![("heat3d-a".into(), "1.2.0".into())])).await.is_empty(), "nor when asked for it");

    let e = m.install_now("heat3d-b").await.unwrap_err();
    assert!(e.contains("2.0.0 needs 3DHeat 1.0.1 or newer"), "{e}");
    let e = m.install_now("heat3d-d").await.unwrap_err();
    assert!(e.contains("1.0.0 needs 3DHeat 1.0.1 or newer"), "{e}");
    for id in ["heat3d-b", "heat3d-d"] {
        assert_eq!(m.installed(id), None);
        let r = dir.join("data").join("extractors").join(id);
        assert!(!r.exists() || std::fs::read_dir(&r).unwrap().next().is_none(), "{id} left files");
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// A whole plugin: the welcome's one click installs its program, extracts its new maps, says
/// the game is on this computer; Remove takes it away again; the welcome is answered once.
#[tokio::test(flavor = "multi_thread")]
async fn a_plugin_installed_and_extracted_in_one_click() {
    let program = fake::fake_exe();
    let dir = std::env::temp_dir().join(format!("heat3d-extractors-plugin-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let releases: fake::Shared = Arc::new(Mutex::new(Default::default()));
    releases.lock().unwrap().by_repo.insert("Holdi601/Fake-heat3d-a".into(), fake::release("heat3d-a", "1.0.0", &program));
    let gh = fake::serve(releases.clone()).await;
    let m = manager(format!("http://{gh}"), &dir);
    std::fs::create_dir_all(dir.join("data").join("game-a")).unwrap();
    std::fs::create_dir_all(dir.join("levels")).unwrap();
    std::fs::write(dir.join("levels").join(".fake-install.txt"), "m1\nm2\n").unwrap();
    std::fs::write(dir.join("levels").join(".fake-items.txt"), "car:c1\ncar:c2\n").unwrap();
    m.set_manifests(vec![fake::plugin("a", "Game A", "heat3d-a", "{data}/game-a"), fake::plugin("b", "Game B", "heat3d-b", "{data}/nowhere")]);

    let s = m.plugins_state();
    assert_eq!(s["settings"]["welcomed"], false);
    let a = &s["plugins"][0];
    assert_eq!((a["id"].as_str(), a["installed"].as_bool()), (Some("a"), Some(false)), "the game found comes first");
    assert!(a["detected"].as_str().is_some_and(|d| d.ends_with("game-a")));
    assert!(s["plugins"][1]["detected"].is_null());

    let _ = m.latest("heat3d-a", false).await;
    assert_eq!(m.install_plugin("a", None, true).unwrap(), ["heat3d-a"]);
    until("the plugin set up", || m.plugins_state()["plugins"][0]["setup"]["phase"] == "done").await;
    let s = m.plugins_state();
    let a = &s["plugins"][0];
    assert_eq!(a["installed"], true);
    assert_eq!(a["version"], "1.0.0");
    assert!(exe_at(&dir, "heat3d-a", "1.0.0").is_file());
    // Both maps were extracted after the install (the fake writes them into the levels folder).
    assert_eq!(a["maps"]["extract"]["ok"], 2, "{a}");
    assert_eq!(a["maps"]["counts"]["new"], 0);
    // The catalogue: the program's status lists it (the Games page's button), not extracted with the maps.
    let cat = &a["catalogue"];
    assert_eq!((cat["program"].as_str(), cat["known"].as_bool()), (Some("heat3d-a"), Some(true)), "{a}");
    assert_eq!((cat["entries"][0]["id"].as_str(), cat["entries"][0]["state"].as_str()), (Some("catalog"), Some("new")), "{cat}");
    assert!(a["models"].is_null(), "no models capability");
    use heat3d_extractors::maps::ExtractRequest;
    // The setup's own extract and the status after it may still be finishing: asked again until it starts.
    let mut tries = 0;
    while let Err(e) = m.extract("heat3d-a", ExtractRequest { content: vec!["catalog".into()], ..Default::default() }).await {
        tries += 1;
        assert!(tries < 300, "the catalogue extract never started: {e}");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    until("the catalogue extracted", || {
        let s = m.plugins_state();
        let x = &s["plugins"][0]["catalogue"]["extract"];
        // The setup's own extract may be the one that ended: the catalogue's waited for it.
        x["finished"] == true && x["running"] == false && dir.join("levels").join("fakegame").join("catalog.json").is_file()
    })
    .await;

    m.set_welcomed(true).unwrap();
    assert_eq!(m.plugins_state()["settings"]["welcomed"], true);

    // The look after the extract may still hold the program a moment: removed once it is free.
    let mut tries = 0;
    let removed = loop {
        match m.remove_plugin("a") {
            Ok(r) => break r,
            Err(e) => {
                tries += 1;
                assert!(tries < 300, "never removed: {e}");
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        }
    };
    assert_eq!(removed, ["heat3d-a"]);
    assert_eq!(m.plugins_state()["plugins"][0]["installed"], false);
    assert!(m.install_plugin("nope", None, false).is_err());
    let _ = std::fs::remove_dir_all(&dir);
}

/// "Add a game folder...": only a folder the game's own extractor finds the game in is used, and
/// it is taken back when it goes away or is forgotten.
#[tokio::test(flavor = "multi_thread")]
async fn a_game_folder_is_used_once_its_extractor_finds_the_game_there() {
    let program = fake::fake_exe();
    let dir = std::env::temp_dir().join(format!("heat3d-extractors-folder-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let releases: fake::Shared = Arc::new(Mutex::new(Default::default()));
    releases.lock().unwrap().by_repo.insert("Holdi601/Fake-heat3d-a".into(), fake::release("heat3d-a", "1.0.0", &program));
    let addr = fake::serve(releases.clone()).await;
    let m = manager(format!("http://{addr}"), &dir);
    m.set_tool_settings(dir.join("settings"));
    let mut a = fake::plugin("a", "Game A", "heat3d-a", "{data}/nowhere");
    a.detect.processes = vec!["GameA.exe".into()];
    let mut b = fake::plugin("b", "Game B", "heat3d-b", "{data}/nowhere");
    b.detect.processes = vec!["GameB.exe".into()];
    m.set_manifests(vec![a, b]);
    let set = dir.join("settings").join("heat3d-a.json");
    let chosen = || std::fs::read_to_string(&set).ok().and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok()).map(|v| v["games"]["fakegame"].clone());

    // The program is there, the game's files are not (a leftover of an old install).
    let (left, good) = (dir.join("old").join("a"), dir.join("odd place").join("my games").join("a"));
    for d in [&left, &good] {
        std::fs::create_dir_all(d.join("bin")).unwrap();
        std::fs::write(d.join("bin").join("GameA.exe"), b"").unwrap();
    }
    std::fs::write(good.join("game.dat"), b"").unwrap();
    std::fs::create_dir_all(dir.join("empty")).unwrap();
    let s = |p: &Path| p.to_string_lossy().into_owned();

    let code = |r: Result<Vec<serde_json::Value>, heat3d_extractors::folders::Refused>| r.unwrap_err().code();
    assert_eq!(code(m.add_game_folder("nowhere/at/all", None).await), "noFolder");
    assert_eq!(code(m.add_game_folder(&s(&dir.join("empty")), None).await), "noGame");
    assert_eq!(code(m.add_game_folder(&s(&good), Some("b")).await), "otherGame");

    // Before its extractor is installed the program has to do; the extractor is asked once it is.
    let r = m.add_game_folder(&s(&good), None).await.unwrap();
    assert_eq!((r[0]["plugin"].as_str(), r[0]["checked"].as_bool()), (Some("a"), Some(false)));
    assert_eq!(m.plugins_state()["plugins"][0]["detected"], s(&good));
    assert_eq!(chosen(), None);
    m.install_plugin("a", None, false).unwrap();
    until("the plugin set up", || m.plugins_state()["plugins"][0]["setup"]["phase"] == "done").await;
    assert_eq!(chosen(), Some(s(&good).into()), "its extractor was shown the folder");
    assert!(m.check("heat3d-a").await.checks.iter().any(|c| c.id == "game:fakegame" && c.ok));

    // Installed: a folder it finds no game in is refused, and the one before stays.
    assert_eq!(code(m.add_game_folder(&s(&left), Some("a")).await), "notInstall");
    assert_eq!(chosen(), Some(s(&good).into()));
    assert_eq!(m.plugins_state()["plugins"][0]["givenFolders"], serde_json::json!([s(&good)]));
    // Pointed at the folder above it: the game's own folder is what is kept.
    let above = dir.join("odd place").join("my games");
    assert_eq!(m.add_game_folder(&s(&above), None).await.unwrap()[0]["path"], s(&good));

    // The folder goes away (an unplugged drive): the usual places again; and back once it is there.
    let away = dir.join("away");
    std::fs::rename(dir.join("odd place"), &away).unwrap();
    m.check("heat3d-a").await;
    assert_eq!(chosen(), Some(serde_json::Value::Null));
    std::fs::rename(&away, dir.join("odd place")).unwrap();
    m.check("heat3d-a").await;
    assert_eq!(chosen(), Some(s(&good).into()));

    m.forget_game_folders("a").unwrap();
    assert_eq!(chosen(), Some(serde_json::Value::Null));
    assert!(m.plugins_state()["plugins"][0]["detected"].is_null());
    let _ = std::fs::remove_dir_all(&dir);
}

/// "Update automatically" without a panel open (2026-12-30: the user's extractors stayed on their
/// versions of ten days before, as only opening the Extractors panel looked for updates).
#[tokio::test(flavor = "multi_thread")]
async fn the_regular_look_updates_without_a_panel() {
    use heat3d_extractors::content_watch::{keep_still, Procs, Quiet};
    use heat3d_extractors::update_watch::{look, Look};
    let program = fake::fake_exe();
    let dir = std::env::temp_dir().join(format!("heat3d-extractors-regular-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let releases: fake::Shared = Arc::new(Mutex::new(Default::default()));
    let publish = |id: &str, r: fake::Release| {
        releases.lock().unwrap().by_repo.insert(format!("Holdi601/Fake-{id}"), r);
    };
    for id in ["heat3d-a", "heat3d-b", "heat3d-c", "heat3d-watcher"] {
        publish(id, fake::release(id, "1.0.0", &program));
    }
    let addr = fake::serve(releases.clone()).await;
    let start = || {
        let m = manager(format!("http://{addr}"), &dir);
        let game = |p: &str, name: &str| {
            let mut g = fake::plugin(p, name, &format!("heat3d-{p}"), &format!("{{data}}/game-{p}"));
            g.detect.processes = vec![format!("Game{p}.exe")];
            g
        };
        m.set_manifests(vec![game("a", "Game A"), game("b", "Game B")]);
        m
    };
    let m = start();
    for id in ["heat3d-a", "heat3d-b", "heat3d-c", "heat3d-watcher"] {
        m.install_now(id).await.unwrap();
    }
    let idle: fn() -> Procs = Procs::default;
    let calls = || releases.lock().unwrap().api_calls;
    // a: a pre-release that says which 3DHeat it needs, as the extractors' real ones; b: for a newer 3DHeat only.
    publish("heat3d-a", fake::Release { needs_app: Some("1.0.0".into()), prerelease: true, ..fake::release("heat3d-a", "1.1.0", &program) });
    publish("heat3d-b", fake::Release { needs_app: Some("1.0.1".into()), prerelease: true, ..fake::release("heat3d-b", "2.0.0", &program) });
    publish("heat3d-c", fake::release("heat3d-c", "1.1.0", &program));
    publish("heat3d-watcher", fake::release("heat3d-watcher", "1.1.0", &program));
    let m = start(); // the next day's app: no lookup kept

    // Off (the default): GitHub is not even asked.
    let before = calls();
    assert_eq!(look(&m, idle).await, Look::Off);
    assert_eq!(calls(), before);
    m.set_auto_update(true).unwrap();
    m.skip("heat3d-c", "1.1.0").unwrap();

    // Not while a match plays, a game runs (by its name, or from its folder) or an extractor is open.
    keep_still(&m, Some(Quiet::Playing));
    assert_eq!(look(&m, idle).await, Look::Waits("playing", vec![]));
    keep_still(&m, None);
    let named: fn() -> Procs = || Procs { exes: vec![], names: vec!["gamea.exe".into()] };
    assert_eq!(look(&m, named).await, Look::Waits("game", vec![]));
    std::fs::create_dir_all(dir.join("data").join("game-b")).unwrap();
    let from_folder: fn() -> Procs = || {
        let d = std::env::temp_dir().join(format!("heat3d-extractors-regular-{}", std::process::id()));
        Procs { exes: vec![d.join("data").join("game-b").join("bin").join("x.exe")], names: vec!["x.exe".into()] }
    };
    assert_eq!(look(&m, from_folder).await, Look::Waits("game", vec![]));
    let open: fn() -> Procs = || {
        let d = std::env::temp_dir().join(format!("heat3d-extractors-regular-{}", std::process::id()));
        Procs { exes: vec![d.join("data").join("extractors").join("heat3d-z").join("1.0.0").join("z.exe")], names: vec!["z.exe".into()] }
    };
    assert_eq!(look(&m, open).await, Look::Waits("extract", vec![]));
    assert_eq!(calls(), before, "nothing asked while something is in the way");

    // Then: a is updated; b waits for a newer 3DHeat, c was skipped, the recorder is open.
    let recording: fn() -> Procs = || {
        let d = std::env::temp_dir().join(format!("heat3d-extractors-regular-{}", std::process::id()));
        Procs { exes: vec![d.join("data").join("extractors").join("heat3d-watcher").join("1.0.0").join("w.exe")], names: vec!["w.exe".into()] }
    };
    assert_eq!(look(&m, recording).await, Look::Done(vec!["heat3d-a".into()]));
    assert_eq!(m.installed("heat3d-a").as_deref(), Some("1.1.0"));
    assert_eq!(m.installed("heat3d-b").as_deref(), Some("1.0.0"));
    assert_eq!(m.installed("heat3d-c").as_deref(), Some("1.0.0"));
    assert!(m.state()["extractors"][0]["job"].is_null());
    assert!(dir.join("data").join("extractors").join("update-check.json").is_file(), "when it looked is kept");
    assert_eq!(look(&m, idle).await, Look::Done(vec!["heat3d-watcher".into()]), "closed: its turn");
    assert_eq!(look(&m, idle).await, Look::Done(vec![]), "nothing newer");
    assert!(heat3d_extractors::content_watch::look_as_scheduled(&m, "heat3d-none").await, "the look for new content is free again");
    let _ = std::fs::remove_dir_all(&dir);

    // GitHub out of reach: tried again sooner than the next day.
    let off = dir.with_extension("off");
    let m = manager("http://127.0.0.1:9".into(), &off);
    m.set_auto_update(true).unwrap();
    assert_eq!(look(&m, idle).await, Look::Done(vec![]), "nothing installed, nothing to ask");
    let exe = exe_at(&off, "heat3d-a", "1.0.0");
    std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
    std::fs::write(&exe, b"x").unwrap();
    std::fs::write(off.join("data").join("extractors").join("heat3d-a").join("current"), "1.0.0").unwrap();
    assert_eq!(look(&m, idle).await, Look::Failed);
    assert_eq!(m.installed("heat3d-a").as_deref(), Some("1.0.0"));
    let _ = std::fs::remove_dir_all(&off);
}

//! "Where should your library be?": what is there, whether a folder will do, choosing it, and moving the old folders.

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use heat3d_library::{api, testkit, Library};
use serde_json::{json, Value};

fn call(lib: &Arc<Library>, method: &str, path: &str, query: &str, body: Value) -> Result<Value, String> {
    let a = api::handle(lib, method, path, query, body.to_string().as_bytes());
    let api::Body::Json(v) = a.body else { panic!("no JSON") };
    if a.status == 200 { Ok(v) } else { Err(v["error"].as_str().unwrap_or_default().to_owned()) }
}

fn write(p: &Path, b: &[u8]) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, b).unwrap();
}

/// Folders as an app without a library's root has them.
fn old(dir: &Path) -> Arc<Library> {
    let lib = Arc::new(Library::open(&dir.join("data")).unwrap());
    for m in ["m1", "m2"] {
        write(&dir.join(format!("old/converted/warthunder/fake_map/{m}.3dheat")), &testkit::container("warthunder", "fake_map", m, "x", "1"));
    }
    write(&dir.join("old/levels/warthunder/fake_map/fake_map.glb"), b"glTF");
    call(&lib, "PUT", "settings", "", json!({ "outputDir": dir.join("old/converted"), "levelsDir": dir.join("old/levels"), "libraryDir": dir.join("old/library") })).unwrap();
    let id = lib.add_root(&dir.join("old/converted"), true).unwrap();
    lib.scan_now(id).unwrap();
    lib
}

#[test]
fn an_existing_setup_is_shown_and_left_alone() {
    let t = tempfile::tempdir().unwrap();
    let lib = old(t.path());
    let s = call(&lib, "GET", "setup", "", json!({})).unwrap();
    assert_eq!((s["done"].as_bool(), s["here"].as_array().unwrap().len(), s["here"][0]["files"].as_u64()), (Some(false), 2, Some(2)));
    // "Use my existing folders": only the question is answered.
    let s = call(&lib, "POST", "setup", "", json!({ "convert": true })).unwrap()["settings"].clone();
    assert_eq!((s["setupDone"].as_bool(), s.get("root"), s["replays"]["default"]["convert"].as_bool()), (Some(true), None, Some(true)));
    assert_eq!(s["outputDir"], json!(t.path().join("old/converted")));
    assert!(t.path().join("old/converted/warthunder/fake_map/m1.3dheat").is_file());
}

#[test]
fn a_chosen_root_and_the_move_into_it() {
    let t = tempfile::tempdir().unwrap();
    let lib = old(t.path());
    let root = t.path().join("My library");
    let told = Arc::new(std::sync::Mutex::new(None));
    let w = told.clone();
    lib.follow_levels(move |d| *w.lock().unwrap() = Some(d.to_path_buf()));
    call(&lib, "POST", "setup", "", json!({ "root": root })).unwrap();
    let root = heat3d_library::normal_path(&root);
    assert!(["Matches", "Levels", "Originals"].iter().all(|d| root.join(d).is_dir()));
    assert_eq!(lib.levels_dir(), root.join("Levels"));
    assert_eq!(told.lock().unwrap().clone(), Some(root.join("Levels")), "the extractors manager follows");
    assert_eq!(lib.settings().matches_of("cs2"), root.join("Matches").join("Counter-Strike 2"));
    // Nothing went anywhere; the plan says what would.
    assert!(t.path().join("old/converted/warthunder/fake_map/m1.3dheat").is_file());
    let p = call(&lib, "GET", "setup/plan", "", json!({})).unwrap();
    assert_eq!((p["parts"].as_array().unwrap().len(), p["parts"][0]["files"].as_u64(), p["fits"].as_bool()), (2, Some(2), Some(true)));
    // One name is taken there: that file stays, and is named.
    write(&root.join("Matches/War Thunder/fake_map/m2.3dheat"), b"mine");
    call(&lib, "POST", "setup/move", "", json!({ "what": ["outputDir", "levelsDir"] })).unwrap();
    let t0 = Instant::now();
    let m = loop {
        let m = call(&lib, "GET", "setup/move", "", json!({})).unwrap();
        if m["running"] == false {
            break m;
        }
        assert!(t0.elapsed() < Duration::from_secs(20));
        std::thread::sleep(Duration::from_millis(20));
    };
    assert_eq!((m["done"].as_u64(), m["leftCount"].as_u64(), m["left"][0]["reason"].as_str()), (Some(3), Some(1), Some("taken")));
    assert!(root.join("Matches/War Thunder/fake_map/m1.3dheat").is_file() && root.join("Levels/warthunder/fake_map/fake_map.glb").is_file());
    assert_eq!(std::fs::read(root.join("Matches/War Thunder/fake_map/m2.3dheat")).unwrap(), b"mine");
    assert!(t.path().join("old/converted/warthunder/fake_map/m2.3dheat").is_file() && !t.path().join("old/levels").exists());
    // The catalogue's item went along, and what is left can be moved later.
    let at: String = lib.reader().unwrap().query_row("SELECT path FROM items WHERE name = 'm1.3dheat'", [], |r| r.get(0)).unwrap();
    assert_eq!(Path::new(&at), root.join("Matches").join("War Thunder").join("fake_map").join("m1.3dheat"));
    assert_eq!(call(&lib, "GET", "setup/plan", "", json!({})).unwrap()["parts"].as_array().unwrap().len(), 1);
}

#[test]
fn folders_that_will_not_do() {
    let t = tempfile::tempdir().unwrap();
    let lib = Arc::new(Library::open(&t.path().join("data")).unwrap());
    write(&t.path().join("a.txt"), b"x");
    for (p, e) in [("", "notAbsolute"), ("library", "notAbsolute"), (t.path().join("a.txt").to_str().unwrap(), "isFile"), (t.path().join("steamapps").join("x").to_str().unwrap(), "notHere")] {
        assert_eq!(call(&lib, "POST", "setup", "", json!({ "root": p })), Err(e.into()), "{p}");
    }
    let disk = if cfg!(windows) { std::env::var("SystemDrive").unwrap() + "\\" } else { "/".into() };
    let k = call(&lib, "GET", "setup/check", &format!("path={}", disk.replace('\\', "%5C").replace(':', "%3A")), json!({})).unwrap();
    assert_eq!((k["error"].as_str(), k["system"].as_bool()), (Some("wholeDisk"), Some(true)));
    assert!(!lib.settings().setup_done);
}

/// Settings kept in the catalogue until 2026-12-30 go into the file once; what is in the file already counts more.
#[test]
fn settings_from_the_catalogue() {
    let t = tempfile::tempdir().unwrap();
    drop(Library::open(t.path()).unwrap());
    let c = rusqlite::Connection::open(t.path().join("library/library.sqlite")).unwrap();
    c.execute("DELETE FROM kv WHERE key = 'settings-moved'", []).unwrap();
    c.execute("INSERT INTO kv(key, value) VALUES ('settings', '{\"maxJobs\":3,\"rescanMinutes\":30}')", []).unwrap();
    drop(c);
    std::fs::write(t.path().join("library/settings.json"), r#"{"maxJobs":5}"#).unwrap();
    let s = Library::open(t.path()).unwrap().settings();
    assert_eq!((s.max_jobs, s.rescan_minutes), (5, 30));
    // Once: a later change is not undone.
    let lib = Library::open(t.path()).unwrap();
    lib.change_settings(&json!({ "rescanMinutes": 60 })).unwrap();
    drop(lib);
    assert_eq!(Library::open(t.path()).unwrap().settings().rescan_minutes, 60);
}

#[test]
fn a_root_chosen_in_the_watchers_window_is_followed() {
    let t = tempfile::tempdir().unwrap();
    let data = t.path().join("data");
    write(&data.join("converted/warthunder/fake_map/m1.3dheat"), &testkit::container("warthunder", "fake_map", "m1", "x", "1"));
    let lib = Arc::new(Library::open(&data).unwrap());
    let root = t.path().join("My library");
    for d in ["Matches", "Levels", "Originals"] {
        std::fs::create_dir_all(root.join(d)).unwrap();
    }
    // As the kit's library.py writes it: the settings only, no catalogue.
    lib.change_settings(&json!({ "root": root, "setupDone": true, "outputDir": root.join("Matches"), "levelsDir": root.join("Levels"), "libraryDir": root.join("Originals"), "originalsDir": root.join("Originals") })).unwrap();
    heat3d_library::setup::follow_root(&lib).unwrap();
    let n: i64 = lib.reader().unwrap().query_row("SELECT count(*) FROM roots", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 3);
    let plan = call(&lib, "GET", "setup/plan", "", json!({})).unwrap();
    assert_eq!(plan["parts"][0]["files"], json!(1), "what lay in the old folder is offered: {plan}");
    // Once: a folder the user takes out of the Library afterwards stays out.
    let id: i64 = lib.reader().unwrap().query_row("SELECT min(id) FROM roots", [], |r| r.get(0)).unwrap();
    lib.remove_root(id).unwrap();
    heat3d_library::setup::follow_root(&lib).unwrap();
    let n: i64 = lib.reader().unwrap().query_row("SELECT count(*) FROM roots", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 2);
}

/// 2026-12-30: with nothing set, the folder files are moved into is `<data>/library`, where the catalogue lives. The
/// first question counted the catalogue as the user's files and offered to move it.
#[test]
fn the_catalogue_is_never_taken_for_the_users_files() {
    let t = tempfile::tempdir().unwrap();
    let data = t.path().join("data");
    let lib = Arc::new(Library::open(&data).unwrap());
    let own = data.join("library");
    lib.change_settings(&json!({ "libraryDir": own, "outputDir": data.join("converted"), "levelsDir": data.join("levels") })).unwrap();
    assert!(own.join("library.sqlite").is_file() && own.join("run").is_dir());
    assert_eq!(call(&lib, "GET", "setup", "", json!({})).unwrap()["here"], json!([]), "a new user has no folders yet");
    // What the user moved there lies in a game's folder: that counts, and only that is moved.
    write(&own.join("cs2/de_fake/a.dem"), b"made up");
    assert_eq!(call(&lib, "GET", "setup", "", json!({})).unwrap()["here"][0]["files"], json!(1));
    let root = t.path().join("My library");
    call(&lib, "POST", "setup", "", json!({ "root": root })).unwrap();
    assert_eq!(call(&lib, "GET", "setup/plan", "", json!({})).unwrap()["parts"][0]["files"], json!(1));
    call(&lib, "POST", "setup/move", "", json!({ "what": ["libraryDir"] })).unwrap();
    let end = Instant::now() + Duration::from_secs(20);
    while call(&lib, "GET", "setup/move", "", json!({})).unwrap()["running"] == json!(true) && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(root.join("Originals/Counter-Strike 2/de_fake/a.dem").is_file());
    assert!(own.join("library.sqlite").is_file() && own.join("settings.json").is_file() && own.join("run").is_dir() && !own.join("cs2").exists());
    assert!(lib.settings().other.get("previous").is_none(), "nothing is left to offer");
}

/// The folders in use lie on a disk that is full: it is said, and the disk with room is the better answer.
#[test]
fn a_full_disk_is_said_and_another_one_proposed() {
    let t = tempfile::tempdir().unwrap();
    let lib = old(t.path());
    std::env::set_var("HEAT3D_TEST_FULL", t.path().join("old"));
    let s = call(&lib, "GET", "setup", "", json!({})).unwrap();
    std::env::remove_var("HEAT3D_TEST_FULL");
    assert!(s["here"].as_array().unwrap().iter().all(|h| h["full"] == true && h["free"] == 0));
    // Which disks this computer has decides whether there is a better one; never without one that has room.
    let c = call(&lib, "GET", "setup/check", &format!("path={}", s["propose"].as_str().unwrap().replace(' ', "%20")), json!({})).unwrap();
    if s["better"] == true {
        assert!(s["mostRoom"] == true && c["little"] == false && c["system"] == false, "{s} {c}");
    }
    // Once a folder is chosen it is the user's, not a proposal.
    call(&lib, "POST", "setup", "", json!({ "root": t.path().join("Mine") })).unwrap();
    let s = call(&lib, "GET", "setup", "", json!({})).unwrap();
    assert_eq!((s["mostRoom"].as_bool(), s["better"].as_bool()), (Some(false), Some(false)));
}

/// The library chosen inside a folder that was in use until then: its own files are not "old" ones to be moved.
#[test]
fn a_root_inside_an_old_folder_is_not_moved_into_itself() {
    let t = tempfile::tempdir().unwrap();
    let lib = old(t.path());
    let root = t.path().join("old/levels/3DHeat Library");
    call(&lib, "POST", "setup", "", json!({ "root": root })).unwrap();
    write(&root.join("Matches/War Thunder/fake_map/new.3dheat"), b"new");
    let plan = call(&lib, "GET", "setup/plan", "", json!({})).unwrap();
    let levels = plan["parts"].as_array().unwrap().iter().find(|p| p["what"] == "levelsDir").unwrap();
    assert_eq!(levels["files"], json!(1), "{plan}");
    call(&lib, "POST", "setup/move", "", json!({ "what": ["outputDir", "levelsDir"] })).unwrap();
    let end = Instant::now() + Duration::from_secs(20);
    while call(&lib, "GET", "setup/move", "", json!({})).unwrap()["running"] == json!(true) && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(root.join("Matches/War Thunder/fake_map/new.3dheat").is_file());
    assert!(root.join("Levels/warthunder/fake_map/fake_map.glb").is_file());
}

/// The library chosen around the folders in use (`<folder>/converted`, `<folder>/levels`): what they hold is offered too.
#[test]
fn a_root_around_the_old_folders_offers_them() {
    let t = tempfile::tempdir().unwrap();
    let lib = old(t.path());
    std::fs::rename(t.path().join("old/levels"), t.path().join("old/my levels")).unwrap();
    call(&lib, "PUT", "settings", "", json!({ "levelsDir": t.path().join("old/my levels") })).unwrap();
    let root = t.path().join("old");
    call(&lib, "POST", "setup", "", json!({ "root": root })).unwrap();
    let plan = call(&lib, "GET", "setup/plan", "", json!({})).unwrap();
    let n = |k: &str| plan["parts"].as_array().unwrap().iter().find(|p| p["what"] == k).map(|p| p["files"].clone());
    assert_eq!((n("outputDir"), n("levelsDir")), (Some(json!(2)), Some(json!(1))), "{plan}");
}

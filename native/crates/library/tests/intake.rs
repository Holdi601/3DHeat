//! New replays taken in by themselves, start to end, on made-up files: written still, converted, checked, and
//! what then becomes of the original; and everything that can go wrong between two of these steps.
//!
//! No test looks at this machine: the home folder and the program folders are empty made-up ones, the recycle bin
//! is a folder of the test, and replays lie only in folders the tests name.

use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use heat3d_library::intake::{self, Look, Patience, Pick};
use heat3d_library::{api, jobs, Library};
use serde_json::{json, Value};

const NOW: Patience = Patience { quiet: 0, playing: 0, rounds: 0 };

/// The test's machine, once for the whole program.
fn machine() -> &'static Path {
    static DIR: OnceLock<PathBuf> = OnceLock::new();
    DIR.get_or_init(|| {
        let d = tempfile::tempdir().unwrap().keep();
        for (k, sub) in [("USERPROFILE", "home"), ("HOME", "home"), ("LOCALAPPDATA", "home/local"), ("APPDATA", "home/roaming"), ("XDG_DATA_HOME", "home/data"), ("ProgramData", "pd"), ("ProgramFiles", "pf"), ("ProgramFiles(x86)", "pfx"), ("OneDrive", "od"), ("HEAT3D_TEST_TRASH", "bin"), ("HEAT3D_TEST_FULL", "full"), ("HEAT3D_TEST_NETWORK", "nas"), ("HEAT3D_LEVELS", "levels")] {
            std::fs::create_dir_all(d.join(sub)).unwrap();
            std::env::set_var(k, d.join(sub));
        }
        std::env::set_var("HEAT3D_GAME_RUNS", "0");
        d
    })
}

struct World {
    dir: PathBuf,
    data: PathBuf,
    replays: PathBuf,
    lib: Arc<Library>,
}

fn open(data: &Path) -> Arc<Library> {
    Arc::new(Library::open(data).unwrap())
}

/// A data folder with the stand-in converter for War Thunder and Rainbow Six, one folder of replays each, and a
/// library root. War Thunder's rule is `rule`.
fn world(name: &str, rule: Value) -> World {
    let dir = machine().join(name);
    let (data, replays) = (dir.join("data"), dir.join("wt"));
    for d in [data.join("extractors"), replays.clone(), dir.join("r6")] {
        std::fs::create_dir_all(d).unwrap();
    }
    let exe = env!("CARGO_BIN_EXE_fake-converter");
    let list = json!({ "extractors": [
        { "id": "heat3d-warthunder", "version": "0.1.0", "command": [exe], "produces": ["fake-converter"] },
        { "id": "heat3d-r6", "version": "0.1.0", "command": [exe] },
    ] });
    std::fs::write(data.join("extractors/installed.json"), list.to_string()).unwrap();
    let lib = open(&data);
    // The root as the first question sets it, then the game's own rule.
    lib.change_settings(&heat3d_library::Settings::root_patch(&dir.join("lib"), &intake::game_folders(&data))).unwrap();
    lib.change_settings(&json!({ "maxJobs": 2, "replays": { "games": { "warthunder": { "folders": [replays] }, "r6": { "folders": [dir.join("r6")] } } } })).unwrap();
    lib.change_settings(&json!({ "replays": { "games": { "warthunder": rule } } })).unwrap();
    World { dir, data, replays, lib }
}

impl World {
    fn write(&self, name: &str) -> PathBuf {
        let p = self.replays.join(name);
        std::fs::write(&p, format!("made-up replay {name}")).unwrap();
        p
    }

    fn converted(&self, stem: &str) -> PathBuf {
        self.dir.join("lib/Matches/War Thunder/fake_map").join(format!("{stem}.3dheat"))
    }

    fn state(&self, p: &Path) -> (String, Option<String>) {
        row(&self.lib, p).unwrap_or_else(|| panic!("{} was not taken in", p.display()))
    }

    fn log(&self) -> Vec<Value> {
        std::fs::read_to_string(self.data.join("library/originals.jsonl")).unwrap_or_default().lines().map(|l| serde_json::from_str(l).unwrap()).collect()
    }

    fn words(&self) -> Vec<String> {
        self.log().iter().map(|l| l["what"].as_str().unwrap().to_owned()).collect()
    }
}

fn row(lib: &Library, p: &Path) -> Option<(String, Option<String>)> {
    let p = heat3d_library::normal_path(p.parent().unwrap()).join(p.file_name().unwrap());
    lib.reader().unwrap().query_row("SELECT state, reason FROM intake WHERE path = ?1", [p.to_string_lossy()], |r| Ok((r.get(0)?, r.get(1)?))).ok()
}

/// Looks until nothing is open any more.
fn run(lib: &Library) -> Look {
    let t = Instant::now();
    loop {
        let l = intake::look(lib, NOW).unwrap();
        if l.open == 0 {
            return l;
        }
        assert!(t.elapsed() < Duration::from_secs(180), "{l:?}: {:?}", intake::notes(lib, 10));
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn in_bin(name: &str) -> bool {
    machine().join("bin").join(name).is_file()
}

/// A match folder as the library's own names say it: the matches of one game, sorted.
fn all_matches(w: &World) -> usize {
    walkdir::WalkDir::new(w.dir.join("lib/Matches")).into_iter().flatten().filter(|e| e.path().extension().is_some_and(|x| x == "3dheat")).count()
}

#[test]
fn a_new_replay_is_converted_and_its_original_kept() {
    let w = world("keep", json!({ "convert": true }));
    jobs::start(&w.lib);
    let p = w.write("whole-a.wrpl");
    run(&w.lib);
    assert_eq!(w.state(&p), ("kept".into(), None));
    assert!(p.exists() && w.converted("whole-a").is_file());
    // The match says what it was made from.
    let b = std::fs::read(w.converted("whole-a")).unwrap();
    let man = heat3d_core::container::Container::open(&b).unwrap().manifest;
    let made = &man["extensions"]["3dheat/made-from"];
    assert_eq!((made["converter"]["id"].as_str(), made["converter"]["version"].as_str(), made["game"]["version"].as_str()), (Some("heat3d-warthunder"), Some("0.1.0"), Some("1.2.3")));
    assert_eq!((made["schemas"][0]["id"].as_str(), made["replay"]["name"].as_str()), (Some("3dheat-match"), Some("whole-a.wrpl")));
    // Nothing is done twice.
    assert_eq!(intake::look(&w.lib, NOW).unwrap(), Look::default());
    assert_eq!(w.words(), ["kept"]);
}

#[test]
fn a_file_still_being_written_waits() {
    let w = world("writing", json!({ "convert": true }));
    jobs::start(&w.lib);
    use std::io::Write;
    let p = w.replays.join("whole-b.wrpl");
    let mut f = std::fs::File::create(&p).unwrap();
    for k in 0..3 {
        writeln!(f, "part {k}").unwrap();
        f.flush().unwrap();
        std::thread::sleep(Duration::from_millis(30));
        intake::look(&w.lib, NOW).unwrap();
        assert_eq!(w.state(&p).0, "new", "held open");
    }
    drop(f);
    // Closed, but written to a moment ago: not before it was quiet long enough.
    intake::look(&w.lib, NOW).unwrap();
    let w2 = world("writing2", json!({ "convert": true }));
    let q = w2.write("whole-c.wrpl");
    for _ in 0..3 {
        assert_eq!(intake::look(&w2.lib, Patience { quiet: 60_000, ..NOW }).unwrap().queued, 0);
    }
    assert_eq!(w2.state(&q).0, "new");
    run(&w.lib);
    assert_eq!(w.state(&p).0, "kept");
}

#[test]
fn one_written_on_while_it_is_converted_is_converted_again() {
    let w = world("grows", json!({ "convert": true, "after": "delete" }));
    jobs::start(&w.lib);
    let p = w.write("whole-wait.wrpl");
    while w.lib.jobs.running.load(std::sync::atomic::Ordering::SeqCst) == 0 {
        intake::look(&w.lib, NOW).unwrap();
        std::thread::sleep(Duration::from_millis(20));
    }
    std::thread::sleep(Duration::from_millis(300));
    std::fs::write(&p, "made-up replay, and more of it").unwrap();
    run(&w.lib);
    // Deleted only after the second conversion.
    let jobs: i64 = w.lib.reader().unwrap().query_row("SELECT count(*) FROM jobs WHERE state = 'done'", [], |r| r.get(0)).unwrap();
    assert_eq!((jobs, w.state(&p).0.as_str()), (2, "deleted"));
}

#[test]
fn a_verified_match_lets_its_original_go() {
    let w = world("delete", json!({ "convert": true, "after": "delete" }));
    jobs::start(&w.lib);
    let p = w.write("whole-d.wrpl");
    run(&w.lib);
    assert_eq!(w.state(&p), ("deleted".into(), None));
    assert!(!p.exists() && in_bin("whole-d.wrpl") && w.converted("whole-d").is_file());
    // Logged before and after, with what it takes to know the file again.
    assert_eq!(w.words(), ["deleting", "deleted"]);
    assert_eq!(w.log()[1]["sha256"][0].as_str().unwrap().len(), 64);
}

#[test]
fn a_doubtful_match_keeps_its_original() {
    let w = world("doubt", json!({ "convert": true, "after": "delete" }));
    jobs::start(&w.lib);
    let all = [("nobody", "nobody"), ("incomplete", "incomplete|A message of the new game version is not read"), ("silent", "noVerdict"), ("uncounted", "uncounted"), ("lost", "lost")];
    for (n, _) in all {
        w.write(&format!("{n}.wrpl"));
    }
    let broken = w.write("damaged.wrpl");
    let bad = w.write("bad.wrpl");
    run(&w.lib);
    for (n, why) in all {
        let p = w.replays.join(format!("{n}.wrpl"));
        assert_eq!(w.state(&p), ("doubtful".into(), Some(why.into())), "{n}");
        assert!(p.exists() && w.converted(n).is_file(), "{n}");
    }
    // A broken match does not come into the library at all.
    assert_eq!(w.state(&broken).0, "failed");
    assert!(broken.exists() && !w.converted("damaged").exists());
    assert!(w.state(&broken).1.unwrap().contains("checksum"), "{:?}", w.state(&broken));
    assert_eq!(w.state(&bad).0, "failed");
    assert!(bad.exists() && !w.words().iter().any(|l| l.starts_with("delet")));
    // The page gets every one of them, with its reason.
    assert_eq!(intake::notes(&w.lib, 50).unwrap()["replays"].as_array().unwrap().len(), 7);
    let row = intake::overview(&w.lib).unwrap()["games"].as_array().unwrap().iter().find(|g| g["id"] == "warthunder").cloned().unwrap();
    assert_eq!((row["doubtful"].as_i64(), row["failed"].as_i64(), row["done"].as_i64()), (Some(5), Some(2), Some(0)));
}

#[test]
fn what_was_there_before_the_option_stays() {
    let w = world("old", json!({}));
    let old = w.write("whole-old.wrpl");
    std::thread::sleep(Duration::from_millis(30));
    w.lib.change_settings(&json!({ "replays": { "games": { "warthunder": { "convert": true } } } })).unwrap();
    std::thread::sleep(Duration::from_millis(30));
    let mid = w.write("whole-mid.wrpl");
    std::thread::sleep(Duration::from_millis(30));
    // Deleting comes on after `mid` was written, before it was converted.
    w.lib.change_settings(&json!({ "replays": { "games": { "warthunder": { "after": "delete" } } } })).unwrap();
    std::thread::sleep(Duration::from_millis(30));
    let new = w.write("whole-new.wrpl");
    jobs::start(&w.lib);
    run(&w.lib);
    assert!(row(&w.lib, &old).is_none(), "from before converting came on");
    assert_eq!(w.state(&mid), ("kept".into(), Some("before".into())));
    assert_eq!(w.state(&new).0, "deleted");
    assert!(old.exists() && mid.exists());

    // Picked by the user, the old one goes too, but not before it has a good match.
    let id = heat3d_library::scan::add_files(&w.lib, &[old.clone()]).unwrap()[0];
    let r = intake::originals(&w.lib, &[id], Pick::Delete).unwrap();
    assert_eq!((r["done"].as_i64(), r["kept"][0]["reason"].as_str()), (Some(0), Some("notConverted")));
    jobs::queue_convert(&w.lib, &[id], false).unwrap();
    let t = Instant::now();
    while !w.converted("whole-old").is_file() || w.lib.jobs.running.load(std::sync::atomic::Ordering::SeqCst) > 0 {
        assert!(t.elapsed() < Duration::from_secs(180));
        std::thread::sleep(Duration::from_millis(50));
    }
    let a = api::handle(&w.lib, "POST", "originals", "", json!({ "ids": [id], "action": "delete" }).to_string().as_bytes());
    assert_eq!(a.status, 200);
    assert!(!old.exists() && in_bin("whole-old.wrpl"));
}

#[test]
fn what_waited_before_the_option_is_offered_and_taken_in_on_a_yes() {
    let w = world("older", json!({}));
    let (a, b) = (w.write("whole-wait-a.wrpl"), w.write("whole-wait-b.wrpl"));
    let call = |lib: &Arc<Library>, method: &str, req: Value| -> Value {
        match api::handle(lib, method, "replays/older", "", req.to_string().as_bytes()).body {
            api::Body::Json(v) => v,
            _ => panic!("no answer"),
        }
    };
    let ask = |lib: &Arc<Library>| call(lib, "GET", Value::Null);
    assert_eq!(ask(&w.lib)["count"], 0, "nothing is offered while converting is off");
    std::thread::sleep(Duration::from_millis(30));
    w.lib.change_settings(&json!({ "replays": { "games": { "warthunder": { "convert": true } } } })).unwrap();
    std::thread::sleep(Duration::from_millis(30));
    let new = w.write("whole-wait-new.wrpl");
    jobs::start(&w.lib);
    run(&w.lib);
    assert_eq!((w.state(&new).0.as_str(), all_matches(&w)), ("kept", 1), "only the new one by itself");
    let o = ask(&w.lib);
    assert_eq!((o["count"].as_i64(), o["games"][0]["id"].as_str(), o["games"][0]["count"].as_i64()), (Some(2), Some("warthunder"), Some(2)));
    // One of them is converted by hand meanwhile: it does not wait any more.
    let id = heat3d_library::scan::add_files(&w.lib, &[a.clone()]).unwrap()[0];
    jobs::queue_convert(&w.lib, &[id], false).unwrap();
    let t = Instant::now();
    while ask(&w.lib)["count"] != 1 {
        assert!(t.elapsed() < Duration::from_secs(180), "{}", ask(&w.lib));
        std::thread::sleep(Duration::from_millis(50));
    }
    let take = |games: Value| call(&w.lib, "POST", json!({ "games": games }));
    assert_eq!(take(json!(["r6"]))["taken"], 0);
    // Deleting is on by now: an original from before stays all the same.
    w.lib.change_settings(&json!({ "replays": { "games": { "warthunder": { "after": "delete" } } } })).unwrap();
    assert_eq!(take(Value::Null)["taken"], 1);
    run(&w.lib);
    assert_eq!(w.state(&b), ("kept".into(), Some("before".into())));
    assert!(a.exists() && b.exists() && w.converted("whole-wait-b").is_file() && all_matches(&w) == 3);
    assert_eq!((ask(&w.lib)["count"].as_i64(), take(Value::Null)["taken"].as_i64()), (Some(0), Some(0)));
}

/// Converting was off for a while and deleting was not: a replay of that time is an older one all the same.
#[test]
fn an_older_replay_keeps_its_original_where_deleting_was_on_before() {
    let w = world("older-delete", json!({ "convert": true, "after": "delete" }));
    let convert = |on: bool| {
        std::thread::sleep(Duration::from_millis(30));
        w.lib.change_settings(&json!({ "replays": { "games": { "warthunder": { "convert": on } } } })).unwrap();
        std::thread::sleep(Duration::from_millis(30));
    };
    convert(false);
    let old = w.write("whole-between.wrpl");
    convert(true);
    let new = w.write("whole-after.wrpl");
    jobs::start(&w.lib);
    assert_eq!(intake::take_older(&w.lib, None).unwrap()["taken"], 1);
    run(&w.lib);
    assert_eq!(w.state(&old), ("kept".into(), Some("before".into())));
    assert!(old.exists() && !in_bin("whole-between.wrpl"));
    assert_eq!(w.state(&new).0, "deleted", "a new one goes as always");
}

#[test]
fn originals_move_into_the_library() {
    let w = world("move", json!({ "convert": true, "after": "move" }));
    jobs::start(&w.lib);
    std::fs::create_dir_all(w.dir.join("lib/Originals/War Thunder")).unwrap();
    std::fs::write(w.dir.join("lib/Originals/War Thunder/whole-e.wrpl"), b"another").unwrap();
    let p = w.write("whole-e.wrpl");
    run(&w.lib);
    assert_eq!(w.state(&p).0, "moved");
    let to = w.dir.join("lib/Originals/War Thunder/whole-e (1).wrpl");
    assert!(!p.exists() && to.is_file());
    assert_eq!(std::fs::read(w.dir.join("lib/Originals/War Thunder/whole-e.wrpl")).unwrap(), b"another");
    // The catalogue went with it, and still knows its match.
    let (n, conv): (i64, i64) = w.lib.reader().unwrap().query_row("SELECT count(*), (SELECT count(*) FROM items m WHERE m.source = i.id) FROM items i WHERE name = 'whole-e (1).wrpl'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    assert_eq!((n, conv), (1, 1));
}

#[test]
fn never_from_a_network_share() {
    let w = world("share", json!({ "convert": true, "after": "delete" }));
    let nas = machine().join("nas/share");
    std::fs::create_dir_all(&nas).unwrap();
    w.lib.change_settings(&json!({ "replays": { "games": { "warthunder": { "folders": [nas] } } } })).unwrap();
    jobs::start(&w.lib);
    let p = nas.join("whole-n.wrpl");
    std::fs::write(&p, b"x").unwrap();
    run(&w.lib);
    assert_eq!(w.state(&p), ("kept".into(), Some("network".into())));
    assert!(p.exists() && w.converted("whole-n").is_file());
}

#[test]
fn a_full_disk_waits_and_goes_on() {
    let w = world("fulldisk", json!({ "convert": true, "after": "delete", "output": machine().join("full/out") }));
    jobs::start(&w.lib);
    let p = w.write("whole-f.wrpl");
    std::thread::sleep(Duration::from_millis(20));
    intake::look(&w.lib, NOW).unwrap();
    intake::look(&w.lib, NOW).unwrap();
    assert_eq!(w.state(&p), ("waiting".into(), Some("diskFull".into())));
    // Room again (another folder): it goes on by itself.
    w.lib.change_settings(&json!({ "replays": { "games": { "warthunder": { "output": null } } } })).unwrap();
    run(&w.lib);
    assert_eq!(w.state(&p).0, "deleted");
    assert!(w.converted("whole-f").is_file());
}

#[test]
fn a_converter_that_writes_its_own_code_page_is_read_to_its_end() {
    let w = world("latin", json!({ "convert": true }));
    jobs::start(&w.lib);
    let p = w.write("whole-latin.wrpl");
    run(&w.lib);
    assert_eq!(w.state(&p), ("kept".into(), None));
    assert!(w.converted("whole-latin").is_file());
}

/// 2026-12-31: a replay of 1 MB took seven and a half minutes on a busy computer, one minute at the usual priority.
#[cfg(windows)]
#[test]
fn a_replay_asked_for_by_hand_runs_at_the_usual_priority_and_a_batch_behind() {
    let w = world("pace", json!({ "convert": false }));
    let add = |names: &[&str]| heat3d_library::scan::add_files(&w.lib, &names.iter().map(|n| w.write(n)).collect::<Vec<_>>()).unwrap();
    let said = |item: i64| {
        let t = Instant::now();
        loop {
            let (id, state): (i64, String) = w.lib.reader().unwrap().query_row("SELECT id, state FROM jobs WHERE item = ?1", [item], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
            if state == "done" {
                return jobs::job_log(&w.lib, id).unwrap().unwrap_or_default();
            }
            assert!(t.elapsed() < Duration::from_secs(180), "{state}");
            std::thread::sleep(Duration::from_millis(50));
        }
    };
    // Five asked for at once, before a worker is there: the first starts while five are open.
    let many = add(&["b1.wrpl", "b2.wrpl", "b3.wrpl", "b4.wrpl", "b5.wrpl"]);
    jobs::queue_convert(&w.lib, &many, false).unwrap();
    jobs::start(&w.lib);
    assert!(said(many[0]).contains("priority 16384"), "below normal: {}", said(many[0]));
    many.iter().for_each(|i| drop(said(*i)));
    let one = add(&["one.wrpl"]);
    jobs::queue_convert(&w.lib, &one, false).unwrap();
    assert!(said(one[0]).contains("priority 32\n"), "normal: {}", said(one[0]));
}

/// 2026-12-31: opening a replay in the viewer converts it, wherever it lies, and opens the match.
#[test]
fn a_replay_opened_in_the_viewer_is_converted_where_it_lies() {
    let w = world("bring", json!({ "convert": false }));
    let p = w.dir.join("elsewhere.wrpl");
    std::fs::write(&p, "made-up replay").unwrap();
    let v = api::bring(&w.lib, &[p.clone()], &[]).unwrap();
    assert_eq!(v["items"][0]["state"], "converting", "{v}");
    let id = v["items"][0]["id"].as_i64().unwrap();
    jobs::start(&w.lib);
    let t = Instant::now();
    while api::bring(&w.lib, &[], &[id]).unwrap()["items"][0]["state"] != "ready" {
        assert!(t.elapsed() < Duration::from_secs(180));
        std::thread::sleep(Duration::from_millis(50));
    }
    // Opened again: the match is there, nothing is converted a second time.
    let v = api::bring(&w.lib, &[p.clone()], &[]).unwrap();
    assert_eq!((v["items"][0]["id"].as_i64(), v["items"][0]["state"].as_str()), (Some(id), Some("ready")), "{v}");
    assert_eq!(jobs::list(&w.lib, 10).unwrap()["jobs"].as_array().unwrap().len(), 1);
    assert!(p.is_file(), "the replay stays where it is");
    // Two rounds of a match its game keeps as a folder: the match, once.
    let m = w.dir.join("Match-1");
    std::fs::create_dir_all(&m).unwrap();
    let rounds: Vec<PathBuf> = ["R01.rec", "R02.rec"].iter().map(|n| m.join(n)).collect();
    rounds.iter().for_each(|r| std::fs::write(r, "made-up round").unwrap());
    let v = api::bring(&w.lib, &rounds, &[]).unwrap();
    assert_eq!(v["items"].as_array().unwrap().len(), 1, "{v}");
    assert_eq!(v["items"][0]["name"], "R01.rec", "{v}");
}

#[test]
fn without_a_converter_it_waits() {
    let w = world("noconv", json!({ "convert": true }));
    let list = w.data.join("extractors/installed.json");
    let had = std::fs::read(&list).unwrap();
    std::fs::write(&list, r#"{"extractors":[]}"#).unwrap();
    w.lib.reload_extractors().unwrap();
    let p = w.write("whole-g.wrpl");
    intake::look(&w.lib, NOW).unwrap();
    intake::look(&w.lib, NOW).unwrap();
    assert_eq!(w.state(&p), ("waiting".into(), Some("noConverter".into())));
    std::fs::write(&list, had).unwrap();
    w.lib.reload_extractors().unwrap();
    jobs::start(&w.lib);
    run(&w.lib);
    assert_eq!(w.state(&p).0, "kept");
}

/// The app and the Watcher's companion look at the same folders at the same time.
#[test]
fn two_programs_convert_each_replay_once() {
    let w = world("two", json!({ "convert": true, "after": "delete" }));
    let other = open(&w.data);
    for l in [&w.lib, &other] {
        jobs::start(l);
    }
    let names: Vec<String> = (0..12).map(|k| format!("whole-two{k}.wrpl")).collect();
    let all: Vec<PathBuf> = names.iter().map(|n| w.write(n)).collect();
    std::thread::scope(|s| {
        for l in [&w.lib, &other] {
            s.spawn(move || run(l));
        }
    });
    let n: i64 = w.lib.reader().unwrap().query_row("SELECT count(*) FROM jobs", [], |r| r.get(0)).unwrap();
    assert_eq!((n, all_matches(&w)), (12, 12));
    for p in &all {
        assert_eq!(w.state(p).0, "deleted");
    }
    assert_eq!(w.words().iter().filter(|l| *l == "deleted").count(), 12);
}

/// The program ends in the middle of a conversion: the next one does it again, from the start.
#[test]
fn a_crash_while_converting() {
    let w = world("crash", json!({ "convert": true, "after": "delete" }));
    let p = w.write("whole-h.wrpl");
    intake::look(&w.lib, NOW).unwrap();
    std::thread::sleep(Duration::from_millis(20));
    intake::look(&w.lib, NOW).unwrap();
    // As a program that is gone left it: the job running, half a match in its folder.
    w.lib.writer().unwrap().execute("UPDATE jobs SET state = 'running', owner = '1-gone'", []).unwrap();
    let half = w.dir.join("lib/Matches/War Thunder/.staging/job-1-5/fake_map");
    std::fs::create_dir_all(&half).unwrap();
    std::fs::write(half.join("whole-h.3dheat"), b"half").unwrap();
    let next = open(&w.data);
    jobs::start(&next);
    run(&next);
    assert_eq!(w.state(&p).0, "deleted");
    assert!(w.converted("whole-h").metadata().unwrap().len() > 100);
    assert!(!w.dir.join("lib/Matches/War Thunder/.staging").exists());
}

/// Power lost after the match was written, before and after the original went.
#[test]
fn a_power_cut_between_converting_and_deleting() {
    let w = world("power", json!({ "convert": true, "after": "delete" }));
    jobs::start(&w.lib);
    // Before: the match is there, the log says nothing yet, or already that it begins.
    for (k, log) in [("whole-i.wrpl", false), ("whole-j.wrpl", true)] {
        let p = w.write(k);
        w.lib.change_settings(&json!({ "replays": { "games": { "warthunder": { "after": "keep" } } } })).unwrap();
        run(&w.lib);
        w.lib.change_settings(&json!({ "replays": { "games": { "warthunder": { "after": "delete", "deleteSince": 0 } } } })).unwrap();
        // The stamp of a rule that was on when the replay was written.
        stamp_back(&w);
        let path = heat3d_library::normal_path(&p);
        if log {
            let job: i64 = w.lib.reader().unwrap().query_row("SELECT job FROM intake WHERE path = ?1", [path.to_string_lossy()], |r| r.get(0)).unwrap();
            append(&w, json!({ "what": "deleting", "replay": path, "job": job }));
        }
        w.lib.writer().unwrap().execute("UPDATE intake SET state = 'settling', owner = '2-gone' WHERE path = ?1", [path.to_string_lossy()]).unwrap();
        run(&w.lib);
        assert_eq!(w.state(&p), ("deleted".into(), None), "{k}");
        assert!(in_bin(k));
    }
    // And one whose match is damaged when the machine is back: the original stays.
    let p = w.write("whole-k.wrpl");
    w.lib.change_settings(&json!({ "replays": { "games": { "warthunder": { "after": "keep" } } } })).unwrap();
    run(&w.lib);
    w.lib.change_settings(&json!({ "replays": { "games": { "warthunder": { "after": "delete" } } } })).unwrap();
    stamp_back(&w);
    let m = w.converted("whole-k");
    let len = m.metadata().unwrap().len();
    std::fs::OpenOptions::new().write(true).open(&m).unwrap().set_len(len / 2).unwrap();
    let path = heat3d_library::normal_path(&p);
    w.lib.writer().unwrap().execute("UPDATE intake SET state = 'settling', owner = '2-gone' WHERE path = ?1", [path.to_string_lossy()]).unwrap();
    run(&w.lib);
    assert_eq!(w.state(&p).0, "failed");
    assert!(p.exists());
    // After: the original went, the catalogue does not know it yet.
    let q = w.write("whole-l.wrpl");
    let qp = heat3d_library::normal_path(&q);
    w.lib.change_settings(&json!({ "replays": { "games": { "warthunder": { "after": "keep" } } } })).unwrap();
    run(&w.lib);
    append(&w, json!({ "what": "deleting", "replay": qp }));
    std::fs::remove_file(&q).unwrap();
    w.lib.writer().unwrap().execute("UPDATE intake SET state = 'settling', owner = '2-gone' WHERE path = ?1", [qp.to_string_lossy()]).unwrap();
    run(&w.lib);
    let state: String = w.lib.reader().unwrap().query_row("SELECT state FROM intake WHERE path = ?1", [qp.to_string_lossy()], |r| r.get(0)).unwrap();
    assert_eq!(state, "deleted");
}

/// The store stamps a rule when it comes on; these tests need one from before the replay.
fn stamp_back(w: &World) {
    let f = w.data.join("library/settings.json");
    let mut v: Value = serde_json::from_slice(&std::fs::read(&f).unwrap()).unwrap();
    v["replays"]["games"]["warthunder"]["deleteSince"] = json!(1);
    std::fs::write(&f, format!("{v} ")).unwrap();
}

fn append(w: &World, v: Value) {
    use std::io::Write;
    writeln!(std::fs::OpenOptions::new().append(true).create(true).open(w.data.join("library/originals.jsonl")).unwrap(), "{v}").unwrap();
}

/// The Watcher kept a safety copy where the original is moved to: one file is left, not two. Another file of that
/// name stays.
#[test]
fn a_move_takes_the_place_of_the_same_copy() {
    let w = world("copied", json!({ "convert": true, "after": "move", "copy": true }));
    jobs::start(&w.lib);
    let to = w.dir.join("lib/Originals/War Thunder");
    let (a, b) = (w.write("whole-c1.wrpl"), w.write("whole-c2.wrpl"));
    std::fs::create_dir_all(&to).unwrap();
    std::fs::copy(&a, to.join("whole-c1.wrpl")).unwrap();
    std::fs::write(to.join("whole-c2.wrpl"), "another battle").unwrap();
    run(&w.lib);
    assert!(!a.exists() && !b.exists());
    let mut names: Vec<String> = std::fs::read_dir(&to).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    assert_eq!(names, ["whole-c1.wrpl", "whole-c2 (1).wrpl", "whole-c2.wrpl"]);
    assert_eq!(std::fs::read_to_string(to.join("whole-c2.wrpl")).unwrap(), "another battle");
    assert!(in_bin("whole-c1.wrpl"), "a file that goes, goes into the recycle bin");
}

/// The names in a folder, sorted, each with what is in it.
fn all_in(dir: &Path) -> Vec<(String, String)> {
    let mut v: Vec<_> = std::fs::read_dir(dir).unwrap().map(|e| e.unwrap()).map(|e| (e.file_name().to_string_lossy().into_owned(), std::fs::read_to_string(e.path()).unwrap())).collect();
    v.sort();
    v
}

/// The converted matches of a world, by their item.
fn matches(w: &World) -> Vec<i64> {
    let c = w.lib.reader().unwrap();
    let mut st = c.prepare("SELECT id FROM items WHERE kind = 'match' AND source IS NOT NULL").unwrap();
    let v = st.query_map([], |r| r.get(0)).unwrap().collect::<Result<_, _>>().unwrap();
    v
}

/// Originals that lie in the library already, picked many at once and with that folder's path written in every way
/// there is: each of them is still there, with its name and its bytes.
#[test]
fn originals_in_the_library_outlive_every_spelling_of_its_path() {
    let w = world("spelled", json!({ "convert": true, "after": "move" }));
    jobs::start(&w.lib);
    for k in 0..12 {
        w.write(&format!("whole-s{k}.wrpl"));
    }
    run(&w.lib);
    let there = w.dir.join("lib/Originals/War Thunder");
    let before = all_in(&there);
    let ids = matches(&w);
    assert_eq!((before.len(), ids.len()), (12, 12));
    let base = heat3d_library::normal_path(&w.dir.join("lib/Originals"));
    let link = w.dir.join("linked");
    #[cfg(windows)]
    let (linked, mut ways) = {
        let linked = std::process::Command::new("cmd").args(["/c", "mklink", "/J"]).arg(&link).arg(&base).output().unwrap().status.success();
        let s = base.to_string_lossy().into_owned();
        // The same folder through the machine's own share, where this account may use it.
        let share = PathBuf::from(format!(r"\\localhost\{}${}", &s[..1], &s[2..]));
        (linked, [PathBuf::from(s.to_uppercase()), PathBuf::from(s.to_lowercase()), share].into_iter().filter(|p| p.is_dir()).collect::<Vec<_>>())
    };
    #[cfg(not(windows))]
    let (linked, mut ways) = (std::os::unix::fs::symlink(&base, &link).is_ok(), Vec::new());
    assert!(linked);
    ways.extend([link.clone(), w.dir.join("lib/../lib/Originals"), base.clone()]);
    for way in ways {
        w.lib.change_settings(&json!({ "originalsDir": way })).unwrap();
        let r = intake::originals(&w.lib, &ids, Pick::Move).unwrap();
        assert_eq!(r["done"], 12, "{}: {r}", way.display());
        assert_eq!(all_in(&there), before, "{}", way.display());
    }
    #[cfg(windows)]
    std::fs::remove_dir(&link).unwrap();
}

/// The copy may be the same file: a second name of it (a hard link), or a link to it. The bytes stay in every case.
#[test]
fn a_copy_that_is_the_original_itself_is_not_lost() {
    let w = world("onefile", json!({ "convert": true, "after": "move", "copy": true }));
    jobs::start(&w.lib);
    let to = w.dir.join("lib/Originals/War Thunder");
    std::fs::create_dir_all(&to).unwrap();
    std::fs::hard_link(w.write("whole-h.wrpl"), to.join("whole-h.wrpl")).unwrap();
    // The game's folder holds a link, the file itself is in the library.
    #[cfg(unix)]
    {
        std::fs::write(to.join("whole-l.wrpl"), "made-up replay whole-l.wrpl").unwrap();
        std::os::unix::fs::symlink(to.join("whole-l.wrpl"), w.replays.join("whole-l.wrpl")).unwrap();
    }
    run(&w.lib);
    let all = all_in(&to);
    assert!(all.contains(&("whole-h.wrpl".into(), "made-up replay whole-h.wrpl".into())), "{all:?}");
    #[cfg(unix)]
    assert!(all.contains(&("whole-l.wrpl".into(), "made-up replay whole-l.wrpl".into())), "{all:?}");
    assert!(!w.replays.join("whole-h.wrpl").exists());
}

/// Where the disk of the library has no recycle bin, the copy stays beside the original.
#[test]
fn a_copy_that_cannot_go_into_the_bin_stays() {
    let w = world("nobin", json!({ "convert": true, "after": "move", "copy": true }));
    let base = machine().join("nas/originals");
    w.lib.change_settings(&json!({ "originalsDir": base })).unwrap();
    jobs::start(&w.lib);
    let to = base.join("War Thunder");
    std::fs::create_dir_all(&to).unwrap();
    std::fs::copy(w.write("whole-b.wrpl"), to.join("whole-b.wrpl")).unwrap();
    run(&w.lib);
    let same = "made-up replay whole-b.wrpl".to_owned();
    assert_eq!(all_in(&to), [("whole-b (1).wrpl".into(), same.clone()), ("whole-b.wrpl".into(), same)]);
}

/// A match kept as a folder takes the place of its copy as a whole, and only of a whole copy.
#[test]
fn a_folder_of_rounds_takes_the_place_of_the_same_copy() {
    let w = world("copiedrounds", json!({}));
    w.lib.change_settings(&json!({ "replays": { "games": { "r6": { "convert": true, "after": "move", "copy": true } } } })).unwrap();
    jobs::start(&w.lib);
    let to = w.dir.join("lib/Originals/Rainbow Six Siege");
    for (m, copied) in [("Match-whole-7", 3), ("Match-whole-8", 2)] {
        std::fs::create_dir_all(w.dir.join("r6").join(m)).unwrap();
        std::fs::create_dir_all(to.join(m)).unwrap();
        for k in 1..4 {
            let f = w.dir.join("r6").join(m).join(format!("{m}-R0{k}.rec"));
            std::fs::write(&f, format!("{m} round {k}")).unwrap();
            if k <= copied {
                std::fs::copy(&f, to.join(m).join(f.file_name().unwrap())).unwrap();
            }
        }
    }
    run(&w.lib);
    let count = |n: &str| all_in(&to.join(n)).len();
    assert_eq!((count("Match-whole-7"), count("Match-whole-8"), count("Match-whole-8 (1)")), (3, 2, 3));
    assert_eq!(std::fs::read_dir(&to).unwrap().count(), 3);
    assert!(in_bin("Match-whole-7-R02.rec") && !in_bin("Match-whole-8-R01.rec"));
}

/// "Move into the library" on a match whose original is there already: nothing happens to it.
#[test]
fn an_original_already_in_the_library_stays_where_it_is() {
    let w = world("inplace", json!({ "convert": true, "after": "move" }));
    jobs::start(&w.lib);
    let p = w.write("whole-i.wrpl");
    let bytes = std::fs::read(&p).unwrap();
    run(&w.lib);
    let there = w.dir.join("lib/Originals/War Thunder/whole-i.wrpl");
    assert!(!p.exists() && there.is_file());
    let id: i64 = w.lib.reader().unwrap().query_row("SELECT id FROM items WHERE kind = 'match' AND source IS NOT NULL", [], |r| r.get(0)).unwrap();
    for _ in 0..2 {
        let r = intake::originals(&w.lib, &[id], Pick::Move).unwrap();
        assert_eq!(r["done"], 1, "{r}");
        assert_eq!(std::fs::read(&there).unwrap(), bytes, "the original is still there");
        assert_eq!(std::fs::read_dir(there.parent().unwrap()).unwrap().count(), 1);
    }
}

/// Rainbow Six keeps a match as a folder with a file a round: one replay, one match, deleted whole.
#[test]
fn a_match_kept_as_a_folder() {
    let w = world("rounds", json!({}));
    w.lib.change_settings(&json!({ "replays": { "games": { "r6": { "convert": true, "after": "delete" } } } })).unwrap();
    jobs::start(&w.lib);
    std::thread::sleep(Duration::from_millis(20));
    let m = w.dir.join("r6/Match-whole-1");
    std::fs::create_dir_all(&m).unwrap();
    for k in 1..4 {
        std::fs::write(m.join(format!("whole-R0{k}.rec")), format!("round {k}")).unwrap();
    }
    run(&w.lib);
    let id = heat3d_library::normal_path(&w.dir.join("r6")).join("Match-whole-1");
    let state: (String, Option<String>) = w.lib.reader().unwrap().query_row("SELECT state, reason FROM intake WHERE path = ?1", [id.to_string_lossy()], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    assert_eq!(state, ("deleted".into(), None));
    assert!(!m.exists() && in_bin("whole-R01.rec") && in_bin("whole-R03.rec"));
    assert!(w.dir.join("lib/Matches/Rainbow Six Siege/fake_map/Match-whole-1.3dheat").is_file());
}

#[test]
fn off_means_off_and_changes_nothing() {
    let w = world("off", json!({ "convert": true, "after": "delete" }));
    jobs::start(&w.lib);
    let p = w.write("whole-wait-off.wrpl");
    while w.lib.jobs.running.load(std::sync::atomic::Ordering::SeqCst) == 0 {
        intake::look(&w.lib, NOW).unwrap();
        std::thread::sleep(Duration::from_millis(20));
    }
    // Switched off while one is converted: that one ends well, and its original is left alone.
    w.lib.change_settings(&json!({ "replays": { "games": { "warthunder": { "watch": false } } } })).unwrap();
    run(&w.lib);
    assert_eq!(w.state(&p).0, "kept");
    assert!(p.exists() && w.converted("whole-wait-off").is_file());
    let q = w.write("whole-q.wrpl");
    run(&w.lib);
    assert!(row(&w.lib, &q).is_none() && q.exists());
}

/// `3dheat library intake`, as the Watcher starts it: it converts, and ends when its input closes.
#[test]
fn the_companion_ends_with_its_input() {
    let w = world("companion", json!({ "convert": true }));
    let p = w.write("whole-r.wrpl");
    let data = w.data.clone();
    // Its input is this test's own, closed or empty: one round and the end, in either case.
    let t = std::thread::spawn(move || intake::companion(&data, true));
    let end = Instant::now() + Duration::from_secs(180);
    while !t.is_finished() {
        assert!(Instant::now() < end, "it does not end");
        std::thread::sleep(Duration::from_millis(50));
    }
    t.join().unwrap().unwrap();
    assert!(row(&w.lib, &p).is_some());
}

/// Games reuse names (`replay_last_battle`, a server's `match.dem`): the match of another replay is never written over.
#[test]
fn two_replays_of_one_name_keep_both_matches() {
    let w = world("samename", json!({ "convert": true, "after": "delete" }));
    jobs::start(&w.lib);
    let p = w.write("whole-same.wrpl");
    run(&w.lib);
    assert_eq!(w.state(&p).0, "deleted");
    let first = std::fs::read(w.converted("whole-same")).unwrap();
    std::fs::remove_file(machine().join("bin/whole-same.wrpl")).unwrap();
    std::thread::sleep(Duration::from_millis(20));
    std::fs::write(&p, "another battle under the same name").unwrap();
    run(&w.lib);
    assert_eq!(w.state(&p).0, "deleted");
    assert_eq!(all_matches(&w), 2);
    assert_eq!(std::fs::read(w.converted("whole-same")).unwrap(), first, "the first battle's match is as it was");
    // The same replay converted again still takes its own match's place.
    std::fs::write(w.replays.join("whole-again.wrpl"), "one battle").unwrap();
    w.lib.change_settings(&json!({ "replays": { "games": { "warthunder": { "after": "keep" } } } })).unwrap();
    run(&w.lib);
    let id: i64 = w.lib.reader().unwrap().query_row("SELECT id FROM items WHERE name = 'whole-again.wrpl'", [], |r| r.get(0)).unwrap();
    jobs::queue_convert(&w.lib, &[id], true).unwrap();
    wait_jobs(&w.lib);
    assert_eq!(all_matches(&w), 3);
}

fn wait_jobs(lib: &Library) {
    let t = Instant::now();
    while lib.reader().unwrap().query_row("SELECT count(*) FROM jobs WHERE state IN ('queued', 'running')", [], |r| r.get::<_, i64>(0)).unwrap() > 0 {
        assert!(t.elapsed() < Duration::from_secs(180));
        std::thread::sleep(Duration::from_millis(30));
    }
}

fn rounds(w: &World, name: &str) -> PathBuf {
    let m = w.dir.join("r6").join(name);
    std::fs::create_dir_all(&m).unwrap();
    for k in 1..4 {
        std::fs::write(m.join(format!("whole-{name}-R0{k}.rec")), format!("round {k}")).unwrap();
    }
    m
}

/// A match of three round files, its original picked by hand: the whole folder goes, not its first round.
#[test]
fn the_original_of_a_match_of_rounds_is_its_folder() {
    let w = world("handrounds", json!({}));
    w.lib.change_settings(&json!({ "replays": { "games": { "r6": { "convert": true, "after": "keep" } } } })).unwrap();
    jobs::start(&w.lib);
    std::thread::sleep(Duration::from_millis(20));
    let m = rounds(&w, "Match-whole-hand");
    run(&w.lib);
    let id: i64 = w.lib.reader().unwrap().query_row("SELECT id FROM items WHERE kind = 'match'", [], |r| r.get(0)).unwrap();
    let r = intake::originals(&w.lib, &[id], Pick::Move).unwrap();
    assert_eq!(r["done"], json!(1), "{r}");
    let to = w.dir.join("lib/Originals/Rainbow Six Siege/Match-whole-hand");
    assert!(!m.exists() && std::fs::read_dir(&to).unwrap().count() == 3, "{r}");
    let before = std::fs::read(w.dir.join("lib/Matches/Rainbow Six Siege/fake_map/Match-whole-hand.3dheat")).unwrap();
    run(&w.lib);
    assert_eq!(std::fs::read(w.dir.join("lib/Matches/Rainbow Six Siege/fake_map/Match-whole-hand.3dheat")).unwrap(), before, "not converted again from what is left");
}

/// A replay written again under its name after it was converted: the match is not of it, so it is not deleted.
#[test]
fn an_original_that_is_not_the_matchs_own_stays() {
    let w = world("rewritten", json!({ "convert": true }));
    jobs::start(&w.lib);
    let p = w.write("whole-last.wrpl");
    run(&w.lib);
    let id: i64 = w.lib.reader().unwrap().query_row("SELECT id FROM items WHERE kind = 'match'", [], |r| r.get(0)).unwrap();
    std::fs::write(&p, "the next battle, not converted yet").unwrap();
    for what in [Pick::Delete, Pick::Move] {
        let r = intake::originals(&w.lib, &[id], what).unwrap();
        assert_eq!((r["done"].as_i64(), r["kept"][0]["reason"].as_str()), (Some(0), Some("notConverted")), "{r}");
        assert!(p.exists());
    }
}

/// The second of three rounds cannot be moved: what is left is not converted again over the whole match.
#[cfg(windows)]
#[test]
fn half_moved_rounds_do_not_replace_the_match() {
    use std::os::windows::fs::OpenOptionsExt;
    let w = world("halfmoved", json!({}));
    w.lib.change_settings(&json!({ "replays": { "games": { "r6": { "convert": true, "after": "move" } } } })).unwrap();
    std::thread::sleep(Duration::from_millis(20));
    let m = rounds(&w, "Match-whole-half");
    // Readable by all, but not to be taken away.
    let held = std::fs::OpenOptions::new().read(true).share_mode(1).open(m.join("whole-Match-whole-half-R02.rec")).unwrap();
    jobs::start(&w.lib);
    run(&w.lib);
    assert!(!m.join("whole-Match-whole-half-R01.rec").exists() && m.join("whole-Match-whole-half-R02.rec").exists());
    drop(held);
    for _ in 0..3 {
        run(&w.lib);
    }
    let n: i64 = w.lib.reader().unwrap().query_row("SELECT count(*) FROM jobs", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 1, "never converted from the half that is left");
}

/// One round of a match picked by hand is converted with its whole match: alone it would take the match's place.
#[test]
fn a_round_picked_by_hand_converts_its_match() {
    let w = world("oneround", json!({}));
    jobs::start(&w.lib);
    let m = rounds(&w, "Match-whole-one");
    let files: Vec<PathBuf> = (1..4).map(|k| m.join(format!("whole-Match-whole-one-R0{k}.rec"))).collect();
    let ids = heat3d_library::scan::add_files(&w.lib, &files).unwrap();
    let q = jobs::queue_convert(&w.lib, &[ids[2], ids[1]], false).unwrap();
    assert_eq!((q["queued"].as_i64(), q["skipped"][0]["reason"].as_str()), (Some(1), Some("in the queue")), "{q}");
    wait_jobs(&w.lib);
    assert_eq!(all_matches(&w), 1);
    let b = std::fs::read(w.dir.join("lib/Matches/Rainbow Six Siege/fake_map/Match-whole-one.3dheat")).unwrap();
    let man = heat3d_core::container::Container::open(&b).unwrap().manifest;
    assert_eq!(man["extensions"]["3dheat/made-from"]["replay"].as_array().map(Vec::len), Some(3));
}

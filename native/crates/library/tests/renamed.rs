//! A renamed or moved file keeps its item in the catalogue: its rating, label,
//! note, tags and collections. Found by its content, never by its name.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use heat3d_library::{db, normal_path, scan, testkit, Library, Settings};
use serde_json::{json, Value};

fn write(p: &Path, match_name: &str) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, testkit::container("cs2", "de_test", match_name, "fake-converter", "0.1.0")).unwrap();
}

/// `a/b` under a folder, spelled as this system spells it.
fn at(dir: &Path, name: &str) -> PathBuf {
    name.split('/').fold(dir.to_path_buf(), |p, n| p.join(n))
}

fn rename(a: &Path, b: &Path) {
    std::fs::create_dir_all(b.parent().unwrap()).unwrap();
    std::fs::rename(a, b).unwrap();
}

struct Lib {
    lib: Arc<Library>,
    root: i64,
    files: PathBuf,
    /// The folder of all of it, spelled as the catalogue spells it.
    dir: PathBuf,
    _tmp: tempfile::TempDir,
}

fn library(names: &[&str]) -> Lib {
    let tmp = tempfile::tempdir().unwrap();
    // A temp folder may come with a short 8.3 name (`RUNNER~1`); the catalogue keeps the real one.
    let dir = normal_path(tmp.path());
    let files = dir.join("files");
    std::fs::create_dir_all(&files).unwrap();
    for n in names {
        write(&at(&files, n), n);
    }
    let lib = Library::start(&dir.join("data")).unwrap();
    let root = lib.add_root(&files, false).unwrap();
    lib.scan_now(root).unwrap();
    Lib { lib, root, files, dir, _tmp: tmp }
}

impl Lib {
    /// (id, missing) by path; None where the catalogue has no such file.
    fn at(&self, p: &Path) -> Option<(i64, bool)> {
        self.lib.reader().unwrap().query_row("SELECT id, missing FROM items WHERE path = ?1", [p.to_string_lossy()], |r| Ok((r.get(0)?, r.get::<_, i64>(1)? != 0))).ok()
    }
    fn id(&self, name: &str) -> i64 {
        self.at(&at(&self.files, name)).unwrap_or_else(|| panic!("{name} not in the catalogue")).0
    }
    fn count(&self) -> i64 {
        self.lib.reader().unwrap().query_row("SELECT count(*) FROM items", [], |r| r.get(0)).unwrap()
    }
    fn detail(&self, id: i64) -> Value {
        db::detail(&self.lib.reader().unwrap(), id).unwrap().unwrap()
    }
    fn rate(&self, id: i64, rating: i64) {
        db::edit(&mut self.lib.writer().unwrap(), &db::Edit { ids: vec![id], rating: Some(rating), ..Default::default() }).unwrap();
    }
}

#[test]
fn a_renamed_file_keeps_what_the_user_set() {
    let l = library(&["de_test/m80-vs-x-m1-test.3dheat", "other.3dheat"]);
    let id = l.id("de_test/m80-vs-x-m1-test.3dheat");
    db::edit(
        &mut l.lib.writer().unwrap(),
        &db::Edit { ids: vec![id], rating: Some(4), flag: Some(1), label: Some(Some("red".into())), note: Some(Some("watch the eco".into())), add_tags: vec!["retake".into()], ..Default::default() },
    )
    .unwrap();
    let col = db::create_collection(&l.lib.writer().unwrap(), "Final", None, &[id]).unwrap();

    // Another folder and another name, as the naming of converted matches does it.
    let to = at(&l.files, "Test/Test_Competitive_Pro_M80-vs-X_a1b2c3-m1.3dheat");
    rename(&at(&l.files, "de_test/m80-vs-x-m1-test.3dheat"), &to);
    l.lib.scan_now(l.root).unwrap();
    assert_eq!(l.at(&to), Some((id, false)));
    assert_eq!(l.count(), 2); // no second item, no missing one
    let d = l.detail(id);
    assert_eq!((d["rating"].as_i64(), d["flag"].as_i64(), d["label"].as_str(), d["note"].as_str()), (Some(4), Some(1), Some("red"), Some("watch the eco")));
    assert_eq!(d["name"], "Test_Competitive_Pro_M80-vs-X_a1b2c3-m1.3dheat");
    assert_eq!(d["tags"], json!(["retake"]));
    let inside: i64 = l.lib.reader().unwrap().query_row("SELECT count(*) FROM collection_items WHERE collection = ?1 AND item = ?2", [col, id], |r| r.get(0)).unwrap();
    assert_eq!(inside, 1);
    // Found by its new name.
    let f = db::Filter { q: "Competitive".into(), ..Default::default() };
    assert_eq!(db::list(&l.lib.reader().unwrap(), &f, "name", false, 0, 10).unwrap().0, 1);
}

#[test]
fn a_name_that_only_changes_its_case_is_a_rename() {
    let l = library(&["one.3dheat"]);
    let id = l.id("one.3dheat");
    l.rate(id, 3);
    rename(&at(&l.files, "one.3dheat"), &at(&l.files, "One.3dheat"));
    l.lib.scan_now(l.root).unwrap();
    assert_eq!((l.at(&at(&l.files, "One.3dheat")), l.count()), (Some((id, false)), 1));
}

#[test]
fn a_copy_is_an_item_of_its_own() {
    let l = library(&["one.3dheat"]);
    let id = l.id("one.3dheat");
    l.rate(id, 5);
    std::fs::copy(at(&l.files, "one.3dheat"), at(&l.files, "two.3dheat")).unwrap();
    l.lib.scan_now(l.root).unwrap();
    assert_eq!((l.id("one.3dheat"), l.count()), (id, 2));
    assert_eq!(l.detail(l.id("two.3dheat"))["rating"], 0);
}

#[test]
fn equal_files_renamed_together_stay_as_many_items() {
    let l = library(&["a/x.3dheat"]);
    std::fs::create_dir_all(at(&l.files, "b")).unwrap();
    std::fs::copy(at(&l.files, "a/x.3dheat"), at(&l.files, "b/y.3dheat")).unwrap();
    l.lib.scan_now(l.root).unwrap();
    let ids = [l.id("a/x.3dheat"), l.id("b/y.3dheat")];
    l.rate(ids[0], 2);
    l.rate(ids[1], 4);
    rename(&at(&l.files, "a/x.3dheat"), &at(&l.files, "new/x.3dheat"));
    rename(&at(&l.files, "b/y.3dheat"), &at(&l.files, "new/y.3dheat"));
    l.lib.scan_now(l.root).unwrap();
    // Each by the name it kept.
    assert_eq!([l.id("new/x.3dheat"), l.id("new/y.3dheat")], ids);
    assert_eq!(l.count(), 2);
}

#[test]
fn a_file_moved_to_another_folder_of_the_library_and_one_that_comes_back() {
    let l = library(&["one.3dheat", "two.3dheat"]);
    let (one, two) = (l.id("one.3dheat"), l.id("two.3dheat"));
    l.rate(one, 1);
    l.rate(two, 2);
    // Into a second folder, which is scanned before the first one notices.
    let other = l.dir.join("other");
    rename(&at(&l.files, "one.3dheat"), &other.join("uno.3dheat"));
    let r2 = l.lib.add_root(&other, false).unwrap();
    l.lib.scan_now(r2).unwrap();
    l.lib.scan_now(l.root).unwrap();
    assert_eq!(l.at(&other.join("uno.3dheat")), Some((one, false)));
    // Gone for a while (missing), then back under another name.
    let away = l.dir.join("away.3dheat");
    rename(&at(&l.files, "two.3dheat"), &away);
    l.lib.scan_now(l.root).unwrap();
    assert_eq!(l.at(&at(&l.files, "two.3dheat")), Some((two, true)));
    rename(&away, &at(&l.files, "dos.3dheat"));
    // A converter's output is added on its own, without a scan of the folder.
    assert_eq!(scan::add_files(&l.lib, &[at(&l.files, "dos.3dheat")]).unwrap(), [two]);
    assert_eq!((l.at(&at(&l.files, "dos.3dheat")), l.count()), (Some((two, false)), 2));
}

#[test]
fn a_folder_that_is_away_gives_nothing_up() {
    let l = library(&["one.3dheat"]);
    let id = l.id("one.3dheat");
    l.rate(id, 5);
    // The drive is unplugged; the same file lies in another folder.
    let other = l.dir.join("other");
    std::fs::create_dir_all(&other).unwrap();
    std::fs::copy(at(&l.files, "one.3dheat"), other.join("one.3dheat")).unwrap();
    let away = l.dir.join("unplugged");
    std::fs::rename(&l.files, &away).unwrap();
    let r2 = l.lib.add_root(&other, false).unwrap();
    l.lib.scan_now(r2).unwrap();
    std::fs::rename(&away, &l.files).unwrap();
    l.lib.scan_now(l.root).unwrap();
    assert_eq!((l.id("one.3dheat"), l.count()), (id, 2));
    assert_eq!(l.detail(id)["rating"], 5);
}

/// Another way to the same folder: a junction (Windows, as model packs are kept elsewhere), a symlink.
fn link(target: &Path, at: &Path) {
    #[cfg(windows)]
    {
        // mklink takes a / in a path for a switch.
        let (at, target): (PathBuf, PathBuf) = (at.components().collect(), target.components().collect());
        assert!(std::process::Command::new("cmd").arg("/C").arg("mklink").arg("/J").arg(at).arg(target).output().unwrap().status.success());
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, at).unwrap();
}

#[test]
fn a_folder_reached_through_a_link_keeps_what_the_user_set() {
    let l = library(&[]);
    let (real, linked) = (l.dir.join("on another drive"), l.dir.join("linked"));
    write(&real.join("one.3dheat"), "one");
    link(&real, &linked);
    let root = l.lib.add_root(&linked, false).unwrap();
    l.lib.scan_now(root).unwrap();
    let id = l.at(&real.join("one.3dheat")).unwrap().0;
    l.rate(id, 3);
    // Renamed through the link, found by a scan; renamed again and added by itself, as a conversion does it.
    rename(&linked.join("one.3dheat"), &linked.join("uno.3dheat"));
    l.lib.scan_now(root).unwrap();
    assert_eq!((l.at(&real.join("uno.3dheat")), l.count()), (Some((id, false)), 1));
    rename(&linked.join("uno.3dheat"), &linked.join("eins.3dheat"));
    assert_eq!(scan::add_files(&l.lib, &[linked.join("eins.3dheat")]).unwrap(), [id]);
    l.lib.scan_now(root).unwrap();
    assert_eq!((l.at(&real.join("eins.3dheat")), l.count()), (Some((id, false)), 1));
    assert_eq!(l.detail(id)["rating"], 3);
}

#[test]
fn a_file_moved_into_a_library_folder_behind_a_link_stays_one_item() {
    let l = library(&["one.3dheat"]);
    let id = l.id("one.3dheat");
    l.rate(id, 2);
    let (real, linked) = (l.dir.join("on another drive"), l.dir.join("linked"));
    std::fs::create_dir_all(&real).unwrap();
    link(&real, &linked);
    l.lib.set_settings(Settings { library_dir: linked.clone(), ..Default::default() }).unwrap();
    let root = l.lib.add_root(&linked, false).unwrap();
    assert_eq!(l.lib.move_into_library(&[id]).unwrap()["moved"], 1);
    l.lib.scan_now(root).unwrap();
    l.lib.scan_now(l.root).unwrap();
    assert_eq!((l.at(&real.join("cs2").join("one.3dheat")), l.count()), (Some((id, false)), 1));
    assert_eq!(l.detail(id)["rating"], 2);
}

/// A folder that is one item (a model pack, a Watcher session) has a fingerprint too.
#[test]
fn a_renamed_pack_or_session_keeps_what_the_user_set() {
    let l = library(&[]);
    let pack = |name: &str, size: usize| {
        let d = at(&l.files, "model-packs").join(name);
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("index.json"), json!({ "units": [size] }).to_string()).unwrap();
        std::fs::write(d.join("tank.glb"), vec![7u8; size]).unwrap();
        d
    };
    let session = |name: &str, game: &str| {
        let d = at(&l.files, "sessions").join(name);
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("meta.json"), json!({ "game": game, "started": 1 }).to_string()).unwrap();
        std::fs::write(d.join("events.jsonl"), "{}\n").unwrap();
        d
    };
    let (a, b) = (pack("one", 100), pack("two", 200));
    let (c, d) = (session("2026-01-01 a", "iracing"), session("2026-01-02 b", "dcs"));
    l.lib.scan_now(l.root).unwrap();
    let ids: Vec<i64> = [&a, &b, &c, &d].iter().map(|p| l.at(p).unwrap().0).collect();
    // As a catalogue from before the fingerprints has them: the next scan adds them.
    l.lib.writer().unwrap().execute("UPDATE items SET qhash = NULL", []).unwrap();
    l.lib.scan_now(l.root).unwrap();
    for (k, id) in ids.iter().enumerate() {
        l.rate(*id, k as i64 + 1);
    }
    let to: Vec<PathBuf> = [&a, &b, &c, &d].iter().map(|p| p.with_file_name(format!("{} new", p.file_name().unwrap().to_string_lossy()))).collect();
    for (from, to) in [&a, &b, &c, &d].iter().zip(&to) {
        rename(from, to);
    }
    l.lib.scan_now(l.root).unwrap();
    for (k, p) in to.iter().enumerate() {
        assert_eq!(l.at(p), Some((ids[k], false)), "{}", p.display());
        assert_eq!(l.detail(ids[k])["rating"], k as i64 + 1);
    }
    assert_eq!(l.count(), 4);
    // A copy of a pack is an item of its own, and no "duplicate file" to clean up.
    let copy = to[0].with_file_name("copy");
    std::fs::create_dir_all(&copy).unwrap();
    for f in ["index.json", "tank.glb"] {
        std::fs::copy(to[0].join(f), copy.join(f)).unwrap();
    }
    l.lib.scan_now(l.root).unwrap();
    assert_eq!(l.count(), 5);
    assert_eq!(db::duplicates(&l.lib.reader().unwrap(), 10).unwrap()["groups"], json!([]));
}

#[test]
fn a_linked_folder_inside_a_library_folder_is_scanned() {
    let l = library(&["here.3dheat"]);
    let far = l.dir.join("on another drive");
    write(&at(&far, "deep/one.3dheat"), "one");
    link(&far, &l.files.join("linked"));
    link(&far.join("deep"), &l.files.join("again")); // the same files once more
    link(&l.files, &far.join("round")); // and back: a circle
    let pack = at(&l.dir, "models/tanks");
    std::fs::create_dir_all(&pack).unwrap();
    std::fs::write(pack.join("index.json"), "{}").unwrap();
    std::fs::create_dir_all(l.files.join("model-packs")).unwrap();
    link(&pack, &at(&l.files, "model-packs/tanks"));
    l.lib.scan_now(l.root).unwrap();
    // By their real paths, each once.
    let (id, gone) = l.at(&at(&far, "deep/one.3dheat")).unwrap();
    assert!(!gone && l.count() == 3, "{}", l.count());
    assert_eq!(l.detail(l.at(&pack).unwrap().0)["kind"], "models");
    l.rate(id, 4);
    // Scanned again nothing changes, nothing is read again.
    assert_eq!(l.lib.scan_now(l.root).unwrap().changed, 0);
    rename(&at(&far, "deep/one.3dheat"), &at(&far, "deep/uno.3dheat"));
    l.lib.scan_now(l.root).unwrap();
    assert_eq!((l.at(&at(&far, "deep/uno.3dheat")), l.detail(id)["rating"].as_i64()), (Some((id, false)), Some(4)));
    // A folder of the library that is linked from another one stays with its own.
    let own = l.lib.add_root(&far, false).unwrap();
    l.lib.scan_now(own).unwrap();
    l.lib.scan_now(l.root).unwrap();
    l.lib.scan_now(own).unwrap();
    assert_eq!((l.at(&at(&far, "deep/uno.3dheat")), l.count()), (Some((id, false)), 3));
    // The link is taken away: what it led to is gone from this folder.
    std::fs::remove_dir(at(&l.files, "model-packs/tanks")).or_else(|_| std::fs::remove_file(at(&l.files, "model-packs/tanks"))).unwrap();
    l.lib.scan_now(l.root).unwrap();
    assert!(l.at(&pack).unwrap().1 && pack.join("index.json").is_file());
}

/// Two loose matches of one name moved into the library folder: each keeps its own side files, and what only shares
/// the name (a replay beside it) stays an item where it was.
#[test]
fn side_files_go_along_and_replace_nothing() {
    let l = library(&[]);
    for d in ["one", "two"] {
        let p = at(&l.files, d);
        std::fs::create_dir_all(&p).unwrap();
        std::fs::write(p.join("m.parquet"), testkit::table(&["Ann"], if d == "one" { 60 } else { 90 }, None)).unwrap();
        std::fs::write(p.join("m.match.json"), format!("{{\"of\":\"{d}\"}}")).unwrap();
    }
    std::fs::write(at(&l.files, "one/m.wrpl"), b"a replay").unwrap();
    let into = l.dir.join("lib");
    l.lib.change_settings(&json!({ "libraryDir": into })).unwrap();
    l.lib.scan_now(l.root).unwrap();
    let ids = [l.id("one/m.parquet"), l.id("two/m.parquet")];
    let game: Option<String> = l.lib.reader().unwrap().query_row("SELECT game FROM items WHERE id = ?1", [ids[0]], |r| r.get(0)).unwrap();
    assert_eq!(l.lib.move_into_library(&ids).unwrap()["moved"], 2);
    let dir = into.join(game.as_deref().unwrap_or("other"));
    let of = |n: &str| std::fs::read_to_string(dir.join(n)).unwrap_or_else(|e| format!("{n}: {e}"));
    assert_eq!((of("m.match.json").as_str(), of("m (1).match.json").as_str()), ("{\"of\":\"one\"}", "{\"of\":\"two\"}"));
    assert!(at(&l.files, "one/m.wrpl").is_file());
}

/// A watched folder whose name begins like another's holds nothing of it.
#[test]
fn folders_of_a_like_name_are_kept_apart() {
    let l = library(&["a.3dheat"]);
    let (short, long) = (l.dir.join("Rep"), l.dir.join("Replays"));
    std::fs::create_dir_all(&short).unwrap();
    let other = l.lib.add_root(&short, false).unwrap();
    l.lib.change_settings(&json!({ "libraryDir": long })).unwrap();
    let id = l.id("a.3dheat");
    l.lib.move_into_library(&[id]).unwrap();
    l.lib.scan_now(other).unwrap();
    let missing: bool = l.lib.reader().unwrap().query_row("SELECT missing FROM items WHERE id = ?1", [id], |r| r.get(0)).unwrap();
    assert!(!missing, "the file is there, in a folder of its own");
}

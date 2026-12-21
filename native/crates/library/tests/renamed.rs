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
    assert!(std::process::Command::new("cmd").arg("/C").arg("mklink").arg("/J").arg(at).arg(target).output().unwrap().status.success());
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

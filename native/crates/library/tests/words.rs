//! The mode and the type of a match: the same words whether its file has the
//! converters' name (`<Map>_<Mode>_<Type>_<id>`) or an older one, a catalogue
//! from before they were kept, and the groups that open together. Everything
//! here is made up.

use std::path::{Path, PathBuf};

use heat3d_library::db::{self, Filter};
use heat3d_library::{naming, testkit, Library};
use serde_json::{json, Value};

/// `match_name.py`'s own answers for made-up matches of every game.
#[test]
fn the_words_are_those_of_the_file_names() {
    let all: Vec<Value> = serde_json::from_str(include_str!("match-words.json")).unwrap();
    assert!(all.len() > 60);
    for c in all {
        let s = |v: &Value| v.as_str().map(str::to_owned);
        let doc = &c["doc"];
        let map = s(&doc["map"]);
        let got = naming::describe(c["game"].as_str(), c["source"].as_str().unwrap(), &naming::facts(doc), c["man"]["mode"].as_str(), map.as_deref(), &c["meta"]);
        assert_eq!(got, (s(&c["mode"]), s(&c["type"])), "{c}");
    }
}

fn write(p: &Path, b: &[u8]) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, b).unwrap();
}

fn doc(rank: i64) -> Value {
    json!({ "format": "heat3d-cs2-match", "map": "de_alpha", "halfLength": 12, "header": { "server_name": "Valve Counter-Strike 2" },
            "players": (0..10).map(|i| json!({ "name": format!("P{i}") })).collect::<Vec<_>>(), "profiles": { "a": { "rank": rank } } })
}

/// A container with a summary and a match document, as the converters write one.
fn container(stem: &str, rank: i64) -> Vec<u8> {
    let manifest = json!({ "format": "3dheat", "format_version": "1.0", "game": "cs2", "converter": { "name": "heat3d-cs2", "version": "1.0.0" }, "match": stem, "map": "de_alpha", "started": "2026-01-02T03:04:05Z",
        "roles": { "summary": "s.summary.json", "match": "s.match.json" }, "members": [{ "name": "s.summary.json", "role": "summary" }, { "name": "s.match.json", "role": "match" }] });
    let summary = json!({ "format": "3dheat-summary", "version": 2, "duration": 600, "players": 10, "winner": "CT" });
    testkit::zip(&[("manifest.json", manifest.to_string().as_bytes()), ("s.summary.json", summary.to_string().as_bytes()), ("s.match.json", doc(rank).to_string().as_bytes())], false)
}

struct Lib {
    lib: Library,
    root: i64,
    files: PathBuf,
    db: PathBuf,
    _dir: tempfile::TempDir,
}

fn library() -> Lib {
    let dir = tempfile::tempdir().unwrap();
    let files = dir.path().join("files");
    // Two of the rule, two with the older names, one with a pro source's `.meta.json`, one of another map.
    write(&files.join("Alpha/Alpha_Competitive_Premier_2026-01-02-match730-0001.3dheat"), &container("x", 15_000));
    write(&files.join("Alpha/Alpha_Competitive_Matchmaking_2026-01-02-match730-0002.3dheat"), &container("x", 15));
    write(&files.join("de_alpha/match730_0003.3dheat"), &container("match730_0003", 15_000));
    write(&files.join("de_alpha/match730_0004.3dheat"), &container("match730_0004", 12));
    write(&files.join("de_alpha/1234567-one-vs-two-m1-alpha.3dheat"), &container("1234567-one-vs-two-m1-alpha", 0));
    write(&files.join("de_alpha/1234567-one-vs-two-m1-alpha.meta.json"), br#"{"event": "Made Up Cup 2026", "tags": ["pro"]}"#);
    write(&files.join("bravo/Bravo_Race_unknown-type_1.3dheat"), &testkit::container("fh5", "Bravo", "Bravo_Race_unknown-type_1", "made-up", "1"));
    let data = dir.path().join("data");
    let lib = Library::open(&data).unwrap();
    let root = lib.add_root(&files, false).unwrap();
    lib.scan_now(root).unwrap();
    let db = lib.db_path.clone();
    Lib { lib, root, files, db, _dir: dir }
}

fn count(l: &Lib, f: Filter) -> i64 {
    db::list(&l.lib.reader().unwrap(), &f, "name", false, 0, 50).unwrap().0
}

#[test]
fn new_and_old_names_say_the_same() {
    let l = library();
    let of = |t: &str| Filter { match_type: vec![t.into()], ..Default::default() };
    assert_eq!(count(&l, of("Premier")), 2, "one of each naming");
    assert_eq!(count(&l, of("Matchmaking")), 2);
    assert_eq!(count(&l, of("Pro")), 1, "the source beside the file says so");
    assert_eq!(count(&l, of("")), 1, "a type nobody told is empty, not `unknown-type`");
    assert_eq!(count(&l, Filter { mode: vec!["Competitive".into()], ..Default::default() }), 5);
    // The address' form, the counts, the record and the search.
    assert_eq!(count(&l, Filter::from_query(&[("type".into(), "Premier".into())])), 2);
    let r = l.lib.reader().unwrap();
    let fc = db::facets(&r, &of("Pro")).unwrap();
    assert_eq!(fc["type"].as_array().unwrap().len(), 4, "its own filter left out");
    let (_, rows) = db::list(&r, &of("Pro"), "name", false, 0, 5).unwrap();
    assert_eq!(serde_json::to_value(&rows[0]).unwrap()["type"], "Pro");
    assert_eq!(db::detail(&r, rows[0].id).unwrap().unwrap()["type"], "Pro");
    assert_eq!(count(&l, Filter { q: "premier".into(), ..Default::default() }), 2);
}

#[test]
fn groups_are_what_opens_together() {
    let l = library();
    let r = l.lib.reader().unwrap();
    let g = db::groups(&r, &Filter::default()).unwrap();
    let rows: Vec<(String, String, String, i64)> =
        g.iter().map(|g| (g.map.clone().unwrap_or_default(), g.mode.clone().unwrap_or_default(), g.match_type.clone().unwrap_or_default(), g.count)).collect();
    let row = |a: &str, b: &str, c: &str, n: i64| (a.to_owned(), b.to_owned(), c.to_owned(), n);
    assert_eq!(rows, vec![row("de_alpha", "Competitive", "Matchmaking", 2), row("de_alpha", "Competitive", "Premier", 2), row("de_alpha", "Competitive", "Pro", 1), row("Bravo", "Race", "", 1)]);
    // The filter narrows them.
    assert_eq!(db::groups(&r, &Filter { match_type: vec!["Pro".into()], ..Default::default() }).unwrap().len(), 1);
}

#[test]
fn a_replay_that_is_not_converted_is_in_no_group() {
    let l = library();
    write(&l.files.join("raw/one.wrpl"), b"made up");
    write(&l.files.join("raw/match730_0003.dem"), &testkit::dem("de_alpha", "csgo", 60.0));
    l.lib.scan_now(l.root).unwrap();
    assert_eq!(count(&l, Filter { kind: vec!["replay".into()], ..Default::default() }), 2);
    // One that is says what its match says.
    assert_eq!(count(&l, Filter { kind: vec!["replay".into()], match_type: vec!["Premier".into()], ..Default::default() }), 1);
    assert_eq!(db::groups(&l.lib.reader().unwrap(), &Filter::default()).unwrap().iter().map(|g| g.count).sum::<i64>(), 6);
}

/// A catalogue from before the type was kept: the next scan fills it in, without reading the files whole again and
/// without touching what the user set; a saved filter by an old mode word finds the same matches.
#[test]
fn an_older_catalogue_learns_the_words() {
    let l = library();
    let id = db::list(&l.lib.reader().unwrap(), &Filter { q: "match730_0003".into(), ..Default::default() }, "name", false, 0, 5).unwrap().1[0].id;
    {
        let c = l.lib.writer().unwrap();
        c.execute_batch("UPDATE items SET mode = 'old word', type = NULL, typed = 0, sha256 = 'kept', deep = 1, rating = 4;").unwrap();
        db::create_collection(&c, "Saved", Some(&Filter { mode: vec!["old word".into()], ..Default::default() }), &[]).unwrap();
    }
    let s = l.lib.scan_now(l.root).unwrap();
    assert_eq!(s.changed, 0, "no file was read as a new one");
    assert_eq!(count(&l, Filter { match_type: vec!["Premier".into()], ..Default::default() }), 2);
    let d = db::detail(&l.lib.reader().unwrap(), id).unwrap().unwrap();
    assert_eq!((d["mode"].as_str(), d["type"].as_str(), d["rating"].as_i64(), d["sha256"].as_str()), (Some("Competitive"), Some("Premier"), Some(4), Some("kept")));
    let cols = db::collections(&l.lib.reader().unwrap()).unwrap();
    assert_eq!(cols[0]["count"], 6, "the saved filter follows its word");
    // Once: the next scan has nothing left to ask.
    let left: i64 = l.lib.reader().unwrap().query_row("SELECT count(*) FROM items WHERE typed < 1", [], |r| r.get(0)).unwrap();
    assert_eq!(left, 0);
    // A catalogue file without the columns opens and gets them.
    let old = l.db.with_file_name("old.sqlite");
    {
        let c = db::open(&old).unwrap();
        c.execute_batch("DROP INDEX items_type; ALTER TABLE items DROP COLUMN type; ALTER TABLE items DROP COLUMN typed;").unwrap();
    }
    assert_eq!(db::open(&old).unwrap().query_row("SELECT count(*) FROM pragma_table_info('items') WHERE name IN ('type', 'typed')", [], |r| r.get::<_, i64>(0)).unwrap(), 2);
}

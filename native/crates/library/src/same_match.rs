//! Several recordings of one match, each by another player, as one entry (docs/same-match.md).
//!
//! Only what the game's own number of the match says is put together by itself: War Thunder's session, World of
//! Warships' and World of Tanks' arena. Who recorded each stands in its match document, which is read only for
//! numbers that are there more than once. A table of its own keeps it; a file that changed is looked at again.

use std::path::Path;
use std::sync::OnceLock;

use anyhow::Result;
use regex::Regex;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS same_match (
  item INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  mtime INTEGER NOT NULL,
  same TEXT,
  recorder TEXT,
  seen INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS same_match_same ON same_match(same) WHERE same IS NOT NULL;
";

/// Leaves out an entry whose match an earlier entry stands for: the same number, recorded by somebody else, and
/// itself in the listing. `listed` is the listing's conditions on `items i`; here `i` is that earlier entry.
pub fn folded(listed: &str) -> String {
    format!("i.id NOT IN (SELECT s.item FROM same_match s JOIN same_match t ON t.same = s.same AND t.recorder <> s.recorder AND t.item < s.item \
        JOIN items i ON i.id = t.item WHERE i.missing = 0 AND {listed})")
}

/// The game's own number of a match, from the game and the match's name in the container. As `gameMatchId` in
/// `src/samematch/facts.ts` reads it.
pub fn number(game: &str, name: &str) -> Option<String> {
    static HEX: OnceLock<Regex> = OnceLock::new();
    static LONG: OnceLock<Regex> = OnceLock::new();
    let hex = HEX.get_or_init(|| Regex::new(r"(?i)(?:^|[_-])([0-9a-f]{15,16})(?:$|[_\-.])").expect("a pattern"));
    let long = LONG.get_or_init(|| Regex::new(r"(?:^|[_-])(\d{12,20})(?:$|[_\-.])").expect("a pattern"));
    let g = game.to_lowercase();
    let at = if g.contains("warthunder") || g.contains("war thunder") {
        hex
    } else if ["warships", "wows", "tanks", "wot"].iter().any(|w| g.contains(w)) {
        long
    } else {
        return None;
    };
    at.captures(name).map(|c| format!("{g}|{}", c[1].to_lowercase()))
}

/// The player a match document names as the one who recorded it. As `src/match/recorder.ts`.
pub fn recorder(doc: &Value) -> Option<String> {
    let name = |v: Option<&Value>| v.and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned);
    if let Some(n) = name(doc.get("recorder")) {
        return Some(n);
    }
    let players = doc.get("players")?.as_array()?;
    if let Some(p) = players.iter().find(|p| p.get("own").and_then(Value::as_bool) == Some(true)) {
        if let Some(n) = name(p.get("name")) {
            return Some(n);
        }
    }
    let text = |v: &Value| v.as_str().map(str::to_owned).or_else(|| v.is_number().then(|| v.to_string()));
    let id = doc.get("authorUserId").and_then(text).filter(|s| !s.is_empty())?;
    name(players.iter().find(|p| p.get("userId").and_then(text).as_deref() == Some(id.as_str()))?.get("name"))
}

/// A converted match's document: in its container, or beside its table.
fn document(path: &Path) -> Option<Value> {
    if path.extension().is_some_and(|e| e.eq_ignore_ascii_case("3dheat")) {
        let file = std::fs::File::open(path).ok()?;
        // SAFETY: read-only map; a file changed while mapped gives wrong bytes, not unsafety in practice.
        let map = unsafe { memmap2::Mmap::map(&file).ok()? };
        let c = heat3d_core::container::Container::open(&map).ok()?;
        let members = c.manifest.get("members")?.as_array()?;
        let e = c.entry(members.iter().find(|m| m.get("role").and_then(Value::as_str) == Some("match"))?.get("name")?.as_str()?)?;
        if e.size > 96 << 20 {
            return None;
        }
        return serde_json::from_slice(&heat3d_core::container::member_bytes(&map, e).ok()?).ok();
    }
    serde_json::from_slice(&std::fs::read(path.with_extension("match.json")).ok()?).ok()
}

/// Notes the matches that are new or changed since the last time.
pub fn refresh(c: &Connection) -> Result<()> {
    let mut st = c.prepare("SELECT i.id, i.mtime, coalesce(i.game, ''), coalesce(i.match_id, i.name) FROM items i LEFT JOIN same_match s ON s.item = i.id WHERE i.kind = 'match' AND i.missing = 0 AND (s.item IS NULL OR s.mtime <> i.mtime)")?;
    let fresh: Vec<(i64, i64, String, String)> = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?.collect::<rusqlite::Result<_>>()?;
    let mut put = c.prepare_cached("INSERT INTO same_match(item, mtime, same, recorder, seen) VALUES (?1, ?2, ?3, NULL, 0) ON CONFLICT(item) DO UPDATE SET mtime = excluded.mtime, same = excluded.same, recorder = NULL, seen = 0")?;
    for (id, mtime, game, name) in &fresh {
        put.execute(params![id, mtime, number(game, name)])?;
    }
    // Whoever recorded a match nobody else did does not matter: those documents stay unread.
    let mut st = c.prepare("SELECT s.item, i.path FROM same_match s JOIN items i ON i.id = s.item WHERE s.seen = 0 AND i.missing = 0 AND s.same IN (SELECT same FROM same_match WHERE same IS NOT NULL GROUP BY same HAVING count(*) > 1)")?;
    let open: Vec<(i64, String)> = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
    let mut said = c.prepare_cached("UPDATE same_match SET recorder = ?1, seen = 1 WHERE item = ?2")?;
    for (id, path) in &open {
        said.execute(params![document(Path::new(path)).as_ref().and_then(recorder), id])?;
    }
    Ok(())
}

/// The other players' recordings of an entry's match, one a player, for opening them together.
pub fn others(c: &Connection, id: i64) -> Result<Vec<i64>> {
    let mine: Option<(String, String)> = c.query_row("SELECT same, recorder FROM same_match WHERE item = ?1 AND same IS NOT NULL AND recorder IS NOT NULL", params![id], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
    let Some((same, by)) = mine else { return Ok(Vec::new()) };
    let mut st = c.prepare_cached("SELECT min(t.item) FROM same_match t JOIN items o ON o.id = t.item AND o.missing = 0 WHERE t.same = ?1 AND t.recorder IS NOT NULL AND t.recorder <> ?2 GROUP BY t.recorder ORDER BY 1")?;
    let out = st.query_map(params![same, by], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{self, Filter};
    use serde_json::json;

    fn put(c: &mut Connection, dir: &Path, name: &str, game: &str, recorder: Option<&str>) -> i64 {
        let path = dir.join(format!("{name}.parquet"));
        std::fs::write(&path, b"x").unwrap();
        let doc = recorder.map_or(json!({}), |r| json!({ "recorder": r }));
        std::fs::write(path.with_extension("match.json"), doc.to_string()).unwrap();
        let meta = crate::meta::Meta { game: Some(game.into()), match_id: Some(name.into()), ..Default::default() };
        db::upsert(c, &[db::Scanned { path: path.to_string_lossy().into_owned(), root: None, kind: "match", format: "parquet", name: format!("{name}.parquet"), size: 1, mtime: 5, qhash: None, sha256: None, meta, thumb: None, error: None }]).unwrap()[0]
    }

    #[test]
    fn numbers_are_the_games_own() {
        assert_eq!(number("warthunder", "map_2026.01.02_0123456789abcdef").as_deref(), Some("warthunder|0123456789abcdef"));
        assert_eq!(number("worldofwarships", "1234567890123456-778899").as_deref(), Some("worldofwarships|1234567890123456"));
        assert_eq!(number("worldofwarships", "2026-01-02"), None);
        // A file's name of any other game says nothing.
        assert_eq!(number("readyornot", "1234567890123456"), None);
    }

    #[test]
    fn who_recorded_it() {
        assert_eq!(recorder(&json!({ "recorder": "Ann" })).as_deref(), Some("Ann"));
        assert_eq!(recorder(&json!({ "players": [{ "name": "Ben" }, { "name": "Ann", "own": true }] })).as_deref(), Some("Ann"));
        assert_eq!(recorder(&json!({ "authorUserId": 7, "players": [{ "name": "Ben", "userId": "7" }] })).as_deref(), Some("Ben"));
        assert_eq!(recorder(&json!({ "author": "[TAG] Ann" })), None);
    }

    #[test]
    fn two_players_recordings_are_one_entry_copies_and_strangers_are_not() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = db::open(&dir.path().join("library.sqlite")).unwrap();
        let wows = "worldofwarships";
        let a = put(&mut c, dir.path(), "1234567890123456", wows, Some("Ann"));
        let b = put(&mut c, dir.path(), "1234567890123456-2", wows, Some("Ben"));
        // Converted twice, a recording by nobody known, another game: each its own entry.
        let twice = put(&mut c, dir.path(), "2234567890123456", wows, Some("Ann"));
        let again = put(&mut c, dir.path(), "2234567890123456-2", wows, Some("Ann"));
        let server = put(&mut c, dir.path(), "3234567890123456", wows, None);
        let server2 = put(&mut c, dir.path(), "3234567890123456-2", wows, None);
        let ron = put(&mut c, dir.path(), "1234567890123456_x", "readyornot", Some("Ben"));
        refresh(&c).unwrap();
        let fold = Filter { fold: Some(true), ..Default::default() };
        let listed = |c: &Connection, f: &Filter| {
            let (n, rows) = db::list(c, f, "name", false, 0, 50).unwrap();
            assert_eq!(n as usize, rows.len());
            let mut l: Vec<(i64, i64)> = rows.iter().map(|r| (r.id, r.recordings)).collect();
            l.sort();
            l
        };
        assert_eq!(listed(&c, &fold), vec![(a, 2), (twice, 1), (again, 1), (server, 1), (server2, 1), (ron, 1)]);
        assert_eq!(listed(&c, &Filter::default()).len(), 7);
        assert_eq!(others(&c, a).unwrap(), vec![b]);
        assert_eq!(others(&c, b).unwrap(), vec![a]);
        assert!(others(&c, twice).unwrap().is_empty());
        // Where only the second is listed, it is there: its folder, its stars, its tag, its name.
        c.execute_batch("INSERT INTO roots(id, path, added) VALUES (1, 'one', 0), (2, 'two', 0)").unwrap();
        c.execute("UPDATE items SET root = CASE id WHEN ?1 THEN 2 ELSE 1 END", params![b]).unwrap();
        db::edit(&mut c, &db::Edit { ids: vec![b], rating: Some(5), add_tags: vec!["best".into()], ..Default::default() }).unwrap();
        for (what, f) in [
            ("folder", Filter { root: Some(2), ..fold.clone() }),
            ("stars", Filter { rating: Some(4), ..fold.clone() }),
            ("tag", Filter { tag: vec!["best".into()], ..fold.clone() }),
        ] {
            assert_eq!(listed(&c, &f), vec![(b, 2)], "{what}");
        }
        db::edit(&mut c, &db::Edit { ids: vec![a], rating: Some(4), ..Default::default() }).unwrap();
        assert_eq!(listed(&c, &Filter { rating: Some(4), ..fold.clone() }), vec![(a, 2)]);
        // The first one's file gone: the other stands for the match.
        c.execute("UPDATE items SET missing = 1 WHERE id = ?1", params![a]).unwrap();
        assert_eq!(listed(&c, &Filter { missing: Some(false), ..fold.clone() })[0], (b, 1));
        c.execute("UPDATE items SET missing = 0 WHERE id = ?1", params![a]).unwrap();
        // Converted anew, now naming the same recorder: looked at again.
        std::fs::write(dir.path().join("1234567890123456-2.match.json"), json!({ "recorder": "Ann" }).to_string()).unwrap();
        c.execute("UPDATE items SET mtime = 6 WHERE id = ?1", params![b]).unwrap();
        refresh(&c).unwrap();
        assert_eq!(listed(&c, &fold).len(), 7);
    }
}

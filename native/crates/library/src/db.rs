//! The catalogue: one SQLite file, local only. Items reference files where
//! they lie; nothing is copied or moved unless the user asks. Filtering,
//! facets, search and sorting run in SQL with indexes, so 100k+ items answer
//! in milliseconds.

use std::path::Path;

use anyhow::{Context, Result};
use rusqlite::types::Value as Sql;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::meta::Meta;

pub const SCHEMA_VERSION: i64 = 1;
/// Bumped when the level reader names levels differently: the catalogue's levels are then read again.
const LEVELS_READ: &str = "2";

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS roots (
  id INTEGER PRIMARY KEY,
  path TEXT UNIQUE NOT NULL,
  watch INTEGER NOT NULL DEFAULT 1,
  added INTEGER NOT NULL,
  last_scan INTEGER,
  scan_ms INTEGER,
  online INTEGER NOT NULL DEFAULT 1,
  files INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY,
  path TEXT UNIQUE NOT NULL,
  root INTEGER REFERENCES roots(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  format TEXT NOT NULL,
  name TEXT NOT NULL,
  title TEXT,
  game TEXT,
  map TEXT,
  mode TEXT,
  started INTEGER,
  duration REAL,
  players INTEGER,
  teams TEXT,
  outcome TEXT,
  game_version TEXT,
  converter TEXT,
  converter_version TEXT,
  match_id TEXT,
  stem TEXT,
  source_name TEXT,
  extra TEXT,
  size INTEGER NOT NULL,
  mtime INTEGER NOT NULL,
  qhash TEXT,
  sha256 TEXT,
  has_thumb INTEGER NOT NULL DEFAULT 0,
  deep INTEGER NOT NULL DEFAULT 0,
  rating INTEGER NOT NULL DEFAULT 0,
  flag INTEGER NOT NULL DEFAULT 0,
  label TEXT,
  note TEXT,
  missing INTEGER NOT NULL DEFAULT 0,
  added INTEGER NOT NULL,
  scanned INTEGER NOT NULL,
  error TEXT,
  source INTEGER REFERENCES items(id) ON DELETE SET NULL,
  conv TEXT
);
CREATE INDEX IF NOT EXISTS items_game ON items(game, map);
CREATE INDEX IF NOT EXISTS items_map ON items(map);
CREATE INDEX IF NOT EXISTS items_started ON items(started);
CREATE INDEX IF NOT EXISTS items_kind ON items(kind);
CREATE INDEX IF NOT EXISTS items_qhash ON items(qhash);
CREATE INDEX IF NOT EXISTS items_sha ON items(sha256);
CREATE INDEX IF NOT EXISTS items_source ON items(source);
CREATE INDEX IF NOT EXISTS items_root ON items(root);
CREATE INDEX IF NOT EXISTS items_match ON items(match_id);
CREATE INDEX IF NOT EXISTS items_stem ON items(stem);
CREATE INDEX IF NOT EXISTS items_name ON items(name);
CREATE INDEX IF NOT EXISTS items_added ON items(added);
CREATE TABLE IF NOT EXISTS players (item INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE, name TEXT NOT NULL, PRIMARY KEY (item, name)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS players_name ON players(name);
CREATE TABLE IF NOT EXISTS thumbs (item INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE, png BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS tags (id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS item_tags (item INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE, tag INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE, PRIMARY KEY (item, tag)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS item_tags_tag ON item_tags(tag);
CREATE TABLE IF NOT EXISTS collections (id INTEGER PRIMARY KEY, name TEXT NOT NULL, smart INTEGER NOT NULL DEFAULT 0, query TEXT, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS collection_items (collection INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE, item INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE, added INTEGER NOT NULL, PRIMARY KEY (collection, item)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS collection_items_item ON collection_items(item);
CREATE TABLE IF NOT EXISTS links (id INTEGER PRIMARY KEY, item INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE, kind TEXT NOT NULL, label TEXT, target TEXT, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS links_item ON links(item);
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  item INTEGER REFERENCES items(id) ON DELETE SET NULL,
  extractor TEXT NOT NULL,
  extractor_version TEXT,
  game TEXT,
  label TEXT,
  args TEXT,
  state TEXT NOT NULL,
  progress REAL,
  message TEXT,
  hint TEXT,
  log TEXT,
  outputs TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL,
  started INTEGER,
  finished INTEGER
);
CREATE INDEX IF NOT EXISTS jobs_state ON jobs(state);
CREATE INDEX IF NOT EXISTS jobs_item ON jobs(item);
CREATE TABLE IF NOT EXISTS map_status (extractor TEXT PRIMARY KEY, json TEXT NOT NULL, checked INTEGER NOT NULL);
CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(text, tokenize = 'unicode61 remove_diacritics 2');
"#;

pub fn now_ms() -> i64 {
    #[cfg(test)]
    if let Some(t) = tests::FROZEN.with(|f| f.get()) {
        return t;
    }
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// When an item was last written by a scan, an added file or a move (`scanned`), and when a scan began: the clock in
/// milliseconds, each stamp later than the one before. A scan marks missing only what nobody wrote since it began; with
/// two stamps in the same millisecond a file put back (or moved in) while a scan was at work looked unwritten and was
/// marked missing although it was there (CI 2026-12-30, Windows).
pub fn stamp() -> i64 {
    use std::sync::atomic::{AtomicI64, Ordering};
    static LAST: AtomicI64 = AtomicI64::new(0);
    let now = now_ms();
    let mut last = LAST.load(Ordering::SeqCst);
    loop {
        let next = now.max(last + 1);
        match LAST.compare_exchange_weak(last, next, Ordering::SeqCst, Ordering::SeqCst) {
            Ok(_) => return next,
            Err(seen) => last = seen,
        }
    }
}

/// Opens (and creates or migrates) the catalogue.
pub fn open(path: &Path) -> Result<Connection> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).ok();
    }
    let c = Connection::open(path).with_context(|| format!("opening the catalogue {}", path.display()))?;
    c.busy_timeout(std::time::Duration::from_secs(10))?;
    c.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -65536;")?;
    c.execute_batch(SCHEMA)?;
    // Columns added after the first release: added to an older catalogue in place.
    // `typed`: by which `naming::VERSION` the mode and type were made (0: before there were types).
    for (name, what) in [("event", "TEXT"), ("type", "TEXT"), ("typed", "INTEGER NOT NULL DEFAULT 0"), ("own", "TEXT"), ("own_file", "TEXT"), ("sides", "TEXT"), ("map_name", "TEXT")] {
        let there: bool = c.query_row("SELECT count(*) FROM pragma_table_info('items') WHERE name = ?1", params![name], |r| r.get::<_, i64>(0))? > 0;
        if !there {
            c.execute_batch(&format!("ALTER TABLE items ADD COLUMN {name} {what};"))?;
        }
    }
    // `own`: the result for the player whose library this is; `own_file`: where the file itself names that player,
    // `sides`: who played on which side, for a player the user names (`set_me`). A catalogue from before `own_file`
    // had only the file's answer in `own`.
    c.execute("UPDATE items SET own_file = own WHERE own_file IS NULL AND own IS NOT NULL AND sides IS NULL", [])?;
    // `owner`: the program that runs it (`intake::Owner`); `auto`: queued by itself, `intake`: for that replay.
    for (name, what) in [("owner", "TEXT"), ("stop", "INTEGER NOT NULL DEFAULT 0"), ("auto", "INTEGER NOT NULL DEFAULT 0"), ("intake", "TEXT")] {
        let there: bool = c.query_row("SELECT count(*) FROM pragma_table_info('jobs') WHERE name = ?1", params![name], |r| r.get::<_, i64>(0))? > 0;
        if !there {
            c.execute_batch(&format!("ALTER TABLE jobs ADD COLUMN {name} {what};"))?;
        }
    }
    c.execute_batch(crate::intake::SCHEMA)?;
    c.execute_batch(crate::same_match::SCHEMA)?;
    c.execute_batch("CREATE INDEX IF NOT EXISTS items_event ON items(event); CREATE INDEX IF NOT EXISTS items_type ON items(type);")?;
    c.execute("INSERT INTO kv(key, value) VALUES ('schema', ?1) ON CONFLICT(key) DO NOTHING", params![SCHEMA_VERSION.to_string()])?;
    // Levels read before their map was the game's own name (a DCS region is its
    // theatre's, `meta::read_level`) are read again by the next scan: they are few.
    if kv_get(&c, "levels-read").as_deref() != Some(LEVELS_READ) {
        c.execute("UPDATE items SET mtime = 0 WHERE kind = 'level'", [])?;
        kv_set(&c, "levels-read", LEVELS_READ)?;
    }
    Ok(c)
}

pub fn kv_get(c: &Connection, key: &str) -> Option<String> {
    c.query_row("SELECT value FROM kv WHERE key = ?1", params![key], |r| r.get(0)).optional().ok().flatten()
}

pub fn kv_set(c: &Connection, key: &str, value: &str) -> Result<()> {
    c.execute("INSERT INTO kv(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value", params![key, value])?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Writing items
// ---------------------------------------------------------------------------

/// A scanned file, ready to be written.
pub struct Scanned {
    pub path: String,
    pub root: Option<i64>,
    pub kind: &'static str,
    pub format: &'static str,
    pub name: String,
    pub size: i64,
    pub mtime: i64,
    pub qhash: Option<String>,
    pub sha256: Option<String>,
    pub meta: Meta,
    pub thumb: Option<Vec<u8>>,
    pub error: Option<String>,
}

/// Writes (inserts or updates) scanned items, keeping what the user set (rating, tags, notes).
pub fn upsert(c: &mut Connection, batch: &[Scanned]) -> Result<Vec<i64>> {
    let tx = c.transaction()?;
    let now = stamp();
    let mut ids = Vec::with_capacity(batch.len());
    {
        let mut up = tx.prepare_cached(
            "INSERT INTO items (path, root, kind, format, name, title, game, map, mode, started, duration, players, teams, outcome, game_version, converter, converter_version, match_id, extra, size, mtime, qhash, sha256, has_thumb, deep, missing, added, scanned, error, stem, source_name, event, type, typed, own, own_file, sides, map_name)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, 0, ?26, ?26, ?27, ?28, ?29, ?30, ?31, ?32, ?33, ?33, ?34, ?35)
             ON CONFLICT(path) DO UPDATE SET root = excluded.root, kind = excluded.kind, format = excluded.format, name = excluded.name, title = excluded.title, game = excluded.game, map = excluded.map, mode = excluded.mode,
               started = excluded.started, duration = excluded.duration, players = excluded.players, teams = excluded.teams, outcome = excluded.outcome, game_version = excluded.game_version,
               converter = excluded.converter, converter_version = excluded.converter_version, match_id = excluded.match_id, extra = excluded.extra, size = excluded.size, mtime = excluded.mtime,
               qhash = excluded.qhash, sha256 = COALESCE(excluded.sha256, CASE WHEN items.size = excluded.size AND items.mtime = excluded.mtime THEN items.sha256 END),
               has_thumb = excluded.has_thumb, deep = excluded.deep, missing = 0, scanned = excluded.scanned, error = excluded.error, stem = excluded.stem, source_name = excluded.source_name, event = excluded.event,
               type = excluded.type, typed = excluded.typed, own = excluded.own, own_file = excluded.own_file, sides = excluded.sides, map_name = excluded.map_name
             RETURNING id",
        )?;
        let mut del_players = tx.prepare_cached("DELETE FROM players WHERE item = ?1")?;
        let mut add_player = tx.prepare_cached("INSERT OR IGNORE INTO players(item, name) VALUES (?1, ?2)")?;
        let mut thumb = tx.prepare_cached("INSERT INTO thumbs(item, png) VALUES (?1, ?2) ON CONFLICT(item) DO UPDATE SET png = excluded.png")?;
        let mut del_thumb = tx.prepare_cached("DELETE FROM thumbs WHERE item = ?1")?;
        let mut add_tag = tx.prepare_cached("INSERT INTO tags(name) VALUES (?1) ON CONFLICT(name) DO NOTHING")?;
        let mut tag_item = tx.prepare_cached("INSERT OR IGNORE INTO item_tags(item, tag) SELECT ?1, id FROM tags WHERE name = ?2")?;
        for s in batch {
            let m = &s.meta;
            let teams = (!m.teams.is_empty()).then(|| serde_json::to_string(&m.teams).unwrap());
            let extra = (!m.extra.is_null()).then(|| m.extra.to_string());
            let id: i64 = up.query_row(
                params![
                    s.path, s.root, s.kind, s.format, s.name, m.title, m.game, m.map, m.mode, m.started, m.duration, m.players, teams, m.outcome, m.game_version, m.converter, m.converter_version, m.match_id, extra, s.size,
                    s.mtime, s.qhash, s.sha256, s.thumb.is_some() as i64, m.deep as i64, now, s.error, crate::meta::display_stem(std::path::Path::new(&s.path)), m.source_name, m.event,
                    m.match_type, crate::naming::VERSION, m.own, m.sides, m.map_name
                ],
                |r| r.get(0),
            )?;
            del_players.execute(params![id])?;
            for n in &m.player_names {
                add_player.execute(params![id, n])?;
            }
            // The source's tags join the user's (never taken off by a rescan).
            for t in &m.tags {
                add_tag.execute(params![t])?;
                tag_item.execute(params![id, t])?;
            }
            match &s.thumb {
                Some(png) => thumb.execute(params![id, png])?,
                None => del_thumb.execute(params![id])?,
            };
            ids.push(id);
        }
    }
    apply_me(&tx, Some(&ids))?;
    for id in &ids {
        reindex_tx(&tx, *id)?;
    }
    tx.commit()?;
    Ok(ids)
}

/// The player the user says they are, by game (the catalogue's game ids): `{"cs2": "Ann"}`. Kept once, here.
pub fn me(c: &Connection) -> std::collections::BTreeMap<String, String> {
    kv_get(c, "me").and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default()
}

/// Sets who the user is, by game, and works out the own result of every match that needs it. Returns how many
/// matches have an own result from it. A game's name in any spelling is its id (`meta::game_id`); an empty name
/// takes the game out.
pub fn set_me(c: &mut Connection, names: &std::collections::BTreeMap<String, String>) -> Result<i64> {
    let clean: std::collections::BTreeMap<String, String> = names
        .iter()
        .filter(|(g, n)| !g.trim().is_empty() && !n.trim().is_empty())
        .map(|(g, n)| (crate::kinds::game_id(g).map(str::to_owned).unwrap_or_else(|| g.trim().to_owned()), n.trim().to_owned()))
        .collect();
    let tx = c.transaction()?;
    tx.execute("INSERT INTO kv(key, value) VALUES ('me', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value", params![serde_json::to_string(&clean)?])?;
    let n = apply_me(&tx, None)?;
    tx.commit()?;
    Ok(n)
}

/// The own result of the items (all, or these) the file itself does not answer for: from the player the user named
/// for the item's game, that player's side and the winner. Never a guess: no name, a name that did not play or a
/// winner in other words leave it empty. Returns how many have a result this way.
fn apply_me(tx: &rusqlite::Transaction, ids: Option<&[i64]>) -> Result<i64> {
    let me = me(tx);
    let rows: Vec<(i64, Option<String>, String, String, Option<String>)> = {
        let sql = "SELECT id, game, outcome, sides, own FROM items WHERE own_file IS NULL AND sides IS NOT NULL AND outcome IS NOT NULL";
        let read = |r: &rusqlite::Row| -> rusqlite::Result<(i64, Option<String>, String, String, Option<String>)> { Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)) };
        match ids {
            None => {
                let mut st = tx.prepare(sql)?;
                let v = st.query_map([], read)?.collect::<rusqlite::Result<_>>()?;
                v
            }
            Some(ids) => {
                let mut st = tx.prepare_cached(&format!("{sql} AND id = ?1"))?;
                let mut v = Vec::new();
                for id in ids {
                    if let Some(row) = st.query_row(params![id], read).optional()? {
                        v.push(row);
                    }
                }
                v
            }
        }
    };
    let mut n = 0;
    let mut set = tx.prepare_cached("UPDATE items SET own = ?1 WHERE id = ?2")?;
    for (id, game, outcome, sides, old) in rows {
        let new = game.as_deref().and_then(|g| me.get(g)).and_then(|name| crate::meta::result_of(&sides, name, &outcome));
        n += new.is_some() as i64;
        if new != old {
            set.execute(params![new, id])?;
        }
    }
    Ok(n)
}

/// Renamed and moved files keep their item, so their rating, label, note, tags, collections and links stay with them:
/// a new path takes over the item of a file with the same content (fingerprint, size and format) that is not where it
/// was. `gone` says whether the file of an item (its root, its path) is no longer there; it gets the new path too. To be followed by `upsert`,
/// which refreshes what the file says. Returns the items that moved. One item goes to one new file only.
pub fn follow_moved(c: &mut Connection, batch: &[Scanned], gone: &dyn Fn(Option<i64>, &str, &str) -> bool) -> Result<Vec<i64>> {
    let tx = c.transaction()?;
    let mut moved = Vec::new();
    {
        let mut there = tx.prepare_cached("SELECT 1 FROM items WHERE path = ?1")?;
        // The item with something of the user's first, then the one of the same time and name, then the oldest.
        let mut same = tx.prepare_cached(
            "SELECT i.id, i.root, i.path, i.missing FROM items i WHERE i.qhash = ?1 AND i.size = ?2 AND i.format = ?3
             ORDER BY (i.rating <> 0 OR i.flag <> 0 OR i.label IS NOT NULL OR i.note IS NOT NULL OR EXISTS (SELECT 1 FROM collection_items ci WHERE ci.item = i.id)) DESC,
                      i.mtime = ?4 DESC, i.name = ?5 DESC, EXISTS (SELECT 1 FROM item_tags it WHERE it.item = i.id) DESC, i.id",
        )?;
        let mut go = tx.prepare_cached("UPDATE items SET path = ?1 WHERE id = ?2")?;
        for s in batch {
            let Some(q) = &s.qhash else { continue };
            if there.exists(params![s.path])? {
                continue;
            }
            let of: Vec<(i64, Option<i64>, String, bool)> =
                same.query_map(params![q, s.size, s.format, s.mtime, s.name], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get::<_, i64>(3)? != 0)))?.collect::<rusqlite::Result<_>>()?;
            let Some((id, ..)) = of.into_iter().find(|(id, root, path, missing)| !moved.contains(id) && (*missing || gone(*root, path, &s.path))) else { continue };
            go.execute(params![s.path, id])?;
            moved.push(id);
        }
    }
    tx.commit()?;
    Ok(moved)
}

/// The search text of an item: its names, map, game, mode, players, tags, note.
fn reindex_tx(c: &Connection, id: i64) -> Result<()> {
    let text: Option<String> = c
        .query_row(
            "SELECT coalesce(i.title,'') || ' ' || i.name || ' ' || coalesce(i.map,'') || ' ' || coalesce(i.game,'') || ' ' || coalesce(i.mode,'') || ' ' || coalesce(i.type,'') || ' ' || coalesce(i.outcome,'') || ' ' || coalesce(i.note,'') || ' ' || coalesce(i.event,'') || ' ' ||
                    coalesce((SELECT group_concat(j.value, ' ') FROM json_each(CASE WHEN json_valid(i.teams) THEN i.teams ELSE '[]' END) j), '') || ' ' ||
                    coalesce((SELECT group_concat(name, ' ') FROM players WHERE item = i.id), '') || ' ' ||
                    coalesce((SELECT group_concat(t.name, ' ') FROM item_tags it JOIN tags t ON t.id = it.tag WHERE it.item = i.id), '')
             FROM items i WHERE i.id = ?1",
            params![id],
            |r| r.get(0),
        )
        .optional()?;
    c.execute("DELETE FROM items_fts WHERE rowid = ?1", params![id])?;
    if let Some(t) = text {
        c.execute("INSERT INTO items_fts(rowid, text) VALUES (?1, ?2)", params![id, t])?;
    }
    Ok(())
}

pub fn reindex(c: &Connection, ids: &[i64]) -> Result<()> {
    for id in ids {
        reindex_tx(c, *id)?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Querying
// ---------------------------------------------------------------------------

/// A filter: every field narrows; lists are "any of". Also what a smart collection keeps.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Filter {
    pub q: String,
    pub game: Vec<String>,
    pub map: Vec<String>,
    pub mode: Vec<String>,
    /// `Ranked`, `Pro`, `Realistic-Ground` ...: the type of match, as its file name says it (`naming`).
    #[serde(rename = "type")]
    pub match_type: Vec<String>,
    pub outcome: Vec<String>,
    /// How it ended for the player who recorded it: `won`, `lost`, `draw`.
    pub own: Vec<String>,
    pub kind: Vec<String>,
    pub format: Vec<String>,
    pub tag: Vec<String>,
    pub player: Vec<String>,
    pub converter: Vec<String>,
    pub year: Vec<String>,
    /// The event (tournament, league) a source named.
    pub event: Vec<String>,
    /// A team that played in it.
    pub team: Vec<String>,
    /// `none`, `current`, `outdated`, `failed`, `na` (nothing to convert).
    pub conv: Vec<String>,
    pub rating: Option<i64>,
    pub flag: Option<i64>,
    pub from: Option<i64>,
    pub to: Option<i64>,
    pub collection: Option<i64>,
    pub root: Option<i64>,
    pub missing: Option<bool>,
    pub dupes: Option<bool>,
    /// One entry per match: a replay is not listed beside its converted match.
    /// Asking for replays, for a state of conversion, for copies or for missing files shows them all the same.
    pub fold: Option<bool>,
}

/// One dimension of the filter, so facets can leave their own out.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Dim {
    Game,
    Map,
    Mode,
    Type,
    Outcome,
    Own,
    Kind,
    Format,
    Tag,
    Player,
    Converter,
    Year,
    Event,
    Team,
    Conv,
    Rating,
    Flag,
    None,
}

impl Filter {
    /// Whether this listing shows one entry per match.
    pub fn folds(&self) -> bool {
        self.fold == Some(true) && self.conv.is_empty() && !self.kind.iter().any(|k| k == "replay") && self.dupes != Some(true) && self.missing != Some(true)
    }

    /// Parses `a=b&a=c&rating=3` (the URL's query).
    pub fn from_query(pairs: &[(String, String)]) -> Self {
        let mut f = Filter::default();
        for (k, v) in pairs {
            let list = match k.as_str() {
                "game" => Some(&mut f.game),
                "map" => Some(&mut f.map),
                "mode" => Some(&mut f.mode),
                "type" => Some(&mut f.match_type),
                "outcome" => Some(&mut f.outcome),
                "own" => Some(&mut f.own),
                "kind" => Some(&mut f.kind),
                "format" => Some(&mut f.format),
                "tag" => Some(&mut f.tag),
                "player" => Some(&mut f.player),
                "converter" => Some(&mut f.converter),
                "year" => Some(&mut f.year),
                "event" => Some(&mut f.event),
                "team" => Some(&mut f.team),
                "conv" => Some(&mut f.conv),
                _ => None,
            };
            if let Some(l) = list {
                l.push(v.clone());
                continue;
            }
            match k.as_str() {
                "q" => f.q = v.clone(),
                "rating" => f.rating = v.parse().ok(),
                "flag" => f.flag = v.parse().ok(),
                "from" => f.from = v.parse().ok(),
                "to" => f.to = v.parse().ok(),
                "collection" => f.collection = v.parse().ok(),
                "root" => f.root = v.parse().ok(),
                "missing" => f.missing = Some(v == "1" || v == "true"),
                "dupes" => f.dupes = Some(v == "1" || v == "true"),
                "fold" => f.fold = Some(v == "1" || v == "true"),
                _ => {}
            }
        }
        f
    }

    /// The SQL condition over `items i`, and its parameters; `skip` leaves one dimension out.
    pub fn sql(&self, c: &Connection, skip: Dim) -> Result<(String, Vec<Sql>)> {
        let mut w: Vec<String> = Vec::new();
        let mut p: Vec<Sql> = Vec::new();
        let any_of = |w: &mut Vec<String>, p: &mut Vec<Sql>, col: &str, vals: &[String]| {
            if vals.is_empty() {
                return;
            }
            let (blank, named): (Vec<&String>, Vec<&String>) = vals.iter().partition(|v| v.is_empty());
            let mut ors = Vec::new();
            if !named.is_empty() {
                ors.push(format!("{col} IN ({})", vec!["?"; named.len()].join(",")));
                p.extend(named.into_iter().map(|v| Sql::Text(v.clone())));
            }
            if !blank.is_empty() {
                ors.push(format!("({col} IS NULL OR {col} = '')"));
            }
            w.push(format!("({})", ors.join(" OR ")));
        };
        if skip != Dim::Game {
            any_of(&mut w, &mut p, "i.game", &self.game);
        }
        if skip != Dim::Map {
            any_of(&mut w, &mut p, "i.map", &self.map);
        }
        if skip != Dim::Mode {
            any_of(&mut w, &mut p, "i.mode", &self.mode);
        }
        if skip != Dim::Type {
            any_of(&mut w, &mut p, "i.type", &self.match_type);
        }
        if skip != Dim::Outcome {
            any_of(&mut w, &mut p, "i.outcome", &self.outcome);
        }
        if skip != Dim::Own {
            any_of(&mut w, &mut p, "i.own", &self.own);
        }
        if skip != Dim::Kind {
            any_of(&mut w, &mut p, "i.kind", &self.kind);
        }
        if skip != Dim::Format {
            any_of(&mut w, &mut p, "i.format", &self.format);
        }
        if skip != Dim::Converter {
            any_of(&mut w, &mut p, "(i.converter || ' ' || coalesce(i.converter_version, ''))", &self.converter);
        }
        if skip != Dim::Year {
            any_of(&mut w, &mut p, "strftime('%Y', i.started / 1000, 'unixepoch')", &self.year);
        }
        if skip != Dim::Event {
            any_of(&mut w, &mut p, "i.event", &self.event);
        }
        if skip != Dim::Team && !self.team.is_empty() {
            w.push(format!(
                "EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(i.teams) THEN i.teams ELSE '[]' END) j WHERE j.value IN ({}))",
                vec!["?"; self.team.len()].join(",")
            ));
            p.extend(self.team.iter().map(|v| Sql::Text(v.clone())));
        }
        if skip != Dim::Conv && !self.conv.is_empty() {
            let vals: Vec<String> = self.conv.iter().map(|v| if v == "na" { String::new() } else { v.clone() }).collect();
            any_of(&mut w, &mut p, "i.conv", &vals);
        }
        if skip != Dim::Tag && !self.tag.is_empty() {
            w.push(format!("i.id IN (SELECT it.item FROM item_tags it JOIN tags t ON t.id = it.tag WHERE t.name IN ({}))", vec!["?"; self.tag.len()].join(",")));
            p.extend(self.tag.iter().map(|v| Sql::Text(v.clone())));
        }
        if skip != Dim::Player && !self.player.is_empty() {
            w.push(format!("i.id IN (SELECT item FROM players WHERE name IN ({}))", vec!["?"; self.player.len()].join(",")));
            p.extend(self.player.iter().map(|v| Sql::Text(v.clone())));
        }
        if skip != Dim::Rating {
            if let Some(r) = self.rating {
                w.push("i.rating >= ?".into());
                p.push(Sql::Integer(r));
            }
        }
        if skip != Dim::Flag {
            if let Some(f) = self.flag {
                w.push("i.flag = ?".into());
                p.push(Sql::Integer(f));
            }
        }
        if let Some(t) = self.from {
            w.push("i.started >= ?".into());
            p.push(Sql::Integer(t));
        }
        if let Some(t) = self.to {
            w.push("i.started < ?".into());
            p.push(Sql::Integer(t));
        }
        if let Some(r) = self.root {
            w.push("i.root = ?".into());
            p.push(Sql::Integer(r));
        }
        match self.missing {
            Some(true) => w.push("i.missing = 1".into()),
            Some(false) => w.push("i.missing = 0".into()),
            None => {}
        }
        if self.dupes == Some(true) {
            w.push("i.qhash IN (SELECT qhash FROM items WHERE qhash IS NOT NULL AND qhash NOT LIKE 'd:%' AND missing = 0 GROUP BY qhash HAVING count(*) > 1)".into());
        }
        let mut folds = self.folds();
        if let Some(cid) = self.collection {
            let smart: Option<(i64, Option<String>)> = c.query_row("SELECT smart, query FROM collections WHERE id = ?1", params![cid], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
            match smart {
                Some((1, q)) => {
                    let inner: Filter = q.and_then(|q| serde_json::from_str(&q).ok()).unwrap_or_default();
                    // A smart collection is its saved filter; it never names itself.
                    // Saved where every file was shown, or for copies or missing files, it shows them.
                    folds &= inner.fold != Some(false) && Filter { fold: Some(true), ..inner.clone() }.folds();
                    let inner = Filter { collection: None, fold: None, ..inner };
                    let (s, ip) = inner.sql(c, Dim::None)?;
                    w.push(format!("({s})"));
                    p.extend(ip);
                }
                _ => {
                    w.push("i.id IN (SELECT item FROM collection_items WHERE collection = ?)".into());
                    p.push(Sql::Integer(cid));
                }
            }
        }
        let q = self.q.trim();
        if !q.is_empty() {
            // A dash between two names ("One - Two") is no word: asked for, it is found nowhere.
            let terms: Vec<String> = q.split(|c: char| !(c.is_alphanumeric() || c == '_' || c == '-')).map(str::to_owned).filter(|t| t.chars().any(char::is_alphanumeric)).map(|t| format!("\"{}\"*", t.replace('"', ""))).collect();
            if !terms.is_empty() {
                w.push("i.id IN (SELECT rowid FROM items_fts WHERE items_fts MATCH ?)".into());
                p.push(Sql::Text(terms.join(" AND ")));
            }
        }
        if w.is_empty() {
            w.push("1".into());
        }
        let base = w.join(" AND ");
        let mut all = base.clone();
        if folds {
            // A replay is left out beside its match, never instead of it: only where the match passes the same filter (a
            // folder, a collection, stars or a tag may hold the replay alone). The inner `i` is the match.
            all = format!("{all} AND NOT (i.kind = 'replay' AND i.id IN (SELECT i.source FROM items i WHERE i.source IS NOT NULL AND i.missing = 0 AND {base}))");
            // Several players' recordings are one entry only where the one standing for them is listed too.
            all = format!("{all} AND {}", crate::same_match::folded(&base));
            let given = p.clone();
            p.extend(given.iter().cloned());
            p.extend(given);
        }
        Ok((all, p))
    }
}

/// An item in a listing: what a grid cell or a list row shows.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub id: i64,
    pub kind: String,
    pub format: String,
    pub name: String,
    pub title: Option<String>,
    pub game: Option<String>,
    pub map: Option<String>,
    pub mode: Option<String>,
    #[serde(rename = "type")]
    pub match_type: Option<String>,
    pub started: Option<i64>,
    pub duration: Option<f64>,
    pub players: Option<i64>,
    pub outcome: Option<String>,
    pub size: i64,
    pub thumb: bool,
    pub rating: i64,
    pub flag: i64,
    pub label: Option<String>,
    pub missing: bool,
    pub conv: Option<String>,
    pub converter: Option<String>,
    pub converter_version: Option<String>,
    pub event: Option<String>,
    /// The sides that played, by name.
    pub teams: Option<Value>,
    /// The rows of its table (moments of telemetry), as its manifest, its summary or a Parquet footer says; none where nothing does.
    pub rows: Option<i64>,
    /// The item whose picture stands for this one: its own, else its converted match's, else its level's (same game and map).
    pub thumb_of: Option<i64>,
    /// A match whose replay (the original it was made from) is in the Library too.
    pub original: bool,
    /// The title is the match's own (a source gave it), not its file's name.
    pub named: bool,
    /// The score its match document gives, as it gives it (an object by side, or a list).
    pub score: Option<Value>,
    /// How it ended for the player who recorded it: `won`, `lost`, `draw`; none where the file does not say.
    pub own: Option<String>,
    /// Players whose recordings of this match are in the Library (`same_match`): 1 for nearly every entry.
    pub recordings: i64,
}

const ROW_COLS: &str = "i.id, i.kind, i.format, i.name, i.title, i.game, i.map, i.mode, i.started, i.duration, i.players, i.outcome, i.size, i.has_thumb, i.rating, i.flag, i.label, i.missing, i.conv, i.converter, i.converter_version, i.type, i.event, i.teams, json_extract(i.extra, '$.rows'), \
    CASE WHEN i.has_thumb = 1 THEN i.id ELSE coalesce( \
        (SELECT o.id FROM items o WHERE o.source = i.id AND o.has_thumb = 1 AND o.missing = 0 LIMIT 1), \
        (SELECT l.id FROM items l WHERE l.game = i.game AND l.map = i.map COLLATE NOCASE AND l.kind = 'level' AND l.has_thumb = 1 LIMIT 1)) END, \
    i.kind = 'match' AND i.source IS NOT NULL AND EXISTS (SELECT 1 FROM items r WHERE r.id = i.source AND r.missing = 0), \
    i.title IS NOT NULL AND i.title IS NOT i.stem, json_extract(i.extra, '$.score'), i.own, \
    (SELECT max(1, count(DISTINCT t.recorder)) FROM same_match s JOIN same_match t ON t.same = s.same JOIN items o ON o.id = t.item AND o.missing = 0 WHERE s.item = i.id AND s.recorder IS NOT NULL)";

fn row(r: &rusqlite::Row) -> rusqlite::Result<Row> {
    Ok(Row {
        id: r.get(0)?,
        kind: r.get(1)?,
        format: r.get(2)?,
        name: r.get(3)?,
        title: r.get(4)?,
        game: r.get(5)?,
        map: r.get(6)?,
        mode: r.get(7)?,
        started: r.get(8)?,
        duration: r.get(9)?,
        players: r.get(10)?,
        outcome: r.get(11)?,
        size: r.get(12)?,
        thumb: r.get::<_, i64>(13)? != 0,
        rating: r.get(14)?,
        flag: r.get(15)?,
        label: r.get(16)?,
        missing: r.get::<_, i64>(17)? != 0,
        conv: r.get(18)?,
        converter: r.get(19)?,
        converter_version: r.get(20)?,
        match_type: r.get(21)?,
        event: r.get(22)?,
        teams: r.get::<_, Option<String>>(23)?.and_then(|t| serde_json::from_str(&t).ok()),
        rows: r.get::<_, Option<i64>>(24).ok().flatten().filter(|n| *n > 0),
        thumb_of: r.get(25)?,
        original: r.get::<_, i64>(26)? != 0,
        named: r.get::<_, i64>(27)? != 0,
        score: r.get::<_, Option<String>>(28).ok().flatten().and_then(|s| serde_json::from_str(&s).ok()),
        own: r.get(29)?,
        recordings: r.get(30)?,
    })
}

/// The order of a listing: a column and a direction; ties by id.
pub fn order_by(sort: &str, desc: bool) -> String {
    let col = match sort {
        "name" => "coalesce(i.title, i.name) COLLATE NOCASE",
        "size" => "i.size",
        "duration" => "i.duration",
        "rating" => "i.rating",
        "map" => "i.map COLLATE NOCASE",
        "game" => "i.game",
        "added" => "i.added",
        "players" => "i.players",
        "outcome" => "i.outcome COLLATE NOCASE",
        "event" => "i.event COLLATE NOCASE",
        "rows" => "json_extract(i.extra, '$.rows')",
        // Undated items (levels, packs) after every dated match, by their file time.
        _ => "i.started",
    };
    let dir = if desc { "DESC" } else { "ASC" };
    format!("{col} {dir} NULLS LAST, i.mtime {dir}, i.id {dir}")
}

/// A page of items and the total count.
pub fn list(c: &Connection, f: &Filter, sort: &str, desc: bool, offset: i64, limit: i64) -> Result<(i64, Vec<Row>)> {
    let (w, p) = f.sql(c, Dim::None)?;
    let total: i64 = c.query_row(&format!("SELECT count(*) FROM items i WHERE {w}"), params_from_iter(p.iter()), |r| r.get(0))?;
    let sql = format!("SELECT {ROW_COLS} FROM items i WHERE {w} ORDER BY {} LIMIT {} OFFSET {}", order_by(sort, desc), limit.clamp(1, 5000), offset.max(0));
    let mut st = c.prepare(&sql)?;
    let rows = st.query_map(params_from_iter(p.iter()), row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok((total, rows))
}

/// Every id the filter matches, in order (for "select all", "open all", "convert all").
pub fn ids(c: &Connection, f: &Filter, sort: &str, desc: bool) -> Result<Vec<i64>> {
    let (w, p) = f.sql(c, Dim::None)?;
    let mut st = c.prepare(&format!("SELECT i.id FROM items i WHERE {w} ORDER BY {}", order_by(sort, desc)))?;
    let out = st.query_map(params_from_iter(p.iter()), |r| r.get(0))?.collect::<rusqlite::Result<Vec<i64>>>()?;
    Ok(out)
}

pub fn rows_by_id(c: &Connection, ids: &[i64]) -> Result<Vec<Row>> {
    let mut out = Vec::new();
    for chunk in ids.chunks(500) {
        let sql = format!("SELECT {ROW_COLS} FROM items i WHERE i.id IN ({})", vec!["?"; chunk.len()].join(","));
        let mut st = c.prepare(&sql)?;
        out.extend(st.query_map(params_from_iter(chunk.iter()), row)?.collect::<rusqlite::Result<Vec<_>>>()?);
    }
    Ok(out)
}

/// Matches that belong together: one map, one mode, one type. What a click opens as one load.
#[derive(Debug, Serialize)]
pub struct Group {
    pub game: Option<String>,
    pub map: Option<String>,
    pub mode: Option<String>,
    #[serde(rename = "type")]
    pub match_type: Option<String>,
    pub count: i64,
    pub bytes: i64,
    pub seconds: f64,
    /// When the newest of them was played.
    pub last: Option<i64>,
}

/// The groups of the filter's matches and recordings that are there now, by game, map, mode and type. A replay is in none:
/// its converted match is.
pub fn groups(c: &Connection, f: &Filter) -> Result<Vec<Group>> {
    let (w, p) = f.sql(c, Dim::None)?;
    let mut st = c.prepare_cached(&format!(
        "SELECT game, map, mode, type, count(*), sum(size), coalesce(sum(duration), 0.0), max(started) FROM (
            SELECT i.game, nullif(i.map, '') map, nullif(i.mode, '') mode, nullif(i.type, '') type, i.size, i.duration, i.started FROM items i WHERE {w} AND i.kind IN ('match', 'recording') AND i.missing = 0)
         GROUP BY game, map, mode, type ORDER BY game IS NULL, game, map IS NULL, map COLLATE NOCASE, mode IS NULL, mode COLLATE NOCASE, type IS NULL, type COLLATE NOCASE"
    ))?;
    let out = st
        .query_map(params_from_iter(p.iter()), |r| Ok(Group { game: r.get(0)?, map: r.get(1)?, mode: r.get(2)?, match_type: r.get(3)?, count: r.get(4)?, bytes: r.get(5)?, seconds: r.get(6)?, last: r.get(7)? }))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(out)
}

/// New words for the mode and type of items already in the catalogue; everything else of them stays. A saved filter
/// that names a mode's old word gets the new one too, so it goes on finding the same matches.
/// With them goes how the match ended for its recorder (`meta::own_result`), read from the same head.
/// What a newer reading of a file's head says of an item that is otherwise kept (`scan::words`): its mode and type,
/// the own result the file gives, the players' sides, and why it has no result.
#[derive(Debug, Clone, Default)]
pub struct Words {
    pub id: i64,
    pub mode: Option<String>,
    pub kind: Option<String>,
    pub own: Option<String>,
    pub sides: Option<String>,
    pub no_result: Option<String>,
    pub map_name: Option<String>,
}

pub fn set_words(c: &mut Connection, words: &[Words]) -> Result<()> {
    let tx = c.transaction()?;
    let mut renamed = std::collections::BTreeSet::new();
    for Words { id, mode, kind, own, sides, no_result, map_name } in words {
        let old: Option<String> = tx.query_row("SELECT mode FROM items WHERE id = ?1", params![id], |r| r.get(0)).optional()?.flatten();
        if let (Some(old), Some(new)) = (old, mode) {
            if old != *new {
                renamed.insert((old, new.clone()));
            }
        }
        tx.execute(
            "UPDATE items SET mode = ?1, type = ?2, typed = ?3, own = ?5, own_file = ?5, sides = ?6, map_name = ?8,
               extra = CASE WHEN ?7 IS NOT NULL THEN json_set(COALESCE(extra, '{}'), '$.noResult', ?7) WHEN extra IS NOT NULL AND json_extract(extra, '$.noResult') IS NOT NULL THEN json_remove(extra, '$.noResult') ELSE extra END
             WHERE id = ?4",
            params![mode, kind, crate::naming::VERSION, id, own, sides, no_result, map_name],
        )?;
        apply_me(&tx, Some(&[*id]))?;
        reindex_tx(&tx, *id)?;
    }
    if !renamed.is_empty() {
        let saved: Vec<(i64, String)> = {
            let mut st = tx.prepare("SELECT id, query FROM collections WHERE smart = 1 AND query IS NOT NULL")?;
            let v = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
            v
        };
        for (id, q) in saved {
            let Ok(mut f) = serde_json::from_str::<Filter>(&q) else { continue };
            let more: Vec<String> = renamed.iter().filter(|(old, new)| f.mode.contains(old) && !f.mode.contains(new)).map(|(_, new)| new.clone()).collect();
            if !more.is_empty() {
                f.mode.extend(more);
                f.mode.dedup();
                tx.execute("UPDATE collections SET query = ?1 WHERE id = ?2", params![serde_json::to_string(&f)?, id])?;
            }
        }
    }
    tx.commit()?;
    Ok(())
}

/// Counts per value of each dimension, each over the filter without its own dimension.
pub fn facets(c: &Connection, f: &Filter) -> Result<Value> {
    let mut out = serde_json::Map::new();
    let dims: &[(&str, Dim, &str)] = &[
        ("game", Dim::Game, "i.game"),
        ("map", Dim::Map, "i.map"),
        ("mode", Dim::Mode, "i.mode"),
        ("type", Dim::Type, "i.type"),
        ("outcome", Dim::Outcome, "i.outcome"),
        ("own", Dim::Own, "i.own"),
        ("kind", Dim::Kind, "i.kind"),
        ("format", Dim::Format, "i.format"),
        ("converter", Dim::Converter, "CASE WHEN i.converter IS NULL THEN NULL ELSE i.converter || ' ' || coalesce(i.converter_version, '') END"),
        ("year", Dim::Year, "strftime('%Y', i.started / 1000, 'unixepoch')"),
        ("event", Dim::Event, "i.event"),
        ("conv", Dim::Conv, "coalesce(i.conv, 'na')"),
        ("rating", Dim::Rating, "i.rating"),
        ("flag", Dim::Flag, "i.flag"),
    ];
    for (name, dim, expr) in dims {
        let (w, p) = f.sql(c, *dim)?;
        let limit = if *name == "map" { 400 } else { 100 };
        let mut st = c.prepare_cached(&format!("SELECT {expr} AS v, count(*) AS n FROM items i WHERE {w} GROUP BY v ORDER BY n DESC LIMIT {limit}"))?;
        let vals: Vec<Value> = st
            .query_map(params_from_iter(p.iter()), |r| {
                let v: Sql = r.get(0)?;
                let n: i64 = r.get(1)?;
                Ok(json!({ "v": match v { Sql::Text(s) => Value::String(s), Sql::Integer(i) => json!(i), Sql::Real(f) => json!(f), _ => Value::String(String::new()) }, "n": n }))
            })?
            .collect::<rusqlite::Result<_>>()?;
        out.insert((*name).into(), Value::Array(vals));
    }
    // Tags and players: through their tables.
    let (w, p) = f.sql(c, Dim::Tag)?;
    let mut st = c.prepare_cached(&format!("SELECT t.name, count(*) n FROM items i JOIN item_tags it ON it.item = i.id JOIN tags t ON t.id = it.tag WHERE {w} GROUP BY t.name ORDER BY n DESC LIMIT 200"))?;
    let tags: Vec<Value> = st.query_map(params_from_iter(p.iter()), |r| Ok(json!({ "v": r.get::<_, String>(0)?, "n": r.get::<_, i64>(1)? })))?.collect::<rusqlite::Result<_>>()?;
    out.insert("tag".into(), Value::Array(tags));
    let (w, p) = f.sql(c, Dim::Player)?;
    let mut st = c.prepare_cached(&format!("SELECT pl.name, count(*) n FROM items i JOIN players pl ON pl.item = i.id WHERE {w} GROUP BY pl.name ORDER BY n DESC LIMIT 60"))?;
    let players: Vec<Value> = st.query_map(params_from_iter(p.iter()), |r| Ok(json!({ "v": r.get::<_, String>(0)?, "n": r.get::<_, i64>(1)? })))?.collect::<rusqlite::Result<_>>()?;
    out.insert("player".into(), Value::Array(players));
    let (w, p) = f.sql(c, Dim::Team)?;
    let mut st = c.prepare_cached(&format!(
        "SELECT j.value, count(*) n FROM items i, json_each(CASE WHEN json_valid(i.teams) THEN i.teams ELSE '[]' END) j WHERE {w} AND j.type = 'text' GROUP BY j.value ORDER BY n DESC LIMIT 100"
    ))?;
    let teams: Vec<Value> = st.query_map(params_from_iter(p.iter()), |r| Ok(json!({ "v": r.get::<_, String>(0)?, "n": r.get::<_, i64>(1)? })))?.collect::<rusqlite::Result<_>>()?;
    out.insert("team".into(), Value::Array(teams));
    let (w, p) = f.sql(c, Dim::None)?;
    let (n, bytes, secs, lo, hi): (i64, Option<i64>, Option<f64>, Option<i64>, Option<i64>) =
        c.query_row(&format!("SELECT count(*), sum(size), sum(duration), min(started), max(started) FROM items i WHERE {w}"), params_from_iter(p.iter()), |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?;
    out.insert("totals".into(), json!({ "items": n, "bytes": bytes.unwrap_or(0), "seconds": secs.unwrap_or(0.0), "from": lo, "to": hi }));
    // The maps' names in a player's words, of the whole library (not of this filter): what most files of a map are
    // named by. One list for the cards, the filters, the tree and the table.
    let mut st = c.prepare_cached("SELECT game, map, map_name, count(*) n FROM items WHERE map_name IS NOT NULL AND map IS NOT NULL AND map_name IS NOT map GROUP BY game, map, map_name ORDER BY n")?;
    let names: Vec<Value> = st.query_map([], |r| Ok(json!({ "game": r.get::<_, Option<String>>(0)?, "map": r.get::<_, String>(1)?, "name": r.get::<_, String>(2)? })))?.collect::<rusqlite::Result<_>>()?;
    out.insert("mapNames".into(), Value::Array(names));
    Ok(Value::Object(out))
}

/// The whole record of one item, with its tags, collections, links, players and related items.
pub fn detail(c: &Connection, id: i64) -> Result<Option<Value>> {
    let base = c
        .query_row(
            "SELECT path, kind, format, name, title, game, map, mode, started, duration, players, teams, outcome, game_version, converter, converter_version, match_id, extra, size, mtime, qhash, sha256, rating, flag, label, note, missing, added, scanned, error, source, conv, has_thumb, root, event, type, own
             FROM items WHERE id = ?1",
            params![id],
            |r| {
                let teams: Option<String> = r.get(11)?;
                let extra: Option<String> = r.get(17)?;
                Ok(json!({
                    "id": id, "path": r.get::<_, String>(0)?, "kind": r.get::<_, String>(1)?, "format": r.get::<_, String>(2)?, "name": r.get::<_, String>(3)?,
                    "title": r.get::<_, Option<String>>(4)?, "game": r.get::<_, Option<String>>(5)?, "map": r.get::<_, Option<String>>(6)?, "mode": r.get::<_, Option<String>>(7)?,
                    "started": r.get::<_, Option<i64>>(8)?, "duration": r.get::<_, Option<f64>>(9)?, "players": r.get::<_, Option<i64>>(10)?,
                    "teams": teams.and_then(|t| serde_json::from_str::<Value>(&t).ok()), "outcome": r.get::<_, Option<String>>(12)?,
                    "gameVersion": r.get::<_, Option<String>>(13)?, "converter": r.get::<_, Option<String>>(14)?, "converterVersion": r.get::<_, Option<String>>(15)?,
                    "matchId": r.get::<_, Option<String>>(16)?, "extra": extra.and_then(|t| serde_json::from_str::<Value>(&t).ok()),
                    "size": r.get::<_, i64>(18)?, "mtime": r.get::<_, i64>(19)?, "qhash": r.get::<_, Option<String>>(20)?, "sha256": r.get::<_, Option<String>>(21)?,
                    "rating": r.get::<_, i64>(22)?, "flag": r.get::<_, i64>(23)?, "label": r.get::<_, Option<String>>(24)?, "note": r.get::<_, Option<String>>(25)?,
                    "missing": r.get::<_, i64>(26)? != 0, "added": r.get::<_, i64>(27)?, "scanned": r.get::<_, i64>(28)?, "error": r.get::<_, Option<String>>(29)?,
                    "source": r.get::<_, Option<i64>>(30)?, "conv": r.get::<_, Option<String>>(31)?, "thumb": r.get::<_, i64>(32)? != 0, "root": r.get::<_, Option<i64>>(33)?,
                    "event": r.get::<_, Option<String>>(34)?, "type": r.get::<_, Option<String>>(35)?, "own": r.get::<_, Option<String>>(36)?,
                }))
            },
        )
        .optional()?;
    let Some(mut d) = base else { return Ok(None) };
    let strings = |sql: &str| -> Result<Vec<String>> {
        let mut st = c.prepare(sql)?;
        let v = st.query_map(params![id], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(v)
    };
    d["tags"] = json!(strings("SELECT t.name FROM item_tags it JOIN tags t ON t.id = it.tag WHERE it.item = ?1 ORDER BY t.name")?);
    d["playerNames"] = json!(strings("SELECT name FROM players WHERE item = ?1 ORDER BY name LIMIT 400")?);
    let mut st = c.prepare("SELECT c.id, c.name FROM collection_items ci JOIN collections c ON c.id = ci.collection WHERE ci.item = ?1")?;
    d["collections"] = Value::Array(st.query_map(params![id], |r| Ok(json!({ "id": r.get::<_, i64>(0)?, "name": r.get::<_, String>(1)? })))?.collect::<rusqlite::Result<_>>()?);
    let mut st = c.prepare("SELECT id, kind, label, target, created FROM links WHERE item = ?1 ORDER BY created DESC")?;
    d["links"] = Value::Array(
        st.query_map(params![id], |r| Ok(json!({ "id": r.get::<_, i64>(0)?, "kind": r.get::<_, String>(1)?, "label": r.get::<_, Option<String>>(2)?, "target": r.get::<_, Option<String>>(3)?, "created": r.get::<_, i64>(4)? })))?
            .collect::<rusqlite::Result<_>>()?,
    );
    // What it was converted into, and from.
    let mut st = c.prepare(&format!("SELECT {ROW_COLS} FROM items i WHERE i.source = ?1 ORDER BY i.mtime DESC"))?;
    d["outputs"] = serde_json::to_value(st.query_map(params![id], row)?.collect::<rusqlite::Result<Vec<_>>>()?)?;
    if let Some(src) = d["source"].as_i64() {
        d["sourceItem"] = serde_json::to_value(rows_by_id(c, &[src])?.pop())?;
    }
    // Copies: the same quick fingerprint elsewhere.
    if let Some(q) = d["qhash"].as_str() {
        let mut st = c.prepare("SELECT id, path FROM items WHERE qhash = ?1 AND id <> ?2 LIMIT 20")?;
        d["copies"] = Value::Array(st.query_map(params![q, id], |r| Ok(json!({ "id": r.get::<_, i64>(0)?, "path": r.get::<_, String>(1)? })))?.collect::<rusqlite::Result<_>>()?);
    }
    // The level it is played on.
    if let (Some(g), Some(m)) = (d["game"].as_str().map(str::to_owned), d["map"].as_str().map(str::to_owned)) {
        if d["kind"] != "level" {
            let lvl: Option<(i64, String)> = c
                .query_row("SELECT id, name FROM items WHERE kind = 'level' AND game = ?1 AND map = ?2 COLLATE NOCASE AND missing = 0 ORDER BY name COLLATE NOCASE LIMIT 1", params![g, m], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?;
            d["level"] = lvl.map(|(i, n)| json!({ "id": i, "name": n })).unwrap_or(Value::Null);
        }
    }
    let mut st = c.prepare("SELECT id, kind, extractor, state, message, hint, progress, finished FROM jobs WHERE item = ?1 ORDER BY id DESC LIMIT 5")?;
    d["jobs"] = Value::Array(
        st.query_map(params![id], |r| {
            Ok(json!({ "id": r.get::<_, i64>(0)?, "kind": r.get::<_, String>(1)?, "extractor": r.get::<_, String>(2)?, "state": r.get::<_, String>(3)?, "message": r.get::<_, Option<String>>(4)?, "hint": r.get::<_, Option<String>>(5)?, "progress": r.get::<_, Option<f64>>(6)?, "finished": r.get::<_, Option<i64>>(7)? }))
        })?
        .collect::<rusqlite::Result<_>>()?,
    );
    Ok(Some(d))
}

// ---------------------------------------------------------------------------
// What the user sets
// ---------------------------------------------------------------------------

/// Changes to a selection: rating, flag, colour label, note, tags added or taken off.
#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Edit {
    pub ids: Vec<i64>,
    pub rating: Option<i64>,
    pub flag: Option<i64>,
    pub label: Option<Option<String>>,
    pub note: Option<Option<String>>,
    pub add_tags: Vec<String>,
    pub remove_tags: Vec<String>,
}

pub fn edit(c: &mut Connection, e: &Edit) -> Result<usize> {
    let tx = c.transaction()?;
    for id in &e.ids {
        if let Some(r) = e.rating {
            tx.execute("UPDATE items SET rating = ?1 WHERE id = ?2", params![r.clamp(0, 5), id])?;
        }
        if let Some(f) = e.flag {
            tx.execute("UPDATE items SET flag = ?1 WHERE id = ?2", params![f.clamp(-1, 1), id])?;
        }
        if let Some(l) = &e.label {
            tx.execute("UPDATE items SET label = ?1 WHERE id = ?2", params![l, id])?;
        }
        if let Some(n) = &e.note {
            tx.execute("UPDATE items SET note = ?1 WHERE id = ?2", params![n.as_deref().map(|s| s.chars().take(20_000).collect::<String>()), id])?;
        }
        for t in &e.add_tags {
            let t = t.trim();
            if t.is_empty() || t.len() > 80 {
                continue;
            }
            tx.execute("INSERT INTO tags(name) VALUES (?1) ON CONFLICT(name) DO NOTHING", params![t])?;
            tx.execute("INSERT OR IGNORE INTO item_tags(item, tag) SELECT ?1, id FROM tags WHERE name = ?2", params![id, t])?;
        }
        for t in &e.remove_tags {
            tx.execute("DELETE FROM item_tags WHERE item = ?1 AND tag = (SELECT id FROM tags WHERE name = ?2)", params![id, t])?;
        }
    }
    if !e.add_tags.is_empty() || !e.remove_tags.is_empty() || e.note.is_some() {
        reindex(&tx, &e.ids)?;
        tx.execute("DELETE FROM tags WHERE id NOT IN (SELECT DISTINCT tag FROM item_tags)", [])?;
    }
    tx.commit()?;
    Ok(e.ids.len())
}

pub fn collections(c: &Connection) -> Result<Value> {
    let mut st = c.prepare("SELECT c.id, c.name, c.smart, c.query, c.created FROM collections c ORDER BY c.smart, c.name COLLATE NOCASE")?;
    let mut out = Vec::new();
    let rows: Vec<(i64, String, i64, Option<String>, i64)> = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?.collect::<rusqlite::Result<_>>()?;
    for (id, name, smart, query, created) in rows {
        // As many as its listing shows.
        let (w, p) = Filter { collection: Some(id), fold: Some(true), ..Default::default() }.sql(c, Dim::None)?;
        let count = c.query_row(&format!("SELECT count(*) FROM items i WHERE {w}"), params_from_iter(p.iter()), |r| r.get::<_, i64>(0))?;
        out.push(json!({ "id": id, "name": name, "smart": smart == 1, "query": query.and_then(|q| serde_json::from_str::<Value>(&q).ok()), "created": created, "count": count }));
    }
    Ok(Value::Array(out))
}

pub fn create_collection(c: &Connection, name: &str, smart: Option<&Filter>, items: &[i64]) -> Result<i64> {
    let name: String = name.trim().chars().take(120).collect();
    let name = if name.is_empty() { "Collection".to_owned() } else { name };
    c.execute(
        "INSERT INTO collections(name, smart, query, created) VALUES (?1, ?2, ?3, ?4)",
        params![name, smart.is_some() as i64, smart.map(|f| serde_json::to_string(&Filter { collection: None, ..f.clone() }).unwrap()), now_ms()],
    )?;
    let id = c.last_insert_rowid();
    collection_add(c, id, items)?;
    Ok(id)
}

pub fn collection_add(c: &Connection, id: i64, items: &[i64]) -> Result<()> {
    let now = now_ms();
    let mut st = c.prepare_cached("INSERT OR IGNORE INTO collection_items(collection, item, added) VALUES (?1, ?2, ?3)")?;
    for i in items {
        st.execute(params![id, i, now])?;
    }
    Ok(())
}

pub fn collection_remove(c: &Connection, id: i64, items: &[i64]) -> Result<()> {
    let mut st = c.prepare_cached("DELETE FROM collection_items WHERE collection = ?1 AND item = ?2")?;
    for i in items {
        st.execute(params![id, i])?;
    }
    Ok(())
}

/// Groups of copies: the same quick fingerprint (and the same full hash where both are known).
pub fn duplicates(c: &Connection, limit: i64) -> Result<Value> {
    let mut st = c.prepare(
        "SELECT qhash, count(*) n, max(size) FROM items WHERE qhash IS NOT NULL AND qhash NOT LIKE 'd:%' AND missing = 0 GROUP BY qhash HAVING n > 1 ORDER BY max(size) * (n - 1) DESC LIMIT ?1",
    )?;
    let groups: Vec<(String, i64, i64)> = st.query_map(params![limit], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<rusqlite::Result<_>>()?;
    let mut out = Vec::new();
    let mut wasted = 0i64;
    for (q, n, size) in groups {
        let mut st = c.prepare_cached("SELECT id, path, sha256, mtime FROM items WHERE qhash = ?1 AND missing = 0 ORDER BY mtime")?;
        let items: Vec<Value> = st.query_map(params![q], |r| Ok(json!({ "id": r.get::<_, i64>(0)?, "path": r.get::<_, String>(1)?, "sha256": r.get::<_, Option<String>>(2)?, "mtime": r.get::<_, i64>(3)? })))?.collect::<rusqlite::Result<_>>()?;
        // Confirmed when every copy's full hash is known and equal.
        let shas: Vec<&str> = items.iter().filter_map(|i| i["sha256"].as_str()).collect();
        let confirmed = shas.len() == items.len() && shas.windows(2).all(|w| w[0] == w[1]);
        wasted += size * (n - 1);
        out.push(json!({ "qhash": q, "count": n, "size": size, "confirmed": confirmed, "items": items }));
    }
    Ok(json!({ "groups": out, "wastedBytes": wasted }))
}

pub fn add_link(c: &Connection, items: &[i64], kind: &str, label: &str, target: &str) -> Result<()> {
    let now = now_ms();
    for i in items {
        c.execute("INSERT INTO links(item, kind, label, target, created) VALUES (?1, ?2, ?3, ?4, ?5)", params![i, kind, label, target, now])?;
    }
    Ok(())
}

/// The bookmarks set on a lap's course, kept with the lap: one list, in place of the last; an empty one takes them away.
pub fn set_bookmarks(c: &mut Connection, items: &[i64], at: &[f64]) -> Result<()> {
    let tx = c.transaction()?;
    let target = serde_json::to_string(at)?;
    for i in items {
        tx.execute("DELETE FROM links WHERE item = ?1 AND kind = 'bookmarks'", params![i])?;
        if !at.is_empty() {
            tx.execute(
                "INSERT INTO links(item, kind, label, target, created) SELECT id, 'bookmarks', ?2, ?3, ?4 FROM items WHERE id = ?1",
                params![i, at.len().to_string(), target, now_ms()],
            )?;
        }
    }
    tx.commit()?;
    Ok(())
}

/// The bookmarks kept with any of these items, in the order they are driven.
pub fn bookmarks(c: &Connection, items: &[i64]) -> Result<Vec<f64>> {
    let mut all = Vec::new();
    let mut st = c.prepare_cached("SELECT target FROM links WHERE item = ?1 AND kind = 'bookmarks'")?;
    for i in items {
        if let Some(t) = st.query_row(params![i], |r| r.get::<_, String>(0)).optional()? {
            all.extend(serde_json::from_str::<Vec<f64>>(&t).unwrap_or_default());
        }
    }
    all.sort_by(f64::total_cmp);
    all.dedup();
    Ok(all)
}

/// The watched folder a path lies in, the innermost one. By whole folder names: `D:\Rep` does not hold `D:\Replays\a.dem`.
pub fn root_of(c: &Connection, p: &Path) -> Result<Option<i64>> {
    let mut st = c.prepare_cached("SELECT id, path FROM roots")?;
    let v = st.query_map([], |r| Ok((r.get(0)?, r.get::<_, String>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(v.into_iter().filter(|(_, r)| p.starts_with(r)).max_by_key(|(_, r)| r.len()).map(|(id, _)| id))
}

/// A file went from one place to another: its item goes with it.
pub fn follow(c: &Connection, from: &Path, to: &Path) -> Result<()> {
    c.execute(
        "UPDATE items SET path = ?2, name = ?3, scanned = ?4, root = ?5 WHERE path = ?1",
        params![from.to_string_lossy(), to.to_string_lossy(), to.file_name().unwrap_or_default().to_string_lossy(), stamp(), root_of(c, to)?],
    )?;
    Ok(())
}

/// Links converted items to the replays they were made from (same game and
/// match name, or the replay's name in the match's) and sets each replay's state.
pub fn relink(c: &Connection, installed: &dyn Fn(&str, Option<&str>) -> Option<bool>) -> Result<()> {
    // Converted -> source: the file its match document names, else the replay of the same name (a
    // converter keeps the replay's stem or its match id), of the same game.
    c.execute_batch(
        "UPDATE items SET source = (
            SELECT r.id FROM items r WHERE r.kind IN ('replay', 'recording') AND r.name = items.source_name AND r.missing = 0 ORDER BY r.mtime DESC LIMIT 1)
         WHERE kind = 'match' AND source IS NULL AND source_name IS NOT NULL;
         UPDATE items SET source = (
            SELECT r.id FROM items r WHERE r.kind IN ('replay', 'recording') AND r.game IS items.game AND r.stem = items.stem AND r.missing = 0 ORDER BY r.mtime DESC LIMIT 1)
         WHERE kind = 'match' AND source IS NULL AND converter IS NOT NULL;
         UPDATE items SET source = (
            SELECT r.id FROM items r WHERE r.kind IN ('replay', 'recording') AND r.game IS items.game AND (r.stem = items.match_id OR r.match_id = items.match_id) AND r.missing = 0 ORDER BY r.mtime DESC LIMIT 1)
         WHERE kind = 'match' AND source IS NULL AND converter IS NOT NULL AND match_id IS NOT NULL;",
    )?;
    // A replay only its converter reads: its match says what was played.
    c.execute_batch(
        "UPDATE items SET (mode, type) = (SELECT coalesce(items.mode, o.mode), coalesce(items.type, o.type) FROM items o WHERE o.source = items.id AND o.missing = 0 ORDER BY o.mtime DESC LIMIT 1)
         WHERE kind = 'replay' AND (mode IS NULL OR type IS NULL) AND EXISTS (SELECT 1 FROM items o WHERE o.source = items.id AND o.missing = 0);",
    )?;
    // Each converted item: current or outdated against the converter installed now.
    let mut st = c.prepare("SELECT id, converter, converter_version FROM items WHERE kind = 'match' AND converter IS NOT NULL")?;
    let rows: Vec<(i64, String, Option<String>)> = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<rusqlite::Result<_>>()?;
    let mut up = c.prepare_cached("UPDATE items SET conv = ?1 WHERE id = ?2 AND conv IS NOT ?1")?;
    for (id, conv, ver) in rows {
        let state = match installed(&conv, ver.as_deref()) {
            Some(true) => Some("current"),
            Some(false) => Some("outdated"),
            None => None,
        };
        up.execute(params![state, id])?;
    }
    // Each replay: none, current or outdated by its newest output; failed by its last job.
    c.execute_batch(
        "UPDATE items SET conv = CASE
            WHEN EXISTS (SELECT 1 FROM items o WHERE o.source = items.id AND o.missing = 0 AND o.conv = 'outdated')
                 AND NOT EXISTS (SELECT 1 FROM items o WHERE o.source = items.id AND o.missing = 0 AND o.conv = 'current') THEN 'outdated'
            WHEN EXISTS (SELECT 1 FROM items o WHERE o.source = items.id AND o.missing = 0) THEN 'current'
            WHEN (SELECT state FROM jobs j WHERE j.item = items.id ORDER BY j.id DESC LIMIT 1) = 'failed' THEN 'failed'
            ELSE 'none' END
         WHERE kind = 'replay';",
    )?;
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    thread_local! {
        /// The clock stood still on this thread (`now_ms`): every reading the same millisecond.
        pub static FROZEN: std::cell::Cell<Option<i64>> = const { std::cell::Cell::new(None) };
    }

    #[test]
    fn stamps_follow_each_other_in_one_millisecond() {
        FROZEN.with(|f| f.set(Some(1_800_000_000_000)));
        let (a, b, c) = (stamp(), stamp(), stamp());
        FROZEN.with(|f| f.set(None));
        assert!(a < b && b < c, "{a} {b} {c}");
    }

    fn scanned(path: &str, game: &str, map: &str, started: i64) -> Scanned {
        Scanned {
            path: path.into(),
            root: None,
            kind: "match",
            format: "3dheat",
            name: path.rsplit('/').next().unwrap().into(),
            size: 100,
            mtime: 1,
            qhash: Some(format!("q{path}")),
            sha256: None,
            meta: Meta { game: Some(game.into()), map: Some(map.into()), started: Some(started), player_names: vec!["Alice".into(), "Bob".into()], title: Some(path.into()), ..Default::default() },
            thumb: None,
            error: None,
        }
    }

    #[test]
    fn events_teams_and_source_tags() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = open(&dir.path().join("lib.sqlite")).unwrap();
        let mut a = scanned("p/one", "cs2", "de_nuke", 1000);
        a.meta.event = Some("Made Up Masters 2026".into());
        a.meta.extra = json!({ "rows": 1200 });
        a.meta.teams = vec!["Alpha".into(), "Bravo".into()];
        a.meta.tags = vec!["pro".into()];
        let mut b = scanned("p/two", "cs2", "de_nuke", 2000);
        b.meta.event = Some("Other Cup".into());
        b.meta.teams = vec!["Bravo".into(), "Charlie".into()];
        let ids = upsert(&mut c, &[a, b, scanned("p/three", "cs2", "de_nuke", 3000)]).unwrap();
        let count = |f: Filter| list(&c, &f, "started", true, 0, 10).unwrap().0;
        assert_eq!(count(Filter { event: vec!["Made Up Masters 2026".into()], ..Default::default() }), 1);
        assert_eq!(count(Filter { team: vec!["Bravo".into()], ..Default::default() }), 2);
        assert_eq!(count(Filter { team: vec!["Charlie".into(), "Alpha".into()], ..Default::default() }), 2);
        assert_eq!(count(Filter { tag: vec!["pro".into()], ..Default::default() }), 1);
        // A row says its event and its teams, and the listing goes by the event.
        let rows = list(&c, &Filter::default(), "event", false, 0, 10).unwrap().1;
        assert_eq!(rows.iter().map(|r| r.event.as_deref()).collect::<Vec<_>>(), [Some("Made Up Masters 2026"), Some("Other Cup"), None]);
        assert_eq!(rows[0].teams, Some(json!(["Alpha", "Bravo"])));
        // How many moments a match holds, where its file says; the rest stay empty and last.
        let rows = list(&c, &Filter::default(), "rows", true, 0, 10).unwrap().1;
        assert_eq!(rows.iter().map(|r| r.rows).collect::<Vec<_>>(), [Some(1200), None, None]);
        // A point or a slash parts words, as in a date or a file name ("2026.04", "p/one").
        assert_eq!(count(Filter { q: "made.up masters/2026".into(), ..Default::default() }), 1);
        // A dash on its own is no word.
        assert_eq!(count(Filter { q: "made.up - masters".into(), ..Default::default() }), 1);
        // Search finds the event and a team.
        assert_eq!(count(Filter { q: "masters".into(), ..Default::default() }), 1);
        assert_eq!(count(Filter { q: "charlie".into(), ..Default::default() }), 1);
        // Facets: the team facet counts matches per team, ignoring its own filter.
        let fc = facets(&c, &Filter { team: vec!["Alpha".into()], ..Default::default() }).unwrap();
        let teams: Vec<(String, i64)> = fc["team"].as_array().unwrap().iter().map(|v| (v["v"].as_str().unwrap().to_owned(), v["n"].as_i64().unwrap())).collect();
        assert_eq!(teams[0], ("Bravo".to_owned(), 2));
        assert_eq!(teams.len(), 3);
        assert_eq!(fc["event"].as_array().unwrap().len(), 1, "the event facet follows the team filter");
        // The URL form and the record.
        let f = Filter::from_query(&[("event".into(), "Other Cup".into()), ("team".into(), "Charlie".into())]);
        assert_eq!(count(f), 1);
        assert_eq!(detail(&c, ids[0]).unwrap().unwrap()["event"], "Made Up Masters 2026");
        assert_eq!(detail(&c, ids[0]).unwrap().unwrap()["tags"], json!(["pro"]));
    }

    #[test]
    fn older_catalogue_gets_the_event_column() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("old.sqlite");
        {
            let c = Connection::open(&p).unwrap();
            // The first release's items table, without `event`.
            let old = SCHEMA.replace("CREATE INDEX IF NOT EXISTS items_event ON items(event);", "");
            c.execute_batch(&old).unwrap();
            assert_eq!(c.query_row("SELECT count(*) FROM pragma_table_info('items') WHERE name = 'event'", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
        }
        let mut c = open(&p).unwrap();
        let mut a = scanned("p/one", "cs2", "de_nuke", 1000);
        a.meta.event = Some("E".into());
        upsert(&mut c, &[a]).unwrap();
        assert_eq!(list(&c, &Filter { event: vec!["E".into()], ..Default::default() }, "started", true, 0, 10).unwrap().0, 1);
    }

    #[test]
    fn filters_facets_and_search() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = open(&dir.path().join("lib.sqlite")).unwrap();
        let batch = vec![scanned("a/one", "cs2", "de_dust2", 1000), scanned("a/two", "cs2", "de_inferno", 2000), scanned("a/three", "warthunder", "avg_x", 3000)];
        let ids = upsert(&mut c, &batch).unwrap();
        assert_eq!(ids.len(), 3);
        let f = Filter { game: vec!["cs2".into()], ..Default::default() };
        let (n, rows) = list(&c, &f, "started", true, 0, 10).unwrap();
        assert_eq!(n, 2);
        assert_eq!(rows[0].map.as_deref(), Some("de_inferno"));
        // The game facet ignores the game filter; the map facet does not.
        let fc = facets(&c, &f).unwrap();
        assert_eq!(fc["game"].as_array().unwrap().len(), 2);
        assert_eq!(fc["map"].as_array().unwrap().len(), 2);
        // Search by player and by a prefix of a map.
        let f = Filter { q: "dus".into(), ..Default::default() };
        assert_eq!(list(&c, &f, "started", true, 0, 10).unwrap().0, 1);
        let f = Filter { player: vec!["Alice".into()], ..Default::default() };
        assert_eq!(list(&c, &f, "started", true, 0, 10).unwrap().0, 3);
    }

    #[test]
    fn edits_tags_collections_and_rescan_keep_user_data() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = open(&dir.path().join("lib.sqlite")).unwrap();
        let ids = upsert(&mut c, &[scanned("a/one", "cs2", "m", 1), scanned("a/two", "cs2", "m", 2)]).unwrap();
        edit(&mut c, &Edit { ids: vec![ids[0]], rating: Some(4), flag: Some(1), add_tags: vec!["clutch".into()], ..Default::default() }).unwrap();
        // A rescan of the same file keeps the rating and the tag.
        upsert(&mut c, &[scanned("a/one", "cs2", "m2", 1)]).unwrap();
        let d = detail(&c, ids[0]).unwrap().unwrap();
        assert_eq!(d["rating"], 4);
        assert_eq!(d["tags"], json!(["clutch"]));
        assert_eq!(d["map"], "m2");
        let f = Filter { q: "clutch".into(), ..Default::default() };
        assert_eq!(list(&c, &f, "name", false, 0, 10).unwrap().0, 1);
        // A manual collection and a smart one.
        let manual = create_collection(&c, "Best", None, &[ids[1]]).unwrap();
        let smart = create_collection(&c, "Four stars", Some(&Filter { rating: Some(4), ..Default::default() }), &[]).unwrap();
        let f = Filter { collection: Some(manual), ..Default::default() };
        assert_eq!(list(&c, &f, "name", false, 0, 10).unwrap().1[0].id, ids[1]);
        let f = Filter { collection: Some(smart), ..Default::default() };
        assert_eq!(list(&c, &f, "name", false, 0, 10).unwrap().1[0].id, ids[0]);
        let cols = collections(&c).unwrap();
        assert_eq!(cols.as_array().unwrap().len(), 2);
        // Tags taken off; the unused tag is gone.
        edit(&mut c, &Edit { ids: vec![ids[0]], remove_tags: vec!["clutch".into()], ..Default::default() }).unwrap();
        assert_eq!(c.query_row("SELECT count(*) FROM tags", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
    }

    #[test]
    fn duplicates_by_fingerprint() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = open(&dir.path().join("lib.sqlite")).unwrap();
        let mut a = scanned("a/one", "cs2", "m", 1);
        let mut b = scanned("b/one", "cs2", "m", 1);
        a.qhash = Some("same".into());
        b.qhash = Some("same".into());
        upsert(&mut c, &[a, b, scanned("c/x", "cs2", "m", 1)]).unwrap();
        let d = duplicates(&c, 10).unwrap();
        assert_eq!(d["groups"].as_array().unwrap().len(), 1);
        assert_eq!(d["wastedBytes"], 100);
        let f = Filter { dupes: Some(true), ..Default::default() };
        assert_eq!(list(&c, &f, "name", false, 0, 10).unwrap().0, 2);
    }

    #[test]
    fn many_items_list_fast() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = open(&dir.path().join("lib.sqlite")).unwrap();
        let games = ["cs2", "warthunder", "dcs", "r6"];
        let batch: Vec<Scanned> = (0..20_000).map(|i| scanned(&format!("p/{i}"), games[i % 4], &format!("map{}", i % 37), i as i64 * 1000)).collect();
        upsert(&mut c, &batch).unwrap();
        let t = std::time::Instant::now();
        let f = Filter { game: vec!["cs2".into()], map: vec!["map3".into()], ..Default::default() };
        let (n, _) = list(&c, &f, "started", true, 0, 200).unwrap();
        facets(&c, &f).unwrap();
        assert!(n > 0);
        // Generous for a debug build on a busy machine; the release build answers in milliseconds.
        assert!(t.elapsed().as_millis() < 3000, "{:?}", t.elapsed());
    }

    /// A match and the replay it was made from are one entry; the picture of an item without one is its match's or its level's.
    #[test]
    fn a_match_and_its_replay_are_one_entry() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = open(&dir.path().join("lib.sqlite")).unwrap();
        let mut replay = scanned("r/one.wrpl", "warthunder", "Made_Up_Field", 1000);
        replay.kind = "replay";
        let mut lonely = scanned("r/two.wrpl", "warthunder", "Made_Up_Field", 2000);
        lonely.kind = "replay";
        let mut level = scanned("l/made_up_field.glb", "warthunder", "made_up_field", 0);
        level.kind = "level";
        level.thumb = Some(vec![1, 2, 3]);
        let mut m = scanned("m/one.3dheat", "warthunder", "Made_Up_Field", 1000);
        m.thumb = Some(vec![4, 5, 6]);
        let ids = upsert(&mut c, &[replay, lonely, level, m, scanned("m/other.3dheat", "cs2", "nowhere", 5)]).unwrap();
        let (replay, lonely, level, m, other) = (ids[0], ids[1], ids[2], ids[3], ids[4]);
        c.execute("UPDATE items SET source = ?1 WHERE id = ?2", params![replay, m]).unwrap();
        let all = Filter::default();
        let fold = Filter { fold: Some(true), ..Default::default() };
        assert_eq!(list(&c, &all, "started", true, 0, 10).unwrap().0, 5);
        let (n, rows) = list(&c, &fold, "started", true, 0, 10).unwrap();
        assert_eq!(n, 4, "the converted replay is not its own entry");
        assert!(rows.iter().all(|r| r.id != replay));
        let by = |id: i64| rows.iter().find(|r| r.id == id).unwrap();
        assert!(by(m).original, "the match says its replay is kept");
        assert!(!by(other).original);
        assert_eq!(by(m).thumb_of, Some(m));
        assert_eq!(by(lonely).thumb_of, Some(level), "a replay not converted yet shows its level, whatever the case of the map's name");
        assert_eq!(by(other).thumb_of, None);
        // Counts and totals follow the same rule.
        assert_eq!(facets(&c, &fold).unwrap()["totals"]["items"], 4);
        assert_eq!(ids_of(&c, &fold).len(), 4);
        // Asking for replays, a state of conversion, copies or missing files shows every file.
        assert_eq!(list(&c, &Filter { kind: vec!["replay".into()], ..fold.clone() }, "started", true, 0, 10).unwrap().0, 2);
        assert!(!Filter { conv: vec!["current".into()], ..fold.clone() }.folds());
        assert!(!Filter { dupes: Some(true), ..fold.clone() }.folds());
        assert!(!Filter { missing: Some(true), ..fold.clone() }.folds());
        // The full list shows the replay with its match's picture.
        let rows = list(&c, &all, "started", true, 0, 10).unwrap().1;
        assert_eq!(rows.iter().find(|r| r.id == replay).unwrap().thumb_of, Some(m));
        // A match that went missing gives its replay back.
        c.execute("UPDATE items SET missing = 1 WHERE id = ?1", params![m]).unwrap();
        assert!(list(&c, &Filter { missing: Some(false), ..fold.clone() }, "started", true, 0, 10).unwrap().1.iter().any(|r| r.id == replay));
        assert_eq!(Filter::from_query(&[("fold".into(), "1".into())]).fold, Some(true));
    }

    /// A replay is left out beside its match, never instead of it: where the match is not listed, the replay is.
    #[test]
    fn a_replay_is_listed_where_its_match_is_not() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = open(&dir.path().join("lib.sqlite")).unwrap();
        c.execute_batch("INSERT INTO roots(id, path, added) VALUES (1, 'r', 0), (2, 'm', 0)").unwrap();
        let mut replay = scanned("r/evening.wrpl", "warthunder", "field", 1000);
        (replay.kind, replay.root) = ("replay", Some(1));
        let mut m = scanned("m/one.3dheat", "warthunder", "field", 1000);
        m.root = Some(2);
        let ids = upsert(&mut c, &[replay, m]).unwrap();
        let (replay, m) = (ids[0], ids[1]);
        c.execute("UPDATE items SET source = ?1 WHERE id = ?2", params![replay, m]).unwrap();
        // The person gave the replay stars, a tag and a place in a collection before it was converted.
        edit(&mut c, &Edit { ids: vec![replay], rating: Some(5), add_tags: vec!["best".into()], ..Default::default() }).unwrap();
        let coll = create_collection(&c, "Mine", None, &[replay]).unwrap();
        let fold = Filter { fold: Some(true), ..Default::default() };
        assert_eq!(ids_of(&c, &fold), [m]);
        for (what, f) in [
            ("its folder", Filter { root: Some(1), ..fold.clone() }),
            ("its stars", Filter { rating: Some(4), ..fold.clone() }),
            ("its tag", Filter { tag: vec!["best".into()], ..fold.clone() }),
            ("its collection", Filter { collection: Some(coll), ..fold.clone() }),
            ("its name", Filter { q: "evening".into(), ..fold.clone() }),
        ] {
            assert_eq!(ids_of(&c, &f), [replay], "{what}");
            assert_eq!(facets(&c, &f).unwrap()["totals"]["items"], 1, "{what}");
        }
        // A collection says as many as it lists, one saved with every file shown lists them.
        collection_add(&c, coll, &[m]).unwrap();
        let game = Filter { game: vec!["warthunder".into()], ..Default::default() };
        let one = create_collection(&c, "One entry", Some(&game), &[]).unwrap();
        let every = create_collection(&c, "Every file", Some(&Filter { fold: Some(false), ..game }), &[]).unwrap();
        for (id, n) in [(coll, 1), (one, 1), (every, 2)] {
            let said = collections(&c).unwrap().as_array().unwrap().iter().find(|x| x["id"] == id).unwrap()["count"].as_u64().unwrap();
            assert_eq!((said as usize, ids_of(&c, &Filter { collection: Some(id), ..fold.clone() }).len()), (n, n));
        }
        // Where both are, one entry.
        edit(&mut c, &Edit { ids: vec![m], rating: Some(4), ..Default::default() }).unwrap();
        assert_eq!(ids_of(&c, &Filter { rating: Some(4), ..fold }), [m]);
    }

    fn ids_of(c: &Connection, f: &Filter) -> Vec<i64> {
        ids(c, f, "started", true).unwrap()
    }

    /// 10,000 matches with their replays: the folded listing and each picture's stand-in are answered through indexes.
    #[test]
    fn one_entry_per_match_stays_quick() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = open(&dir.path().join("lib.sqlite")).unwrap();
        let mut batch: Vec<Scanned> = Vec::new();
        for i in 0..10_000 {
            let mut r = scanned(&format!("r/{i}"), "cs2", &format!("map{}", i % 37), i as i64 * 1000);
            r.kind = "replay";
            batch.push(r);
            batch.push(scanned(&format!("m/{i}"), "cs2", &format!("map{}", i % 37), i as i64 * 1000));
        }
        upsert(&mut c, &batch).unwrap();
        c.execute_batch("UPDATE items SET source = id - 1 WHERE kind = 'match'").unwrap();
        let fold = Filter { fold: Some(true), ..Default::default() };
        let (w, p) = fold.sql(&c, Dim::None).unwrap();
        let sql = format!("EXPLAIN QUERY PLAN SELECT {ROW_COLS} FROM items i WHERE {w} ORDER BY {} LIMIT 200", order_by("started", true));
        let plan: Vec<String> = c.prepare(&sql).unwrap().query_map(params_from_iter(p.iter()), |r| r.get::<_, String>(3)).unwrap().collect::<rusqlite::Result<_>>().unwrap();
        let plan = plan.join(" | ");
        assert!(plan.contains("items_source"), "{plan}");
        // The level of a map: among the levels only (hundreds), never among the matches of the game (thousands).
        assert!(plan.contains("SEARCH l USING INDEX items_kind"), "{plan}");
        assert!(!plan.contains("SCAN o") && !plan.contains("SCAN l") && !plan.contains("SCAN r"), "{plan}");
        let t = std::time::Instant::now();
        let (n, rows) = list(&c, &fold, "started", true, 0, 200).unwrap();
        facets(&c, &fold).unwrap();
        assert_eq!((n, rows.len()), (10_000, 200));
        // Generous for a debug build on a busy machine.
        assert!(t.elapsed().as_millis() < 3000, "{:?}", t.elapsed());
    }

    /// The recorder's own result is a filter of its own; a title is told apart from a file's name; the score goes along.
    /// The maps' names for showing: what most files of a map are named by, one list for the whole library.
    #[test]
    fn a_map_is_shown_by_the_name_its_files_carry() {
        let mut c = open(Path::new(":memory:")).unwrap();
        let item = |path: &str, map: &str, name: Option<&str>| {
            let mut s = scanned(path, "warthunder", map, 1000);
            s.meta.map_name = name.map(str::to_owned);
            s
        };
        let ids = upsert(&mut c, &[item("p/a.3dheat", "avg_field", Some("Old Field")), item("p/b.3dheat", "avg_field", Some("Green Field")), item("p/c.3dheat", "avg_field", Some("Green Field")), item("p/d.3dheat", "Plain", Some("Plain")), item("p/e.3dheat", "avg_hill", None)]).unwrap();
        let names = |c: &Connection| -> Vec<(String, String)> { facets(c, &Filter::default()).unwrap()["mapNames"].as_array().unwrap().iter().map(|v| (v["map"].as_str().unwrap().to_owned(), v["name"].as_str().unwrap().to_owned())).collect() };
        // The most common name comes last (the reader keeps the last one it sees); a name equal to the map is left out.
        assert_eq!(names(&c), [("avg_field".to_owned(), "Old Field".to_owned()), ("avg_field".to_owned(), "Green Field".to_owned())]);
        // The filter itself goes on by the map the file's inside names.
        assert_eq!(list(&c, &Filter { map: vec!["avg_field".into()], ..Default::default() }, "started", true, 0, 10).unwrap().0, 3);
        set_words(&mut c, &[Words { id: ids[4], map_name: Some("High Hill".into()), ..Default::default() }]).unwrap();
        assert!(names(&c).contains(&("avg_hill".to_owned(), "High Hill".to_owned())));
    }

    /// "This is me", said once: the own result of every match of that game whose file names no recorder, from that
    /// player's side and the winner. The file's own answer stays; a name that did not play gives nothing.
    #[test]
    fn the_named_player_gives_the_own_result() {
        let mut c = open(Path::new(":memory:")).unwrap();
        let sides = r#"{"Ann":"CT","Ben":"T"}"#;
        let item = |path: &str, game: &str, outcome: Option<&str>, sides: Option<&str>, own: Option<&str>| {
            let mut s = scanned(path, game, "somewhere", 1000);
            s.meta.outcome = outcome.map(str::to_owned);
            s.meta.sides = sides.map(str::to_owned);
            s.meta.own = own.map(str::to_owned);
            s
        };
        let ids = upsert(
            &mut c,
            &[
                item("p/a.3dheat", "cs2", Some("CT"), Some(sides), None),
                item("p/b.3dheat", "cs2", Some("T"), Some(sides), None),
                item("p/c.3dheat", "cs2", Some("draw"), Some(sides), None),
                item("p/d.3dheat", "cs2", Some("T"), Some(sides), Some("won")), // the file names Ben as its recorder
                item("p/e.3dheat", "cs2", Some("Red"), Some(sides), None),    // a winner in other words
                item("p/f.3dheat", "cs2", None, None, None),                  // no winner known
                item("p/g.3dheat", "dota2", Some("CT"), Some(sides), None),   // another game: not named there
            ],
        )
        .unwrap();
        let own = |c: &Connection| -> Vec<Option<String>> { ids.iter().map(|id| c.query_row("SELECT own FROM items WHERE id = ?1", params![id], |r| r.get(0)).unwrap()).collect() };
        let s = |v: &[Option<&str>]| v.iter().map(|x| x.map(str::to_owned)).collect::<Vec<_>>();
        assert_eq!(own(&c), s(&[None, None, None, Some("won"), None, None, None]), "nobody named: only the file's answer");
        // Named in any spelling of the game.
        let known = set_me(&mut c, &[("Counter-Strike 2".to_owned(), "Ann".to_owned())].into_iter().collect()).unwrap();
        assert_eq!(known, 3);
        assert_eq!(own(&c), s(&[Some("won"), Some("lost"), Some("draw"), Some("won"), None, None, None]));
        assert_eq!(me(&c).get("cs2").map(String::as_str), Some("Ann"));
        // A match read later gets it by itself; a rescan keeps it.
        let later = upsert(&mut c, &[item("p/h.3dheat", "cs2", Some("T"), Some(sides), None), item("p/a.3dheat", "cs2", Some("CT"), Some(sides), None)]).unwrap();
        let of = |c: &Connection, id: i64| -> Option<String> { c.query_row("SELECT own FROM items WHERE id = ?1", params![id], |r| r.get(0)).unwrap() };
        assert_eq!((of(&c, later[0]).as_deref(), of(&c, later[1]).as_deref()), (Some("lost"), Some("won")));
        // The filter and the facet count it like the file's own answer.
        assert_eq!(list(&c, &Filter { own: vec!["won".into()], ..Default::default() }, "started", true, 0, 10).unwrap().0, 2);
        // Someone who did not play, then nobody: back to the file's answer alone.
        set_me(&mut c, &[("cs2".to_owned(), "Zed".to_owned())].into_iter().collect()).unwrap();
        assert_eq!(own(&c), s(&[None, None, None, Some("won"), None, None, None]));
        set_me(&mut c, &Default::default()).unwrap();
        assert_eq!(own(&c)[3].as_deref(), Some("won"));
        // A newer reading of the heads (scan::words) brings sides and the reason for no result to items kept.
        set_me(&mut c, &[("cs2".to_owned(), "Ben".to_owned())].into_iter().collect()).unwrap();
        set_words(&mut c, &[Words { id: ids[5], no_result: Some("ends-early".into()), ..Default::default() }, Words { id: ids[4], sides: Some(r#"{"Ben":"Red"}"#.into()), ..Default::default() }]).unwrap();
        let extra: Option<String> = c.query_row("SELECT json_extract(extra, '$.noResult') FROM items WHERE id = ?1", params![ids[5]], |r| r.get(0)).unwrap();
        assert_eq!(extra.as_deref(), Some("ends-early"));
        assert_eq!(of(&c, ids[4]).as_deref(), Some("won"));
        set_words(&mut c, &[Words { id: ids[5], ..Default::default() }]).unwrap();
        let extra: Option<String> = c.query_row("SELECT json_extract(extra, '$.noResult') FROM items WHERE id = ?1", params![ids[5]], |r| r.get(0)).unwrap();
        assert_eq!(extra, None);
    }

    #[test]
    fn own_result_title_and_score_of_a_row() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = open(&dir.path().join("lib.sqlite")).unwrap();
        let mut won = scanned("p/Field_Battle_Ranked_1.3dheat", "warthunder", "field", 1000);
        won.meta.own = Some("won".into());
        won.meta.title = Some("Field_Battle_Ranked_1".into());
        let mut lost = scanned("p/two.3dheat", "warthunder", "field", 2000);
        lost.meta.own = Some("lost".into());
        lost.meta.title = Some("Alpha vs Bravo".into());
        lost.meta.extra = json!({ "score": { "Alpha": 13, "Bravo": 9 } });
        let ids = upsert(&mut c, &[won, lost, scanned("p/three.3dheat", "cs2", "nowhere", 3000)]).unwrap();
        let count = |c: &Connection, f: Filter| list(c, &f, "started", true, 0, 10).unwrap().0;
        assert_eq!(count(&c, Filter { own: vec!["won".into()], ..Default::default() }), 1);
        assert_eq!(count(&c, Filter { own: vec!["won".into(), "lost".into()], ..Default::default() }), 2);
        assert_eq!(count(&c, Filter::from_query(&[("own".into(), "lost".into())])), 1);
        let fc = facets(&c, &Filter { own: vec!["won".into()], ..Default::default() }).unwrap();
        let own: Vec<(String, i64)> = fc["own"].as_array().unwrap().iter().map(|v| (v["v"].as_str().unwrap_or("").to_owned(), v["n"].as_i64().unwrap())).collect();
        assert!(own.contains(&("won".into(), 1)) && own.contains(&("lost".into(), 1)) && own.contains(&(String::new(), 1)), "{own:?}");
        let rows = list(&c, &Filter::default(), "started", false, 0, 10).unwrap().1;
        assert_eq!(rows.iter().map(|r| (r.own.as_deref(), r.named)).collect::<Vec<_>>(), [(Some("won"), false), (Some("lost"), true), (None, true)]);
        assert_eq!(rows[1].score, Some(json!({ "Alpha": 13, "Bravo": 9 })));
        assert_eq!(rows[0].score, None);
        // Read again by newer words: the result goes with them, the rest of the item stays.
        set_words(&mut c, &[Words { id: ids[0], own: Some("draw".into()), ..Default::default() }]).unwrap();
        assert_eq!(count(&c, Filter { own: vec!["draw".into()], ..Default::default() }), 1);
    }
}

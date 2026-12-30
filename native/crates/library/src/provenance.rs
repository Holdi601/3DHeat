//! What a converted match was made from and by what, written into the match
//! itself: a game's next patch or a converter's next version may change the
//! formats, and a file must say years later how to read it, also when its
//! replay is long gone.
//!
//! In a `.3dheat` container it is the manifest's extension `3dheat/made-from`;
//! beside a loose table it is the key `madeFrom` of `<match>.meta.json`:
//!
//!   converter { id, name, version }, schemas [{ member, id, version }],
//!   game { id, version (as the replay says it), build (Steam's, that day) },
//!   replay { name, size, sha256, written }, converted

use std::collections::HashSet;
use std::io::{Seek, SeekFrom, Write};
use std::path::Path;

use anyhow::{anyhow, bail, Context, Result};
use heat3d_core::container::{member_bytes, Container};
use serde_json::{json, Map, Value};

use crate::intake::iso;
use crate::{db, meta, settings};

pub const KEY: &str = "3dheat/made-from";

/// Steam's build number of a game installed in one of `folders` (names under `steamapps/common`).
pub fn steam_build(libraries: &[std::path::PathBuf], folders: &[String]) -> Option<String> {
    let field = |text: &str, k: &str| {
        text.lines().find_map(|l| {
            let mut p = l.split('"').filter(|p| !p.trim().is_empty());
            (p.next()?.eq_ignore_ascii_case(k)).then(|| p.next().map(str::to_owned)).flatten()
        })
    };
    for lib in libraries {
        for e in std::fs::read_dir(lib.join("steamapps")).into_iter().flatten().flatten() {
            let n = e.file_name().to_string_lossy().into_owned();
            if !(n.starts_with("appmanifest_") && n.ends_with(".acf")) {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(e.path()) else { continue };
            if field(&text, "installdir").is_some_and(|d| folders.iter().any(|f| f.eq_ignore_ascii_case(&d))) {
                return field(&text, "buildid");
            }
        }
    }
    None
}

/// What is known before the match is read: the converter, the game's build, the replay's files.
pub fn made_from(data_dir: &Path, game: &str, converter: (&str, Option<&str>), files: &[std::path::PathBuf]) -> Value {
    let env = heat3d_plugins::Env::current(Some(data_dir));
    let steam: Vec<String> = heat3d_plugins::effective(data_dir).iter().filter(|m| m.games.iter().any(|g| g.id == game) && m.games.len() == 1).flat_map(|m| m.detect.steam.clone()).collect();
    let list: Vec<Value> = files
        .iter()
        .filter_map(|f| {
            let md = std::fs::metadata(f).ok()?;
            Some(json!({ "name": f.file_name()?.to_string_lossy(), "size": md.len(), "sha256": meta::full_hash(f).ok()?, "written": iso(crate::scan::mtime_ms(&md)) }))
        })
        .collect();
    json!({
        "converter": { "id": converter.0, "version": converter.1 },
        "game": { "id": game, "build": steam_build(&env.steam, &steam) },
        "replay": if list.len() == 1 { list[0].clone() } else { Value::Array(list) },
        "converted": iso(db::now_ms()),
    })
}

/// The game's version as the match document says it.
fn version_in(doc: &Value) -> Option<Value> {
    ["gameBuild", "game_version", "gameVersion", "clientVersion", "replayVersion", "build"]
        .iter()
        .filter_map(|k| doc.get(k))
        .find(|v| v.is_number() || v.as_str().is_some_and(|s| !s.is_empty() && !s.eq_ignore_ascii_case("unknown")))
        .cloned()
}

/// Writes `made` into a converted match (in the staging folder, before it goes to its place).
pub fn stamp(path: &Path, made: &Value) -> Result<()> {
    let mut made = made.clone();
    if path.extension().is_some_and(|x| x.eq_ignore_ascii_case("3dheat")) {
        return container(path, &mut made).with_context(|| format!("writing what {} was made from", path.display()));
    }
    let stem = meta::display_stem(path);
    let doc: Value = std::fs::read(path.with_file_name(format!("{stem}.match.json"))).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null);
    if let Some(v) = version_in(&doc) {
        made["game"]["version"] = v;
    }
    if let (Some(f), v) = (doc.get("format"), doc.get("version")) {
        made["schemas"] = json!([{ "member": format!("{stem}.match.json"), "id": f, "version": v }]);
    }
    let side = path.with_file_name(format!("{stem}.meta.json"));
    let mut m = match std::fs::read(&side) {
        Ok(b) => serde_json::from_slice(&b).context("its .meta.json")?,
        Err(_) => Value::Object(Map::new()),
    };
    m["madeFrom"] = made;
    settings::write_whole(&side, &serde_json::to_vec_pretty(&m)?)
}

/// The replay files a converted match says it was made from (their SHA-256), as `stamp` wrote them; none where it does not say.
pub fn replays_of(path: &Path) -> Vec<String> {
    let of = |v: &Value| -> Vec<String> {
        let one = |r: &Value| r["sha256"].as_str().map(str::to_owned);
        match &v["replay"] {
            Value::Array(a) => a.iter().filter_map(one).collect(),
            r => one(r).into_iter().collect(),
        }
    };
    let inside = || Some(of(Container::open(&heat3d_core::source::map(path).ok()?).ok()?.manifest.get("extensions")?.get(KEY)?));
    let v = if path.extension().is_some_and(|x| x.eq_ignore_ascii_case("3dheat")) { inside().unwrap_or_default() } else { Vec::new() };
    if !v.is_empty() {
        return v;
    }
    let side = std::fs::read(path.with_file_name(format!("{}.meta.json", meta::display_stem(path)))).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok());
    side.map(|m| of(&m["madeFrom"])).unwrap_or_default()
}

/// Whether two converted matches are of different replays, as far as they say what they were made from: the one must not
/// take the other's place. Matches from before that was written: `linked` (the catalogue has this very replay as the
/// source, and it is older than the match) says they are of one; else when they were played decides.
pub fn of_another(a: &Path, b: &Path, linked: impl Fn() -> bool) -> bool {
    let (x, y) = (replays_of(a), replays_of(b));
    if !x.is_empty() && !y.is_empty() {
        return !x.iter().any(|s| y.contains(s));
    }
    if linked() {
        return false;
    }
    let started = |p: &Path| -> Option<i64> {
        if !p.extension().is_some_and(|x| x.eq_ignore_ascii_case("3dheat")) {
            return None;
        }
        Container::open(&heat3d_core::source::map(p).ok()?).ok()?.manifest.get("started")?.as_str().and_then(meta::parse_iso)
    };
    matches!((started(a), started(b)), (Some(p), Some(q)) if (p - q).abs() > 60_000)
}

fn u16_at(b: &[u8], o: usize) -> usize {
    u16::from_le_bytes([b[o], b[o + 1]]) as usize
}

fn u32_at(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
}

/// A new manifest after the container's members, and a new central directory (docs/container.md, "Updating in
/// place"): the tables are not written again. A container too large for plain ZIP numbers keeps its own manifest,
/// and the words go beside it.
fn container(path: &Path, made: &mut Value) -> Result<()> {
    let (tail, at) = {
        let bytes = heat3d_core::source::map(path)?;
        let c = Container::open(&bytes)?;
        let mut man = c.manifest.clone();
        let of = |role: &str| man.pointer(&format!("/roles/{role}")).and_then(Value::as_str).and_then(|n| c.entry(n));
        if let Some(d) = of("match").and_then(|e| member_bytes(&bytes, e).ok()).and_then(|b| serde_json::from_slice::<Value>(&b).ok()) {
            if let Some(v) = version_in(&d) {
                made["game"]["version"] = v;
            }
        }
        made["converter"]["name"] = man.pointer("/converter/name").cloned().unwrap_or(Value::Null);
        made["schemas"] = man
            .get("members")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|m| Some(json!({ "member": m.get("name")?, "id": m.pointer("/schema/id")?, "version": m.pointer("/schema/version") })))
            .collect();
        let end = (bytes.len().saturating_sub(65_557)..=bytes.len().saturating_sub(22)).rev().find(|&i| u32_at(&bytes, i) == 0x0605_4b50).ok_or_else(|| anyhow!("not a ZIP container"))?;
        let (size, from) = (u32_at(&bytes, end + 12), u32_at(&bytes, end + 16));
        if size == u32::MAX || from == u32::MAX || u16_at(&bytes, end + 10) == 0xffff || bytes.len() as u64 + (8 << 20) >= u32::MAX as u64 {
            let side = path.with_file_name(format!("{}.meta.json", meta::display_stem(path)));
            return settings::write_whole(&side, &serde_json::to_vec_pretty(&json!({ "madeFrom": made }))?);
        }
        if !man.get("extensions").is_some_and(Value::is_object) {
            man["extensions"] = json!({});
        }
        man["extensions"][KEY] = made.clone();
        let text = serde_json::to_vec_pretty(&man)?;
        // The records of every member but the manifest, as they are.
        let mut dir = Vec::new();
        let mut count = 1u16;
        let mut o = from as usize;
        let stop = from as usize + size as usize;
        while o + 46 <= stop {
            if u32_at(&bytes, o) != 0x0201_4b50 {
                bail!("its directory reads wrongly");
            }
            let len = 46 + u16_at(&bytes, o + 28) + u16_at(&bytes, o + 30) + u16_at(&bytes, o + 32);
            if &bytes[o + 46..o + 46 + u16_at(&bytes, o + 28)] != b"manifest.json" {
                dir.extend_from_slice(&bytes[o..o + len]);
                count += 1;
            }
            o += len;
        }
        let at = bytes.len() as u32;
        // Stored, UTF-8 names, 1980-01-01.
        let mut head = Vec::new();
        for x in [20u16, 0x0800, 0, 0, 0x21] {
            head.extend_from_slice(&x.to_le_bytes());
        }
        let mut crc = flate2::Crc::new();
        crc.update(&text);
        for x in [crc.sum(), text.len() as u32, text.len() as u32] {
            head.extend_from_slice(&x.to_le_bytes());
        }
        head.extend_from_slice(&13u16.to_le_bytes());
        head.extend_from_slice(&0u16.to_le_bytes());
        let mut tail = Vec::new();
        tail.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        tail.extend_from_slice(&head);
        tail.extend_from_slice(b"manifest.json");
        tail.extend_from_slice(&text);
        let dir_at = at + tail.len() as u32;
        let mut rec = 0x0201_4b50u32.to_le_bytes().to_vec();
        rec.extend_from_slice(&20u16.to_le_bytes());
        rec.extend_from_slice(&head);
        rec.extend_from_slice(&[0; 10]);
        rec.extend_from_slice(&at.to_le_bytes());
        rec.extend_from_slice(b"manifest.json");
        // The manifest first, as when a container is written.
        rec.extend_from_slice(&dir);
        tail.extend_from_slice(&rec);
        tail.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
        tail.extend_from_slice(&[0; 4]);
        tail.extend_from_slice(&count.to_le_bytes());
        tail.extend_from_slice(&count.to_le_bytes());
        tail.extend_from_slice(&(rec.len() as u32).to_le_bytes());
        tail.extend_from_slice(&dir_at.to_le_bytes());
        tail.extend_from_slice(&[0; 2]);
        (tail, at)
    };
    let mut f = std::fs::OpenOptions::new().write(true).open(path)?;
    f.seek(SeekFrom::Start(at as u64))?;
    f.write_all(&tail)?;
    f.sync_all()?;
    drop(f);
    // It must still open, with every member it had.
    let bytes = heat3d_core::source::map(path)?;
    let c = Container::open(&bytes)?;
    let names: HashSet<&str> = c.entries.iter().map(|e| e.name.as_str()).collect();
    let all = c.manifest.get("members").and_then(Value::as_array).into_iter().flatten().filter_map(|m| m.get("name")?.as_str()).all(|n| names.contains(n));
    if !all || c.manifest.pointer("/extensions").and_then(|e| e.get(KEY)).is_none() {
        bail!("the container does not read back");
    }
    Ok(())
}

//! Packs kept in one big file, shared body by body: a car file
//! (`.h3dcars`, `src/race/carPack.ts`) and a figure pack
//! (`figures.json`, `src/figures/figurepack.ts`). A session shares only the
//! cars its laps and the figures its matches are drawn with, so each body
//! becomes a file of its own (a piece), named by its hash as every shared file
//! is: a later share with more of them sends only the new ones.
//!
//! - A car's piece: `H3DCARP1`, u32 length of a JSON header `{ "version",
//!   "ranges": [[at, bytes], ...], "car": <the car as the file has it> }`,
//!   padded to 4 bytes, then the ranges of the car file one after another: the
//!   car's shape and every image its materials use. The car's own offsets stay
//!   the file's; the page moves them (`carPieces.ts`).
//! - A figure's piece: the figure as the pack has it (JSON), with its own
//!   builds, looks and joints.
//!
//! Beside them an index: a car file's names every car (make, model, year,
//! numbers), so a member's page finds the same car for a lap as the host's
//! does, also one that is not shared; a figure pack's, the units its figures
//! are drawn for.

use crate::share::Kind;
use serde::Deserialize;
use serde_json::value::RawValue;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

/// The most header a car file may have, bytes (the largest known has 20 MB).
const MAX_HEADER: u64 = 256 << 20;
/// The most one car may take, bytes.
const MAX_PIECE: u64 = 1 << 30;

/// A body of a pack: its id, what it is called, and its piece.
pub struct Body {
    pub id: String,
    pub name: Option<String>,
    pub names: Vec<String>,
    pub path: String,
    pub size: u64,
    source: Source,
}

enum Source {
    /// A header, then these ranges of the pack's file.
    Ranges(Vec<u8>, Vec<(u64, u64)>),
    Text(String),
}

pub struct Bodies {
    pub game: String,
    pub index: (String, Vec<u8>),
    pub bodies: Vec<Body>,
}

/// Whether a pack of this kind is one file its bodies are taken out of.
pub fn one_file(kind: Kind) -> bool {
    matches!(kind, Kind::Cars | Kind::FigurePack)
}

#[derive(Deserialize)]
struct CarHeader<'a> {
    version: u32,
    game: String,
    #[serde(default)]
    source: String,
    #[serde(borrow)]
    cars: Vec<&'a RawValue>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Car {
    key: String,
    #[serde(default)]
    ordinals: Vec<i64>,
    #[serde(default)]
    make: String,
    #[serde(default)]
    model: String,
    #[serde(default)]
    year: Option<i64>,
    #[serde(default)]
    height: f64,
    data_at: u64,
    data_bytes: u64,
    #[serde(default)]
    images: Vec<Image>,
}

#[derive(Deserialize)]
struct Image {
    at: u64,
    bytes: u64,
}

fn cars(main: &Path) -> Result<Bodies, &'static str> {
    let mut f = std::fs::File::open(main).map_err(|_| "unreadable")?;
    let size = f.metadata().map_err(|_| "unreadable")?.len();
    let mut start = [0u8; 12];
    f.read_exact(&mut start).map_err(|_| "not-a-pack")?;
    // Version 1 (one gzip round every car's shell, small): shared whole.
    let version = match &start[..8] {
        b"H3DCARS2" => 2,
        b"H3DCARS3" => 3,
        _ => return Err("not-a-pack"),
    };
    let len = u32::from_le_bytes([start[8], start[9], start[10], start[11]]) as u64;
    if len > MAX_HEADER || 12 + len > size {
        return Err("not-a-pack");
    }
    let mut text = vec![0u8; len as usize];
    f.read_exact(&mut text).map_err(|_| "unreadable")?;
    let head: CarHeader = serde_json::from_slice(&text).map_err(|_| "not-a-pack")?;
    if head.version != version {
        return Err("not-a-pack");
    }
    let mut listed = Vec::with_capacity(head.cars.len());
    let mut bodies = Vec::with_capacity(head.cars.len());
    for (i, raw) in head.cars.iter().enumerate() {
        let car: Car = serde_json::from_str(raw.get()).map_err(|_| "not-a-pack")?;
        // Every car is in the index, in the file's order: a lap's car is found among all of them.
        listed.push(serde_json::json!({ "key": car.key, "ordinals": car.ordinals, "make": car.make, "model": car.model, "year": car.year, "height": car.height }));
        let mut ranges = vec![(car.data_at, car.data_bytes)];
        for im in &car.images {
            if !ranges.contains(&(im.at, im.bytes)) {
                ranges.push((im.at, im.bytes));
            }
        }
        let inside = ranges.iter().all(|(at, n)| at.checked_add(*n).is_some_and(|end| end <= size));
        let bytes = ranges.iter().map(|r| r.1).fold(0u64, u64::saturating_add);
        if !inside || bytes > MAX_PIECE {
            continue;
        }
        let listed_ranges: Vec<[u64; 2]> = ranges.iter().map(|(a, n)| [*a, *n]).collect();
        let json = format!("{{\"version\":{version},\"ranges\":{},\"car\":{}}}", serde_json::to_string(&listed_ranges).unwrap_or_default(), raw.get());
        let mut header = Vec::with_capacity(16 + json.len());
        header.extend_from_slice(b"H3DCARP1");
        header.extend_from_slice(&(json.len() as u32).to_le_bytes());
        header.extend_from_slice(json.as_bytes());
        while header.len() % 4 != 0 {
            header.push(b' ');
        }
        let name = [car.make.as_str(), &car.model.replace('_', " "), &car.year.map(|y| y.to_string()).unwrap_or_default()].join(" ").trim().to_string();
        bodies.push(Body {
            id: car.key.to_lowercase(),
            name: (!name.is_empty()).then_some(name),
            names: Vec::new(),
            path: format!("cars/{i}.h3dcar"),
            size: header.len() as u64 + bytes,
            source: Source::Ranges(header, ranges),
        });
    }
    let index = serde_json::json!({ "format": "heat3d-car-index", "version": version, "game": head.game, "source": head.source, "cars": listed });
    Ok(Bodies { game: head.game, index: ("car-index.json".into(), index.to_string().into_bytes()), bodies })
}

#[derive(Deserialize)]
struct FigureFile<'a> {
    version: u32,
    #[serde(borrow)]
    figures: BTreeMap<String, &'a RawValue>,
    #[serde(default)]
    units: BTreeMap<String, String>,
}

/// A figure's name as a file name: letters, digits, `.`, `-` and `_` as they are, the rest `%XX`
/// (`decodeURIComponent` reads it back).
fn encoded(name: &str) -> String {
    let mut out = String::new();
    for b in name.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn figures(main: &Path) -> Result<Bodies, &'static str> {
    let text = std::fs::read(main).map_err(|_| "unreadable")?;
    let pack: FigureFile = serde_json::from_slice(&text).map_err(|_| "not-a-pack")?;
    if pack.version != 1 {
        return Err("not-a-pack");
    }
    let mut named: HashMap<&str, Vec<String>> = HashMap::new();
    for (unit, figure) in &pack.units {
        named.entry(figure).or_default().push(unit.clone());
    }
    let bodies = pack
        .figures
        .iter()
        .map(|(name, raw)| Body {
            id: name.to_lowercase(),
            name: None,
            names: named.get(name.as_str()).cloned().unwrap_or_default(),
            path: format!("figures/{}.json", encoded(name)),
            size: raw.get().len() as u64,
            source: Source::Text(raw.get().to_string()),
        })
        .collect();
    let index = serde_json::json!({ "format": "heat3d-figure-index", "version": 1, "units": pack.units });
    Ok(Bodies { game: String::new(), index: ("figure-index.json".into(), index.to_string().into_bytes()), bodies })
}

/// A pack's bodies and its index.
pub fn bodies_of(main: &Path, kind: Kind) -> Result<Bodies, &'static str> {
    match kind {
        Kind::Cars => cars(main),
        Kind::FigurePack => figures(main),
        _ => Err("not-a-pack"),
    }
}

/// Writes the pack's index and the piece of each body in `units` (None: all of them) into `out`, each named by its
/// SHA-256. Returns them with their place in the shared item, and the ids found.
#[allow(clippy::type_complexity)]
pub fn write_pieces(main: &Path, kind: Kind, units: Option<&[String]>, out: &Path) -> Result<(Vec<(String, PathBuf)>, Vec<String>), &'static str> {
    let pack = bodies_of(main, kind)?;
    let want: Option<HashSet<String>> = units.map(|u| u.iter().map(|x| x.trim().to_lowercase()).collect());
    std::fs::create_dir_all(out).map_err(|_| "state")?;
    let mut file = std::fs::File::open(main).map_err(|_| "unreadable")?;
    let mut files = vec![(pack.index.0.clone(), keep(out, &pack.index.1)?)];
    let mut found = Vec::new();
    for b in &pack.bodies {
        if want.as_ref().is_some_and(|w| !w.contains(&b.id)) || found.contains(&b.id) {
            continue;
        }
        let path = match &b.source {
            Source::Text(t) => keep(out, t.as_bytes())?,
            Source::Ranges(header, ranges) => {
                let mut buf = Vec::with_capacity(b.size as usize);
                buf.extend_from_slice(header);
                for (at, n) in ranges {
                    file.seek(SeekFrom::Start(*at)).map_err(|_| "unreadable")?;
                    let had = buf.len();
                    buf.resize(had + *n as usize, 0);
                    file.read_exact(&mut buf[had..]).map_err(|_| "unreadable")?;
                }
                keep(out, &buf)?
            }
        };
        found.push(b.id.clone());
        files.push((b.path.clone(), path));
    }
    Ok((files, found))
}

/// A piece in `out` under its hash: written once, whole or not at all.
fn keep(out: &Path, bytes: &[u8]) -> Result<PathBuf, &'static str> {
    use sha2::{Digest, Sha256};
    let name = hex::encode(Sha256::digest(bytes));
    let path = out.join(&name);
    if std::fs::metadata(&path).is_ok_and(|m| m.len() == bytes.len() as u64) {
        return Ok(path);
    }
    let tmp = out.join(format!("{name}.{}.part", crate::auth::token()));
    let written = std::fs::File::create(&tmp).and_then(|mut f| f.write_all(bytes));
    if written.is_err() || std::fs::rename(&tmp, &path).is_err() {
        let _ = std::fs::remove_file(&tmp);
        return Err("state");
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("heat3d-pieces-{name}-{}", crate::auth::token()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// The repository's vectors: made packs (`native/vectors/make-share-vectors.mjs`) and the pieces of them that
    /// the page's own test reads (`src/session/packPieces.test.ts`): both sides stand on the same bytes.
    fn vectors() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../vectors/share")
    }

    #[test]
    fn the_pieces_are_those_the_page_reads() {
        for (pack, kind, units, expected) in [
            ("cars.h3dcars", Kind::Cars, vec!["SYN_Saloon_1".to_string(), "nope".into()], "cars"),
            ("figures.json", Kind::FigurePack, vec!["Tiger-I-E".into(), "tiger-i-e@synth one".into()], "figures"),
        ] {
            let out = dir(expected);
            let (files, found) = write_pieces(&vectors().join(pack), kind, Some(&units), &out).unwrap();
            assert_eq!(found.len(), units.iter().filter(|u| *u != "nope").count(), "{pack}");
            let at = vectors().join("pieces").join(expected);
            if std::env::var("HEAT3D_WRITE_VECTORS").is_ok() {
                let _ = std::fs::remove_dir_all(&at);
                for (p, disk) in &files {
                    std::fs::create_dir_all(at.join(p).parent().unwrap()).unwrap();
                    std::fs::copy(disk, at.join(p)).unwrap();
                }
            }
            let mut n = 0;
            for (p, disk) in &files {
                assert_eq!(std::fs::read(disk).unwrap(), std::fs::read(at.join(p)).unwrap(), "{pack}: {p}");
                n += 1;
            }
            assert_eq!(n, found.len() + 1, "{pack}: an index and a piece each");
            let _ = std::fs::remove_dir_all(&out);
        }
    }

    #[test]
    fn sizes_are_told_before_and_a_bad_file_is_refused() {
        let main = vectors().join("cars.h3dcars");
        let pack = bodies_of(&main, Kind::Cars).unwrap();
        assert_eq!(pack.bodies.len(), 3);
        let out = dir("sizes");
        let (files, found) = write_pieces(&main, Kind::Cars, None, &out).unwrap();
        assert_eq!(found.len(), 3);
        for b in &pack.bodies {
            let disk = &files.iter().find(|f| f.0 == b.path).unwrap().1;
            assert_eq!(std::fs::metadata(disk).unwrap().len(), b.size, "{}", b.id);
        }
        // A range past the file's end: that car is never offered.
        let mut bytes = std::fs::read(&main).unwrap();
        bytes.truncate(bytes.len() - 1);
        let cut = out.join("cut.h3dcars");
        std::fs::write(&cut, &bytes).unwrap();
        assert!(bodies_of(&cut, Kind::Cars).unwrap().bodies.len() < 3);
        for bad in [&b"H3DCARS3\xff\xff\xff\xff{}"[..], b"\x1f\x8b\x08rest of a version 1", b"", b"H3DCARS3\x02\x00\x00\x00{}"] {
            std::fs::write(&cut, bad).unwrap();
            assert!(bodies_of(&cut, Kind::Cars).is_err());
            assert!(bodies_of(&cut, Kind::FigurePack).is_err());
        }
        let _ = std::fs::remove_dir_all(&out);
    }

    #[test]
    fn a_figures_name_is_a_plain_file_name() {
        assert_eq!(encoded("a-1@us/../x y"), "a-1%40us%2F..%2Fx%20y");
    }
}

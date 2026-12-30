//! Synthetic files for tests (the library's own and the UI smoke test's):
//! containers, recordings and demos made up from nothing, never real data.

use std::io::Write;

/// A ZIP of `members`, stored (`deflate` false) or deflated.
pub fn zip(members: &[(&str, &[u8])], deflate: bool) -> Vec<u8> {
    let mut out = Vec::new();
    let mut cd = Vec::new();
    for (name, data) in members {
        let off = out.len() as u32;
        let crc = crc32(data);
        let body = if deflate {
            let mut e = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::fast());
            e.write_all(data).unwrap();
            e.finish().unwrap()
        } else {
            data.to_vec()
        };
        let method: u16 = if deflate { 8 } else { 0 };
        let head = |sig: &[u8], out: &mut Vec<u8>, central: bool| {
            out.extend_from_slice(sig);
            if central {
                out.extend_from_slice(&20u16.to_le_bytes());
            }
            out.extend_from_slice(&20u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&method.to_le_bytes());
            out.extend_from_slice(&[0, 0, 0, 0]);
            out.extend_from_slice(&crc.to_le_bytes());
            out.extend_from_slice(&(body.len() as u32).to_le_bytes());
            out.extend_from_slice(&(data.len() as u32).to_le_bytes());
            out.extend_from_slice(&(name.len() as u16).to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
        };
        head(&[0x50, 0x4b, 3, 4], &mut out, false);
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(&body);
        head(&[0x50, 0x4b, 1, 2], &mut cd, true);
        // Comment length, disk, internal and external attributes.
        cd.extend_from_slice(&[0; 10]);
        cd.extend_from_slice(&off.to_le_bytes());
        cd.extend_from_slice(name.as_bytes());
    }
    let cd_off = out.len() as u32;
    out.extend_from_slice(&cd);
    out.extend_from_slice(&[0x50, 0x4b, 5, 6, 0, 0, 0, 0]);
    out.extend_from_slice(&(members.len() as u16).to_le_bytes());
    out.extend_from_slice(&(members.len() as u16).to_le_bytes());
    out.extend_from_slice(&(cd.len() as u32).to_le_bytes());
    out.extend_from_slice(&cd_off.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

fn crc32(d: &[u8]) -> u32 {
    let mut c = !0u32;
    for &b in d {
        c ^= b as u32;
        for _ in 0..8 {
            c = if c & 1 != 0 { (c >> 1) ^ 0xEDB8_8320 } else { c >> 1 };
        }
    }
    !c
}

/// A `.3dheat` container: a manifest and a summary with two players and a small grid.
pub fn container(game: &str, map: &str, stem: &str, converter: &str, version: &str) -> Vec<u8> {
    let summary = r#"{"format":"3dheat-summary","version":2,"duration":600,"players":2,"teams":[{"name":"A"},{"name":"B"}],"winner":"A","playerStats":[{"name":"Ann"},{"name":"Ben"}],"grid":{"cell":100,"ix":[0,1,2,3,4,5],"iz":[0,-1,-1,-2,-3,-3],"p":[5,9,3,1,7,2]}}"#;
    let manifest = format!(
        r#"{{"format":"3dheat","format_version":"1.0","game":"{game}","source":"test","converter":{{"name":"{converter}","version":"{version}"}},"match":"{stem}","map":"{map}","mode":"test mode","started":"2026-01-02T03:04:05Z","roles":{{"summary":"{stem}.summary.json"}},"members":[{{"name":"{stem}.summary.json","role":"summary"}}]}}"#
    );
    zip(&[("manifest.json", manifest.as_bytes()), (&format!("{stem}.summary.json"), summary.as_bytes())], false)
}

/// A Tacview ACMI recording: a header near (lat, lon), `frames` time frames of three aircraft.
pub fn acmi(lat: f64, lon: f64, frames: usize) -> String {
    let mut s = format!(
        "FileType=text/acmi/tacview\nFileVersion=2.2\n0,ReferenceTime=2026-01-01T12:00:00Z\n0,ReferenceLongitude={lon}\n0,ReferenceLatitude={lat}\n0,DataSource=DCS 2.9.0\n0,Title=Test mission\n0,Author=Tester\n"
    );
    for f in 0..frames {
        s.push_str(&format!("#{}\n", f as f64 * 0.5));
        for (id, pilot) in [(101, "Viper 1"), (102, "Viper 2"), (103, "Bandit")] {
            let k = f as f64 * 0.001 + id as f64 * 0.0001;
            if f == 0 {
                let side = if id == 103 { "Enemies" } else { "Allies" };
                s.push_str(&format!("{id},T={k}|{}|5000,Type=Air+FixedWing,Name=F-16C,Pilot={pilot},Coalition={side}\n", k / 2.0));
            } else {
                s.push_str(&format!("{id},T={k}|{}|5000\n", k / 2.0));
            }
        }
    }
    s
}

fn varint(mut v: u64, out: &mut Vec<u8>) {
    loop {
        let b = (v & 0x7f) as u8;
        v >>= 7;
        if v == 0 {
            out.push(b);
            return;
        }
        out.push(b | 0x80);
    }
}

fn pb_str(field: u64, s: &str, out: &mut Vec<u8>) {
    varint(field << 3 | 2, out);
    varint(s.len() as u64, out);
    out.extend_from_slice(s.as_bytes());
}

/// A Source 2 demo: the file header (server, map, game folder, build) and the file info (the length).
pub fn dem(map: &str, game_dir: &str, seconds: f32) -> Vec<u8> {
    let mut header = Vec::new();
    pb_str(1, "PBDEMS2", &mut header);
    pb_str(3, "Test server", &mut header);
    pb_str(5, map, &mut header);
    pb_str(6, game_dir, &mut header);
    varint(13 << 3, &mut header);
    varint(1234, &mut header);
    let mut cmd = Vec::new();
    varint(1, &mut cmd);
    varint(0, &mut cmd);
    varint(header.len() as u64, &mut cmd);
    cmd.extend_from_slice(&header);
    let mut info = Vec::new();
    varint(1 << 3 | 5, &mut info);
    info.extend_from_slice(&seconds.to_le_bytes());
    let mut out = b"PBDEMS2\0".to_vec();
    let info_at = 16 + cmd.len() + 64;
    out.extend_from_slice(&(info_at as u32).to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&cmd);
    out.extend_from_slice(&[0u8; 64]);
    varint(2, &mut out);
    varint(0, &mut out);
    varint(info.len() as u64, &mut out);
    out.extend_from_slice(&info);
    out
}

/// A small PNG: a gradient.
pub fn png(w: u32, h: u32) -> Vec<u8> {
    let mut out = Vec::new();
    {
        let mut e = png::Encoder::new(&mut out, w, h);
        e.set_color(png::ColorType::Rgb);
        e.set_depth(png::BitDepth::Eight);
        let mut wr = e.write_header().unwrap();
        let data: Vec<u8> = (0..w * h).flat_map(|i| [(i % w * 255 / w) as u8, (i / w * 255 / h) as u8, 90]).collect();
        wr.write_image_data(&data).unwrap();
    }
    out
}

/// What is wrong with a converted match (`whole`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Flaw {
    None,
    /// Nobody is in its table.
    Nobody,
    /// The converter says that something is missing.
    Incomplete,
    /// The converter gives no verdict.
    Silent,
    /// The converter calls it good, but does not count what it could not read.
    Uncounted,
    /// The converter counted losses, and calls it good all the same.
    Lost,
    /// A byte of the table changed after its checksum was written.
    Damaged,
}

/// A table of `people` walking for `seconds`, one row a second each, with the converter's verdict in it.
pub fn table(people: &[&str], seconds: usize, check: Option<&str>) -> Vec<u8> {
    use parquet::data_type::{ByteArray, ByteArrayType, DoubleType};
    use parquet::file::{metadata::KeyValue, properties::WriterProperties, writer::SerializedFileWriter};
    let schema = parquet::schema::parser::parse_message_type("message m { required double x; required double y; required double z; required double time; required binary player (UTF8); }").unwrap();
    let kv = check.map(|c| vec![KeyValue::new("heat3d_check".into(), c.to_owned())]);
    let mut w = SerializedFileWriter::new(Vec::new(), schema.into(), WriterProperties::builder().set_key_value_metadata(kv).build().into()).unwrap();
    let mut g = w.next_row_group().unwrap();
    let rows: Vec<(usize, usize)> = (0..seconds).flat_map(|t| (0..people.len().max(1)).map(move |p| (t, p))).collect();
    for k in 0..4 {
        let v: Vec<f64> = rows.iter().map(|&(t, p)| match k { 0 => p as f64 * 10.0 + t as f64, 1 => 0.0, 2 => t as f64 * 0.5 - p as f64, _ => t as f64 }).collect();
        let mut c = g.next_column().unwrap().unwrap();
        c.typed::<DoubleType>().write_batch(&v, None, None).unwrap();
        c.close().unwrap();
    }
    let names: Vec<ByteArray> = rows.iter().map(|&(_, p)| ByteArray::from(people.get(p).copied().unwrap_or(""))).collect();
    let mut c = g.next_column().unwrap().unwrap();
    c.typed::<ByteArrayType>().write_batch(&names, None, None).unwrap();
    c.close().unwrap();
    g.close().unwrap();
    w.into_inner().unwrap()
}

/// A whole converted match as a finished converter writes it: table, match document, checksums, verdict; with `flaw`, not quite.
pub fn whole(game: &str, map: &str, stem: &str, converter: &str, version: &str, flaw: Flaw) -> Vec<u8> {
    use sha2::{Digest, Sha256};
    let check = match flaw {
        Flaw::Silent => None,
        Flaw::Incomplete => Some(r#"{"v":1,"verdict":"incomplete","reasons":["A message of the new game version is not read"],"checks":[],"unknown":["msg 77"]}"#),
        Flaw::Uncounted => Some(r#"{"v":1,"verdict":"good","reasons":[],"checks":[{"id":"undecoded","ok":null}],"unknown":["undecoded"]}"#),
        _ => Some(r#"{"v":1,"verdict":"good","reasons":[],"checks":[{"id":"undecoded","ok":true}],"unknown":[]}"#),
    };
    let people: &[&str] = if flaw == Flaw::Nobody { &[] } else { &["Ann", "Ben", "Suspect 1"] };
    let mut table = table(people, 120, check);
    let doc = serde_json::json!({
        "format": "3dheat-match", "version": 2, "gameVersion": "1.2.3", "players": [{ "name": "Ann" }, { "name": "Ben" }],
        "people": [{ "name": "Ann" }, { "name": "Ben" }, { "name": "Suspect 1" }],
        "selfCheck": { "completeness": { "lost": if flaw == Flaw::Lost { 3 } else { 0 } } },
    })
    .to_string();
    let sha = |b: &[u8]| crate::meta::hex(&Sha256::digest(b));
    let (t, d) = (format!("{stem}.parquet"), format!("{stem}.match.json"));
    let manifest = serde_json::json!({
        "format": "3dheat", "format_version": "1.0", "game": game, "source": "test", "converter": { "name": converter, "version": version },
        "match": stem, "map": map, "started": "2026-01-02T03:04:05Z", "roles": { "table": t, "match": d },
        "members": [
            { "name": t, "role": "table", "sha256": sha(&table) },
            { "name": d, "role": "match", "sha256": sha(doc.as_bytes()), "schema": { "id": "3dheat-match", "version": 2 } },
        ],
    })
    .to_string();
    if flaw == Flaw::Damaged {
        table[100] ^= 0xff;
    }
    zip(&[("manifest.json", manifest.as_bytes()), (&t, &table), (&d, doc.as_bytes())], false)
}

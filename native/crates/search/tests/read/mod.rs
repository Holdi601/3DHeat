//! Reading `native/vectors/search`, for the tests of the counts and of the core over them.

use std::io::Read;

use serde_json::Value;

pub fn vector(name: &str) -> Value {
    let gz = std::fs::read(format!("{}/../../vectors/search/{name}.json.gz", env!("CARGO_MANIFEST_DIR"))).unwrap();
    let mut s = String::new();
    flate2::read::GzDecoder::new(&gz[..]).read_to_string(&mut s).unwrap();
    serde_json::from_str(&s).unwrap()
}

/// Base64, as the vectors have it: too little to need a crate for.
pub fn bytes(s: &str) -> Vec<u8> {
    let v = |c: u8| match c {
        b'A'..=b'Z' => c - b'A',
        b'a'..=b'z' => c - b'a' + 26,
        b'0'..=b'9' => c - b'0' + 52,
        b'+' => 62,
        _ => 63,
    } as u32;
    let mut out = Vec::with_capacity(s.len() / 4 * 3);
    for q in s.trim_end_matches('=').as_bytes().chunks(4) {
        let n = q.iter().fold(0, |n, &c| n << 6 | v(c)) << (6 * (4 - q.len()));
        out.extend_from_slice(&n.to_be_bytes()[1..q.len()]);
    }
    out
}

/// An answer's arrays: name, type and bytes.
pub fn arrays(head: &Value, bytes: &[u8]) -> Vec<(String, String, Vec<u8>)> {
    let width = |t: &str| t[1..].parse::<usize>().unwrap() / 8;
    let list = head.as_array().unwrap().iter().map(|e| {
        let (t, at, n) = (e[1].as_str().unwrap(), e[2].as_u64().unwrap() as usize, e[3].as_u64().unwrap() as usize);
        (e[0].as_str().unwrap().to_owned(), t.to_owned(), bytes[at..at + n * width(t)].to_vec())
    });
    list.collect()
}

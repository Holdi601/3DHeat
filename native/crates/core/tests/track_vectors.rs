//! The GPU tracks' keys against the shared vectors (`native/vectors/tracks`): the rows and what
//! the page's store (`src/render/gpuTracks/store.ts`) builds of them, written by
//! `src/render/gpuTracks/coreKeys.test.ts`. The core's port (`tracks.rs`) must give the same key
//! ranges, spans, chunk spans and keys bit for bit; the attitudes within one step of a byte
//! (sin and cos may differ in their last bit between V8 and fdlibm) and their gap bits exactly.

use std::path::PathBuf;

use heat3d_core::people::{self, PeopleInput, Said};
use heat3d_core::tracks::{build_keys, build_keys_with, AimInput, GearInput, Ids, TrackInput, TrackOptions, TrackRequest, GAP_BIT, PERSON_U32};

fn dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../vectors/tracks")
}

fn words(b: &[u8]) -> Vec<u32> {
    b.chunks_exact(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect()
}

fn floats(b: &[u8]) -> Vec<f32> {
    words(b).into_iter().map(f32::from_bits).collect()
}

#[derive(serde::Deserialize)]
struct Case {
    name: String,
    #[serde(flatten)]
    req: TrackRequest,
}

/// The aim case's columns after the others in its rows file (`coreKeys.test.ts` `AIM_F32`, then `kind`).
const AIM_F32: [&str; 7] = ["turretYaw", "gunPitch", "viewYaw", "viewPitch", "alive", "LandingGear", "AGL"];
/// The guns case's (rows per gun, `GUNS_F32`, then `weapon`).
const GUNS_F32: [&str; 3] = ["turretYaw", "turretPitch", "gunId"];

/// The people cases' (`PEOPLE_F32`, then `stance`).
const PEOPLE_F32: [&str; 6] = ["crouch", "prone", "leaning", "airborne", "downed", "viewPitch"];

#[test]
fn core_keys_are_the_page_keys() {
    let cases: Vec<Case> = serde_json::from_str(&std::fs::read_to_string(dir().join("cases.json")).unwrap()).unwrap();
    assert_eq!(cases.len(), 6);
    for c in cases {
        let rows = std::fs::read(dir().join(match c.name.as_str() {
            "aim" => "aim-rows.bin",
            "guns" => "guns-rows.bin",
            "people" | "people-words" => "people-rows.bin",
            _ => "rows.bin",
        }))
        .unwrap();
        let head = words(&rows[..8]);
        let (n, persons) = (head[0] as usize, head[1] as usize);
        let col = |k: usize| &rows[8 + k * n * 4..8 + (k + 1) * n * 4];
        let (px, py, pz, time, yaw, pitch, roll) = (floats(col(0)), floats(col(1)), floats(col(2)), floats(col(3)), floats(col(4)), floats(col(5)), floats(col(6)));
        let (person, ev) = (words(col(7)), words(col(8)));
        let shared = &rows[8 + 9 * n * 4..8 + 9 * n * 4 + persons];
        // The aim columns, right after the shared flags.
        let after = 8 + 9 * n * 4 + persons;
        let names: &[&str] = match c.name.as_str() {
            "aim" => &AIM_F32,
            "guns" => &GUNS_F32,
            "people" | "people-words" => &PEOPLE_F32,
            _ => &[],
        };
        let extra: Vec<Vec<f32>> = (0..names.len()).map(|k| floats(&rows[after + k * n * 4..after + (k + 1) * n * 4])).collect();
        // The aim case's kind, the guns case's weapon: a category column after the numbers.
        let kind = if names.is_empty() { Vec::new() } else { words(&rows[after + names.len() * n * 4..after + (names.len() + 1) * n * 4]) };
        let named = |name: &Option<String>| name.as_ref().map(|n| &extra[names.iter().position(|a| a == n).unwrap_or_else(|| panic!("no column {n}"))][..]);
        let own: Vec<bool> = c.req.own.iter().map(|&b| b != 0).collect();
        let inp = TrackInput { px: &px, py: &py, pz: &pz, time: &time, person: &person, yaw: Some(&yaw), pitch: Some(&pitch), roll: Some(&roll), events: Some((Ids::U32(&ev), &own)), shared: Some(shared), persons: c.req.persons as usize };
        let opts = TrackOptions { units: c.req.units, max_keys: c.req.max_keys as usize };
        let a = c.req.aim.clone().unwrap_or_default();
        let (airborne, death): (Vec<bool>, Vec<bool>) = (a.airborne.iter().map(|&v| v != 0).collect(), a.death.iter().map(|&v| v != 0).collect());
        let main_gun: Vec<bool> = a.main_gun.iter().map(|&v| v != 0).collect();
        let aim = c.req.aim.as_ref().map(|_| AimInput {
            yaw: named(&a.yaw),
            yaw_radians: a.yaw_radians,
            pitch: named(&a.pitch),
            step: named(&a.step),
            view_yaw: named(&a.view_yaw),
            view_pitch: named(&a.view_pitch),
            hull_yaw: Some(&yaw),
            hull_pitch: Some(&pitch),
            dropped: a.dropped,
            kind: a.kind.as_ref().map(|_| (Ids::U32(&kind), &airborne[..])),
            alive: named(&a.alive),
            death: a.events.as_ref().map(|_| (Ids::U32(&ev), &death[..])),
            pitch_radians: a.pitch_radians,
            gun: named(&a.gun_id).map(|g| (g, a.weapon.as_ref().map(|_| (Ids::U32(&kind), &main_gun[..])))),
        });
        let g = c.req.gear.clone().unwrap_or_default();
        let gear = c.req.gear.as_ref().map(|_| GearInput { gear: named(&g.gear), agl: named(&g.agl), flying: &g.flying });
        let w = c.req.people.clone().unwrap_or_default();
        let (codes, leans) = (people::values(&w.stance_codes), people::values(&w.lean_values));
        let crowd = c.req.people.as_ref().map(|_| PeopleInput {
            legs: &w.legs,
            seeds: &w.seeds,
            stance: w.stance.as_ref().map(|_| Said::Words(Ids::U32(&kind), &codes)),
            crouch: named(&w.crouch),
            prone: named(&w.prone),
            downed: named(&w.downed),
            lean: named(&w.lean).map(|v| if w.lean_values.is_some() { Said::Words(Ids::U32(&kind), &leans) } else { Said::Numbers(v) }),
            air: named(&w.air),
            ground: w.ground,
        });
        let k = if aim.is_some() || gear.is_some() || crowd.is_some() { build_keys_with(&inp, &opts, aim.as_ref(), gear.as_ref(), crowd.as_ref()) } else { build_keys(&inp, &opts) }.expect("keys");
        let want = std::fs::read(dir().join(format!("{}.bin", c.name))).unwrap();
        let w = words(&want);
        let (keys, chunk_u32, wp) = (w[0] as usize, w[1] as usize, w[2] as usize);
        assert_eq!(wp, persons);
        assert_eq!(k.keys, keys, "{}: keys", c.name);
        assert_eq!(k.samples, w[4] as usize, "{}: samples", c.name);
        assert_eq!(k.tolerance as f32, f32::from_bits(w[3]), "{}: tolerance", c.name);
        assert_eq!(w[6] == 1, k.keys_aim.is_some(), "{}: aim keys there", c.name);
        let mut at = 7;
        let mut take = |len: usize| {
            let s = w[at..at + len].to_vec();
            at += len;
            s
        };
        let entries = take(persons * PERSON_U32);
        let keys_a = take(keys * 2);
        let keys_b = take(keys);
        let chunks = take(chunk_u32);
        let aim_words = if w[6] == 1 { Some(take(keys)) } else { None };
        assert_eq!(k.person_words(), entries, "{}: persons' entries", c.name);
        assert_eq!(k.chunks, chunks, "{}: chunk spans", c.name);
        assert_eq!(k.keys_a, keys_a, "{}: keys", c.name);
        if let (Some(got), Some(want), true) = (&k.keys_aim, &aim_words, crowd.is_some()) {
            // A person's word: the stride within a 1,024th or two (sin, cos and hypot may differ in their last bit), the rest exactly.
            let differ: Vec<usize> = (0..keys)
                .filter(|&j| {
                    let turn = (got[j] & 1023).wrapping_sub(want[j] & 1023) & 1023;
                    got[j] >> 10 != want[j] >> 10 || turn.min(1024 - turn) > 2
                })
                .collect();
            let of = |f: &dyn Fn(u32) -> bool| want.iter().filter(|&&v| f(v)).count();
            let (low, lying, supine, backwards, air) = (of(&|v| (v >> 10) & 127 > 20), of(&|v| (v >> 10) & 127 == 126), of(&|v| v & (1 << 17) != 0), of(&|v| v & (1 << 18) != 0), of(&|v| v & (1 << 19) != 0));
            println!("{}: {} of {keys} people's words differ; {low} low, {lying} lying, {supine} on the back, {backwards} backwards, {air} in the air", c.name, differ.len());
            assert!(low > 100 && lying > 50 && supine > 20 && backwards > 20 && air > 5, "{}: people of every kind", c.name);
            // A row at the very edge of a rule may fall either way.
            assert!(differ.len() * 1000 <= keys, "{}: first {:?}: {:08x} vs {:08x}", c.name, differ.first(), got[differ[0]], want[differ[0]]);
        } else if let (Some(got), Some(want)) = (&k.keys_aim, &aim_words) {
            let differ: Vec<usize> = (0..keys).filter(|&j| got[j] != want[j]).collect();
            assert!(differ.is_empty(), "{}: {} aim keys differ, first {:?}: {:08x} vs {:08x}", c.name, differ.len(), differ.first(), got[differ[0]], want[differ[0]]);
            let turrets = want.iter().filter(|&&v| v & 0xffff < 0xfffe).count();
            let gear_up = want.iter().filter(|&&v| v == heat3d_core::tracks::GEAR_UP_WORD).count();
            println!("{}: aim keys equal, {turrets} with a turret, {gear_up} with the gear up", c.name);
            assert!(turrets > 100 && (gear_up > 50 || c.name == "guns"), "{}: turrets and gear in the keys", c.name);
        }
        let mut exact = 0;
        for (j, (&a, &b)) in k.keys_b.iter().zip(&keys_b).enumerate() {
            assert_eq!(a & GAP_BIT, b & GAP_BIT, "{}: gap bit of key {j}", c.name);
            let near = (0..4).all(|i| {
                let (x, y) = ((a >> (i * 8)) as u8 as i8 as i32, (b >> (i * 8)) as u8 as i8 as i32);
                let (x, y) = if i == 3 { (x & 0x7f, y & 0x7f) } else { (x, y) };
                (x - y).abs() <= 1
            });
            assert!(near, "{}: attitude of key {j}: {a:08x} vs {b:08x}", c.name);
            exact += (a == b) as usize;
        }
        let gaps = k.persons.iter().filter(|p| p.gaps).count();
        let tracks = k.persons.iter().filter(|p| p.count > 0).count();
        println!("{}: {} keys of {} samples, tolerance {}, {tracks} tracks, {gaps} with gaps, attitudes {exact}/{} exact", c.name, k.keys, k.samples, k.tolerance, k.keys);
        assert!(gaps > 0 && tracks > 10);
        assert!(exact * 100 >= keys * 99, "{}: {exact} of {keys} attitudes exact", c.name);
    }
}

/// The core's key build at scale, timed (release, by hand):
/// `HEAT3D_TRACK_ROWS=100000000 HEAT3D_TRACK_PERSONS=400000 cargo test --release -p heat3d-core --test track_vectors -- --ignored --nocapture`.
/// Synthetic circles, time-major as a load is, yaw and pitch on every row.
#[test]
#[ignore]
fn core_keys_at_scale() {
    let env = |k: &str, d: usize| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
    let (n, persons) = (env("HEAT3D_TRACK_ROWS", 10_000_000), env("HEAT3D_TRACK_PERSONS", 20_000));
    let t = std::time::Instant::now();
    let (mut px, mut py, mut pz, mut time, mut yaw, mut pitch, mut person) = (vec![0f32; n], vec![0f32; n], vec![0f32; n], vec![0f32; n], vec![0f32; n], vec![0f32; n], vec![0u32; n]);
    for r in 0..n {
        let (p, k) = (r % persons, r / persons);
        let a = p as f32 * 0.37 + k as f32 * 0.02;
        let rad = 200.0 + (p % 97) as f32 * 7.0;
        px[r] = (p % 300) as f32 * 30.0 + rad * a.sin();
        py[r] = 100.0 + (p % 13) as f32;
        pz[r] = (p / 300) as f32 * 30.0 - rad * a.cos();
        time[r] = k as f32 * 0.5;
        yaw[r] = a;
        pitch[r] = 0.05;
        person[r] = p as u32;
    }
    println!("{n} rows, {persons} persons made in {:.1} s", t.elapsed().as_secs_f64());
    let inp = TrackInput { px: &px, py: &py, pz: &pz, time: &time, person: &person, yaw: Some(&yaw), pitch: Some(&pitch), roll: None, events: None, shared: None, persons };
    for _ in 0..2 {
        let k = build_keys(&inp, &TrackOptions { units: 1.0, max_keys: 1 << 28 }).expect("keys");
        println!("keys {} of {} samples, tolerance {}, {:.0} MB, built in {:.0} ms", k.keys, k.samples, k.tolerance, k.bytes() as f64 / 1e6, k.build_ms);
    }
}

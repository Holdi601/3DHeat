//! The vehicle-hit store at a machine's scale (docs/vehicle-hits.md#in-the-app): made-up hits in the viewer's
//! layout appended through the protocol in the page's batch size, then the panel's counts and one vehicle's hits
//! paged back. Prints rows, bytes, the process's peak and each step's time; fails when the peak is more than the
//! store plus a margin (a column copied into a larger one would show here) or a step is wrong. Ignored by default
//! (it takes gigabytes); refuses to start with less free memory than its store plus 6 GB.
//!
//!   HITS_SCALE_ROWS=100000000 cargo test --release -p heat3d-core --test hit_scale -- --ignored --nocapture

use std::time::Instant;

use heat3d_core::service::Core;
use heat3d_proto::v1::{self, envelope::Body};
use heat3d_proto::{frame, unframe, PROTOCOL};

/// The viewer's core schema (`src/vehicle/mass/coreHits.ts` `CORE_SCHEMA`), widths in bytes.
const SCHEMA: [(&str, u32); 32] = [
    ("match", 4), ("time", 4), ("victim", 4), ("attacker", 4), ("victimPlayer", 4), ("attackerPlayer", 4), ("victimTeam", 1), ("attackerTeam", 1),
    ("part", 2), ("lx", 2), ("ly", 2), ("lz", 2), ("dx", 1), ("dy", 1), ("dz", 1), ("yaw", 2), ("pitch", 2), ("dist", 2), ("dh", 2), ("calibre", 2),
    ("ammoType", 2), ("ammoName", 2), ("result", 1), ("effects", 4), ("flags", 1), ("flags2", 1), ("speed", 2), ("damage", 2),
    ("dSpeed", 2), ("dSpeedSrc", 1), ("dDescent", 2), ("dDescentSrc", 1),
];

fn call(core: &Core, body: Body, input: &[u8]) -> (Body, usize) {
    let out = core.handle(&frame(&v1::Envelope { protocol: PROTOCOL, id: 1, body: Some(body), ..Default::default() }, input));
    let (env, payload) = unframe(&out).unwrap();
    (env.body.unwrap(), payload.len())
}

#[test]
#[ignore]
fn a_machine_sized_hit_store() {
    let rows: usize = std::env::var("HITS_SCALE_ROWS").ok().and_then(|v| v.parse().ok()).unwrap_or(100_000_000);
    let width: usize = SCHEMA.iter().map(|c| c.1 as usize).sum();
    let bytes = (rows * width) as u64;
    let free = heat3d_core::memory::available_bytes();
    assert!(free > bytes + (6 << 30), "{} GB free, {} GB + 6 needed", free >> 30, bytes >> 30);
    let cols: Vec<v1::HitColumnSpec> = SCHEMA.iter().map(|(n, w)| v1::HitColumnSpec { name: n.to_string(), width: *w }).collect();
    let core = Core::new();
    let Body::HitStoreInfo(start) = call(&core, Body::HitStoreAppend(v1::HitStoreAppend { handle: 0, columns: cols.clone(), rows: 0, reserve_bytes: 0 }), &[]).0 else { panic!() };
    // The page's batch: 16 MB.
    let batch = (16usize << 20) / width;
    let mut payload = Vec::new();
    let base = heat3d_core::memory::current_bytes();
    let t0 = Instant::now();
    let mut done = 0usize;
    let mut seed = 7u64;
    while done < rows {
        let n = batch.min(rows - done);
        payload.clear();
        for (name, w) in SCHEMA {
            let w = w as usize;
            let at = payload.len();
            payload.resize(at + (n * w).div_ceil(8) * 8, 0);
            for i in 0..n {
                seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                // 400 vehicles, the first ones hit most; 60 shells; every other value made up.
                let v: u32 = match name {
                    "victim" | "attacker" => ((seed >> 33) % 400) as u32 * ((seed >> 20) % 2) as u32,
                    "match" => ((done + i) / 1500) as u32,
                    "ammoType" | "ammoName" => ((seed >> 40) % 60) as u32,
                    "victimTeam" | "attackerTeam" => 1 + ((seed >> 50) % 2) as u32,
                    _ => (seed >> 24) as u32,
                };
                payload[at + i * w..at + (i + 1) * w].copy_from_slice(&v.to_le_bytes()[..w]);
            }
        }
        let (b, _) = call(&core, Body::HitStoreAppend(v1::HitStoreAppend { handle: start.handle, columns: cols.clone(), rows: n as u64, reserve_bytes: 0 }), &payload);
        let Body::HitStoreInfo(i) = b else { panic!("{b:?}") };
        assert!(!i.full, "the machine is full at {done} hits");
        done += n;
    }
    let append = t0.elapsed();
    drop(payload);
    let t1 = Instant::now();
    let names: Vec<String> = ["victim", "attacker", "ammoType", "ammoName", "victimTeam", "match"].iter().map(|s| s.to_string()).collect();
    let Body::HitStoreCounts(c) = call(&core, Body::HitStoreCount(v1::HitStoreCount { handle: start.handle, columns: names }), &[]).0 else { panic!() };
    assert_eq!(c.rows, rows as u64);
    let count = t1.elapsed();
    let t2 = Instant::now();
    let (mut offset, mut got, mut total) = (0u64, 0u64, 0u64);
    loop {
        let (b, _) = call(&core, Body::HitStoreSelect(v1::HitStoreSelect { handle: start.handle, column: "victim".into(), codes: vec![7], offset, limit: 1 << 19 }), &[]);
        let Body::HitStoreRows(r) = b else { panic!("{b:?}") };
        total = r.total;
        got += r.rows;
        offset += r.rows;
        if r.rows == 0 || offset >= r.total {
            break;
        }
    }
    let select = t2.elapsed();
    assert_eq!(got, total);
    let peak = heat3d_core::memory::peak_bytes().saturating_sub(base);
    println!(
        "{rows} hits, {:.2} GB: appended in {:.1} s, counts {:.2} s, one vehicle's {total} hits paged in {:.2} s; process peak {:.2} GB over its start",
        bytes as f64 / 1e9,
        append.as_secs_f64(),
        count.as_secs_f64(),
        select.as_secs_f64(),
        peak as f64 / 1e9
    );
    // The store and its last part per column, the batch in flight and the selection's index: never a column twice.
    assert!(peak < bytes + bytes / 4 + (512 << 20), "peak {peak} for a store of {bytes}");
}

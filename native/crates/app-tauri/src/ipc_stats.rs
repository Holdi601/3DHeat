//! The page's calls into the app, counted (`HEAT3D_IPC_STATS=1`): every five seconds
//! the commands called, how often and how many bytes they carried, on stderr. Off
//! unless asked for: a probe's way to see what a busy window is sending.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use tauri::ipc::{Invoke, InvokeBody};
use tauri::Runtime;

static COUNTS: Mutex<Option<HashMap<String, (u64, u64)>>> = Mutex::new(None);

/// `handler`, with its calls counted when `HEAT3D_IPC_STATS` is set.
pub fn counted<R: Runtime>(handler: impl Fn(Invoke<R>) -> bool + Send + Sync + 'static) -> impl Fn(Invoke<R>) -> bool + Send + Sync + 'static {
    let on = std::env::var_os("HEAT3D_IPC_STATS").is_some();
    if on {
        *COUNTS.lock().unwrap_or_else(|e| e.into_inner()) = Some(HashMap::new());
        std::thread::spawn(|| loop {
            std::thread::sleep(Duration::from_secs(5));
            let taken = COUNTS.lock().unwrap_or_else(|e| e.into_inner()).as_mut().map(std::mem::take).unwrap_or_default();
            let mut list: Vec<_> = taken.into_iter().collect();
            list.sort_by(|a, b| b.1 .1.cmp(&a.1 .1).then(b.1 .0.cmp(&a.1 .0)));
            let line: Vec<String> = list.iter().take(12).map(|(c, (n, b))| format!("{c} {n}x {:.1} MB", *b as f64 / 1e6)).collect();
            eprintln!("ipc 5 s: {}", if line.is_empty() { "nothing".into() } else { line.join(", ") });
        });
    }
    move |invoke: Invoke<R>| {
        // The UI thread's own time for the command (`ui_watch`): the handler runs a sync command
        // there and returns; an async one is only started.
        let watch = crate::ui_watch::on().then(|| {
            let bytes = match invoke.message.payload() {
                InvokeBody::Raw(v) => v.len() as u64,
                InvokeBody::Json(_) => 0,
            };
            (invoke.message.command().to_string(), heat3d_viewport::wall_ms(), bytes)
        });
        if on {
            let bytes = match invoke.message.payload() {
                InvokeBody::Raw(v) => v.len() as u64,
                InvokeBody::Json(v) => v.to_string().len() as u64,
            };
            if let Some(m) = COUNTS.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
                let e = m.entry(invoke.message.command().to_string()).or_default();
                e.0 += 1;
                e.1 += bytes;
                // A frame packet's sections (`framePacket.ts`: magic, version, seq, count, then tag, words, body).
                if let (InvokeBody::Raw(v), "viewport_frame") = (invoke.message.payload(), invoke.message.command()) {
                    let w = |i: usize| v.get(i * 4..i * 4 + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
                    let mut at = 4;
                    for _ in 0..w(3).unwrap_or(0).min(64) {
                        let (Some(tag), Some(len)) = (w(at), w(at + 1)) else { break };
                        let e = m.entry(format!("frame#{tag}")).or_default();
                        e.0 += 1;
                        e.1 += len as u64 * 4;
                        // The marks over the picture (13) by part: lines, static, triangles, ground, under the units.
                        if tag == 13 {
                            let mut i = at + 2;
                            let part = |name: &str, words: u64, m: &mut HashMap<String, (u64, u64)>| {
                                if words > 0 {
                                    let e = m.entry(format!("top.{name}")).or_default();
                                    e.0 += 1;
                                    e.1 += words * 4;
                                }
                            };
                            let n = w(i).unwrap_or(0) as u64 * 7;
                            part("lines", n, m);
                            i += 1 + n as usize;
                            let (count, new) = (w(i + 1).unwrap_or(0) as u64 * 7, w(i + 2) == Some(1));
                            part("static", if new { count } else { 0 }, m);
                            i += 3 + if new { count as usize } else { 0 };
                            for name in ["tris", "ground"] {
                                let (count, new) = (w(i).unwrap_or(0) as u64 * 7, w(i + 1) == Some(1));
                                part(name, if new { count } else { 0 }, m);
                                i += 2 + if new { count as usize } else { 0 };
                            }
                            part("under", w(i + 1).unwrap_or(0) as u64 * 7, m);
                        }
                        at += 2 + len as usize;
                    }
                }
            }
        }
        let handled = handler(invoke);
        if let Some((name, started, bytes)) = watch {
            crate::ui_watch::command(&name, started, bytes);
        }
        handled
    }
}

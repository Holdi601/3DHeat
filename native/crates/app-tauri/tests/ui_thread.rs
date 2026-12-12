//! Tauri runs a command that is not `async` on the window's own thread: anything slow there (a cache
//! opened, a file read, a lock or channel a busy thread holds) freezes the whole window, page included
//! (FB12-R1). This reads the app's sources and fails on a synchronous command that does such work.

use std::path::Path;

/// Calls that may take seconds or wait on another thread.
const SLOW: &[&str] = &[
    "tile_store(",
    "brick_store(",
    "File::open",
    "std::fs::read(",
    "read_to_end",
    "read_to_string",
    ".recv()",
    "block_on",
    "thread::sleep",
    "reqwest",
    "TcpStream",
    // Writes too: a disk busy with other work (or a virus scan) holds a small write for seconds.
    "fs::write",
    "create_dir_all",
    "remove_file",
    "fs::copy",
    "fs::rename",
    // Helpers that do the above (the scan reads only the command's own body).
    "keep_in(",
    "kept_in(",
];

/// Each synchronous command's name and body.
fn sync_commands(src: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let lines: Vec<&str> = src.lines().collect();
    let mut i = 0;
    while i < lines.len() {
        let l = lines[i].trim();
        if l.starts_with("#[tauri::command") && !l.contains("async") {
            // The signature: the first line naming `fn` after the attributes.
            let mut j = i + 1;
            while j < lines.len() && !lines[j].contains("fn ") {
                j += 1;
            }
            if j < lines.len() && !lines[j].contains("async fn") {
                let name = lines[j].split("fn ").nth(1).unwrap_or("").split(['(', '<']).next().unwrap_or("").to_owned();
                // The body: up to the closing brace at the signature's indent.
                let indent = lines[j].len() - lines[j].trim_start().len();
                let mut k = j + 1;
                let mut body = String::new();
                while k < lines.len() {
                    let t = lines[k];
                    if t.len() > indent && t.as_bytes()[indent] == b'}' && t[..indent].trim().is_empty() {
                        break;
                    }
                    body.push_str(t);
                    body.push('\n');
                    k += 1;
                }
                out.push((name, body));
                i = k;
            }
        }
        i += 1;
    }
    out
}

#[test]
fn no_slow_work_in_synchronous_commands() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut found = Vec::new();
    let mut seen = 0;
    for e in std::fs::read_dir(&dir).unwrap() {
        let p = e.unwrap().path();
        if p.extension().and_then(|x| x.to_str()) != Some("rs") {
            continue;
        }
        let src = std::fs::read_to_string(&p).unwrap();
        for (name, body) in sync_commands(&src) {
            seen += 1;
            for s in SLOW {
                if body.contains(s) {
                    found.push(format!("{}: {name} calls {s}", p.file_name().unwrap().to_string_lossy()));
                }
            }
        }
    }
    assert!(seen > 10, "the command scan found only {seen} synchronous commands: the parser broke");
    assert!(found.is_empty(), "synchronous commands (run on the window's thread) doing slow work; make them async with spawn_blocking:\n{}", found.join("\n"));
}

#[test]
fn the_scan_sees_a_slow_synchronous_command() {
    let src = "#[tauri::command]\npub fn bad(base: State<'_, B>) -> Result<(), String> {\n    let s = base.core.tile_store()?;\n    Ok(())\n}\n\n#[tauri::command]\npub async fn good() {\n    core.tile_store();\n}\n";
    let got = sync_commands(src);
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].0, "bad");
    assert!(got[0].1.contains("tile_store("));
}

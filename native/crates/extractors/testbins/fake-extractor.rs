//! A stand-in extractor for the manager's tests: answers the contract's
//! command line (`--version`, `--check --json`, `status --json`, `extract`)
//! and, started without arguments, notes in the levels folder that it ran and
//! how, then stays open a few seconds as a window would. Its id is its file
//! name, its version the folder the manager installed it in.
//!
//! Its "game install" is `<levels>/.fake-install.txt`, one map id a line (a
//! test adds a line to make a new map appear); what it extracted is in the
//! manifest `<levels>/fakegame/.heat3d-extract.json`. A map named `broken`
//! fails to extract.
//!
//! From version 2 on it is a tool of the content kit: `--help` names
//! `check-new`, which writes `<levels>/.heat3d-status/<id>.json` (and with
//! `--auto-extract` extracts the new maps and a catalogue never made). Its game
//! folder is `<levels>/../fake-game` when that exists (named by `--check --json`
//! as `game:fakegame`); the install's items are `<levels>/.fake-items.txt`
//! (`kind:id` a line), the catalogue made from them `<levels>/fakegame/catalog.json`.
//! An item whose id starts with `unreadable` is one this version cannot read: never written into
//! the catalogue, so it stays new after every extract. The game's build is `<levels>/.fake-build.txt`
//! (else `1`).
//! `sleep <s>` just waits (a stand-in for a game's program in its folder).
//! With `<levels>/.fake-slow.txt` (a number) `check-new` first works for as many tenths of a
//! second (a look; `.fake-slow-extract.txt`: an extract, a part of the first map written), each noted in `<levels>/.fake-ticks` (its process id, then the count).
//! `leash <file>` runs this program on a leash (`leash.rs`), ticking into the file: the
//! stand-in for an app that is ended while an extractor works.

use std::path::{Path, PathBuf};

use serde_json::{json, Value};

fn manifest_path(levels: &Path) -> PathBuf {
    levels.join("fakegame").join(".heat3d-extract.json")
}

fn manifest(levels: &Path) -> Value {
    std::fs::read_to_string(manifest_path(levels)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_else(|| json!({ "schema": 1, "entries": {} }))
}

fn install(levels: &Path) -> Option<Vec<String>> {
    let t = std::fs::read_to_string(levels.join(".fake-install.txt")).ok()?;
    Some(t.lines().map(str::trim).filter(|l| !l.is_empty()).map(String::from).collect())
}

/// Each map's state, as the contract defines them.
fn maps(levels: &Path, version: &str) -> Vec<(String, &'static str, Option<String>)> {
    let m = manifest(levels);
    let entries = m["entries"].as_object().cloned().unwrap_or_default();
    let have = install(levels).unwrap_or_default();
    let mut out: Vec<_> = have
        .iter()
        .map(|id| match entries.get(id).and_then(|e| e["extractor_version"].as_str()) {
            // As the kit sees it: files without a record are an old extract (a naive tool, `.fake-naive.txt`: new).
            None if levels.join("fakegame").join(format!("{id}.glb")).is_file() && !levels.join(".fake-naive.txt").exists() => (id.clone(), "current", None),
            None => (id.clone(), "new", None),
            Some(v) if v == version => (id.clone(), "current", Some(v.to_string())),
            Some(v) => (id.clone(), "outdated", Some(v.to_string())),
        })
        .collect();
    for (id, e) in &entries {
        if !have.contains(id) && !id.starts_with("content:") {
            out.push((id.clone(), "missing", e["extractor_version"].as_str().map(String::from)));
        }
    }
    out
}

/// A folder chosen for it (`<levels>/../settings/<id>.json`, as the kit's `games`) counts where it holds `game.dat`.
fn game_dir(levels: &Path) -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let own = levels.parent()?.join("settings").join(exe.with_extension("json").file_name()?);
    if let Some(p) = std::fs::read_to_string(own).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v["games"]["fakegame"].as_str().map(PathBuf::from)) {
        return p.join("game.dat").is_file().then_some(p);
    }
    let d = levels.parent()?.join("fake-game");
    d.is_dir().then_some(d)
}

fn items(levels: &Path) -> Vec<(String, String)> {
    std::fs::read_to_string(levels.join(".fake-items.txt"))
        .unwrap_or_default()
        .lines()
        .filter_map(|l| l.trim().split_once(':').map(|(k, i)| (k.to_string(), i.to_string())))
        .collect()
}

fn catalog_path(levels: &Path) -> PathBuf {
    levels.join("fakegame").join("catalog.json")
}

fn catalogued(levels: &Path) -> Option<Vec<(String, String)>> {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(catalog_path(levels)).ok()?).ok()?;
    Some(v["items"].as_array()?.iter().filter_map(|i| Some((i["kind"].as_str()?.to_string(), i["id"].as_str()?.to_string()))).collect())
}

/// The catalogue's state: none without items, `new` never made, `changed` when the items differ.
fn catalog_state(levels: &Path) -> Option<&'static str> {
    let have = items(levels);
    if have.is_empty() {
        return None;
    }
    Some(match catalogued(levels) {
        None => "new",
        Some(c) if c == have => "current",
        Some(_) => "changed",
    })
}

fn write_catalog(levels: &Path) {
    std::fs::create_dir_all(levels.join("fakegame")).unwrap();
    let list: Vec<Value> = items(levels).into_iter().filter(|(_, i)| !i.starts_with("unreadable")).map(|(k, i)| json!({ "kind": k, "id": i })).collect();
    std::fs::write(catalog_path(levels), json!({ "items": list }).to_string()).unwrap();
}

/// The catalogue made, and recorded as the kit records content (`content:catalog`).
fn make_catalog(levels: &Path, version: &str) {
    write_catalog(levels);
    let mut man = manifest(levels);
    man["entries"]["content:catalog"] = json!({ "extractor_version": version, "outputs": ["fakegame/catalog.json"] });
    std::fs::write(manifest_path(levels), man.to_string()).unwrap();
}

fn extract_map(levels: &Path, version: &str, m: &str) -> bool {
    if m == "broken" {
        return false;
    }
    let mut man = manifest(levels);
    std::fs::create_dir_all(levels.join("fakegame")).unwrap();
    std::fs::write(levels.join("fakegame").join(format!("{m}.glb")), b"glTF").unwrap();
    man["entries"][m] = json!({ "extractor_version": version, "outputs": [format!("fakegame/{m}.glb")] });
    std::fs::write(manifest_path(levels), man.to_string()).unwrap();
    true
}

/// `check-new`, as the kit does it (without the kit's own guard: the manager's tests look at the manager's).
fn check_new(id: &str, version: &str, levels: &Path, auto: bool) -> Value {
    let found = install(levels).is_some() && game_dir(levels).is_some();
    let mut done = vec![];
    let mut failed = vec![];
    if found && auto {
        for (m, s, _) in maps(levels, version) {
            if s == "new" {
                if extract_map(levels, version, &m) {
                    done.push(m);
                } else {
                    failed.push(json!({ "id": m, "detail": "unreadable" }));
                }
            }
        }
        if catalog_state(levels) == Some("new") {
            make_catalog(levels, version);
            done.push("content:catalog".to_string());
        }
    }
    let ms = maps(levels, version);
    let of = |st: &[&str]| ms.iter().filter(|m| st.contains(&m.1)).map(|m| m.0.clone()).collect::<Vec<_>>();
    let have = items(levels);
    let made = catalogued(levels);
    let new: Vec<&(String, String)> = match &made {
        Some(c) => have.iter().filter(|i| !c.contains(i)).collect(),
        None => vec![],
    };
    let mut by_kind = serde_json::Map::new();
    for (k, i) in &new {
        by_kind.entry(k.clone()).or_insert_with(|| json!([])).as_array_mut().unwrap().push(json!(i));
    }
    let cat = if found { catalog_state(levels) } else { None };
    let game = json!({
        "game": "fakegame", "label": "Fake game", "found": found,
        "build": std::fs::read_to_string(levels.join(".fake-build.txt")).map(|b| b.trim().to_string()).unwrap_or_else(|_| "1".into()), "build_changed": false, "skipped": null,
        "counts": {}, "content_counts": {},
        "items": { "install": {}, "extracted": {}, "new": by_kind, "new_count": new.len(), "gone_count": 0 },
        "new_maps": if found { of(&["new"]) } else { vec![] },
        "replace_maps": if found { of(&["changed", "outdated"]) } else { vec![] },
        "new_content": if cat == Some("new") { vec!["content:catalog"] } else { vec![] },
        "replace_content": if cat == Some("changed") { vec!["content:catalog"] } else { vec![] },
        "auto_extracted": done, "failed": failed,
    });
    let doc = json!({ "format": "3dheat-content-status", "version": 1, "tool": id, "toolVersion": version, "at": "2026-01-01T00:00:00Z", "games": [game] });
    let f = levels.join(".heat3d-status").join(format!("{id}.json"));
    std::fs::create_dir_all(f.parent().unwrap()).unwrap();
    std::fs::write(&f, doc.to_string()).unwrap();
    doc
}

fn tick(file: &Path, tenths: u32) {
    for n in 1..=tenths {
        std::fs::write(file, format!("{} {n}", std::process::id())).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

/// Windows' background mode, as the extractors released before 2026-12-21 ask for it.
#[allow(unsafe_code)]
fn background() {
    #[cfg(windows)]
    // SAFETY: a plain call on this program itself.
    unsafe {
        use windows_sys::Win32::System::Threading::{GetCurrentProcess, SetPriorityClass, PROCESS_MODE_BACKGROUND_BEGIN};
        assert_ne!(SetPriorityClass(GetCurrentProcess(), PROCESS_MODE_BACKGROUND_BEGIN), 0);
    }
}

/// This program's Windows priority class (0 elsewhere).
#[allow(unsafe_code)]
fn priority() -> u32 {
    #[cfg(windows)]
    // SAFETY: plain calls on this program itself.
    return unsafe {
        use windows_sys::Win32::System::Threading::{GetCurrentProcess, GetPriorityClass};
        GetPriorityClass(GetCurrentProcess())
    };
    #[cfg(not(windows))]
    0
}

fn main() {
    let exe = std::env::current_exe().unwrap();
    let id = exe.file_stem().unwrap().to_string_lossy().to_string();
    let version = exe.parent().and_then(|p| p.parent()).and_then(|p| p.file_name()).map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let levels_s = std::env::var("HEAT3D_LEVELS").unwrap_or_default();
    let levels = Path::new(&levels_s);
    let managed = std::env::var("HEAT3D_MANAGED").as_deref() == Ok("1");
    let args: Vec<String> = std::env::args().skip(1).collect();
    let kit = version.split('.').next().and_then(|m| m.parse::<u32>().ok()).unwrap_or(0) >= 2;
    let game = game_dir(levels);
    match args.iter().map(String::as_str).collect::<Vec<_>>().as_slice() {
        ["--version"] => println!("{id} {version}"),
        ["--help"] => {
            println!("usage:");
            println!("  {id} --check --json");
            println!("  {id} status --json");
            println!("  {id} extract [MAP...] [--new]");
            if kit {
                println!("  {id} check-new [--json] [--auto-extract] [--game KEY]");
            }
        }
        ["sleep", secs] => std::thread::sleep(std::time::Duration::from_secs(secs.parse().unwrap_or(5))),
        // A lap tool (lap_tool.rs): says how far it is, and answers with what it was given.
        ["lap", input, out, threads, rest @ ..] => {
            let text = std::fs::read_to_string(input).unwrap();
            // As a program that writes the system's own code page.
            std::io::Write::write_all(&mut std::io::stdout(), b"noise from Z\xfcrich\n").unwrap();
            println!("{}", json!({ "progress": 0.5, "step": "half" }));
            match text.as_str() {
                "fail" => {
                    println!("{}", json!({ "error": "noCar", "text": "no such car" }));
                    std::process::exit(1);
                }
                "wait" => std::thread::sleep(std::time::Duration::from_secs(60)),
                "priority" => {
                    // The app sets it just after the start.
                    std::thread::sleep(std::time::Duration::from_secs(1));
                    std::fs::write(out, priority().to_string()).unwrap();
                }
                _ => std::fs::write(out, format!("{text}, lap {}, threads {threads}", rest.first().unwrap_or(&"none"))).unwrap(),
            }
        }
        ["tick", file] => tick(Path::new(file), 600),
        ["tick", file, "background"] => {
            background();
            tick(Path::new(file), 600)
        }
        ["leash", file] => {
            let mut c = std::process::Command::new(&exe);
            c.args(["tick", file]);
            let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap();
            let _ = rt.block_on(heat3d_extractors::leash::run(c, true, std::time::Duration::from_secs(90), 1024, || false));
        }
        ["check-new", rest @ ..] if kit => {
            let auto = rest.contains(&"--auto-extract");
            let slow = levels.join(if auto { ".fake-slow-extract.txt" } else { ".fake-slow.txt" });
            if let Some(n) = std::fs::read_to_string(slow).ok().and_then(|t| t.trim().parse().ok()) {
                if let Some((m, ..)) = maps(levels, &version).into_iter().find(|m| auto && m.1 == "new") {
                    std::fs::create_dir_all(levels.join("fakegame")).unwrap();
                    std::fs::write(levels.join("fakegame").join(format!("{m}.glb")), b"half").unwrap();
                }
                tick(&levels.join(".fake-ticks"), n);
            }
            let doc = check_new(&id, &version, levels, auto);
            if rest.contains(&"--json") {
                println!("{doc}");
            }
        }
        ["--check", "--json"] => println!(
            "{}",
            json!({
                "id": id, "version": version, "levels": levels_s,
                "checks": [
                    { "id": "managed", "label": "Started by the panel", "ok": managed, "detail": "" },
                    { "id": "game", "label": "Game install found", "ok": false, "detail": "no game on a test machine" },
                    { "id": "disk", "label": "Free disk space", "ok": true, "detail": "enough" },
                    { "id": "game:fakegame", "label": "Fake game install", "ok": game.is_some(),
                      "detail": game.as_ref().map(|g| g.to_string_lossy().to_string()).unwrap_or_else(|| "Not found".into()) }
                ]
            })
        ),
        ["status", "--json"] => {
            let maps = maps(levels, &version);
            let count = |s: &str| maps.iter().filter(|m| m.1 == s).count();
            let list: Vec<Value> = maps.iter().map(|(m, s, v)| json!({ "id": m, "title": format!("Map {m}"), "state": s, "extracted_version": v })).collect();
            let content: Vec<Value> = catalog_state(levels).map(|s| json!({ "id": "catalog", "kind": "catalog", "title": "Items", "state": s })).into_iter().collect();
            println!(
                "{}",
                json!({ "id": id, "version": version, "levels": levels_s, "games": [{
                    "game": "fakegame", "label": "Fake game", "found": install(levels).is_some(), "build": null, "maps": list, "content": content,
                    "counts": { "new": count("new"), "changed": count("changed"), "outdated": count("outdated"), "current": count("current"), "missing": count("missing") }
                }]})
            );
        }
        ["extract", rest @ ..] => {
            let _ = std::fs::write(levels.join(".fake-priority.txt"), priority().to_string());
            let flag = |f: &str| rest.contains(&f);
            let named: Vec<String> = rest.iter().filter(|a| !a.starts_with("--") && **a != "fakegame").map(|a| a.to_string()).collect();
            let content: Vec<&String> = named.iter().filter(|n| n.starts_with("content:")).collect();
            let chosen: Vec<String> = maps(levels, &version)
                .into_iter()
                .filter(|(m, s, _)| {
                    named.contains(m) || (flag("--new") && *s == "new") || (flag("--outdated") && *s == "outdated") || (flag("--all") && *s != "missing")
                })
                .map(|(m, _, _)| m)
                .collect();
            std::io::Write::write_all(&mut std::io::stdout(), b"reading C:\\Games\\M\xfcller\n").unwrap();
            println!("{}", json!({ "event": "start", "total": chosen.len() + content.len() }));
            let (mut ok, mut bad) = (0, 0);
            for (i, m) in chosen.iter().enumerate() {
                std::thread::sleep(std::time::Duration::from_millis(300));
                if !extract_map(levels, &version, m) {
                    bad += 1;
                    println!("{}", json!({ "event": "map", "index": i + 1, "id": m, "state": "failed", "detail": "unreadable" }));
                    continue;
                }
                ok += 1;
                println!("{}", json!({ "event": "map", "index": i + 1, "id": m, "state": "ok", "detail": "" }));
            }
            for (i, c) in content.iter().enumerate() {
                make_catalog(levels, &version);
                ok += 1;
                println!("{}", json!({ "event": "map", "index": chosen.len() + i + 1, "id": c, "state": "ok", "detail": "" }));
            }
            println!("{}", json!({ "event": "done", "ok": ok, "failed": bad }));
        }
        [] => {
            std::fs::create_dir_all(levels).unwrap();
            std::fs::write(levels.join(format!("ran-{id}.txt")), format!("{version} managed={managed}")).unwrap();
            std::thread::sleep(std::time::Duration::from_secs(3));
        }
        _ => std::process::exit(2),
    }
}

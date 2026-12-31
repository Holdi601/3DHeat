//! A stand-in converter for the library's tests (never shipped): speaks the
//! extractor contract's verbs on made-up files.
//!
//!   fake-converter convert <input> -o <out>   writes <out>/<map>/<stem>.3dheat, prints progress
//!   fake-converter status --json              three maps: new, changed, current
//!   fake-converter extract <maps>... -o <dir> writes <dir>/<map>.glb
//!
//! An input whose name holds `whole` becomes a whole match (table, match document, checksums, verdict), with
//! `nobody`, `incomplete`, `silent`, `lost` or `damaged` one with that flaw, with `wait` only after 3 s.
//! An input whose name holds `latin` prints a line that is no UTF-8 first; `bad` fails; `oodle` fails asking for Oodle; `download` fails asking for a download unless it may; `slow` takes 30 s.

use std::io::Write;

use heat3d_library::testkit::{container, whole, Flaw};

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
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    let out_of = |args: &[String]| args.iter().position(|a| a == "-o").and_then(|i| args.get(i + 1)).cloned().unwrap_or_else(|| ".".into());
    // A replay with no verb before it (as War Thunder's reader takes it): convert.
    if args.first().is_some_and(|a| !matches!(a.as_str(), "convert" | "status" | "extract")) {
        args.insert(0, "convert".into());
    }
    match args.first().map(String::as_str) {
        Some("convert") => {
            let input = std::path::PathBuf::from(&args[1]);
            let out = std::path::PathBuf::from(out_of(&args));
            let name = input.file_name().unwrap().to_string_lossy().to_lowercase();
            println!("reading {}", input.display());
            println!("priority {}", priority());
            if name.contains("latin") {
                // As a program that writes the system's own code page, and much after it.
                std::io::stdout().write_all(b"wrote C:\\Users\\M\xfcller\n").unwrap();
                for k in 0..20_000 {
                    println!("row {k}");
                }
            }
            if name.contains("wait") {
                std::thread::sleep(std::time::Duration::from_secs(3));
            }
            if name.contains("slow") {
                std::thread::sleep(std::time::Duration::from_secs(30));
            }
            if name.contains("download") && std::env::var("HEAT3D_DOWNLOAD").as_deref() != Ok("yes") {
                println!(r#"{{"needsDownload":{{"bytes":2000000000,"disk":3000000000,"folder":"games","parts":[{{"what":"game","name":"Fake","bytes":2000000000}}]}}}}"#);
                eprintln!("error: needs a download first");
                std::process::exit(4);
            }
            if name.contains("oodle") {
                eprintln!("error: this replay needs oo2core_9_win64.dll (Oodle) from your own game install; pass --oodle");
                std::process::exit(3);
            }
            if name.contains("bad") {
                eprintln!("error: not a replay");
                std::process::exit(2);
            }
            println!("50%");
            let stem = input.file_stem().unwrap().to_string_lossy().into_owned();
            let map = "fake_map";
            std::fs::create_dir_all(out.join(map)).unwrap();
            let flaw = [("nobody", Flaw::Nobody), ("incomplete", Flaw::Incomplete), ("silent", Flaw::Silent), ("uncounted", Flaw::Uncounted), ("lost", Flaw::Lost), ("damaged", Flaw::Damaged), ("whole", Flaw::None)];
            if let Some((_, f)) = flaw.into_iter().find(|(n, _)| name.contains(n)) {
                let game = if input.is_dir() { "r6" } else { "warthunder" };
                std::fs::write(out.join(map).join(format!("{stem}.3dheat")), whole(game, map, &stem, "fake-converter", env!("CARGO_PKG_VERSION"), f)).unwrap();
                println!("{{\"progress\": 1.0}}");
                return;
            }
            std::fs::write(out.join(map).join(format!("{stem}.3dheat")), container("warthunder", map, &stem, "fake-converter", env!("CARGO_PKG_VERSION"))).unwrap();
            println!("{{\"progress\": 1.0}}");
            println!("ok {map}/{stem}.3dheat");
        }
        Some("status") => {
            println!(r#"{{"game":"warthunder","maps":[{{"id":"m_new","state":"new","name":"New map"}},{{"id":"m_changed","state":"changed"}},{{"id":"m_ok","state":"current"}}]}}"#);
        }
        Some("extract") => {
            let out = std::path::PathBuf::from(out_of(&args));
            std::fs::create_dir_all(&out).unwrap();
            for m in args[1..].iter().take_while(|a| *a != "-o") {
                std::fs::File::create(out.join(format!("{m}.glb"))).unwrap().write_all(format!("glTF {m}").as_bytes()).unwrap();
                println!("ok {m}");
            }
        }
        _ => {
            eprintln!("fake-converter convert|status|extract");
            std::process::exit(2);
        }
    }
}

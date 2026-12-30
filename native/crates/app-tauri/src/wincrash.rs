//! What Windows itself wrote down about a blue screen or a failed driver in the last days: the error code, when, and the
//! driver where Windows names one. For "Reports", as a line of its own that is not ticked (`report_kit.rs`): it is about
//! the whole computer, not about 3DHeat. Read from the event log, which needs no rights; the memory dump behind it
//! belongs to the administrator, is never opened and not even named.

use serde_json::{json, Value};

/// How far back.
pub const DAYS: u64 = 14;
const MOST: usize = 10;

/// `<Data Name='x'>…</Data>` of an event.
fn data<'a>(event: &'a str, name: &str) -> Option<&'a str> {
    ["'", "\""].iter().find_map(|q| {
        let from = event.find(&format!("<Data Name={q}{name}{q}>"))?;
        let rest = &event[from..];
        let at = rest.find('>')? + 1;
        Some(rest[at..at + rest[at..].find("</Data>")?].trim())
    })
}

fn time(event: &str) -> Option<&str> {
    let rest = event.split("SystemTime=").nth(1)?;
    rest.get(1..20)
}

/// `0x0000003b` or `3b` as `0x3b`; nothing that is no number.
fn code(s: &str) -> Option<String> {
    let s = s.trim();
    u64::from_str_radix(s.strip_prefix("0x").unwrap_or(s), 16).ok().map(|n| format!("{n:#x}"))
}

/// The driver in Windows' own verdict (`AV_vendor!function`, `IMAGE_vendor.sys`, a symbol `vendor+1a2b`).
fn driver(verdict: &str) -> Option<String> {
    let re = regex::Regex::new(r"(?i)([a-z0-9_-]{2,40}\.sys)|(?:^|_)([a-z0-9-]{2,40})!|^([a-z0-9_-]{2,40})\+[0-9a-f]").ok()?;
    let c = re.captures(verdict)?;
    let m = c.get(1).or(c.get(2)).or(c.get(3))?.as_str();
    Some(m.trim_start_matches("IMAGE_").to_owned())
}

/// The list from the two logs' events (`wevtutil … /f:xml`), newest first, each once.
pub fn read(system: &str, application: &str) -> Vec<Value> {
    let mut out: Vec<(String, Value)> = vec![];
    let mut seen: Vec<String> = vec![];
    // Windows' error reports first: they say more about the same blue screen (the same report id).
    for e in application.split("</Event>").chain(system.split("</Event>")) {
        let Some(at) = time(e) else { continue };
        let kind = match data(e, "EventName") {
            Some("BlueScreen") => "blue screen",
            // A driver that hung and was started again: the picture stood still or went black.
            Some("LiveKernelEvent") => "driver failure",
            Some(_) => continue,
            None if e.contains("WER-SystemErrorReporting") => "blue screen",
            None => continue,
        };
        let id = data(e, "ReportId").or(data(e, "param3")).unwrap_or(at).to_lowercase();
        if seen.contains(&id) {
            continue;
        }
        let (n, first) = match (data(e, "P1"), data(e, "param1")) {
            (Some(p), _) => (code(p), data(e, "P2").and_then(code)),
            (_, Some(p)) => (code(p.split(' ').next().unwrap_or("")), p.split('(').nth(1).and_then(|r| code(r.split(',').next().unwrap_or("")))),
            _ => continue,
        };
        let Some(n) = n else { continue };
        seen.push(id);
        let named = ["Bucket", "HashedBucket", "AnalysisSymbol"].iter().filter_map(|k| data(e, k)).find_map(driver);
        // Windows keeps the notes of a failed part in a folder of that name; the only word it has for it.
        let part = data(e, "AttachedFiles").and_then(|f| f.split("LiveKernelReports\\").nth(1)).and_then(|r| r.split_once('\\')).map(|(p, _)| p).filter(|p| p.len() <= 30 && p.chars().all(|c| c.is_ascii_alphanumeric()));
        out.push((at.to_owned(), json!({ "logged": at, "kind": kind, "code": n, "detail": first, "driver": named, "part": part })));
    }
    out.sort_by(|a, b| b.0.cmp(&a.0));
    out.truncate(MOST);
    out.into_iter().map(|x| x.1).collect()
}

/// None: Windows says of none, or this is no Windows.
#[cfg(windows)]
pub fn recent() -> Option<String> {
    use std::os::windows::process::CommandExt;
    const NO_WINDOW: u32 = 0x0800_0000;
    let ask = |log: &str, provider: &str| {
        let query = format!("/q:*[System[Provider[@Name='{provider}'] and EventID=1001 and TimeCreated[timediff(@SystemTime) <= {}]]]", DAYS * 86_400_000);
        let exe = std::path::Path::new(&std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into())).join("System32").join("wevtutil.exe");
        let out = std::process::Command::new(exe).args(["qe", log, &query, "/f:xml", "/rd:true", "/c:200"]).stdin(std::process::Stdio::null()).creation_flags(NO_WINDOW).output();
        out.map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default()
    };
    let list = read(&ask("System", "Microsoft-Windows-WER-SystemErrorReporting"), &ask("Application", "Windows Error Reporting"));
    (!list.is_empty()).then(|| serde_json::to_string_pretty(&list).unwrap_or_default())
}

#[cfg(not(windows))]
pub fn recent() -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    const SYSTEM: &str = "<Event><System><Provider Name='Microsoft-Windows-WER-SystemErrorReporting'/><TimeCreated SystemTime='2026-12-30T22:32:12.3230763Z'/><Computer>JANES-PC</Computer></System><EventData><Data Name='param1'>0x0000003b (0x00000000c0000005, 0xfffff80000000bc3, 0x0, 0x0)</Data><Data Name='param2'>C:\\WINDOWS\\Minidump\\a.dmp</Data><Data Name='param3'>AAAA-1</Data></EventData></Event>";
    fn wer(name: &str, id: &str, p1: &str, bucket: &str, files: &str) -> String {
        format!("<Event><System><Provider Name='Windows Error Reporting'/><TimeCreated SystemTime='2026-12-30T22:35:16.1Z'/><Computer>JANES-PC</Computer></System><EventData><Data Name='Bucket'>{bucket}</Data><Data Name='EventName'>{name}</Data><Data Name='P1'>{p1}</Data><Data Name='P2'>c0000005</Data><Data Name='AttachedFiles'>\n{files}</Data><Data Name='ReportId'>{id}</Data></EventData></Event>")
    }

    #[test]
    fn a_blue_screen_is_its_code_and_driver_once_and_nothing_of_the_computer() {
        let app = wer("BlueScreen", "aaaa-1", "3b", "AV_somedrv!unknown_function", "") + &wer("LiveKernelEvent", "b", "141", "", "\\\\?\\C:\\WINDOWS\\LiveKernelReports\\WATCHDOG\\x.dmp") + &wer("APPCRASH", "c", "secret.exe", "", "C:\\Users\\Jane\\x");
        let got = read(SYSTEM, &app);
        assert_eq!(got.len(), 2, "{got:?}");
        assert_eq!(got[0], json!({ "logged": "2026-12-30T22:35:16", "kind": "blue screen", "code": "0x3b", "detail": "0xc0000005", "driver": "somedrv", "part": null }));
        assert_eq!((&got[1]["code"], &got[1]["part"]), (&json!("0x141"), &json!("WATCHDOG")));
        let all = serde_json::to_string(&got).unwrap();
        assert!(!all.contains("JANE") && !all.contains("Jane") && !all.contains("dmp"));
        // Before Windows has made its report: the code from the first note.
        assert_eq!(read(SYSTEM, "")[0]["code"], "0x3b");
        assert_eq!(read(SYSTEM, "")[0]["detail"], "0xc0000005");
        assert!(read("", "").is_empty());
    }

    #[test]
    fn the_driver_as_windows_writes_it() {
        for (v, d) in [("0x133_ISR_somedrv!unknown_function", Some("somedrv")), ("IMAGE_some_drv.sys", Some("some_drv.sys")), ("somedrv+1a2b", Some("somedrv")), ("", None), ("2163846221906", None)] {
            assert_eq!(driver(v).as_deref(), d, "{v}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn this_computers_log_can_be_asked() {
        if let Some(t) = recent() {
            assert!(serde_json::from_str::<Value>(&t).unwrap().is_array());
        }
    }
}

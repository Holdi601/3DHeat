//! The app's own log: what the app, its session server and the native viewport say, in files.
//!
//! A window app has no console, so what it wrote to its standard error went nowhere. Here standard error (and output) is
//! `<data>/logs/app-<yyyymmdd>[-N].log`, for "Reports" (`report_kit.rs`): written straight to the file, so the last line
//! before a crash is there too. On this machine only. Windows: only when nobody reads the app's standard error (none, or
//! NUL; started from a console or by a program that does, it stays theirs). Linux: when it is the desktop's journal or nothing.
//!
//! At most `MAX_BYTES` a file, `PER_DAY` files a day (then nothing more that day), kept `KEEP_DAYS` days.

use std::fs::{File, OpenOptions};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const MAX_BYTES: u64 = 10 << 20;
const PER_DAY: u32 = 3;
const KEEP_DAYS: u64 = 14;
const LOOK: Duration = Duration::from_secs(20);

pub fn dir() -> PathBuf {
    heat3d_library::data_dir().join("logs")
}

fn now_s() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// The file to write now: today's newest with room. None: today has had enough.
pub fn file_for(dir: &Path, now_s: u64) -> Option<PathBuf> {
    let day = crate::crash::iso(now_s)[..10].replace('-', "");
    (1..=PER_DAY)
        .map(|n| dir.join(if n == 1 { format!("app-{day}.log") } else { format!("app-{day}-{n}.log") }))
        .find(|p| std::fs::metadata(p).map_or(0, |m| m.len()) < MAX_BYTES)
}

/// Logs (ours, by name) not written for `KEEP_DAYS` days go.
pub fn prune(dir: &Path, now: SystemTime) {
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let ours = name.ends_with(".log") && (name.starts_with("app-") || name.starts_with("extractor-"));
        let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| now.duration_since(t).ok()).is_some_and(|d| d.as_secs() > KEEP_DAYS * 86_400);
        if ours && old {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

fn open(p: &Path) -> Option<File> {
    OpenOptions::new().create(true).append(true).open(p).ok()
}

/// From the start of a window app on. A second start of it does nothing.
pub fn start() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        if !imp::unread() {
            return;
        }
        let d = dir();
        if std::fs::create_dir_all(&d).is_err() {
            return;
        }
        prune(&d, SystemTime::now());
        let Some(mut path) = file_for(&d, now_s()) else { return };
        let Some(f) = open(&path) else { return };
        if !imp::point_at(f) {
            return;
        }
        eprintln!("-- 3DHeat {} started {} (process {})", crate::crash::app_version(), crate::crash::iso(now_s()), std::process::id());
        // The next file when a day or a file is over; the time, where something was said since the last look.
        let _ = std::thread::Builder::new().name("3dheat-log".into()).spawn(move || {
            let mut size = 0;
            loop {
                std::thread::sleep(LOOK);
                match file_for(&d, now_s()) {
                    Some(p) if p == path => {}
                    Some(p) => {
                        if let Some(f) = open(&p) {
                            imp::point_at(f);
                            path = p;
                        }
                    }
                    None => {
                        imp::point_at_nothing();
                        std::thread::sleep(Duration::from_secs(600));
                        continue;
                    }
                }
                let n = std::fs::metadata(&path).map_or(0, |m| m.len());
                if n != size {
                    eprintln!("-- {}", crate::crash::iso(now_s()));
                    size = std::fs::metadata(&path).map_or(n, |m| m.len());
                }
            }
        });
    });
}

#[cfg(windows)]
mod imp {
    use std::os::windows::io::IntoRawHandle;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetStdHandle(which: u32) -> isize;
        fn SetStdHandle(which: u32, handle: isize) -> i32;
        fn GetFileType(handle: isize) -> u32;
        fn GetConsoleMode(handle: isize, mode: *mut u32) -> i32;
    }
    const OUT: u32 = -11i32 as u32;
    const ERR: u32 = -12i32 as u32;
    const CHARS: u32 = 2;

    pub fn unread() -> bool {
        // SAFETY: a standard handle of this process and a number to write to.
        let h = unsafe { GetStdHandle(ERR) };
        // None, or NUL (a program that starts another without a window gives it that): a device, and no console.
        matches!(h, 0 | -1) || unsafe { GetFileType(h) == CHARS && GetConsoleMode(h, &mut 0) == 0 }
    }

    /// The handle stays open for good: another thread may be writing to the one before.
    pub fn point_at(f: std::fs::File) -> bool {
        let h = f.into_raw_handle() as isize;
        // SAFETY: an open file's handle, never closed.
        unsafe { SetStdHandle(OUT, h) != 0 && SetStdHandle(ERR, h) != 0 }
    }

    pub fn point_at_nothing() {
        // SAFETY: Rust writes to no handle as to nothing.
        unsafe {
            SetStdHandle(OUT, 0);
            SetStdHandle(ERR, 0);
        }
    }
}

#[cfg(unix)]
mod imp {
    use std::os::fd::{AsFd, AsRawFd};
    use std::os::unix::fs::FileTypeExt;

    extern "C" {
        fn dup2(from: i32, to: i32) -> i32;
    }

    /// The journal (a socket) or /dev/null; a terminal, a file or a pipe is somebody's.
    pub fn unread() -> bool {
        let Ok(m) = std::io::stderr().as_fd().try_clone_to_owned().map(std::fs::File::from).and_then(|f| f.metadata()) else { return true };
        let null = std::fs::metadata("/dev/null").is_ok_and(|n| std::os::unix::fs::MetadataExt::rdev(&n) == std::os::unix::fs::MetadataExt::rdev(&m));
        m.file_type().is_socket() || (m.file_type().is_char_device() && null)
    }

    pub fn point_at(f: std::fs::File) -> bool {
        // SAFETY: an open file's descriptor; 1 and 2 are the standard ones.
        unsafe { dup2(f.as_raw_fd(), 1) >= 0 && dup2(f.as_raw_fd(), 2) >= 0 }
    }

    pub fn point_at_nothing() {
        if let Ok(f) = std::fs::OpenOptions::new().write(true).open("/dev/null") {
            point_at(f);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Run by the test below as a program of its own.
    #[test]
    fn child_says_something() {
        if std::env::var_os("HEAT3D_APPLOG_CHILD").is_some() {
            start();
            eprintln!("the child was here");
        }
    }

    /// Started by a program that gives it NUL (a shortcut's helper, a script): once this wrote no log at all.
    #[test]
    fn what_an_app_nobody_listens_to_says_is_in_the_log() {
        use std::process::{Command, Stdio};
        let d = std::env::temp_dir().join(format!("heat3d-applog-child-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let child = |err: Stdio| {
            let args = ["--exact", "applog::tests::child_says_something", "--nocapture"];
            let mut c = Command::new(std::env::current_exe().unwrap());
            c.args(args).env("HEAT3D_APPLOG_CHILD", "1").env("HEAT3D_DATA_DIR", &d).stdin(Stdio::null()).stdout(Stdio::null()).stderr(err).spawn().unwrap()
        };
        let read = child(Stdio::piped()).wait_with_output().unwrap();
        assert!(String::from_utf8_lossy(&read.stderr).contains("the child was here"), "somebody reads it: it stays theirs");
        assert!(!d.join("logs").exists());
        assert!(child(Stdio::null()).wait().unwrap().success());
        let log = std::fs::read_dir(d.join("logs")).unwrap().next().unwrap().unwrap().path();
        let text = std::fs::read_to_string(log).unwrap();
        assert!(text.starts_with("-- 3DHeat ") && text.contains("the child was here"), "{text}");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn logs_roll_over_stop_and_go() {
        let d = std::env::temp_dir().join(format!("heat3d-applog-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let t = 1_796_860_800; // 2026-12-10
        let full = |p: &Path| File::create(p).unwrap().set_len(MAX_BYTES).unwrap();
        for want in ["app-20261210.log", "app-20261210-2.log", "app-20261210-3.log"] {
            let p = file_for(&d, t).unwrap();
            assert_eq!(p.file_name().unwrap(), want);
            full(&p);
        }
        assert_eq!(file_for(&d, t), None, "enough for the day");
        assert!(file_for(&d, t + 86_400).unwrap().ends_with("app-20261211.log"));
        std::fs::write(d.join("extractor-heat3d-x.log"), "x").unwrap();
        std::fs::write(d.join("notes.txt"), "the user's").unwrap();
        prune(&d, SystemTime::now());
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 5);
        prune(&d, SystemTime::now() + Duration::from_secs((KEEP_DAYS + 1) * 86_400));
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 1);
        let _ = std::fs::remove_dir_all(&d);
    }
}

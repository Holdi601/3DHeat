//! The exe paths of the programs running on this machine, for "is the game
//! running?" (`content_watch`). Only which programs run is read, as the
//! extractor kit's guard reads it (tools/extractor-kit/app/guard.py): never a
//! process's memory, and no process is touched.
//!
//! - Windows: the process ids (`K32EnumProcesses`), each opened for limited
//!   query rights only (`PROCESS_QUERY_LIMITED_INFORMATION`, which a protected
//!   process refuses or allows without anything else) and its image name asked
//!   (`QueryFullProcessImageNameW`).
//! - Linux: `/proc/<pid>/exe`, and for a Windows game under Wine or Proton the
//!   program in its first argument (`/proc/<pid>/cmdline`).

use std::path::PathBuf;

/// Every exe path this user may read.
#[cfg(windows)]
#[allow(unsafe_code)]
pub fn exe_paths() -> Vec<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::ProcessStatus::K32EnumProcesses;
    use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};

    let mut n = 4096usize;
    let pids = loop {
        let mut pids = vec![0u32; n];
        let mut got = 0u32;
        let bytes = (n * 4) as u32;
        // SAFETY: the buffer holds `bytes` bytes and `got` is a valid out pointer.
        if unsafe { K32EnumProcesses(pids.as_mut_ptr(), bytes, &mut got) } == 0 {
            return vec![];
        }
        if got < bytes || n >= 1 << 18 {
            pids.truncate(got as usize / 4);
            break pids;
        }
        n *= 4;
    };
    let mut out = Vec::with_capacity(pids.len());
    let mut buf = vec![0u16; 32768];
    for pid in pids.into_iter().filter(|p| *p != 0) {
        // SAFETY: a plain call; a null handle is checked before use.
        let h = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if h.is_null() {
            continue;
        }
        let mut size = buf.len() as u32;
        // SAFETY: `h` is an open handle, `buf` holds `size` UTF-16 units and `size` is a valid in/out pointer.
        let ok = unsafe { QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut size) } != 0;
        // SAFETY: `h` was opened above and is closed once.
        unsafe { CloseHandle(h) };
        if ok && size > 0 {
            out.push(PathBuf::from(std::ffi::OsString::from_wide(&buf[..size as usize])));
        }
    }
    out
}

/// Every exe path this user may read.
#[cfg(unix)]
pub fn exe_paths() -> Vec<PathBuf> {
    let Ok(dir) = std::fs::read_dir("/proc") else { return vec![] };
    let mut out = vec![];
    for d in dir.flatten() {
        if !d.file_name().to_string_lossy().bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        if let Ok(p) = std::fs::read_link(d.path().join("exe")) {
            out.push(p);
        }
        // A Windows game under Wine or Proton: the exe is wine's, the game is the first argument.
        if let Ok(cmd) = std::fs::read(d.path().join("cmdline")) {
            let first = String::from_utf8_lossy(cmd.split(|b| *b == 0).next().unwrap_or_default()).to_string();
            if let Some(rest) = first.get(..3).filter(|p| p.eq_ignore_ascii_case("z:\\")).map(|_| &first[3..]) {
                out.push(PathBuf::from(format!("/{}", rest.replace('\\', "/"))));
            } else if first.starts_with('/') {
                out.push(PathBuf::from(first));
            }
        }
    }
    out
}

#[cfg(not(any(windows, unix)))]
pub fn exe_paths() -> Vec<PathBuf> {
    vec![]
}

#[cfg(test)]
mod tests {
    #[test]
    fn this_program_is_among_them() {
        let me = std::env::current_exe().unwrap();
        let all = super::exe_paths();
        assert!(all.len() > 1, "{all:?}");
        let norm = |p: &std::path::Path| p.to_string_lossy().to_lowercase().replace('\\', "/");
        let me = std::fs::canonicalize(&me).map(|p| norm(&p)).unwrap_or_else(|_| norm(&me));
        assert!(
            all.iter().any(|p| {
                let p = std::fs::canonicalize(p).map(|x| norm(&x)).unwrap_or_else(|_| norm(p));
                p.trim_start_matches("//?/") == me.trim_start_matches("//?/")
            }),
            "{me} not in {} paths",
            all.len()
        );
    }
}

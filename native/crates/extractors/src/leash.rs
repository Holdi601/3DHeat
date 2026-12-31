//! Extractor programs the app starts by itself (the look for new content, `--check`,
//! `status`) on a leash: they end with the app, however it ends, run at low priority
//! and can be held still for a while.
//!
//! Until 2026-12-21 such a program outlived an app that crashed or was ended: it went on
//! reading a game's files with nobody left to hear the answer, and the next start of the
//! app began another beside it.
//!
//! - Windows: a job object with "kill on close". Its only handle is this process's, so the
//!   system ends the program, and whatever it started, when this process is gone. The job
//!   also sets the priority class, which the program cannot raise, and lets a program that
//!   breaks end without the system's error window.
//! - Linux: the program asks the kernel for a signal when its parent ends
//!   (`PR_SET_PDEATHSIG`); its priority is set by the command line (`Manager::command_as`).
//!
//! The extractors released until then ask Windows for its background mode, which also holds a
//! program to 32 MB of memory: they spent four fifths of their time fetching their own pages
//! again. The leash gives them their memory back (`room`).
//!
//! Holding it still suspends the program (Windows `NtSuspendProcess`, elsewhere `SIGSTOP`):
//! nothing of its work is lost, which ending it would.

use std::process::{ExitStatus, Stdio};
use std::time::Duration;

use tokio::io::AsyncReadExt;

/// How often a running program is looked at (to hold it still, or let it go on).
const LOOK: Duration = Duration::from_millis(500);

/// How a leashed program shares the processor.
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Share {
    /// As any program.
    Usual,
    /// Behind the programs in use, but it gets its part of a busy computer: someone pressed a button and waits.
    Waited,
    /// Only what nobody else wants: work nobody asked for.
    Spare,
}

/// A program someone waits for, at work on a leash; it ends when this is dropped.
pub(crate) struct Leashed {
    pub out: Option<tokio::process::ChildStdout>,
    child: tokio::process::Child,
    _leash: Leash,
}

impl Leashed {
    pub async fn wait(&mut self) -> std::io::Result<ExitStatus> {
        self.child.wait().await
    }
}

/// Starts `c` on a leash, to be read while it works.
pub(crate) fn leashed(c: std::process::Command) -> Result<Leashed, String> {
    #[allow(unused_mut)]
    let mut c = c;
    #[cfg(unix)]
    unix::end_with_parent(&mut c);
    let mut c = tokio::process::Command::from(c);
    crate::lap_tool::piped(&mut c);
    let mut child = c.spawn().map_err(|e| format!("could not start it: {e}"))?;
    let leash = Leash::on(&child, Share::Waited).map_err(|e| format!("could not take charge of it: {e}"))?;
    Ok(Leashed { out: child.stdout.take(), child, _leash: leash })
}

/// What a leashed program said and how it ended.
pub struct Said {
    pub status: ExitStatus,
    pub stdout: Vec<u8>,
}

/// Longest line of a program's output that is looked at, bytes.
const LINE_MOST: usize = 64 << 10;

/// The next line a program says, whatever code page it writes in; none at its end.
pub(crate) async fn said(out: &mut (impl tokio::io::AsyncBufRead + Unpin)) -> Option<String> {
    use tokio::io::AsyncBufReadExt;
    let mut line = Vec::new();
    if !matches!(out.read_until(b'\n', &mut line).await, Ok(n) if n > 0) {
        return None;
    }
    line.truncate(LINE_MOST);
    Some(String::from_utf8_lossy(&line).trim_end_matches(['\r', '\n']).to_string())
}

/// Runs `c` on a leash to its end: at most `limit` bytes of what it writes are kept. `timeout`
/// counts only the time it was let run; `hold` says, twice a second, whether it has to keep still.
pub async fn run(c: std::process::Command, low: bool, timeout: Duration, limit: usize, hold: impl Fn() -> bool) -> Result<Said, String> {
    run_until(c, low, timeout, limit, hold, || false).await
}

/// Why a program was ended before it was through (`run_until`).
pub const ENDED_EARLY: &str = "it made room for something more urgent";

/// The same, ended as soon as `end` says so (looked at twice a second).
pub async fn run_until(c: std::process::Command, low: bool, timeout: Duration, limit: usize, hold: impl Fn() -> bool, end: impl Fn() -> bool) -> Result<Said, String> {
    #[allow(unused_mut)]
    let mut c = c;
    #[cfg(unix)]
    unix::end_with_parent(&mut c);
    let mut c = tokio::process::Command::from(c);
    // Its standard error is where the caller pointed it (`Manager::command_as`: the extractor's log).
    c.stdout(Stdio::piped()).kill_on_drop(true);
    let mut child = c.spawn().map_err(|e| format!("could not start it: {e}"))?;
    let leash = Leash::on(&child, if low { Share::Spare } else { Share::Usual }).map_err(|e| format!("could not take charge of it: {e}"))?;
    let mut out = child.stdout.take().ok_or("no output from it")?;
    // Read to the end whatever it writes: a full pipe would stop it.
    let read = tokio::spawn(async move {
        let mut kept = vec![];
        let mut buf = vec![0u8; 64 << 10];
        while let Ok(n) = out.read(&mut buf).await {
            if n == 0 {
                break;
            }
            let room = limit.saturating_sub(kept.len());
            kept.extend_from_slice(&buf[..n.min(room)]);
        }
        kept
    });
    let mut ran = Duration::ZERO;
    let mut still = false;
    let status = loop {
        let want = hold();
        if want != still {
            leash.hold(want);
            still = want;
        }
        leash.room();
        match tokio::time::timeout(LOOK, child.wait()).await {
            Ok(s) => break s.map_err(|e| format!("it was lost: {e}"))?,
            Err(_) if !still => ran += LOOK,
            Err(_) => {}
        }
        if end() {
            return Err(ENDED_EARLY.into());
        }
        if ran >= timeout {
            // Dropped: the program ends with its leash.
            return Err("it took too long".into());
        }
    };
    let stdout = tokio::time::timeout(Duration::from_secs(5), read).await.ok().and_then(Result::ok).unwrap_or_default();
    Ok(Said { status, stdout })
}

#[cfg(windows)]
use windows::Leash;

#[cfg(unix)]
use unix::Leash;

#[cfg(windows)]
#[allow(unsafe_code)]
mod windows {
    use super::Share;
    use std::io;
    use std::ptr::null;

    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectBasicProcessIdList, JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_LIMIT_PRIORITY_CLASS,
    };
    use windows_sys::Win32::System::Memory::{GetProcessWorkingSetSizeEx, SetProcessWorkingSetSizeEx};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, BELOW_NORMAL_PRIORITY_CLASS, IDLE_PRIORITY_CLASS, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA, PROCESS_SUSPEND_RESUME,
    };

    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn NtSuspendProcess(process: HANDLE) -> i32;
        fn NtResumeProcess(process: HANDLE) -> i32;
    }

    /// The job's handle; the programs in the job end when it is closed.
    pub struct Leash(usize);

    /// The most programs of one job told apart (an extractor starts a handful at most).
    const MOST: usize = 256;

    /// QUOTA_LIMITS_HARDWS_*: how the memory limits of a program are taken.
    const SOFT_MIN: u32 = 0x2;
    const HARD_MAX: u32 = 0x4;
    const SOFT_MAX: u32 = 0x8;

    #[repr(C)]
    struct Pids {
        assigned: u32,
        listed: u32,
        ids: [usize; MOST],
    }

    impl Leash {
        pub fn on(child: &tokio::process::Child, share: Share) -> io::Result<Leash> {
            // SAFETY: plain calls on a job made here and on the child's own handle, open while `child` lives; every
            // answer is checked, and the job is closed by `Drop`.
            unsafe {
                let job = CreateJobObjectW(null(), null());
                if job.is_null() {
                    return Err(io::Error::last_os_error());
                }
                let leash = Leash(job as usize);
                let mut lim: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                lim.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
                if share != Share::Usual {
                    lim.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_PRIORITY_CLASS;
                    lim.BasicLimitInformation.PriorityClass = if share == Share::Waited { BELOW_NORMAL_PRIORITY_CLASS } else { IDLE_PRIORITY_CLASS };
                }
                if SetInformationJobObject(job, JobObjectExtendedLimitInformation, (&raw const lim).cast(), std::mem::size_of_val(&lim) as u32) == 0 {
                    return Err(io::Error::last_os_error());
                }
                // Already over: nothing to hold.
                let Some(h) = child.raw_handle() else { return Ok(leash) };
                if AssignProcessToJobObject(job, h as HANDLE) == 0 && child.id().is_some() {
                    return Err(io::Error::last_os_error());
                }
                Ok(leash)
            }
        }

        pub fn hold(&self, still: bool) {
            // SAFETY: a plain call each on a handle that is open.
            self.each(PROCESS_SUSPEND_RESUME, |p| unsafe {
                if still {
                    NtSuspendProcess(p);
                } else {
                    NtResumeProcess(p);
                }
            });
        }

        /// Lifts the hard limit on a program's memory that the background mode sets, once it is there.
        pub fn room(&self) {
            // SAFETY: as above, with room for each answer.
            self.each(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_QUOTA, |p| unsafe {
                let (mut min, mut max, mut flags) = (0usize, 0usize, 0u32);
                if GetProcessWorkingSetSizeEx(p, &mut min, &mut max, &mut flags) != 0 && flags & HARD_MAX != 0 {
                    SetProcessWorkingSetSizeEx(p, min, max, SOFT_MIN | SOFT_MAX);
                }
            });
        }

        /// Calls `f` with each program of the job.
        fn each(&self, access: u32, f: impl Fn(HANDLE)) {
            // SAFETY: `list` is as long as said, the job is open while `self` lives, and each process handle is
            // checked and closed here.
            unsafe {
                let mut list: Pids = std::mem::zeroed();
                if QueryInformationJobObject(self.0 as HANDLE, JobObjectBasicProcessIdList, (&raw mut list).cast(), std::mem::size_of::<Pids>() as u32, std::ptr::null_mut()) == 0 {
                    return;
                }
                for id in &list.ids[..(list.listed as usize).min(MOST)] {
                    let p = OpenProcess(access, 0, *id as u32);
                    if p.is_null() {
                        continue;
                    }
                    f(p);
                    CloseHandle(p);
                }
            }
        }
    }

    impl Drop for Leash {
        fn drop(&mut self) {
            // SAFETY: the handle made in `on`, closed once.
            unsafe { CloseHandle(self.0 as HANDLE) };
        }
    }
}

#[cfg(unix)]
#[allow(unsafe_code)]
mod unix {
    use super::Share;
    use std::io;

    pub struct Leash(Option<u32>);

    /// The program ends when this process does (Linux; elsewhere it is only ended by its own timeout).
    pub fn end_with_parent(c: &mut std::process::Command) {
        #[cfg(target_os = "linux")]
        {
            use std::os::unix::process::CommandExt;
            let me = std::process::id();
            // SAFETY: only `prctl`, `getppid` and `_exit` run between fork and exec, all async-signal-safe.
            unsafe {
                c.pre_exec(move || {
                    libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL);
                    // The parent ended before the line above: nobody would tell.
                    if libc::getppid() as u32 != me {
                        libc::_exit(1);
                    }
                    Ok(())
                });
            }
        }
        #[cfg(not(target_os = "linux"))]
        let _ = c;
    }

    impl Leash {
        pub fn on(child: &tokio::process::Child, _share: Share) -> io::Result<Leash> {
            Ok(Leash(child.id()))
        }

        pub fn room(&self) {}

        pub fn hold(&self, still: bool) {
            if let Some(id) = self.0 {
                // SAFETY: a signal to the program started here, not waited for yet (its id is not reused before).
                unsafe { libc::kill(id as i32, if still { libc::SIGSTOP } else { libc::SIGCONT }) };
            }
        }
    }
}

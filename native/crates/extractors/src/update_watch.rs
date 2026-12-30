//! "Update automatically" without anyone opening a panel: once shortly after
//! the app starts and then once a day while it runs, the installed extractors'
//! newest releases are looked up and the newer ones installed, one after the
//! other. Only with the setting on (`Settings::auto_update`): off, nothing is
//! asked and nothing installed here, the panels go on asking per extractor.
//! A version the user skipped and one for a newer 3DHeat stay away, as in
//! `Manager::updates`.
//!
//! It keeps out of the way: not while a match plays or others are in the
//! session (`content_watch::keep_still`), not while a game runs, not while an
//! extractor is open, extracts or looks for new content (this window's or
//! another's); then it asks again some minutes later. A game started between
//! two updates makes the rest wait. The look for new content (`content_watch`)
//! waits while updates are installed, so it runs the new versions.
//!
//! What it keeps, in `<data>/extractors/update-check.json`: when it last looked.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::content_watch::{self, Procs};
use crate::manager::Manager;
use crate::version;

const HOUR: u64 = 3600;
/// Programs that stay open to record: they stop only their own update, not everyone's.
const STAY_OPEN: [&str; 2] = ["heat3d-watcher", "heat3d-gamecapture"];
/// How often the loop looks whether it is time (the clock and two flags, nothing else).
const TICK: Duration = Duration::from_secs(30);

/// Seconds.
#[derive(Clone, Copy, Debug)]
pub struct Schedule {
    /// The first look, after the start.
    pub first_delay: u64,
    pub every: u64,
    /// Another start this soon after a look does not look again.
    pub start_gap: u64,
    /// After something was in the way.
    pub busy_retry: u64,
    /// After GitHub could not be reached.
    pub failed_retry: u64,
}

impl Default for Schedule {
    fn default() -> Schedule {
        // Before the first look for new content (90 s), so that already runs the new versions.
        Schedule { first_delay: 60, every: 24 * HOUR, start_gap: HOUR, busy_retry: 600, failed_retry: HOUR }
    }
}

impl Schedule {
    /// When to look next: `started` is this app's start, `last` the last finished look (any window's).
    pub fn due_at(&self, started: u64, now: u64, last: Option<u64>) -> u64 {
        let first = started + self.first_delay;
        match last {
            // A last look well ahead of the clock (it was set back) counts as none.
            Some(at) if at <= now + HOUR => {
                let wait = if at < started { self.start_gap } else { self.every };
                at.saturating_add(wait).max(first)
            }
            _ => first,
        }
    }
}

/// How a look ended.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Look {
    /// "Update automatically" is off: nothing was asked.
    Off,
    /// Something was in the way (`playing`, `session`, `game`, `extract`, `window`): again later.
    /// What was updated before that is named.
    Waits(&'static str, Vec<String>),
    /// No release could be looked up.
    Failed,
    /// Looked, and updated these.
    Done(Vec<String>),
}

/// The regular look's own state, one per manager.
pub struct UpdateWatch {
    file: PathBuf,
    lock: PathBuf,
    started: AtomicBool,
    since: u64,
    pub schedule: Schedule,
}

#[derive(Default, Serialize, Deserialize)]
struct Kept {
    #[serde(default)]
    at: Option<u64>,
}

impl UpdateWatch {
    pub fn load(dir: &Path) -> UpdateWatch {
        UpdateWatch {
            file: dir.join("update-check.json"),
            lock: dir.join("update-check.lock"),
            started: AtomicBool::new(false),
            since: content_watch::now(),
            schedule: Schedule::default(),
        }
    }

    /// When a look last finished, in this window or another.
    pub fn last(&self) -> Option<u64> {
        std::fs::read(&self.file).ok().and_then(|b| serde_json::from_slice::<Kept>(&b).ok()).and_then(|k| k.at)
    }

    fn keep(&self, at: u64) {
        let tmp = self.file.with_extension(format!("json.{}.tmp", std::process::id()));
        if let Ok(text) = serde_json::to_vec(&Kept { at: Some(at) }) {
            if std::fs::write(&tmp, text).and_then(|_| std::fs::rename(&tmp, &self.file)).is_err() {
                let _ = std::fs::remove_file(&tmp);
            }
        }
    }
}

/// Whether this app updates its extractors by itself: not one a test started (as
/// `content_watch::automatic`), nor with `HEAT3D_NO_UPDATE` set.
pub fn automatic(env: impl Fn(&str) -> Option<std::ffi::OsString>) -> bool {
    let off = env("HEAT3D_NO_UPDATE").is_some_and(|v| !matches!(v.to_string_lossy().trim().to_lowercase().as_str(), "" | "0" | "false" | "no"));
    !off && content_watch::automatic(env)
}

/// What is in the way now, else none. Reads folders and the list of running programs (blocking).
fn in_the_way(m: &Manager, procs: &Procs) -> Option<&'static str> {
    match m.watch.quiet() {
        Some(content_watch::Quiet::Playing) => return Some("playing"),
        Some(content_watch::Quiet::Session) => return Some("session"),
        None => {}
    }
    // An extractor's program of any window: open, extracting or looking.
    let tools = m.cfg.data.join("extractors");
    let stays = |e: &Path| STAY_OPEN.iter().any(|id| content_watch::under(e, &tools.join(id)));
    if m.any_extract() || procs.exes.iter().any(|e| content_watch::under(e, &tools) && !stays(e)) {
        return Some("extract");
    }
    let env = m.env();
    let game = m.manifests().iter().any(|p| {
        p.detect.processes.iter().any(|n| procs.names.contains(&n.to_lowercase()))
            || env.detect(&p.id, &p.detect).is_some_and(|dir| content_watch::runs_from(&dir, procs))
    });
    game.then_some("game")
}

/// One look now, whenever it is due. `procs` lists the running programs (the tests give their own).
pub async fn look(m: &Arc<Manager>, procs: fn() -> Procs) -> Look {
    if !m.settings().auto_update {
        return Look::Off;
    }
    let Some(_lock) = content_watch::try_lock(&m.updating.lock) else { return Look::Waits("window", vec![]) };
    let blocked = || {
        let m = m.clone();
        async move { tokio::task::spawn_blocking(move || in_the_way(&m, &procs())).await.unwrap_or(None) }
    };
    if let Some(why) = blocked().await {
        return Look::Waits(why, vec![]);
    }
    let ids: Vec<String> = m.cfg.index.entries.iter().map(|e| e.id.clone()).filter(|id| m.installed(id).is_some()).collect();
    let (mut found, mut newer) = (0, vec![]);
    for id in &ids {
        let Ok(r) = m.latest(id, false).await else { continue };
        found += 1;
        let old = m.installed(id).is_some_and(|have| version::compare(&r.version, &have).is_gt());
        if old && !m.settings().skipped(id, &r.version) {
            newer.push((id.clone(), r.version));
        }
    }
    if found == 0 && !ids.is_empty() {
        return Look::Failed;
    }
    let mut done = vec![];
    if !newer.is_empty() {
        // The look for new content waits until this is through.
        let Some(_hold) = content_watch::hold(m) else { return Look::Waits("extract", done) };
        for (id, v) in newer {
            if let Some(why) = blocked().await {
                return Look::Waits(why, done);
            }
            // Turned off or skipped meanwhile: left as it is.
            if !m.settings().auto_update {
                return Look::Off;
            }
            if m.settings().skipped(&id, &v) {
                continue;
            }
            // Open and recording: left for the next look.
            let (dir, at) = (m.cfg.data.join("extractors").join(&id), id.as_str());
            if STAY_OPEN.contains(&at) && tokio::task::spawn_blocking(move || content_watch::runs_from(&dir, &procs())).await.unwrap_or(true) {
                continue;
            }
            // One that fails says so in the panel, and is tried again with the next look.
            if m.install_quietly(&id, &v).await.is_ok() {
                done.push(id);
            }
        }
    }
    m.updating.keep(content_watch::now());
    Look::Done(done)
}

/// Starts the regular look (once per manager; later calls do nothing).
pub fn start(m: &Arc<Manager>) {
    if !automatic(|k| std::env::var_os(k)) || m.updating.started.swap(true, Ordering::SeqCst) {
        return;
    }
    let m = m.clone();
    tokio::spawn(async move {
        let s = m.updating.schedule;
        let mut not_before = 0;
        loop {
            tokio::time::sleep(TICK).await;
            let now = content_watch::now();
            if now < not_before || !m.settings().auto_update || now < s.due_at(m.updating.since, now, m.updating.last()) {
                continue;
            }
            not_before = match look(&m, content_watch::processes).await {
                Look::Waits(..) => content_watch::now() + s.busy_retry,
                Look::Failed => content_watch::now() + s.failed_retry,
                Look::Off | Look::Done(_) => 0,
            };
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn after_the_start_then_once_a_day() {
        let s = Schedule::default();
        let start = 1_000_000;
        assert_eq!(s.due_at(start, start, None), start + 60, "not at once");
        assert_eq!(s.due_at(start, start, Some(start - 10 * HOUR)), start + 60, "each start looks");
        assert_eq!(s.due_at(start, start, Some(start - 600)), start - 600 + HOUR, "not twice within the hour");
        assert_eq!(s.due_at(start, start + 90, Some(start + 70)), start + 70 + 24 * HOUR, "then daily");
        assert_eq!(s.due_at(start, start, Some(start + 50 * HOUR)), start + 60, "the clock was set back");
    }

    #[test]
    fn not_in_an_app_a_test_started() {
        let env = |set: &'static [(&'static str, &'static str)]| move |k: &str| set.iter().find(|(n, _)| *n == k).map(|(_, v)| std::ffi::OsString::from(*v));
        assert!(automatic(env(&[])));
        assert!(automatic(env(&[("HEAT3D_NO_UPDATE", "0")])));
        assert!(!automatic(env(&[("HEAT3D_NO_UPDATE", "1")])));
        assert!(!automatic(env(&[("HEAT3D_NO_CONTENT_WATCH", "1")])));
        assert!(!automatic(env(&[("HEAT3D_HIDDEN_WINDOW", "1")])));
    }
}

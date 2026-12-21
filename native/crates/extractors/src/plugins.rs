//! Plugins: the manager's view by game (docs/plugins.md). A plugin's manifest
//! (`heat3d_plugins`, built in or brought by its installed program) names the
//! programs that do its work; the manager installs, updates and removes them
//! together, extracts the maps after an install, retires a legacy program once
//! the main one took its work over, and tells whether the game is on this
//! computer. Every download is still one of the pinned index's (`index.rs`):
//! a manifest naming a program the index does not know makes the plugin
//! unavailable, never a new download.

use std::collections::HashSet;
use std::sync::Arc;
use std::time::{Duration, Instant};

use heat3d_plugins::{self as hp, Cap, Manifest};
use serde::Serialize;
use serde_json::{json, Value};

use crate::maps::{Counts, ExtractRequest};
use crate::manager::Manager;
use crate::version;

/// An install of a whole plugin under way (its programs' own jobs carry the download).
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct PluginJob {
    /// `installing`, `extracting`, `done`, `failed`.
    pub phase: &'static str,
    pub error: Option<String>,
    /// Maps are extracted once the programs are in.
    pub extract: bool,
}

const ENV_FOR: Duration = Duration::from_secs(30);
const WAIT_INSTALL: Duration = Duration::from_secs(2 * 3600);
const MAX_ICON: u64 = 512 << 10;

impl Manager {
    /// The folders of this user, re-read every half minute (a game installed meanwhile is found).
    pub(crate) fn env(&self) -> hp::Env {
        let mut inner = self.inner.lock().unwrap();
        if let Some((at, e)) = &inner.env {
            if at.elapsed() < ENV_FOR {
                return e.clone();
            }
        }
        let e = hp::Env::current(Some(&self.cfg.data));
        inner.env = Some((Instant::now(), e.clone()));
        e
    }

    /// Every plugin's manifest in force here (an installed program's own one where it may stand in).
    pub fn manifests(&self) -> Vec<Manifest> {
        let base = self.inner.lock().unwrap().manifests.clone().unwrap_or_else(hp::built_in);
        base.iter().map(|m| hp::effective_one(&self.cfg.data, m)).collect()
    }

    /// Other manifests than the built-in ones: for a manager with a test index of its own.
    pub fn set_manifests(&self, list: Vec<Manifest>) {
        self.inner.lock().unwrap().manifests = Some(list);
    }

    pub fn manifest(&self, pid: &str) -> Result<Manifest, String> {
        self.manifests().into_iter().find(|m| m.id == pid).ok_or_else(|| format!("no plugin {pid}"))
    }

    /// The version a program has: installed, else its latest release as last looked up.
    pub fn version_of(&self, id: &str) -> Option<String> {
        self.installed(id).or_else(|| self.inner.lock().unwrap().latest.get(id).and_then(|(_, r)| r.as_ref().ok()).map(|r| r.version.clone()))
    }

    fn installed_v(&self) -> impl Fn(&str) -> Option<String> + '_ {
        move |id: &str| self.installed(id)
    }

    /// The programs of a plugin needed now, and the companions it uses.
    pub fn needed(&self, m: &Manifest) -> Vec<String> {
        let v = |id: &str| self.version_of(id);
        let mut out: Vec<String> = m.needed(&v).iter().map(|p| p.id.clone()).collect();
        out.extend(m.companions.iter().cloned());
        out
    }

    /// A plugin can be installed here: built for this system, and every program it needs is one of the index's.
    fn available(&self, m: &Manifest) -> bool {
        m.supports(&self.cfg.platform)
            && self.needed(m).iter().all(|id| {
                self.cfg.index.get(id).is_some_and(|e| e.supports(&self.cfg.platform) && m.program(id).is_none_or(|p| p.repo == e.repo))
            })
    }

    /// Whether any program of the plugin itself (not a companion) is installed.
    fn any_installed(&self, m: &Manifest) -> bool {
        m.programs.iter().any(|p| self.installed(&p.id).is_some())
    }

    // ------------------------------------------------------------- actions

    /// Installs (or updates) what a plugin needs, in the background, then extracts its new maps
    /// when `extract`. With `only`, exactly those `(program, version)` pairs the user was shown;
    /// without, every needed program not installed yet. The programs started.
    pub fn install_plugin(self: &Arc<Self>, pid: &str, only: Option<Vec<(String, String)>>, extract: bool) -> Result<Vec<String>, String> {
        let m = self.manifest(pid)?;
        if !self.available(&m) {
            return Err(format!("{} cannot be installed on this system", m.name));
        }
        if self.inner.lock().unwrap().plugin_jobs.get(pid).is_some_and(|j| matches!(j.phase, "installing" | "extracting")) {
            return Err("already being installed".into());
        }
        let mut started = Vec::new();
        for id in self.needed(&m) {
            let want = only.as_ref().and_then(|o| o.iter().find(|(i, _)| *i == id).map(|(_, v)| v.clone()));
            let have = self.installed(&id);
            let go = match (&want, &have) {
                (Some(w), Some(h)) => version::compare(w, h).is_gt(),
                (_, None) => only.is_none() || want.is_some(),
                (None, Some(_)) => false,
            };
            if go {
                if self.busy(&id) {
                    started.push(id);
                    continue;
                }
                self.install(&id, want)?;
                started.push(id);
            }
        }
        self.inner.lock().unwrap().plugin_jobs.insert(pid.into(), PluginJob { phase: "installing", error: None, extract });
        let (me, pid, ids) = (self.clone(), pid.to_string(), started.clone());
        tokio::spawn(async move { me.finish_plugin(&pid, &ids, extract).await });
        Ok(started)
    }

    async fn finish_plugin(self: Arc<Self>, pid: &str, ids: &[String], extract: bool) {
        let set = |phase: &'static str, error: Option<String>| {
            self.inner.lock().unwrap().plugin_jobs.insert(pid.into(), PluginJob { phase, error, extract });
        };
        let t0 = Instant::now();
        while ids.iter().any(|id| self.busy(id)) && t0.elapsed() < WAIT_INSTALL {
            tokio::time::sleep(Duration::from_millis(400)).await;
        }
        let failed: Vec<String> = {
            let inner = self.inner.lock().unwrap();
            ids.iter().filter_map(|id| inner.jobs.get(id).and_then(|j| j.error.clone()).map(|e| format!("{id}: {e}"))).collect()
        };
        if !failed.is_empty() {
            return set("failed", Some(failed.join("; ")));
        }
        let Ok(m) = self.manifest(pid) else { return set("failed", Some("the plugin went away".into())) };
        self.retire(&m);
        self.settle_plugin(&m).await;
        if extract {
            if let Some(prog) = m.program_for(Cap::Maps, &self.installed_v()).map(str::to_owned) {
                let manual = m.capabilities.maps.as_ref().is_some_and(|c| c.manual);
                if !manual && self.installed(&prog).is_some() {
                    set("extracting", None);
                    let status = self.map_status(&prog, true).await;
                    let new: u64 = status.games.iter().filter(|g| g.found).map(|g| g.counts.new).sum();
                    if new > 0 {
                        if let Err(e) = self.extract(&prog, ExtractRequest { new: true, ..Default::default() }).await {
                            return set("failed", Some(e));
                        }
                        while self.extracting(&prog) {
                            tokio::time::sleep(Duration::from_millis(500)).await;
                        }
                    }
                }
            }
        }
        set("done", None)
    }

    /// Removes the legacy programs the main one does the work of now.
    pub fn retire(&self, m: &Manifest) -> Vec<String> {
        let v = self.installed_v();
        let mut out = Vec::new();
        for p in m.retired(&v) {
            if self.installed(&p.id).is_some() && self.remove(&p.id).is_ok() {
                out.push(p.id.clone());
            }
        }
        out
    }

    /// Removes a plugin's programs, and the companions no other installed plugin uses.
    pub fn remove_plugin(&self, pid: &str) -> Result<Vec<String>, String> {
        let m = self.manifest(pid)?;
        let mut removed = Vec::new();
        for p in &m.programs {
            if self.root_exists(&p.id) {
                self.remove(&p.id)?;
                removed.push(p.id.clone());
            }
        }
        let others: HashSet<String> =
            self.manifests().iter().filter(|o| o.id != pid && self.any_installed(o)).flat_map(|o| o.companions.iter().cloned().chain(o.programs.iter().map(|p| p.id.clone()))).collect();
        for c in &m.companions {
            if !others.contains(c) && self.root_exists(c) {
                self.remove(c)?;
                removed.push(c.clone());
            }
        }
        self.inner.lock().unwrap().plugin_jobs.remove(pid);
        Ok(removed)
    }

    fn root_exists(&self, id: &str) -> bool {
        self.cfg.index.get(id).is_some() && hp::program_root(&self.cfg.data, id).exists()
    }

    /// The first-start welcome was answered (or skipped).
    pub fn set_welcomed(&self, done: bool) -> Result<(), String> {
        self.change_settings(|s| s.welcomed = done)
    }

    /// The icon the plugin's installed program brought (`icon` of its manifest), as PNG bytes.
    pub fn plugin_icon(&self, pid: &str) -> Option<Vec<u8>> {
        let m = self.manifest(pid).ok()?;
        let name = m.icon.clone()?;
        let dir = m.programs.iter().find_map(|p| hp::installed_dir(&self.cfg.data, &p.id))?;
        let f = dir.join(name);
        let meta = std::fs::metadata(&f).ok()?;
        if meta.len() > MAX_ICON {
            return None;
        }
        let b = std::fs::read(f).ok()?;
        b.starts_with(b"\x89PNG\r\n\x1a\n").then_some(b)
    }

    // ------------------------------------------------------------- the Games page's view

    /// Every plugin, games found on this computer first.
    pub fn plugins_state(&self) -> Value {
        let env = self.env();
        let state = self.state();
        let given = self.settings().games;
        let by_id = |id: &str| state["extractors"].as_array().and_then(|a| a.iter().find(|x| x["id"] == id)).cloned().unwrap_or(Value::Null);
        let mut list: Vec<(u8, String, Value)> = Vec::new();
        for m in self.manifests() {
            let needed = self.needed(&m);
            let available = self.available(&m);
            let v = self.installed_v();
            let retired: Vec<String> = m.retired(&v).iter().filter(|p| self.installed(&p.id).is_some()).map(|p| p.id.clone()).collect();
            let mut programs = Vec::new();
            let mut updates = Vec::new();
            let mut missing = Vec::new();
            let ids = m.programs.iter().map(|p| p.id.clone()).chain(m.companions.iter().cloned());
            for id in ids {
                let x = by_id(&id);
                let role = match m.program(&id) {
                    Some(p) if p.legacy => "legacy",
                    Some(_) => "main",
                    None => "companion",
                };
                let is_needed = needed.contains(&id);
                let installed = x["installed"].as_str().map(str::to_owned);
                if is_needed && installed.is_none() {
                    missing.push(id.clone());
                }
                if let (true, Some(have), Some(latest)) = (is_needed, installed.as_deref(), x["latest"].as_str()) {
                    if version::compare(latest, have).is_gt() && x["skipped"] != true {
                        updates.push(json!({ "id": id, "from": have, "to": latest, "notes": x["notes"], "published": x["published"] }));
                    }
                }
                programs.push(json!({
                    "id": id, "role": role, "needed": is_needed, "name": x["name"], "installed": installed, "latest": x["latest"],
                    "held": x["held"], "latestError": x["latestError"], "latestSize": x["latestSize"], "job": x["job"], "check": x["check"],
                    "running": x["running"], "skipped": x["skipped"], "notes": x["notes"], "published": x["published"],
                }));
            }
            let own_installed = m.programs.iter().any(|p| needed.contains(&p.id) && self.installed(&p.id).is_some());
            let installed = own_installed && missing.is_empty();
            let maps_prog = m.program_for(Cap::Maps, &v).map(str::to_owned);
            let maps = maps_prog.as_ref().map(|p| {
                let x = by_id(p);
                let mut c = Counts::default();
                if let Some(games) = x["status"]["games"].as_array() {
                    for g in games {
                        for (k, n) in [("new", &mut c.new), ("changed", &mut c.changed), ("outdated", &mut c.outdated), ("current", &mut c.current), ("missing", &mut c.missing)] {
                            *n += g["counts"][k].as_u64().unwrap_or(0);
                        }
                    }
                }
                json!({ "program": p, "manual": m.capabilities.maps.as_ref().is_some_and(|c| c.manual), "counts": x["status"].is_object().then_some(c), "status": x["status"], "extract": x["extract"] })
            });
            // The catalogue and the model packs: the content entries the program's status lists
            // (by kind), for the Games page's own buttons.
            let content = |cap: Cap| {
                let c = m.capability(cap)?;
                let p = m.program_for(cap, &v)?.to_owned();
                let x = by_id(&p);
                let mut entries = Vec::new();
                for g in x["status"]["games"].as_array().into_iter().flatten() {
                    for e in g["content"].as_array().into_iter().flatten() {
                        if e["kind"].as_str().is_some_and(|k| content_kinds(cap).contains(&k)) {
                            entries.push(json!({ "game": g["game"], "id": e["id"], "title": e["title"], "state": e["state"] }));
                        }
                    }
                }
                let known = x["status"].is_object() && x["status"]["error"].is_null();
                Some(json!({ "program": p, "manual": c.manual, "known": known, "entries": entries, "extract": x["extract"] }))
            };
            let (catalogue, models) = (content(Cap::Catalogue), content(Cap::Models));
            let detected = env.detect(&m.id, &m.detect);
            let folders: Vec<Value> = env.replay_folders(&m).into_iter().map(|(g, f, p)| json!({ "game": g, "format": f, "path": p })).collect();
            let version = m.programs.iter().filter(|p| needed.contains(&p.id)).find_map(|p| self.installed(&p.id));
            let job = self.inner.lock().unwrap().plugin_jobs.get(&m.id).cloned();
            let icon = m.icon.is_some() && m.programs.iter().any(|p| hp::installed_dir(&self.cfg.data, &p.id).is_some_and(|d| d.join(m.icon.as_deref().unwrap_or("")).is_file()));
            let rank = match (m.kind.as_str(), installed || own_installed, detected.is_some()) {
                ("tool", ..) => 3,
                (_, true, _) => 0,
                (_, _, true) => 1,
                _ => 2,
            };
            let value = json!({
                "id": m.id, "name": m.name, "kind": m.kind, "what": m.what, "games": m.games, "platforms": m.platforms,
                "available": available, "caps": m.caps(), "main": m.main().id, "icon": icon,
                "detected": detected, "replayFolders": folders,
                "givenFolders": given.iter().filter(|g| g.plugin == m.id).map(|g| &g.path).collect::<Vec<_>>(),
                "installed": installed, "partial": own_installed && !missing.is_empty(), "version": version,
                "programs": programs, "needed": needed, "missing": missing, "updates": updates, "retired": retired,
                "maps": maps, "catalogue": catalogue, "models": models, "setup": job, "newContent": m.new_content, "requirements": m.requirements,
                "replays": m.capabilities.replays.as_ref().map(|c| json!({ "program": m.program_for(Cap::Replays, &v), "live": c.live })),
            });
            list.push((rank, m.name.to_lowercase(), value));
        }
        list.sort_by(|a, b| (a.0, &a.1).cmp(&(b.0, &b.1)));
        json!({
            "format": "3dheat-plugins-state",
            "platform": self.cfg.platform,
            "data": state["data"], "levels": state["levels"], "free": state["free"],
            "settings": state["settings"],
            "plugins": list.into_iter().map(|(_, _, v)| v).collect::<Vec<_>>(),
        })
    }
}

/// The kinds of content entry (a status's `content[].kind`) a capability gets: the catalogue is
/// the list of vehicles, weapons, gadgets or cars; the models are the model packs.
pub fn content_kinds(cap: Cap) -> &'static [&'static str] {
    match cap {
        Cap::Catalogue => &["catalog", "cars", "gadgets"],
        Cap::Models => &["models"],
        _ => &[],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_built_in_plugin_downloads_only_from_the_index() {
        let index = crate::index::Index::shipped();
        for m in hp::built_in() {
            for p in &m.programs {
                let e = index.get(&p.id).unwrap_or_else(|| panic!("{}: {} is not in the index", m.id, p.id));
                assert_eq!(e.repo, p.repo, "{}: {}", m.id, p.id);
            }
            for c in &m.companions {
                assert!(index.get(c).is_some(), "{}: companion {c}", m.id);
            }
        }
        // Every program of the index belongs to a plugin (none is left without a page).
        let named: HashSet<String> = hp::built_in().iter().flat_map(|m| m.programs.iter().map(|p| p.id.clone())).collect();
        for e in &index.entries {
            assert!(named.contains(&e.id), "{} belongs to no plugin", e.id);
        }
    }
}

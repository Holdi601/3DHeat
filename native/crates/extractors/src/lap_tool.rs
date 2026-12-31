//! Lap tools: programs on this computer that take one recorded lap file and write another beside it, such
//! as the best lap a simulation finds for the same car (docs/race-best-lap.md). 3DHeat holds none and
//! downloads none; it knows only how such a tool is called. The user puts one into the app data folder:
//!
//! `<data>/lap-tools/<folder>/lap-tool.json`:
//! ```json
//! {"format": "3dheat-lap-tool", "version": 1, "name": "My lap tool", "games": ["some-game"],
//!  "program": "tool.exe", "args": ["--in", "{in}", "--out", "{out}"], "lapArgs": ["--lap", "{lap}"]}
//! ```
//! `"anyGame": true` beside `games`: it also takes laps of any other game, as a `heat3d-session` the viewer
//! writes of the loaded laps (`src/race/lapTool.ts`).
//! `{in}` is the recording, `{out}` where the result goes, `{threads}` how many threads it may use (at
//! most eight, and never more than half of the computer's). `lapArgs` come on top when a lap was chosen.
//! The program says how far it is as one JSON object per line on its standard output,
//! `{"progress": 0.4, "step": "lines"}`, and why it cannot go on as `{"error": "code", "text": "..."}`.
//!
//! It runs on a leash (`leash.rs`): behind the programs in use, ended with the app or by Cancel. One at a time.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use axum::body::Body;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncWriteExt, BufReader};
use tokio::sync::Notify;

use crate::leash;
use crate::manager::Manager;

/// The largest recording taken and the largest result kept.
const MOST_IN: u64 = 2 << 30;
const MOST_OUT: u64 = 256 << 20;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToolFile {
    format: String,
    version: u32,
    name: String,
    games: Vec<String>,
    program: String,
    args: Vec<String>,
    #[serde(default)]
    lap_args: Vec<String>,
    #[serde(default)]
    any_game: bool,
}

#[derive(Clone, Debug)]
struct Tool {
    id: String,
    exe: PathBuf,
    file: ToolFile,
}

#[derive(Clone, Debug, Serialize)]
struct Job {
    tool: String,
    state: &'static str,
    progress: f64,
    step: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<Fault>,
}

#[derive(Clone, Debug, Serialize)]
struct Fault {
    code: String,
    text: String,
}

/// The manager's place for the one lap tool that may run.
#[derive(Default)]
pub struct Slot {
    job: Mutex<Option<Job>>,
    stop: Mutex<Option<Arc<Notify>>>,
    count: AtomicU64,
}

fn clip(s: &str, n: usize) -> String {
    s.chars().filter(|c| !c.is_control()).take(n).collect()
}

/// A file name and nothing else: a tool's program lies in its own folder.
fn file_name(s: &str) -> bool {
    !s.is_empty() && Path::new(s).file_name().is_some_and(|f| f == s) && !s.contains(['/', '\\', ':'])
}

fn tools(data: &Path) -> Vec<Tool> {
    let mut out: Vec<Tool> = std::fs::read_dir(data.join("lap-tools"))
        .into_iter()
        .flatten()
        .flatten()
        .take(64)
        .filter_map(|d| {
            let id = d.file_name().to_str()?.to_string();
            let file: ToolFile = serde_json::from_slice(&std::fs::read(d.path().join("lap-tool.json")).ok()?).ok()?;
            let exe = d.path().join(&file.program);
            let ok = file.format == "3dheat-lap-tool" && file.version == 1 && file_name(&file.program) && exe.is_file() && file.args.iter().any(|a| a.contains("{in}")) && file.args.iter().any(|a| a.contains("{out}"));
            ok.then_some(Tool { id, exe, file })
        })
        .collect();
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

fn threads() -> usize {
    (std::thread::available_parallelism().map_or(2, usize::from) / 2).clamp(1, 8)
}

impl Manager {
    fn lap_folder(&self) -> PathBuf {
        self.config().data.join("lap-tools").join(".work")
    }

    pub fn lap_tools(&self) -> Value {
        let tools: Vec<Value> = tools(&self.config().data).iter().map(|t| json!({ "id": t.id, "name": clip(&t.file.name, 80), "games": t.file.games, "anyGame": t.file.any_game })).collect();
        json!({ "tools": tools, "job": *self.lap.job.lock().unwrap() })
    }

    /// Takes the recording and starts the tool on it.
    pub async fn lap_start(self: &Arc<Self>, id: &str, lap: Option<i64>, body: Body) -> Result<(), String> {
        let tool = tools(&self.config().data).into_iter().find(|t| t.id == id).ok_or("no such lap tool on this computer")?;
        let stop = Arc::new(Notify::new());
        {
            let mut job = self.lap.job.lock().unwrap();
            if job.as_ref().is_some_and(|j| j.state == "running") {
                return Err("a lap tool is already at work".into());
            }
            *job = Some(Job { tool: tool.id.clone(), state: "running", progress: 0.0, step: String::new(), error: None });
            *self.lap.stop.lock().unwrap() = Some(stop.clone());
        }
        let run = self.lap.count.fetch_add(1, Ordering::Relaxed);
        let dir = self.lap_folder();
        let (input, out) = (dir.join(format!("in-{run}.json")), dir.join("result.json"));
        let mut coming = Coming { m: self.clone(), input: Some(input.clone()) };
        let took = tokio::select! {
            r = take(&dir, &input, &out, body) => r.map(|()| true),
            () = stop.notified() => Ok(false),
        };
        if !matches!(took, Ok(true)) {
            coming.input = None;
            let _ = std::fs::remove_file(&input);
            return match took {
                Err(e) => {
                    self.lap_end("failed", Some(Fault { code: "notRead".into(), text: e.clone() }));
                    Err(e)
                }
                Ok(_) => {
                    self.lap_end("cancelled", None);
                    Ok(())
                }
            };
        }
        coming.input = None;
        let me = self.clone();
        tokio::spawn(async move {
            let r = tokio::select! {
                r = me.lap_run(&tool, lap, &input, &out) => Some(r),
                () = stop.notified() => None,
            };
            let _ = std::fs::remove_file(&input);
            match r {
                None => me.lap_end("cancelled", None),
                Some(Ok(())) => me.lap_end("done", None),
                Some(Err(f)) => me.lap_end("failed", Some(f)),
            }
        });
        Ok(())
    }

    fn lap_end(&self, state: &'static str, error: Option<Fault>) {
        if let Some(j) = self.lap.job.lock().unwrap().as_mut() {
            (j.state, j.error) = (state, error);
        }
        *self.lap.stop.lock().unwrap() = None;
    }

    async fn lap_run(&self, tool: &Tool, lap: Option<i64>, input: &Path, out: &Path) -> Result<(), Fault> {
        let fault = |code: &str, text: String| Fault { code: code.into(), text };
        let fill = |a: &String| -> String {
            a.replace("{threads}", &threads().to_string()).replace("{lap}", &lap.unwrap_or(0).to_string()).replace("{out}", &out.to_string_lossy()).replace("{in}", &input.to_string_lossy())
        };
        let mut c = std::process::Command::new(&tool.exe);
        c.args(tool.file.args.iter().map(fill));
        if lap.is_some() {
            c.args(tool.file.lap_args.iter().map(fill));
        }
        c.current_dir(tool.exe.parent().unwrap_or(Path::new(".")));
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // CREATE_NO_WINDOW
            c.creation_flags(0x0800_0000);
        }
        let mut child = leash::leashed(c).map_err(|e| fault("notStarted", e))?;
        let mut lines = BufReader::new(child.out.take().ok_or_else(|| fault("notStarted", "no output from it".into()))?);
        let mut said: Option<Fault> = None;
        while let Some(l) = leash::said(&mut lines).await {
            let Ok(v) = serde_json::from_str::<Value>(&l) else { continue };
            if let Some(code) = v["error"].as_str() {
                said = Some(fault(&clip(code, 40), clip(v["text"].as_str().unwrap_or(""), 400)));
            }
            if let (Some(p), Some(j)) = (v["progress"].as_f64(), self.lap.job.lock().unwrap().as_mut()) {
                j.progress = p.clamp(0.0, 1.0);
                j.step = clip(v["step"].as_str().unwrap_or(""), 40);
            }
        }
        let ok = child.wait().await.is_ok_and(|s| s.success());
        match said {
            Some(f) => Err(f),
            None if !ok || !out.is_file() => Err(fault("broke", "the tool ended without a result".into())),
            None => Ok(()),
        }
    }

    /// Ends the running tool.
    pub fn lap_cancel(&self) {
        if let Some(s) = self.lap.stop.lock().unwrap().as_ref() {
            s.notify_one();
        }
    }

    /// The last result, while no newer one is being made.
    pub fn lap_result(&self) -> Option<Vec<u8>> {
        if self.lap.job.lock().unwrap().as_ref().is_none_or(|j| j.state != "done") {
            return None;
        }
        let p = self.lap_folder().join("result.json");
        (std::fs::metadata(&p).ok()?.len() <= MOST_OUT).then(|| std::fs::read(&p).ok())?
    }
}

/// A recording on its way in. The server drops the request when the page that sends it is gone: then the job ends too,
/// or no other could ever start.
struct Coming {
    m: Arc<Manager>,
    input: Option<PathBuf>,
}

impl Drop for Coming {
    fn drop(&mut self) {
        let Some(input) = self.input.take() else { return };
        let _ = std::fs::remove_file(input);
        self.m.lap_end("failed", Some(Fault { code: "notRead".into(), text: "the recording did not arrive whole".into() }));
    }
}

/// The recording as it comes in, into a file of its own; the last result goes.
async fn take(dir: &Path, input: &Path, out: &Path, body: Body) -> Result<(), String> {
    let io = |e: std::io::Error| format!("the recording could not be kept: {e}");
    tokio::fs::create_dir_all(dir).await.map_err(io)?;
    let _ = tokio::fs::remove_file(out).await;
    // One a cancelled tool still held open when it ended.
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten().filter(|e| e.file_name().to_string_lossy().starts_with("in-")) {
        let _ = std::fs::remove_file(e.path());
    }
    let mut f = tokio::fs::File::create(input).await.map_err(io)?;
    let mut s = body.into_data_stream();
    let mut n = 0u64;
    while let Some(b) = s.next().await {
        let b = b.map_err(|_| "the recording did not arrive whole".to_string())?;
        n += b.len() as u64;
        if n > MOST_IN {
            return Err("the recording is too large".into());
        }
        f.write_all(&b).await.map_err(io)?;
    }
    f.flush().await.map_err(io)
}

/// For the leash: how a tool is started.
pub(crate) fn piped(c: &mut tokio::process::Command) {
    c.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tools_program_is_a_file_in_its_own_folder() {
        assert!(file_name("tool.exe"));
        for bad in ["", "..", "../tool.exe", "bin/tool", "bin\\tool", "C:tool", "/usr/bin/tool"] {
            assert!(!file_name(bad), "{bad}");
        }
    }
}

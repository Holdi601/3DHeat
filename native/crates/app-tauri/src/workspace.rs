//! The files of the workspace, kept so a reload or a restart gets them back (FB12-R2).
//!
//! The page keeps its own state (the view, the mode, the board: `src/session/workspaceKeep.ts`), but files it
//! picked are `File`s, gone with the page. Here the app keeps their paths (the core knows each picked file's path by
//! its token, `files.rs`) in `<data dir>/workspace/<window>.json`, on this machine only, and gives them back to the
//! next page as file handles (WebView2's `CreateWebFileSystemFileHandle`, read only): `File`s read from the disk where
//! they are, never copied into memory twice. Nothing of it goes anywhere else.
//!
//! The page asks with the web message `{"cmd":"heat3d_restore_files","payload":{"id":N}}` (shaped as Tauri's, as
//! `files.rs`'s) and gets `{"heat3d":"restore","id":N,"names":[...]}` with the handles as its additional objects,
//! in the same order; a file no longer there is left out.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Default, Debug, PartialEq)]
pub struct Kept {
    pub files: Vec<KeptFile>,
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
pub struct KeptFile {
    pub path: PathBuf,
    /// As picked (the path under a picked folder), for the page's pick.
    pub name: String,
}

fn dir() -> PathBuf {
    heat3d_library::data_dir().join("workspace")
}

fn file_for(dir: &Path, label: &str) -> PathBuf {
    let safe: String = label.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(40).collect();
    dir.join(format!("{}.json", if safe.is_empty() { "main".into() } else { safe }))
}

pub fn keep_in(dir: &Path, label: &str, files: Vec<KeptFile>) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let path = file_for(dir, label);
    if files.is_empty() {
        let _ = std::fs::remove_file(&path);
        return Ok(());
    }
    std::fs::write(path, serde_json::to_vec_pretty(&Kept { files }).unwrap_or_default())
}

/// The files kept for this window that are still there.
pub fn kept_in(dir: &Path, label: &str) -> Vec<KeptFile> {
    std::fs::read(file_for(dir, label))
        .ok()
        .and_then(|b| serde_json::from_slice::<Kept>(&b).ok())
        .map(|k| k.files.into_iter().filter(|f| f.path.is_file()).collect())
        .unwrap_or_default()
}

/// The page loaded these files (by their tokens, as picked): kept for the next page of this window. Tokens the core
/// does not know (a file made in the page) are left out; none at all clears what was kept. Async: written off the
/// window's thread (a disk busy with other work held the small write, and with it the window, for seconds).
#[tauri::command]
pub async fn workspace_files_keep(window: tauri::WebviewWindow, base: tauri::State<'_, crate::ViewerBase>, tokens: Vec<Option<String>>, names: Vec<String>) -> Result<usize, String> {
    let files: Vec<KeptFile> = tokens
        .iter()
        .zip(names.iter())
        .filter_map(|(t, n)| {
            let path = base.core.token_path(t.as_deref()?)?;
            Some(KeptFile { path, name: n.chars().take(400).collect() })
        })
        .take(20_000)
        .collect();
    let n = files.len();
    heat3d_viewport::note(&format!("workspace: kept {n} of {} file(s) for the next page", tokens.len()));
    let label = window.label().to_owned();
    // A window's newest keep wins: one still queued behind a later one of the same window is dropped.
    static LATEST: std::sync::Mutex<Option<std::collections::HashMap<String, u64>>> = std::sync::Mutex::new(None);
    static WRITING: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let latest = |label: &str, bump: bool| {
        let mut m = LATEST.lock().unwrap_or_else(|e| e.into_inner());
        let n = m.get_or_insert_with(Default::default).entry(label.to_owned()).or_insert(0);
        if bump {
            *n += 1;
        }
        *n
    };
    let mine = latest(&label, true);
    let kept = tauri::async_runtime::spawn_blocking(move || {
        let _one = WRITING.lock().unwrap_or_else(|e| e.into_inner());
        if latest(&label, false) != mine {
            return Ok(());
        }
        keep_in(&dir(), &label, files)
    })
    .await
    .map_err(|e| e.to_string())?;
    if let Err(e) = kept {
        crate::crash::native_error("error", "app: the workspace's files were not kept", &e.to_string());
    }
    Ok(n)
}

/// Answers the page's ask for the kept files (see the top): called from `files.rs`'s message handler.
#[cfg(windows)]
pub unsafe fn answer(webview: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2, core: &heat3d_core::service::Core, label: &str, id: serde_json::Value) -> windows_core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment14, ICoreWebView2_2, ICoreWebView2_23, COREWEBVIEW2_FILE_SYSTEM_HANDLE_PERMISSION_READ_ONLY,
    };
    use windows_core::{Interface, HSTRING};

    let kept = kept_in(&dir(), label);
    let env = webview.cast::<ICoreWebView2_2>()?.Environment()?.cast::<ICoreWebView2Environment14>()?;
    let (mut names, mut tokens) = (Vec::new(), Vec::new());
    let mut handles: Vec<Option<windows_core::IUnknown>> = Vec::new();
    for f in &kept {
        if let Ok(h) = env.CreateWebFileSystemFileHandle(&HSTRING::from(f.path.as_os_str()), COREWEBVIEW2_FILE_SYSTEM_HANDLE_PERMISSION_READ_ONLY) {
            handles.push(Some(h.cast()?));
            names.push(f.name.clone());
            // The core's token too: the core reads the file in place again, and the page keeps it once more.
            tokens.push(core.register_file(f.path.clone()));
        }
    }
    let mut collection = None;
    env.CreateObjectCollection(handles.len() as u32, if handles.is_empty() { std::ptr::null_mut() } else { handles.as_mut_ptr() }, &mut collection)?;
    let reply = serde_json::json!({ "heat3d": "restore", "id": id, "names": names, "tokens": tokens });
    match collection {
        Some(c) => webview.cast::<ICoreWebView2_23>()?.PostWebMessageAsJsonWithAdditionalObjects(&HSTRING::from(reply.to_string()), &c),
        None => webview.PostWebMessageAsJson(&HSTRING::from(reply.to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // FB12-R2: a reload or restart lost everything loaded; the app keeps the files' paths per window.
    #[test]
    fn files_are_kept_per_window_and_only_while_there() {
        let d = std::env::temp_dir().join(format!("heat3d-workspace-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let real = d.join("a.parquet");
        std::fs::write(&real, b"x").unwrap();
        let gone = d.join("gone.parquet");
        keep_in(&d, "main", vec![KeptFile { path: real.clone(), name: "folder/a.parquet".into() }, KeptFile { path: gone, name: "gone.parquet".into() }]).unwrap();
        assert_eq!(kept_in(&d, "main"), vec![KeptFile { path: real, name: "folder/a.parquet".into() }]);
        assert!(kept_in(&d, "viewer-1").is_empty());
        // A label never leaves the folder.
        assert_eq!(file_for(&d, "../../x"), d.join("x.json"));
        keep_in(&d, "main", vec![]).unwrap();
        assert!(kept_in(&d, "main").is_empty());
        let _ = std::fs::remove_dir_all(&d);
    }
}

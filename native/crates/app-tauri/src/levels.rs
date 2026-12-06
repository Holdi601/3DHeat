//! The levels folder from the page: what it is and holds, the folders found that may be the user's
//! (the first-run welcome, Settings, the Map panel), and the user's pick (`heat3d_server::levels`).

use std::path::PathBuf;
use std::sync::Arc;

use heat3d_server::levels::{self, Levels, Status};

/// The folder in use, what it holds and where the choice comes from; with `full`, the folders found too (takes a moment).
#[tauri::command]
pub async fn levels_status(levels: tauri::State<'_, Arc<Levels>>, full: Option<bool>) -> Result<Status, String> {
    let l = levels.inner().clone();
    tauri::async_runtime::spawn_blocking(move || levels::status(&l, full.unwrap_or(false))).await.map_err(|e| e.to_string())
}

/// Uses `path` as the levels folder from now on (kept); answers the new status.
#[tauri::command]
pub async fn levels_choose(levels: tauri::State<'_, Arc<Levels>>, path: String) -> Result<Status, String> {
    let l = levels.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        l.set(&PathBuf::from(path.trim()))?;
        Ok(levels::status(&l, false))
    })
    .await
    .map_err(|e| e.to_string())?
}

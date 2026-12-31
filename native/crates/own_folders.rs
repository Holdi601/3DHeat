// No `cargo test` program uses what 3DHeat keeps for the user of this machine: a test that forgot to name a folder of
// its own stops with an error instead of changing the real library, settings or cache. Used by every function that
// gives such a folder (`#[path = "../../own_folders.rs"] mod own_folders;`). The viewer's tests and the tools' have the
// same: `tools/own-folders-guard.mjs`, `tools/extractor-kit/app/hidden.py`.

use std::path::{Path, PathBuf};

/// `p`, unless this is a test program and `p` is the user's own: then the test fails here.
pub fn guarded(p: PathBuf) -> PathBuf {
    if cfg!(debug_assertions) && test_program() && users(&p) {
        panic!("a test uses the user's own folder {}: give it one of its own (HEAT3D_DATA_DIR; native/crates/own_folders.rs)", p.display());
    }
    p
}

/// Cargo names test programs, and only those, with a hash of 16 digits (`intake-ec6c65f2146e91e4`); the folder they lie
/// in differs between its versions.
fn test_program() -> bool {
    let exe = std::env::current_exe().unwrap_or_default();
    exe.file_stem().and_then(|n| n.to_str()?.rsplit_once('-')).is_some_and(|(_, h)| h.len() == 16 && h.bytes().all(|b| b.is_ascii_hexdigit()))
}

fn users(p: &Path) -> bool {
    let Some(home) = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).filter(|h| !h.is_empty()).map(PathBuf::from) else { return false };
    let tops: &[&str] = if cfg!(windows) { &["AppData/Local", "AppData/Roaming"] } else { &[".local/share", ".local/state", ".cache", ".config", "Library/Application Support"] };
    tops.iter().any(|t| {
        p.strip_prefix(home.join(t)).ok().and_then(|r| r.components().next()).is_some_and(|c| c.as_os_str().to_string_lossy().to_lowercase().starts_with("3dheat"))
    })
}

#[cfg(test)]
#[test]
fn a_test_cannot_use_the_user_s_own_folders() {
    let home = PathBuf::from(std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).unwrap());
    let (top, name) = if cfg!(windows) { ("AppData/Local", "3DHeat") } else { (".local/share", "3dheat") };
    let real = home.join(top).join(name).join("library");
    assert!(std::panic::catch_unwind(|| guarded(real)).is_err());
    let own = std::env::temp_dir().join("3dheat");
    assert_eq!(guarded(own.clone()), own);
}

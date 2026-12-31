/// FNV-1a 64 of the SVG with its line ends as LF, in hex (`tools/icons.mjs` writes the same).
fn svg_stamp(svg: &[u8]) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in svg.iter().filter(|b| **b != b'\r') {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}")
}

/// The icons are generated from `icons/icon.svg` and not committed, so a set made from an older
/// logo survives a checkout and ends up in the exe. Refused here: made from this icon.svg or not at all.
fn icons_current() {
    println!("cargo:rerun-if-changed=icons/icon.svg");
    println!("cargo:rerun-if-changed=icons/source.stamp");
    println!("cargo:rerun-if-changed=icons/icon.ico");
    let svg = std::fs::read("icons/icon.svg").expect("icons/icon.svg");
    let have = std::fs::read_to_string("icons/source.stamp").unwrap_or_default();
    let ico = std::path::Path::new("icons/icon.ico").exists();
    if !ico || have.trim() != svg_stamp(&svg) {
        panic!(
            "the app's icons are {}: run `npm run icons` in native/ (tools/icons.mjs) and build again",
            if ico { "not made from the current icons/icon.svg" } else { "missing" }
        );
    }
}

fn main() {
    icons_current();
    // The app's own commands, as permissions: the window is served from the app's
    // loopback server, a remote origin to Tauri, which may call only what a
    // capability grants (capabilities/default.json, src/window_rights.rs).
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&[
                "core_endpoint",
                "ai_here",
                "ai_key_keep",
                "ai_key_forget",
                "ai_send",
                "ai_stop",
                "close_seen",
                "close_quit",
                "shared_echo",
                "host_memory",
                "requirements",
                "open_fix",
                "update_status",
                "update_check",
                "update_now",
                "update_settings",
                "crash_list",
                "crash_save",
                "crash_update",
                "crash_folder",
                "report_parts",
                "report_dumps",
                "report_dump",
                "reports_read",
                "reports_write",
                "reports_zip_add",
                "reports_zip_read",
                "reports_zip_keep",
                "workspace_files_keep",
                "viewport_start",
                "viewport_stop",
                "viewport_frame",
                "viewport_channel",
                "viewport_sync",
                "viewport_show",
                "viewport_dataset",
                "viewport_chunk",
                "viewport_column",
                "viewport_rows",
                "viewport_level",
                "viewport_upload",
                "viewport_upload_done",
                "viewport_hide",
                "viewport_budget",
                "viewport_capture",
                "video_labels",
                "video_shown",
                "viewport_read_heat",
                "viewport_probe",
                "viewport_snapshot",
                "viewport_test_lose",
                "viewport_mesh",
                "viewport_glyphs",
                "viewport_tracks",
                "viewport_globe",
                "viewport_core_tracks",
                "viewport_core_rows",
                "viewport_heat_tiles",
                "viewport_times",
                "pick_folder",
                "levels_status",
                "levels_choose",
                "open_viewer",
                "host_session",
                "host_status",
                "host_wait",
                "host_stop",
                "host_settings",
                "session_bridge",
            ])),
    )
    .expect("the app's build manifest");
}

//! What the app's commands answer: the app's own windows, showing the app's own page. The windows load that page from
//! the app's loopback server, a remote origin to Tauri, and any other program of this computer has loopback ports too:
//! so the rights are given while the app starts, for its server's own port, not for every page of this computer.

/// The windows' rights (`capabilities/default.json`: for the page the app embeds) for the page at `page`
/// (`http://127.0.0.1:PORT`) alone.
pub fn for_page(page: &str) -> String {
    let mut c: serde_json::Value = serde_json::from_str(include_str!("../capabilities/default.json")).expect("capabilities/default.json");
    c["identifier"] = "window".into();
    c["local"] = false.into();
    c["remote"] = serde_json::json!({ "urls": [page] });
    c.to_string()
}

#[cfg(test)]
mod tests {
    use tauri::Manager;

    /// One of the app's commands, standing in for all: rights go by the command's name.
    #[tauri::command]
    fn levels_status() -> &'static str {
        "answered"
    }

    #[test]
    fn only_the_windows_own_page_is_answered() {
        let app = tauri::test::mock_builder().invoke_handler(tauri::generate_handler![levels_status]).build(tauri::generate_context!()).expect("the app");
        app.add_capability(super::for_page("http://127.0.0.1:50123")).unwrap();
        let ask = |label: &str, from: &str| {
            let w = app.get_webview_window(label).unwrap_or_else(|| tauri::WebviewWindowBuilder::new(&app, label, tauri::WebviewUrl::External("http://127.0.0.1:50123/".parse().unwrap())).build().unwrap());
            tauri::test::get_ipc_response(
                &w,
                tauri::webview::InvokeRequest {
                    cmd: "levels_status".into(),
                    callback: tauri::ipc::CallbackFn(0),
                    error: tauri::ipc::CallbackFn(1),
                    url: from.parse().unwrap(),
                    body: tauri::ipc::InvokeBody::default(),
                    headers: Default::default(),
                    invoke_key: tauri::test::INVOKE_KEY.to_string(),
                },
            )
            .is_ok()
        };
        for label in ["main", "viewer-1"] {
            assert!(ask(label, "http://127.0.0.1:50123/"), "{label}");
            assert!(ask(label, "http://127.0.0.1:50123/index.html?libraryOpen=1"), "{label}");
            // Another program's page on this computer, a session's bridge, another site.
            for other in ["http://127.0.0.1:50124/", "http://localhost:50123/", "https://127.0.0.1:50123/", "https://example.org/"] {
                assert!(!ask(label, other), "{label}: {other}");
            }
        }
        assert!(!ask("another", "http://127.0.0.1:50123/"));
    }
}

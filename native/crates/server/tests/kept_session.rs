//! The app's session server started again with a session that was open to the network and to the internet: it opens
//! neither by itself, and its log says so.

use std::io::{BufRead, BufReader, Read};
use std::process::{Command, Stdio};
use std::time::Duration;

#[test]
fn a_session_taken_up_again_opens_nothing_by_itself() {
    let dir = std::env::temp_dir().join(format!("heat3d-kept-{}", heat3d_session::auth::token()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("session-keep.json");
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    // Its way to the internet is one that needs a local configuration, which this test has not: tried, it says so and fails.
    let public = serde_json::json!({ "mode": "own-domain", "consent": true, "address": null, "cert": null, "name": null, "publicPort": null });
    std::fs::write(&file, serde_json::json!({ "v": 1, "savedAt": now, "network": true, "extra": { "public": public } }).to_string()).unwrap();
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let mut server = Command::new(env!("CARGO_BIN_EXE_3dheat"))
        .args(["serve", "--port", &port.to_string(), "--network-later", "--no-local-claim", "--no-update-check", "--no-sandbox", "--test-cost", "--keep-session"])
        .arg(&file)
        .arg("--state-dir")
        .arg(dir.join("state"))
        .env("HEAT3D_DATA_DIR", dir.join("data"))
        .env("HEAT3D_NO_CONTENT_WATCH", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut said = String::new();
    let mut lines = BufReader::new(server.stdout.take().unwrap()).lines();
    while !said.contains("Gateway") {
        said += &(lines.next().expect("the server's log").unwrap() + "\n");
    }
    // What would open by itself does so within a moment.
    std::thread::sleep(Duration::from_secs(4));
    let kept: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    let _ = server.kill();
    let mut errors = String::new();
    let _ = server.stderr.take().unwrap().read_to_string(&mut errors);
    let _ = server.wait();
    assert!(said.contains("taken up again: 0 member(s) may come back once you open it"), "{said}");
    assert!(said.contains("this PC only until you invite people"), "{said}");
    assert!(!said.contains("  Join: "), "{said}");
    assert_eq!(kept["network"], false, "it listens on this machine only");
    assert!(!said.to_lowercase().contains("public again") && !errors.contains("public again") && !errors.contains("no own domain"), "{said}{errors}");
    let _ = std::fs::remove_dir_all(dir);
}

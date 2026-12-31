//! The app's session server started again with a session that was open to the network and to the internet: it opens
//! neither by itself, its log says so, and the host's word (`/kept/go-on`, `/kept/end`) decides.

use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

const HOST: &str = "abababababababababababababababababababababababababababababababab";

struct Server {
    child: Child,
    port: u16,
    dir: std::path::PathBuf,
    /// Its log up to where it runs.
    said: String,
    rest: BufReader<std::process::ChildStdout>,
}

/// A server like the app's over a session kept from before: with an invite link, and public by a way that needs a
/// local configuration, which this test has not (tried, it says so and fails).
fn server(network: bool) -> Server {
    let dir = std::env::temp_dir().join(format!("heat3d-kept-{}", heat3d_session::auth::token()));
    std::fs::create_dir_all(&dir).unwrap();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    let public = serde_json::json!({ "mode": "own-domain", "consent": true, "address": null, "cert": null, "name": null, "publicPort": null });
    let invite = serde_json::json!({ "id": 1, "token": "t".repeat(48), "role": 2, "uses": 1, "expires": now + 3_600_000, "label": "" });
    let session = serde_json::json!({ "v": 1, "next_member": 3, "next_ban": 1, "next_invite": 2, "invites": [invite] });
    std::fs::write(dir.join("keep.json"), serde_json::json!({ "v": 1, "savedAt": now - 1000, "network": network, "session": session, "extra": { "public": public } }).to_string()).unwrap();
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let mut child = Command::new(env!("CARGO_BIN_EXE_3dheat"))
        .args(["serve", "--port", &port.to_string(), "--host-token", HOST, "--network-later", "--no-local-claim", "--no-update-check", "--no-sandbox", "--test-cost", "--keep-session"])
        .arg(dir.join("keep.json"))
        .arg("--state-dir")
        .arg(dir.join("state"))
        .env("HEAT3D_DATA_DIR", dir.join("data"))
        .env("HEAT3D_NO_CONTENT_WATCH", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut rest = BufReader::new(child.stdout.take().unwrap());
    let mut said = String::new();
    while !said.contains("Gateway") {
        assert!(rest.read_line(&mut said).unwrap() > 0, "it ended: {said}");
    }
    Server { child, port, dir, said, rest }
}

impl Server {
    /// Asked as the host: the server's card or an answer. Plain HTTP, as this machine's own page.
    fn ask(&self, method: &str, path: &str, token: &str) -> (u16, serde_json::Value) {
        let mut s = std::net::TcpStream::connect(("127.0.0.1", self.port)).unwrap();
        write!(s, "{method} /__heat3d/server{path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {token}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", self.port).unwrap();
        let mut t = String::new();
        let _ = s.read_to_string(&mut t);
        let body = t.find('{').and_then(|a| t.rfind('}').map(|b| &t[a..=b])).unwrap_or("null");
        (t.split(' ').nth(1).and_then(|c| c.parse().ok()).unwrap_or(0), serde_json::from_str(body).unwrap_or_default())
    }

    fn kept(&self) -> serde_json::Value {
        serde_json::from_slice(&std::fs::read(self.dir.join("keep.json")).unwrap()).unwrap()
    }

    /// Everything it said, on both streams.
    fn end(mut self) -> String {
        let _ = self.child.kill();
        let _ = self.rest.read_to_string(&mut self.said);
        let _ = self.child.stderr.take().unwrap().read_to_string(&mut self.said);
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.dir);
        self.said
    }
}

#[test]
fn a_session_taken_up_again_opens_nothing_by_itself() {
    let s = server(true);
    // What would open by itself does so within a moment.
    std::thread::sleep(Duration::from_secs(4));
    let (code, card) = s.ask("GET", "", HOST);
    assert_eq!((code, &card["network"]), (200, &"local".into()));
    assert_eq!(card["kept"]["invites"], 1);
    assert_eq!((&card["kept"]["network"], &card["kept"]["public"]), (&true.into(), &true.into()));
    assert!(!card.to_string().contains("ttt"), "no link in it");
    assert_eq!(s.ask("POST", "/network", HOST).0, 409, "not before the question is answered");
    assert_ne!(s.ask("POST", "/kept/go-on", "cd".repeat(32).as_str()).0, 200, "the host's word only");
    assert_eq!(s.kept()["session"]["invites"].as_array().unwrap().len(), 1, "the file is as it was");
    // Ended: nothing left to ask, and the link is gone from the file.
    assert_eq!(s.ask("POST", "/kept/end", HOST).0, 200);
    assert!(s.ask("GET", "", HOST).1["kept"].is_null());
    std::thread::sleep(Duration::from_secs(2));
    assert!(!s.kept().to_string().contains("ttt"), "{}", s.kept());
    let said = s.end();
    assert!(said.contains("still there (0 member(s), 1 invite link(s)), but nobody can come in"), "{said}");
    assert!(said.contains("this PC only until you invite people"), "{said}");
    assert!(!said.contains("  Join: ") && !said.contains("as before") && !said.contains("ublic again") && !said.contains("no own domain"), "{said}");
}

/// The host goes on: the links hold again, and it goes public the way it was. (Not open to the network before: opening
/// it here would make Windows ask the person at the screen.)
#[test]
fn the_host_s_word_brings_it_back_as_it_was() {
    let s = server(false);
    let (code, told) = s.ask("POST", "/kept/go-on", HOST);
    assert_eq!((code, &told["public"], &told["error"]), (200, &true.into(), &serde_json::Value::Null));
    assert!(s.ask("GET", "", HOST).1["kept"].is_null());
    std::thread::sleep(Duration::from_secs(2));
    assert_eq!(s.kept()["session"]["invites"].as_array().unwrap().len(), 1);
    let said = s.end();
    assert!(said.contains("You go on with your session from before") && said.contains("on this PC only until you invite people"), "{said}");
    assert!(said.contains("went public again: failed"), "{said}");
}

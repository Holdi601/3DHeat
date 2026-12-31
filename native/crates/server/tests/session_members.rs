//! What a member of a session reaches of its host, with two real processes: this test is the host (a data core with a
//! dataset only its own window loaded, and the session server over it), a second one the member, over loopback.
//! Before it is let in, as a viewer, and after the host removed it.

use futures_util::{SinkExt, StreamExt};
use heat3d_core::service::Core;
use heat3d_proto::v1::{self, envelope::Body};
use heat3d_proto::{frame, unframe, PROTOCOL};
use heat3d_session::auth::{self, Cost};
use heat3d_session::proto::{self, client_msg, server_msg, AdminAction, AdminKind, ClientMsg, Hello, Role, ServerMsg};
use heat3d_session::server::{start, ServeConfig};
use heat3d_session::tls::TlsMode;
use prost::Message as _;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message;

const HOST: &str = "abababababababababababababababababababababababababababababababab";
/// Text of the host's own data: it may be in nothing the member gets.
const SECRET: &str = "secret-recording";

type Ws = tokio_tungstenite::WebSocketStream<TcpStream>;

async fn open(addr: SocketAddr, name: &str, host: bool) -> Ws {
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;
    let req = format!("ws://{addr}/ws").into_client_request().unwrap();
    let (mut ws, _) = tokio_tungstenite::client_async(req, TcpStream::connect(addr).await.unwrap()).await.unwrap();
    let h = Hello { proto: 1, name: name.into(), host_token: if host { HOST.into() } else { String::new() }, client_key: auth::token(), ..Default::default() };
    say(&mut ws, 1, client_msg::Body::Hello(h)).await;
    ws
}

async fn say(ws: &mut Ws, rid: u32, body: client_msg::Body) {
    ws.send(Message::Binary(ClientMsg { rid, body: Some(body) }.encode_to_vec().into())).await.unwrap();
}

/// The first message `pick` takes.
async fn hear<T>(ws: &mut Ws, what: &str, mut pick: impl FnMut(server_msg::Body) -> Option<T>) -> T {
    let end = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        match tokio::time::timeout_at(end, ws.next()).await {
            Ok(Some(Ok(Message::Binary(b)))) => {
                if let Some(t) = ServerMsg::decode(b.as_ref()).ok().and_then(|m| m.body).and_then(&mut pick) {
                    return t;
                }
            }
            Ok(Some(Ok(_))) => {}
            other => panic!("{what}: {other:?}"),
        }
    }
}

/// The status and body of the answer. A request refused before its body is read may find the line closed and the answer
/// lost with it: asked again, a few times (0: never heard one).
async fn http(addr: SocketAddr, method: &str, path: &str, headers: &str, body: &[u8]) -> (u16, Vec<u8>) {
    let mut ask = format!("{method} {path} HTTP/1.1\r\nHost: {addr}\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n", body.len()).into_bytes();
    ask.extend_from_slice(body);
    for _ in 0..5 {
        let mut s = TcpStream::connect(addr).await.unwrap();
        let _ = s.write_all(&ask).await;
        let mut b = Vec::new();
        let _ = tokio::time::timeout(Duration::from_secs(20), s.read_to_end(&mut b)).await;
        let code = String::from_utf8_lossy(&b[..b.len().min(64)]).split(' ').nth(1).and_then(|c| c.parse().ok()).unwrap_or(0);
        if code != 0 {
            let at = b.windows(4).position(|w| w == b"\r\n\r\n").map_or(b.len(), |i| i + 4);
            return (code, b.split_off(at));
        }
    }
    (0, Vec::new())
}

fn asking(body: Body) -> Vec<u8> {
    frame(&v1::Envelope { protocol: PROTOCOL, id: 1, body: Some(body), ..Default::default() }, &[])
}

/// Everything that names something of the host's window by its number, a file, or the core's own memory.
fn questions(n: u64, token: &str) -> Vec<Body> {
    let file = |s| v1::FileRef { source: Some(s), member: String::new() };
    let known = file(v1::file_ref::Source::Token(token.into()));
    let path = file(v1::file_ref::Source::Path("a.parquet".into()));
    // What lies beside a match's table, in its container.
    let beside = |m: &str| v1::FileRef { member: m.into(), ..known.clone() };
    vec![
        Body::Hello(v1::Hello::default()),
        Body::Echo(v1::Echo { payload_bytes: 1 << 32 }),
        Body::ReadDatasetColumns(v1::ReadDatasetColumns { handle: n, names: vec!["@px".into()], ..Default::default() }),
        Body::ReadChunk(v1::ReadChunk { handle: n, index: 0, part: v1::ChunkPart::Positions as i32, shared: false, team_map: 0 }),
        Body::SetTeamMap(v1::SetTeamMap { handle: n, id: 9, ..Default::default() }),
        Body::DeriveColumns(v1::DeriveColumns { handle: n, ..Default::default() }),
        Body::CloseDataset(v1::CloseDataset { handle: n }),
        Body::HeatTileQuery(v1::HeatTileQuery { dataset: n, x: "x".into(), y: "z".into(), ..Default::default() }),
        Body::HeatTileQuery(v1::HeatTileQuery { files: vec![known.clone()], x: "x".into(), y: "z".into(), ..Default::default() }),
        Body::HeatTileQuery(v1::HeatTileQuery { key: format!("k{n}"), ..Default::default() }),
        Body::ReadHeatTiles(v1::ReadHeatTiles { key: format!("k{n}"), tiles: vec![0], budget_bytes: 0 }),
        Body::OpenDataset(v1::OpenDataset { files: vec![known.clone()] }),
        Body::OpenDataset(v1::OpenDataset { files: vec![path] }),
        Body::ReadColumns(v1::ReadColumns { file: Some(known.clone()), ..Default::default() }),
        Body::ReadTable(v1::ReadTable { file: Some(known.clone()), ..Default::default() }),
        Body::ReadTable(v1::ReadTable { file: Some(beside("influences")), ..Default::default() }),
        Body::ReadColumns(v1::ReadColumns { file: Some(beside("influences")), ..Default::default() }),
        Body::OpenDataset(v1::OpenDataset { files: vec![known.clone(), beside("influences")] }),
        Body::ScanCsv(v1::ScanCsv { file: Some(known.clone()), ..Default::default() }),
        Body::BeginBuild(v1::BeginBuild { token: "t".into(), expected_rows: 1 << 40, ..Default::default() }),
        Body::BuildProgress(v1::BuildProgress { token: "t".into() }),
        Body::HitStoreSelect(v1::HitStoreSelect { handle: n, ..Default::default() }),
    ]
}

/// Every address of the host's server a stranger might try, and how.
const DOORS: [(&str, &str); 20] = [
    ("GET", "/v1/ws"),
    ("GET", "/v1"),
    ("GET", "/api/docs"),
    ("POST", "/api/load"),
    ("POST", "/api/publish?name=x"),
    ("POST", "/api/host-claim"),
    ("GET", "/__heat3d/extractors"),
    ("POST", "/__heat3d/extractors/install/heat3d-x"),
    ("GET", "/__heat3d/usage"),
    ("GET", "/__heat3d/library"),
    ("POST", "/__heat3d/library/items"),
    ("POST", "/__heat3d/library/bring"),
    ("GET", "/__heat3d/catalog"),
    ("GET", "/__heat3d/catalog/file?path=a.glb"),
    ("GET", "/__heat3d/model-pack"),
    ("GET", "/__heat3d/figure-pack"),
    ("GET", "/__heat3d/unit-catalogs"),
    ("GET", "/__heat3d/share"),
    ("POST", "/__heat3d/share/agree"),
    ("GET", "/a/0000000000000000000000000000000000000000000000000000000000000000"),
];

/// Every question and door refused. `n`: a number the host's window uses; `none`: one nobody does. In both cases the
/// member hears the same words, so it does not even learn which numbers there are.
async fn refused(addr: SocketAddr, auth: &str, joined: bool, n: u64, token: &str, when: &str) {
    let none = 987_654;
    for (a, b) in questions(n, token).into_iter().zip(questions(none, "fdeadbeef")) {
        let what = format!("{when}: {a:?}").chars().take(160).collect::<String>();
        let (code, got) = http(addr, "POST", "/v1", auth, &asking(a)).await;
        if !joined {
            assert_eq!(code, 401, "{what}");
            assert!(got.is_empty(), "{what}");
            continue;
        }
        assert_eq!(code, 200, "{what}");
        assert!(got.len() < 1000, "{what}: {} bytes", got.len());
        let (env, payload) = unframe(&got).unwrap();
        assert!(payload.is_empty(), "{what}");
        let Some(Body::Error(e)) = env.body else { panic!("{what}: {:?}", env.body) };
        let (_, other) = http(addr, "POST", "/v1", auth, &asking(b)).await;
        let Some(Body::Error(o)) = unframe(&other).unwrap().0.body else { panic!("{what}: another number is answered") };
        assert_eq!((e.code, &e.message), (o.code, &o.message), "{what}");
    }
    for (method, path) in DOORS {
        let (code, got) = http(addr, method, path, auth, b"").await;
        assert!((400..500).contains(&code), "{when}: {method} {path} -> {code}");
        assert!(!String::from_utf8_lossy(&got).contains(SECRET), "{when}: {path}");
    }
    // A request far larger than any a member's page makes.
    if joined {
        let code = http(addr, "POST", "/v1", auth, &vec![0u8; 200 << 10]).await.0;
        // Refused while the rest is still on its way: the line may close before the answer is read (0).
        assert!(matches!(code, 413 | 0), "{when}: 200 KiB -> {code}");
        // And the server is there for the next one.
        let (code, got) = http(addr, "POST", "/v1", auth, &asking(Body::Hello(v1::Hello::default()))).await;
        assert!(code == 200 && !got.is_empty(), "{when}: after 200 KiB -> {code}");
    }
}

/// The member's process: started by the test below, does nothing when run by itself.
#[tokio::test]
async fn member_process() {
    let Ok(at) = std::env::var("HEAT3D_TEST_MEMBER_OF") else { return };
    let (addr, n, token) = { let mut p = at.split('|'); (p.next().unwrap().parse::<SocketAddr>().unwrap(), p.next().unwrap().parse::<u64>().unwrap(), p.next().unwrap().to_owned()) };
    let made_up = format!("Authorization: Bearer {}\r\n", auth::token());
    refused(addr, "", false, n, &token, "without a token").await;
    refused(addr, &made_up, false, n, &token, "with a made-up token").await;
    refused(addr, "x-heat3d-host: 1\r\nx-heat3d-member: 1\r\nx-heat3d-role: host\r\nx-heat3d-key: 1\r\n", false, n, &token, "claiming to be the host").await;

    let mut ws = open(addr, "guest", false).await;
    hear(&mut ws, "the waiting room", |b| matches!(b, server_msg::Body::Waiting(_)).then_some(())).await;
    refused(addr, &made_up, false, n, &token, "in the waiting room").await;
    println!("\nMEMBER waiting");
    let w = hear(&mut ws, "let in", |b| match b {
        server_msg::Body::Welcome(w) => Some(w),
        _ => None,
    })
    .await;
    assert_eq!(w.role, Role::Viewer as i32);
    let mine = format!("Authorization: Bearer {}\r\n", w.resume);
    refused(addr, &mine, true, n, &token, "as a viewer").await;

    // A viewer changes nothing of the session: every one of these is the host's or an editor's.
    let admin = |kind: AdminKind, target: u32, role: Role| client_msg::Body::Admin(AdminAction { kind: kind as i32, target, role: role as i32, ..Default::default() });
    let batch = |doc: &str| client_msg::Body::Batch(proto::Batch { doc: doc.into(), id: "b1".into(), ops: vec![proto::Op { kind: proto::OpKind::Add as i32, coll: "drawings".into(), id: "d1".into(), json: "{}".into(), ..Default::default() }], at: 0.0 });
    let view = |kind: proto::ViewKind, json: &str| client_msg::Body::View(proto::ViewSync { to: vec![], kind: kind as i32, json: json.into() });
    let acts: Vec<(&str, client_msg::Body)> = vec![
        ("a role of its own", admin(AdminKind::SetRole, w.you, Role::Admin)),
        ("the host removed", admin(AdminKind::Kick, 1, Role::Unspecified)),
        ("the host muted", admin(AdminKind::Mute, 1, Role::Unspecified)),
        ("an invite", client_msg::Body::Invite(proto::InviteNew { role: Role::Viewer as i32, uses: 1, ttl_ms: 60_000, label: String::new() })),
        ("the settings", client_msg::Body::Settings(proto::SettingsSet { waiting_room: Some(false), ..Default::default() })),
        ("other data", client_msg::Body::Dataset(proto::Dataset { name: "x".into(), hash: "0".repeat(64), size: 1, ..Default::default() })),
        ("a drawing", batch("tactics")),
        ("the plan", batch("mission")),
        ("the host's own document", batch("host-room")),
        ("everyone's view", view(proto::ViewKind::ViewChange, "{}")),
    ];
    for (i, (what, body)) in acts.into_iter().enumerate() {
        let rid = 100 + i as u32;
        say(&mut ws, rid, body).await;
        let code = hear(&mut ws, what, |b| match b {
            server_msg::Body::Ack(a) if a.rid == rid => Some(a.code),
            _ => None,
        })
        .await;
        assert_ne!(code, proto::Err::Ok as i32, "a viewer got through with {what}");
    }

    println!("\nMEMBER asked");
    hear(&mut ws, "removed", |b| matches!(b, server_msg::Body::Closed(_)).then_some(())).await;
    refused(addr, &mine, false, n, &token, "removed by the host").await;
    println!("\nMEMBER done");
}

#[tokio::test]
async fn members_reach_only_what_the_host_shares() {
    if std::env::var_os("HEAT3D_TEST_MEMBER_OF").is_some() {
        return;
    }
    let dir = std::env::temp_dir().join(format!("heat3d-session-members-{}", auth::token()));
    std::fs::create_dir_all(&dir).unwrap();
    // The host's window: a file and a dataset of its own, never shared.
    let core = Arc::new(Core::new());
    let own = dir.join(format!("{SECRET}.parquet"));
    std::fs::copy(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../vectors/build/a.parquet"), &own).unwrap();
    let token = core.register_file(own.clone());
    let file = v1::FileRef { source: Some(v1::file_ref::Source::Path(own.to_string_lossy().into())), member: String::new() };
    let mapping = v1::DatasetMapping { x: "x".into(), y: "y".into(), z: "z".into(), time: "time".into(), time_unit: "seconds".into(), person: "player".into(), team: "team".into(), up_z: true, scale: 1.0, ..Default::default() };
    let window = |b: Body| unframe(&core.handle(&asking(b))).unwrap().0.body;
    let built = window(Body::BuildDataset(v1::BuildDataset { files: vec![file], names: vec![format!("{SECRET}.parquet")], mapping: Some(mapping), stride: 1, chunk_rows: 128, page_rows: 100, ..Default::default() }));
    let Some(Body::DatasetBuilt(b)) = built else { panic!("{built:?}") };
    let whole = || {
        let c = window(Body::ReadDatasetColumns(v1::ReadDatasetColumns { handle: b.handle, names: vec!["@px".into()], ..Default::default() }));
        matches!(c, Some(Body::DatasetColumns(_)))
    };
    assert!(whole());

    let mut cfg = ServeConfig::new("127.0.0.1:0".parse().unwrap(), dir.join("state"));
    cfg.tls = TlsMode::Off;
    cfg.host_token = Some(HOST.into());
    cfg.session.cost = Cost::TEST;
    // As `cli::serve` puts it beside the session.
    cfg.mount.push(("/v1".into(), heat3d_server::data_router(core.clone(), Some(auth::token()), false)));
    let running = start(cfg).await.unwrap();
    let addr = running.addr;
    let mut host = open(addr, "host", true).await;
    hear(&mut host, "the host's welcome", |b| matches!(b, server_msg::Body::Welcome(_)).then_some(())).await;

    let mut member = tokio::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "member_process", "--nocapture", "--test-threads=1"])
        .env("HEAT3D_TEST_MEMBER_OF", format!("{addr}|{}|{token}", b.handle))
        .stdout(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(member.stdout.take().unwrap()).lines();
    let mut heard = Vec::new();
    let mut guest = 0;
    while let Ok(Some(line)) = tokio::time::timeout(Duration::from_secs(120), lines.next_line()).await.expect("the member's process hangs") {
        let act = |kind: AdminKind, target: u32| client_msg::Body::Admin(AdminAction { kind: kind as i32, target, role: Role::Viewer as i32, ..Default::default() });
        match line.trim() {
            "MEMBER waiting" => {
                let w = hear(&mut host, "somebody waiting", |b| match b {
                    server_msg::Body::WaitingList(l) => l.waiting.first().map(|w| w.id),
                    _ => None,
                })
                .await;
                say(&mut host, 5, act(AdminKind::Admit, w)).await;
                guest = hear(&mut host, "the guest", |b| match b {
                    server_msg::Body::Roster(r) => r.members.iter().find(|m| m.name == "guest").map(|m| m.id),
                    _ => None,
                })
                .await;
            }
            "MEMBER asked" => say(&mut host, 6, act(AdminKind::Kick, guest)).await,
            _ => {}
        }
        heard.push(line);
    }
    let end = member.wait().await.unwrap();
    assert!(end.success() && heard.iter().any(|l| l.trim() == "MEMBER done"), "{}", heard.join("\n"));
    assert!(whole(), "the host's window still has its data");
    running.stop().await;
    let _ = std::fs::remove_dir_all(&dir);
}

/// The heat the host shares is a member's while the host shows it, and nobody's after.
#[tokio::test]
async fn a_shared_heat_ends_with_the_sharing() {
    if std::env::var_os("HEAT3D_TEST_MEMBER_OF").is_some() {
        return;
    }
    let dir = std::env::temp_dir().join(format!("heat3d-session-heat-{}", auth::token()));
    std::fs::create_dir_all(&dir).unwrap();
    // Its heat tiles beside it, not among the user's own.
    std::env::set_var("HEAT3D_TILE_CACHE", dir.join("tiles"));
    std::env::set_var("HEAT3D_BRICK_CACHE", dir.join("bricks"));
    let core = Arc::new(Core::new());
    let own = dir.join("c1.parquet");
    std::fs::copy(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../vectors/build/c1.parquet"), &own).unwrap();
    let ask = |x: &str| v1::HeatTileQuery { files: vec![v1::FileRef { source: Some(v1::file_ref::Source::Path(own.to_string_lossy().into())), member: String::new() }], x: x.into(), y: "y".into(), share: true, ..Default::default() };
    // Built beside the asking: the key comes with the finished heat.
    let shared = |x: &str| loop {
        match unframe(&core.handle(&asking(Body::HeatTileQuery(ask(x))))).unwrap().0.body {
            Some(Body::HeatPyramid(p)) if !p.complete && p.error.is_empty() => std::thread::sleep(std::time::Duration::from_millis(20)),
            Some(Body::HeatPyramid(p)) if !p.key.is_empty() => break p.key,
            other => panic!("{other:?}"),
        }
    };
    let (first, second) = (shared("x"), shared("z"));
    assert_ne!(first, second);

    let mut cfg = ServeConfig::new("127.0.0.1:0".parse().unwrap(), dir.join("state"));
    cfg.tls = TlsMode::Off;
    cfg.host_token = Some(HOST.into());
    cfg.session.cost = Cost::TEST;
    cfg.mount.push(("/v1".into(), heat3d_server::data_router(core.clone(), Some(auth::token()), false)));
    let running = start(cfg).await.unwrap();
    let addr = running.addr;
    let welcome = |b| match b {
        server_msg::Body::Welcome(w) => Some(w),
        _ => None,
    };
    let mut host = open(addr, "host", true).await;
    hear(&mut host, "the host's welcome", welcome).await;
    let mut guest = open(addr, "guest", false).await;
    let waits = hear(&mut host, "somebody waiting", |b| match b {
        server_msg::Body::WaitingList(l) => l.waiting.first().map(|w| w.id),
        _ => None,
    })
    .await;
    say(&mut host, 5, client_msg::Body::Admin(AdminAction { kind: AdminKind::Admit as i32, target: waits, role: Role::Viewer as i32, ..Default::default() })).await;
    let mine = format!("Authorization: Bearer {}\r\n", hear(&mut guest, "the guest's welcome", welcome).await.resume);
    // What a member is told of a heat: 'heat', or the refusal's words. A header of its own changes nothing.
    let told = |key: String| {
        let head = format!("{mine}x-heat3d-shown: {key}\r\n");
        async move {
            let mut out = Vec::new();
            for q in [Body::HeatTileQuery(v1::HeatTileQuery { key: key.clone(), ..Default::default() }), Body::ReadHeatTiles(v1::ReadHeatTiles { key, tiles: vec![0], budget_bytes: 0 })] {
                let (code, got) = http(addr, "POST", "/v1", &head, &asking(q)).await;
                assert_eq!(code, 200);
                out.push(match unframe(&got).unwrap().0.body {
                    Some(Body::HeatPyramid(_) | Body::HeatTiles(_)) => "heat".to_string(),
                    Some(Body::Error(e)) => e.message,
                    other => panic!("{other:?}"),
                });
            }
            out
        }
    };
    let heat = ["heat", "heat"];
    // The host says which heat it shows, and the server took it.
    let mut rid = 10;
    let mut show = async |json: String, unset: Vec<String>| {
        rid += 1;
        let op = proto::Op { kind: proto::OpKind::Meta as i32, json, unset, ..Default::default() };
        say(&mut host, rid, client_msg::Body::Batch(proto::Batch { doc: "heattiles".into(), id: format!("b{rid}"), ops: vec![op], at: 0.0 })).await;
        let code = hear(&mut host, "the change", |b| match b {
            server_msg::Body::Ack(a) if a.rid == rid => Some(a.code),
            _ => None,
        })
        .await;
        assert_eq!(code, proto::Err::Ok as i32);
    };

    let never = told("no-such-heat".into()).await;
    assert_ne!(never, heat);
    // Built and marked for sharing, but not shown yet.
    assert_eq!(told(first.clone()).await, never);
    show(format!(r#"{{"key":"{first}"}}"#), vec![]).await;
    assert_eq!(told(first.clone()).await, heat);
    assert_eq!(told(second.clone()).await, never);
    show(format!(r#"{{"key":"{second}"}}"#), vec![]).await;
    assert_eq!(told(second.clone()).await, heat);
    // The host stops: neither, and the same words as for one that never was.
    show("{}".into(), vec!["key".into()]).await;
    assert_eq!(told(first.clone()).await, never);
    assert_eq!(told(second.clone()).await, never);
    running.stop().await;
    let _ = std::fs::remove_dir_all(&dir);
}

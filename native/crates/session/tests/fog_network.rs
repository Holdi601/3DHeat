//! Fog of war over a real connection, as a member far away has it: the
//! server on loopback, each member behind a link with delay, jitter and
//! lost packets sent again. Every byte a member receives is kept; the hidden
//! side's units, briefing and the mission maker's zones never appear in it,
//! and each member ends with the state their side sees.

use futures_util::{SinkExt, StreamExt};
use heat3d_session::auth::{self, Cost};
use heat3d_session::proto::{client_msg, server_msg, Batch, ClientMsg, Hello, Op, OpKind, SeatSet, ServerMsg};
use heat3d_session::server::{start, Running, ServeConfig};
use heat3d_session::tls::TlsMode;
use prost::Message as _;
use std::net::SocketAddr;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio::time::Instant;
use tokio_tungstenite::tungstenite::Message;

const PW: &str = "correct horse battery";

async fn server() -> Running {
    let dir = std::env::temp_dir().join(format!("heat3d-fog-{}", auth::token()));
    let mut cfg = ServeConfig::new("127.0.0.1:0".parse().unwrap(), dir);
    cfg.tls = TlsMode::Off;
    cfg.host_token = Some("ab".repeat(32));
    cfg.password = Some(PW.into());
    cfg.session.cost = Cost::TEST;
    cfg.session.waiting_room = false;
    cfg.session.max_per_addr = 64;
    start(cfg).await.expect("server")
}

/// A small seeded random source.
struct Rng(u32);
impl Rng {
    fn next(&mut self) -> f64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 17;
        self.0 ^= self.0 << 5;
        self.0 as f64 / 4294967296.0
    }
}

/// One direction of an impaired link: each chunk waits `delay` +/- `jitter` ms, a lost one an
/// extra retransmission timeout, and never overtakes the one before it (TCP's order).
async fn pipe(mut from: tokio::net::tcp::OwnedReadHalf, mut to: tokio::net::tcp::OwnedWriteHalf, seed: u32, delay: f64, jitter: f64, loss: f64) {
    let (tx, mut rx) = mpsc::unbounded_channel::<(Instant, Vec<u8>)>();
    let writer = tokio::spawn(async move {
        while let Some((at, bytes)) = rx.recv().await {
            tokio::time::sleep_until(at).await;
            if to.write_all(&bytes).await.is_err() {
                break;
            }
        }
    });
    let mut rng = Rng(seed);
    let mut last = Instant::now();
    let mut buf = vec![0u8; 16 * 1024];
    loop {
        let n = match from.read(&mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        let mut ms = delay + (rng.next() * 2.0 - 1.0) * jitter;
        if rng.next() < loss {
            ms += 220.0;
        }
        let at = (Instant::now() + Duration::from_millis(ms.max(0.0) as u64)).max(last);
        last = at;
        if tx.send((at, buf[..n].to_vec())).is_err() {
            break;
        }
    }
    drop(tx);
    let _ = writer.await;
}

/// A proxy to `target` with that link both ways; its address.
async fn impaired(target: SocketAddr, seed: u32) -> SocketAddr {
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    tokio::spawn(async move {
        let mut k = 0;
        while let Ok((c, _)) = l.accept().await {
            let Ok(s) = TcpStream::connect(target).await else { continue };
            let (cr, cw) = c.into_split();
            let (sr, sw) = s.into_split();
            k += 2;
            tokio::spawn(pipe(cr, sw, seed + k, 120.0, 40.0, 0.03));
            tokio::spawn(pipe(sr, cw, seed + k + 1, 120.0, 40.0, 0.03));
        }
    });
    addr
}

type Ws = tokio_tungstenite::WebSocketStream<TcpStream>;

async fn open(addr: SocketAddr) -> Ws {
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;
    let req = format!("ws://{addr}/ws").into_client_request().unwrap();
    let tcp = TcpStream::connect(addr).await.unwrap();
    tokio_tungstenite::client_async(req, tcp).await.unwrap().0
}

async fn send(ws: &mut Ws, rid: u32, body: client_msg::Body) {
    ws.send(Message::Binary(ClientMsg { rid, body: Some(body) }.encode_to_vec().into())).await.unwrap();
}

/// Everything a connection receives, kept: the raw bytes and the messages.
struct Inbox {
    bytes: Vec<u8>,
    msgs: Vec<server_msg::Body>,
}

/// Reads until `until` holds or the time is up.
async fn read_until(ws: &mut Ws, inbox: &mut Inbox, secs: u64, until: impl Fn(&Inbox) -> bool) {
    let end = Instant::now() + Duration::from_secs(secs);
    while !until(inbox) {
        let left = end.saturating_duration_since(Instant::now());
        if left.is_zero() {
            break;
        }
        match tokio::time::timeout(left, ws.next()).await {
            Ok(Some(Ok(Message::Binary(b)))) => {
                inbox.bytes.extend_from_slice(&b);
                if let Some(m) = ServerMsg::decode(b.as_ref()).ok().and_then(|m| m.body) {
                    inbox.msgs.push(m);
                }
            }
            Ok(Some(Ok(_))) => {}
            _ => break,
        }
    }
}

fn has(bytes: &[u8], what: &str) -> bool {
    bytes.windows(what.len()).any(|w| w == what.as_bytes())
}

fn op(kind: OpKind, coll: &str, id: &str, json: &str) -> Op {
    Op { kind: kind as i32, coll: coll.into(), id: id.into(), json: json.into(), ..Default::default() }
}

/// The member's state of the tactics document: the last snapshot with the numbered batches after it applied.
fn state(inbox: &Inbox) -> serde_json::Value {
    let mut doc = serde_json::json!({ "meta": {}, "colls": {} });
    for m in &inbox.msgs {
        match m {
            server_msg::Body::Snapshot(s) => {
                if let Some(d) = s.docs.iter().find(|d| d.doc == "tactics") {
                    doc = serde_json::from_str(&d.json).unwrap();
                }
            }
            server_msg::Body::Op(s) => {
                let Some(b) = &s.batch else { continue };
                if b.doc != "tactics" {
                    continue;
                }
                for o in &b.ops {
                    let v: serde_json::Value = serde_json::from_str(if o.json.is_empty() { "{}" } else { &o.json }).unwrap();
                    match OpKind::try_from(o.kind).unwrap() {
                        OpKind::Meta => {
                            for (k, x) in v.as_object().unwrap() {
                                doc["meta"][k] = x.clone();
                            }
                        }
                        OpKind::Add => {
                            let mut v = v;
                            v["id"] = o.id.clone().into();
                            let coll = doc["colls"][&o.coll].as_array().cloned().unwrap_or_default();
                            let mut coll: Vec<_> = coll.into_iter().filter(|e| e["id"] != o.id.as_str()).collect();
                            coll.push(v);
                            doc["colls"][&o.coll] = coll.into();
                        }
                        OpKind::Set => {
                            if let Some(xs) = doc["colls"][&o.coll].as_array_mut() {
                                for e in xs.iter_mut().filter(|e| e["id"] == o.id.as_str()) {
                                    for (k, x) in v.as_object().unwrap() {
                                        e[k] = x.clone();
                                    }
                                }
                            }
                        }
                        OpKind::Del => {
                            if let Some(xs) = doc["colls"][&o.coll].as_array_mut() {
                                xs.retain(|e| e["id"] != o.id.as_str());
                            }
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    doc
}

fn labels(doc: &serde_json::Value) -> Vec<String> {
    let mut v: Vec<String> = doc["colls"]["figures"].as_array().map(|xs| xs.iter().filter_map(|e| e["label"].as_str().map(str::to_string)).collect()).unwrap_or_default();
    v.sort();
    v
}

fn last_seq(inbox: &Inbox) -> u64 {
    inbox
        .msgs
        .iter()
        .filter_map(|m| match m {
            server_msg::Body::Op(s) => Some(s.seq),
            server_msg::Body::Snapshot(s) => Some(s.seq),
            _ => None,
        })
        .max()
        .unwrap_or(0)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn members_far_away_get_only_their_side() {
    let r = server().await;
    // The host on this PC; two members over impaired links.
    let mut host = open(r.addr).await;
    send(&mut host, 1, client_msg::Body::Hello(Hello { proto: 1, name: "host".into(), host_token: "ab".repeat(32), client_key: auth::token(), ..Default::default() })).await;
    let mut hin = Inbox { bytes: vec![], msgs: vec![] };
    read_until(&mut host, &mut hin, 5, |i| i.msgs.iter().any(|m| matches!(m, server_msg::Body::Welcome(_)))).await;
    send(&mut host, 2, client_msg::Body::Seat(SeatSet { side: String::new(), maker: true })).await;

    let mut members = Vec::new();
    for (k, side) in [(1u32, "blue"), (2, "red")] {
        let via = impaired(r.addr, 100 * k).await;
        let mut ws = open(via).await;
        send(&mut ws, 1, client_msg::Body::Hello(Hello { proto: 1, name: format!("m{side}"), password: PW.into(), client_key: auth::token(), ..Default::default() })).await;
        let mut inbox = Inbox { bytes: vec![], msgs: vec![] };
        read_until(&mut ws, &mut inbox, 10, |i| i.msgs.iter().any(|m| matches!(m, server_msg::Body::Welcome(_)))).await;
        assert!(inbox.msgs.iter().any(|m| matches!(m, server_msg::Body::Welcome(_))), "{side} joined");
        send(&mut ws, 2, client_msg::Body::Seat(SeatSet { side: side.into(), maker: false })).await;
        members.push((side, ws, inbox));
    }
    tokio::time::sleep(Duration::from_millis(600)).await;

    // The host opens a mission: dozens of units a side, in batches as the viewer sends them.
    let mut ops = vec![op(
        OpKind::Meta,
        "",
        "",
        r#"{"fog":{"on":true},"mission":{"briefings":[{"side":"blue","text":"Blue-orders","vis":["blue"]},{"side":"red","text":"Red-orders","vis":["red"]}]}}"#,
    )];
    for i in 0..60 {
        ops.push(op(OpKind::Add, "figures", &format!("b{i}"), &format!(r#"{{"label":"BlueUnit{i:02}","vis":["blue"]}}"#)));
        ops.push(op(OpKind::Add, "figures", &format!("r{i}"), &format!(r#"{{"label":"RedUnit{i:02}","vis":["red"]}}"#)));
    }
    ops.push(op(OpKind::Add, "areas", "z", r#"{"label":"MakerZone","vis":[]}"#));
    ops.push(op(OpKind::Add, "figures", "af", r#"{"label":"Airfield"}"#));
    for (n, chunk) in ops.chunks(50).enumerate() {
        send(&mut host, 10 + n as u32, client_msg::Body::Batch(Batch { doc: "tactics".into(), id: format!("open{n}"), ops: chunk.to_vec(), at: 1.0 })).await;
    }
    // Moves while the mission is under fog, red's and blue's, and a red unit handed to blue.
    for i in 0..20 {
        let id = if i % 2 == 0 { format!("r{i}") } else { format!("b{i}") };
        send(&mut host, 100 + i, client_msg::Body::Batch(Batch { doc: "tactics".into(), id: format!("mv{i}"), ops: vec![op(OpKind::Set, "figures", &id, &format!(r#"{{"x":{i}}}"#))], at: 1.0 })).await;
    }
    send(&mut host, 200, client_msg::Body::Batch(Batch { doc: "tactics".into(), id: "give".into(), ops: vec![op(OpKind::Set, "figures", "r59", r#"{"vis":["red","blue"]}"#)], at: 1.0 })).await;
    read_until(&mut host, &mut hin, 10, |i| last_seq(i) >= 24).await;
    let final_seq = last_seq(&hin);
    assert!(final_seq >= 24, "the host saw its batches numbered ({final_seq})");

    for (side, ws, inbox) in members.iter_mut() {
        read_until(ws, inbox, 20, |i| last_seq(i) >= final_seq).await;
        assert!(last_seq(inbox) >= final_seq, "{side} caught up ({} < {final_seq})", last_seq(inbox));
        // The last batch handed a unit over: the state follows the batch's number.
        read_until(ws, inbox, 10, |i| i.msgs.iter().any(|m| matches!(m, server_msg::Body::Snapshot(x) if x.seq >= final_seq))).await;
        let other = if *side == "blue" { "Red" } else { "Blue" };
        for i in 0..59 {
            let x = format!("{other}Unit{i:02}");
            assert!(!has(&inbox.bytes, &x), "{side} was sent {x}");
        }
        assert!(!has(&inbox.bytes, &format!("{other}-orders")), "{side} was sent the other briefing");
        assert!(!has(&inbox.bytes, "MakerZone"), "{side} was sent the mission maker's zone");
        let doc = state(inbox);
        let mine = labels(&doc);
        let own = if *side == "blue" { "Blue" } else { "Red" };
        let mut want: Vec<String> = (0..60).map(|i| format!("{own}Unit{i:02}")).collect();
        want.push("Airfield".into());
        if *side == "blue" {
            want.push("RedUnit59".into());
        }
        want.sort();
        let extra: Vec<_> = mine.iter().filter(|x| !want.contains(x)).collect();
        let missing: Vec<_> = want.iter().filter(|x| !mine.contains(x)).collect();
        assert!(extra.is_empty() && missing.is_empty(), "{side} ends with its side's view: extra {extra:?}, missing {missing:?}");
    }
    r.stop().await;
}

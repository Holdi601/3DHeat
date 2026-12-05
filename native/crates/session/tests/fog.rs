//! Fog of war on the shared documents (`fog.rs`): every member gets a mission
//! as the side they play sees it; nothing hidden from that side reaches them,
//! checked on the bytes that would go over the wire.

use heat3d_session::auth::{self, Cost};
use heat3d_session::proto::{
    self, client_msg, server_msg, AdminAction, AdminKind, Batch, ClientMsg, Hello, Op, OpKind,
    Role, SeatSet,
};
use heat3d_session::session::{Config, ConnId, MemberId, Out, Session};
use prost::Message;
use std::net::IpAddr;

const PW: &str = "correct horse battery";

struct World {
    s: Session,
    now: i64,
    next: ConnId,
}

fn ip(n: u8) -> IpAddr {
    format!("192.168.1.{n}").parse().unwrap()
}

impl World {
    fn new() -> Self {
        let cfg = Config {
            waiting_room: false,
            cost: Cost::TEST,
            max_per_addr: 64,
            max_clients: 64,
            ..Config::default()
        };
        let mut s = Session::new(cfg, "h".repeat(64));
        s.set_password_hash(Some(auth::hash_password(PW, Cost::TEST)));
        World {
            s,
            now: 1_000_000,
            next: 1,
        }
    }

    fn conn(&mut self, addr: u8) -> ConnId {
        let c = self.next;
        self.next += 1;
        self.s.connect(c, ip(addr), self.now).unwrap();
        c
    }

    fn host(&mut self) -> ConnId {
        let c = self.conn(1);
        let h = Hello {
            proto: 1,
            name: "Host".into(),
            host_token: "h".repeat(64),
            client_key: "key-host".into(),
            ..Default::default()
        };
        self.s.hello_checked(c, &h, self.now);
        c
    }

    /// A member, raised to `role` by the host.
    fn member(&mut self, host: ConnId, name: &str, role: Role, addr: u8) -> (ConnId, MemberId) {
        let c = self.conn(addr);
        let h = Hello {
            proto: 1,
            name: name.into(),
            password: PW.into(),
            client_key: format!("key-{name}"),
            ..Default::default()
        };
        self.s.hello_checked(c, &h, self.now);
        let id = self.s.member_of(c).expect("joined");
        if role != Role::Viewer {
            self.send(
                host,
                client_msg::Body::Admin(AdminAction {
                    kind: AdminKind::SetRole as i32,
                    target: id,
                    role: role as i32,
                    ..Default::default()
                }),
            );
        }
        (c, id)
    }

    fn send(&mut self, conn: ConnId, body: client_msg::Body) -> Vec<Out> {
        self.now += 1;
        self.s.message(
            conn,
            ClientMsg {
                rid: 7,
                body: Some(body),
            },
            100,
            self.now,
        )
    }

    fn seat(&mut self, conn: ConnId, side: &str, maker: bool) -> Vec<Out> {
        self.send(
            conn,
            client_msg::Body::Seat(SeatSet {
                side: side.into(),
                maker,
            }),
        )
    }

    fn batch(&mut self, conn: ConnId, doc: &str, id: &str, ops: Vec<Op>) -> Vec<Out> {
        self.send(
            conn,
            client_msg::Body::Batch(Batch {
                doc: doc.into(),
                id: id.into(),
                ops,
                at: 1.0,
            }),
        )
    }
}

fn op(kind: OpKind, coll: &str, id: &str, json: &str) -> Op {
    Op {
        kind: kind as i32,
        coll: coll.into(),
        id: id.into(),
        json: json.into(),
        ..Default::default()
    }
}

fn meta(json: &str) -> Op {
    op(OpKind::Meta, "", "", json)
}

/// What a connection is sent, as the bytes that go over the wire, and as messages.
fn wire(outs: &[Out], conn: ConnId, s: &Session) -> (Vec<u8>, Vec<server_msg::Body>) {
    let mut bytes = Vec::new();
    let mut bodies = Vec::new();
    for o in outs {
        if let Out::Send(t, m) = o {
            if s.resolve(t).contains(&conn) {
                bytes.extend(m.encode_to_vec());
                bodies.extend(m.body.clone());
            }
        }
    }
    (bytes, bodies)
}

fn has(bytes: &[u8], what: &str) -> bool {
    bytes.windows(what.len()).any(|w| w == what.as_bytes())
}

fn ack(outs: &[Out], conn: ConnId, s: &Session) -> Option<proto::Err> {
    wire(outs, conn, s).1.into_iter().find_map(|b| match b {
        server_msg::Body::Ack(a) => proto::Err::try_from(a.code).ok(),
        _ => None,
    })
}

fn snapshot_json(outs: &[Out], conn: ConnId, s: &Session, doc: &str) -> Option<String> {
    wire(outs, conn, s).1.into_iter().find_map(|b| match b {
        server_msg::Body::Snapshot(x) => x.docs.into_iter().find(|d| d.doc == doc).map(|d| d.json),
        _ => None,
    })
}

/// A mission with a blue flight, a red SAM, a trigger zone only the mission maker sees, an airfield
/// everyone sees and a briefing per side.
fn mission_ops() -> Vec<Op> {
    vec![
        meta(
            r#"{"fog":{"on":true},"title":"Op","mission":{"groups":[{"name":"Viper","vis":["blue"]},{"name":"SAM-Battery","vis":["red"]}],"briefings":[{"side":"blue","text":"Blue-orders","vis":["blue"]},{"side":"red","text":"Red-orders","vis":["red"]}]}}"#,
        ),
        op(
            OpKind::Add,
            "figures",
            "fblue",
            r#"{"label":"Viper-1","vis":["blue"]}"#,
        ),
        op(
            OpKind::Add,
            "figures",
            "fred",
            r#"{"label":"SA6-launcher","vis":["red"]}"#,
        ),
        op(
            OpKind::Add,
            "areas",
            "zone",
            r#"{"label":"Trigger-zone","vis":[]}"#,
        ),
        op(OpKind::Add, "figures", "field", r#"{"label":"Airfield"}"#),
    ]
}

const RED_SECRETS: [&str; 5] = [
    "fred",
    "SA6-launcher",
    "SAM-Battery",
    "Red-orders",
    "Trigger-zone",
];
const BLUE_SECRETS: [&str; 4] = ["fblue", "Viper-1", "Blue-orders", "Trigger-zone"];

#[test]
fn each_side_gets_only_what_it_may_see() {
    let mut w = World::new();
    let host = w.host();
    let (blue, _) = w.member(host, "blue", Role::Elevated, 2);
    let (red, _) = w.member(host, "red", Role::Elevated, 3);
    let (none, _) = w.member(host, "none", Role::Elevated, 4);
    w.seat(host, "", true);
    w.seat(blue, "blue", false);
    w.seat(red, "red", false);
    let outs = w.batch(host, "tactics", "b1", mission_ops());
    // Fog turned on in this batch: the number with nothing in it, then the state as each side sees it.
    let (bb, _) = wire(&outs, blue, &w.s);
    for x in RED_SECRETS {
        assert!(!has(&bb, x), "blue was sent {x}");
    }
    assert!(has(&bb, "Viper-1") && has(&bb, "Airfield") && has(&bb, "Blue-orders"));
    let (rb, _) = wire(&outs, red, &w.s);
    for x in BLUE_SECRETS {
        assert!(!has(&rb, x), "red was sent {x}");
    }
    assert!(has(&rb, "SA6-launcher"));
    let (nb, _) = wire(&outs, none, &w.s);
    for x in RED_SECRETS.iter().chain(BLUE_SECRETS.iter()) {
        assert!(!has(&nb, x), "a member without a side was sent {x}");
    }
    assert!(has(&nb, "Airfield"));
    // The host in the mission maker view sees everything.
    let (hb, _) = wire(&outs, host, &w.s);
    assert!(has(&hb, "SA6-launcher") && has(&hb, "Viper-1") && has(&hb, "Trigger-zone"));
    // The owner was set by the server: the host's key.
    let saved = w.s.docs_json();
    assert!(saved.contains(r#""owner":"u:key-host""#), "{saved}");

    // A later change to a red unit: blue gets the number only, red the change.
    let outs = w.batch(
        host,
        "tactics",
        "b2",
        vec![op(
            OpKind::Set,
            "figures",
            "fred",
            r#"{"label":"SA6-moved","x":5}"#,
        )],
    );
    let (bb, bodies) = wire(&outs, blue, &w.s);
    assert!(!has(&bb, "SA6-moved") && !has(&bb, "fred"));
    let seq_blue = bodies.iter().find_map(|b| match b {
        server_msg::Body::Op(s) => Some((s.seq, s.batch.as_ref().unwrap().ops.len())),
        _ => None,
    });
    let (rb, bodies) = wire(&outs, red, &w.s);
    assert!(has(&rb, "SA6-moved"));
    let seq_red = bodies.iter().find_map(|b| match b {
        server_msg::Body::Op(s) => Some((s.seq, s.batch.as_ref().unwrap().ops.len())),
        _ => None,
    });
    assert_eq!(
        seq_blue.map(|x| x.0),
        seq_red.map(|x| x.0),
        "the same number for both"
    );
    assert_eq!(seq_blue.map(|x| x.1), Some(0));
    assert_eq!(seq_red.map(|x| x.1), Some(1));

    // A unit given to the other side: blue loses it, red gains it, by a new state each.
    let outs = w.batch(
        host,
        "tactics",
        "b3",
        vec![op(OpKind::Set, "figures", "fblue", r#"{"vis":["red"]}"#)],
    );
    let blue_doc = snapshot_json(&outs, blue, &w.s, "tactics").expect("blue gets the state again");
    assert!(!blue_doc.contains("fblue"));
    let red_doc = snapshot_json(&outs, red, &w.s, "tactics").expect("red too");
    assert!(red_doc.contains("Viper-1") && red_doc.contains("SA6-moved"));
    let (bb, _) = wire(&outs, blue, &w.s);
    assert!(!has(&bb, "SA6"));
}

#[test]
fn a_member_under_fog_changes_nothing_hidden_from_them() {
    let mut w = World::new();
    let host = w.host();
    let (blue, _) = w.member(host, "blue", Role::Elevated, 2);
    w.seat(host, "", true);
    w.seat(blue, "blue", false);
    w.batch(host, "tactics", "b1", mission_ops());
    let outs = w.batch(
        blue,
        "tactics",
        "x1",
        vec![op(
            OpKind::Set,
            "figures",
            "fred",
            r#"{"label":"found you"}"#,
        )],
    );
    assert_eq!(ack(&outs, blue, &w.s), Some(proto::Err::Forbidden));
    let outs = w.batch(
        blue,
        "tactics",
        "x2",
        vec![op(OpKind::Del, "figures", "fred", "")],
    );
    assert_eq!(ack(&outs, blue, &w.s), Some(proto::Err::Forbidden));
    let outs = w.batch(
        blue,
        "tactics",
        "x3",
        vec![op(OpKind::Add, "figures", "fred", "{}")],
    );
    assert_eq!(ack(&outs, blue, &w.s), Some(proto::Err::Forbidden));
    // The mission field holds red's groups: blue would overwrite them.
    let outs = w.batch(
        blue,
        "tactics",
        "x4",
        vec![meta(r#"{"mission":{"groups":[]}}"#)],
    );
    assert_eq!(ack(&outs, blue, &w.s), Some(proto::Err::Forbidden));
    // Not the fog settings either (only the host or whoever opened the mission).
    let outs = w.batch(
        blue,
        "tactics",
        "x5",
        vec![meta(r#"{"fog":{"on":true,"reveal":true}}"#)],
    );
    assert_eq!(ack(&outs, blue, &w.s), Some(proto::Err::Forbidden));
    // What blue sees: theirs to change.
    let outs = w.batch(
        blue,
        "tactics",
        "x6",
        vec![
            op(OpKind::Set, "figures", "fblue", r#"{"label":"Viper-2"}"#),
            meta(r#"{"title":"Blue plan"}"#),
        ],
    );
    assert_eq!(ack(&outs, blue, &w.s), Some(proto::Err::Ok));
    assert!(
        w.s.docs_json().contains("SA6-launcher"),
        "red's unit untouched"
    );
}

#[test]
fn seats_owner_lock_and_reveal() {
    let mut w = World::new();
    let host = w.host();
    let (opener, _) = w.member(host, "opener", Role::Elevated, 2);
    let (blue, blue_id) = w.member(host, "blue", Role::Elevated, 3);
    // No fog anywhere: no mission maker view for a member.
    assert_eq!(
        ack(&w.seat(blue, "blue", true), blue, &w.s),
        Some(proto::Err::Forbidden)
    );
    assert_eq!(
        ack(&w.seat(blue, "blue", false), blue, &w.s),
        Some(proto::Err::Ok)
    );
    assert_eq!(
        ack(&w.seat(blue, "bad side!", false), blue, &w.s),
        Some(proto::Err::Invalid)
    );
    // A member opens a mission: they own its fog, and may see it whole.
    let outs = w.batch(opener, "tactics", "o1", mission_ops());
    assert_eq!(ack(&outs, opener, &w.s), Some(proto::Err::Ok));
    assert!(w.s.docs_json().contains(r#""owner":"u:key-opener""#));
    let outs = w.seat(opener, "blue", true);
    assert_eq!(ack(&outs, opener, &w.s), Some(proto::Err::Ok));
    let roster = wire(&outs, blue, &w.s).1.into_iter().find_map(|b| match b {
        server_msg::Body::Roster(r) => Some(r),
        _ => None,
    });
    let me = roster
        .unwrap()
        .members
        .into_iter()
        .find(|m| m.name == "opener")
        .unwrap();
    assert!(me.maker && me.fog_owner && me.side == "blue");
    // Another member may not.
    assert_eq!(
        ack(&w.seat(blue, "blue", true), blue, &w.s),
        Some(proto::Err::Forbidden)
    );
    // The owner's later settings keep the owner, whatever they say.
    w.batch(
        opener,
        "tactics",
        "o2",
        vec![meta(
            r#"{"fog":{"on":true,"locked":true,"owner":"key-blue"}}"#,
        )],
    );
    assert!(w.s.docs_json().contains(r#""owner":"u:key-opener""#));
    // Sides locked: blue keeps theirs; the host may still change its own.
    assert_eq!(
        ack(&w.seat(blue, "red", false), blue, &w.s),
        Some(proto::Err::Forbidden)
    );
    assert_eq!(
        ack(&w.seat(host, "red", false), host, &w.s),
        Some(proto::Err::Ok)
    );
    // After the round: everything shown, the debrief.
    let outs = w.batch(
        host,
        "tactics",
        "h1",
        vec![meta(r#"{"fog":{"on":true,"locked":true,"reveal":true}}"#)],
    );
    let doc = snapshot_json(&outs, blue, &w.s, "tactics").expect("the whole state");
    assert!(doc.contains("SA6-launcher") && doc.contains("Trigger-zone"));
    // A seat change sends the state again, as seen now.
    w.batch(host, "tactics", "h2", vec![meta(r#"{"fog":{"on":true}}"#)]);
    let outs = w.seat(blue, "red", false);
    let doc = snapshot_json(&outs, blue, &w.s, "tactics").expect("the state as red sees it");
    assert!(doc.contains("SA6-launcher") && !doc.contains("Viper-1"));
    let _ = blue_id;
}

#[test]
fn joining_resuming_and_loading_under_fog() {
    let mut w = World::new();
    let host = w.host();
    w.seat(host, "", true);
    w.batch(host, "tactics", "b1", mission_ops());
    // A late member without a side: only what everyone sees.
    let c = w.conn(5);
    let h = Hello {
        proto: 1,
        name: "late".into(),
        password: PW.into(),
        client_key: "key-late".into(),
        ..Default::default()
    };
    let outs = w.s.hello_checked(c, &h, w.now);
    let (bytes, bodies) = wire(&outs, c, &w.s);
    for x in RED_SECRETS.iter().chain(BLUE_SECRETS.iter()) {
        assert!(!has(&bytes, x), "a late member was sent {x}");
    }
    let resume = bodies
        .iter()
        .find_map(|b| match b {
            server_msg::Body::Welcome(x) => Some(x.resume.clone()),
            _ => None,
        })
        .unwrap();
    w.seat(c, "blue", false);
    // Back after a drop, asking for what came since: the state instead, as blue sees it.
    w.s.disconnect(c, w.now);
    w.batch(
        host,
        "tactics",
        "b2",
        vec![op(OpKind::Set, "figures", "fred", r#"{"label":"SA6-new"}"#)],
    );
    let c2 = w.conn(5);
    let outs = w.s.hello_checked(
        c2,
        &Hello {
            proto: 1,
            resume,
            client_key: "key-late".into(),
            since_seq: 1,
            ..Default::default()
        },
        w.now,
    );
    let (bytes, bodies) = wire(&outs, c2, &w.s);
    assert!(bodies
        .iter()
        .any(|b| matches!(b, server_msg::Body::Welcome(x) if !x.catch_up)));
    assert!(has(&bytes, "Viper-1"));
    for x in RED_SECRETS.iter().chain(["SA6-new"].iter()) {
        assert!(!has(&bytes, x), "a resumed member was sent {x}");
    }
    // A session file opened by the host: everyone gets it as their side sees it.
    let saved = w.s.docs_json();
    assert!(
        saved.contains("SA6-new"),
        "the saved session keeps everything"
    );
    let outs = w.s.load_docs(&saved).unwrap();
    let (bytes, _) = wire(&outs, c2, &w.s);
    assert!(has(&bytes, "Viper-1") && !has(&bytes, "SA6-new"));
    let (bytes, _) = wire(&outs, host, &w.s);
    assert!(has(&bytes, "SA6-new"));
}

#[test]
fn without_fog_nothing_changes() {
    let mut w = World::new();
    let host = w.host();
    let (m, _) = w.member(host, "m", Role::Elevated, 2);
    w.seat(m, "blue", false);
    let outs = w.batch(
        host,
        "tactics",
        "b1",
        vec![op(
            OpKind::Add,
            "figures",
            "fred",
            r#"{"label":"SA6","vis":["red"]}"#,
        )],
    );
    // Fog off: `vis` alone hides nothing (the plan shows all until a mission is opened under fog).
    let (bytes, _) = wire(&outs, m, &w.s);
    assert!(has(&bytes, "SA6"));
}

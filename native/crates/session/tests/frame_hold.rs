//! Members on an older 3DHeat and a game it draws in mirror image: while the
//! host's room names such a game, the shared places and data are held back
//! between them and the others, checked on the bytes that would go over the
//! wire; everything else, and every other game, goes on as before.

use heat3d_session::auth::{self, Cost};
use heat3d_session::proto::{
    self, client_msg, server_msg, Batch, ClientMsg, Dataset, Hello, LookHere, Op, OpKind, Pose, Presence, Role, Vec3, ViewKind, ViewSync,
};
use heat3d_session::session::{Config, ConnId, MemberId, Out, Session, FRAME_MARK};
use prost::Message;

const PW: &str = "correct horse battery";

struct World {
    s: Session,
    now: i64,
    next: ConnId,
    n: u32,
}

impl World {
    fn new() -> Self {
        let cfg = Config { waiting_room: false, cost: Cost::TEST, max_per_addr: 64, max_clients: 64, ..Config::default() };
        let mut s = Session::new(cfg, "h".repeat(64));
        s.set_password_hash(Some(auth::hash_password(PW, Cost::TEST)));
        World { s, now: 1_000_000, next: 1, n: 0 }
    }

    fn join(&mut self, name: &str, frame: &str, host: bool, resume: Option<(String, u64)>) -> (ConnId, Vec<Out>) {
        let c = self.next;
        self.next += 1;
        self.s.connect(c, format!("192.168.1.{c}").parse().unwrap(), self.now).unwrap();
        let (resume, since_seq) = resume.unwrap_or_default();
        let h = Hello {
            proto: 1,
            name: name.into(),
            password: if host || !resume.is_empty() { String::new() } else { PW.into() },
            host_token: if host { "h".repeat(64) } else { String::new() },
            client_key: format!("key-{name}"),
            resume,
            since_seq,
            frame: frame.into(),
            ..Default::default()
        };
        let out = self.s.hello_checked(c, &h, self.now);
        (c, out)
    }

    fn id(&self, c: ConnId) -> MemberId {
        self.s.member_of(c).expect("joined")
    }

    fn send(&mut self, conn: ConnId, body: client_msg::Body) -> Vec<Out> {
        self.now += 200;
        self.s.message(conn, ClientMsg { rid: 7, body: Some(body) }, 100, self.now)
    }

    fn batch(&mut self, conn: ConnId, doc: &str, ops: Vec<Op>) -> Vec<Out> {
        self.n += 1;
        let id = format!("b{}", self.n);
        self.send(conn, client_msg::Body::Batch(Batch { doc: doc.into(), id, ops, at: 1.0 }))
    }

    /// The host shows a game: `turned` as its room says it (blank: any other game).
    fn show(&mut self, host: ConnId, turned: &str) -> Vec<Out> {
        let op = if turned.is_empty() {
            Op { kind: OpKind::Meta as i32, json: r#"{"level":"lvx"}"#.into(), unset: vec!["turned".into()], ..Default::default() }
        } else {
            Op { kind: OpKind::Meta as i32, json: format!(r#"{{"level":"lvx","turned":"{turned}"}}"#), ..Default::default() }
        };
        self.batch(host, "host-room", vec![op])
    }

    fn raise(&mut self, host: ConnId, who: ConnId) {
        let target = self.id(who);
        self.send(host, client_msg::Body::Admin(proto::AdminAction { kind: proto::AdminKind::SetRole as i32, target, role: Role::Draw as i32, ..Default::default() }));
    }

    fn frame(&mut self) -> (Option<Vec<u8>>, Vec<Out>) {
        self.now += 100;
        let (f, out) = self.s.tick(self.now);
        (f.map(|m| m.encode_to_vec()), out)
    }
}

fn pin(id: &str) -> Op {
    Op { kind: OpKind::Add as i32, coll: "pins".into(), id: id.into(), json: format!(r#"{{"text":"{id}-text","at":{{"x":1,"y":0,"z":2}}}}"#), ..Default::default() }
}

fn wire(outs: &[Out], conn: ConnId, s: &Session) -> (Vec<u8>, Vec<server_msg::Body>) {
    let (mut bytes, mut bodies) = (Vec::new(), Vec::new());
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

fn code(outs: &[Out], conn: ConnId, s: &Session) -> Option<i32> {
    wire(outs, conn, s).1.into_iter().find_map(|b| match b {
        server_msg::Body::Ack(a) => Some(a.code),
        _ => None,
    })
}

fn pose() -> Pose {
    let v = |z| Some(Vec3 { x: 1.0, y: 2.0, z });
    Pose { position: v(3.0), forward: v(-1.0), fov: 60.0, aspect: 1.5, ..Default::default() }
}

fn presence() -> client_msg::Body {
    client_msg::Body::Presence(Presence { pose: Some(pose()), tab: "heat".into(), mode: "points".into(), ..Default::default() })
}

fn view() -> client_msg::Body {
    client_msg::Body::View(ViewSync { kind: ViewKind::ViewClock as i32, json: r#"{"k":"cam","u":"unit-followed"}"#.into(), to: vec![] })
}

fn data() -> client_msg::Body {
    client_msg::Body::Dataset(Dataset { name: "round-seven.3dheat".into(), hash: "ab".into(), ..Default::default() })
}

/// Host and guest, both in; the guest may draw.
fn two(host_frame: &str, guest_frame: &str) -> (World, ConnId, ConnId) {
    let mut w = World::new();
    let (h, _) = w.join("Host", host_frame, true, None);
    let (g, _) = w.join("Guest", guest_frame, false, None);
    w.raise(h, g);
    (w, h, g)
}

/// Everything two members share reaches the other: marks, views, looks, cameras, the data's name.
fn all_shared(w: &mut World, a: ConnId, b: ConnId, n: &str) {
    let out = w.batch(a, "marks", vec![pin(&format!("pin-{n}"))]);
    assert!(has(&wire(&out, b, &w.s).0, &format!("pin-{n}-text")));
    let out = w.batch(b, "marks", vec![pin(&format!("back-{n}"))]);
    assert!(has(&wire(&out, a, &w.s).0, &format!("back-{n}-text")));
    let out = w.send(a, view());
    assert!(has(&wire(&out, b, &w.s).0, "unit-followed"));
    let out = w.send(a, client_msg::Body::Look(LookHere { pose: Some(pose()), note: "over-here".into(), ..Default::default() }));
    assert!(has(&wire(&out, b, &w.s).0, "over-here"));
    for c in [a, b] {
        w.send(c, presence());
    }
    w.frame();
    assert!(w.s.presence_conns().contains(&a) && w.s.presence_conns().contains(&b));
}

#[test]
fn both_new_share_a_mirrored_game_whole() {
    let (mut w, h, g) = two(FRAME_MARK, FRAME_MARK);
    w.show(h, "r6");
    all_shared(&mut w, h, g, "one");
    let out = w.send(h, data());
    assert!(has(&wire(&out, g, &w.s).0, "round-seven"));
}

#[test]
fn an_older_member_gets_and_gives_nothing_of_a_mirrored_game_and_the_roster_says_who_it_is() {
    let (mut w, h, g) = two(FRAME_MARK, "");
    let (n, _) = w.join("New", FRAME_MARK, false, None);
    w.raise(h, n);
    w.send(g, presence());
    w.frame();
    let out = w.show(h, "r6");
    // What they had is taken away, and where they looked with it.
    assert!(wire(&out, g, &w.s).1.iter().any(|b| matches!(b, server_msg::Body::Snapshot(s) if s.docs.is_empty())));
    assert!(!has(&wire(&out, g, &w.s).0, "lvx"));
    let (f, _) = w.frame();
    assert!(f.is_some());
    assert_eq!(w.s.presence_conns(), vec![h, n]);
    // The two new ones go on.
    all_shared(&mut w, h, n, "two");
    // Nothing of the marks, the data, views, looks: only the batches' numbers.
    let out = w.batch(h, "marks", vec![pin("secret")]);
    let (bytes, bodies) = wire(&out, g, &w.s);
    assert!(!has(&bytes, "secret-text"));
    assert!(bodies.iter().any(|b| matches!(b, server_msg::Body::Op(s) if s.seq == w.s.seq() && s.batch.as_ref().is_some_and(|b| b.ops.is_empty()))));
    for body in [data(), view(), client_msg::Body::Look(LookHere { pose: Some(pose()), note: "over-here".into(), ..Default::default() })] {
        let out = w.send(h, body);
        let bytes = wire(&out, g, &w.s).0;
        assert!(!has(&bytes, "round-seven") && !has(&bytes, "unit-followed") && !has(&bytes, "over-here"));
    }
    // Nor anything of theirs.
    let out = w.batch(g, "marks", vec![pin("theirs")]);
    assert_eq!(code(&out, g, &w.s), Some(proto::Err::Forbidden as i32));
    assert!(!has(&wire(&out, h, &w.s).0, "theirs"));
    for body in [view(), presence()] {
        let out = w.send(g, body);
        assert!(wire(&out, h, &w.s).1.is_empty());
    }
    let (_, out) = w.frame();
    assert!(!has(&wire(&out, g, &w.s).0, "heat"));
    // Who it is stands in the roster.
    let (_, out) = w.join("Late", FRAME_MARK, false, None);
    let roster = wire(&out, h, &w.s).1.into_iter().rev().find_map(|b| match b { server_msg::Body::Roster(r) => Some(r), _ => None }).unwrap();
    let frames: Vec<(String, String)> = roster.members.into_iter().map(|m| (m.name, m.frame)).collect();
    assert!(frames.contains(&("Guest".into(), String::new())) && frames.contains(&("New".into(), FRAME_MARK.into())));
}

#[test]
fn another_game_brings_an_older_member_back_whole() {
    let (mut w, h, g) = two(FRAME_MARK, "");
    w.show(h, "r6");
    w.batch(h, "marks", vec![pin("while-away")]);
    let out = w.show(h, "");
    let snap = wire(&out, g, &w.s).1.into_iter().find_map(|b| match b { server_msg::Body::Snapshot(s) => Some(s), _ => None }).unwrap();
    assert!(snap.docs.iter().any(|d| d.doc == "marks" && d.json.contains("while-away")));
    all_shared(&mut w, h, g, "three");
}

#[test]
fn a_game_drawn_right_by_every_version_is_shared_by_all() {
    for (a, b) in [(FRAME_MARK, FRAME_MARK), (FRAME_MARK, ""), ("", FRAME_MARK)] {
        let (mut w, h, g) = two(a, b);
        w.show(h, "");
        all_shared(&mut w, h, g, "cs");
        let out = w.send(h, data());
        assert!(has(&wire(&out, g, &w.s).0, "round-seven"));
    }
}

#[test]
fn joining_and_coming_back_while_held_gets_an_empty_state_and_after_it_the_whole() {
    let (mut w, h, g) = two(FRAME_MARK, "");
    w.show(h, "r6");
    w.batch(h, "marks", vec![pin("hidden")]);
    w.send(h, data());
    let (late, out) = w.join("Older", "", false, None);
    let (bytes, bodies) = wire(&out, late, &w.s);
    assert!(!has(&bytes, "hidden") && !has(&bytes, "round-seven"));
    assert!(bodies.iter().any(|b| matches!(b, server_msg::Body::Snapshot(s) if s.docs.is_empty())));
    // Its token fetches no published file meanwhile.
    let token = bodies.iter().find_map(|b| match b { server_msg::Body::Welcome(x) => Some(x.resume.clone()), _ => None }).unwrap();
    assert!(!w.s.asset_token_ok(&token));
    // Dropped while held, back after: what it missed is not only what came since.
    let seq = w.s.seq();
    w.s.disconnect(late, w.now);
    w.show(h, "");
    let (late, out) = w.join("Older", "", false, Some((token.clone(), seq)));
    assert!(has(&wire(&out, late, &w.s).0, "hidden"));
    assert!(w.s.asset_token_ok(&token));
    // Updated in between: the same member comes back with the mark, and has it all under the mirrored game too.
    w.show(h, "r6");
    w.s.disconnect(g, w.now);
    let (_, out) = w.join("Updated", FRAME_MARK, false, None);
    assert!(out.iter().any(|o| matches!(o, Out::Send(_, m) if has(&m.encode_to_vec(), "hidden"))));
}

#[test]
fn a_session_file_opened_by_the_host_stays_held_back_until_the_room_says_otherwise() {
    let (mut w, h, g) = two(FRAME_MARK, "");
    w.show(h, "forza");
    let out = w.s.load_docs(r#"{"docs":{"marks":{"meta":{},"colls":{"pins":[{"id":"p","text":"from-file"}]}}}}"#).unwrap();
    assert!(has(&wire(&out, h, &w.s).0, "from-file"));
    assert!(!has(&wire(&out, g, &w.s).0, "from-file"));
}

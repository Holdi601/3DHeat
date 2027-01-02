//! The session's rules without a network: joining, roles against every
//! action, moderation, limits, the operation log's order and catching up.

use heat3d_session::auth::{self, Cost};
use heat3d_session::proto::{
    self, client_msg, server_msg, AdminAction, AdminKind, Batch, ClientMsg, CloseReason,
    FollowMode, FollowSet, Hello, InviteNew, LookHere, Op, OpKind, Pose, Presence, Role, ServerMsg,
    SettingsSet, Vec3, ViewKind, ViewSync,
};
use heat3d_session::session::{Config, ConnId, MemberId, Out, Session, Target};
use std::net::IpAddr;

const PW: &str = "correct horse battery";

fn session(waiting_room: bool) -> Session {
    let cfg = Config {
        waiting_room,
        cost: Cost::TEST,
        max_per_addr: 64,
        max_clients: 64,
        ..Config::default()
    };
    let mut s = Session::new(cfg, "h".repeat(64));
    s.set_password_hash(Some(auth::hash_password(PW, Cost::TEST)));
    s
}

fn ip(n: u8) -> IpAddr {
    format!("192.168.1.{n}").parse().unwrap()
}

fn hello(name: &str) -> Hello {
    Hello {
        proto: 1,
        name: name.into(),
        password: PW.into(),
        client_key: format!("key-{name}"),
        ..Default::default()
    }
}

fn bodies(outs: &[Out], conn: ConnId, s: &Session) -> Vec<server_msg::Body> {
    outs.iter()
        .filter_map(|o| match o {
            Out::Send(t, m) if s.resolve(t).contains(&conn) => m.body.clone(),
            _ => None,
        })
        .collect()
}

fn ack_code(outs: &[Out], conn: ConnId, s: &Session) -> Option<proto::Err> {
    bodies(outs, conn, s).into_iter().find_map(|b| match b {
        server_msg::Body::Ack(a) => proto::Err::try_from(a.code).ok(),
        _ => None,
    })
}

fn closed(outs: &[Out], conn: ConnId) -> Option<CloseReason> {
    outs.iter().find_map(|o| match o {
        Out::Close(c, r) if *c == conn => Some(*r),
        _ => None,
    })
}

struct World {
    s: Session,
    now: i64,
    next: ConnId,
}

impl World {
    fn new(waiting_room: bool) -> Self {
        Self {
            s: session(waiting_room),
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

    fn host(&mut self) -> (ConnId, MemberId) {
        let c = self.conn(1);
        let h = Hello {
            proto: 1,
            name: "Host".into(),
            host_token: "h".repeat(64),
            client_key: "key-host".into(),
            ..Default::default()
        };
        let outs = self.s.hello_checked(c, &h, self.now);
        assert!(bodies(&outs, c, &self.s)
            .iter()
            .any(|b| matches!(b, server_msg::Body::Welcome(w) if w.role == Role::Host as i32)));
        (c, self.s.member_of(c).unwrap())
    }

    /// A member with `role`, admitted by the host from the waiting room (or straight in).
    fn member(&mut self, host: ConnId, name: &str, role: Role, addr: u8) -> (ConnId, MemberId) {
        let c = self.conn(addr);
        let outs = self.s.hello_checked(c, &hello(name), self.now);
        let waiting = bodies(&outs, c, &self.s).into_iter().find_map(|b| match b {
            server_msg::Body::Waiting(w) => Some(w.you),
            _ => None,
        });
        if let Some(w) = waiting {
            let outs = self.send(host, admin(AdminKind::Admit, w, role));
            assert_eq!(ack_code(&outs, host, &self.s), Some(proto::Err::Ok));
        } else if role != Role::Viewer {
            let m = self.s.member_of(c).unwrap();
            self.send(host, admin(AdminKind::SetRole, m, role));
        }
        (c, self.s.member_of(c).expect("joined"))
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
}

fn admin(kind: AdminKind, target: MemberId, role: Role) -> client_msg::Body {
    client_msg::Body::Admin(AdminAction {
        kind: kind as i32,
        target,
        role: role as i32,
        ..Default::default()
    })
}

fn pose() -> Pose {
    Pose {
        position: Some(Vec3 {
            x: 1.0,
            y: 2.0,
            z: 3.0,
        }),
        forward: Some(Vec3 {
            x: 0.0,
            y: 0.0,
            z: -1.0,
        }),
        fov: 60.0,
        aspect: 1.5,
        ..Default::default()
    }
}

fn batch(doc: &str, id: &str, ops: Vec<Op>) -> client_msg::Body {
    client_msg::Body::Batch(Batch {
        doc: doc.into(),
        id: id.into(),
        ops,
        at: 1.0,
    })
}

fn add(coll: &str, id: &str, json: &str) -> Op {
    Op {
        kind: OpKind::Add as i32,
        coll: coll.into(),
        id: id.into(),
        json: json.into(),
        ..Default::default()
    }
}

fn set(coll: &str, id: &str, json: &str) -> Op {
    Op {
        kind: OpKind::Set as i32,
        coll: coll.into(),
        id: id.into(),
        json: json.into(),
        ..Default::default()
    }
}

fn del(coll: &str, id: &str) -> Op {
    Op {
        kind: OpKind::Del as i32,
        coll: coll.into(),
        id: id.into(),
        ..Default::default()
    }
}

fn seqs(outs: &[Out]) -> Vec<u64> {
    outs.iter()
        .filter_map(|o| match o {
            Out::Send(
                Target::Joined,
                ServerMsg {
                    body: Some(server_msg::Body::Op(s)),
                },
            ) => Some(s.seq),
            _ => None,
        })
        .collect()
}

#[test]
fn password_waiting_room_and_admit() {
    let mut w = World::new(true);
    let (host, _) = w.host();
    let c = w.conn(2);
    let mut bad = hello("Mallory");
    bad.password = "wrong password!".into();
    let outs = w.s.hello_checked(c, &bad, w.now);
    assert!(bodies(&outs, c, &w.s).iter().any(
        |b| matches!(b, server_msg::Body::Denied(d) if d.code == proto::Err::BadPassword as i32)
    ));
    assert!(closed(&outs, c).is_some());
    w.s.disconnect(c, w.now);
    // With the password: the waiting room, and the host sees the waiter.
    let c = w.conn(2);
    let outs = w.s.hello_checked(c, &hello("Alice"), w.now);
    assert!(bodies(&outs, c, &w.s)
        .iter()
        .any(|b| matches!(b, server_msg::Body::Waiting(_))));
    assert!(bodies(&outs, host, &w.s)
        .iter()
        .any(|b| matches!(b, server_msg::Body::WaitingList(l) if l.waiting.len() == 1)));
    // A waiter can do nothing but ping.
    let outs = w.send(c, batch("marks", "b1", vec![add("pins", "p1", "{}")]));
    assert_eq!(ack_code(&outs, c, &w.s), Some(proto::Err::NotJoined));
    assert!(w.s.member_of(c).is_none());
}

#[test]
fn deny_closes_the_waiter() {
    let mut w = World::new(true);
    let (host, _) = w.host();
    let c = w.conn(2);
    let outs = w.s.hello_checked(c, &hello("Alice"), w.now);
    let id = bodies(&outs, c, &w.s)
        .into_iter()
        .find_map(|b| {
            if let server_msg::Body::Waiting(x) = b {
                Some(x.you)
            } else {
                None
            }
        })
        .unwrap();
    let outs = w.send(host, admin(AdminKind::Deny, id, Role::Unspecified));
    assert!(bodies(&outs, c, &w.s)
        .iter()
        .any(|b| matches!(b, server_msg::Body::Denied(d) if d.code == proto::Err::Denied as i32)));
    assert!(closed(&outs, c).is_some());
}

#[test]
fn lockout_after_five_failures() {
    let mut w = World::new(true);
    for _ in 0..5 {
        let c = w.conn(9);
        let mut h = hello("brute");
        h.password = "not the password".into();
        w.s.hello_checked(c, &h, w.now);
        w.s.disconnect(c, w.now);
    }
    // Even the right password is refused now, from that address.
    let c = w.conn(9);
    let outs = w.s.hello_checked(c, &hello("brute"), w.now);
    assert!(bodies(&outs, c, &w.s).iter().any(|b| matches!(b, server_msg::Body::Denied(d) if d.code == proto::Err::LockedOut as i32 && d.retry_ms > 0)));
    // Another address is not.
    let c = w.conn(10);
    let outs = w.s.hello_checked(c, &hello("fine"), w.now);
    assert!(bodies(&outs, c, &w.s)
        .iter()
        .any(|b| matches!(b, server_msg::Body::Waiting(_))));
}

#[test]
fn invite_skips_the_waiting_room_with_its_role() {
    let mut w = World::new(true);
    let (host, _) = w.host();
    let outs = w.send(
        host,
        client_msg::Body::Invite(InviteNew {
            role: Role::Elevated as i32,
            uses: 1,
            ttl_ms: 60_000,
            label: "Bob".into(),
        }),
    );
    let token = bodies(&outs, host, &w.s)
        .into_iter()
        .find_map(|b| {
            if let server_msg::Body::Invite(i) = b {
                Some(i.token)
            } else {
                None
            }
        })
        .unwrap();
    assert_eq!(token.len(), 64);
    let c = w.conn(3);
    let h = Hello {
        proto: 1,
        name: "Bob".into(),
        invite: token.clone(),
        ..Default::default()
    };
    let outs = w.s.hello_checked(c, &h, w.now);
    assert!(bodies(&outs, c, &w.s)
        .iter()
        .any(|b| matches!(b, server_msg::Body::Welcome(x) if x.role == Role::Elevated as i32)));
    // Used up.
    let c2 = w.conn(4);
    let outs = w.s.hello_checked(
        c2,
        &Hello {
            proto: 1,
            invite: token,
            ..Default::default()
        },
        w.now,
    );
    assert!(bodies(&outs, c2, &w.s)
        .iter()
        .any(|b| matches!(b, server_msg::Body::Denied(_))));
    // An expired one does not work.
    let outs = w.send(
        host,
        client_msg::Body::Invite(InviteNew {
            role: Role::Draw as i32,
            uses: 5,
            ttl_ms: 10,
            label: String::new(),
        }),
    );
    let token = bodies(&outs, host, &w.s)
        .into_iter()
        .find_map(|b| {
            if let server_msg::Body::Invite(i) = b {
                Some(i.token)
            } else {
                None
            }
        })
        .unwrap();
    w.now += 1000;
    let c3 = w.conn(5);
    let outs = w.s.hello_checked(
        c3,
        &Hello {
            proto: 1,
            invite: token,
            ..Default::default()
        },
        w.now,
    );
    assert!(bodies(&outs, c3, &w.s)
        .iter()
        .any(|b| matches!(b, server_msg::Body::Denied(_))));
}

#[test]
fn every_role_against_every_action() {
    let mut w = World::new(true);
    let (host, host_id) = w.host();
    let roles = [Role::Viewer, Role::Draw, Role::Elevated, Role::Admin];
    let mut by_role = Vec::new();
    for (i, r) in roles.iter().enumerate() {
        by_role.push((*r, w.member(host, &format!("m{i}"), *r, 20 + i as u8)));
    }
    let (_, victim) = w.member(host, "victim", Role::Viewer, 40);
    // The host makes a figure on the board and a pin.
    let outs = w.send(
        host,
        batch(
            "tactics",
            "h1",
            vec![
                add("figures", "fig", r#"{"kind":"rifle"}"#),
                add("drawings", "hostdraw", "{}"),
            ],
        ),
    );
    assert_eq!(ack_code(&outs, host, &w.s), Some(proto::Err::Ok));
    for (role, (c, _)) in by_role.clone() {
        let n = role as i32;
        let code = |outs: &[Out], s: &Session| ack_code(outs, c, s);
        // Own drawing on the board: draw and up.
        let outs = w.send(
            c,
            batch(
                "tactics",
                &format!("d{n}"),
                vec![add("drawings", &format!("dr{n}"), "{}")],
            ),
        );
        assert_eq!(
            code(&outs, &w.s) == Some(proto::Err::Ok),
            role != Role::Viewer,
            "{role:?} draws"
        );
        // Erasing it again.
        let outs = w.send(
            c,
            batch(
                "tactics",
                &format!("e{n}"),
                vec![del("drawings", &format!("dr{n}"))],
            ),
        );
        assert_eq!(
            code(&outs, &w.s) == Some(proto::Err::Ok),
            role != Role::Viewer,
            "{role:?} erases own"
        );
        // Someone else's drawing: elevated and up.
        let outs = w.send(
            c,
            batch(
                "tactics",
                &format!("x{n}"),
                vec![set("drawings", "hostdraw", r#"{"width":2}"#)],
            ),
        );
        assert_eq!(
            code(&outs, &w.s) == Some(proto::Err::Ok),
            rank(role) >= rank(Role::Elevated),
            "{role:?} changes another's"
        );
        // Moving a figure, changing the plan's fields: elevated and up.
        let outs = w.send(
            c,
            batch(
                "tactics",
                &format!("f{n}"),
                vec![set("figures", "fig", r#"{"label":"x"}"#)],
            ),
        );
        assert_eq!(
            code(&outs, &w.s) == Some(proto::Err::Ok),
            rank(role) >= rank(Role::Elevated),
            "{role:?} moves a figure"
        );
        let meta = Op {
            kind: OpKind::Meta as i32,
            json: r#"{"title":"T"}"#.into(),
            ..Default::default()
        };
        let outs = w.send(c, batch("tactics", &format!("m{n}"), vec![meta]));
        assert_eq!(
            code(&outs, &w.s) == Some(proto::Err::Ok),
            rank(role) >= rank(Role::Elevated),
            "{role:?} sets the title"
        );
        // Follow for everyone, settings, a dataset.
        let outs = w.send(
            c,
            client_msg::Body::Follow(FollowSet {
                mode: FollowMode::Follow as i32,
                leader: host_id,
            }),
        );
        assert_eq!(
            code(&outs, &w.s) == Some(proto::Err::Ok),
            role == Role::Admin,
            "{role:?} sets follow"
        );
        let outs = w.send(
            c,
            client_msg::Body::Settings(SettingsSet {
                waiting_room: Some(false),
                ..Default::default()
            }),
        );
        assert_eq!(
            code(&outs, &w.s),
            Some(proto::Err::Forbidden),
            "{role:?} settings"
        );
        let outs = w.send(
            c,
            client_msg::Body::Dataset(proto::Dataset {
                name: "d".into(),
                hash: "ab".into(),
                ..Default::default()
            }),
        );
        assert_eq!(
            code(&outs, &w.s) == Some(proto::Err::Ok),
            rank(role) >= rank(Role::Elevated),
            "{role:?} sets the data"
        );
        // Moderation of a viewer: admin only.
        let outs = w.send(
            c,
            client_msg::Body::Admin(AdminAction {
                kind: AdminKind::Mute as i32,
                target: victim,
                duration_ms: 1000,
                ..Default::default()
            }),
        );
        assert_eq!(
            code(&outs, &w.s) == Some(proto::Err::Ok),
            role == Role::Admin,
            "{role:?} mutes"
        );
        w.send(
            host,
            client_msg::Body::Admin(AdminAction {
                kind: AdminKind::Unmute as i32,
                target: victim,
                ..Default::default()
            }),
        );
        // Invites: admin only, and not above elevated.
        let outs = w.send(
            c,
            client_msg::Body::Invite(InviteNew {
                role: Role::Draw as i32,
                ..Default::default()
            }),
        );
        assert_eq!(
            code(&outs, &w.s) == Some(proto::Err::Ok),
            role == Role::Admin,
            "{role:?} invites"
        );
        // Look here: everyone.
        let outs = w.send(
            c,
            client_msg::Body::Look(LookHere {
                pose: Some(pose()),
                ..Default::default()
            }),
        );
        assert_eq!(
            code(&outs, &w.s),
            Some(proto::Err::Ok),
            "{role:?} look here"
        );
        // Nobody below the host acts on the host.
        let outs = w.send(c, admin(AdminKind::Kick, host_id, Role::Unspecified));
        assert_eq!(
            code(&outs, &w.s),
            Some(proto::Err::Forbidden),
            "{role:?} kicks the host"
        );
        // Nobody gives themselves a role.
        let me = w.s.member_of(c).unwrap();
        let outs = w.send(c, admin(AdminKind::SetRole, me, Role::Admin));
        assert_eq!(
            code(&outs, &w.s),
            Some(proto::Err::Forbidden),
            "{role:?} promotes self"
        );
    }
    // An admin cannot make an admin, nor act on another admin.
    let (admin_conn, admin_id) = by_role[3].1;
    let (_, other_admin) = w.member(host, "admin2", Role::Admin, 50);
    let (_, viewer) = by_role[0].1;
    let outs = w.send(admin_conn, admin(AdminKind::SetRole, viewer, Role::Admin));
    assert_eq!(
        ack_code(&outs, admin_conn, &w.s),
        Some(proto::Err::Forbidden)
    );
    let outs = w.send(
        admin_conn,
        admin(AdminKind::Kick, other_admin, Role::Unspecified),
    );
    assert_eq!(
        ack_code(&outs, admin_conn, &w.s),
        Some(proto::Err::Forbidden)
    );
    // The host can.
    let outs = w.send(host, admin(AdminKind::SetRole, admin_id, Role::Elevated));
    assert_eq!(ack_code(&outs, host, &w.s), Some(proto::Err::Ok));
}

fn rank(r: Role) -> u8 {
    heat3d_session::roles::rank(r)
}

#[test]
fn mute_stops_drawing_and_pings_until_it_ends() {
    let mut w = World::new(true);
    let (host, _) = w.host();
    let (c, m) = w.member(host, "a", Role::Draw, 2);
    w.send(
        host,
        client_msg::Body::Admin(AdminAction {
            kind: AdminKind::Mute as i32,
            target: m,
            duration_ms: 5_000,
            ..Default::default()
        }),
    );
    let outs = w.send(c, batch("marks", "b1", vec![add("pins", "p", "{}")]));
    assert_eq!(ack_code(&outs, c, &w.s), Some(proto::Err::Muted));
    let outs = w.send(
        c,
        client_msg::Body::Look(LookHere {
            pose: Some(pose()),
            ..Default::default()
        }),
    );
    assert_eq!(ack_code(&outs, c, &w.s), Some(proto::Err::Muted));
    // Presence still goes.
    w.send(
        c,
        client_msg::Body::Presence(Presence {
            pose: Some(pose()),
            ..Default::default()
        }),
    );
    w.now += 6_000;
    let (_, outs) = w.s.tick(w.now);
    assert!(!outs.is_empty(), "the roster says the mute ended");
    let outs = w.send(c, batch("marks", "b2", vec![add("pins", "p", "{}")]));
    assert_eq!(ack_code(&outs, c, &w.s), Some(proto::Err::Ok));
}

#[test]
fn kick_and_ban_with_expiry_and_unban() {
    let mut w = World::new(true);
    let (host, _) = w.host();
    let (c, m) = w.member(host, "Eve", Role::Viewer, 2);
    let outs = w.send(host, admin(AdminKind::Kick, m, Role::Unspecified));
    assert_eq!(closed(&outs, c), Some(CloseReason::Kicked));
    w.s.disconnect(c, w.now);
    // Kicked: back through the waiting room.
    let (c, m) = w.member(host, "Eve", Role::Viewer, 2);
    let outs = w.send(
        host,
        client_msg::Body::Admin(AdminAction {
            kind: AdminKind::Ban as i32,
            target: m,
            duration_ms: 60_000,
            ..Default::default()
        }),
    );
    assert_eq!(closed(&outs, c), Some(CloseReason::BannedNow));
    let ban_id = bodies(&outs, host, &w.s)
        .into_iter()
        .find_map(|b| {
            if let server_msg::Body::Bans(l) = b {
                l.bans.first().map(|b| b.id)
            } else {
                None
            }
        })
        .unwrap();
    w.s.disconnect(c, w.now);
    // By key, by address, by name.
    for (addr, name, key) in [
        (3u8, "Someone", "key-Eve"),
        (2, "Other", "k2"),
        (4, "eve", "k3"),
    ] {
        let c = w.conn(addr);
        let outs = w.s.hello_checked(
            c,
            &Hello {
                proto: 1,
                name: name.into(),
                password: PW.into(),
                client_key: key.into(),
                ..Default::default()
            },
            w.now,
        );
        assert!(
            bodies(&outs, c, &w.s).iter().any(
                |b| matches!(b, server_msg::Body::Denied(d) if d.code == proto::Err::Banned as i32)
            ),
            "{name}"
        );
        w.s.disconnect(c, w.now);
    }
    // Unbanned, Eve may knock again.
    let outs = w.send(
        host,
        client_msg::Body::Admin(AdminAction {
            kind: AdminKind::Unban as i32,
            ref_id: ban_id,
            ..Default::default()
        }),
    );
    assert_eq!(ack_code(&outs, host, &w.s), Some(proto::Err::Ok));
    let c = w.conn(2);
    let outs = w.s.hello_checked(c, &hello("Eve"), w.now);
    assert!(bodies(&outs, c, &w.s)
        .iter()
        .any(|b| matches!(b, server_msg::Body::Waiting(_))));
    w.s.disconnect(c, w.now);
    // A ban for a minute runs out.
    let (c, m) = w.member(host, "Mal", Role::Viewer, 6);
    w.send(
        host,
        client_msg::Body::Admin(AdminAction {
            kind: AdminKind::Ban as i32,
            target: m,
            duration_ms: 60_000,
            ..Default::default()
        }),
    );
    w.s.disconnect(c, w.now);
    w.now += 61_000;
    w.s.tick(w.now);
    let c = w.conn(6);
    let outs = w.s.hello_checked(c, &hello("Mal"), w.now);
    assert!(bodies(&outs, c, &w.s)
        .iter()
        .any(|b| matches!(b, server_msg::Body::Waiting(_))));
}

#[test]
fn look_here_three_a_minute() {
    let mut w = World::new(true);
    let (host, host_id) = w.host();
    let (a, _) = w.member(host, "a", Role::Viewer, 2);
    for _ in 0..3 {
        let outs = w.send(
            a,
            client_msg::Body::Look(LookHere {
                pose: Some(pose()),
                to: vec![host_id],
                note: "here".into(),
                ..Default::default()
            }),
        );
        assert_eq!(ack_code(&outs, a, &w.s), Some(proto::Err::Ok));
        assert!(bodies(&outs, host, &w.s).iter().any(
            |b| matches!(b, server_msg::Body::Look(e) if e.look.as_ref().unwrap().note == "here")
        ));
    }
    let outs = w.send(
        a,
        client_msg::Body::Look(LookHere {
            pose: Some(pose()),
            ..Default::default()
        }),
    );
    assert_eq!(ack_code(&outs, a, &w.s), Some(proto::Err::RateLimited));
    w.now += 20_500;
    let outs = w.send(
        a,
        client_msg::Body::Look(LookHere {
            pose: Some(pose()),
            ..Default::default()
        }),
    );
    assert_eq!(ack_code(&outs, a, &w.s), Some(proto::Err::Ok));
    // A pose that is not one is refused.
    w.now += 60_000;
    let mut p = pose();
    p.fov = f32::NAN;
    let outs = w.send(
        a,
        client_msg::Body::Look(LookHere {
            pose: Some(p),
            ..Default::default()
        }),
    );
    assert_eq!(ack_code(&outs, a, &w.s), Some(proto::Err::Invalid));
}

#[test]
fn ops_are_ordered_deduplicated_and_caught_up() {
    let mut w = World::new(false);
    let (host, _) = w.host();
    let (a, _) = w.member(host, "a", Role::Elevated, 2);
    let (b, _) = w.member(host, "b", Role::Elevated, 3);
    let o1 = w.send(
        a,
        batch("marks", "a1", vec![add("pins", "p", r#"{"x":1}"#)]),
    );
    let o2 = w.send(
        b,
        batch("marks", "b1", vec![set("pins", "p", r#"{"x":2}"#)]),
    );
    let o3 = w.send(
        a,
        batch("marks", "a2", vec![set("pins", "p", r#"{"x":3}"#)]),
    );
    assert_eq!([seqs(&o1), seqs(&o2), seqs(&o3)].concat(), vec![1, 2, 3]);
    // The same batch again (a resend after a drop) is applied once.
    let again = w.send(
        a,
        batch("marks", "a2", vec![set("pins", "p", r#"{"x":3}"#)]),
    );
    assert!(seqs(&again).is_empty());
    assert_eq!(ack_code(&again, a, &w.s), Some(proto::Err::Ok));
    // A late joiner gets the state: x is 3.
    let (c, _) = {
        let c = w.conn(4);
        let outs = w.s.hello_checked(c, &hello("late"), w.now);
        let snap = bodies(&outs, c, &w.s)
            .into_iter()
            .find_map(|b| {
                if let server_msg::Body::Snapshot(s) = b {
                    Some(s)
                } else {
                    None
                }
            })
            .unwrap();
        assert_eq!(snap.seq, 3);
        let doc: serde_json::Value = serde_json::from_str(&snap.docs[0].json).unwrap();
        assert_eq!(doc["colls"]["pins"][0]["x"], 3);
        (c, ())
    };
    // b drops and comes back with its token: only what it missed.
    let resume = {
        let c2 = w.conn(5);
        let outs = w.s.hello_checked(c2, &hello("r"), w.now);
        bodies(&outs, c2, &w.s)
            .into_iter()
            .find_map(|b| {
                if let server_msg::Body::Welcome(x) = b {
                    Some(x.resume)
                } else {
                    None
                }
            })
            .unwrap()
    };
    let rc = w.s.member_of(w.next - 1).unwrap();
    w.s.disconnect(w.next - 1, w.now);
    w.send(a, batch("marks", "a3", vec![add("pins", "q", "{}")]));
    // The token alone, from another browser (another key): not the member.
    let thief = w.conn(6);
    let outs = w.s.hello_checked(
        thief,
        &Hello {
            proto: 1,
            resume: resume.clone(),
            client_key: "key-thief".into(),
            since_seq: 3,
            ..Default::default()
        },
        w.now,
    );
    assert_eq!(w.s.member_of(thief), None, "a replayed token");
    assert!(bodies(&outs, thief, &w.s)
        .iter()
        .any(|b| matches!(b, server_msg::Body::Denied(d) if d.code == proto::Err::NotFound as i32)));
    let c3 = w.conn(5);
    let outs = w.s.hello_checked(
        c3,
        &Hello {
            proto: 1,
            resume,
            client_key: "key-r".into(),
            since_seq: 3,
            ..Default::default()
        },
        w.now,
    );
    assert_eq!(w.s.member_of(c3), Some(rc), "the same member");
    let got = bodies(&outs, c3, &w.s);
    assert!(got
        .iter()
        .any(|b| matches!(b, server_msg::Body::Welcome(x) if x.catch_up)));
    let tail: Vec<u64> = got
        .iter()
        .filter_map(|b| {
            if let server_msg::Body::Op(s) = b {
                Some(s.seq)
            } else {
                None
            }
        })
        .collect();
    assert_eq!(tail, vec![4]);
    assert!(!got
        .iter()
        .any(|b| matches!(b, server_msg::Body::Snapshot(_))));
    let _ = c;
}

#[test]
fn a_batch_keeps_what_the_role_may_and_drops_the_rest() {
    let mut w = World::new(false);
    let (host, _) = w.host();
    w.send(
        host,
        batch("marks", "h1", vec![add("pins", "theirs", "{}")]),
    );
    let (d, _) = w.member(host, "d", Role::Draw, 2);
    // Its own new note and someone else's erased, in one batch: the note goes in, the erase does not.
    let outs = w.send(
        d,
        batch(
            "marks",
            "d1",
            vec![add("pins", "mine", "{}"), del("pins", "theirs")],
        ),
    );
    assert_eq!(ack_code(&outs, d, &w.s), Some(proto::Err::Forbidden));
    let sent = outs.iter().find_map(|o| match o {
        Out::Send(
            Target::Joined,
            ServerMsg {
                body: Some(server_msg::Body::Op(s)),
            },
        ) => s.batch.clone(),
        _ => None,
    });
    let sent = sent.expect("the allowed part is sequenced");
    assert_eq!(sent.ops.len(), 1);
    assert_eq!(sent.ops[0].id, "mine");
    let doc: serde_json::Value = serde_json::from_str(&w.s.docs_json()).unwrap();
    let ids: Vec<_> = doc["docs"]["marks"]["colls"]["pins"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["id"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(ids, ["theirs", "mine"]);
}

#[test]
fn bad_messages_are_refused() {
    let mut w = World::new(false);
    let (host, _) = w.host();
    let (a, _) = w.member(host, "a", Role::Elevated, 2);
    for b in [
        batch("bad doc", "x1", vec![add("c", "1", "{}")]),
        batch("d", "", vec![add("c", "1", "{}")]),
        batch("d", "x2", vec![]),
        batch("d", "x3", vec![add("c", "1", "[1]")]),
        batch("d", "x4", vec![add("c", "1", r#"{"__proto__":{}}"#)]),
        batch("d", "x5", vec![add("c", "1", r#"{"x":1e300}"#)]),
        batch(
            "d",
            "x6",
            vec![Op {
                kind: 42,
                ..Default::default()
            }],
        ),
        batch(
            "d",
            "x7",
            (0..600).map(|i| add("c", &format!("{i}"), "{}")).collect(),
        ),
    ] {
        let outs = w.send(a, b);
        let code = ack_code(&outs, a, &w.s).unwrap();
        assert_ne!(code, proto::Err::Ok);
        assert!(seqs(&outs).is_empty());
    }
    // A presence with an infinite coordinate is not kept.
    let mut p = pose();
    p.position = Some(Vec3 {
        x: f32::INFINITY,
        y: 0.0,
        z: 0.0,
    });
    let outs = w.send(
        a,
        client_msg::Body::Presence(Presence {
            pose: Some(p),
            ..Default::default()
        }),
    );
    assert_eq!(ack_code(&outs, a, &w.s), Some(proto::Err::Invalid));
    // A second hello on a joined connection.
    let outs = w.send(a, client_msg::Body::Hello(hello("again")));
    assert_eq!(ack_code(&outs, a, &w.s), Some(proto::Err::Protocol));
    // A message without a body.
    let outs = w.s.message(a, ClientMsg { rid: 1, body: None }, 2, w.now);
    assert_eq!(ack_code(&outs, a, &w.s), Some(proto::Err::BadMessage));
}

#[test]
fn message_flood_is_limited_then_cut_off() {
    let mut w = World::new(false);
    let (host, _) = w.host();
    let (a, _) = w.member(host, "a", Role::Viewer, 2);
    let mut limited = 0;
    let mut cut = false;
    for _ in 0..400 {
        let outs = w.s.message(
            a,
            ClientMsg {
                rid: 1,
                body: Some(client_msg::Body::Ping(proto::Ping { t: 1.0 })),
            },
            10,
            w.now,
        );
        if ack_code(&outs, a, &w.s) == Some(proto::Err::RateLimited) {
            limited += 1;
        }
        if closed(&outs, a) == Some(CloseReason::Abuse) {
            cut = true;
            break;
        }
    }
    assert!(limited > 0 && cut);
}

#[test]
fn presence_says_when_it_was_taken() {
    let mut w = World::new(false);
    let (host, _) = w.host();
    let (a, _) = w.member(host, "a", Role::Viewer, 2);
    // A time that is no time is refused; a real one travels to the others as it was said.
    for bad in [f64::NAN, f64::INFINITY, -1.0] {
        let outs = w.send(
            a,
            client_msg::Body::Presence(Presence {
                pose: Some(pose()),
                sent_at: bad,
                ..Default::default()
            }),
        );
        assert_eq!(ack_code(&outs, a, &w.s), Some(proto::Err::Invalid), "{bad}");
    }
    w.send(
        a,
        client_msg::Body::Presence(Presence {
            pose: Some(pose()),
            sent_at: 1_765_000_000_123.5,
            ..Default::default()
        }),
    );
    let (frame, _) = w.s.tick(w.now);
    let Some(ServerMsg {
        body: Some(server_msg::Body::Presence(f)),
    }) = frame
    else {
        panic!("a frame")
    };
    assert_eq!(f.items[0].presence.as_ref().map(|p| p.sent_at), Some(1_765_000_000_123.5));
}

#[test]
fn presence_frames_ten_a_second_and_gone() {
    let mut w = World::new(false);
    let (host, _) = w.host();
    let (a, am) = w.member(host, "a", Role::Viewer, 2);
    w.send(
        a,
        client_msg::Body::Presence(Presence {
            pose: Some(pose()),
            tab: "heat".into(),
            ..Default::default()
        }),
    );
    let (frame, _) = w.s.tick(w.now);
    let Some(ServerMsg {
        body: Some(server_msg::Body::Presence(f)),
    }) = frame
    else {
        panic!("a frame")
    };
    assert_eq!(f.items.len(), 1);
    assert_eq!(f.items[0].member, am);
    // Nothing moved: no frame.
    assert!(w.s.tick(w.now).0.is_none());
    w.s.disconnect(a, w.now);
    let (frame, _) = w.s.tick(w.now);
    let Some(ServerMsg {
        body: Some(server_msg::Body::Presence(f)),
    }) = frame
    else {
        panic!("a frame")
    };
    assert_eq!(f.gone, vec![am]);
}

#[test]
fn follow_reaches_everyone_and_is_never_enforced() {
    let mut w = World::new(false);
    let (host, host_id) = w.host();
    let (a, _) = w.member(host, "a", Role::Viewer, 2);
    // "Enforce" (an older viewer) goes out as a request: nobody's camera is locked (user test 2026-12-12, S5).
    let outs = w.send(
        host,
        client_msg::Body::Follow(FollowSet {
            mode: FollowMode::Enforce as i32,
            leader: 0,
        }),
    );
    let got = bodies(&outs, a, &w.s);
    assert!(got.iter().any(|b| matches!(b, server_msg::Body::Follow(f) if f.mode == FollowMode::Follow as i32 && f.leader == host_id)));
    assert!(!got.iter().any(|b| matches!(b, server_msg::Body::Follow(f) if f.mode == FollowMode::Enforce as i32)));
    // A late joiner learns it too, as a request.
    let c = w.conn(3);
    let outs = w.s.hello_checked(c, &hello("late"), w.now);
    assert!(bodies(&outs, c, &w.s)
        .iter()
        .any(|b| matches!(b, server_msg::Body::Follow(f) if f.mode == FollowMode::Follow as i32)));
}

#[test]
fn the_host_replaces_the_state_and_everyone_gets_it() {
    let mut w = World::new(false);
    let (host, _) = w.host();
    let (a, _) = w.member(host, "a", Role::Elevated, 2);
    w.send(a, batch("marks", "a1", vec![add("pins", "p", "{}")]));
    let saved = w.s.docs_json();
    w.send(a, batch("marks", "a2", vec![del("pins", "p")]));
    let outs = w.s.load_docs(&saved).unwrap();
    assert!(bodies(&outs, a, &w.s)
        .iter()
        .any(|b| matches!(b, server_msg::Body::Snapshot(s) if s.docs[0].json.contains("\"p\""))));
    assert!(w.s.load_docs(r#"{"docs":{"bad name":{}}}"#).is_err());
}

/// Members read the heat the host shows: the one before it for a moment, none once the host shows none.
#[test]
fn a_shared_heat_ends_with_the_sharing() {
    use heat3d_session::session::HEAT_GRACE_MS;
    let mut w = World::new(false);
    let (host, _) = w.host();
    let (a, _) = w.member(host, "a", Role::Elevated, 2);
    let shows = |json: &str, unset: &[&str]| Op { kind: OpKind::Meta as i32, json: json.into(), unset: unset.iter().map(|u| u.to_string()).collect(), ..Default::default() };
    assert!(w.s.heat_shown(w.now).is_empty());
    w.send(host, batch("heattiles", "h1", vec![shows(r#"{"key":"aa11","sx":1}"#, &[])]));
    assert_eq!(w.s.heat_shown(w.now), ["aa11"]);
    // Another heat: members still draw the last one while it loads.
    w.send(host, batch("heattiles", "h2", vec![shows(r#"{"key":"bb22"}"#, &[])]));
    assert_eq!(w.s.heat_shown(w.now), ["bb22", "aa11"]);
    assert_eq!(w.s.heat_shown(w.now + HEAT_GRACE_MS + 1000), ["bb22"]);
    // Nobody else says what is shown: an earlier heat does not come back by a member's hand.
    let outs = w.send(a, batch("heattiles", "a1", vec![shows(r#"{"key":"aa11"}"#, &[])]));
    assert_ne!(ack_code(&outs, a, &w.s), Some(proto::Err::Ok));
    assert_eq!(w.s.heat_shown(w.now + HEAT_GRACE_MS + 1000), ["bb22"]);
    // The sharing ends: nothing, at once.
    w.send(host, batch("heattiles", "h3", vec![shows("{}", &["key", "sx"])]));
    assert!(w.s.heat_shown(w.now).is_empty());
    // A key that is none (it goes into a header) is shown to nobody.
    w.send(host, batch("heattiles", "h4", vec![shows(r#"{"key":"a,b\r\nx: y"}"#, &[])]));
    assert!(w.s.heat_shown(w.now).is_empty());
}

#[test]
fn connections_per_address_and_session_are_bounded() {
    let cfg = Config {
        max_per_addr: 2,
        max_clients: 3,
        cost: Cost::TEST,
        ..Config::default()
    };
    let mut s = Session::new(cfg, "h".repeat(64));
    // Connections waiting for their hello hold no place, but only so many may wait.
    for c in 0..heat3d_session::session::PENDING_PER_ADDR as u64 {
        assert!(s.connect(100 + c, ip(9), 0).is_ok());
    }
    assert_eq!(s.connect(99, ip(9), 0), Err(proto::Err::Full));
    let denied_full = |outs: &[Out], c: ConnId, s: &Session| {
        bodies(outs, c, s)
            .iter()
            .any(|b| matches!(b, server_msg::Body::Denied(d) if d.code == proto::Err::Full as i32))
    };
    // Two from one address get in (the waiting room), the third is refused at its hello.
    for c in 1..=3u64 {
        assert!(s.connect(c, ip(1), 0).is_ok());
    }
    let o1 = s.hello_checked(1, &hello("a"), 0);
    let o2 = s.hello_checked(2, &hello("b"), 0);
    let o3 = s.hello_checked(3, &hello("c"), 0);
    assert!(!denied_full(&o1, 1, &s) && !denied_full(&o2, 2, &s));
    assert!(denied_full(&o3, 3, &s));
    // The host always gets in, however full.
    let cfg = Config {
        max_clients: 1,
        max_waiting: 1,
        waiting_room: false,
        cost: Cost::TEST,
        ..Config::default()
    };
    let mut s = Session::new(cfg, "h".repeat(64));
    s.set_password_hash(Some(heat3d_session::auth::hash_password(PW, Cost::TEST)));
    s.connect(1, ip(1), 0).unwrap();
    s.hello_checked(1, &hello("first"), 0);
    assert!(s.member_of(1).is_some());
    s.connect(2, ip(2), 0).unwrap();
    let o = s.hello_checked(2, &hello("second"), 0);
    assert!(denied_full(&o, 2, &s));
    s.connect(3, ip(3), 0).unwrap();
    s.hello_checked(
        3,
        &Hello {
            proto: 1,
            host_token: "h".repeat(64),
            ..Default::default()
        },
        0,
    );
    assert!(s.member_of(3).is_some(), "the host, when full");
}

#[test]
fn the_waiting_room_is_bounded() {
    let cfg = Config {
        max_waiting: 2,
        max_per_addr: 10,
        cost: Cost::TEST,
        ..Config::default()
    };
    let mut s = Session::new(cfg, "h".repeat(64));
    for c in 1..=3u64 {
        s.connect(c, ip(c as u8), 0).unwrap();
    }
    let h = |n: &str| Hello {
        proto: 1,
        name: n.into(),
        ..Default::default()
    };
    assert!(bodies(&s.hello_checked(1, &h("a"), 0), 1, &s).iter().any(|b| matches!(b, server_msg::Body::Waiting(_))));
    assert!(bodies(&s.hello_checked(2, &h("b"), 0), 2, &s).iter().any(|b| matches!(b, server_msg::Body::Waiting(_))));
    assert!(bodies(&s.hello_checked(3, &h("c"), 0), 3, &s)
        .iter()
        .any(|b| matches!(b, server_msg::Body::Denied(d) if d.code == proto::Err::Full as i32)));
}

#[test]
fn a_proven_key_signs_the_challenge() {
    use ed25519_dalek::{Signer, SigningKey};
    let cfg = Config {
        cost: Cost::TEST,
        ..Config::default()
    };
    let mut s = Session::new(cfg, "h".repeat(64));
    let outs = s.connect(1, ip(1), 0).unwrap();
    let nonce = bodies(&outs, 1, &s)
        .into_iter()
        .find_map(|b| match b {
            server_msg::Body::Challenge(c) => Some(c.nonce),
            _ => None,
        })
        .expect("a challenge first");
    let sk = SigningKey::from_bytes(&[9u8; 32]);
    let mut m = heat3d_session::auth::JOIN_CONTEXT.to_vec();
    m.extend_from_slice(&nonce);
    let good = Hello {
        proto: 1,
        name: "signed".into(),
        key_pub: sk.verifying_key().to_bytes().to_vec(),
        key_sig: sk.sign(&m).to_bytes().to_vec(),
        ..Default::default()
    };
    // Signed for another connection's nonce: refused.
    s.connect(2, ip(2), 0).unwrap();
    let o = s.hello_checked(2, &good, 0);
    assert!(bodies(&o, 2, &s)
        .iter()
        .any(|b| matches!(b, server_msg::Body::Denied(d) if d.code == proto::Err::BadMessage as i32)));
    // Its own: in the waiting room, under its proven key.
    let o = s.hello_checked(1, &good, 0);
    assert!(bodies(&o, 1, &s).iter().any(|b| matches!(b, server_msg::Body::Waiting(_))));
    assert!(o.iter().any(|x| matches!(x, Out::Audit(l) if l.contains("\"waiting\""))));
    // Naming that key without its signature does not make it one's own.
    let key_hex: String = sk.verifying_key().to_bytes().iter().map(|b| format!("{b:02x}")).collect();
    s.connect(3, ip(3), 0).unwrap();
    let o = s.hello_checked(
        3,
        &Hello {
            proto: 1,
            name: "claims".into(),
            client_key: key_hex,
            ..Default::default()
        },
        0,
    );
    assert!(bodies(&o, 3, &s).iter().any(|b| matches!(b, server_msg::Body::Waiting(_))));
}

#[test]
fn a_new_role_rotates_the_token() {
    let mut w = World::new(false);
    let (host, _) = w.host();
    let (a, am) = w.member(host, "a", Role::Viewer, 2);
    let outs = w.send(host, admin(AdminKind::SetRole, am, Role::Elevated));
    let rotated = bodies(&outs, a, &w.s).into_iter().find_map(|b| match b {
        server_msg::Body::Welcome(x) => Some(x),
        _ => None,
    });
    let x = rotated.expect("a new welcome");
    assert_eq!(x.role, Role::Elevated as i32);
    assert!(outs.iter().any(|o| matches!(o, Out::Audit(l) if l.contains("\"role\""))));
}

#[test]
fn an_invite_is_used_up_but_its_member_comes_back() {
    let mut w = World::new(true);
    let (host, _) = w.host();
    let outs = w.send(
        host,
        client_msg::Body::Invite(proto::InviteNew {
            role: Role::Draw as i32,
            uses: 1,
            ..Default::default()
        }),
    );
    let token = bodies(&outs, host, &w.s)
        .into_iter()
        .find_map(|b| match b {
            server_msg::Body::Invite(i) => Some(i.token),
            _ => None,
        })
        .unwrap();
    let with = |key: &str| Hello {
        proto: 1,
        name: key.into(),
        invite: token.clone(),
        client_key: key.into(),
        ..Default::default()
    };
    let c1 = w.conn(2);
    w.s.hello_checked(c1, &with("k1"), w.now);
    assert!(w.s.member_of(c1).is_some());
    // Used up: another browser cannot.
    let c2 = w.conn(3);
    w.s.hello_checked(c2, &with("k2"), w.now);
    assert!(w.s.member_of(c2).is_none());
    // The one it let in, gone and back with it: in again.
    let m1 = w.s.member_of(c1).unwrap();
    w.s.disconnect(c1, w.now);
    w.now += 10 * 60_000;
    w.s.tick(w.now);
    assert!(w.s.conn_of(m1).is_none());
    let c3 = w.conn(2);
    w.s.hello_checked(c3, &with("k1"), w.now);
    assert!(w.s.member_of(c3).is_some());
}

#[test]
fn no_password_means_the_waiting_room_even_when_off() {
    let cfg = Config {
        waiting_room: false,
        cost: Cost::TEST,
        ..Config::default()
    };
    let mut s = Session::new(cfg, "h".repeat(64));
    s.connect(1, ip(2), 0).unwrap();
    let outs = s.hello_checked(
        1,
        &Hello {
            proto: 1,
            name: "x".into(),
            ..Default::default()
        },
        0,
    );
    assert!(bodies(&outs, 1, &s)
        .iter()
        .any(|b| matches!(b, server_msg::Body::Waiting(_))));
}

#[test]
fn settings_password_is_hashed_off_the_lock() {
    let mut w = World::new(false);
    let (host, _) = w.host();
    let outs = w.send(
        host,
        client_msg::Body::Settings(SettingsSet {
            password: "short".into(),
            ..Default::default()
        }),
    );
    assert_eq!(ack_code(&outs, host, &w.s), Some(proto::Err::Invalid));
    let outs = w.send(
        host,
        client_msg::Body::Settings(SettingsSet {
            password: "a much longer password".into(),
            ..Default::default()
        }),
    );
    assert!(outs
        .iter()
        .any(|o| matches!(o, Out::HashPassword(p) if p == "a much longer password")));
}

#[test]
fn the_shared_documents_have_a_size_cap() {
    let cfg = Config {
        cost: Cost::TEST,
        waiting_room: false,
        max_state_bytes: 200_000,
        ..Config::default()
    };
    let mut s = Session::new(cfg, "h".repeat(64));
    s.connect(1, ip(1), 0).unwrap();
    s.hello(1, &Hello { proto: 1, name: "host".into(), host_token: "h".repeat(64), ..Default::default() }, None, 0);
    let text = "x".repeat(15_000);
    let mut too_large = false;
    // Slowly enough for the session's operation budget; 30 notes of 15,000 characters are 450 KB.
    for i in 0..30u32 {
        let now = 1 + i as i64 * 1000;
        let outs = s.message(
            1,
            ClientMsg {
                rid: i + 1,
                body: Some(batch("marks", &format!("b{i}"), vec![add("pins", &format!("p{i}"), &format!(r#"{{"text":"{text}"}}"#))])),
            },
            15_100,
            now,
        );
        if ack_code(&outs, 1, &s) == Some(proto::Err::TooLarge) {
            too_large = true;
            break;
        }
    }
    assert!(too_large, "the cap held");
    assert!(s.docs_json().len() < 260_000);
}

fn view(kind: ViewKind, to: Vec<MemberId>, json: &str) -> client_msg::Body {
    client_msg::Body::View(ViewSync {
        to,
        kind: kind as i32,
        json: json.into(),
    })
}

fn view_events(outs: &[Out], conn: ConnId, s: &Session) -> Vec<proto::ViewEvent> {
    bodies(outs, conn, s)
        .into_iter()
        .filter_map(|b| match b {
            server_msg::Body::View(v) => Some(v),
            _ => None,
        })
        .collect()
}

#[test]
fn view_sync_is_relayed_to_whom_it_names_and_checked() {
    let mut w = World::new(true);
    let (host, host_id) = w.host();
    let (a, a_id) = w.member(host, "a", Role::Draw, 2);
    let (b, _) = w.member(host, "b", Role::Draw, 3);
    // To everyone but the sender, stamped with the server's clock and the sender.
    let outs = w.send(a, view(ViewKind::ViewChange, vec![], r#"{"v":1,"s":{"mode":"heat-lines"}}"#));
    assert_eq!(ack_code(&outs, a, &w.s), Some(proto::Err::Ok));
    for c in [host, b] {
        let ev = view_events(&outs, c, &w.s);
        assert_eq!(ev.len(), 1);
        assert_eq!(ev[0].from, a_id);
        assert_eq!(ev[0].from_name, "a");
        assert_eq!(ev[0].kind, ViewKind::ViewChange as i32);
        assert_eq!(ev[0].at, w.now);
    }
    assert!(view_events(&outs, a, &w.s).is_empty());
    // Only to whom it names.
    let outs = w.send(a, view(ViewKind::ViewWant, vec![host_id], ""));
    assert_eq!(view_events(&outs, host, &w.s).len(), 1);
    assert!(view_events(&outs, b, &w.s).is_empty());
    // Not JSON, not an object, too big, no kind: refused, nothing passed on.
    for (k, j) in [
        (ViewKind::ViewChange, "not json".to_string()),
        (ViewKind::ViewChange, "[1,2]".to_string()),
        (ViewKind::ViewChange, format!(r#"{{"x":"{}"}}"#, "y".repeat(50 * 1024))),
        (ViewKind::ViewUnspecified, "{}".to_string()),
    ] {
        let outs = w.send(a, view(k, vec![], &j));
        assert_eq!(ack_code(&outs, a, &w.s), Some(proto::Err::Invalid));
        assert!(view_events(&outs, host, &w.s).is_empty());
    }
    let outs = w.send(a, client_msg::Body::View(ViewSync { kind: 99, ..Default::default() }));
    assert_eq!(ack_code(&outs, a, &w.s), Some(proto::Err::BadMessage));
    // "Switch to my view" three a minute, as "look here"; the host has no such limit.
    for _ in 0..3 {
        let outs = w.send(a, view(ViewKind::ViewAsk, vec![], "{}"));
        assert_eq!(ack_code(&outs, a, &w.s), Some(proto::Err::Ok));
    }
    let outs = w.send(a, view(ViewKind::ViewAsk, vec![], "{}"));
    assert_eq!(ack_code(&outs, a, &w.s), Some(proto::Err::RateLimited));
    for _ in 0..5 {
        let outs = w.send(host, view(ViewKind::ViewAsk, vec![], "{}"));
        assert_eq!(ack_code(&outs, host, &w.s), Some(proto::Err::Ok));
    }
    // A flood of changes runs out of budget.
    w.now += 60_000;
    let refused = (0..60)
        .filter(|_| {
            let outs = w.send(b, view(ViewKind::ViewClock, vec![], "{}"));
            ack_code(&outs, b, &w.s) == Some(proto::Err::RateLimited)
        })
        .count();
    assert!(refused > 0);
    // Muted: no sharing, but asking for someone's view still works.
    w.now += 60_000;
    w.send(host, admin(AdminKind::Mute, a_id, Role::Unspecified));
    let outs = w.send(a, view(ViewKind::ViewChange, vec![], "{}"));
    assert_eq!(ack_code(&outs, a, &w.s), Some(proto::Err::Muted));
    let outs = w.send(a, view(ViewKind::ViewWant, vec![host_id], "{}"));
    assert_eq!(ack_code(&outs, a, &w.s), Some(proto::Err::Ok));
}

#[test]
fn a_viewer_changes_nobodys_view() {
    let mut w = World::new(true);
    let (host, host_id) = w.host();
    let (v, v_id) = w.member(host, "v", Role::Viewer, 2);
    let (d, d_id) = w.member(host, "d", Role::Draw, 3);
    // A viewer's mode, settings, data pick or playback reach nobody: refused, nothing passed on.
    for k in [ViewKind::ViewChange, ViewKind::ViewClock] {
        for to in [vec![], vec![host_id], vec![host_id, d_id]] {
            let outs = w.send(v, view(k, to, r#"{"s":{"mode":"heat-lines","matches":{}}}"#));
            assert_eq!(ack_code(&outs, v, &w.s), Some(proto::Err::Forbidden));
            assert!(view_events(&outs, host, &w.s).is_empty());
            assert!(view_events(&outs, d, &w.s).is_empty());
        }
    }
    // Its ruler is shown to everyone, as its pointer is (it changes nothing anyone has).
    let outs = w.send(v, view(ViewKind::ViewClock, vec![], r#"{"k":"meas","p":[0,0,0,1,0,1]}"#));
    assert_eq!(ack_code(&outs, v, &w.s), Some(proto::Err::Ok));
    assert_eq!(view_events(&outs, host, &w.s).len(), 1);
    assert_eq!(view_events(&outs, d, &w.s).len(), 1);
    // So is what its camera follows (`followLive.ts`): only those following its camera take it up.
    let outs = w.send(v, view(ViewKind::ViewClock, vec![], r#"{"k":"cam","p":"Anna","u":"u1","m":"chase","d":60}"#));
    assert_eq!(ack_code(&outs, v, &w.s), Some(proto::Err::Ok));
    assert_eq!(view_events(&outs, host, &w.s).len(), 1);
    assert_eq!(view_events(&outs, d, &w.s).len(), 1);
    // And its camera and pointer on the World map (`globeLive.ts`).
    let outs = w.send(v, view(ViewKind::ViewClock, vec![], r#"{"k":"globe","t":1,"c":[42,42,0,7,0,1]}"#));
    assert_eq!(ack_code(&outs, v, &w.s), Some(proto::Err::Ok));
    assert_eq!(view_events(&outs, host, &w.s).len(), 1);
    assert_eq!(view_events(&outs, d, &w.s).len(), 1);
    // Asking, answering and "send me your view" stay a viewer's.
    let outs = w.send(v, view(ViewKind::ViewWant, vec![host_id], "{}"));
    assert_eq!(view_events(&outs, host, &w.s).len(), 1);
    let outs = w.send(v, view(ViewKind::ViewAsk, vec![], "{}"));
    assert_eq!(ack_code(&outs, v, &w.s), Some(proto::Err::Ok));
    assert_eq!(view_events(&outs, host, &w.s).len(), 1);
    let outs = w.send(v, view(ViewKind::ViewState, vec![d_id], "{}"));
    assert_eq!(view_events(&outs, d, &w.s).len(), 1);
    // Someone looking through the viewer's eyes gets its changes, nobody else; stopping ends that.
    w.send(d, view(ViewKind::ViewWant, vec![v_id], r#"{"watch":true}"#));
    let outs = w.send(v, view(ViewKind::ViewChange, vec![], "{}"));
    assert_eq!(ack_code(&outs, v, &w.s), Some(proto::Err::Ok));
    assert_eq!(view_events(&outs, d, &w.s).len(), 1);
    assert!(view_events(&outs, host, &w.s).is_empty());
    w.send(d, view(ViewKind::ViewWant, vec![v_id], r#"{"stop":true}"#));
    let outs = w.send(v, view(ViewKind::ViewChange, vec![d_id], "{}"));
    assert_eq!(ack_code(&outs, v, &w.s), Some(proto::Err::Forbidden));
    assert!(view_events(&outs, d, &w.s).is_empty());
    // A watcher that left watches no more.
    w.send(d, view(ViewKind::ViewWant, vec![v_id], r#"{"watch":true}"#));
    w.s.disconnect(d, w.now);
    let outs = w.send(v, view(ViewKind::ViewChange, vec![], "{}"));
    assert_eq!(ack_code(&outs, v, &w.s), Some(proto::Err::Forbidden));
    // Given a role that may, its changes reach everyone again.
    w.send(host, admin(AdminKind::SetRole, v_id, Role::Draw));
    let outs = w.send(v, view(ViewKind::ViewChange, vec![], "{}"));
    assert_eq!(ack_code(&outs, v, &w.s), Some(proto::Err::Ok));
    assert_eq!(view_events(&outs, host, &w.s).len(), 1);
}

#[test]
fn pong_carries_the_server_clock() {
    let mut w = World::new(false);
    let (host, _) = w.host();
    let outs = w.send(host, client_msg::Body::Ping(proto::Ping { t: 5.0 }));
    let pong = bodies(&outs, host, &w.s).into_iter().find_map(|b| match b {
        server_msg::Body::Pong(p) => Some(p),
        _ => None,
    });
    let p = pong.expect("pong");
    assert_eq!(p.t, 5.0);
    assert_eq!(p.server_ms, w.now);
}

#[test]
fn a_team_behind_one_address_gets_in_with_no_fixed_member_cap() {
    // The defaults: no fixed number of members; flood protection per address for those not in yet.
    let cfg = Config { cost: Cost::TEST, ..Config::default() };
    assert_eq!(cfg.max_clients, 0);
    let mut s = Session::new(cfg, "h".repeat(64));
    s.set_password_hash(Some(auth::hash_password(PW, Cost::TEST)));
    s.connect(1, ip(1), 0).unwrap();
    s.hello_checked(1, &Hello { proto: 1, name: "Host".into(), host_token: "h".repeat(64), ..Default::default() }, 0);
    let host = s.member_of(1).unwrap();
    // Forty colleagues behind one office address, by password through the waiting room, a few at a time.
    let office = ip(77);
    let mut c = 10u64;
    let mut admitted = 0;
    let mut t = 0i64;
    while admitted < 40 {
        // A host lets people in at a person's pace (its actions have a budget a second).
        t += 2_000;
        let mut waiting = Vec::new();
        for _ in 0..3 {
            c += 1;
            s.connect(c, office, t).unwrap();
            let outs = s.hello_checked(c, &hello(&format!("m{c}")), t);
            if let Some(w) = bodies(&outs, c, &s).into_iter().find_map(|b| match b {
                server_msg::Body::Waiting(w) => Some(w.you),
                _ => None,
            }) {
                waiting.push(w);
            }
        }
        // A fourth at once from the same address waits for its turn: flood protection holds for those not in yet.
        c += 1;
        s.connect(c, office, t).unwrap();
        let outs = s.hello_checked(c, &hello(&format!("m{c}")), t);
        assert!(bodies(&outs, c, &s).iter().any(|b| matches!(b, server_msg::Body::Denied(d) if d.code == proto::Err::Full as i32)));
        s.disconnect(c, t);
        assert_eq!(waiting.len(), 3);
        for w in waiting {
            let outs = s.message(1, ClientMsg { rid: 7, body: Some(admin(AdminKind::Admit, w, Role::Viewer)) }, 100, t);
            assert_eq!(ack_code(&outs, 1, &s), Some(proto::Err::Ok));
            admitted += 1;
        }
    }
    assert!(s.joined_count() >= 41, "{}", s.joined_count());
    let _ = host;
}

#[test]
fn big_rooms_thin_presence_and_send_only_who_moved() {
    let mut w = World::new(false);
    let (host, _) = w.host();
    let mut members = Vec::new();
    for i in 0..60u8 {
        members.push(w.member(host, &format!("m{i}"), Role::Viewer, 10 + i).0);
    }
    let moving = |w: &mut World, conns: &[ConnId]| {
        for &c in conns {
            w.send(c, client_msg::Body::Presence(Presence { pose: Some(pose()), tab: "heat".into(), ..Default::default() }));
        }
    };
    // Everyone moving every tick: 61 members, a frame every second tick at most, never more than 61 poses in one.
    let mut frames = 0;
    let mut most = 0;
    for _ in 0..20 {
        moving(&mut w, &members);
        if let (Some(ServerMsg { body: Some(server_msg::Body::Presence(f)) }), _) = w.s.tick(w.now) {
            frames += 1;
            most = most.max(f.items.len());
        }
    }
    assert!(frames <= 12, "{frames} frames in 20 ticks");
    assert!(most <= 61);
    // Only one moving (the others still): its pose alone, except in the once-a-second whole frame.
    let mut small = 0;
    for _ in 0..20 {
        moving(&mut w, &members[..1]);
        if let (Some(ServerMsg { body: Some(server_msg::Body::Presence(f)) }), _) = w.s.tick(w.now) {
            if f.items.len() == 1 {
                small += 1;
            }
        }
    }
    assert!(small >= 6, "{small} frames with only the one who moved");
}

/// The host's server started again (the app restarted or crashed, 2026-12-20: the friend was gone): the kept
/// session (`Session::kept`) taken up again lets an admitted member back by its resume token with its role, an
/// invite still holds, a banned one stays out, and a kicked one is not among them.
#[test]
fn a_kept_session_lets_its_members_back_after_a_restart() {
    let mut w = World::new(true);
    let (host, _) = w.host();
    let (c, m) = w.member(host, "Ann", Role::Draw, 2);
    let resume = w.s.kept(w.now).members.iter().find(|x| x.id == m).unwrap().resume.clone();
    let (ce, me) = w.member(host, "Eve", Role::Viewer, 3);
    w.send(host, admin(AdminKind::Kick, me, Role::Unspecified));
    w.s.disconnect(ce, w.now);
    let outs = w.send(host, client_msg::Body::Invite(InviteNew { role: Role::Draw as i32, uses: 2, ttl_ms: 3_600_000, label: "Ben".into() }));
    let token = bodies(&outs, host, &w.s)
        .into_iter()
        .find_map(|b| if let server_msg::Body::Invite(i) = b { Some(i.token) } else { None })
        .unwrap();
    let (cb, mb) = w.member(host, "Bad", Role::Viewer, 5);
    w.send(host, client_msg::Body::Admin(AdminAction { kind: AdminKind::Ban as i32, target: mb, duration_ms: 0, ..Default::default() }));
    w.s.disconnect(cb, w.now);
    w.s.disconnect(c, w.now);
    let kept = w.s.kept(w.now);
    // Through JSON, as the core keeps it in its file.
    let kept: heat3d_session::session::Kept = serde_json::from_str(&serde_json::to_string(&kept).unwrap()).unwrap();
    assert!(kept.members.iter().all(|x| x.id != me), "the kicked one is not kept");

    // The new server: a new host token, the kept session taken up again.
    let mut w2 = World::new(true);
    w2.now = w.now + 30_000;
    w2.s.restore(kept, w2.now);
    let (_h2, _) = w2.host();
    let c2 = w2.conn(2);
    let outs = w2.s.hello_checked(c2, &Hello { proto: 1, name: "Ann".into(), resume: resume.clone(), client_key: "key-Ann".into(), ..Default::default() }, w2.now);
    assert!(
        bodies(&outs, c2, &w2.s).iter().any(|b| matches!(b, server_msg::Body::Welcome(x) if x.you == m && x.role == Role::Draw as i32)),
        "Ann is back with her place and role"
    );
    // The invite holds for someone new.
    let c3 = w2.conn(6);
    let outs = w2.s.hello_checked(c3, &Hello { proto: 1, name: "Ben".into(), invite: token, client_key: "key-Ben".into(), ..Default::default() }, w2.now);
    assert!(bodies(&outs, c3, &w2.s).iter().any(|b| matches!(b, server_msg::Body::Welcome(_))));
    // The banned one stays out; a resume token from another browser brings nobody back.
    let c4 = w2.conn(5);
    let outs = w2.s.hello_checked(c4, &hello("Bad"), w2.now);
    assert!(bodies(&outs, c4, &w2.s).iter().any(|b| matches!(b, server_msg::Body::Denied(d) if d.code == proto::Err::Banned as i32)));
    let c5 = w2.conn(7);
    let outs = w2.s.hello_checked(c5, &Hello { proto: 1, name: "X".into(), resume, client_key: "key-other".into(), ..Default::default() }, w2.now);
    assert!(bodies(&outs, c5, &w2.s).iter().any(|b| matches!(b, server_msg::Body::Denied(_))));
}

/// A kept session waits for the host after a restart: until then its invite, its password and a member's way back let
/// nobody in (`Kept::host_only`); once the host goes on they hold again, beside what was made meanwhile.
#[test]
fn a_kept_session_lets_nobody_in_before_the_host_goes_on() {
    let mut w = World::new(true);
    let (host, _) = w.host();
    let invite = |w: &mut World, host, label: &str| {
        let outs = w.send(host, client_msg::Body::Invite(InviteNew { role: Role::Draw as i32, uses: 1, ttl_ms: 3_600_000, label: label.into() }));
        bodies(&outs, host, &w.s).into_iter().find_map(|b| if let server_msg::Body::Invite(i) = b { Some(i.token) } else { None }).unwrap()
    };
    assert!(w.s.kept(w.now).lets_in(w.now), "by its password");
    let mut alone = World::new(true);
    alone.s.set_password_hash(None);
    alone.host();
    assert!(!alone.s.kept(alone.now).lets_in(alone.now), "the host alone: nothing to ask about");
    let old_link = invite(&mut w, host, "Ben");
    let (_, m) = w.member(host, "Ann", Role::Draw, 2);
    let kept = w.s.kept(w.now);
    let resume = kept.members.iter().find(|x| x.id == m).unwrap().resume.clone();
    assert!(kept.lets_in(w.now));
    assert!(!kept.host_only().lets_in(w.now));

    let mut w2 = World::new(true);
    w2.now = w.now + 30_000;
    w2.s.restore(kept.host_only(), w2.now);
    let (h2, _) = w2.host();
    let new_link = invite(&mut w2, h2, "Cy");
    let ann = Hello { proto: 1, name: "Ann".into(), resume, client_key: "key-Ann".into(), ..Default::default() };
    let by = |link: &str, name: &str| Hello { proto: 1, name: name.into(), invite: link.into(), client_key: format!("key-{name}"), ..Default::default() };
    let come = |w: &mut World, n: u8, h: &Hello| {
        let c = w.conn(n);
        let outs = w.s.hello_checked(c, h, w.now);
        let welcome = bodies(&outs, c, &w.s).iter().any(|b| matches!(b, server_msg::Body::Welcome(_)));
        // Before the host's word no "no" either: told so, a member's viewer gives up its way back.
        assert!(welcome || bodies(&outs, c, &w.s).is_empty() && closed(&outs, c).is_some());
        w.s.disconnect(c, w.now);
        welcome
    };
    assert!(!come(&mut w2, 2, &ann), "a member of before");
    assert!(!come(&mut w2, 3, &by(&old_link, "Ben")), "a link of before");

    let outs = w2.s.go_on(kept, w2.now);
    assert!(bodies(&outs, h2, &w2.s).iter().any(|b| matches!(b, server_msg::Body::Invites(l) if l.invites.len() == 2)), "the host sees both links");
    assert!(come(&mut w2, 2, &ann));
    assert!(come(&mut w2, 3, &by(&old_link, "Ben")));
    assert!(come(&mut w2, 4, &by(&new_link, "Cy")), "made meanwhile");

    // Ended instead: the one running now is open to people, and what it keeps does not wait.
    let mut w3 = World::new(true);
    w3.s.restore(w.s.kept(w.now).host_only(), w3.now);
    assert!(w3.s.kept(w3.now).waits);
    w3.s.go_on(Default::default(), w3.now);
    assert!(!w3.s.kept(w3.now).waits);
    let c = w3.conn(5);
    let outs = w3.s.hello_checked(c, &ann, w3.now);
    assert!(bodies(&outs, c, &w3.s).iter().any(|b| matches!(b, server_msg::Body::Denied(d) if d.code == proto::Err::NotFound as i32)), "its members are gone");
}

/// The host ends the session: members and whoever waits hear that it is over, so their viewers do not keep trying to
/// come back to a server that is gone (seen 2026-12-31). A connection that never said who it is hears nothing.
#[test]
fn everyone_hears_that_the_session_ended() {
    let mut w = World::new(true);
    let (host, _) = w.host();
    let (member, _) = w.member(host, "Alice", Role::Viewer, 2);
    let waiting = w.conn(3);
    w.s.hello_checked(waiting, &hello("Bob"), w.now);
    let silent = w.conn(4);
    let outs = w.s.end();
    for c in [host, member, waiting] {
        assert!(bodies(&outs, c, &w.s).iter().any(|b| matches!(b, server_msg::Body::Closed(x) if x.reason == CloseReason::Shutdown as i32)), "{c}");
        assert_eq!(closed(&outs, c), Some(CloseReason::Shutdown), "{c}");
    }
    assert!(bodies(&outs, silent, &w.s).is_empty() && closed(&outs, silent).is_none());
}

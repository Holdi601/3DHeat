//! A session as pure logic: connections come and go, send messages, and the
//! session answers with what to send to whom and whom to cut off. No
//! sockets, no clock of its own (every call takes `now_ms`), so every rule is
//! tested without a network (see the tests below and `tests/`).
//!
//! The host is the authority. Every message is checked: the sender's state
//! (joined or not), role, mute, budget, and the message's shape and values.
//! The shared layers are documents changed by batches of operations, which
//! the session numbers (`seq`) and sends to everyone, the sender too: the
//! sender's copy is the confirmation, and every member applies the batches
//! in the same order, so all end with the same state.

use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::net::IpAddr;

use crate::auth::{self, Cost, Lockout};
use crate::doc::{self, Doc, OpError};
use crate::fog;
use crate::limits::Budgets;
use crate::proto::{
    self, client_msg, server_msg, Ack, AdminAction, AdminKind, Ban, BanList, Batch, ClientMsg,
    CloseReason, Dataset, Denied, DocState, FollowMode, FollowSet, FollowState, Hello, InviteList,
    InviteMade, InviteNew, LookEvent, LookHere, Member as MemberMsg, Notice, NoticeKind, Pong,
    Pose, Presence, PresenceFrame, PresenceOf, Role, Roster, Sequenced, ServerMsg, SessionInfo,
    SeatSet, SettingsSet, Snapshot, ViewEvent, ViewKind, ViewSync, Waiter as WaiterMsg, Waiting, WaitingList,
    Welcome,
};
use crate::roles::{self, at_least};
use crate::text;

pub type ConnId = u64;
pub type MemberId = u32;

/// The protocol version this server speaks.
pub const PROTO: u32 = 1;
/// Messages refused for the message budget before the client is cut off.
const STRIKES_MAX: u32 = 50;
/// Batches kept for members coming back after a short drop.
const LOG_KEEP: usize = 10_000;
/// A view sync message's JSON, at most (the frame is 64 KiB).
pub const VIEW_JSON_BYTES: usize = 48 * 1024;

/// What a member says whose viewer draws every game the right way round (`src/data/frames.ts`).
pub const FRAME_MARK: &str = "right-handed";
/// The host's room (`src/session/room.ts`), and its field that names the game on screen when that is
/// one older viewers draw in mirror image.
const ROOM_DOC: &str = "host-room";
const ROOM_TURNED: &str = "turned";

/// Batch ids remembered, so a batch sent again is applied once.
const SEEN_KEEP: usize = 20_000;
/// Connections waiting for their hello, at most: in all, and from one address.
pub const PENDING_MAX: usize = 256;
pub const PENDING_PER_ADDR: usize = 8;

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct Config {
    pub name: String,
    /// Members at most; 0: no fixed number (the connection limit and the per-member budgets bound it).
    pub max_clients: usize,
    /// Clients from one address not let in yet (waiting room, a password join), at most: flood protection.
    pub max_per_addr: usize,
    /// Members from one address once in (by an invite link, admitted, the password): a team behind one office
    /// or home address all get in.
    #[serde(default = "members_per_addr")]
    pub max_members_per_addr: usize,
    pub waiting_room: bool,
    pub tls: bool,
    pub exposed: bool,
    pub cost: Cost,
    /// How long a member who dropped keeps their place, milliseconds.
    pub grace_ms: i64,
    /// Clients in the waiting room at most (the host's and invited members' way in stays open).
    pub max_waiting: usize,
    /// The shared documents' size at most, bytes of JSON (all members together).
    pub max_state_bytes: usize,
}

fn members_per_addr() -> usize {
    256
}

/// From this many members on, presence frames are thinned: each member's pose goes out at most every
/// `members / BIG_ROOM` ticks (ten a second below it), so the traffic grows with the room, not its square.
pub const BIG_ROOM: usize = 24;

impl Default for Config {
    fn default() -> Self {
        Self {
            name: "3DHeat session".into(),
            max_clients: 0,
            max_per_addr: 3,
            max_members_per_addr: members_per_addr(),
            waiting_room: true,
            tls: false,
            exposed: false,
            cost: Cost::STRONG,
            grace_ms: 120_000,
            max_waiting: 64,
            max_state_bytes: 64 * 1024 * 1024,
        }
    }
}

/// Who a message goes to.
#[derive(Clone, Debug, PartialEq)]
pub enum Target {
    Conn(ConnId),
    /// Every joined member's connection.
    Joined,
    /// Admins and the host.
    Admins,
    Members(Vec<MemberId>),
}

#[derive(Clone, Debug, PartialEq)]
pub enum Out {
    Send(Target, ServerMsg),
    Close(ConnId, CloseReason),
    /// The host set a new password: hash it off the session's lock and hand the hash to `set_password_hash`.
    HashPassword(String),
    /// A line for the audit log (JSON; never a password or a token).
    Audit(String),
}

/// An audit line: what happened, when, and its details.
fn audit(now_ms: i64, event: &str, mut fields: serde_json::Value) -> Out {
    if let Some(o) = fields.as_object_mut() {
        o.insert("t".into(), now_ms.into());
        o.insert("event".into(), event.into());
    }
    Out::Audit(fields.to_string())
}

#[derive(Clone, Debug)]
enum ConnState {
    New,
    Waiting(MemberId),
    Joined(MemberId),
}

#[derive(Clone, Debug)]
struct Conn {
    addr: String,
    loopback: bool,
    state: ConnState,
    budgets: Budgets,
    /// What the client signs with its key to join.
    nonce: [u8; 32],
    /// Its hello's frame (`Hello::frame`), a member's once it is in.
    frame: String,
}

#[derive(Clone, Debug)]
struct Member {
    id: MemberId,
    name: String,
    role: Role,
    /// The browser's key: 64 hex digits when proven by a signature, `u:...` when only named.
    client_key: String,
    resume: String,
    conn: Option<ConnId>,
    /// The address it last connected from (its bans hold that too), and whether that was this machine.
    addr: String,
    loopback: bool,
    /// Some(0): for good; Some(t): until t.
    muted_until: Option<i64>,
    left_at: i64,
    presence: Option<Presence>,
    dirty: bool,
    /// The side they play (empty: none picked) and whether they see the whole mission (`fog.rs`).
    side: String,
    maker: bool,
    /// Members looking through this one's eyes (a view `want` with `watch`): a viewer's view changes reach only them.
    watchers: BTreeSet<MemberId>,
    /// Which way round its viewer draws (`Hello::frame`), and whether it has the shared state: false while
    /// that is held back from it (`held`).
    frame: String,
    whole: bool,
}

#[derive(Clone, Debug)]
struct WaiterState {
    name: String,
    client_key: String,
    since: i64,
}

#[derive(Clone, Debug)]
struct BanEntry {
    id: u64,
    name: String,
    client_key: String,
    addr: Option<String>,
    /// 0: for good.
    until: i64,
}

#[derive(Clone, Debug)]
struct Invite {
    id: u64,
    token: String,
    role: Role,
    uses: u32,
    expires: i64,
    label: String,
    /// The keys that joined with it: each may come back with it while it holds, without using it up.
    redeemed: Vec<String>,
}

pub struct Session {
    pub cfg: Config,
    password: Option<String>,
    /// What was kept from before waits for the host (`Kept::host_only`, `go_on`).
    waits: bool,
    host_token: String,
    conns: HashMap<ConnId, Conn>,
    members: BTreeMap<MemberId, Member>,
    waiters: BTreeMap<MemberId, WaiterState>,
    next_member: MemberId,
    bans: Vec<BanEntry>,
    next_ban: u64,
    invites: Vec<Invite>,
    next_invite: u64,
    lockout: Lockout,
    docs: BTreeMap<String, Doc>,
    /// The heat shown before the one now, and until when members may still read it (`note_heat`).
    heat_now: String,
    heat_before: Option<(String, i64)>,
    room: usize,
    seq: u64,
    log: VecDeque<Sequenced>,
    seen: HashMap<String, u64>,
    seen_order: VecDeque<String>,
    follow: FollowState,
    dataset: Option<Dataset>,
    /// The host shows a game older viewers draw in mirror image (its room says so, `ROOM_TURNED`).
    turned: bool,
    next_look: u64,
    gone: Vec<MemberId>,
    /// Clock ticks so far, and whether anyone moved since the last whole presence frame.
    ticks: u64,
    moved_since_full: bool,
    /// The documents' JSON size, an estimate from above (exact after each recount).
    state_bytes: usize,
    /// Bytes of operations a second the whole session takes in: every batch goes out to everyone.
    op_bytes: crate::limits::Bucket,
}

/// How long members may read the last heat once the host shows another.
pub const HEAT_GRACE_MS: i64 = 10_000;

fn msg(body: server_msg::Body) -> ServerMsg {
    ServerMsg { body: Some(body) }
}

fn ack(conn: ConnId, rid: u32, code: proto::Err, retry_ms: u32) -> Out {
    Out::Send(
        Target::Conn(conn),
        msg(server_msg::Body::Ack(Ack {
            rid,
            code: code as i32,
            retry_ms,
        })),
    )
}

fn denied(conn: ConnId, code: proto::Err, retry_ms: u32) -> Vec<Out> {
    vec![
        Out::Send(
            Target::Conn(conn),
            msg(server_msg::Body::Denied(Denied {
                code: code as i32,
                retry_ms,
            })),
        ),
        Out::Close(conn, CloseReason::CloseUnspecified),
    ]
}

/// A message as a member gets it from whom the shared places and data are held back: None when it says nothing of
/// them, `Some(None)` when nothing of it is left.
fn without_places(b: &server_msg::Body) -> Option<Option<server_msg::Body>> {
    use server_msg::Body as B;
    match b {
        B::Op(s) => {
            let mut s = s.clone();
            if let Some(b) = s.batch.as_mut() {
                b.ops.clear();
            }
            Some(Some(B::Op(s)))
        }
        B::Snapshot(s) => Some(Some(B::Snapshot(Snapshot { seq: s.seq, docs: vec![] }))),
        B::Presence(f) => Some((!f.gone.is_empty()).then(|| B::Presence(PresenceFrame { items: vec![], gone: f.gone.clone() }))),
        B::View(_) | B::Look(_) => Some(None),
        B::Info(i) if i.dataset.is_some() => Some(Some(B::Info(SessionInfo { dataset: None, ..i.clone() }))),
        _ => None,
    }
}

/// Whether a pose is one a camera can have.
fn pose_ok(p: &Pose) -> bool {
    let v = |v: &Option<proto::Vec3>| {
        v.as_ref()
            .is_some_and(|v| text::coord(v.x) && text::coord(v.y) && text::coord(v.z))
    };
    v(&p.position)
        && v(&p.forward)
        && p.fov.is_finite()
        && p.fov > 0.0
        && p.fov < 180.0
        && p.aspect.is_finite()
        && p.aspect > 0.0
        && p.aspect <= 20.0
        && p.ortho_height.is_finite()
        && p.ortho_height >= 0.0
        && (p.ortho_height as f64) <= text::WORLD_LIMIT
}

fn short_id(s: &str) -> bool {
    s.is_empty() || text::ident(s, 24)
}

/// A member's list of what it lacks of the host's room: at most 32 short ids, comma-separated.
fn lacks_ok(s: &str) -> bool {
    s.is_empty() || (s.len() <= 32 * 25 && s.split(',').count() <= 32 && s.split(',').all(|x| text::ident(x, 24)))
}

fn hexish(s: &str, max: usize) -> bool {
    s.len() <= max && s.bytes().all(|b| b.is_ascii_hexdigit())
}

impl Session {
    pub fn new(cfg: Config, host_token: String) -> Self {
        Self {
            cfg,
            password: None,
            waits: false,
            host_token,
            conns: HashMap::new(),
            members: BTreeMap::new(),
            waiters: BTreeMap::new(),
            next_member: 1,
            bans: Vec::new(),
            next_ban: 1,
            invites: Vec::new(),
            next_invite: 1,
            lockout: Lockout::default(),
            docs: BTreeMap::new(),
            heat_now: String::new(),
            heat_before: None,
            room: doc::MAX_ENTITIES,
            seq: 0,
            log: VecDeque::new(),
            seen: HashMap::new(),
            seen_order: VecDeque::new(),
            follow: FollowState::default(),
            dataset: None,
            turned: false,
            next_look: 1,
            gone: Vec::new(),
            ticks: 0,
            moved_since_full: false,
            state_bytes: 0,
            op_bytes: crate::limits::Bucket::new(4.0 * 1024.0 * 1024.0, 1024.0 * 1024.0, 0),
        }
    }

    pub fn host_token(&self) -> &str {
        &self.host_token
    }

    pub fn is_host_token(&self, t: &str) -> bool {
        auth::same_token(t, &self.host_token)
    }

    pub fn set_password_hash(&mut self, phc: Option<String>) -> Vec<Out> {
        self.password = phc;
        let out = vec![self.info_to(Target::Joined)];
        self.hold_back(out)
    }

    /// The password's hash, when a hello needs it checked (none, an invite,
    /// a resume or the host's token do not).
    pub fn password_to_check(&self, h: &Hello) -> Option<String> {
        if !h.host_token.is_empty() || !h.resume.is_empty() || !h.invite.is_empty() {
            return None;
        }
        self.password.clone()
    }

    /// Milliseconds the address of `conn` is locked out for, or 0.
    pub fn locked(&self, conn: ConnId, now_ms: i64) -> i64 {
        self.conns
            .get(&conn)
            .map(|c| self.lockout.locked(&c.addr, now_ms))
            .unwrap_or(0)
    }

    /// The address key of a connection (empty when unknown).
    pub fn addr_of(&self, conn: ConnId) -> String {
        self.conns.get(&conn).map(|c| c.addr.clone()).unwrap_or_default()
    }

    /// Turns a hello away for now (too many password checks waiting): not a failed login.
    pub fn busy(&mut self, conn: ConnId, retry_ms: u32) -> Vec<Out> {
        denied(conn, proto::Err::RateLimited, retry_ms)
    }

    /// Whether logins are flooded: the server then waits a moment before each check.
    pub fn flooded(&mut self, now_ms: i64) -> bool {
        self.lockout.flooded(now_ms)
    }

    pub fn joined_count(&self) -> usize {
        self.members.values().filter(|m| m.conn.is_some()).count()
    }

    /// The connection of a joined member, for tests and the server.
    pub fn conn_of(&self, m: MemberId) -> Option<ConnId> {
        self.members.get(&m).and_then(|m| m.conn)
    }

    pub fn member_of(&self, conn: ConnId) -> Option<MemberId> {
        match self.conns.get(&conn)?.state {
            ConnState::Joined(m) => Some(m),
            _ => None,
        }
    }

    pub fn role_of_conn(&self, conn: ConnId) -> Option<Role> {
        self.member_of(conn)
            .and_then(|m| self.members.get(&m))
            .map(|m| m.role)
    }

    /// The joined member whose token this is, and its role (a member service's caller).
    pub fn member_by_token(&self, t: &str) -> Option<(MemberId, Role)> {
        if t.is_empty() {
            return None;
        }
        self.members
            .values()
            .find(|m| m.conn.is_some() && auth::same_token(&m.resume, t))
            .map(|m| (m.id, m.role))
    }

    /// Whether a token may fetch published assets: a joined member's (not while they are held back from it), or the host's.
    pub fn asset_token_ok(&self, t: &str) -> bool {
        !t.is_empty()
            && (self.is_host_token(t)
                || self
                    .members
                    .values()
                    .any(|m| m.conn.is_some() && auth::same_token(&m.resume, t) && !self.held(m.id)))
    }

    /// The heat members may read now: the one the host shows, and the one before it for a moment.
    pub fn heat_shown(&self, now_ms: i64) -> Vec<&str> {
        let before = self.heat_before.as_ref().filter(|(_, until)| now_ms < *until).map(|(k, _)| k.as_str());
        Some(self.heat_now.as_str()).filter(|k| !k.is_empty()).into_iter().chain(before).collect()
    }

    /// The heat the host shows changed (its document). Another one: members still draw the last while the next one
    /// loads (`HEAT_GRACE_MS`). None: the sharing ends at once.
    fn note_heat(&mut self, now_ms: i64) {
        let key = self.docs.get(roles::HEAT_DOC).and_then(|d| d.meta.get("key")).and_then(|k| k.as_str()).unwrap_or("");
        let fit = !key.is_empty() && key.len() <= 128 && key.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.:".contains(&b));
        let key = if fit { key.to_string() } else { String::new() };
        if key == self.heat_now {
            return;
        }
        let last = std::mem::replace(&mut self.heat_now, key);
        self.heat_before = (!last.is_empty() && !self.heat_now.is_empty()).then_some((last, now_ms + HEAT_GRACE_MS));
    }

    // ------------------------------------------------------------ connecting

    /// A new connection from `ip`, before its hello: it gets the challenge its
    /// key signs. A connection holds no place in the session until its hello
    /// (members and the waiting room are counted there), so sockets opened
    /// and left idle cannot keep anyone out; only so many may be waiting for
    /// their hello, from one address and in all.
    pub fn connect(&mut self, conn: ConnId, ip: IpAddr, now_ms: i64) -> Result<Vec<Out>, proto::Err> {
        let addr = auth::addr_key(ip);
        let loopback = match ip {
            IpAddr::V4(v) => v.is_loopback(),
            IpAddr::V6(v) => v.is_loopback() || v.to_ipv4_mapped().is_some_and(|x| x.is_loopback()),
        };
        let pending = self.conns.values().filter(|c| matches!(c.state, ConnState::New));
        let (mut all, mut here) = (0usize, 0usize);
        for c in pending {
            all += 1;
            here += (c.addr == addr) as usize;
        }
        if all >= PENDING_MAX || (!loopback && here >= PENDING_PER_ADDR) {
            return Err(proto::Err::Full);
        }
        let nonce = auth::nonce();
        self.conns.insert(
            conn,
            Conn {
                addr,
                loopback,
                state: ConnState::New,
                budgets: Budgets::new(now_ms),
                nonce,
                frame: String::new(),
            },
        );
        Ok(vec![Out::Send(
            Target::Conn(conn),
            msg(server_msg::Body::Challenge(proto::Challenge {
                nonce: nonce.to_vec(),
            })),
        )])
    }

    /// Whether a connection is in the session or its waiting room.
    pub fn placed(&self, conn: ConnId) -> bool {
        self.conns
            .get(&conn)
            .is_some_and(|c| !matches!(c.state, ConnState::New))
    }

    /// The host ended the session for good: everyone in it or waiting is told so (their viewers stop trying to come back).
    pub fn end(&mut self) -> Vec<Out> {
        let mut out = Vec::new();
        for (&c, cs) in self.conns.iter_mut() {
            if matches!(cs.state, ConnState::New) {
                continue;
            }
            cs.state = ConnState::New;
            out.push(Out::Send(Target::Conn(c), msg(server_msg::Body::Closed(proto::Closed { reason: CloseReason::Shutdown as i32 }))));
            out.push(Out::Close(c, CloseReason::Shutdown));
        }
        out
    }

    /// Connections in the session (waiting or joined) from `addr`.
    /// Clients from `addr` not let in yet (in the waiting room).
    fn waiting_from(&self, addr: &str) -> usize {
        self.conns
            .values()
            .filter(|c| c.addr == addr && matches!(c.state, ConnState::Waiting(_)))
            .count()
    }

    /// Members from `addr`, in.
    fn joined_from(&self, addr: &str) -> usize {
        self.conns
            .values()
            .filter(|c| c.addr == addr && !matches!(c.state, ConnState::New | ConnState::Waiting(_)))
            .count()
    }

    /// The session has as many members as the host allowed (none when the host set no number).
    fn full(&self) -> bool {
        self.cfg.max_clients > 0 && self.joined_count() >= self.cfg.max_clients
    }

    fn banned(&self, name: &str, key: &str, addr: &str, loopback: bool, now_ms: i64) -> bool {
        let lname = name.to_lowercase();
        self.bans.iter().any(|b| {
            (b.until == 0 || b.until > now_ms)
                && ((!key.is_empty() && b.client_key == key)
                    || (!loopback && b.addr.as_deref() == Some(addr))
                    || (!lname.is_empty() && b.name.to_lowercase() == lname))
        })
    }

    /// The first message of a connection. `password_ok` is the result of
    /// checking `password_to_check` (None when none was asked).
    pub fn hello(
        &mut self,
        conn: ConnId,
        h: &Hello,
        password_ok: Option<bool>,
        now_ms: i64,
    ) -> Vec<Out> {
        let Some(c) = self.conns.get(&conn) else {
            return vec![];
        };
        if !matches!(c.state, ConnState::New) || h.proto != PROTO {
            return denied(conn, proto::Err::Protocol, 0);
        }
        let (addr, loopback, nonce) = (c.addr.clone(), c.loopback, c.nonce);
        if let Some(c) = self.conns.get_mut(&conn) {
            c.frame = if h.frame == FRAME_MARK { h.frame.clone() } else { String::new() };
        }
        let locked = self.lockout.locked(&addr, now_ms);
        if locked > 0 {
            return denied(
                conn,
                proto::Err::LockedOut,
                locked.min(u32::MAX as i64) as u32,
            );
        }
        // The browser's key: proven by its signature of this connection's
        // nonce, or only named (kept apart, `u:`).
        let key = if !h.key_pub.is_empty() || !h.key_sig.is_empty() {
            match auth::verify_join(&h.key_pub, &h.key_sig, &nonce) {
                Some(k) => k,
                None => {
                    self.lockout.fail(&addr, now_ms);
                    let mut out = denied(conn, proto::Err::BadMessage, 0);
                    out.push(audit(now_ms, "auth_failed", serde_json::json!({ "how": "key", "addr": addr })));
                    return out;
                }
            }
        } else {
            if h.client_key.len() > 64 || !(h.client_key.is_empty() || text::ident(&h.client_key, 64)) {
                return denied(conn, proto::Err::BadMessage, 0);
            }
            auth::unproven_key(&h.client_key)
        };
        let fallback = format!("Guest {}", self.next_member);
        let name = text::name(&h.name, &fallback);

        // The host, by the token only it has; always let in, however full.
        if !h.host_token.is_empty() {
            if !self.is_host_token(&h.host_token) {
                self.lockout.fail(&addr, now_ms);
                let mut out = denied(conn, proto::Err::BadPassword, 0);
                out.push(audit(now_ms, "auth_failed", serde_json::json!({ "how": "host_token", "addr": addr })));
                return out;
            }
            let existing = self
                .members
                .values()
                .find(|m| m.role == Role::Host)
                .map(|m| m.id);
            let id = match existing {
                Some(id) => id,
                None => self.add_member(name.clone(), Role::Host, key.clone()),
            };
            if let Some(m) = self.members.get_mut(&id) {
                m.name = name.clone();
                if !key.is_empty() {
                    m.client_key = key;
                }
            }
            let mut out = self.attach(conn, id, h.since_seq, true, now_ms);
            out.push(audit(now_ms, "join", serde_json::json!({ "member": id, "name": name, "role": "host", "via": "host_token", "addr": addr })));
            return out;
        }
        // The session from before waits for the host's word: nobody else is in or out yet. No answer at all, so a member
        // keeps its place and tries again (told "not found" it would give its way back up).
        if self.waits {
            return vec![Out::Close(conn, CloseReason::CloseUnspecified)];
        }
        // Coming back: the resume token, from the browser that was given it.
        if !h.resume.is_empty() {
            let found = self
                .members
                .values()
                .find(|m| m.role != Role::Host && auth::same_token(&m.resume, &h.resume))
                .map(|m| (m.id, m.name.clone(), m.client_key.clone()));
            return match found {
                // A token replayed from another browser does not bring its member back.
                Some((_, _, k)) if k != key => {
                    self.lockout.fail(&addr, now_ms);
                    let mut out = denied(conn, proto::Err::NotFound, 0);
                    out.push(audit(now_ms, "auth_failed", serde_json::json!({ "how": "resume_other_key", "addr": addr })));
                    out
                }
                Some((id, n, k)) if !self.banned(&n, &k, &addr, loopback, now_ms) => {
                    self.attach(conn, id, h.since_seq, true, now_ms)
                }
                Some(_) => denied(conn, proto::Err::Banned, 0),
                // Gone (kicked, or away too long): a fresh hello.
                None => denied(conn, proto::Err::NotFound, 0),
            };
        }
        if self.banned(&name, &key, &addr, loopback, now_ms) {
            let mut out = denied(conn, proto::Err::Banned, 0);
            out.push(audit(now_ms, "banned_refused", serde_json::json!({ "name": name, "addr": addr })));
            return out;
        }
        if self.joined_from(&addr) >= self.cfg.max_members_per_addr {
            return denied(conn, proto::Err::Full, 5000);
        }
        // An invite: its role, past the waiting room. A key that joined with
        // it may come back with it while it holds without using it up.
        if !h.invite.is_empty() {
            let Some(i) = self.invites.iter().position(|i| {
                i.expires > now_ms
                    && auth::same_token(&i.token, &h.invite)
                    && (i.uses > 0 || (!key.is_empty() && i.redeemed.contains(&key)))
            }) else {
                self.lockout.fail(&addr, now_ms);
                let mut out = denied(conn, proto::Err::BadPassword, 0);
                out.push(audit(now_ms, "auth_failed", serde_json::json!({ "how": "invite", "addr": addr })));
                return out;
            };
            if self.full() {
                return denied(conn, proto::Err::Full, 5000);
            }
            let inv = &mut self.invites[i];
            if key.is_empty() || !inv.redeemed.contains(&key) {
                inv.uses -= 1;
                if !key.is_empty() && inv.redeemed.len() < 1000 {
                    inv.redeemed.push(key.clone());
                }
            }
            let (role, inv_id) = (inv.role, inv.id);
            self.lockout.succeed(&addr);
            let id = self.add_member(name.clone(), role, key);
            let mut out = self.attach(conn, id, 0, false, now_ms);
            out.push(self.invites_msg());
            out.push(audit(now_ms, "join", serde_json::json!({ "member": id, "name": name, "role": roles::name(role), "via": "invite", "invite": inv_id, "addr": addr })));
            return out;
        }
        // The password, when one is set.
        if self.password.is_some() {
            if password_ok != Some(true) {
                let locked_now = self.lockout.fail(&addr, now_ms);
                let code = if locked_now {
                    proto::Err::LockedOut
                } else {
                    proto::Err::BadPassword
                };
                let retry = if locked_now {
                    self.lockout.locked(&addr, now_ms) as u32
                } else {
                    0
                };
                let mut out = denied(conn, code, retry);
                out.push(audit(now_ms, if locked_now { "locked_out" } else { "auth_failed" }, serde_json::json!({ "how": "password", "addr": addr })));
                if self.lockout.flooded(now_ms) {
                    out.push(Out::Send(
                        Target::Admins,
                        msg(server_msg::Body::Notice(Notice {
                            kind: NoticeKind::LoginFlood as i32,
                        })),
                    ));
                }
                return out;
            }
            self.lockout.succeed(&addr);
        }
        // Without a password nobody joins unasked: the waiting room always.
        if self.cfg.waiting_room || self.password.is_none() {
            if self.waiters.len() >= self.cfg.max_waiting || self.waiting_from(&addr) >= self.cfg.max_per_addr {
                return denied(conn, proto::Err::Full, 10_000);
            }
            let id = self.next_member;
            self.next_member += 1;
            self.waiters.insert(
                id,
                WaiterState {
                    name: name.clone(),
                    client_key: key,
                    since: now_ms,
                },
            );
            if let Some(c) = self.conns.get_mut(&conn) {
                c.state = ConnState::Waiting(id);
            }
            return vec![
                Out::Send(
                    Target::Conn(conn),
                    msg(server_msg::Body::Waiting(Waiting { you: id })),
                ),
                self.waiting_msg(),
                audit(now_ms, "waiting", serde_json::json!({ "waiter": id, "name": name, "addr": addr })),
            ];
        }
        if self.full() {
            return denied(conn, proto::Err::Full, 5000);
        }
        let id = self.add_member(name.clone(), Role::Viewer, key);
        let mut out = self.attach(conn, id, 0, false, now_ms);
        out.push(audit(now_ms, "join", serde_json::json!({ "member": id, "name": name, "role": "viewer", "via": "password", "addr": addr })));
        out
    }

    /// Checks the password itself (tests, and the fuzzer): `hello` with the verification inline.
    pub fn hello_checked(&mut self, conn: ConnId, h: &Hello, now_ms: i64) -> Vec<Out> {
        let ok = self
            .password_to_check(h)
            .map(|phc| auth::verify_password(&h.password, &phc));
        self.hello(conn, h, ok, now_ms)
    }

    fn add_member(&mut self, name: String, role: Role, client_key: String) -> MemberId {
        let id = self.next_member;
        self.next_member += 1;
        let client_key = if client_key.is_empty() {
            format!("u:{}", &auth::token()[..32])
        } else {
            client_key
        };
        self.members.insert(
            id,
            Member {
                id,
                name,
                role,
                client_key,
                resume: auth::token(),
                conn: None,
                addr: String::new(),
                loopback: false,
                muted_until: None,
                left_at: 0,
                presence: None,
                dirty: false,
                side: String::new(),
                maker: false,
                watchers: BTreeSet::new(),
                frame: String::new(),
                whole: false,
            },
        );
        id
    }

    /// Ties a connection to a member and catches it up: the operations
    /// missed when it was here a moment ago, else the whole state.
    fn attach(
        &mut self,
        conn: ConnId,
        id: MemberId,
        since: u64,
        resuming: bool,
        now_ms: i64,
    ) -> Vec<Out> {
        let mut out = Vec::new();
        let old = self.members.get(&id).and_then(|m| m.conn);
        if let Some(old) = old.filter(|&o| o != conn) {
            out.push(Out::Close(old, CloseReason::Replaced));
            if let Some(c) = self.conns.get_mut(&old) {
                c.state = ConnState::New;
            }
        }
        if let Some(c) = self.conns.get_mut(&conn) {
            c.state = ConnState::Joined(id);
        }
        let Some(m) = self.members.get_mut(&id) else {
            return out;
        };
        m.conn = Some(conn);
        m.left_at = 0;
        if let Some(c) = self.conns.get(&conn) {
            m.addr = c.addr.clone();
            m.loopback = c.loopback;
            m.frame = c.frame.clone();
        }
        let had = m.whole;
        m.whole = !(self.turned && m.frame != FRAME_MARK);
        let (role, resume) = (m.role, m.resume.clone());
        let base = self.log.front().map(|s| s.seq - 1).unwrap_or(self.seq);
        // Under fog of war the log holds what this member may not see: the state as their side sees it instead.
        // Held back then or now: what was missed is not only what came since.
        let tail = resuming && had && !self.held(id) && since > 0 && since <= self.seq && since >= base && !self.docs.values().any(fog::fog_on);
        let to = Target::Conn(conn);
        out.push(Out::Send(
            to.clone(),
            msg(server_msg::Body::Welcome(Welcome {
                you: id,
                role: role as i32,
                resume,
                seq: self.seq,
                catch_up: tail,
            })),
        ));
        if tail {
            for s in self.log.iter().filter(|s| s.seq > since) {
                out.push(Out::Send(to.clone(), msg(server_msg::Body::Op(s.clone()))));
            }
        } else {
            out.push(Out::Send(to.clone(), self.snapshot_for(id)));
        }
        out.push(self.info_to(to.clone()));
        out.push(Out::Send(
            to.clone(),
            msg(server_msg::Body::Follow(self.follow)),
        ));
        // Everyone's presence once; changes follow in the frames.
        let items: Vec<PresenceOf> = self
            .members
            .values()
            .filter(|m| m.conn.is_some() && m.id != id)
            .filter_map(|m| {
                m.presence.clone().map(|p| PresenceOf {
                    member: m.id,
                    presence: Some(p),
                })
            })
            .collect();
        if !items.is_empty() {
            out.push(Out::Send(
                to.clone(),
                msg(server_msg::Body::Presence(PresenceFrame {
                    items,
                    gone: vec![],
                })),
            ));
        }
        if at_least(role, Role::Admin) {
            out.push(Out::Send(to.clone(), self.waiting_body()));
            out.push(Out::Send(to.clone(), self.bans_body(now_ms)));
            out.push(Out::Send(to, self.invites_body(now_ms)));
        }
        out.push(self.roster_msg());
        self.hold_back(out)
    }

    // ------------------------------------------------------------ older viewers

    /// Whether the shared places and data are held back from a member: the host shows a game this member's
    /// (older) viewer draws in mirror image, so a place of one of them is another place for the other.
    fn held(&self, id: MemberId) -> bool {
        self.turned && self.members.get(&id).is_some_and(|m| m.frame != FRAME_MARK)
    }

    /// What goes out, without the shared places and data for the members they are held back from: they get the
    /// numbers of the batches with nothing in them, an empty state, and everything else (who is there, notices).
    fn hold_back(&self, out: Vec<Out>) -> Vec<Out> {
        let held: BTreeSet<ConnId> = self.members.values().filter(|m| self.held(m.id)).filter_map(|m| m.conn).collect();
        if held.is_empty() {
            return out;
        }
        let mut kept = Vec::with_capacity(out.len() + 1);
        for o in out {
            let Out::Send(target, m) = o else {
                kept.push(o);
                continue;
            };
            let Some(less) = m.body.as_ref().and_then(without_places) else {
                kept.push(Out::Send(target, m));
                continue;
            };
            let (old, free): (Vec<ConnId>, Vec<ConnId>) = self.resolve(&target).into_iter().partition(|c| held.contains(c));
            if old.is_empty() {
                kept.push(Out::Send(target, m));
                continue;
            }
            kept.extend(free.into_iter().map(|c| Out::Send(Target::Conn(c), m.clone())));
            if let Some(less) = less {
                kept.extend(old.into_iter().map(|c| Out::Send(Target::Conn(c), msg(less.clone()))));
            }
        }
        kept
    }

    /// The host's room changed: whether it names such a game now, and for the members on older viewers the shared
    /// state taken away, or given (back) whole.
    fn note_turned(&mut self) -> Vec<Out> {
        let Some(room) = self.docs.get(ROOM_DOC) else {
            return vec![];
        };
        let now = room.meta.get(ROOM_TURNED).and_then(|v| v.as_str()).is_some_and(|s| !s.is_empty());
        if now == self.turned {
            return vec![];
        }
        self.turned = now;
        let old: Vec<MemberId> = self.members.values().filter(|m| m.frame != FRAME_MARK).map(|m| m.id).collect();
        let mut out = Vec::new();
        for id in old {
            if let Some(m) = self.members.get_mut(&id) {
                m.whole = !now && m.conn.is_some();
                // Where it was looking lies elsewhere for the others now.
                if now && m.presence.take().is_some() {
                    self.gone.push(id);
                }
                if m.conn.is_none() {
                    continue;
                }
            }
            out.push(Out::Send(Target::Members(vec![id]), self.snapshot_for(id)));
            out.push(self.info_to(Target::Members(vec![id])));
        }
        // Everyone's place again with the next frame.
        self.moved_since_full = true;
        out
    }

    /// A connection closed.
    pub fn disconnect(&mut self, conn: ConnId, now_ms: i64) -> Vec<Out> {
        let Some(c) = self.conns.remove(&conn) else {
            return vec![];
        };
        match c.state {
            ConnState::Joined(id) => {
                if let Some(m) = self.members.get_mut(&id) {
                    if m.conn == Some(conn) {
                        m.conn = None;
                        m.left_at = now_ms;
                        m.presence = None;
                        self.gone.push(id);
                        // Gone: it looks through nobody's eyes any more.
                        for o in self.members.values_mut() {
                            o.watchers.remove(&id);
                        }
                    }
                }
                vec![self.roster_msg()]
            }
            ConnState::Waiting(id) => {
                self.waiters.remove(&id);
                vec![self.waiting_msg()]
            }
            ConnState::New => vec![],
        }
    }

    // ------------------------------------------------------------ messages

    /// A message from a connection, `len` bytes on the wire.
    pub fn message(&mut self, conn: ConnId, m: ClientMsg, len: usize, now_ms: i64) -> Vec<Out> {
        let rid = m.rid;
        let Some(c) = self.conns.get_mut(&conn) else {
            return vec![];
        };
        let over = c
            .budgets
            .messages
            .take(1.0, now_ms)
            .err()
            .or_else(|| c.budgets.bytes.take(len as f64, now_ms).err());
        if let Some(wait) = over {
            c.budgets.strikes += 1;
            if c.budgets.strikes > STRIKES_MAX {
                return vec![Out::Close(conn, CloseReason::Abuse)];
            }
            return vec![ack(conn, rid, proto::Err::RateLimited, wait)];
        }
        c.budgets.strikes = 0;
        let state = c.state.clone();
        let Some(body) = m.body else {
            return vec![ack(conn, rid, proto::Err::BadMessage, 0)];
        };
        if let client_msg::Body::Ping(p) = &body {
            return vec![Out::Send(
                Target::Conn(conn),
                msg(server_msg::Body::Pong(Pong {
                    t: if p.t.is_finite() { p.t } else { 0.0 },
                    server_ms: now_ms,
                })),
            )];
        }
        let ConnState::Joined(me) = state else {
            let code = if matches!(body, client_msg::Body::Hello(_)) {
                proto::Err::Protocol
            } else {
                proto::Err::NotJoined
            };
            return vec![ack(conn, rid, code, 0)];
        };
        // Its places are of a world in mirror image: not taken in while the others look at the right one.
        if self.held(me) {
            match &body {
                client_msg::Body::Presence(_) => return vec![],
                client_msg::Body::Batch(_) | client_msg::Body::Look(_) | client_msg::Body::View(_) | client_msg::Body::Dataset(_) => {
                    return vec![ack(conn, rid, proto::Err::Forbidden, 0)];
                }
                _ => {}
            }
        }
        let out = match body {
            client_msg::Body::Hello(_) => vec![ack(conn, rid, proto::Err::Protocol, 0)],
            client_msg::Body::Ping(_) => unreachable!(),
            client_msg::Body::Presence(p) => self.presence(conn, me, p, now_ms),
            client_msg::Body::Batch(b) => self.batch(conn, rid, me, b, now_ms),
            client_msg::Body::Look(l) => self.look(conn, rid, me, l, now_ms),
            client_msg::Body::Follow(f) => self.follow_set(conn, rid, me, f),
            client_msg::Body::Admin(a) => self.admin(conn, rid, me, a, now_ms),
            client_msg::Body::Invite(i) => self.invite(conn, rid, me, i, now_ms),
            client_msg::Body::Settings(s) => self.settings(conn, rid, me, s),
            client_msg::Body::Dataset(d) => self.dataset_set(conn, rid, me, d),
            client_msg::Body::View(v) => self.view(conn, rid, me, v, now_ms),
            client_msg::Body::Seat(st) => self.seat(conn, rid, me, st),
        };
        self.hold_back(out)
    }

    /// View sync: passed on to the members named (or everyone), never kept.
    /// A viewer watches: its changes and playback (`change`, `clock`) reach only the members looking through its
    /// eyes, never the session's view (its ruler excepted); asking, answering and "send me your view" are any role's. A muted member
    /// only asks for others'.
    fn view(&mut self, conn: ConnId, rid: u32, me: MemberId, v: ViewSync, now_ms: i64) -> Vec<Out> {
        let Ok(kind) = ViewKind::try_from(v.kind) else {
            return vec![ack(conn, rid, proto::Err::BadMessage, 0)];
        };
        if kind == ViewKind::ViewUnspecified || v.to.len() > 64 || v.json.len() > VIEW_JSON_BYTES {
            return vec![ack(conn, rid, proto::Err::Invalid, 0)];
        }
        // An object, or nothing: the viewers read it as one.
        if !v.json.is_empty()
            && !matches!(serde_json::from_str::<serde_json::Value>(&v.json), Ok(serde_json::Value::Object(_)))
        {
            return vec![ack(conn, rid, proto::Err::Invalid, 0)];
        }
        if kind != ViewKind::ViewWant && self.muted(me, now_ms) {
            return vec![ack(conn, rid, proto::Err::Muted, 0)];
        }
        let host = self.role(me) == Role::Host;
        if let Some(c) = self.conns.get_mut(&conn) {
            if let Err(wait) = c.budgets.view.take(1.0, now_ms) {
                return vec![ack(conn, rid, proto::Err::RateLimited, wait)];
            }
            if kind == ViewKind::ViewAsk && !host {
                if let Err(wait) = c.budgets.view_ask.take(1.0, now_ms) {
                    return vec![ack(conn, rid, proto::Err::RateLimited, wait)];
                }
            }
        }
        // Who looks through whose eyes, from the asks for a view to keep coming (`watch`) and to stop it.
        if kind == ViewKind::ViewWant && v.to.len() == 1 {
            let watch = serde_json::from_str::<serde_json::Value>(&v.json).ok();
            let flag = |k: &str| watch.as_ref().and_then(|w| w.get(k)).and_then(|x| x.as_bool()) == Some(true);
            if let Some(t) = self.members.get_mut(&v.to[0]) {
                if flag("watch") {
                    t.watchers.insert(me);
                } else if flag("stop") {
                    t.watchers.remove(&me);
                }
            }
        }
        let mut to: Vec<MemberId> = if v.to.is_empty() {
            self.members
                .values()
                .filter(|m| m.conn.is_some() && m.id != me)
                .map(|m| m.id)
                .collect()
        } else {
            v.to.iter()
                .copied()
                .filter(|t| *t != me && self.members.get(t).is_some_and(|m| m.conn.is_some()))
                .collect()
        };
        // A viewer changes nobody's view: its own changes and playback go only to those watching it. A ruler it
        // holds up (`k: "meas"`, `measureLive.ts`) is shown, as its pointer is: it changes nothing anyone has. So is
        // what its camera follows (`k: "cam"`, `followLive.ts`), and its camera and pointer on the World map
        // (`k: "globe"`, `globeLive.ts`): only those who chose to follow its camera take it up.
        let ruler = kind == ViewKind::ViewClock
            && serde_json::from_str::<serde_json::Value>(&v.json)
                .ok()
                .and_then(|j| j.get("k").and_then(|k| k.as_str().map(|k| k == "meas" || k == "cam" || k == "globe")))
                == Some(true);
        if self.role(me) == Role::Viewer && !ruler && matches!(kind, ViewKind::ViewChange | ViewKind::ViewClock) {
            let watchers = self.members.get(&me).map(|m| m.watchers.clone()).unwrap_or_default();
            to.retain(|t| watchers.contains(t));
            if to.is_empty() {
                return if rid != 0 { vec![ack(conn, rid, proto::Err::Forbidden, 0)] } else { vec![] };
            }
        }
        let from_name = self
            .members
            .get(&me)
            .map(|m| m.name.clone())
            .unwrap_or_default();
        let mut out = Vec::with_capacity(2);
        if !to.is_empty() {
            out.push(Out::Send(
                Target::Members(to),
                msg(server_msg::Body::View(ViewEvent {
                    from: me,
                    from_name,
                    kind: kind as i32,
                    json: v.json,
                    at: now_ms,
                })),
            ));
        }
        if rid != 0 {
            out.push(ack(conn, rid, proto::Err::Ok, 0));
        }
        out
    }

    fn muted(&self, me: MemberId, now_ms: i64) -> bool {
        self.members
            .get(&me)
            .and_then(|m| m.muted_until)
            .is_some_and(|t| t == 0 || t > now_ms)
    }

    fn role(&self, me: MemberId) -> Role {
        self.members
            .get(&me)
            .map(|m| m.role)
            .unwrap_or(Role::Unspecified)
    }

    fn presence(&mut self, conn: ConnId, me: MemberId, p: Presence, now_ms: i64) -> Vec<Out> {
        let Some(c) = self.conns.get_mut(&conn) else {
            return vec![];
        };
        // Over its budget, presence is dropped without a word: the next one says the same.
        if c.budgets.presence.take(1.0, now_ms).is_err() {
            return vec![];
        }
        let cursor_ok = !p.has_cursor
            || p.cursor
                .as_ref()
                .is_some_and(|v| text::coord(v.x) && text::coord(v.y) && text::coord(v.z));
        if !p.pose.as_ref().is_some_and(pose_ok)
            || !cursor_ok
            || !short_id(&p.tab)
            || !short_id(&p.mode)
            || !lacks_ok(&p.lacks)
            || !(p.sent_at.is_finite() && p.sent_at >= 0.0)
        {
            return vec![ack(conn, 0, proto::Err::Invalid, 0)];
        }
        if let Some(m) = self.members.get_mut(&me) {
            m.presence = Some(p);
            m.dirty = true;
        }
        vec![]
    }

    fn batch(&mut self, conn: ConnId, rid: u32, me: MemberId, b: Batch, now_ms: i64) -> Vec<Out> {
        if self.muted(me, now_ms) {
            return vec![ack(conn, rid, proto::Err::Muted, 0)];
        }
        if let Some(c) = self.conns.get_mut(&conn) {
            if let Err(wait) = c.budgets.batches.take(1.0, now_ms) {
                return vec![ack(conn, rid, proto::Err::RateLimited, wait)];
            }
        }
        if !text::ident(&b.doc, 32)
            || !text::ident(&b.id, 96)
            || b.ops.is_empty()
            || b.ops.len() > doc::MAX_OPS
            || !b.at.is_finite()
        {
            return vec![ack(conn, rid, proto::Err::BadMessage, 0)];
        }
        // Sent again after a reconnect: it is in already.
        if self.seen.contains_key(&b.id) {
            return vec![ack(conn, rid, proto::Err::Ok, 0)];
        }
        let mut checked = Vec::with_capacity(b.ops.len());
        for o in &b.ops {
            match doc::check_op(o) {
                Ok(c) => checked.push(c),
                Err(_) => return vec![ack(conn, rid, proto::Err::Invalid, 0)],
            }
        }
        let (role, key, author_name, side, maker) = match self.members.get(&me) {
            Some(m) => (m.role, m.client_key.clone(), m.name.clone(), m.side.clone(), m.maker),
            None => return vec![],
        };
        if !self.docs.contains_key(&b.doc)
            && (self.docs.len() >= doc::MAX_DOCS || !at_least(role, Role::Draw))
        {
            return vec![ack(
                conn,
                rid,
                if at_least(role, Role::Draw) {
                    proto::Err::TooLarge
                } else {
                    proto::Err::Forbidden
                },
                0,
            )];
        }
        // What the role may do goes in; what it may not is left out (and said). A
        // batch is a tenth of a second of one member's edits, so one forbidden
        // change must not take the allowed ones with it.
        let existing = self.docs.get(&b.doc);
        // Under fog of war (`fog.rs`): the fog settings are the host's and the mission opener's, and a
        // member who sees the mission as a side sees it changes nothing hidden from them.
        let restricted = !maker && existing.is_some_and(fog::fog_on);
        let fog_owner = existing.and_then(fog::fog_owner).map(str::to_string);
        let fog_set = existing.and_then(fog::fog_of).is_some();
        let allowed: Vec<bool> = checked
            .iter()
            .map(|o| {
                roles::may_op(role, &key, &b.doc, existing, o)
                    && (!restricted || fog::may_restricted(o, existing, &side))
                    && match o {
                        doc::Checked::Meta { fields, unset } if fields.contains_key("fog") || unset.iter().any(|k| k == "fog") => {
                            role == Role::Host || !fog_set || fog_owner.as_deref() == Some(key.as_str())
                        }
                        _ => true,
                    }
            })
            .collect();
        let dropped = allowed.iter().filter(|a| !**a).count();
        if dropped == allowed.len() {
            return vec![ack(conn, rid, proto::Err::Forbidden, 0)];
        }
        let cost: usize = b.ops.iter().map(|o| o.json.len() + o.id.len() + 16).sum();
        if self.op_bytes.take(cost as f64, now_ms).is_err() {
            return vec![ack(conn, rid, proto::Err::RateLimited, 500)];
        }
        if self.state_bytes + cost > self.cfg.max_state_bytes {
            // Near the cap: count exactly (deletions are counted only here).
            self.state_bytes = self.docs.values().map(|d| d.to_json().len()).sum();
            if self.state_bytes + cost > self.cfg.max_state_bytes {
                return vec![ack(conn, rid, proto::Err::TooLarge, 0)];
            }
        }
        let mut b = b;
        if dropped > 0 {
            let mut keep = allowed.iter();
            b.ops.retain(|_| *keep.next().unwrap_or(&false));
            let mut keep = allowed.iter();
            checked.retain(|_| *keep.next().unwrap_or(&false));
        }
        // Who opened the mission under fog is kept with the settings: the first to set them.
        let owner_key = fog_owner.unwrap_or_else(|| key.clone());
        for (o, c) in b.ops.iter_mut().zip(checked.iter_mut()) {
            if let doc::Checked::Meta { fields, .. } = c {
                if let Some(serde_json::Value::Object(f)) = fields.get_mut("fog") {
                    f.insert("owner".into(), serde_json::Value::String(owner_key.clone()));
                    o.json = serde_json::Value::Object(fields.clone()).to_string();
                }
            }
        }
        let before = self.docs.get(&b.doc);
        let fog_before = before.is_some_and(fog::fog_on);
        let empty = Doc::default();
        let vis_change = fog::changes_visibility(&checked, before.unwrap_or(&empty));
        let targets = (fog_before && !vis_change).then(|| fog::Targets::of(&checked, before.unwrap_or(&empty)));
        let d = self.docs.entry(b.doc.clone()).or_default();
        let owner = if role == Role::Host {
            None
        } else {
            Some(key.as_str())
        };
        if let Err(e) = d.apply(&checked, owner, &mut self.room) {
            return vec![ack(
                conn,
                rid,
                if e == OpError::Full {
                    proto::Err::TooLarge
                } else {
                    proto::Err::Invalid
                },
                0,
            )];
        }
        if b.doc == roles::HEAT_DOC {
            self.note_heat(now_ms);
        }
        self.state_bytes += cost;
        self.seq += 1;
        let s = Sequenced {
            seq: self.seq,
            author: me,
            author_name,
            batch: Some(b),
        };
        let id = s.batch.as_ref().map(|b| b.id.clone()).unwrap_or_default();
        self.seen.insert(id.clone(), self.seq);
        self.seen_order.push_back(id);
        while self.seen_order.len() > SEEN_KEEP {
            if let Some(old) = self.seen_order.pop_front() {
                self.seen.remove(&old);
            }
        }
        self.log.push_back(s.clone());
        while self.log.len() > LOG_KEEP {
            self.log.pop_front();
        }
        let room = s.batch.as_ref().is_some_and(|b| b.doc == ROOM_DOC);
        let mut out = self.sequenced_out(s, fog_before, vis_change, targets.as_ref());
        if room {
            // After the batch itself: what it changes for older viewers is their state from here on.
            out.extend(self.note_turned());
        }
        if dropped > 0 {
            out.push(ack(conn, rid, proto::Err::Forbidden, 0));
        } else if rid != 0 {
            out.push(ack(conn, rid, proto::Err::Ok, 0));
        }
        out
    }

    fn look(&mut self, conn: ConnId, rid: u32, me: MemberId, l: LookHere, now_ms: i64) -> Vec<Out> {
        if self.muted(me, now_ms) {
            return vec![ack(conn, rid, proto::Err::Muted, 0)];
        }
        let point_ok = !l.has_point
            || l.point
                .as_ref()
                .is_some_and(|v| text::coord(v.x) && text::coord(v.y) && text::coord(v.z));
        if !l.pose.as_ref().is_some_and(pose_ok)
            || !point_ok
            || l.to.len() > 64
            || l.note.chars().count() > text::NOTE_CHARS * 2
        {
            return vec![ack(conn, rid, proto::Err::Invalid, 0)];
        }
        if self.role(me) != Role::Host {
            if let Some(c) = self.conns.get_mut(&conn) {
                if let Err(wait) = c.budgets.look.take(1.0, now_ms) {
                    return vec![ack(conn, rid, proto::Err::RateLimited, wait)];
                }
            }
        }
        let to: Vec<MemberId> = if l.to.is_empty() {
            self.members
                .values()
                .filter(|m| m.conn.is_some() && m.id != me)
                .map(|m| m.id)
                .collect()
        } else {
            l.to.iter()
                .copied()
                .filter(|t| *t != me && self.members.get(t).is_some_and(|m| m.conn.is_some()))
                .collect()
        };
        let id = self.next_look;
        self.next_look += 1;
        let from_name = self
            .members
            .get(&me)
            .map(|m| m.name.clone())
            .unwrap_or_default();
        let look = LookHere {
            note: text::clean(&l.note, text::NOTE_CHARS, false),
            ..l
        };
        vec![
            Out::Send(
                Target::Members(to),
                msg(server_msg::Body::Look(LookEvent {
                    id,
                    from: me,
                    from_name,
                    look: Some(look),
                })),
            ),
            ack(conn, rid, proto::Err::Ok, 0),
        ]
    }

    fn follow_set(&mut self, conn: ConnId, rid: u32, me: MemberId, f: FollowSet) -> Vec<Out> {
        if !at_least(self.role(me), Role::Admin) {
            return vec![ack(conn, rid, proto::Err::Forbidden, 0)];
        }
        let Ok(mode) = FollowMode::try_from(f.mode) else {
            return vec![ack(conn, rid, proto::Err::BadMessage, 0)];
        };
        // Nobody's camera is locked (user test 2026-12-12, S5): "enforce" from an older viewer is a request too.
        let mode = if mode == FollowMode::Enforce { FollowMode::Follow } else { mode };
        let leader = if f.leader == 0 {
            self.members
                .values()
                .find(|m| m.role == Role::Host)
                .map(|m| m.id)
                .unwrap_or(me)
        } else {
            f.leader
        };
        if mode != FollowMode::FollowOff && !self.members.contains_key(&leader) {
            return vec![ack(conn, rid, proto::Err::NotFound, 0)];
        }
        // An admin cannot make everyone follow someone who outranks them... or the host make the host follow.
        self.follow = FollowState {
            mode: mode as i32,
            leader: if mode == FollowMode::FollowOff {
                0
            } else {
                leader
            },
        };
        vec![
            Out::Send(Target::Joined, msg(server_msg::Body::Follow(self.follow))),
            ack(conn, rid, proto::Err::Ok, 0),
        ]
    }

    fn admin(
        &mut self,
        conn: ConnId,
        rid: u32,
        me: MemberId,
        a: AdminAction,
        now_ms: i64,
    ) -> Vec<Out> {
        let role = self.role(me);
        if !at_least(role, Role::Admin) {
            return vec![ack(conn, rid, proto::Err::Forbidden, 0)];
        }
        if let Some(c) = self.conns.get_mut(&conn) {
            if let Err(wait) = c.budgets.admin.take(1.0, now_ms) {
                return vec![ack(conn, rid, proto::Err::RateLimited, wait)];
            }
        }
        let Ok(kind) = AdminKind::try_from(a.kind) else {
            return vec![ack(conn, rid, proto::Err::BadMessage, 0)];
        };
        let ok = |mut v: Vec<Out>| {
            v.push(ack(conn, rid, proto::Err::Ok, 0));
            v
        };
        let until = |d: i64| {
            if d <= 0 {
                0
            } else {
                now_ms.saturating_add(d.min(365 * 24 * 3600 * 1000))
            }
        };
        match kind {
            AdminKind::AdminUnspecified => vec![ack(conn, rid, proto::Err::BadMessage, 0)],
            AdminKind::Admit | AdminKind::Deny => {
                let Some(w) = self.waiters.get(&a.target).cloned() else {
                    return vec![ack(conn, rid, proto::Err::NotFound, 0)];
                };
                let Some(wconn) = self
                    .conns
                    .iter()
                    .find(|(_, c)| matches!(c.state, ConnState::Waiting(id) if id == a.target))
                    .map(|(k, _)| *k)
                else {
                    return vec![ack(conn, rid, proto::Err::NotFound, 0)];
                };
                if kind == AdminKind::Deny {
                    self.waiters.remove(&a.target);
                    let mut out = denied(wconn, proto::Err::Denied, 0);
                    out.push(self.waiting_msg());
                    out.push(audit(now_ms, "deny", serde_json::json!({ "by": me, "waiter": a.target, "name": w.name })));
                    return ok(out);
                }
                let give = Role::try_from(a.role)
                    .ok()
                    .filter(|r| *r != Role::Unspecified)
                    .unwrap_or(Role::Viewer);
                if !roles::may_grant(role, give) {
                    return vec![ack(conn, rid, proto::Err::Forbidden, 0)];
                }
                if self.full() {
                    return vec![ack(conn, rid, proto::Err::Full, 0)];
                }
                self.waiters.remove(&a.target);
                let admitted = audit(now_ms, "join", serde_json::json!({ "member": a.target, "name": w.name, "role": roles::name(give), "via": "admitted", "by": me }));
                // The waiter keeps the id it waited under.
                let id = a.target;
                self.members.insert(
                    id,
                    Member {
                        id,
                        name: w.name,
                        role: give,
                        client_key: if w.client_key.is_empty() {
                            format!("u:{}", &auth::token()[..32])
                        } else {
                            w.client_key
                        },
                        resume: auth::token(),
                        conn: None,
                        addr: String::new(),
                        loopback: false,
                        muted_until: None,
                        left_at: 0,
                        presence: None,
                        dirty: false,
                        side: String::new(),
                        maker: false,
                        watchers: BTreeSet::new(),
                        frame: String::new(),
                        whole: false,
                    },
                );
                let mut out = self.attach(wconn, id, 0, false, now_ms);
                out.push(self.waiting_msg());
                out.push(admitted);
                ok(out)
            }
            AdminKind::Unban => {
                let before = self.bans.len();
                self.bans.retain(|b| b.id != a.ref_id);
                if self.bans.len() == before {
                    return vec![ack(conn, rid, proto::Err::NotFound, 0)];
                }
                ok(vec![self.bans_msg(now_ms), audit(now_ms, "unban", serde_json::json!({ "by": me, "ban": a.ref_id }))])
            }
            AdminKind::RevokeInvite => {
                let before = self.invites.len();
                self.invites.retain(|i| i.id != a.ref_id);
                if self.invites.len() == before {
                    return vec![ack(conn, rid, proto::Err::NotFound, 0)];
                }
                ok(vec![self.invites_msg(), audit(now_ms, "invite_revoked", serde_json::json!({ "by": me, "invite": a.ref_id }))])
            }
            AdminKind::Mute
            | AdminKind::Unmute
            | AdminKind::Kick
            | AdminKind::Ban
            | AdminKind::SetRole => {
                let Some(t) = self.members.get(&a.target).cloned() else {
                    return vec![ack(conn, rid, proto::Err::NotFound, 0)];
                };
                if !roles::may_moderate(role, t.role) {
                    return vec![ack(conn, rid, proto::Err::Forbidden, 0)];
                }
                let you_changed = Out::Send(
                    Target::Members(vec![t.id]),
                    msg(server_msg::Body::Notice(Notice {
                        kind: NoticeKind::YouChanged as i32,
                    })),
                );
                match kind {
                    AdminKind::Mute | AdminKind::Unmute => {
                        if let Some(m) = self.members.get_mut(&t.id) {
                            m.muted_until = if kind == AdminKind::Mute {
                                Some(until(a.duration_ms))
                            } else {
                                None
                            };
                        }
                        let ev = if kind == AdminKind::Mute { "mute" } else { "unmute" };
                        ok(vec![self.roster_msg(), you_changed, audit(now_ms, ev, serde_json::json!({ "by": me, "member": t.id, "name": t.name, "until": until(a.duration_ms) }))])
                    }
                    AdminKind::SetRole => {
                        let Ok(give) = Role::try_from(a.role) else {
                            return vec![ack(conn, rid, proto::Err::BadMessage, 0)];
                        };
                        if !roles::may_grant(role, give) {
                            return vec![ack(conn, rid, proto::Err::Forbidden, 0)];
                        }
                        // A new role, a new token: one copied before the change does not carry the new role.
                        let resume = auth::token();
                        if let Some(m) = self.members.get_mut(&t.id) {
                            m.role = give;
                            m.resume = resume.clone();
                        }
                        let mut out = vec![self.roster_msg(), you_changed];
                        out.push(audit(now_ms, "role", serde_json::json!({ "by": me, "member": t.id, "name": t.name, "from": roles::name(t.role), "to": roles::name(give) })));
                        if let Some(c) = t.conn {
                            out.push(Out::Send(
                                Target::Conn(c),
                                msg(server_msg::Body::Welcome(Welcome {
                                    you: t.id,
                                    role: give as i32,
                                    resume,
                                    seq: self.seq,
                                    catch_up: true,
                                })),
                            ));
                            out.push(Out::Send(
                                Target::Conn(c),
                                msg(server_msg::Body::Notice(Notice {
                                    kind: NoticeKind::TokenRotated as i32,
                                })),
                            ));
                        }
                        // A new admin needs the lists.
                        if let (true, Some(c)) = (at_least(give, Role::Admin), t.conn) {
                            out.push(Out::Send(Target::Conn(c), self.waiting_body()));
                            out.push(Out::Send(Target::Conn(c), self.bans_body(now_ms)));
                            out.push(Out::Send(Target::Conn(c), self.invites_body(now_ms)));
                        }
                        ok(out)
                    }
                    _ => {
                        let mut out = Vec::new();
                        let reason = if kind == AdminKind::Ban {
                            CloseReason::BannedNow
                        } else {
                            CloseReason::Kicked
                        };
                        if let Some(c) = t.conn {
                            out.push(Out::Send(
                                Target::Conn(c),
                                msg(server_msg::Body::Closed(proto::Closed {
                                    reason: reason as i32,
                                })),
                            ));
                            out.push(Out::Close(c, reason));
                            if let Some(cs) = self.conns.get_mut(&c) {
                                cs.state = ConnState::New;
                            }
                        }
                        out.push(audit(now_ms, if kind == AdminKind::Ban { "ban" } else { "kick" }, serde_json::json!({ "by": me, "member": t.id, "name": t.name, "until": until(a.duration_ms) })));
                        if kind == AdminKind::Ban {
                            // The address it was last on (also when it dropped a moment ago).
                            let addr = (!t.addr.is_empty() && !t.loopback).then(|| t.addr.clone());
                            let id = self.next_ban;
                            self.next_ban += 1;
                            self.bans.push(BanEntry {
                                id,
                                name: t.name.clone(),
                                client_key: t.client_key.clone(),
                                addr,
                                until: until(a.duration_ms),
                            });
                            out.push(self.bans_msg(now_ms));
                        }
                        self.members.remove(&t.id);
                        self.gone.push(t.id);
                        if self.follow.leader == t.id {
                            self.follow = FollowState::default();
                            out.push(Out::Send(
                                Target::Joined,
                                msg(server_msg::Body::Follow(self.follow)),
                            ));
                        }
                        out.push(self.roster_msg());
                        ok(out)
                    }
                }
            }
        }
    }

    fn invite(
        &mut self,
        conn: ConnId,
        rid: u32,
        me: MemberId,
        i: InviteNew,
        now_ms: i64,
    ) -> Vec<Out> {
        let role = self.role(me);
        let Ok(give) = Role::try_from(i.role) else {
            return vec![ack(conn, rid, proto::Err::BadMessage, 0)];
        };
        if !at_least(role, Role::Admin) || !roles::may_grant(role, give) {
            return vec![ack(conn, rid, proto::Err::Forbidden, 0)];
        }
        if let Some(c) = self.conns.get_mut(&conn) {
            if let Err(wait) = c.budgets.invites.take(1.0, now_ms) {
                return vec![ack(conn, rid, proto::Err::RateLimited, wait)];
            }
        }
        if self.invites.len() >= 200 {
            return vec![ack(conn, rid, proto::Err::TooLarge, 0)];
        }
        let ttl = if i.ttl_ms <= 0 {
            24 * 3600 * 1000
        } else {
            i.ttl_ms.min(7 * 24 * 3600 * 1000)
        };
        let inv = Invite {
            id: self.next_invite,
            token: auth::token(),
            role: give,
            // A link for a whole team: up to a thousand people.
            uses: i.uses.clamp(1, 1000),
            expires: now_ms + ttl,
            label: text::clean(&i.label, text::NOTE_CHARS, false),
            redeemed: Vec::new(),
        };
        self.next_invite += 1;
        let made = InviteMade {
            id: inv.id,
            token: inv.token.clone(),
            role: give as i32,
            expires: inv.expires,
            uses: inv.uses,
            label: inv.label.clone(),
        };
        let logged = audit(now_ms, "invite_made", serde_json::json!({ "by": me, "invite": inv.id, "role": roles::name(give), "uses": inv.uses, "expires": inv.expires, "label": inv.label }));
        self.invites.push(inv);
        vec![
            Out::Send(Target::Conn(conn), msg(server_msg::Body::Invite(made))),
            self.invites_msg(),
            logged,
            ack(conn, rid, proto::Err::Ok, 0),
        ]
    }

    fn settings(&mut self, conn: ConnId, rid: u32, me: MemberId, s: SettingsSet) -> Vec<Out> {
        if self.role(me) != Role::Host {
            return vec![ack(conn, rid, proto::Err::Forbidden, 0)];
        }
        let mut out = Vec::new();
        let changed_password = !s.password.is_empty();
        if !s.password.is_empty() {
            if s.password.chars().count() < auth::MIN_PASSWORD || s.password.len() > 1024 {
                return vec![ack(conn, rid, proto::Err::Invalid, 0)];
            }
            out.push(Out::HashPassword(s.password));
        } else if s.clear_password {
            self.password = None;
        }
        out.push(audit(0, "settings", serde_json::json!({ "by": me, "password_changed": changed_password, "password_cleared": s.clear_password && !changed_password, "waiting_room": s.waiting_room })));
        if let Some(w) = s.waiting_room {
            self.cfg.waiting_room = w;
        }
        if !s.session_name.is_empty() {
            self.cfg.name = text::name(&s.session_name, "3DHeat session");
        }
        out.push(self.info_to(Target::Joined));
        out.push(ack(conn, rid, proto::Err::Ok, 0));
        out
    }

    fn dataset_set(&mut self, conn: ConnId, rid: u32, me: MemberId, d: Dataset) -> Vec<Out> {
        if !at_least(self.role(me), Role::Elevated) {
            return vec![ack(conn, rid, proto::Err::Forbidden, 0)];
        }
        if !hexish(&d.hash, 128)
            || !hexish(&d.level_hash, 128)
            || d.name.chars().count() > 260
            || d.level_name.chars().count() > 260
        {
            return vec![ack(conn, rid, proto::Err::Invalid, 0)];
        }
        // Only the host says a file is published (it publishes it).
        let published = d.published && self.role(me) == Role::Host;
        self.dataset = Some(Dataset {
            name: text::clean(&d.name, 260, false),
            level_name: text::clean(&d.level_name, 260, false),
            published,
            ..d
        });
        vec![
            self.info_to(Target::Joined),
            ack(conn, rid, proto::Err::Ok, 0),
        ]
    }

    // ------------------------------------------------------------ the clock

    /// Ten times a second: the presence frame for everyone (None when nothing
    /// moved), and what ran out (mutes, members away too long, invites).
    pub fn tick(&mut self, now_ms: i64) -> (Option<ServerMsg>, Vec<Out>) {
        let mut out = Vec::new();
        let mut roster = false;
        let grace = self.cfg.grace_ms;
        let stale: Vec<MemberId> = self
            .members
            .values()
            .filter(|m| {
                m.conn.is_none()
                    && m.role != Role::Host
                    && m.left_at > 0
                    && now_ms - m.left_at > grace
            })
            .map(|m| m.id)
            .collect();
        for id in stale {
            self.members.remove(&id);
            roster = true;
        }
        for m in self.members.values_mut() {
            if m.muted_until.is_some_and(|t| t != 0 && t <= now_ms) {
                m.muted_until = None;
                roster = true;
            }
        }
        let n = self.invites.len();
        self.invites.retain(|i| i.expires > now_ms);
        if self.invites.len() != n {
            out.push(self.invites_msg());
        }
        let n = self.bans.len();
        self.bans.retain(|b| b.until == 0 || b.until > now_ms);
        if self.bans.len() != n {
            out.push(self.bans_msg(now_ms));
        }
        if roster {
            out.push(self.roster_msg());
        }
        // Who moved since the last frame, and once a second everyone's pose
        // (a client that skipped a frame is whole again within a second). A
        // big room is thinned: a frame every few ticks, so what goes out grows
        // with the room, not with its square.
        self.ticks = self.ticks.wrapping_add(1);
        let joined = self.joined_count();
        let every = (joined / BIG_ROOM).clamp(1, 10) as u64;
        let full = self.ticks % 10 == 0;
        let moved = self.members.values().any(|m| m.dirty);
        self.moved_since_full |= moved;
        let gone = std::mem::take(&mut self.gone);
        let due = self.ticks % every == 0 || full;
        if (!moved && !(full && self.moved_since_full) && gone.is_empty()) || (!due && gone.is_empty()) {
            if !gone.is_empty() {
                self.gone = gone;
            }
            return (None, out);
        }
        let whole = full && self.moved_since_full;
        if full {
            self.moved_since_full = false;
        }
        let mut items = Vec::new();
        for m in self.members.values_mut() {
            let send = whole || m.dirty;
            m.dirty = false;
            if !send {
                continue;
            }
            if let (Some(p), Some(_)) = (&m.presence, m.conn) {
                items.push(PresenceOf {
                    member: m.id,
                    presence: Some(p.clone()),
                });
            }
        }
        let frame = Some(msg(server_msg::Body::Presence(PresenceFrame {
            items,
            gone,
        })));
        // Those it is held back from only hear who left (`presence_conns`).
        if let Some(server_msg::Body::Presence(f)) = frame.as_ref().and_then(|f| f.body.as_ref()).filter(|_| self.turned) {
            let held: Vec<MemberId> = self.members.values().filter(|m| m.conn.is_some() && self.held(m.id)).map(|m| m.id).collect();
            if !f.gone.is_empty() && !held.is_empty() {
                out.push(Out::Send(Target::Members(held), msg(server_msg::Body::Presence(PresenceFrame { items: vec![], gone: f.gone.clone() }))));
            }
        }
        (frame, out)
    }

    /// The connections a presence frame goes to: everyone joined it is not held back from.
    pub fn presence_conns(&self) -> Vec<ConnId> {
        self.members.values().filter(|m| !self.held(m.id)).filter_map(|m| m.conn).collect()
    }

    // ------------------------------------------------------------ the state

    /// Every shared document as JSON, for saving the session.
    pub fn docs_json(&self) -> String {
        let docs: serde_json::Map<String, serde_json::Value> = self
            .docs
            .iter()
            .map(|(k, d)| {
                (
                    k.clone(),
                    serde_json::from_str(&d.to_json()).unwrap_or_default(),
                )
            })
            .collect();
        serde_json::json!({ "seq": self.seq, "docs": docs }).to_string()
    }

    /// Replaces every shared document (a session file the host opened):
    /// `{"docs": {"name": {"meta":..., "colls":...}}}`. Everyone gets the new state.
    pub fn load_docs(&mut self, json: &str) -> Result<Vec<Out>, OpError> {
        let root = text::object(json).map_err(OpError::Value)?;
        let mut docs = BTreeMap::new();
        let mut count = 0;
        if let Some(serde_json::Value::Object(ds)) = root.get("docs") {
            if ds.len() > doc::MAX_DOCS {
                return Err(OpError::Full);
            }
            for (name, d) in ds {
                if !text::ident(name, 32) {
                    return Err(OpError::Shape);
                }
                let d = Doc::from_json(&d.to_string())?;
                count += d.count();
                docs.insert(name.clone(), d);
            }
        }
        if count > doc::MAX_ENTITIES {
            return Err(OpError::Full);
        }
        self.docs = docs;
        self.note_heat(0);
        self.room = doc::MAX_ENTITIES - count;
        self.state_bytes = json.len();
        self.seq += 1;
        // Nobody catches up across a replacement: the log starts again.
        self.log.clear();
        let mut out: Vec<Out> = self
            .members
            .values()
            .filter(|m| m.conn.is_some())
            .map(|m| Out::Send(Target::Members(vec![m.id]), self.snapshot_for(m.id)))
            .collect();
        out.push(self.roster_msg());
        out.push(Out::Send(
                Target::Joined,
                msg(server_msg::Body::Notice(Notice {
                    kind: NoticeKind::StateReplaced as i32,
                })),
            ));
        // The room is the host's page's to say again; until it does, what it said last holds (`turned`).
        out.extend(self.note_turned());
        Ok(self.hold_back(out))
    }

    /// The data the session looks at, set by the server itself (a file published at the start).
    pub fn set_dataset(&mut self, d: Dataset) {
        self.dataset = Some(d);
    }

    pub fn seq(&self) -> u64 {
        self.seq
    }

    /// The whole state as member `id` sees it: a document under fog of war as their side sees it.
    fn snapshot_for(&self, id: MemberId) -> ServerMsg {
        let seat = self.members.get(&id).map(|m| (m.side.as_str(), m.maker));
        let docs = self
            .docs
            .iter()
            .map(|(k, d)| DocState {
                doc: k.clone(),
                json: match seat {
                    Some((side, false)) if fog::fog_on(d) => fog::doc_json_for(d, side),
                    _ => d.to_json(),
                },
            })
            .collect();
        msg(server_msg::Body::Snapshot(Snapshot {
            seq: self.seq,
            docs,
        }))
    }

    fn roster_msg(&self) -> Out {
        let members = self
            .members
            .values()
            .map(|m| MemberMsg {
                id: m.id,
                name: m.name.clone(),
                role: m.role as i32,
                muted: m.muted_until.is_some(),
                muted_until: m.muted_until.unwrap_or(0),
                connected: m.conn.is_some(),
                side: m.side.clone(),
                maker: m.maker,
                fog_owner: self.owns_fog(&m.client_key),
                frame: m.frame.clone(),
            })
            .collect();
        Out::Send(
            Target::Joined,
            msg(server_msg::Body::Roster(Roster { members })),
        )
    }

    /// Whether this key opened a document under fog of war (it may see the whole mission).
    fn owns_fog(&self, key: &str) -> bool {
        self.docs.values().any(|d| fog::fog_owner(d) == Some(key))
    }

    /// A numbered batch out to everyone: under fog of war each member gets it as their side sees it,
    /// and when it changed who sees what, a member under fog gets the whole state again after it.
    fn sequenced_out(&self, s: Sequenced, fog_before: bool, vis_change: bool, targets: Option<&fog::Targets>) -> Vec<Out> {
        let doc_name = s.batch.as_ref().map(|b| b.doc.clone()).unwrap_or_default();
        let fog_after = self.docs.get(&doc_name).is_some_and(fog::fog_on);
        if !fog_before && !fog_after {
            return vec![Out::Send(Target::Joined, msg(server_msg::Body::Op(s)))];
        }
        let mut full: Vec<MemberId> = Vec::new();
        let mut by_side: BTreeMap<&str, Vec<MemberId>> = BTreeMap::new();
        let mut again: Vec<MemberId> = Vec::new();
        for m in self.members.values().filter(|m| m.conn.is_some()) {
            if m.maker {
                full.push(m.id);
            } else if vis_change {
                again.push(m.id);
            } else {
                by_side.entry(m.side.as_str()).or_default().push(m.id);
            }
        }
        let mut out = Vec::new();
        let with_ops = |ops: Vec<proto::Op>| {
            let mut t = s.clone();
            if let Some(b) = t.batch.as_mut() {
                b.ops = ops;
            }
            msg(server_msg::Body::Op(t))
        };
        if !full.is_empty() {
            out.push(Out::Send(Target::Members(full), msg(server_msg::Body::Op(s.clone()))));
        }
        if !again.is_empty() {
            // The number goes out (with nothing in it), so everyone's count stays whole; then the state.
            out.push(Out::Send(Target::Members(again.clone()), with_ops(Vec::new())));
            for id in again {
                out.push(Out::Send(Target::Members(vec![id]), self.snapshot_for(id)));
            }
        }
        let ops = s.batch.as_ref().map(|b| b.ops.as_slice()).unwrap_or(&[]);
        for (side, ids) in by_side {
            let red = targets.map(|t| fog::redact_ops(ops, t, side)).unwrap_or_default();
            out.push(Out::Send(Target::Members(ids), with_ops(red)));
        }
        out
    }

    /// The side a member plays and their mission maker view (`fog.rs`).
    fn seat(&mut self, conn: ConnId, rid: u32, me: MemberId, st: SeatSet) -> Vec<Out> {
        if !st.side.is_empty() && !text::ident(&st.side, 32) {
            return vec![ack(conn, rid, proto::Err::Invalid, 0)];
        }
        let Some(m) = self.members.get(&me) else {
            return vec![];
        };
        let host = m.role == Role::Host;
        if st.maker && !host && !self.owns_fog(&m.client_key) {
            return vec![ack(conn, rid, proto::Err::Forbidden, 0)];
        }
        if !host && !m.side.is_empty() && st.side != m.side && self.docs.values().any(fog::fog_locked) {
            return vec![ack(conn, rid, proto::Err::Forbidden, 0)];
        }
        if m.side == st.side && m.maker == st.maker {
            return vec![ack(conn, rid, proto::Err::Ok, 0)];
        }
        if let Some(m) = self.members.get_mut(&me) {
            m.side = st.side;
            m.maker = st.maker;
        }
        let mut out = vec![self.roster_msg()];
        // What they see changed: the state again, as they see it now.
        if self.docs.values().any(|d| fog::fog_of(d).is_some()) {
            out.push(Out::Send(Target::Members(vec![me]), self.snapshot_for(me)));
        }
        if rid != 0 {
            out.push(ack(conn, rid, proto::Err::Ok, 0));
        }
        out
    }

    fn info_to(&self, to: Target) -> Out {
        Out::Send(
            to,
            msg(server_msg::Body::Info(SessionInfo {
                name: self.cfg.name.clone(),
                waiting_room: self.cfg.waiting_room || self.password.is_none(),
                password_set: self.password.is_some(),
                dataset: self.dataset.clone(),
                tls: self.cfg.tls,
                exposed: self.cfg.exposed,
                max_clients: self.cfg.max_clients as u32,
            })),
        )
    }

    fn waiting_body(&self) -> ServerMsg {
        let waiting = self
            .waiters
            .iter()
            .map(|(id, w)| WaiterMsg {
                id: *id,
                name: w.name.clone(),
                since: w.since,
            })
            .collect();
        msg(server_msg::Body::WaitingList(WaitingList { waiting }))
    }

    fn waiting_msg(&self) -> Out {
        Out::Send(Target::Admins, self.waiting_body())
    }

    fn bans_body(&self, now_ms: i64) -> ServerMsg {
        let bans = self
            .bans
            .iter()
            .filter(|b| b.until == 0 || b.until > now_ms)
            .map(|b| Ban {
                id: b.id,
                name: b.name.clone(),
                until: b.until,
            })
            .collect();
        msg(server_msg::Body::Bans(BanList { bans }))
    }

    fn bans_msg(&self, now_ms: i64) -> Out {
        Out::Send(Target::Admins, self.bans_body(now_ms))
    }

    fn invites_body(&self, now_ms: i64) -> ServerMsg {
        // The list shows who an invite is for, never its token again.
        let invites = self
            .invites
            .iter()
            .filter(|i| i.expires > now_ms)
            .map(|i| InviteMade {
                id: i.id,
                token: String::new(),
                role: i.role as i32,
                expires: i.expires,
                uses: i.uses,
                label: i.label.clone(),
            })
            .collect();
        msg(server_msg::Body::Invites(InviteList { invites }))
    }

    fn invites_msg(&self) -> Out {
        Out::Send(Target::Admins, self.invites_body(i64::MIN))
    }

    /// The connections a target means now.
    pub fn resolve(&self, t: &Target) -> Vec<ConnId> {
        match t {
            Target::Conn(c) => vec![*c],
            Target::Joined => self.members.values().filter_map(|m| m.conn).collect(),
            Target::Admins => self
                .members
                .values()
                .filter(|m| at_least(m.role, Role::Admin))
                .filter_map(|m| m.conn)
                .collect(),
            Target::Members(ids) => ids
                .iter()
                .filter_map(|id| self.members.get(id).and_then(|m| m.conn))
                .collect(),
        }
    }
}

/// A session's lasting part, kept by the core while it runs and handed to a server started again
/// (`ServeConfig::keep_file`, the app's session after a restart or a crash): who is in it with
/// which role, their way back (`resume`), the invites, the bans and the password's hash. Members
/// come back with their resume token as after a dropped connection; the shared documents come
/// from the host's page, which puts its workspace back.
#[derive(Clone, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Kept {
    pub v: u32,
    pub next_member: MemberId,
    pub next_ban: u64,
    pub next_invite: u64,
    #[serde(default)]
    pub password_phc: Option<String>,
    #[serde(default)]
    pub members: Vec<KeptMember>,
    #[serde(default)]
    pub bans: Vec<KeptBan>,
    #[serde(default)]
    pub invites: Vec<KeptInvite>,
    /// The rest of it waits for the host's word (`host_only`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub waits: bool,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct KeptMember {
    pub id: MemberId,
    pub name: String,
    pub role: i32,
    pub client_key: String,
    pub resume: String,
    #[serde(default)]
    pub side: String,
    #[serde(default)]
    pub maker: bool,
    #[serde(default)]
    pub muted_until: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct KeptBan {
    pub id: u64,
    pub name: String,
    pub client_key: String,
    pub addr: Option<String>,
    pub until: i64,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct KeptInvite {
    pub id: u64,
    pub token: String,
    pub role: i32,
    pub uses: u32,
    pub expires: i64,
    pub label: String,
    #[serde(default)]
    pub redeemed: Vec<String>,
}

impl Kept {
    /// Whether somebody besides the host could come in by it: a member with a way back, an invite, a password.
    pub fn lets_in(&self, now_ms: i64) -> bool {
        self.password_phc.is_some() || self.invites.iter().any(|i| i.expires > now_ms) || self.members.iter().any(|m| m.role != Role::Host as i32)
    }

    /// The host's own part alone, with who is banned: nobody else comes in by it.
    pub fn host_only(&self) -> Kept {
        Kept { password_phc: None, invites: vec![], members: self.members.iter().filter(|m| m.role == Role::Host as i32).cloned().collect(), waits: true, ..self.clone() }
    }
}

impl Session {
    /// The lasting part now (`Kept`): ended bans and invites left out.
    pub fn kept(&self, now_ms: i64) -> Kept {
        Kept {
            v: 1,
            next_member: self.next_member,
            next_ban: self.next_ban,
            next_invite: self.next_invite,
            password_phc: self.password.clone(),
            members: self
                .members
                .values()
                .map(|m| KeptMember {
                    id: m.id,
                    name: m.name.clone(),
                    role: m.role as i32,
                    client_key: m.client_key.clone(),
                    resume: m.resume.clone(),
                    side: m.side.clone(),
                    maker: m.maker,
                    muted_until: m.muted_until,
                })
                .collect(),
            bans: self
                .bans
                .iter()
                .filter(|b| b.until == 0 || b.until > now_ms)
                .map(|b| KeptBan { id: b.id, name: b.name.clone(), client_key: b.client_key.clone(), addr: b.addr.clone(), until: b.until })
                .collect(),
            invites: self
                .invites
                .iter()
                .filter(|i| i.expires > now_ms)
                .map(|i| KeptInvite { id: i.id, token: i.token.clone(), role: i.role as i32, uses: i.uses, expires: i.expires, label: i.label.clone(), redeemed: i.redeemed.clone() })
                .collect(),
            waits: self.waits,
        }
    }

    /// The host goes on with the session kept from before, of which so far only `Kept::host_only` was taken up: its
    /// members, invites and password hold from now on, beside what was made meanwhile.
    pub fn go_on(&mut self, k: Kept, now_ms: i64) -> Vec<Out> {
        self.waits = false;
        let mut old = Session::new(self.cfg.clone(), String::new());
        old.restore(k, now_ms);
        self.next_member = self.next_member.max(old.next_member);
        self.next_ban = self.next_ban.max(old.next_ban);
        self.next_invite = self.next_invite.max(old.next_invite);
        for (id, m) in old.members {
            self.members.entry(id).or_insert(m);
        }
        for i in old.invites {
            if self.invites.iter().all(|x| x.id != i.id && x.token != i.token) {
                self.invites.push(i);
            }
        }
        if self.password.is_none() {
            self.password = old.password;
        }
        vec![self.roster_msg(), self.invites_msg(), self.info_to(Target::Joined)]
    }

    /// Takes a kept session up again (a server started anew): every member is away as after a
    /// dropped connection, since `now_ms`, and comes back with its resume token within the grace
    /// time; the invites, bans and password hold as before. A member whose role does not read is left out.
    pub fn restore(&mut self, k: Kept, now_ms: i64) {
        self.waits = k.waits;
        self.next_member = self.next_member.max(k.next_member);
        self.next_ban = self.next_ban.max(k.next_ban);
        self.next_invite = self.next_invite.max(k.next_invite);
        if k.password_phc.is_some() {
            self.password = k.password_phc;
        }
        for m in k.members {
            let Ok(role) = Role::try_from(m.role) else { continue };
            if role == Role::Unspecified || m.resume.is_empty() {
                continue;
            }
            self.members.insert(
                m.id,
                Member {
                    id: m.id,
                    name: m.name,
                    role,
                    client_key: m.client_key,
                    resume: m.resume,
                    conn: None,
                    addr: String::new(),
                    loopback: false,
                    muted_until: m.muted_until,
                    left_at: now_ms,
                    presence: None,
                    dirty: false,
                    side: m.side,
                    maker: m.maker,
                    watchers: BTreeSet::new(),
                    frame: String::new(),
                    whole: false,
                },
            );
        }
        self.bans = k
            .bans
            .into_iter()
            .filter(|b| b.until == 0 || b.until > now_ms)
            .map(|b| BanEntry { id: b.id, name: b.name, client_key: b.client_key, addr: b.addr, until: b.until })
            .collect();
        self.invites = k
            .invites
            .into_iter()
            .filter(|i| i.expires > now_ms)
            .filter_map(|i| {
                let role = Role::try_from(i.role).ok()?;
                Some(Invite { id: i.id, token: i.token, role, uses: i.uses, expires: i.expires, label: i.label, redeemed: i.redeemed })
            })
            .collect();
    }
}

//! The 3DHeat session server: hosts a multiplayer session for the viewer.
//! Run standalone (`3dheat serve`) or embedded in the desktop app; either
//! way the host's own viewer is a client of it, with the host's token.
//!
//! - `session`: the rules, as pure logic (roles, limits, waiting room,
//!   invites, bans, follow, look-here, the operation log);
//! - `server`: the network around it (WebSocket, static files, assets by hash, TLS);
//! - `web`: the viewer's files, asked again on every load and kept per build;
//! - `proto`: the messages, generated from `native/proto/heat3d/session/v1/session.proto`.

#![forbid(unsafe_code)]

#[path = "../../say.rs"]
#[macro_use]
mod say;

/// The session messages, generated with the rest of the protocol in `heat3d-proto`.
pub mod proto {
    pub use heat3d_proto::session::v1::*;
}

pub mod auth;
pub mod bridge;
pub mod divert;
pub mod doc;
pub mod fog;
pub mod gateway;
pub mod ipc;
pub mod lan;
pub mod limits;
pub mod pieces;
pub mod proxy;
pub mod roles;
pub mod server;
pub mod session;
pub mod share;
pub mod text;
pub mod tls;
pub mod web;

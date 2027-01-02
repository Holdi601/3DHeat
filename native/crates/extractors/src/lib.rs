//! The Extractors manager of 3DHeat (docs/extractors.md).
//!
//! The extractors are separate programs, one per public repository, each
//! released on GitHub as an archive and a `SHA256SUMS`. This crate holds none
//! of their code: it finds their releases (only the repositories of the index
//! built in, `index::SHIPPED`), downloads and verifies an archive, unpacks it
//! into the user's own app data folder, and starts the program there as a
//! process of its own (`HEAT3D_MANAGED=1`, `HEAT3D_LEVELS`). Of the
//! user's games only a folder they chose by hand is kept (`folders`), on this
//! computer; what is installed is read from the folders.
//!
//! `route` serves it to the viewer's Extractors panel, to the owner of the
//! machine only.

// Unsafe code only where the system is asked for it, on Windows: which programs run (`procs`), the job that ends them
// with the app (`leash`), a window to the front (`front`).
#![deny(unsafe_code)]

pub mod content_watch;
mod cut_off;
#[path = "../../own_folders.rs"]
mod own_folders;
pub mod folders;
mod front;
pub mod leash;
pub mod lap_tool;
pub mod my_laps;
mod level_files;
pub mod my_maps;
pub mod index;
pub mod manager;
pub mod maps;
pub mod plugins;
pub mod procs;
pub mod route;
pub mod settings;
pub mod unpack;
pub mod update_watch;
pub mod verify;
pub mod version;

pub use manager::{Config, Manager};
pub use route::{router, Auth};

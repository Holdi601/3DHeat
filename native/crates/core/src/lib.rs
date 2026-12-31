//! The 3DHeat native core: reads telemetry with every core of the machine and
//! hands the viewer what it would have built itself.
//!
//! - `parquet`, `csv`, `acmi`, `container`: the readers, each giving exactly what
//!   the web app's own reader of that format gives (`src/data/`), only faster;
//! - `acmi_nearmiss`: the rows a Tacview recording's near misses give, as the page adds them;
//! - `filter`: the load plan's row filter, applied while reading;
//! - `sort` and `chunks`: rows by time across all cores, cut and quantised into
//!   the engine's GPU chunk layout;
//! - `build` and `dataset`: the viewer's whole dataset built here, held for the
//!   viewer to take by column and the engine by packed chunk;
//! - `derive`: the columns the page's load adds (event type, player or AI, vehicle
//!   class, values), worked out here by the page's plan;
//! - `tiles`: heat as a tile pyramid built out of core, cached on disk by filter hash;
//! - `bricks`: the same in 3D, an octree of 64^3 bricks for the cloud;
//! - `tracks`: the GPU tracks' keys over every row (the page's `gpuTracks/store.ts`, ported);
//! - `service`: the protocol (`heat3d-proto`) over any transport.

#[path = "../../say.rs"]
#[macro_use]
mod say;
#[path = "../../own_folders.rs"]
mod own_folders;

pub mod acmi;
pub mod acmi_nearmiss;
pub mod bricks;
pub mod blocks;
pub mod build;
pub mod bulk;
pub mod chunks;
pub mod container;
pub mod csv;
pub mod dataset;
pub mod derive;
pub mod derive_acmi;
pub mod filter;
pub mod hits;
pub mod jsnum;
pub mod memory;
pub mod packed;
pub mod parquet;
pub mod people;
pub mod search;
pub mod service;
pub mod shelf;
pub mod rowmodes;
pub mod source;
pub mod sort;
pub mod table;
pub mod tiles;
pub mod tiletable;
pub mod tracks;

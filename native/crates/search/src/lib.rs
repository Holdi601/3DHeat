//! "Find what stands out" over every row the core holds. The page keeps the rules: what a finding is, how it is tested
//! and said, all in one place (`src/insights`). What needs every row is counted here: the page sends what each column
//! means (`src/insights/core/plan.ts`), and gets
//!
//! 1. the few rows it judges from (`keep`), and those around the fights it asks about (`duels`),
//! 2. the tables its detectors work on (`count`), number for number what its own count makes.
//!
//! The rows go by in blocks, each count on its own thread, all of them seeing every block in the rows' order: a load
//! ten times as large takes ten times as long and not ten times the memory.

mod behaviour;
mod cqb;
mod duels;
mod js;
mod keep;
mod lens;
mod out;
mod pass;
mod rows;
mod work;

pub use duels::{duels, DuelPlan};
pub use keep::{gather, keep, Kept, KeepPlan, Marks};
pub use out::Bag;
pub use rows::{missing, Gate, Kind, Source, BLOCK, STOPPED};
pub use work::{count, quietly, CountPlan};

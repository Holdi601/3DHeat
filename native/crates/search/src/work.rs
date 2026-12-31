//! The counts side by side: one thread reads and resolves the blocks, each count takes them in order on its own.

use std::sync::mpsc::sync_channel;
use std::sync::Arc;

use serde::Deserialize;

use crate::behaviour::Behaviour;
use crate::cqb::Cqb;
use crate::keep::{Ghosts, KeepPlan, Kept};
use crate::lens::{Events, Lens};
use crate::out::Bag;
use crate::pass::{Meta, Pass};
use crate::rows::{Block, Columns, Fold, Gate, Reader, Resolver, Source};

/// Blocks a count may be behind the reader.
const BEHIND: usize = 2;

#[derive(Debug, Clone, Deserialize)]
pub struct CountPlan {
    pub meta: Meta,
    pub columns: Columns,
    pub events: Option<Events>,
    pub upm: f64,
}

/// This thread gives way to everything else on the machine.
pub fn quietly() {
    #[cfg(windows)]
    {
        extern "system" {
            fn GetCurrentThread() -> isize;
            fn SetThreadPriority(thread: isize, priority: i32) -> i32;
        }
        // SAFETY: the pseudo handle of this very thread; -1 is THREAD_PRIORITY_BELOW_NORMAL.
        unsafe {
            SetThreadPriority(GetCurrentThread(), -1);
        }
    }
    #[cfg(target_os = "linux")]
    {
        extern "C" {
            fn setpriority(which: i32, who: u32, nice: i32) -> i32;
        }
        // SAFETY: PRIO_PROCESS of 0 is the calling thread on Linux.
        unsafe {
            setpriority(0, 0, 10);
        }
    }
}

/// Every table the page's detectors work on, over all the rows.
pub fn count(src: &dyn Source, p: &CountPlan, k: &KeepPlan, kept: &Kept, gate: &dyn Gate) -> Result<Bag, String> {
    let c = &p.columns;
    let shooter = c.shooter.is_some();
    let mut folds: Vec<Box<dyn Fold>> = vec![Box::new(Pass::new(&p.meta, c.time, c.life, c.values.len())), Box::new(Lens::new(&p.meta, p.events.clone(), p.upm, shooter))];
    let shots = p.events.as_ref().map(|e| (e.launch, e.fire));
    folds.push(Box::new(Behaviour::new(&p.meta, p.upm, shots, shooter, c.time && c.person)));
    if let Some(q) = &c.cqb {
        folds.push(Box::new(Cqb::new(q.upm, c.session.is_some())));
    }
    std::thread::scope(|s| {
        let (sends, threads): (Vec<_>, Vec<_>) = folds
            .into_iter()
            .map(|mut fold| {
                let (tx, rx) = sync_channel::<Arc<Block>>(BEHIND);
                let t = s.spawn(move || {
                    quietly();
                    let mut whole = true;
                    loop {
                        match rx.recv() {
                            Ok(b) if b.n > 0 => fold.step(&b),
                            // An empty block is the end; a reader gone without one was stopped.
                            Ok(_) => break,
                            Err(_) => {
                                whole = false;
                                break;
                            }
                        }
                    }
                    let mut o = Bag::default();
                    if whole {
                        fold.done(&mut o);
                    }
                    o
                });
                (tx, t)
            })
            .unzip();
        let send = |b: Block| -> Result<(), String> {
            let b = Arc::new(b);
            sends.iter().try_for_each(|tx| tx.send(b.clone()).map_err(|_| "a count failed".to_owned()))
        };
        let read = (|| {
            let mut r = Reader::new(src);
            let cols = Resolver::new(c, &mut r)?;
            let mut ghosts = Ghosts::new(&kept.spans, k, &mut r)?;
            r.each(gate, |_, n, raw| {
                let mut b = cols.block(n, raw)?;
                ghosts.mark(&mut b, raw);
                send(b)
            })?;
            send(Block::default())
        })();
        drop(sends);
        let mut all = Bag::default();
        let mut failed = false;
        for t in threads {
            match t.join() {
                Ok(o) => all.join(o),
                Err(_) => failed = true,
            }
        }
        read?;
        if failed {
            return Err("a count failed".into());
        }
        Ok(all)
    })
}

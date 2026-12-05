//! Presents in step with the page (the app's window on Windows, a mailbox swap chain).
//!
//! The page draws its own layers over the viewport - labels, markers, the HUD, placed in the world
//! by the camera - and the compositor shows the page's frames and the viewport's presents each on
//! their own clock. Presented as soon as drawn, the world could show an older camera than the
//! labels over it (the page a frame or more ahead while the viewport worked on a big load).
//!
//! So each drawn picture is held, not presented: once the card has finished it, its packet's
//! sequence number goes into a few words of memory the page reads directly (`words`). The page,
//! at its next frame, places its layers by that packet's camera and names the picture in the
//! packet it sends (`SECTION_SHOW`, or `viewport_show` when it sends none); the viewport presents it
//! the moment that arrives. Both are put on screen from the same page frame, so they change on the
//! same display refresh. Pictures with no new camera (a level arriving under a still view) are
//! presented at once; a picture nobody names (the page gone quiet) after `UNNAMED_MS`.
//!
//! The words (u32, little-endian): 0 the drawn and finished packet waiting to be shown, 1 the last
//! one presented, 2 `MAGIC` once the viewport presents in step (absent: it does not, and the page
//! places its layers by its own camera), 3 pictures presented unnamed.

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::Arc;
use std::time::{Duration, Instant};

use heat3d_core::dataset::SharedMemory;

/// `words[2]` while the viewport presents in step: "SYN1".
pub const MAGIC: u32 = 0x5359_4e31;
/// A held picture presented although the page did not name it.
const UNNAMED_MS: u64 = 250;
/// Words the page reads.
pub const WORDS: usize = 4;

pub struct PresentSync {
    /// Keeps the memory alive while the words are written.
    _mem: Arc<dyn SharedMemory>,
    words: usize,
    held: Option<(wgpu::SurfaceTexture, u32, Instant)>,
    /// The newest picture the page named, and (with `lag`) the ones named in the last batch.
    named: u32,
    incoming: u32,
    last_batch: u32,
    lag: bool,
    presented: u32,
    unnamed: u32,
    finished: Sender<(Option<wgpu::SubmissionIndex>, u32)>,
}

// SAFETY: `words` points into `_mem`, shared memory that lives as long as this; written only through atomics.
unsafe impl Send for PresentSync {}

impl PresentSync {
    /// In step with the page through `mem` (at least `WORDS` u32); `None` where it is too small.
    pub fn new(mem: Arc<dyn SharedMemory>, device: wgpu::Device) -> Option<Self> {
        if mem.len() < WORDS * 4 || !(mem.ptr() as usize).is_multiple_of(4) {
            return None;
        }
        let words = mem.ptr() as usize;
        // `HEAT3D_VIEWPORT_SYNC_LAG=1`: a named picture presented one packet later (to measure the
        // page's own compositing latency against the viewport's).
        let lag = std::env::var("HEAT3D_VIEWPORT_SYNC_LAG").as_deref() == Ok("1");
        let (tx, rx) = channel::<(Option<wgpu::SubmissionIndex>, u32)>();
        let keep = mem.clone();
        // The card's finish of each held picture, waited for off the render thread; its number then
        // goes to the page.
        std::thread::Builder::new()
            .name("viewport present sync".into())
            .spawn(move || {
                let at = keep.ptr() as usize;
                for (i, seq) in rx {
                    if let Some(i) = i {
                        let _ = device.poll(wgpu::PollType::Wait { submission_index: Some(i), timeout: Some(Duration::from_secs(5)) });
                    }
                    word(at, 0).store(seq, Ordering::Release);
                }
            })
            .ok()?;
        let s = Self { _mem: mem, words, held: None, named: 0, incoming: 0, last_batch: 0, lag, presented: 0, unnamed: 0, finished: tx };
        for k in 0..WORDS {
            s.word(k).store(0, Ordering::Release);
        }
        s.word(2).store(MAGIC, Ordering::Release);
        Some(s)
    }

    fn word(&self, k: usize) -> &AtomicU32 {
        word(self.words, k)
    }

    /// The page named picture `seq` (a packet's `show`, or `viewport_show`).
    pub fn name(&mut self, seq: u32) {
        self.incoming = self.incoming.max(seq);
    }

    /// Before deciding what to draw: the names this batch brought take effect (with `lag`, those
    /// of the batch before).
    pub fn batch(&mut self) {
        if self.lag {
            self.named = self.named.max(self.last_batch);
            self.last_batch = self.incoming;
        } else {
            self.named = self.named.max(self.incoming);
        }
    }

    /// Whether a drawn picture waits to be named.
    pub fn holding(&self) -> bool {
        self.held.is_some()
    }

    /// How long the loop may wait for a message before the held picture is due unnamed.
    pub fn wait_hint(&self) -> Option<Duration> {
        self.held.as_ref().map(|h| Duration::from_millis(UNNAMED_MS).saturating_sub(h.2.elapsed()).max(Duration::from_millis(1)))
    }

    /// Presents the held picture if the page named it (or waited too long): whether it did.
    pub fn present_due(&mut self, queue: &wgpu::Queue) -> bool {
        let due = self.held.as_ref().is_some_and(|h| self.named >= h.1 || h.2.elapsed() >= Duration::from_millis(UNNAMED_MS));
        due && self.present_now(queue)
    }

    /// Presents the held picture now (a resize, the view covered, a read-back waiting): whether there was one.
    pub fn present_now(&mut self, queue: &wgpu::Queue) -> bool {
        let Some((f, seq, _)) = self.held.take() else { return false };
        if self.named < seq {
            self.unnamed += 1;
            self.word(3).store(self.unnamed, Ordering::Release);
        }
        queue.present(f);
        self.presented = self.presented.max(seq);
        self.word(1).store(self.presented, Ordering::Release);
        true
    }

    /// A drawn picture of packet `seq` (submitted as `submission`): held until the page names it,
    /// or presented at once where it shows no newer camera than the one on screen. Whether it was presented.
    pub fn hold(&mut self, f: wgpu::SurfaceTexture, seq: u32, submission: Option<wgpu::SubmissionIndex>, queue: &wgpu::Queue) -> bool {
        if seq <= self.presented {
            queue.present(f);
            return true;
        }
        self.held = Some((f, seq, Instant::now()));
        let _ = self.finished.send((submission, seq));
        false
    }

    /// A packet drawn where nothing is shown (the window covered): the page goes on with its camera.
    pub fn drawn_unseen(&mut self, seq: u32) {
        self.presented = self.presented.max(seq);
        self.word(1).store(self.presented, Ordering::Release);
        self.word(0).store(seq, Ordering::Release);
    }
}

fn word(at: usize, k: usize) -> &'static AtomicU32 {
    // SAFETY: `at` is the start of shared memory of at least `WORDS` u32, 4-aligned, kept alive by
    // the caller's `Arc` for as long as it writes.
    unsafe { AtomicU32::from_ptr((at as *mut u32).add(k)) }
}

//! The viewport's own GPU time a frame, for the page's governors. On the web a GPU that runs late
//! slows the page's frames, and the governors read that; natively the page keeps its 60 fps while
//! the viewport misses presents, so the viewport says what its frames cost (`gpuMs` in the snapshot).
//!
//! Timestamps at a frame's start and end where the card writes them inside an encoder, read back
//! through a ring of small buffers that are never waited on (a slot still on its way is skipped,
//! that frame goes untimed); otherwise the time from the submit until the queue reports it done.

use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

const SLOTS: usize = 4;
/// Timestamps a slot: the frame's start and end, then a start and end for each packet's heat (up to `HEAT_MAX`).
const HEAT_MAX: u32 = 3;
const STAMPS: u32 = 2 + 2 * HEAT_MAX;
const STRIDE: u64 = wgpu::QUERY_RESOLVE_BUFFER_ALIGNMENT;
/// The smoothed reading's weight for each new frame.
const ALPHA: f32 = 0.2;

const FREE: u8 = 0;
const WRITTEN: u8 = 1;
const MAPPING: u8 = 2;
const MAPPED: u8 = 3;
const FAILED: u8 = 4;

fn stamp_features() -> wgpu::Features {
    wgpu::Features::TIMESTAMP_QUERY | wgpu::Features::TIMESTAMP_QUERY_INSIDE_ENCODERS
}

/// The features the timer uses, where the adapter has them.
pub fn features(have: wgpu::Features) -> wgpu::Features {
    if have.contains(stamp_features()) { stamp_features() } else { wgpu::Features::empty() }
}

struct Slot {
    buf: wgpu::Buffer,
    state: Arc<AtomicU8>,
}

struct Stamps {
    set: wgpu::QuerySet,
    resolve: wgpu::Buffer,
    slots: Vec<Slot>,
    period_ns: f32,
}

#[derive(Default)]
pub struct GpuTimer {
    stamps: Option<Stamps>,
    current: Option<usize>,
    /// Heat intervals begun this frame, and whether one is open.
    heat_n: u32,
    heat_open: bool,
    /// Heat intervals each slot holds.
    counts: [u32; SLOTS],
    /// Submit-to-done times, ms, where there are no timestamps.
    done: Arc<Mutex<Vec<f32>>>,
    ms: Option<f32>,
    heat_ms: Option<f32>,
    heat_last: Option<f32>,
}

impl GpuTimer {
    pub fn new(device: &wgpu::Device, queue: &wgpu::Queue) -> Self {
        let stamps = device.features().contains(stamp_features()).then(|| Stamps {
            set: device.create_query_set(&wgpu::QuerySetDescriptor { label: Some("frame time"), ty: wgpu::QueryType::Timestamp, count: STAMPS * SLOTS as u32 }),
            resolve: device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("frame time resolve"),
                size: STRIDE * SLOTS as u64,
                usage: wgpu::BufferUsages::QUERY_RESOLVE | wgpu::BufferUsages::COPY_SRC,
                mapped_at_creation: false,
            }),
            slots: (0..SLOTS)
                .map(|_| Slot {
                    buf: device.create_buffer(&wgpu::BufferDescriptor {
                        label: Some("frame time read"),
                        size: STAMPS as u64 * 8,
                        usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
                        mapped_at_creation: false,
                    }),
                    state: Arc::new(AtomicU8::new(FREE)),
                })
                .collect(),
            period_ns: queue.get_timestamp_period(),
        });
        Self { stamps, ..Default::default() }
    }

    /// Whether frames are timed by the card's timestamps (else submit to done).
    pub fn stamped(&self) -> bool {
        self.stamps.is_some()
    }

    /// The frame's first command: its start time, when a slot is free.
    pub fn begin(&mut self, encoder: &mut wgpu::CommandEncoder) {
        self.current = None;
        self.heat_n = 0;
        self.heat_open = false;
        let Some(s) = &self.stamps else { return };
        if let Some(i) = s.slots.iter().position(|x| x.state.load(Ordering::Acquire) == FREE) {
            encoder.write_timestamp(&s.set, STAMPS * i as u32);
            self.current = Some(i);
        }
    }

    /// Before a packet's heat passes: the heat's own time (`gpuPassMs.heat`, which the page's
    /// sprite cap answers to), up to `HEAT_MAX` packets a frame.
    pub fn heat_begin(&mut self, encoder: &mut wgpu::CommandEncoder) {
        let (Some(s), Some(i)) = (&self.stamps, self.current) else { return };
        if self.heat_open || self.heat_n >= HEAT_MAX {
            return;
        }
        encoder.write_timestamp(&s.set, STAMPS * i as u32 + 2 + 2 * self.heat_n);
        self.heat_open = true;
    }

    /// After a packet's heat passes.
    pub fn heat_end(&mut self, encoder: &mut wgpu::CommandEncoder) {
        let (Some(s), Some(i)) = (&self.stamps, self.current) else { return };
        if !self.heat_open {
            return;
        }
        encoder.write_timestamp(&s.set, STAMPS * i as u32 + 3 + 2 * self.heat_n);
        self.heat_n += 1;
        self.heat_open = false;
    }

    /// The frame's last command: its end time, resolved into the slot's read buffer.
    pub fn end(&mut self, encoder: &mut wgpu::CommandEncoder) {
        if self.heat_open {
            self.heat_end(encoder);
        }
        let (Some(s), Some(i)) = (&self.stamps, self.current) else { return };
        let q = STAMPS * i as u32;
        encoder.write_timestamp(&s.set, q + 1);
        // Only the stamps written: the frame's two and the heat's.
        let n = 2 + 2 * self.heat_n;
        encoder.resolve_query_set(&s.set, q..q + n, &s.resolve, STRIDE * i as u64);
        encoder.copy_buffer_to_buffer(&s.resolve, STRIDE * i as u64, &s.slots[i].buf, 0, n as u64 * 8);
        self.counts[i] = self.heat_n;
        s.slots[i].state.store(WRITTEN, Ordering::Release);
    }

    /// Right after the frame's submit: its slot mapped (read on a later `collect`), or without
    /// timestamps the submit's clock started.
    pub fn submitted(&mut self, queue: &wgpu::Queue) {
        match (&self.stamps, self.current.take()) {
            (Some(s), Some(i)) => {
                let slot = &s.slots[i];
                if slot.state.load(Ordering::Acquire) != WRITTEN {
                    return;
                }
                slot.state.store(MAPPING, Ordering::Release);
                let state = slot.state.clone();
                slot.buf.slice(..).map_async(wgpu::MapMode::Read, move |r| state.store(if r.is_ok() { MAPPED } else { FAILED }, Ordering::Release));
            }
            (Some(_), None) => {}
            (None, _) => {
                let t = Instant::now();
                let done = self.done.clone();
                queue.on_submitted_work_done(move || done.lock().unwrap().push(t.elapsed().as_secs_f32() * 1e3));
            }
        }
    }

    /// Takes the readings that have arrived (after `device.poll`); never waits.
    pub fn collect(&mut self) {
        let mut got: Vec<f32> = std::mem::take(&mut *self.done.lock().unwrap());
        let mut heat: Vec<(f32, f32)> = Vec::new();
        if let Some(s) = &self.stamps {
            for (k, slot) in s.slots.iter().enumerate() {
                match slot.state.load(Ordering::Acquire) {
                    MAPPED => {
                        if let Ok(data) = slot.buf.slice(..).get_mapped_range() {
                            let at = |j: usize| u64::from_le_bytes(data[j * 8..j * 8 + 8].try_into().unwrap());
                            let ms = |a: u64, b: u64| if b > a { Some((b - a) as f32 * s.period_ns / 1e6) } else { None };
                            if let Some(x) = ms(at(0), at(1)) {
                                got.push(x);
                            }
                            let n = self.counts[k] as usize;
                            let parts: Vec<f32> = (0..n).filter_map(|h| ms(at(2 + 2 * h), at(3 + 2 * h))).collect();
                            if let Some(&last) = parts.last() {
                                // A packet's heat, as the page's frame is one packet: the mean of the frame's.
                                heat.push((parts.iter().sum::<f32>() / parts.len() as f32, last));
                            }
                        }
                        slot.buf.unmap();
                        slot.state.store(FREE, Ordering::Release);
                    }
                    FAILED => slot.state.store(FREE, Ordering::Release),
                    _ => {}
                }
            }
        }
        for x in got {
            // Every reading, however long: a frame of a huge load can take seconds, and dropping those
            // as stalls left the governors reading the last short frame while presents took a second.
            if x.is_finite() && x >= 0.0 {
                self.ms = Some(self.ms.map_or(x, |m| m + (x - m) * ALPHA));
            }
        }
        for (x, last) in heat {
            if x.is_finite() && x >= 0.0 {
                self.heat_ms = Some(self.heat_ms.map_or(x, |m| m + (x - m) * ALPHA));
                self.heat_last = Some(last);
            }
        }
    }

    /// The heat passes' GPU time a packet, smoothed, and the last packet's, ms; None without
    /// timestamps or before the first reading.
    pub fn heat_ms(&self) -> Option<(f32, f32)> {
        self.heat_ms.zip(self.heat_last)
    }

    /// The frames' GPU time, smoothed, ms; None before the first reading.
    pub fn ms(&self) -> Option<f32> {
        self.ms
    }
}

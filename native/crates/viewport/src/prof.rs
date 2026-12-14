//! Where a frame's time goes, with `HEAT3D_VIEWPORT_PROFILE=1`: GPU timestamps between the frame's
//! passes (scene, bin, resolve, fold, list, composite, ...) and the CPU's phases (absorb, encode,
//! submit, the wait for an image), summed by label and written to the viewport log
//! (`HEAT3D_VIEWPORT_LOG`) every few seconds as p50 / p99 / max a frame. Off, every call is a
//! branch on a bool. A ring of read buffers that is never waited on, as `gputime.rs`.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::Arc;
use std::time::Instant;

const SLOTS: usize = 6;
const STAMPS: u32 = 96;
const PRINT_SECS: f32 = 3.0;

const FREE: u8 = 0;
const WRITTEN: u8 = 1;
const MAPPING: u8 = 2;
const MAPPED: u8 = 3;
const FAILED: u8 = 4;
/// The bin list's head: rows each entry asked to list, then each one's room.
const LIST_WORDS: u64 = 2 * crate::generated::BIN_SLOTS as u64;

struct Slot {
    buf: wgpu::Buffer,
    state: Arc<AtomicU8>,
    labels: Vec<&'static str>,
    /// The bin list's counters were copied after the stamps (copy_list).
    list: bool,
    /// What the frame's heat drew (`info` then), for the trace.
    info: String,
}

struct Gpu {
    set: wgpu::QuerySet,
    resolve: wgpu::Buffer,
    slots: Vec<Slot>,
    period_ns: f32,
}

#[derive(Default)]
pub struct Profile {
    gpu: Option<Gpu>,
    on: bool,
    current: Option<usize>,
    labels: Vec<&'static str>,
    gpu_ms: BTreeMap<&'static str, Vec<f32>>,
    cpu_ms: BTreeMap<&'static str, Vec<f32>>,
    /// This frame's CPU phases, summed by label until `cpu_frame`.
    cpu_now: BTreeMap<&'static str, f32>,
    cpu_at: Option<Instant>,
    printed: Option<Instant>,
    /// What the last heat pass drew (size, sprite texels), for the log line.
    pub info: String,
    list_copied: bool,
    /// The same readings since the last `take_json` (a probe's span), apart from the log's.
    taken_gpu: BTreeMap<&'static str, Vec<f32>>,
    taken_cpu: BTreeMap<&'static str, Vec<f32>>,
    /// `HEAT3D_VIEWPORT_TRACE=<file>`: a line a frame, its passes' GPU ms and what its heat drew.
    trace: Option<std::fs::File>,
}

/// Readings kept a label between two `take_json`s at most (a probe reads every few seconds).
const TAKEN_MAX: usize = 1 << 16;

fn keep(m: &mut BTreeMap<&'static str, Vec<f32>>, k: &'static str, v: f32) {
    let e = m.entry(k).or_default();
    if e.len() < TAKEN_MAX {
        e.push(v);
    }
}

/// `{"label":[p50,p99,max,n],...}` of each label's readings, emptied.
pub fn quantiles_json(m: &mut BTreeMap<&'static str, Vec<f32>>) -> String {
    let mut parts = Vec::new();
    for (k, v) in m.iter_mut() {
        if v.is_empty() {
            continue;
        }
        v.sort_by(|a, b| a.total_cmp(b));
        let q = |p: f32| v[((v.len() - 1) as f32 * p).round() as usize];
        parts.push(format!("{k:?}:[{:.3},{:.3},{:.3},{}]", q(0.5), q(0.99), v[v.len() - 1], v.len()));
    }
    m.clear();
    format!("{{{}}}", parts.join(","))
}

impl Profile {
    pub fn new(device: &wgpu::Device, queue: &wgpu::Queue) -> Self {
        let on = std::env::var("HEAT3D_VIEWPORT_PROFILE").is_ok_and(|v| v == "1");
        if !on {
            return Self::default();
        }
        let have = device.features().contains(wgpu::Features::TIMESTAMP_QUERY | wgpu::Features::TIMESTAMP_QUERY_INSIDE_ENCODERS);
        let gpu = have.then(|| Gpu {
            set: device.create_query_set(&wgpu::QuerySetDescriptor { label: Some("profile"), ty: wgpu::QueryType::Timestamp, count: STAMPS * SLOTS as u32 }),
            resolve: device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("profile resolve"),
                size: STAMPS as u64 * 8 * SLOTS as u64,
                usage: wgpu::BufferUsages::QUERY_RESOLVE | wgpu::BufferUsages::COPY_SRC,
                mapped_at_creation: false,
            }),
            slots: (0..SLOTS)
                .map(|_| Slot {
                    buf: device.create_buffer(&wgpu::BufferDescriptor {
                        label: Some("profile read"),
                        size: STAMPS as u64 * 8 + LIST_WORDS * 4,
                        usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
                        mapped_at_creation: false,
                    }),
                    state: Arc::new(AtomicU8::new(FREE)),
                    labels: Vec::new(),
                    list: false,
                    info: String::new(),
                })
                .collect(),
            period_ns: queue.get_timestamp_period(),
        });
        if !have {
            crate::note("viewport profile: no timestamps on this device, CPU phases only");
        }
        let trace = std::env::var("HEAT3D_VIEWPORT_TRACE").ok().and_then(|p| std::fs::File::create(p).ok());
        Self { gpu, on, printed: Some(Instant::now()), trace, ..Default::default() }
    }

    pub fn on(&self) -> bool {
        self.on
    }

    /// The frame's first GPU stamp.
    pub fn begin(&mut self, encoder: &mut wgpu::CommandEncoder) {
        self.current = None;
        self.labels.clear();
        let Some(g) = &self.gpu else { return };
        if let Some(i) = g.slots.iter().position(|x| x.state.load(Ordering::Acquire) == FREE) {
            encoder.write_timestamp(&g.set, STAMPS * i as u32);
            self.current = Some(i);
            self.labels.push("start");
        }
    }

    /// The bin list's counters, read with this frame's stamps: rows listed (splatted exactly) a frame.
    pub fn copy_list(&mut self, encoder: &mut wgpu::CommandEncoder, list: &wgpu::Buffer) {
        let (Some(g), Some(i)) = (&self.gpu, self.current) else { return };
        encoder.copy_buffer_to_buffer(list, 0, &g.slots[i].buf, STAMPS as u64 * 8, LIST_WORDS * 4);
        self.list_copied = true;
    }

    /// A stamp closing the interval since the last one, booked to `label`.
    pub fn mark(&mut self, encoder: &mut wgpu::CommandEncoder, label: &'static str) {
        let (Some(g), Some(i)) = (&self.gpu, self.current) else { return };
        let n = self.labels.len() as u32;
        if n >= STAMPS {
            return;
        }
        encoder.write_timestamp(&g.set, STAMPS * i as u32 + n);
        self.labels.push(label);
    }

    /// Stamps at the start and the end of a render pass (`timestamp_writes`): a stamp written between
    /// passes is not held back until the pass before it is done (D3D12 drew the figures' scene pass in
    /// the next interval), the pass's own are. `label` gets the pass's time, `label`.wait the time
    /// from the stamp before to the pass's start. None while not profiling.
    pub fn pass_writes(&mut self, label: &'static str, wait: &'static str) -> Option<wgpu::RenderPassTimestampWrites<'_>> {
        let (Some(g), Some(i)) = (&self.gpu, self.current) else { return None };
        let n = self.labels.len() as u32;
        if n + 2 > STAMPS {
            return None;
        }
        self.labels.push(wait);
        self.labels.push(label);
        Some(wgpu::RenderPassTimestampWrites { query_set: &g.set, beginning_of_pass_write_index: Some(STAMPS * i as u32 + n), end_of_pass_write_index: Some(STAMPS * i as u32 + n + 1) })
    }

    /// The frame's last stamp, resolved into the slot's read buffer.
    pub fn end(&mut self, encoder: &mut wgpu::CommandEncoder) {
        self.mark(encoder, "tail");
        let (Some(g), Some(i)) = (&mut self.gpu, self.current) else { return };
        let n = self.labels.len() as u32;
        let base = STAMPS as u64 * 8 * i as u64;
        encoder.resolve_query_set(&g.set, STAMPS * i as u32..STAMPS * i as u32 + n, &g.resolve, base);
        encoder.copy_buffer_to_buffer(&g.resolve, base, &g.slots[i].buf, 0, n as u64 * 8);
        g.slots[i].labels = std::mem::take(&mut self.labels);
        g.slots[i].list = std::mem::take(&mut self.list_copied);
        if self.trace.is_some() {
            g.slots[i].info.clone_from(&self.info);
        }
        g.slots[i].state.store(WRITTEN, Ordering::Release);
    }

    pub fn submitted(&mut self) {
        let (Some(g), Some(i)) = (&self.gpu, self.current.take()) else { return };
        let slot = &g.slots[i];
        if slot.state.load(Ordering::Acquire) != WRITTEN {
            return;
        }
        slot.state.store(MAPPING, Ordering::Release);
        let state = slot.state.clone();
        slot.buf.slice(..).map_async(wgpu::MapMode::Read, move |r| state.store(if r.is_ok() { MAPPED } else { FAILED }, Ordering::Release));
    }

    /// Starts the CPU's clock for the next phase.
    pub fn cpu_start(&mut self) {
        if self.on {
            self.cpu_at = Some(Instant::now());
        }
    }

    /// The CPU time since the last phase, booked to `label`.
    pub fn cpu(&mut self, label: &'static str) {
        if !self.on {
            return;
        }
        let now = Instant::now();
        if let Some(t) = self.cpu_at {
            *self.cpu_now.entry(label).or_default() += (now - t).as_secs_f32() * 1e3;
        }
        self.cpu_at = Some(now);
    }

    /// A CPU time measured elsewhere, booked to `label` for this frame.
    pub fn cpu_add(&mut self, label: &'static str, ms: f32) {
        if self.on {
            *self.cpu_now.entry(label).or_default() += ms;
        }
    }

    /// A GPU time measured elsewhere (a submit of its own: the heat sums' build steps), booked to `label`
    /// as a reading of its own.
    pub fn gpu_add(&mut self, label: &'static str, ms: f32) {
        if self.on {
            self.gpu_ms.entry(label).or_default().push(ms);
            keep(&mut self.taken_gpu, label, ms);
        }
    }

    /// The frame's CPU phases into the record.
    pub fn cpu_frame(&mut self) {
        if !self.on {
            return;
        }
        for (k, v) in std::mem::take(&mut self.cpu_now) {
            self.cpu_ms.entry(k).or_default().push(v);
            keep(&mut self.taken_cpu, k, v);
        }
    }

    /// Each pass's GPU time and each CPU phase a frame since the last call, as p50 / p99 / max / frames
    /// (`{"gpu":{..},"cpu":{..}}`, `viewport_times` "passes"); null while not profiling.
    pub fn take_json(&mut self) -> String {
        if !self.on {
            return "null".to_owned();
        }
        format!("{{\"gpu\":{},\"cpu\":{}}}", quantiles_json(&mut self.taken_gpu), quantiles_json(&mut self.taken_cpu))
    }

    /// The readings that have arrived (after `device.poll`), and every few seconds the log line.
    pub fn collect(&mut self, extra: &str) {
        if !self.on {
            return;
        }
        if let Some(g) = &self.gpu {
            for slot in &g.slots {
                match slot.state.load(Ordering::Acquire) {
                    MAPPED => {
                        if let Ok(data) = slot.buf.slice(..).get_mapped_range() {
                            let at = |j: usize| u64::from_le_bytes(data[j * 8..j * 8 + 8].try_into().unwrap());
                            let mut sums: BTreeMap<&'static str, f32> = BTreeMap::new();
                            for j in 1..slot.labels.len() {
                                let (a, b) = (at(j - 1), at(j));
                                let ms = if b >= a { (b - a) as f32 * g.period_ns / 1e6 } else { 0.0 };
                                *sums.entry(slot.labels[j]).or_default() += ms;
                            }
                            let n = slot.labels.len();
                            if n > 1 {
                                let (a, b) = (at(0), at(n - 1));
                                sums.insert("TOTAL", if b >= a { (b - a) as f32 * g.period_ns / 1e6 } else { 0.0 });
                            }
                            if slot.list {
                                let word = |j: usize| u32::from_le_bytes(data[STAMPS as usize * 8 + j * 4..STAMPS as usize * 8 + j * 4 + 4].try_into().unwrap()) as f32;
                                let half = LIST_WORDS as usize / 2;
                                let asked: f32 = (0..half).map(word).sum();
                                let listed: f32 = (0..half).map(|j| word(j).min(word(half + j))).sum();
                                sums.insert("listAskedK", asked / 1e3);
                                sums.insert("listedK", listed / 1e3);
                                // Rows asked past an entry's room: drawn, but binned at the largest radius
                                // instead of splatted. 0 since the list has room for every row (`listRounds`).
                                sums.insert("listOver", (0..half).map(|j| (word(j) - word(half + j)).max(0.0)).sum());
                            }
                            if let Some(f) = self.trace.as_mut() {
                                use std::io::Write;
                                let parts: Vec<String> = sums.iter().filter(|(_, v)| **v >= 0.05).map(|(k, v)| format!("{k} {v:.2}")).collect();
                                let _ = writeln!(f, "{} | {}", parts.join(" "), slot.info);
                            }
                            for (k, v) in sums {
                                self.gpu_ms.entry(k).or_default().push(v);
                                keep(&mut self.taken_gpu, k, v);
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
        let due = self.printed.is_none_or(|t| t.elapsed().as_secs_f32() >= PRINT_SECS);
        if !due {
            return;
        }
        self.printed = Some(Instant::now());
        let fmt = |m: &mut BTreeMap<&'static str, Vec<f32>>| {
            let mut parts = Vec::new();
            for (k, v) in m.iter_mut() {
                if v.is_empty() {
                    continue;
                }
                v.sort_by(|a, b| a.total_cmp(b));
                let q = |p: f32| v[((v.len() - 1) as f32 * p).round() as usize];
                parts.push(format!("{k} {:.2}/{:.2}/{:.2}", q(0.5), q(0.99), v[v.len() - 1]));
            }
            let n = m.values().map(|v| v.len()).max().unwrap_or(0);
            m.clear();
            format!("n={n} {}", parts.join(" | "))
        };
        let gpu = fmt(&mut self.gpu_ms);
        let cpu = fmt(&mut self.cpu_ms);
        crate::note(&format!("viewport profile gpu ms p50/p99/max: {gpu}"));
        crate::note(&format!("viewport profile cpu ms p50/p99/max: {cpu}{extra} | {}", self.info));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quantiles_per_label_then_empty() {
        let mut m: BTreeMap<&'static str, Vec<f32>> = BTreeMap::new();
        for v in [3.0, 1.0, 2.0] {
            keep(&mut m, "bin", v);
        }
        keep(&mut m, "fold", 0.5);
        assert_eq!(quantiles_json(&mut m), r#"{"bin":[2.000,3.000,3.000,3],"fold":[0.500,0.500,0.500,1]}"#);
        assert_eq!(quantiles_json(&mut m), "{}");
    }
}

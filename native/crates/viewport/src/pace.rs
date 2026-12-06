//! Each page frame presented on the page's own beat.
//!
//! The page draws a frame at each of its display refreshes and sends the packet once its own work
//! for the frame is done: 8 to 12 ms after the frame began in a busy Match tab, and now and then 20
//! (a longer layout, a slice of background work, the machine busy). Presented as soon as drawn, the
//! pictures came 16.7 ms apart on average but 25-30 ms apart whenever one frame's work ran longer than
//! the one before (and 5 ms apart right after): the page's frames p99 16.8 ms, the viewport's presents
//! p99 28 ms, the compositor showing one frame twice and skipping the next.
//!
//! So each frame is presented a fixed time after the page's frame began (its clock, `F_FRAME_TIME`),
//! the time most frames reach the viewport by: their lateness (arrival minus the page's clock) over the
//! last second, its 95th percentile, at most `MAX_HOLD_MS` over the quickest. A frame drawn before
//! then waits for it; one later is presented at once. The pictures then keep the page's own spacing:
//! a few milliseconds more latency for no beat. Off by default until measured on an idle machine:
//! `HEAT3D_VIEWPORT_PACE=on` (or a number, 0.5-1, the percentile) turns it on.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use crate::clock::FRAME_TIME_WRAP;

/// The share of frames that come in time for their present, by default.
pub const QUANTILE: f64 = 0.95;
/// A frame waits at most this long past the quickest lateness of the last second, ms: the latency
/// pacing adds is bounded, whatever a busy page does.
pub const MAX_HOLD_MS: f64 = 10.0;
/// Frames' lateness kept (about a second of them).
const WINDOW: usize = 64;
/// Fewer frames than this seen: presented as drawn.
const MIN_SEEN: usize = 16;
/// A wait longer than this is not a frame on its beat (the clocks jumped): presented at once.
const MAX_WAIT: Duration = Duration::from_millis(25);

pub struct Pacer {
    off: bool,
    quantile: f64,
    epoch: Option<Instant>,
    last_wrapped: Option<f64>,
    unwrapped: f64,
    /// Arrival minus the page's clock, ms (an offset between the two clocks plus the frame's way).
    latency: VecDeque<f64>,
    /// The page clock of the last frame seen, ms.
    frame_ms: Option<f64>,
    /// The target lateness, worked out when a frame comes.
    target: Option<f64>,
}

impl Pacer {
    pub fn new() -> Pacer {
        let v = std::env::var("HEAT3D_VIEWPORT_PACE").unwrap_or_default();
        let q = v.parse::<f64>().ok().filter(|q| (0.5..=1.0).contains(q));
        Pacer { off: !(v == "on" || q.is_some()), quantile: q.unwrap_or(QUANTILE), epoch: None, last_wrapped: None, unwrapped: 0.0, latency: VecDeque::new(), frame_ms: None, target: None }
    }

    fn ms(&mut self, t: Instant) -> f64 {
        let e = *self.epoch.get_or_insert(t);
        t.saturating_duration_since(e).as_secs_f64() * 1e3
    }

    /// A page frame as it comes: its clock as sent (`F_FRAME_TIME`, wrapped) and when it came.
    pub fn seen(&mut self, frame_time: f64, at: Instant) {
        if self.off {
            return;
        }
        let at_ms = self.ms(at);
        let page_ms = match self.last_wrapped {
            Some(prev) => self.unwrapped + (frame_time - prev).rem_euclid(FRAME_TIME_WRAP),
            None => frame_time,
        };
        // The same frame time again (a frame sent twice, the labels alone): its lateness is not a frame's.
        let fresh = self.frame_ms.is_none_or(|f| page_ms > f);
        self.last_wrapped = Some(frame_time);
        self.unwrapped = page_ms;
        self.frame_ms = Some(page_ms);
        if fresh {
            self.latency.push_back(at_ms - page_ms);
            if self.latency.len() > WINDOW {
                self.latency.pop_front();
            }
            self.target = None;
            if self.latency.len() >= MIN_SEEN {
                let mut s: Vec<f64> = self.latency.iter().copied().collect();
                s.sort_by(f64::total_cmp);
                let q = s[((s.len() - 1) as f64 * self.quantile).round() as usize];
                self.target = Some(q.min(s[0] + MAX_HOLD_MS));
            }
        }
    }

    /// When the last frame seen is due on screen, if it is to wait for it.
    pub fn present_at(&self) -> Option<Instant> {
        if self.off {
            return None;
        }
        let at = self.frame_ms? + self.target?;
        Some(self.epoch? + Duration::from_secs_f64(at.max(0.0) / 1e3))
    }

    /// Waits until the last frame seen is due (at most `MAX_WAIT`); returns the wait, ms.
    pub fn hold(&self) -> f32 {
        let Some(at) = self.present_at() else { return 0.0 };
        let now = Instant::now();
        if at <= now || at - now > MAX_WAIT {
            return 0.0;
        }
        // Slept to a millisecond before, then the last of it spun: a sleep may overshoot by one.
        if at - now > Duration::from_millis(1) {
            std::thread::sleep(at - now - Duration::from_millis(1));
        }
        while Instant::now() < at {
            std::hint::spin_loop();
        }
        now.elapsed().as_secs_f32() * 1e3
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pacer(q: f64) -> Pacer {
        Pacer { off: false, quantile: q, epoch: None, last_wrapped: None, unwrapped: 0.0, latency: VecDeque::new(), frame_ms: None, target: None }
    }

    /// Frames 16.7 ms apart on the page's clock, each sent after its own work (10 ms, every fifth
    /// 20 ms): presented at their beat, at the lateness most come by, the late ones as they come.
    #[test]
    fn frames_keep_the_pages_beat() {
        let mut p = pacer(0.75);
        let t0 = Instant::now();
        let mut presents = Vec::new();
        for i in 0..80 {
            let page = 1000.0 + i as f64 * 16.7;
            let work = if i % 5 == 4 { 20.0 } else { 10.0 };
            let arrive = t0 + Duration::from_secs_f64((page + work + 3.0) / 1e3);
            p.seen(page % FRAME_TIME_WRAP, arrive);
            let at = p.present_at().map_or(arrive, |a| a.max(arrive));
            presents.push(at);
        }
        let gaps: Vec<f64> = presents.windows(2).skip(20).map(|w| (w[1] - w[0]).as_secs_f64() * 1e3).collect();
        // On the beat but around the late frames (each 10 ms late: one gap longer, the next shorter).
        let on_beat = gaps.iter().filter(|g| (**g - 16.7).abs() < 0.01).count();
        assert!(on_beat >= gaps.len() * 6 / 10, "{gaps:?}");
        assert!(gaps.iter().all(|g| *g < 16.7 + 10.0 + 0.01), "{gaps:?}");
    }

    /// The wait is bounded: lateness that spreads wide holds a frame at most `MAX_HOLD_MS` past the
    /// quickest.
    #[test]
    fn the_hold_is_bounded() {
        let mut p = pacer(0.95);
        let t0 = Instant::now();
        for i in 0..64 {
            let page = i as f64 * 16.7;
            let late = if i % 2 == 0 { 5.0 } else { 40.0 };
            p.seen(page, t0 + Duration::from_secs_f64((page + late) / 1e3));
        }
        let page = 64.0 * 16.7;
        p.seen(page, t0 + Duration::from_secs_f64((page + 5.0) / 1e3));
        let at = p.present_at().unwrap();
        let due = (at - t0).as_secs_f64() * 1e3 - page;
        assert!((due - (5.0 + MAX_HOLD_MS)).abs() < 0.01, "{due}");
    }

    /// The page's clock wraps (`FRAME_TIME_WRAP`) without a jump.
    #[test]
    fn the_clock_wraps() {
        let mut p = pacer(0.95);
        let t0 = Instant::now();
        let start = FRAME_TIME_WRAP - 20.0 * 16.7;
        for i in 0..40 {
            let page = start + i as f64 * 16.7;
            p.seen(page % FRAME_TIME_WRAP, t0 + Duration::from_secs_f64((page - start + 12.0) / 1e3));
        }
        let at = p.present_at().unwrap();
        let due = (at - t0).as_secs_f64() * 1e3;
        assert!((due - (39.0 * 16.7 + 12.0)).abs() < 0.01, "{due}");
    }

    /// Off: never held.
    #[test]
    fn off_presents_as_drawn() {
        let mut p = pacer(0.95);
        p.off = true;
        let t0 = Instant::now();
        for i in 0..40 {
            p.seen(i as f64 * 16.7, t0 + Duration::from_millis(i * 17));
        }
        assert!(p.present_at().is_none());
        assert_eq!(p.hold(), 0.0);
    }
}

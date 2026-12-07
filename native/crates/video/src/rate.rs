//! The bitrate a member's link takes, from the member's receiver reports (loss
//! and round trip, about every second) - not from the WebRTC library's own
//! estimator, whose pacer sends at only 1.1x its estimate: with a still view
//! sending little, the estimate stayed at what was sent and every picture after
//! a camera turn (the whole picture new, several times the usual size) was
//! spread over 50-100 ms before the last packet left (H.264 camera-to-picture
//! 116-148 ms against 48 ms unpaced, measured on one PC). Pictures go out at
//! once now, each kept to about a frame's share of the bitrate by the encoder.
//!
//! Loss over 10 % lowers the rate by half the loss; a round trip grown well past
//! its floor (a queue building up in a router or, over TCP, in the socket) lowers
//! it by 15 %, or by 40 % past 200 ms; packets a TCP link had no room for
//! (`tcp.rs`) by 20 %. A clean link raises it by 8 % a report, up to the role's
//! limit (as WebRTC's own loss-based controller: hold between 2 and 10 % loss).

use std::time::{Duration, Instant};

pub struct RateControl {
    kbps: f32,
    min: f32,
    max: f32,
    /// The round trip's floor over the last ten seconds: (ms, when).
    floor: Option<(f32, Instant)>,
    /// The last report's round trip (ms): a queue counts when two reports in a row show it (a
    /// lone spike over TCP is one resend holding the line, not a link too slow).
    last_rtt: Option<f32>,
}

/// A queue this much over the round trip's floor (ms) holds the rate; twice it lowers it.
const QUEUE_MS: f32 = 30.0;
const QUEUE_BAD_MS: f32 = 60.0;
const QUEUE_WORST_MS: f32 = 200.0;
const FLOOR_FOR: Duration = Duration::from_secs(10);
/// Some loss (2-10 %) on a round trip this long (ms) lowers the rate slowly, down to this (kbit/s).
const LOSSY_FAR_MS: f32 = 80.0;
const LOSSY_FAR_KBPS: f32 = 1000.0;

impl RateControl {
    pub fn new(start_kbps: u32, min_kbps: u32, max_kbps: u32) -> Self {
        let (min, max) = (min_kbps as f32, max_kbps.max(min_kbps) as f32);
        Self {
            kbps: (start_kbps as f32).clamp(min, max),
            min,
            max,
            floor: None,
            last_rtt: None,
        }
    }

    pub fn kbps(&self) -> u32 {
        self.kbps as u32
    }

    /// A receiver report: its loss fraction (0-1) and round trip, and packets dropped for a full
    /// TCP queue since the last one. The new rate.
    pub fn report(&mut self, now: Instant, loss: Option<f32>, rtt: Option<Duration>, tcp_dropped: u64) -> u32 {
        let loss = loss.unwrap_or(0.0).clamp(0.0, 1.0);
        let queue = rtt.map(|r| {
            let ms = r.as_secs_f32() * 1e3;
            match self.floor {
                Some((f, at)) if ms >= f && now.saturating_duration_since(at) < FLOOR_FOR => {}
                // A lower floor, or the old one too old: this one (a floor raised slowly, so a
                // route that got longer is learnt, a queue is not).
                Some((f, _)) if ms > f => self.floor = Some((f + (ms - f) * 0.25, now)),
                _ => self.floor = Some((ms, now)),
            }
            let both = self.last_rtt.map_or(ms, |l| l.min(ms));
            self.last_rtt = Some(ms);
            (both - self.floor.map(|f| f.0).unwrap_or(ms)).max(0.0)
        });
        let q = queue.unwrap_or(0.0);
        let rtt_ms = rtt.map_or(0.0, |r| r.as_secs_f32() * 1e3);
        let k = if tcp_dropped > 0 {
            0.8
        } else if loss > 0.10 {
            1.0 - 0.5 * loss
        } else if q > QUEUE_WORST_MS {
            0.6
        } else if q > QUEUE_BAD_MS {
            0.85
        } else if loss < 0.02 && q <= QUEUE_MS {
            1.08
        } else if loss >= 0.02 && rtt_ms >= LOSSY_FAR_MS && self.kbps > LOSSY_FAR_KBPS {
            // Losses on a long route: each one waits a round trip for its resend and holds the
            // pictures behind it; fewer packets a picture, fewer pictures hit. With FEC too: kept
            // at 3 Mbit/s, a key frame's 100+ packets lost twice over at 5 % stalled the picture
            // 3 s (and it was asked again), where 1 Mbit/s did not.
            0.92
        } else {
            1.0
        };
        self.kbps = (self.kbps * k).clamp(self.min, self.max);
        self.kbps()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ms(v: u64) -> Option<Duration> {
        Some(Duration::from_millis(v))
    }

    #[test]
    fn a_clean_link_climbs_to_the_limit() {
        let mut r = RateControl::new(1000, 300, 4000);
        let t = Instant::now();
        for i in 0..30 {
            r.report(t + Duration::from_secs(i), Some(0.0), ms(20), 0);
        }
        assert_eq!(r.kbps(), 4000);
    }

    #[test]
    fn some_loss_holds_and_heavy_loss_lowers() {
        let t = Instant::now();
        let mut r = RateControl::new(2000, 300, 4000);
        for i in 0..10 {
            r.report(t + Duration::from_secs(i), Some(0.05), ms(40), 0);
        }
        assert_eq!(r.kbps(), 2000, "5 % loss (repaired by resending) on a short route: the rate holds");
        r.report(t + Duration::from_secs(11), Some(0.3), ms(40), 0);
        assert_eq!(r.kbps(), 1700);
        // On a long route the same loss lowers it slowly, to 1 Mbit/s at the least.
        let mut r = RateControl::new(2000, 300, 4000);
        for i in 12..40 {
            r.report(t + Duration::from_secs(i), Some(0.05), ms(160), 0);
        }
        assert!((900..1100).contains(&r.kbps()), "{}", r.kbps());
    }

    #[test]
    fn a_growing_queue_lowers_the_rate_down_to_the_floor() {
        let t = Instant::now();
        let mut r = RateControl::new(4000, 300, 4000);
        r.report(t, Some(0.0), ms(40), 0);
        // A lone spike (one resend over TCP): no cut.
        r.report(t, Some(0.0), ms(400), 0);
        assert_eq!(r.kbps(), 4000);
        r.report(t, Some(0.0), ms(40), 0);
        // Over TCP (no loss): the round trip grows as the socket's queue fills.
        let mut rtt = 40;
        for i in 1..20 {
            rtt += 60;
            r.report(t + Duration::from_secs(i), Some(0.0), ms(rtt), 0);
        }
        assert_eq!(r.kbps(), 300);
        // The queue drained: up again.
        let low = r.kbps();
        for i in 20..25 {
            r.report(t + Duration::from_secs(i), Some(0.0), ms(45), 0);
        }
        assert!(r.kbps() > low);
        // Packets dropped for a full TCP queue.
        let before = r.kbps();
        r.report(t + Duration::from_secs(26), None, None, 3);
        assert_eq!(r.kbps(), ((before as f32 * 0.8) as u32).max(300));
    }

    #[test]
    fn a_longer_route_is_learnt_not_taken_for_a_queue() {
        let t = Instant::now();
        let mut r = RateControl::new(2000, 300, 4000);
        r.report(t, Some(0.0), ms(20), 0);
        // The path now 150 ms for good: lowered at first, then the floor follows and it climbs.
        for i in 1..60 {
            r.report(t + Duration::from_secs(i * 2), Some(0.0), ms(150), 0);
        }
        assert!(r.kbps() >= 3000, "{}", r.kbps());
    }
}

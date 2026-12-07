//! Forward error correction for the video: ULPFEC (RFC 5109) in RED (RFC 2198), the one kind
//! Chrome, Edge and Firefox decode without flags (FlexFEC needs a field trial in Chromium). The
//! packets are made by our str0m (`native/vendor/str0m`, `streams/fec.rs`); this module finds
//! the payload types in the member's offer, adds them to the answer (str0m does not negotiate
//! them for video) and sets how much FEC a member's link gets from its receiver reports.
//!
//! Retransmissions (RTX) stay: FEC repairs a loss without waiting a round trip, a resend
//! repairs what FEC could not. FEC costs bitrate, so it is off on a clean link and grows with
//! the loss; the encoder's bitrate is lowered by what the FEC takes, so the total stays within
//! the link's estimate (`stream.rs`).

use std::time::Duration;

use str0m::media::Pt;
use str0m::rtp::VideoFec;

/// The payload types the member's browser offered for video FEC.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FecPts {
    pub red: u8,
    pub ulpfec: u8,
    /// RTX for RED (apt = red): lost FEC packets are resent on it.
    pub rtx_red: Option<u8>,
}

impl FecPts {
    pub fn video_fec(&self, media_pt: Pt) -> VideoFec {
        VideoFec { media_pt, red_pt: self.red.into(), ulpfec_pt: self.ulpfec.into(), rtx_red_pt: self.rtx_red.map(Into::into) }
    }
}

/// The video section's lines of an SDP (from its `m=video` line to the next `m=`).
fn video_section(sdp: &str) -> impl Iterator<Item = &str> {
    let mut on = false;
    sdp.lines().map(str::trim_end).filter(move |l| {
        if l.starts_with("m=") {
            on = l.starts_with("m=video");
        }
        on
    })
}

/// RED, ULPFEC and RTX-for-RED in the offer's video section, when it has RED and ULPFEC.
pub fn from_offer(sdp: &str) -> Option<FecPts> {
    let (mut red, mut ulpfec, mut rtx) = (None, None, vec![]);
    let mut apt = vec![];
    for l in video_section(sdp) {
        if let Some(r) = l.strip_prefix("a=rtpmap:") {
            let (pt, name) = r.split_once(' ')?;
            let Ok(pt) = pt.parse::<u8>() else { continue };
            match name.to_ascii_lowercase().as_str() {
                "red/90000" => red = red.or(Some(pt)),
                "ulpfec/90000" => ulpfec = ulpfec.or(Some(pt)),
                "rtx/90000" => rtx.push(pt),
                _ => {}
            }
        } else if let Some(f) = l.strip_prefix("a=fmtp:") {
            let Some((pt, params)) = f.split_once(' ') else { continue };
            let Ok(pt) = pt.parse::<u8>() else { continue };
            if let Some(a) = params.split(';').find_map(|p| p.trim().strip_prefix("apt=")).and_then(|a| a.parse::<u8>().ok()) {
                apt.push((pt, a));
            }
        }
    }
    let (red, ulpfec) = (red?, ulpfec?);
    let rtx_red = apt.iter().find(|(pt, a)| *a == red && rtx.contains(pt)).map(|(pt, _)| *pt);
    Some(FecPts { red, ulpfec, rtx_red })
}

/// The answer with RED, ULPFEC and RTX-for-RED added to its video section (payload types on the
/// `m=video` line, their `a=rtpmap`/`a=fmtp` lines after the section's last ones).
pub fn add_to_answer(sdp: &str, f: &FecPts) -> String {
    let mut out = String::with_capacity(sdp.len() + 160);
    let lines: Vec<&str> = sdp.split("\r\n").flat_map(|l| l.split('\n')).collect();
    // Where the video section's codec lines end.
    let mut in_video = false;
    let mut last_codec_line = None;
    for (i, l) in lines.iter().enumerate() {
        if l.starts_with("m=") {
            in_video = l.starts_with("m=video");
        }
        if in_video && (l.starts_with("a=rtpmap:") || l.starts_with("a=fmtp:") || l.starts_with("a=rtcp-fb:")) {
            last_codec_line = Some(i);
        }
    }
    let mut extra = vec![format!("a=rtpmap:{} red/90000", f.red), format!("a=rtpmap:{} ulpfec/90000", f.ulpfec)];
    if let Some(r) = f.rtx_red {
        extra.push(format!("a=rtpmap:{r} rtx/90000"));
        extra.push(format!("a=fmtp:{r} apt={}", f.red));
    }
    let n = lines.len();
    for (i, l) in lines.iter().enumerate() {
        if i + 1 == n && l.is_empty() {
            break;
        }
        if l.starts_with("m=video") && l.split(' ').nth(1) != Some("0") {
            let mut s = l.to_string();
            for pt in [Some(f.red), f.rtx_red, Some(f.ulpfec)].into_iter().flatten() {
                s.push_str(&format!(" {pt}"));
            }
            out.push_str(&s);
        } else {
            out.push_str(l);
        }
        out.push_str("\r\n");
        if Some(i) == last_codec_line {
            for e in &extra {
                out.push_str(e);
                out.push_str("\r\n");
            }
        }
    }
    out
}

/// How much FEC a member's link gets: FEC packets per media packet, from its receiver reports'
/// loss (smoothed: up at once, down slowly) and round trip.
#[derive(Debug, Clone)]
pub struct FecControl {
    /// The smoothed loss fraction.
    loss: f32,
    rate: f32,
    /// Each FEC packet sent twice: a lost one holds the next picture a round trip (the browser
    /// waits for every sequence number before an H.264 picture), so from 1 % loss they go twice.
    copies: u8,
    /// A fixed rate and copies (`HEAT3D_VIDEO_FEC`, for measuring): none = by the link.
    fixed: Option<(f32, u8)>,
}

/// Loss below this (and on a short round trip, below `NEAR_LOSS`) needs no FEC: resends repair it
/// before anyone sees.
const MIN_LOSS: f32 = 0.004;
const NEAR_MS: f32 = 25.0;
const NEAR_LOSS: f32 = 0.03;
/// The most FEC: a third of the media packets.
const MAX_RATE: f32 = 0.34;
/// From this loss on, FEC packets go twice.
const TWICE_LOSS: f32 = 0.01;
/// A key frame's FEC at the least (FEC packets per media packet) while the link has any.
const KEY_RATE: f32 = 0.5;

impl FecControl {
    pub fn new(fixed: Option<(f32, u8)>) -> Self {
        Self { loss: 0.0, rate: fixed.map_or(0.0, |f| f.0), copies: fixed.map_or(1, |f| f.1), fixed }
    }

    /// From the environment: `HEAT3D_VIDEO_FEC=off` (never), `rate[:copies]` or `rate[xcopies]` (a rate 0-1, each
    /// FEC packet sent 1 or 2 times, always), else by the link.
    pub fn from_env() -> Self {
        Self::new(std::env::var("HEAT3D_VIDEO_FEC").ok().and_then(|v| parse_fixed(&v)))
    }

    pub fn rate(&self) -> f32 {
        self.rate
    }

    pub fn copies(&self) -> u8 {
        self.copies
    }

    /// For a key frame, while the link has FEC: a stronger rate, each FEC packet twice. A key
    /// frame is many times a picture's packets, and one it cannot rebuild holds every picture
    /// after it (H.264 has nothing to show until the key frame is whole).
    pub fn key_frame(&self) -> Option<(f32, u8)> {
        (self.fixed.is_none() && self.rate > 0.0).then(|| ((self.rate * 2.0).max(KEY_RATE).min(1.0), 2))
    }

    /// A receiver report: its loss fraction and round trip. The new rate.
    pub fn report(&mut self, loss: Option<f32>, rtt: Option<Duration>) -> f32 {
        if let Some((f, c)) = self.fixed {
            (self.rate, self.copies) = (f, c);
            return f;
        }
        let l = loss.unwrap_or(0.0).clamp(0.0, 1.0);
        // Up at once (the next frames need it), down over several reports (loss comes in bursts).
        self.loss = if l > self.loss { l } else { self.loss * 0.7 + l * 0.3 };
        let rtt_ms = rtt.map_or(0.0, |r| r.as_secs_f32() * 1e3);
        let needed = if self.loss < MIN_LOSS || (rtt_ms < NEAR_MS && self.loss < NEAR_LOSS) { 0.0 } else { (0.08 + 2.0 * self.loss).min(MAX_RATE) };
        self.rate = needed;
        self.copies = if self.loss >= TWICE_LOSS { 2 } else { 1 };
        self.rate
    }
}

/// `off`/`0`: never; `auto`/empty: by the link; `rate[:copies]`.
fn parse_fixed(v: &str) -> Option<(f32, u8)> {
    match v.trim() {
        "off" | "0" => Some((0.0, 1)),
        "auto" | "" => None,
        s => {
            let (r, c) = s.split_once([':', 'x']).unwrap_or((s, "1"));
            let r = r.parse::<f32>().ok().filter(|x| x.is_finite())?.clamp(0.0, 1.0);
            Some((r, c.parse::<u8>().unwrap_or(1).clamp(1, 2)))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Chrome's offer for a receive-only video with AV1, H.264, RED, ULPFEC and their RTX.
    const OFFER: &str = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=group:BUNDLE 0 1\r\n\
m=video 9 UDP/TLS/RTP/SAVPF 45 46 103 104 116 117 118\r\nc=IN IP4 0.0.0.0\r\na=mid:0\r\na=recvonly\r\n\
a=rtpmap:45 AV1/90000\r\na=rtcp-fb:45 nack\r\na=rtpmap:46 rtx/90000\r\na=fmtp:46 apt=45\r\n\
a=rtpmap:103 H264/90000\r\na=fmtp:103 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f\r\n\
a=rtpmap:104 rtx/90000\r\na=fmtp:104 apt=103\r\na=rtpmap:116 red/90000\r\na=rtpmap:117 rtx/90000\r\na=fmtp:117 apt=116\r\n\
a=rtpmap:118 ulpfec/90000\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=mid:1\r\na=rtpmap:99 red/90000\r\n";

    #[test]
    fn the_offer_names_red_ulpfec_and_rtx_for_red() {
        assert_eq!(from_offer(OFFER), Some(FecPts { red: 116, ulpfec: 118, rtx_red: Some(117) }));
        // No ULPFEC (the page left it out, or an old browser): none.
        let no = OFFER.replace("a=rtpmap:118 ulpfec/90000\r\n", "");
        assert_eq!(from_offer(&no), None);
        // A RED line in another section does not count.
        let only_other = "v=0\r\nm=video 9 X 96\r\na=rtpmap:96 H264/90000\r\nm=audio 9 X 99 100\r\na=rtpmap:99 red/90000\r\na=rtpmap:100 ulpfec/90000\r\n";
        assert_eq!(from_offer(only_other), None);
    }

    #[test]
    fn the_answer_gets_them_in_its_video_section() {
        let answer = "v=0\r\ns=-\r\nm=video 9 UDP/TLS/RTP/SAVPF 103 104\r\na=mid:0\r\na=rtpmap:103 H264/90000\r\na=fmtp:103 packetization-mode=1\r\na=rtpmap:104 rtx/90000\r\na=fmtp:104 apt=103\r\na=ssrc:1 cname:x\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=mid:1\r\n";
        let f = from_offer(OFFER).unwrap();
        let out = add_to_answer(answer, &f);
        assert!(out.contains("m=video 9 UDP/TLS/RTP/SAVPF 103 104 116 117 118\r\n"), "{out}");
        let at = out.find("a=fmtp:104 apt=103\r\n").unwrap();
        assert!(out[at..].starts_with("a=fmtp:104 apt=103\r\na=rtpmap:116 red/90000\r\na=rtpmap:118 ulpfec/90000\r\na=rtpmap:117 rtx/90000\r\na=fmtp:117 apt=116\r\na=ssrc:1"), "{out}");
        assert!(out.ends_with("a=mid:1\r\n"));
        assert_eq!(from_offer(&out), Some(f), "the answer reads back the same");
        // A rejected video section (port 0) is left alone.
        let rejected = "v=0\r\nm=video 0 UDP/TLS/RTP/SAVPF 103\r\n";
        assert!(add_to_answer(rejected, &f).starts_with("v=0\r\nm=video 0 UDP/TLS/RTP/SAVPF 103\r\n"));
    }

    #[test]
    fn fec_grows_with_loss_and_stays_off_on_a_clean_or_near_link() {
        let ms = |v| Some(Duration::from_millis(v));
        let mut c = FecControl::new(None);
        assert_eq!(c.report(Some(0.0), ms(100)), 0.0, "clean: off");
        assert_eq!(c.report(Some(0.002), ms(100)), 0.0, "0.2 %: resends do");
        let one = c.report(Some(0.01), ms(100));
        assert!((0.09..0.11).contains(&one), "1 % on 100 ms: about 10 %, {one}");
        let five = c.report(Some(0.05), ms(100));
        assert!((0.17..0.19).contains(&five), "5 %: about 18 %, {five}");
        assert_eq!(c.report(Some(0.4), ms(100)), MAX_RATE, "heavy loss: capped");
        // Down slowly: one clean report does not switch it off.
        assert!(c.report(Some(0.0), ms(100)) > 0.3);
        for _ in 0..30 {
            c.report(Some(0.0), ms(100));
        }
        assert_eq!(c.rate(), 0.0);
        // On the LAN (2 ms) a little loss is repaired by a resend at once: no FEC; heavy loss gets it.
        let mut lan = FecControl::new(None);
        assert_eq!(lan.report(Some(0.02), ms(2)), 0.0);
        assert!(lan.report(Some(0.05), ms(2)) > 0.0);
        // Twice from 1 % loss.
        assert_eq!(c.copies(), 1);
        c.report(Some(0.02), ms(100));
        assert_eq!(c.copies(), 2);
        // A key frame: stronger, twice, while the link has FEC; none on a clean link.
        assert_eq!(c.key_frame(), Some((KEY_RATE, 2)));
        assert_eq!(FecControl::new(None).key_frame(), None);
        // Fixed (measuring).
        let mut f = FecControl::new(Some((0.25, 2)));
        assert_eq!(f.report(Some(0.0), ms(1)), 0.25);
        assert_eq!(f.copies(), 2);
        assert_eq!(parse_fixed("0.3:2"), Some((0.3, 2)));
        assert_eq!(parse_fixed("0.3x2"), Some((0.3, 2)));
        assert_eq!(parse_fixed("off"), Some((0.0, 1)));
        assert_eq!(parse_fixed("auto"), None);
        assert_eq!(parse_fixed("x"), None);
    }
}

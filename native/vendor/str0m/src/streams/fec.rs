//! ULPFEC (RFC 5109) in RED (RFC 2198) for a video stream: the 3DHeat patch to str0m.
//!
//! Browsers (Chrome, Edge, Firefox) recover lost video packets from ULPFEC packets carried in
//! RED when both are negotiated. The receiver hands only RED-wrapped media to its FEC decoder,
//! so every packet of a protected frame goes out wrapped in RED (one header byte naming the
//! media payload type); the FEC packets follow the frame on the same SSRC and sequence numbers,
//! RED-wrapped with the ULPFEC payload type. A lost FEC packet leaves a gap in the sequence
//! numbers, which the receiver fills by asking for it again (RTX with the RTX payload type
//! whose apt is RED), so FEC packets are kept for resends like media.
//!
//! The FEC is computed over each media packet exactly as the receiver rebuilds it from the RED
//! packet (RTP header with the media payload type, then the payload) with the extensions a
//! sender fills in at the last moment set to zero (transport-wide sequence number,
//! abs-send-time, transmission offset), as libwebrtc's receiver zeroes them before decoding.
//!
//! Masks interleave: FEC packet `j` of a group protects media packets `i` with `i % m == j`,
//! so one loss in each FEC packet's share is recovered. A group is at most 48 packets
//! (the long mask); a larger frame is split into groups.

use std::collections::VecDeque;

use crate::rtp_::{Extension, ExtensionMap, Pt};

/// Payload types for video FEC, from the negotiated SDP (see [`StreamTx::set_video_fec`]).
///
/// [`StreamTx::set_video_fec`]: crate::rtp::StreamTx::set_video_fec
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VideoFec {
    /// The media codec's payload type (what the stream writes).
    pub media_pt: Pt,
    /// RED's payload type for video.
    pub red_pt: Pt,
    /// ULPFEC's payload type.
    pub ulpfec_pt: Pt,
    /// The RTX payload type whose apt is RED: FEC packets are resent on it. Without one, FEC
    /// packets are not resent (a lost one then holds the next frame until a key frame for
    /// codecs that need contiguous sequence numbers, such as H.264).
    pub rtx_red_pt: Option<Pt>,
}

/// What the FEC sender sent.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct FecStats {
    /// FEC packets sent (first sends, not resends).
    pub fec_packets: u64,
    /// Their bytes (RTP payload, the RED header included).
    pub fec_bytes: u64,
    /// Media packets sent wrapped in RED for protection, and their payload bytes.
    pub protected_packets: u64,
    /// Bytes of the protected media packets (RTP header, RED header and payload).
    pub protected_bytes: u64,
}

/// The longest mask: a group protects at most this many media packets.
pub(crate) const MAX_GROUP: usize = 48;
/// FEC header (10) and the level 0 header with the short (2 + 2) or long (2 + 6) mask.
const HEADER_SHORT: usize = 14;
const HEADER_LONG: usize = 18;
/// Groups waiting for their FEC packets to be sent, at most (older ones are dropped).
const MAX_PENDING: usize = 64;

#[derive(Debug)]
struct Group {
    /// The first media packet's sequence number and how many follow it.
    first: u64,
    count: usize,
    /// The sequence numbers reserved for this group's FEC packets, in order.
    fec_seqs: Vec<u64>,
    /// The protected packets as the receiver rebuilds them (mutable extensions zeroed).
    packets: Vec<Option<Vec<u8>>>,
    /// Built FEC packets (ULPFEC payload, no RED byte), by index of `fec_seqs`.
    built: Option<Vec<Vec<u8>>>,
    /// FEC packets of this group taken so far.
    taken: usize,
}

#[derive(Debug)]
pub(crate) struct FecSender {
    pub(crate) cfg: VideoFec,
    /// FEC packets per media packet, 0..=1 (0: off, media sent plain).
    rate: f32,
    groups: VecDeque<Group>,
    /// Send each FEC packet twice (same sequence number): a lost FEC packet leaves a gap that
    /// holds the next frame a round trip for codecs that need contiguous sequence numbers
    /// (H.264, AV1 without a dependency descriptor); two copies are rarely both lost.
    copies: u8,
    /// The FEC packet to send once more, at the head of the queue.
    pub(crate) repeat: Option<(u64, std::sync::Arc<[u8]>)>,
    pub(crate) stats: FecStats,
    /// The frames sent lately: their first media packet, how many, and all their FEC packets'
    /// sequence numbers (`frame_fec_of`).
    frames: VecDeque<(u64, usize, Vec<u64>)>,
    /// A media packet's resend brings its frame's FEC packets (on by default; off for measuring).
    pub(crate) resend_frame_fec: bool,
}

/// Frames remembered for `frame_fec_of` (a few seconds of them).
const MAX_FRAMES: usize = 256;

impl FecSender {
    pub(crate) fn new(cfg: VideoFec) -> Self {
        FecSender { cfg, rate: 0.0, groups: VecDeque::new(), copies: 1, repeat: None, stats: FecStats::default(), frames: VecDeque::new(), resend_frame_fec: true }
    }

    /// A frame's media packets (`count` from `first`) and its FEC packets' sequence numbers.
    pub(crate) fn add_frame(&mut self, first: u64, count: usize, fec_seqs: Vec<u64>) {
        if fec_seqs.is_empty() {
            return;
        }
        while self.frames.len() >= MAX_FRAMES {
            self.frames.pop_front();
        }
        self.frames.push_back((first, count, fec_seqs));
    }

    /// The FEC packets of the frame media packet `seq` is in. A browser that waits for a resend
    /// of `seq` may forget, meanwhile, the frame's FEC packets it got (Chrome keeps such
    /// "padding" for 100 sequence numbers); without them it holds every later H.264 frame until
    /// a key frame. Resent after `seq`, they come in again once the frame is whole.
    pub(crate) fn frame_fec_of(&self, seq: u64) -> Option<&[u64]> {
        self.frames.iter().rev().find(|(f, n, _)| seq >= *f && seq < *f + *n as u64).map(|(_, _, s)| s.as_slice())
    }

    pub(crate) fn set_rate(&mut self, rate: f32) {
        self.rate = if rate.is_finite() { rate.clamp(0.0, 1.0) } else { 0.0 };
    }

    pub(crate) fn rate(&self) -> f32 {
        self.rate
    }

    pub(crate) fn set_copies(&mut self, copies: u8) {
        self.copies = copies.clamp(1, 2);
    }

    pub(crate) fn copies(&self) -> u8 {
        self.copies
    }

    /// The groups of a frame of `count` media packets: (offset, length) each, and the FEC
    /// packets each gets. Empty when FEC is off.
    pub(crate) fn plan(&self, count: usize) -> Vec<(usize, usize, usize)> {
        if self.rate <= 0.0 || count == 0 {
            return vec![];
        }
        let groups = count.div_ceil(MAX_GROUP);
        // Even groups: a 50-packet frame is two of 25, not 48 + 2.
        let size = count.div_ceil(groups);
        let mut out = vec![];
        let mut at = 0;
        while at < count {
            let len = size.min(count - at);
            let m = ((len as f32 * self.rate).ceil() as usize).clamp(1, len);
            out.push((at, len, m));
            at += len;
        }
        out
    }

    /// Registers a group whose FEC packets got `fec_seqs` (reserved after the frame's packets).
    pub(crate) fn add_group(&mut self, first: u64, count: usize, fec_seqs: Vec<u64>) {
        while self.groups.len() >= MAX_PENDING {
            self.groups.pop_front();
        }
        self.groups.push_back(Group { first, count, fec_seqs, packets: vec![None; count], built: None, taken: 0 });
    }

    /// Whether `seq` is a reserved FEC packet.
    pub(crate) fn is_fec_seq(&self, seq: u64) -> bool {
        self.groups.iter().any(|g| g.fec_seqs.contains(&seq))
    }

    /// A media packet as serialized (`pkt`: RTP header with the media payload type, then the
    /// payload). When a group protects it, keeps the copy the FEC is computed over and returns
    /// true: the packet must then go out wrapped in RED.
    pub(crate) fn protect(&mut self, seq: u64, pkt: &[u8], exts: &ExtensionMap) -> bool {
        let Some(g) = self.groups.iter_mut().find(|g| seq >= g.first && seq < g.first + g.count as u64) else {
            return false;
        };
        let mut copy = pkt.to_vec();
        zero_mutable_extensions(&mut copy, exts);
        g.packets[(seq - g.first) as usize] = Some(copy);
        self.stats.protected_packets += 1;
        self.stats.protected_bytes += pkt.len() as u64 + 1;
        true
    }

    /// The RED payload (RED header byte + ULPFEC packet) for the reserved FEC packet `seq`,
    /// built from the group's media packets sent so far.
    pub(crate) fn take(&mut self, seq: u64) -> Option<Vec<u8>> {
        let gi = self.groups.iter().position(|g| g.fec_seqs.contains(&seq))?;
        let g = &mut self.groups[gi];
        if g.built.is_none() {
            g.built = Some(build_group(g.first, &g.packets, g.fec_seqs.len()));
        }
        let j = g.fec_seqs.iter().position(|s| *s == seq)?;
        let fec = g.built.as_ref()?.get(j)?.clone();
        g.taken += 1;
        if g.taken >= g.fec_seqs.len() {
            self.groups.remove(gi);
        }
        let mut red = Vec::with_capacity(fec.len() + 1);
        red.push(*self.cfg.ulpfec_pt & 0x7f);
        red.extend_from_slice(&fec);
        self.stats.fec_packets += 1;
        self.stats.fec_bytes += red.len() as u64;
        Some(red)
    }
}

/// Wraps a serialized RTP packet (header of `header_len` bytes, then the payload) in RED: the
/// payload type becomes `red_pt`, the one-byte RED header names the media payload type.
pub(crate) fn red_wrap(buf: &mut Vec<u8>, header_len: usize, red_pt: Pt) {
    let media_pt = buf[1] & 0x7f;
    buf.insert(header_len, media_pt);
    buf[1] = (buf[1] & 0x80) | (*red_pt & 0x7f);
}

/// Zeroes the values of the extensions a sender fills in when the packet leaves (libwebrtc's
/// `RtpPacket::ZeroMutableExtensions`): transport-wide sequence number, abs-send-time and the
/// transmission offset.
fn zero_mutable_extensions(pkt: &mut [u8], exts: &ExtensionMap) {
    let ids: Vec<u8> = [Extension::TransportSequenceNumber, Extension::AbsoluteSendTime, Extension::TransmissionTimeOffset]
        .into_iter()
        .filter_map(|e| exts.id_of(e))
        .collect();
    if ids.is_empty() || pkt.len() < 12 || pkt[0] & 0x10 == 0 {
        return;
    }
    let at = 12 + 4 * (pkt[0] & 0x0f) as usize;
    if pkt.len() < at + 4 {
        return;
    }
    let profile = u16::from_be_bytes([pkt[at], pkt[at + 1]]);
    let words = u16::from_be_bytes([pkt[at + 2], pkt[at + 3]]) as usize;
    let end = (at + 4 + words * 4).min(pkt.len());
    let mut i = at + 4;
    if profile == 0xBEDE {
        while i < end {
            let b = pkt[i];
            if b == 0 {
                i += 1;
                continue;
            }
            let id = b >> 4;
            if id == 15 {
                break;
            }
            let len = (b & 0x0f) as usize + 1;
            let data = (i + 1)..(i + 1 + len).min(end);
            if ids.contains(&id) {
                pkt[data].fill(0);
            }
            i += 1 + len;
        }
    } else if profile & 0xfff0 == 0x1000 {
        while i + 1 < end {
            let id = pkt[i];
            if id == 0 {
                i += 1;
                continue;
            }
            let len = pkt[i + 1] as usize;
            let data = (i + 2)..(i + 2 + len).min(end);
            if ids.contains(&id) {
                pkt[data].fill(0);
            }
            i += 2 + len;
        }
    }
}

/// The `m` ULPFEC packets (RFC 5109, one level) of a group starting at sequence number `first`.
/// Packet `j` protects the group's packets `i % m == j` that were sent (`Some`).
pub(crate) fn build_group(first: u64, packets: &[Option<Vec<u8>>], m: usize) -> Vec<Vec<u8>> {
    let long = packets.len() > 16;
    let header = if long { HEADER_LONG } else { HEADER_SHORT };
    (0..m)
        .map(|j| {
            let members: Vec<(usize, &Vec<u8>)> = packets.iter().enumerate().filter(|(i, p)| i % m == j && p.is_some()).map(|(i, p)| (i, p.as_ref().unwrap())).collect();
            let protect = members.iter().map(|(_, p)| p.len().saturating_sub(12)).max().unwrap_or(0);
            let mut f = vec![0u8; header + protect];
            let mut len_rec: u16 = 0;
            let mut mask: u64 = 0;
            for (i, p) in &members {
                if p.len() < 12 {
                    continue;
                }
                f[0] ^= p[0];
                f[1] ^= p[1];
                for k in 4..8 {
                    f[k] ^= p[k];
                }
                len_rec ^= (p.len() - 12) as u16;
                for (d, s) in f[header..].iter_mut().zip(&p[12..]) {
                    *d ^= *s;
                }
                mask |= 1u64 << (47 - *i);
            }
            // E = 0, L as the mask's length; P, X, CC, M, PT recovered by XOR.
            f[0] &= 0x3f;
            if long {
                f[0] |= 0x40;
            }
            let base = (first & 0xffff) as u16;
            f[2..4].copy_from_slice(&base.to_be_bytes());
            f[8..10].copy_from_slice(&len_rec.to_be_bytes());
            f[10..12].copy_from_slice(&(protect as u16).to_be_bytes());
            let mask_bytes = mask.to_be_bytes();
            // The 48-bit mask: bytes 2..8 of the u64 (bit 47 = SN base).
            f[12..header].copy_from_slice(&mask_bytes[2..2 + (header - 12)]);
            f
        })
        .collect()
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn a_frames_fec_packets_are_found_by_any_of_its_media_packets() {
        let mut f = FecSender::new(VideoFec { media_pt: Pt::from(102), red_pt: Pt::from(116), ulpfec_pt: Pt::from(118), rtx_red_pt: None });
        f.add_frame(100, 60, vec![160, 161, 162, 163]);
        f.add_frame(164, 5, vec![169]);
        f.add_frame(170, 3, vec![]);
        assert_eq!(f.frame_fec_of(100), Some(&[160, 161, 162, 163][..]));
        assert_eq!(f.frame_fec_of(159), Some(&[160, 161, 162, 163][..]));
        assert_eq!(f.frame_fec_of(166), Some(&[169][..]));
        // An FEC packet itself, or a frame sent without FEC: none.
        assert_eq!(f.frame_fec_of(161), None);
        assert_eq!(f.frame_fec_of(171), None);
    }

    /// A media packet: version 2, the given seq, timestamp and payload, with a one-byte
    /// extension block holding a transport-wide sequence number (id 3) and a mid (id 4).
    fn packet(seq: u16, ts: u32, marker: bool, payload: &[u8], twcc: u16) -> Vec<u8> {
        let mut p = vec![0x90, (if marker { 0x80 } else { 0 }) | 102];
        p.extend_from_slice(&seq.to_be_bytes());
        p.extend_from_slice(&ts.to_be_bytes());
        p.extend_from_slice(&0x1234_5678u32.to_be_bytes());
        p.extend_from_slice(&[0xBE, 0xDE, 0, 2]);
        p.extend_from_slice(&[0x31]);
        p.extend_from_slice(&twcc.to_be_bytes());
        p.extend_from_slice(&[0x40, b'0', 0, 0, 0]);
        p.extend_from_slice(payload);
        p
    }

    /// RFC 5109 recovery of the one packet of `fec`'s mask missing from `have` (as a receiver
    /// does it): the packet rebuilt, SSRC taken from the stream.
    fn recover(fec: &[u8], have: &[(u16, Vec<u8>)], ssrc: u32) -> (u16, Vec<u8>) {
        let long = fec[0] & 0x40 != 0;
        let header = if long { HEADER_LONG } else { HEADER_SHORT };
        let base = u16::from_be_bytes([fec[2], fec[3]]);
        let mut mask = [0u8; 8];
        mask[2..2 + header - 12].copy_from_slice(&fec[12..header]);
        let mask = u64::from_be_bytes(mask);
        let protected: Vec<u16> = (0..48).filter(|i| mask & (1u64 << (47 - i)) != 0).map(|i| base.wrapping_add(i as u16)).collect();
        let missing: Vec<u16> = protected.iter().copied().filter(|s| !have.iter().any(|(h, _)| h == s)).collect();
        assert_eq!(missing.len(), 1, "one packet missing");
        let mut h = [fec[0], fec[1], fec[4], fec[5], fec[6], fec[7], fec[8], fec[9]];
        let mut body = fec[header..].to_vec();
        for (s, p) in have.iter().filter(|(s, _)| protected.contains(s)) {
            let _ = s;
            h[0] ^= p[0];
            h[1] ^= p[1];
            for k in 0..4 {
                h[2 + k] ^= p[4 + k];
            }
            let l = ((p.len() - 12) as u16).to_be_bytes();
            h[6] ^= l[0];
            h[7] ^= l[1];
            for (d, s) in body.iter_mut().zip(&p[12..]) {
                *d ^= *s;
            }
        }
        let len = u16::from_be_bytes([h[6], h[7]]) as usize;
        let mut out = vec![(h[0] & 0x3f) | 0x80, h[1]];
        out.extend_from_slice(&missing[0].to_be_bytes());
        out.extend_from_slice(&h[2..6]);
        out.extend_from_slice(&ssrc.to_be_bytes());
        out.extend_from_slice(&body[..len]);
        (missing[0], out)
    }

    fn ext_map() -> ExtensionMap {
        let mut m = ExtensionMap::empty();
        m.set(3, Extension::TransportSequenceNumber);
        m.set(4, Extension::RtpMid);
        m
    }

    #[test]
    fn a_lost_packet_is_rebuilt_from_the_others_and_the_fec() {
        let exts = ext_map();
        let mut s = FecSender::new(VideoFec { media_pt: 102.into(), red_pt: 116.into(), ulpfec_pt: 118.into(), rtx_red_pt: Some(117.into()) });
        s.set_rate(0.34);
        // A frame of 7 packets of different sizes, the last with the marker.
        let sent: Vec<Vec<u8>> = (0..7u16).map(|i| packet(1000 + i, 90_000, i == 6, &vec![i as u8 * 17 + 1; 100 + 37 * i as usize], 500 + i)).collect();
        let plan = s.plan(sent.len());
        assert_eq!(plan, vec![(0, 7, 3)], "34 % of 7 packets: 3 FEC packets");
        s.add_group(1000, 7, vec![1007, 1008, 1009]);
        for (i, p) in sent.iter().enumerate() {
            assert!(s.protect(1000 + i as u64, p, &exts), "in the group: wrapped in RED");
        }
        assert!(!s.protect(1007, &sent[0], &exts) || s.is_fec_seq(1007));
        let fecs: Vec<Vec<u8>> = (1007..1010).map(|q| s.take(q).expect("reserved")).collect();
        assert!(fecs.iter().all(|f| f[0] == 118), "RED header names ULPFEC");
        assert_eq!(s.stats.fec_packets, 3);
        assert!(s.groups.is_empty(), "a group leaves once its FEC packets are out");
        // The receiver got the packets with their real transport-wide numbers; it zeroes them
        // before decoding, as the sender did.
        let received: Vec<(u16, Vec<u8>)> = sent.iter().enumerate().map(|(i, p)| {
            let mut q = p.clone();
            zero_mutable_extensions(&mut q, &exts);
            (1000 + i as u16, q)
        }).collect();
        // Lose packet 4 (FEC 1 protects 1, 4): rebuilt exactly, but for the zeroed number.
        let have: Vec<(u16, Vec<u8>)> = received.iter().filter(|(s, _)| *s != 1004).cloned().collect();
        let (seq, got) = recover(&fecs[1][1..], &have, 0x1234_5678);
        assert_eq!(seq, 1004);
        assert_eq!(got, received[4].1, "the lost packet rebuilt");
        // The marker and payload type come back too (packet 6 is in FEC 0's share).
        let have: Vec<(u16, Vec<u8>)> = received.iter().filter(|(s, _)| *s != 1006).cloned().collect();
        let (_, got) = recover(&fecs[0][1..], &have, 0x1234_5678);
        assert_eq!(got[1], 0x80 | 102);
        assert_eq!(got, received[6].1);
    }

    #[test]
    fn large_frames_split_into_groups_of_at_most_48_with_long_masks() {
        let mut s = FecSender::new(VideoFec { media_pt: 102.into(), red_pt: 116.into(), ulpfec_pt: 118.into(), rtx_red_pt: None });
        s.set_rate(0.1);
        assert_eq!(s.plan(100), vec![(0, 34, 4), (34, 34, 4), (68, 32, 4)]);
        assert_eq!(s.plan(1), vec![(0, 1, 1)], "a one-packet frame gets one FEC packet");
        s.set_rate(0.0);
        assert!(s.plan(10).is_empty(), "off: no FEC, media sent plain");
        // A 40-packet group: the long mask (L bit), every member's bit set.
        let packets: Vec<Option<Vec<u8>>> = (0..40u16).map(|i| Some(packet(65530u16.wrapping_add(i), 1, false, &[i as u8; 50], 0))).collect();
        let fec = build_group(65530, &packets, 1);
        assert_eq!(fec[0][0] & 0xc0, 0x40, "E = 0, L = 1");
        assert_eq!(&fec[0][12..17], &[0xff; 5]);
        assert_eq!(fec[0][17], 0x00, "40 bits set: 5 bytes full, the sixth empty");
        // Sequence numbers wrap: recovery across 65535 -> 0.
        let have: Vec<(u16, Vec<u8>)> = packets.iter().enumerate().filter(|(i, _)| *i != 8).map(|(i, p)| (65530u16.wrapping_add(i as u16), p.clone().unwrap())).collect();
        let (seq, got) = recover(&fec[0], &have, 0x1234_5678);
        assert_eq!(seq, 2);
        assert_eq!(got, packets[8].clone().unwrap());
    }

    #[test]
    fn red_wrapping_keeps_the_header_and_names_the_media_type() {
        let mut p = packet(7, 3, true, &[9, 9, 9], 1);
        let header_len = p.len() - 3;
        red_wrap(&mut p, header_len, 116.into());
        assert_eq!(p[1], 0x80 | 116, "marker kept, RED payload type");
        assert_eq!(&p[header_len..], &[102, 9, 9, 9]);
    }
}

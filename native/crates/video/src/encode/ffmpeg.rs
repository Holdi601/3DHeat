//! Encoders through an `ffmpeg` on the PATH: Linux's hardware encoders (VA-API on Intel/AMD,
//! NVENC on NVIDIA) and a software H.264 (x264) where none is. NV12 pictures go into its
//! standard input; it writes FLV to its standard output, whose tags carry each picture's
//! access unit with its size (no waiting for the next picture to know where one ends). H.264
//! leaves as Annex B with its parameter sets before every key frame, AV1 as sized OBUs with its
//! sequence header before every key frame (what the WebRTC packetizers take).
//!
//! A key frame on request and a new bitrate start the encoder afresh (its first picture is a key
//! frame); both are spaced out so a burst of requests costs one restart.

use std::collections::VecDeque;
use std::io::{Read, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use anyhow::{bail, Context};

use super::{Codec, Encoded, Encoder, EncoderInfo, Settings};

/// One of ffmpeg's encoders.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Nvenc,
    Vaapi,
    X264,
}

impl Kind {
    pub fn hardware(self) -> bool {
        self != Kind::X264
    }

    fn name(self, c: Codec) -> Option<&'static str> {
        Some(match (self, c) {
            (Kind::Nvenc, Codec::H264) => "h264_nvenc",
            (Kind::Nvenc, Codec::Av1) => "av1_nvenc",
            (Kind::Vaapi, Codec::H264) => "h264_vaapi",
            (Kind::Vaapi, Codec::Av1) => "av1_vaapi",
            (Kind::X264, Codec::H264) => "libx264",
            _ => return None,
        })
    }
}

/// The VA-API device (the first render node).
pub const VAAPI_DEVICE: &str = "/dev/dri/renderD128";

/// ffmpeg's arguments for `kind` encoding `s`: NV12 in on stdin, FLV out on stdout; low latency,
/// constant bitrate, no B-frames, a key frame every ten seconds (and at the start).
pub fn args(kind: Kind, s: &Settings) -> Option<Vec<String>> {
    let name = kind.name(s.codec)?;
    let (k, fps) = (s.kbps.max(100), s.fps.max(1));
    let mut a: Vec<String> = ["-hide_banner", "-loglevel", "error", "-nostdin"].iter().map(|x| x.to_string()).collect();
    if kind == Kind::Vaapi {
        a.extend(["-vaapi_device".into(), VAAPI_DEVICE.into()]);
    }
    a.extend(["-f", "rawvideo", "-pix_fmt", "nv12", "-s"].iter().map(|x| x.to_string()));
    a.push(format!("{}x{}", s.width, s.height));
    a.extend(["-r".into(), fps.to_string(), "-i".into(), "pipe:0".into()]);
    if kind == Kind::Vaapi {
        a.extend(["-vf".into(), "format=nv12,hwupload".into()]);
    }
    a.extend(["-c:v".into(), name.into()]);
    // A buffer of one picture: the bitrate holds over each picture, no burst waits behind another.
    let rate = [format!("{k}k"), format!("{k}k"), format!("{}k", (k / fps).max(10))];
    match kind {
        Kind::Nvenc => {
            a.extend(
                ["-preset", "p1", "-tune", "ull", "-zerolatency", "1", "-delay", "0", "-rc", "cbr", "-forced-idr", "1"]
                    .iter()
                    .map(|x| x.to_string()),
            );
            if s.codec == Codec::H264 {
                a.extend(["-profile:v".into(), "baseline".into()]);
            }
        }
        Kind::Vaapi => {
            a.extend(["-rc_mode", "CBR", "-async_depth", "1"].iter().map(|x| x.to_string()));
            if s.codec == Codec::H264 {
                a.extend(["-profile:v".into(), "constrained_baseline".into()]);
            }
        }
        Kind::X264 => {
            a.extend(
                ["-preset", "ultrafast", "-tune", "zerolatency", "-profile:v", "baseline", "-x264-params", "repeat-headers=1"]
                    .iter()
                    .map(|x| x.to_string()),
            );
        }
    }
    a.extend(["-b:v".into(), rate[0].clone(), "-maxrate".into(), rate[1].clone(), "-bufsize".into(), rate[2].clone()]);
    a.extend(["-bf".into(), "0".into(), "-g".into(), (fps * 10).to_string()]);
    a.extend(["-flush_packets", "1", "-f", "flv", "pipe:1"].iter().map(|x| x.to_string()));
    Some(a)
}

/// What came out for one picture: the access unit and whether it is a key frame.
type Unit = (Vec<u8>, bool);

/// Reads FLV tags from `r`, sending each picture's unit (the stream's form for WebRTC) to `tx`.
pub fn read_flv(mut r: impl Read, codec: Codec, tx: mpsc::Sender<Unit>) -> anyhow::Result<()> {
    let mut head = [0u8; 13];
    r.read_exact(&mut head).context("the FLV header")?;
    if &head[..3] != b"FLV" {
        bail!("not FLV");
    }
    // The parameter sets (H.264: Annex B SPS + PPS; AV1: the sequence header OBU), from the
    // sequence header tag; put before every key frame that lacks them.
    let mut config: Vec<u8> = Vec::new();
    loop {
        let mut th = [0u8; 11];
        match r.read_exact(&mut th) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(()),
            Err(e) => return Err(e.into()),
        }
        let size = u32::from_be_bytes([0, th[1], th[2], th[3]]) as usize;
        if size > 64 << 20 {
            bail!("an FLV tag of {size} bytes");
        }
        let mut data = vec![0u8; size + 4];
        r.read_exact(&mut data)?;
        data.truncate(size);
        if th[0] != 9 || data.is_empty() {
            continue;
        }
        let b0 = data[0];
        let unit = if b0 & 0x80 != 0 {
            // Enhanced FLV (AV1): frame type, packet type, FourCC.
            if data.len() < 5 {
                continue;
            }
            let (key, pt) = ((b0 >> 4) & 7 == 1, b0 & 0x0f);
            match pt {
                0 => {
                    config = av1_config_obus(&data[5..]);
                    None
                }
                // Coded frames: AV1's carry no composition time (only AVC's and HEVC's do).
                1 | 3 => Some((&data[5..], key)),
                _ => None,
            }
            .map(|(p, key)| {
                let mut obus = strip_temporal_delimiters(p);
                if key && !has_obu(&obus, 1) && !config.is_empty() {
                    let mut v = config.clone();
                    v.extend_from_slice(&obus);
                    obus = v;
                }
                (obus, key)
            })
        } else if b0 & 0x0f == 7 && data.len() >= 5 {
            // AVC: frame type, AVC packet type, composition time.
            let key = b0 >> 4 == 1;
            match data[1] {
                0 => {
                    config = avcc_parameter_sets(&data[5..]).unwrap_or_default();
                    None
                }
                1 => {
                    let nal = length_prefixed_to_annexb(&data[5..]);
                    let has_sps = annexb_types(&nal).contains(&7);
                    let mut u = Vec::with_capacity(nal.len() + config.len());
                    if key && !has_sps {
                        u.extend_from_slice(&config);
                    }
                    u.extend_from_slice(&nal);
                    Some((u, key))
                }
                _ => None,
            }
        } else {
            None
        };
        if let Some(u) = unit {
            if u.0.is_empty() {
                continue;
            }
            if tx.send(u).is_err() {
                return Ok(());
            }
        }
        let _ = codec;
    }
}

/// AVCDecoderConfigurationRecord's SPS and PPS as Annex B.
fn avcc_parameter_sets(b: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let n_sps = (*b.get(5)? & 0x1f) as usize;
    let mut i = 6;
    for _ in 0..n_sps {
        let n = u16::from_be_bytes([*b.get(i)?, *b.get(i + 1)?]) as usize;
        out.extend_from_slice(&[0, 0, 0, 1]);
        out.extend_from_slice(b.get(i + 2..i + 2 + n)?);
        i += 2 + n;
    }
    let n_pps = *b.get(i)? as usize;
    i += 1;
    for _ in 0..n_pps {
        let n = u16::from_be_bytes([*b.get(i)?, *b.get(i + 1)?]) as usize;
        out.extend_from_slice(&[0, 0, 0, 1]);
        out.extend_from_slice(b.get(i + 2..i + 2 + n)?);
        i += 2 + n;
    }
    Some(out)
}

/// NAL units with 4-byte lengths to Annex B.
fn length_prefixed_to_annexb(b: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(b.len() + 16);
    let mut i = 0;
    while i + 4 <= b.len() {
        let n = u32::from_be_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]]) as usize;
        let Some(nal) = b.get(i + 4..i + 4 + n) else { break };
        out.extend_from_slice(&[0, 0, 0, 1]);
        out.extend_from_slice(nal);
        i += 4 + n;
    }
    out
}

/// NAL unit types in an Annex B stream.
pub fn annexb_types(b: &[u8]) -> Vec<u8> {
    let mut v = Vec::new();
    let mut i = 0;
    while i + 3 < b.len() {
        if b[i] == 0 && b[i + 1] == 0 && b[i + 2] == 1 {
            v.push(b[i + 3] & 0x1f);
            i += 3;
        } else {
            i += 1;
        }
    }
    v
}

/// Sized OBUs: (type, whole OBU) each; None when one has no size field or runs past the end.
fn obus(b: &[u8]) -> Option<Vec<(u8, &[u8])>> {
    let mut v = Vec::new();
    let mut i = 0;
    while i < b.len() {
        let start = i;
        let h = b[i];
        let (ext, has_size) = (h & 0x04 != 0, h & 0x02 != 0);
        i += 1 + ext as usize;
        if !has_size {
            return None;
        }
        let (mut size, mut shift) = (0usize, 0);
        loop {
            let byte = *b.get(i)?;
            i += 1;
            size |= ((byte & 0x7f) as usize) << shift;
            shift += 7;
            if byte & 0x80 == 0 || shift > 56 {
                break;
            }
        }
        i += size;
        v.push(((h >> 3) & 0x0f, b.get(start..i)?));
    }
    Some(v)
}

fn has_obu(b: &[u8], kind: u8) -> bool {
    obus(b).is_some_and(|v| v.iter().any(|(t, _)| *t == kind))
}

/// Without temporal delimiter OBUs (WebRTC leaves them out).
fn strip_temporal_delimiters(b: &[u8]) -> Vec<u8> {
    match obus(b) {
        Some(v) => v.into_iter().filter(|(t, _)| *t != 2).flat_map(|(_, o)| o.iter().copied()).collect(),
        None => b.to_vec(),
    }
}

/// The sequence header OBU(s) of an AV1CodecConfigurationRecord (its configOBUs after 4 bytes).
fn av1_config_obus(b: &[u8]) -> Vec<u8> {
    b.get(4..)
        .and_then(obus)
        .map(|v| v.into_iter().filter(|(t, _)| *t == 1).flat_map(|(_, o)| o.iter().copied()).collect())
        .unwrap_or_default()
}

/// The ffmpeg to run: `HEAT3D_FFMPEG`, else the one on the PATH.
fn program() -> String {
    std::env::var("HEAT3D_FFMPEG").unwrap_or_else(|_| "ffmpeg".into())
}

pub struct FfEncoder {
    kind: Kind,
    info: EncoderInfo,
    s: Settings,
    child: Child,
    stdin: ChildStdin,
    rx: mpsc::Receiver<Unit>,
    /// The pictures' times in, in order (no B-frames: units come out in the same order).
    times: VecDeque<i64>,
    started: Instant,
    /// Wanted at the next restart: a key frame (asked), a new bitrate.
    want_key: bool,
    want_kbps: Option<u32>,
    /// Pictures given to this encoder.
    fed: u64,
}

impl FfEncoder {
    pub fn open(kind: Kind, s: &Settings) -> anyhow::Result<Self> {
        let a = args(kind, s).with_context(|| format!("no {kind:?} encoder for {:?}", s.codec))?;
        if kind == Kind::Vaapi && !std::path::Path::new(VAAPI_DEVICE).exists() {
            bail!("no VA-API device ({VAAPI_DEVICE})");
        }
        let mut cmd = Command::new(program());
        cmd.args(&a).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // No console window.
            cmd.creation_flags(0x0800_0000);
        }
        let mut child = cmd.spawn().context("starting ffmpeg")?;
        let stdin = child.stdin.take().context("ffmpeg's input")?;
        let stdout = child.stdout.take().context("ffmpeg's output")?;
        let mut stderr = child.stderr.take().context("ffmpeg's messages")?;
        let (tx, rx) = mpsc::channel();
        let codec = s.codec;
        std::thread::Builder::new().name("ffmpeg out".into()).spawn(move || {
            if let Err(e) = read_flv(std::io::BufReader::new(stdout), codec, tx) {
                eprintln!("ffmpeg encoder: {e:#}");
            }
        })?;
        std::thread::Builder::new().name("ffmpeg log".into()).spawn(move || {
            let mut s = String::new();
            let _ = stderr.read_to_string(&mut s);
            for l in s.lines().take(8) {
                eprintln!("ffmpeg: {}", l.chars().take(300).collect::<String>());
            }
        })?;
        let name = format!("ffmpeg {}", kind.name(s.codec).unwrap_or("?"));
        Ok(Self {
            kind,
            info: EncoderInfo {
                name,
                hardware: kind.hardware(),
                codec: s.codec,
            },
            s: *s,
            child,
            stdin,
            rx,
            times: VecDeque::new(),
            started: Instant::now(),
            want_key: false,
            want_kbps: None,
            fed: 0,
        })
    }

    /// Opens `kind` and checks that it encodes a picture (a driver may list an encoder it cannot run).
    pub fn open_checked(kind: Kind, s: &Settings) -> anyhow::Result<Self> {
        let mut e = Self::open(kind, s)?;
        let pic = super::test_picture(s.width, s.height, 0);
        let out = e.encode_wait(&pic, 0, Duration::from_secs(5))?;
        if out.is_empty() {
            bail!("{}: nothing came out", e.info.name);
        }
        Ok(e)
    }

    fn encode_wait(&mut self, nv12: &[u8], time_100ns: i64, wait: Duration) -> anyhow::Result<Vec<Encoded>> {
        let need = (self.s.width * self.s.height * 3 / 2) as usize;
        if nv12.len() != need {
            bail!("picture of {} bytes, the encoder takes {need}", nv12.len());
        }
        self.times.push_back(time_100ns);
        self.fed += 1;
        if self.stdin.write_all(nv12).and_then(|_| self.stdin.flush()).is_err() {
            bail!("{} ended", self.info.name);
        }
        let mut out = Vec::new();
        let until = Instant::now() + wait;
        loop {
            let left = until.saturating_duration_since(Instant::now());
            let got = if out.is_empty() { self.rx.recv_timeout(left).ok() } else { self.rx.try_recv().ok() };
            match got {
                Some((data, key)) => {
                    let t = self.times.pop_front().unwrap_or(time_100ns);
                    out.push(Encoded { data, key, time_100ns: t });
                }
                None => break,
            }
        }
        // A unit that never came (dropped by the encoder): its time forgotten.
        while self.times.len() > 8 {
            self.times.pop_front();
        }
        Ok(out)
    }

    /// Starts afresh when a key frame or a new bitrate is wanted, at most every 1.5 s.
    fn maybe_restart(&mut self) -> anyhow::Result<()> {
        if !(self.want_key || self.want_kbps.is_some()) || self.started.elapsed() < Duration::from_millis(1500) {
            return Ok(());
        }
        if let Some(k) = self.want_kbps.take() {
            self.s.kbps = k;
        }
        self.want_key = false;
        let fresh = Self::open(self.kind, &self.s)?;
        let _ = std::mem::replace(self, fresh);
        Ok(())
    }
}

impl Encoder for FfEncoder {
    fn info(&self) -> &EncoderInfo {
        &self.info
    }

    fn encode(&mut self, nv12: &[u8], time_100ns: i64, key: bool) -> anyhow::Result<Vec<Encoded>> {
        // An encoder's first picture is a key frame anyway.
        if key && self.fed > 0 {
            self.want_key = true;
        }
        self.maybe_restart()?;
        self.encode_wait(nv12, time_100ns, Duration::from_millis(40))
    }

    fn set_kbps(&mut self, kbps: u32) {
        // A new encoder only for a real change (a quarter or more).
        let now = self.s.kbps as f32;
        if (kbps as f32 - now).abs() >= now * 0.25 {
            self.want_kbps = Some(kbps);
        }
    }
}

impl Drop for FfEncoder {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// The ffmpeg encoders that run here for `codec`, best first (each checked with a picture).
pub fn kinds_for(codec: Codec, order: &[Kind]) -> Vec<Kind> {
    let s = Settings {
        codec,
        width: 320,
        height: 240,
        fps: 30,
        kbps: 500,
    };
    order.iter().copied().filter(|k| k.name(codec).is_some() && FfEncoder::open_checked(*k, &s).is_ok()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tag(kind: u8, data: &[u8]) -> Vec<u8> {
        let mut t = vec![kind];
        t.extend_from_slice(&(data.len() as u32).to_be_bytes()[1..]);
        t.extend_from_slice(&[0; 7]);
        t.extend_from_slice(data);
        t.extend_from_slice(&((data.len() + 11) as u32).to_be_bytes());
        t
    }

    fn flv(tags: &[Vec<u8>]) -> Vec<u8> {
        let mut b = b"FLV\x01\x01\x00\x00\x00\x09\x00\x00\x00\x00".to_vec();
        for t in tags {
            b.extend_from_slice(t);
        }
        b
    }

    #[test]
    fn flv_avc_to_annexb_with_parameter_sets_on_key_frames() {
        // avcC: version, profile, compat, level, 0xff, 0xe1 (1 SPS), len, SPS, 1 PPS, len, PPS.
        let mut avcc = vec![1, 0x42, 0xc0, 0x1f, 0xff, 0xe1, 0, 3, 0x67, 0xaa, 0xbb, 1, 0, 2, 0x68, 0xcc];
        let mut seq = vec![0x17, 0, 0, 0, 0];
        seq.append(&mut avcc);
        let key = [vec![0x17, 1, 0, 0, 0], vec![0, 0, 0, 2, 0x65, 0x11]].concat();
        let delta = [vec![0x27, 1, 0, 0, 0], vec![0, 0, 0, 2, 0x41, 0x22]].concat();
        let b = flv(&[tag(18, b"meta"), tag(9, &seq), tag(9, &key), tag(9, &delta)]);
        let (tx, rx) = mpsc::channel();
        read_flv(&b[..], Codec::H264, tx).unwrap();
        let got: Vec<Unit> = rx.try_iter().collect();
        assert_eq!(got.len(), 2);
        assert!(got[0].1 && !got[1].1);
        assert_eq!(annexb_types(&got[0].0), vec![7, 8, 5], "SPS, PPS before the key frame");
        assert_eq!(annexb_types(&got[1].0), vec![1]);
    }

    #[test]
    fn flv_av1_sized_obus_with_the_sequence_header_and_no_delimiters() {
        let seq_obu = [0x0a, 0x02, 0xaa, 0xbb]; // type 1, sized
        let td = [0x12, 0x00]; // type 2
        let frame = [0x32, 0x01, 0xcc]; // type 6
        let start = [vec![0x80 | 0x10, b'a', b'v', b'0', b'1', 0x81, 0, 0, 0], seq_obu.to_vec()].concat();
        let key = [vec![0x80 | 0x10 | 1, b'a', b'v', b'0', b'1'], td.to_vec(), frame.to_vec()].concat();
        let delta = [vec![0x80 | 0x20 | 3, b'a', b'v', b'0', b'1'], td.to_vec(), frame.to_vec()].concat();
        let b = flv(&[tag(9, &start), tag(9, &key), tag(9, &delta)]);
        let (tx, rx) = mpsc::channel();
        read_flv(&b[..], Codec::Av1, tx).unwrap();
        let got: Vec<Unit> = rx.try_iter().collect();
        assert_eq!(got.len(), 2);
        assert_eq!(got[0], ([seq_obu.to_vec(), frame.to_vec()].concat(), true));
        assert_eq!(got[1], (frame.to_vec(), false));
    }

    #[test]
    fn arguments_per_encoder() {
        let s = Settings {
            codec: Codec::H264,
            width: 1280,
            height: 720,
            fps: 30,
            kbps: 3000,
        };
        let v = args(Kind::Vaapi, &s).unwrap().join(" ");
        assert!(
            v.contains("-vaapi_device /dev/dri/renderD128") && v.contains("hwupload") && v.contains("-c:v h264_vaapi") && v.contains("-bf 0"),
            "{v}"
        );
        assert!(v.find("-vaapi_device").unwrap() < v.find("-i pipe:0").unwrap(), "the device before the input");
        let n = args(Kind::Nvenc, &Settings { codec: Codec::Av1, ..s }).unwrap().join(" ");
        assert!(n.contains("-c:v av1_nvenc") && n.contains("-tune ull") && !n.contains("baseline"), "{n}");
        let x = args(Kind::X264, &s).unwrap().join(" ");
        assert!(
            x.contains("zerolatency") && x.contains("-b:v 3000k") && x.contains("-bufsize 100k") && x.contains("-f flv pipe:1"),
            "{x}"
        );
        assert!(args(Kind::X264, &Settings { codec: Codec::Av1, ..s }).is_none(), "no software AV1");
    }

    /// A real ffmpeg on the PATH, where there is one (skipped otherwise): pictures in, H.264 out
    /// one unit per picture, the first a key frame with its parameter sets; then a key frame on
    /// request (a restart). Hardware kinds as the machine has them.
    #[test]
    fn encodes_through_ffmpeg() {
        for kind in [Kind::X264, Kind::Nvenc, Kind::Vaapi] {
            for codec in [Codec::H264, Codec::Av1] {
                let s = Settings {
                    codec,
                    width: 640,
                    height: 360,
                    fps: 30,
                    kbps: 1500,
                };
                if kind.name(codec).is_none() {
                    continue;
                }
                let mut e = match FfEncoder::open_checked(kind, &s) {
                    Ok(e) => e,
                    Err(err) => {
                        eprintln!("skipped ({kind:?} {codec:?}): {err:#}");
                        continue;
                    }
                };
                let mut out = Vec::new();
                let mut calls_ms = Vec::new();
                for n in 1..=70u32 {
                    let t0 = Instant::now();
                    out.extend(e.encode(&super::super::test_picture(640, 360, n), n as i64 * 333_333, n == 50).unwrap());
                    calls_ms.push(t0.elapsed().as_secs_f32() * 1e3);
                    std::thread::sleep(Duration::from_millis(30));
                }
                calls_ms.sort_by(|a, b| a.total_cmp(b));
                eprintln!("{}: {} units for 70 pictures, call p50 {:.1} ms", e.info().name, out.len(), calls_ms[35]);
                assert!(out.len() >= 60, "{}: {} units", e.info().name, out.len());
                assert!(out.windows(2).all(|w| w[0].time_100ns < w[1].time_100ns), "in order, each with its picture's time");
                if codec == Codec::H264 {
                    assert!(annexb_types(&out[0].data).contains(&7) || !out[0].key);
                }
                assert!(out.iter().skip(45).any(|u| u.key), "{}: a key frame on request", e.info().name);
                for u in out.iter().filter(|u| u.key) {
                    match codec {
                        Codec::H264 => assert!(
                            annexb_types(&u.data).starts_with(&[7, 8]) || annexb_types(&u.data).contains(&7),
                            "{}: SPS on a key frame",
                            e.info().name
                        ),
                        _ => assert!(has_obu(&u.data, 1), "{}: sequence header on a key frame", e.info().name),
                    }
                }
            }
        }
    }
}

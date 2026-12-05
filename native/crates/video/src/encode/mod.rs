//! The encoders. Windows: Media Foundation's, the GPU maker's hardware encoder
//! first (NVENC, AMF, QSV: each registers one), Microsoft's software H.264 when
//! none takes the stream. Linux (and elsewhere): an `ffmpeg` on the PATH, its
//! hardware encoders first (NVENC, VA-API), x264 for H.264 when none runs.

use serde::{Deserialize, Serialize};

#[cfg_attr(windows, allow(dead_code))]
pub mod ffmpeg;
#[cfg(windows)]
mod mf;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Codec {
    H264,
    H265,
    Av1,
}

impl Codec {
    pub fn parse(s: &str) -> Option<Self> {
        match s.to_ascii_lowercase().as_str() {
            "h264" | "avc" => Some(Self::H264),
            "h265" | "hevc" => Some(Self::H265),
            "av1" => Some(Self::Av1),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct EncoderInfo {
    pub name: String,
    pub hardware: bool,
    pub codec: Codec,
}

/// What to encode: NV12 pictures of this size at about this rate.
#[derive(Clone, Copy, Debug)]
pub struct Settings {
    pub codec: Codec,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub kbps: u32,
}

/// One access unit: Annex B for H.264/H.265, OBUs for AV1.
pub struct Encoded {
    pub data: Vec<u8>,
    pub key: bool,
    /// The time of the picture it came from (100 ns), as given to `encode`: an encoder may give a
    /// picture's output with a later call, and the RTP time must be the picture's own.
    pub time_100ns: i64,
}

/// An encoder for one stream; made, used and dropped on the stream's own thread.
pub trait Encoder {
    fn info(&self) -> &EncoderInfo;
    /// One NV12 picture (Y, then interleaved UV), its time in 100 ns; what came out (may be
    /// nothing yet: an encoder that holds a picture gives it with the next one).
    fn encode(&mut self, nv12: &[u8], time_100ns: i64, key: bool) -> anyhow::Result<Vec<Encoded>>;
    fn set_kbps(&mut self, kbps: u32);
}

/// An encoder for `s`: hardware first unless `software_only`.
pub fn open(s: &Settings, software_only: bool) -> anyhow::Result<Box<dyn Encoder>> {
    #[cfg(windows)]
    {
        if !software_only {
            match mf::MfEncoder::open(s, true) {
                Ok(e) => return Ok(Box::new(e)),
                Err(e) if s.codec != Codec::H264 => return Err(e),
                Err(_) => {}
            }
        }
        if s.codec == Codec::H264 {
            return mf::MfEncoder::open(s, false).map(|e| Box::new(e) as Box<dyn Encoder>);
        }
        anyhow::bail!("no software encoder for {:?}", s.codec)
    }
    #[cfg(not(windows))]
    {
        let mut last = anyhow::anyhow!("no {:?} encoder through ffmpeg (is ffmpeg installed?)", s.codec);
        for k in ffmpeg_kinds(s.codec) {
            if software_only && k.hardware() {
                continue;
            }
            match ffmpeg::FfEncoder::open(k, s) {
                Ok(e) => return Ok(Box::new(e)),
                Err(e) => last = e,
            }
        }
        Err(last)
    }
}

/// The ffmpeg encoders that run on this machine for `codec`, hardware first (checked once).
#[cfg(not(windows))]
fn ffmpeg_kinds(codec: Codec) -> Vec<ffmpeg::Kind> {
    use std::sync::OnceLock;
    static H264: OnceLock<Vec<ffmpeg::Kind>> = OnceLock::new();
    static AV1: OnceLock<Vec<ffmpeg::Kind>> = OnceLock::new();
    let order = [ffmpeg::Kind::Nvenc, ffmpeg::Kind::Vaapi, ffmpeg::Kind::X264];
    match codec {
        Codec::H264 => H264.get_or_init(|| ffmpeg::kinds_for(codec, &order)).clone(),
        Codec::Av1 => AV1.get_or_init(|| ffmpeg::kinds_for(codec, &order)).clone(),
        Codec::H265 => Vec::new(),
    }
}

/// The codecs this machine encodes in hardware (and H.264, which always has the software one on Windows).
pub fn codecs() -> Vec<(Codec, bool)> {
    #[cfg(windows)]
    {
        let mut v = Vec::new();
        for c in [Codec::Av1, Codec::H265, Codec::H264] {
            if mf::has_hardware(c) {
                v.push((c, true));
            } else if c == Codec::H264 && mf::has_software(c) {
                v.push((c, false));
            }
        }
        v
    }
    #[cfg(not(windows))]
    {
        [Codec::Av1, Codec::H264]
            .into_iter()
            .filter_map(|c| {
                let k = ffmpeg_kinds(c);
                (!k.is_empty()).then(|| (c, k.iter().any(|k| k.hardware())))
            })
            .collect()
    }
}

/// A test picture: a gradient and a bar that moves with `n` (NV12, w x h).
pub fn test_picture(w: u32, h: u32, n: u32) -> Vec<u8> {
    let (w, h) = (w as usize, h as usize);
    let mut b = vec![128u8; w * h * 3 / 2];
    let bar = (n as usize * 8) % w;
    for y in 0..h {
        for x in 0..w {
            b[y * w + x] = if x >= bar && x < bar + 32 { 235 } else { (16 + (x + y) * 200 / (w + h)) as u8 };
        }
    }
    b
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    /// NAL unit types in an Annex B stream.
    fn nal_types(b: &[u8]) -> Vec<u8> {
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

    /// Encodes a few pictures with each encoder there is; skipped where Media Foundation has none
    /// (Windows Server without the Media Foundation feature: the CI runner).
    #[test]
    fn encodes_h264_with_parameter_sets_in_band() {
        for software in [false, true] {
            let s = Settings { codec: Codec::H264, width: 640, height: 360, fps: 30, kbps: 2000 };
            let mut e = match open(&s, software) {
                Ok(e) => e,
                Err(err) => {
                    eprintln!("skipped (software {software}): {err:#}");
                    continue;
                }
            };
            let mut out = Vec::new();
            for n in 0..10u32 {
                out.extend(e.encode(&test_picture(640, 360, n), n as i64 * 333_333, n == 0).unwrap());
            }
            assert!(!out.is_empty(), "{}: nothing came out", e.info().name);
            let first = nal_types(&out[0].data);
            assert!(out[0].key && first.contains(&7) && first.contains(&8) && first.contains(&5), "{}: {first:?}", e.info().name);
            eprintln!("{} (hardware {}): {} units, first {first:?}", e.info().name, e.info().hardware, out.len());
        }
    }

    /// How long each hardware encoder holds a picture: pictures fed at 30 a second, each output
    /// matched to its picture by its time. `cargo test -p heat3d-video --release -- --ignored lag --nocapture`.
    #[test]
    #[ignore]
    fn encoder_lag() {
        for codec in [Codec::H264, Codec::Av1, Codec::H265] {
            for software in [false, true] {
                let s = Settings { codec, width: 1280, height: 720, fps: 30, kbps: 2000 };
                let Ok(mut e) = open(&s, software) else { continue };
                let t0 = std::time::Instant::now();
                let mut fed = std::collections::HashMap::new();
                let (mut lag_ms, mut lag_calls, mut call_ms) = (Vec::new(), Vec::new(), Vec::new());
                for n in 0..120u32 {
                    let pic = test_picture(1280, 720, n);
                    let at = std::time::Instant::now();
                    let t = n as i64 * 333_333;
                    fed.insert(t, (at, n));
                    let out = e.encode(&pic, t, n == 0).unwrap();
                    call_ms.push(at.elapsed().as_secs_f32() * 1e3);
                    for o in out {
                        if let Some((a, k)) = fed.get(&o.time_100ns) {
                            lag_ms.push(a.elapsed().as_secs_f32() * 1e3);
                            lag_calls.push(n - k);
                        }
                    }
                    std::thread::sleep(std::time::Duration::from_millis(33).saturating_sub(at.elapsed()));
                }
                let _ = t0;
                lag_ms.sort_by(|a, b| a.total_cmp(b));
                call_ms.sort_by(|a, b| a.total_cmp(b));
                eprintln!(
                    "{:?} {} (hw {}): outputs {} lag p50 {:.1} ms max {:.1}; calls later p50 {}; call p50 {:.1} max {:.1}",
                    codec,
                    e.info().name,
                    e.info().hardware,
                    lag_ms.len(),
                    lag_ms.get(lag_ms.len() / 2).copied().unwrap_or(-1.0),
                    lag_ms.last().copied().unwrap_or(-1.0),
                    { let mut c = lag_calls.clone(); c.sort(); c.get(c.len() / 2).copied().unwrap_or(99) },
                    call_ms[call_ms.len() / 2],
                    call_ms[call_ms.len() - 1]
                );
            }
        }
    }

    /// H.265 NAL unit types (6 bits after the forbidden bit) in an Annex B stream.
    fn hevc_nal_types(b: &[u8]) -> Vec<u8> {
        let mut v = Vec::new();
        let mut i = 0;
        while i + 3 < b.len() {
            if b[i] == 0 && b[i + 1] == 0 && b[i + 2] == 1 {
                v.push((b[i + 3] >> 1) & 0x3f);
                i += 3;
            } else {
                i += 1;
            }
        }
        v
    }

    /// AV1 OBU types of a low-overhead bitstream (each OBU with its size field).
    fn av1_obu_types(b: &[u8]) -> Option<Vec<u8>> {
        let mut v = Vec::new();
        let mut i = 0;
        while i < b.len() {
            let h = b[i];
            let (ext, has_size) = (h & 0x04 != 0, h & 0x02 != 0);
            v.push((h >> 3) & 0x0f);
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
                if byte & 0x80 == 0 {
                    break;
                }
            }
            i += size;
        }
        (i == b.len()).then_some(v)
    }

    /// H.265 and AV1 where the graphics card encodes them (NVENC on newer NVIDIA cards): a key
    /// frame first with its parameter sets (VPS/SPS/PPS + IRAP) or its sequence header, and AV1
    /// in OBUs with size fields (what WebRTC's AV1 packetizer expects). Skipped without one.
    #[test]
    fn encodes_h265_and_av1_in_hardware() {
        for codec in [Codec::H265, Codec::Av1] {
            let s = Settings { codec, width: 640, height: 360, fps: 30, kbps: 2000 };
            let mut e = match open(&s, false) {
                Ok(e) => e,
                Err(err) => {
                    eprintln!("skipped ({codec:?}): {err:#}");
                    continue;
                }
            };
            let mut out = Vec::new();
            for n in 0..10u32 {
                out.extend(e.encode(&test_picture(640, 360, n), n as i64 * 333_333, n == 0).unwrap());
            }
            assert!(out.len() >= 5, "{}: {} units", e.info().name, out.len());
            assert!(out[0].key, "{}: first not a key frame", e.info().name);
            match codec {
                Codec::H265 => {
                    let first = hevc_nal_types(&out[0].data);
                    assert!(first.contains(&32) && first.contains(&33) && first.contains(&34) && first.iter().any(|t| (16..=21).contains(t)), "{}: {first:?}", e.info().name);
                    eprintln!("{}: {} units, first {first:?}", e.info().name, out.len());
                }
                _ => {
                    let first = av1_obu_types(&out[0].data);
                    assert!(first.as_ref().is_some_and(|t| t.contains(&1)), "{}: first {first:?} ({:02x?})", e.info().name, &out[0].data[..out[0].data.len().min(16)]);
                    for u in &out[1..] {
                        assert!(av1_obu_types(&u.data).is_some(), "{}: a unit not in sized OBUs", e.info().name);
                    }
                    eprintln!("{}: {} units, first {first:?}", e.info().name, out.len());
                }
            }
        }
    }
}

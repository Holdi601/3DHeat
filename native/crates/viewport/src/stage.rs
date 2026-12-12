//! A level's buffers and textures filled from the level thread through a staging buffer of its own,
//! `STAGE_BYTES` a submit, each submit waited for before the next.
//!
//! Not `create_buffer_init` / `write_texture`: those leave their copies in the queue's pending
//! writes, and whichever thread submits next takes them along. The level thread spends seconds on a
//! big level's cells between its buffers, so it was the render thread's frames that carried the
//! level's copies to the card, hundreds of megabytes at a time (draws of 53-57 ms and presents up
//! to 116 ms while a big level came in). Here every copy goes in the level thread's own submits, a
//! few milliseconds of the card's time each, and the frames queue behind none of them.

use std::sync::mpsc;
use std::time::{Duration, Instant};

/// Bytes the staging buffer holds: one submit's copy, about a millisecond of the card's time.
pub const STAGE_BYTES: u64 = 16 << 20;

/// Waits for the queue's work so far, polling without blocking. A blocking `poll(Wait)` holds wgpu's
/// resource lock for the whole wait, and the render thread's frames would wait behind it (draws of
/// 16-67 ms while a big level's slabs came in).
pub fn wait_for_queue(device: &wgpu::Device, queue: &wgpu::Queue) {
    let (tx, rx) = mpsc::channel();
    queue.on_submitted_work_done(move || {
        let _ = tx.send(());
    });
    let until = Instant::now() + Duration::from_secs(30);
    while Instant::now() < until {
        let _ = device.poll(wgpu::PollType::Poll);
        if rx.recv_timeout(Duration::from_millis(1)).is_ok() {
            return;
        }
    }
}

/// The level thread's copies to the card (see the module's notes).
pub struct Stager {
    device: wgpu::Device,
    queue: wgpu::Queue,
    /// Mapped for writing whenever it is here; None until first asked for, and after a map failed.
    buf: Option<wgpu::Buffer>,
    /// Bytes copied, and submits made.
    pub bytes: u64,
    pub submits: u32,
}

impl Stager {
    pub fn new(device: &wgpu::Device, queue: &wgpu::Queue) -> Self {
        Self { device: device.clone(), queue: queue.clone(), buf: None, bytes: 0, submits: 0 }
    }

    /// The staging buffer, mapped.
    fn staging(&mut self) -> wgpu::Buffer {
        self.buf
            .take()
            .unwrap_or_else(|| self.device.create_buffer(&wgpu::BufferDescriptor { label: Some("level staging"), size: STAGE_BYTES, usage: wgpu::BufferUsages::MAP_WRITE | wgpu::BufferUsages::COPY_SRC, mapped_at_creation: true }))
    }

    /// `n` bytes (a multiple of 4, at most `STAGE_BYTES`) written by `fill` into the staging buffer,
    /// copied by `record`, submitted and waited for; the buffer mapped again for the next.
    fn put(&mut self, n: u64, fill: impl FnOnce(&mut wgpu::BufferViewMut), record: impl FnOnce(&mut wgpu::CommandEncoder, &wgpu::Buffer)) {
        debug_assert!(n > 0 && n % 4 == 0 && n <= STAGE_BYTES);
        let buf = self.staging();
        {
            let mut view = buf.get_mapped_range_mut(0..n).expect("level staging mapped");
            fill(&mut view);
        }
        buf.unmap();
        let mut encoder = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("level copy") });
        record(&mut encoder, &buf);
        self.queue.submit(Some(encoder.finish()));
        wait_for_queue(&self.device, &self.queue);
        self.bytes += n;
        self.submits += 1;
        // Mapped again for the next: the copy is done, so at the next poll.
        let (tx, rx) = mpsc::channel();
        buf.map_async(wgpu::MapMode::Write, .., move |r| {
            let _ = tx.send(r.is_ok());
        });
        let until = Instant::now() + Duration::from_secs(10);
        while Instant::now() < until {
            let _ = self.device.poll(wgpu::PollType::Poll);
            match rx.recv_timeout(Duration::from_millis(1)) {
                Ok(true) => {
                    self.buf = Some(buf);
                    return;
                }
                Ok(false) => return,
                Err(_) => {}
            }
        }
    }

    /// A new buffer of `data` (padded to 4 bytes), `usage` with COPY_DST added.
    pub fn buffer(&mut self, label: &str, data: &[u8], usage: wgpu::BufferUsages) -> wgpu::Buffer {
        let size = (data.len() as u64).div_ceil(4).max(1) * 4;
        let dst = self.device.create_buffer(&wgpu::BufferDescriptor { label: Some(label), size, usage: usage | wgpu::BufferUsages::COPY_DST, mapped_at_creation: false });
        let mut at = 0u64;
        while at < size {
            let n = (size - at).min(STAGE_BYTES);
            let from = at as usize;
            let have = (data.len() - from).min(n as usize);
            self.put(
                n,
                |v| {
                    v.slice(..have).copy_from_slice(&data[from..from + have]);
                    if (have as u64) < n {
                        v.slice(have..).copy_from_slice(&[0u8; 4][..n as usize - have]);
                    }
                },
                |e, s| e.copy_buffer_to_buffer(s, 0, &dst, at, n),
            );
            at += n;
        }
        dst
    }

    /// Mip level `mip` of RGBA8 `tex`, `w` x `h` texels of `pixels` (tightly packed), as many rows a
    /// submit as fit (rows padded to the copy alignment).
    pub fn texture_level(&mut self, tex: &wgpu::Texture, mip: u32, w: u32, h: u32, pixels: &[u8]) {
        let row = w as u64 * 4;
        let stride = row.div_ceil(wgpu::COPY_BYTES_PER_ROW_ALIGNMENT as u64) * wgpu::COPY_BYTES_PER_ROW_ALIGNMENT as u64;
        assert!(stride <= STAGE_BYTES, "an image row past the staging buffer");
        let rows_per = (STAGE_BYTES / stride).max(1) as u32;
        let mut y = 0u32;
        while y < h {
            let rows = rows_per.min(h - y);
            self.put(
                stride * rows as u64,
                |v| {
                    for r in 0..rows as usize {
                        let src = (y as usize + r) * row as usize;
                        let dst = r * stride as usize;
                        v.slice(dst..dst + row as usize).copy_from_slice(&pixels[src..src + row as usize]);
                    }
                },
                |e, s| {
                    e.copy_buffer_to_texture(
                        wgpu::TexelCopyBufferInfo { buffer: s, layout: wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(stride as u32), rows_per_image: Some(rows) } },
                        wgpu::TexelCopyTextureInfo { texture: tex, mip_level: mip, origin: wgpu::Origin3d { x: 0, y, z: 0 }, aspect: wgpu::TextureAspect::All },
                        wgpu::Extent3d { width: w, height: rows, depth_or_array_layers: 1 },
                    )
                },
            );
            y += rows;
        }
    }
}

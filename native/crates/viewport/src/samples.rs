//! The raw samples as boxes, kept between frames (`SECTION_SAMPLES`, the page's `render/sampleBoxes.ts`).
//!
//! A box never changes, so its block of them comes once and a frame only names which boxes of which block it draws.

use anyhow::{ensure, Result};
use std::collections::HashMap;

/// Words a box: x, y, z, its colour (RGBA8), yaw, pitch.
pub const BOX_WORDS: usize = 6;

/// A frame's section (`writeSampleBoxes`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SampleMsg {
    /// Blocks no picture draws any more.
    pub gone: Vec<u32>,
    pub new: Vec<(u32, Vec<u32>)>,
    /// Block, first box, how many.
    pub draws: Vec<[u32; 3]>,
}

pub fn read(body: &[u32]) -> Result<SampleMsg> {
    let mut at = 0usize;
    let mut take = |n: usize| -> Result<&[u32]> {
        ensure!(n <= body.len() - at, "samples: section ends early");
        at += n;
        Ok(&body[at - n..at])
    };
    let head = take(3)?;
    let (gone, new, draws) = (head[0] as usize, head[1] as usize, head[2] as usize);
    let mut m = SampleMsg { gone: take(gone)?.to_vec(), ..Default::default() };
    for _ in 0..new {
        let h = take(2)?;
        let (id, n) = (h[0], h[1] as usize);
        m.new.push((id, take(n.saturating_mul(BOX_WORDS))?.to_vec()));
    }
    m.draws = take(draws.saturating_mul(3))?.chunks_exact(3).map(|d| [d[0], d[1], d[2]]).collect();
    Ok(m)
}

/// The blocks on the card.
#[derive(Default)]
pub struct Samples {
    blocks: HashMap<u32, (wgpu::Buffer, u32)>,
}

impl Samples {
    /// A packet's blocks, as it arrives: also of one no picture is made of. What the frame draws of them stays in it.
    pub fn apply(&mut self, device: &wgpu::Device, m: SampleMsg) -> Vec<[u32; 3]> {
        for id in &m.gone {
            self.blocks.remove(id);
        }
        for (id, words) in m.new {
            let n = (words.len() / BOX_WORDS) as u32;
            let buf = crate::buffer_init(device, &wgpu::util::BufferInitDescriptor { label: Some("sample boxes"), contents: bytemuck::cast_slice(&words), usage: wgpu::BufferUsages::VERTEX });
            self.blocks.insert(id, (buf, n));
        }
        m.draws
    }

    /// `draws` with the boxes bound as vertex buffer 1; `vertices` those of one box (`indexed`: its indices).
    pub fn draw(&self, pass: &mut wgpu::RenderPass<'_>, draws: &[[u32; 3]], vertices: u32, indexed: bool) {
        for &[id, first, count] in draws {
            let Some((buf, n)) = self.blocks.get(&id) else { continue };
            let last = first.saturating_add(count).min(*n);
            if first >= last {
                continue;
            }
            pass.set_vertex_buffer(1, buf.slice(first as u64 * BOX_WORDS as u64 * 4..));
            if indexed {
                pass.draw_indexed(0..vertices, 0, 0..last - first);
            } else {
                pass.draw(0..vertices, 0..last - first);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_section_reads_back() {
        let mut w = vec![1, 1, 2, 7, 9, 2];
        w.extend(0..12);
        w.extend([9, 0, 2, 8, 100, 5]);
        let m = read(&w).unwrap();
        assert_eq!(m, SampleMsg { gone: vec![7], new: vec![(9, (0..12).collect())], draws: vec![[9, 0, 2], [8, 100, 5]] });
        assert_eq!(read(&[0, 0, 0]).unwrap(), SampleMsg::default());
        assert!(read(&w[..w.len() - 1]).is_err());
        assert!(read(&[0, 1, 0, 9, u32::MAX]).is_err());
    }
}

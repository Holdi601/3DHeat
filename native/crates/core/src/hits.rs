//! The hits of a vehicle-hit load (docs/vehicle-hits.md), held in the core.
//!
//! In the app the hit store is limited by the machine's memory, not the page's:
//! the viewer reads each file's hits, puts them on its dictionaries (vehicles,
//! players, shells: small lists it keeps) and appends them here as columns of
//! small numbers. It asks back for how many hits hold each code (the panel's
//! lists) and for the hits of the vehicle it shows, a page at a time; every
//! per-hit analysis then runs on that vehicle's hits alone. The columns are
//! opaque bytes here, `width` bytes an element in the viewer's own layout
//! (`src/vehicle/mass/coreHits.ts`); only codes are read, as unsigned numbers.

use anyhow::{bail, Result};

/// One column: its name, bytes an element, and its bytes.
pub struct HitColumn {
    pub name: String,
    pub width: usize,
    pub data: Vec<u8>,
}

/// The hits of one load.
pub struct HitStore {
    pub columns: Vec<HitColumn>,
    pub rows: usize,
    /// The last selection asked for (column, sorted codes, rows store size), so its pages come cheap.
    last: Option<(String, Vec<u32>, usize, std::sync::Arc<Vec<u32>>)>,
}

/// What the store leaves free of the machine's memory when nothing is asked:
/// 5 % of installed memory, at least 2 GiB, at most 4 GiB (the viewer's margin, `src/data/memory.ts`).
pub fn default_reserve(total: u64) -> u64 {
    (total / 20).clamp(2 << 30, 4 << 30)
}

/// Where the column `k` of a payload of `rows` hits starts: each column at an 8-byte boundary.
pub fn column_offsets(widths: &[usize], rows: usize) -> (Vec<usize>, usize) {
    let mut at = 0usize;
    let mut out = Vec::with_capacity(widths.len());
    for &w in widths {
        out.push(at);
        at += (rows * w).div_ceil(8) * 8;
    }
    (out, at)
}

impl HitStore {
    pub fn new(spec: &[(String, usize)]) -> Result<Self> {
        if spec.is_empty() {
            bail!("a hit store needs columns");
        }
        let mut columns = Vec::with_capacity(spec.len());
        for (name, width) in spec {
            if !matches!(width, 1 | 2 | 4) {
                bail!("hit column {name}: width {width} (1, 2 or 4)");
            }
            if columns.iter().any(|c: &HitColumn| &c.name == name) {
                bail!("hit column {name} twice");
            }
            columns.push(HitColumn { name: name.clone(), width: *width, data: Vec::new() });
        }
        Ok(Self { columns, rows: 0, last: None })
    }

    /// Whether `spec` is this store's schema.
    pub fn same_schema(&self, spec: &[(String, usize)]) -> bool {
        spec.len() == self.columns.len() && spec.iter().zip(&self.columns).all(|((n, w), c)| *n == c.name && *w == c.width)
    }

    /// Bytes the columns hold.
    pub fn bytes(&self) -> u64 {
        self.columns.iter().map(|c| c.data.len() as u64).sum()
    }

    /// Bytes `rows` more hits take.
    pub fn bytes_for(&self, rows: usize) -> u64 {
        self.columns.iter().map(|c| (rows * c.width) as u64).sum()
    }

    /// Appends `rows` hits from `payload` (each column in schema order, at an 8-byte boundary).
    pub fn append(&mut self, rows: usize, payload: &[u8]) -> Result<()> {
        let widths: Vec<usize> = self.columns.iter().map(|c| c.width).collect();
        let (offsets, _) = column_offsets(&widths, rows);
        let last = offsets.last().copied().unwrap_or(0) + rows * widths.last().copied().unwrap_or(0);
        if payload.len() < last {
            bail!("hit rows: payload of {} bytes, {} expected", payload.len(), last);
        }
        if self.rows + rows > u32::MAX as usize {
            bail!("a hit store holds at most {} hits", u32::MAX);
        }
        for (c, at) in self.columns.iter_mut().zip(offsets) {
            c.data.try_reserve(rows * c.width)?;
            c.data.extend_from_slice(&payload[at..at + rows * c.width]);
        }
        self.rows += rows;
        self.last = None;
        Ok(())
    }

    fn column(&self, name: &str) -> Result<&HitColumn> {
        match self.columns.iter().find(|c| c.name == name) {
            Some(c) => Ok(c),
            None => bail!("no hit column {name}"),
        }
    }

    /// How many hits hold each code of `name` (an unsigned column), indexed by code, up to the largest held.
    pub fn count(&self, name: &str) -> Result<Vec<f64>> {
        let c = self.column(name)?;
        let mut out: Vec<f64> = Vec::new();
        let mut add = |code: usize| {
            if code >= out.len() {
                out.resize(code + 1, 0.0);
            }
            out[code] += 1.0;
        };
        match c.width {
            1 => c.data.iter().for_each(|&v| add(v as usize)),
            2 => c.data.chunks_exact(2).for_each(|b| add(u16::from_le_bytes([b[0], b[1]]) as usize)),
            _ => c.data.chunks_exact(4).for_each(|b| add(u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize)),
        }
        Ok(out)
    }

    /// The hits whose `name` code is one of `codes`, in store order.
    pub fn select(&mut self, name: &str, codes: &[u32]) -> Result<std::sync::Arc<Vec<u32>>> {
        let mut want = codes.to_vec();
        want.sort_unstable();
        want.dedup();
        if let Some((n, w, rows, idx)) = &self.last {
            if n == name && *w == want && *rows == self.rows {
                return Ok(idx.clone());
            }
        }
        let c = self.column(name)?;
        let top = want.last().map(|&m| m as usize + 1).unwrap_or(0);
        let mut table = vec![false; top];
        for &k in &want {
            table[k as usize] = true;
        }
        let hit = |code: usize| code < top && table[code];
        let mut idx = Vec::new();
        match c.width {
            1 => c.data.iter().enumerate().for_each(|(i, &v)| {
                if hit(v as usize) {
                    idx.push(i as u32)
                }
            }),
            2 => c.data.chunks_exact(2).enumerate().for_each(|(i, b)| {
                if hit(u16::from_le_bytes([b[0], b[1]]) as usize) {
                    idx.push(i as u32)
                }
            }),
            _ => c.data.chunks_exact(4).enumerate().for_each(|(i, b)| {
                if hit(u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize) {
                    idx.push(i as u32)
                }
            }),
        }
        let idx = std::sync::Arc::new(idx);
        self.last = Some((name.to_string(), want, self.rows, idx.clone()));
        Ok(idx)
    }

    /// Column `k`'s values at the hits `idx`, as bytes.
    pub fn gather(&self, k: usize, idx: &[u32]) -> Vec<u8> {
        let c = &self.columns[k];
        let w = c.width;
        let mut out = Vec::with_capacity(idx.len() * w);
        for &i in idx {
            let at = i as usize * w;
            out.extend_from_slice(&c.data[at..at + w]);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec() -> Vec<(String, usize)> {
        vec![("victim".into(), 4), ("kind".into(), 1), ("cal".into(), 2)]
    }

    fn payload(victim: &[u32], kind: &[u8], cal: &[u16]) -> Vec<u8> {
        let rows = victim.len();
        let (off, end) = column_offsets(&[4, 1, 2], rows);
        let mut p = vec![0u8; end];
        for (i, v) in victim.iter().enumerate() {
            p[off[0] + i * 4..off[0] + i * 4 + 4].copy_from_slice(&v.to_le_bytes());
        }
        p[off[1]..off[1] + rows].copy_from_slice(kind);
        for (i, v) in cal.iter().enumerate() {
            p[off[2] + i * 2..off[2] + i * 2 + 2].copy_from_slice(&v.to_le_bytes());
        }
        p
    }

    #[test]
    fn appends_counts_and_selects() {
        let mut s = HitStore::new(&spec()).unwrap();
        s.append(3, &payload(&[1, 2, 1], &[0, 3, 3], &[750, 1200, 0])).unwrap();
        s.append(2, &payload(&[5, 1], &[1, 1], &[20, 20])).unwrap();
        assert_eq!(s.rows, 5);
        assert_eq!(s.bytes(), 5 * 7);
        assert_eq!(s.count("victim").unwrap(), vec![0.0, 3.0, 1.0, 0.0, 0.0, 1.0]);
        assert_eq!(s.count("kind").unwrap(), vec![1.0, 2.0, 0.0, 2.0]);
        assert_eq!(*s.select("victim", &[1, 5]).unwrap(), vec![0, 2, 3, 4]);
        assert_eq!(*s.select("victim", &[9]).unwrap(), Vec::<u32>::new());
        let idx = s.select("victim", &[1]).unwrap();
        assert_eq!(s.gather(2, &idx), [750u16.to_le_bytes(), 0u16.to_le_bytes(), 20u16.to_le_bytes()].concat());
    }

    #[test]
    fn refuses_a_short_payload_and_a_bad_schema() {
        let mut s = HitStore::new(&spec()).unwrap();
        assert!(s.append(3, &[0u8; 8]).is_err());
        assert_eq!(s.rows, 0);
        assert!(HitStore::new(&[("a".into(), 3)]).is_err());
        assert!(HitStore::new(&[("a".into(), 1), ("a".into(), 1)]).is_err());
        assert!(s.count("nope").is_err());
    }

    #[test]
    fn reserve_is_a_share_of_the_machine_within_bounds() {
        assert_eq!(default_reserve(16 << 30), 2 << 30);
        assert_eq!(default_reserve(64 << 30), (64u64 << 30) / 20);
        assert_eq!(default_reserve(256 << 30), 4 << 30);
    }
}

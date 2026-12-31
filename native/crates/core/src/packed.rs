//! A column in the bytes its values need, for the viewer's page (src/data/packed.ts reads it).
//!
//! A converted recording is wide and mostly empty: the hundred columns of its shots, hits and damage hold a value on a
//! few rows in a hundred. Mapped whole they were gigabytes of arrays in the page, and the browser's collector held
//! frames for 100-380 ms over them. So a column goes over as one value for all rows, or as the rows that hold one (a
//! bit a row, and before each 32 rows how many did) and their values; text ids take one byte where they fit.

use crate::build::Col;
use crate::dataset::{Elem, SharedMemory, View};
use rayon::prelude::*;
use std::sync::Arc;

/// Columns of fewer rows go whole: nothing to gain (`PACK_MIN_ROWS` in src/data/packed.ts).
pub const PACK_MIN_ROWS: usize = 1 << 16;
/// Rows one task takes: whole words of the presence bits.
const CHUNK: usize = 1 << 16;

#[derive(Debug, Clone, PartialEq)]
pub enum Packed {
    /// Worth nothing: the values as they are (numbers; ids that need their width).
    Whole,
    /// Every row the same.
    Same(f64),
    /// Ids in one byte each.
    Narrow(Vec<u8>),
    /// `rest` on every row but those of `presence` (its bits, then its counts, as u32), which hold `values`.
    Sparse { rest: f64, presence: Vec<u32>, elem: Elem, values: Vec<u8>, filled: usize },
}

/// Bytes of a packed column the core keeps: its own, or those the viewer's window has too.
pub enum Bytes {
    Own(Vec<u8>),
    /// The first so many bytes of the shared memory.
    Shared(Arc<dyn SharedMemory>, usize),
}

impl Bytes {
    pub(crate) fn get(&self) -> &[u8] {
        match self {
            Bytes::Own(v) => v,
            // SAFETY: the memory lives as long as `m` and holds as many bytes; nobody writes there once it is filled.
            Bytes::Shared(m, n) => unsafe { std::slice::from_raw_parts(m.ptr(), *n) },
        }
    }
}

/// A packed column as the core keeps it.
pub struct Kept {
    pub rows: usize,
    /// What a row of it is, made whole.
    pub elem: Elem,
    pub form: Form,
}

pub enum Form {
    Same(f64),
    /// Ids in one byte each.
    Narrow(Bytes),
    /// `Packed::Sparse`.
    Sparse { rest: f64, presence: Bytes, elem: Elem, values: Bytes },
}

/// Rows a task unpacks: whole words of the presence bits.
const UNPACK: usize = 1 << 16;

impl Kept {
    pub fn bytes(&self) -> usize {
        match &self.form {
            Form::Same(_) => 0,
            Form::Narrow(v) => v.get().len(),
            Form::Sparse { presence, values, .. } => presence.get().len() + values.get().len(),
        }
    }

    pub fn shared(&self) -> bool {
        matches!(&self.form, Form::Narrow(Bytes::Shared(..)) | Form::Sparse { values: Bytes::Shared(..), .. })
    }

    /// The rows from `start` on into `out`, each made by `of` of the value kept.
    fn read<T: Copy + Send + Sync>(&self, start: usize, out: &mut [T], of: impl Fn(f64) -> T + Send + Sync) {
        match &self.form {
            Form::Same(v) => out.fill(of(*v)),
            Form::Narrow(b) => {
                let b = &b.get()[start..start + out.len()];
                if out.len() <= UNPACK {
                    return out.iter_mut().zip(b).for_each(|(o, &x)| *o = of(x as f64));
                }
                out.par_chunks_mut(UNPACK).zip(b.par_chunks(UNPACK)).for_each(|(o, b)| o.iter_mut().zip(b).for_each(|(o, &x)| *o = of(x as f64)));
            }
            Form::Sparse { rest, presence, elem, values } => {
                let (p, v) = (presence.get(), values.get());
                let words = self.rows.div_ceil(32);
                let word = |k: usize| u32::from_le_bytes(p[k * 4..k * 4 + 4].try_into().unwrap());
                let value = |k: usize| match elem {
                    Elem::F32 => f32::from_le_bytes(v[k * 4..k * 4 + 4].try_into().unwrap()) as f64,
                    Elem::U32 => u32::from_le_bytes(v[k * 4..k * 4 + 4].try_into().unwrap()) as f64,
                    Elem::U16 => u16::from_le_bytes([v[k * 2], v[k * 2 + 1]]) as f64,
                    Elem::U8 => v[k] as f64,
                };
                let part = |(c, o): (usize, &mut [T])| {
                    o.fill(of(*rest));
                    let (from, to) = (start + c * UNPACK, start + c * UNPACK + o.len());
                    for w in from / 32..to.div_ceil(32) {
                        let (mut bits, mut at) = (word(w), word(words + w) as usize);
                        while bits != 0 {
                            let r = w * 32 + bits.trailing_zeros() as usize;
                            if r >= from && r < to {
                                o[r - from] = of(value(at));
                            }
                            at += 1;
                            bits &= bits - 1;
                        }
                    }
                };
                // A few rows on the thread that asks (`search.rs`, which keeps out of the way).
                if out.len() <= UNPACK {
                    return part((0, out));
                }
                out.par_chunks_mut(UNPACK).enumerate().for_each(part);
            }
        }
    }

    /// `out.len()` rows from `start` on, as float32 (the GPU's filter columns).
    pub fn floats(&self, start: usize, out: &mut [f32]) {
        self.read(start, out, |v| v as f32);
    }

    /// The same as ids.
    pub fn ids(&self, start: usize, out: &mut [u32]) {
        self.read(start, out, |v| v as u32);
    }

    /// The column with a value a row.
    pub fn whole(&self) -> Col {
        fn all<T: Copy + Default + Send + Sync>(k: &Kept, of: impl Fn(f64) -> T + Send + Sync) -> Vec<T> {
            let mut v = vec![T::default(); k.rows];
            k.read(0, &mut v, of);
            v
        }
        match self.elem {
            Elem::F32 => Col::F32(all(self, |v| v as f32)),
            Elem::U32 => Col::U32(all(self, |v| v as u32)),
            Elem::U16 => Col::U16(all(self, |v| v as u16)),
            Elem::U8 => Col::U8(all(self, |v| v as u8)),
        }
    }
}

/// What `Packed` a column makes, before a byte of it is written.
enum How {
    Whole,
    Same(f64),
    Narrow,
    Sparse { rest: f64, filled: usize, elem: Elem, width: usize },
}

/// Bytes `pack(v)` takes.
pub fn packed_bytes(v: View<'_>) -> usize {
    let rows = v.len();
    let how = match v {
        View::F32(s) => numbers_how(s),
        View::U32(s) => ids_how(s, |x| x as usize),
        View::U16(s) => ids_how(s, |x| x as usize),
        View::U8(s) => ids_how(s, |x| x as usize),
    };
    match how {
        How::Whole => rows * v.elem().size(),
        How::Same(_) => 0,
        How::Narrow => rows,
        How::Sparse { filled, width, .. } => rows.div_ceil(32) * 8 + filled * width,
    }
}

/// How `v` is best kept.
pub fn pack(v: View<'_>) -> Packed {
    match v {
        View::F32(s) => numbers(s),
        View::U32(s) => ids(s, |x| x as usize),
        View::U16(s) => ids(s, |x| x as usize),
        View::U8(s) => ids(s, |x| x as usize),
    }
}

/// Worth it only where it clearly saves: a row then costs two reads more.
fn saves(filled: usize, width: usize, rows: usize) -> bool {
    (filled * width) as f64 + rows as f64 / 4.0 <= 0.6 * (width * rows) as f64
}

fn numbers_how(s: &[f32]) -> How {
    let Some(&first) = s.first() else { return How::Whole };
    let (none, zero, same) = s
        .par_chunks(CHUNK)
        .map(|c| c.iter().fold((0usize, 0usize, 0usize), |(n, z, e), x| (n + x.is_nan() as usize, z + (x.to_bits() == 0) as usize, e + (x.to_bits() == first.to_bits()) as usize)))
        .reduce(|| (0, 0, 0), |a, b| (a.0 + b.0, a.1 + b.1, a.2 + b.2));
    if none == s.len() {
        return How::Same(f64::NAN);
    }
    if same == s.len() {
        return How::Same(first as f64);
    }
    let filled = s.len() - none.max(zero);
    if !saves(filled, 4, s.len()) {
        return How::Whole;
    }
    How::Sparse { rest: if none >= zero { f64::NAN } else { 0.0 }, filled, elem: Elem::F32, width: 4 }
}

fn numbers(s: &[f32]) -> Packed {
    let (rest, filled) = match numbers_how(s) {
        How::Sparse { rest, filled, .. } => (rest, filled),
        How::Same(v) => return Packed::Same(v),
        _ => return Packed::Whole,
    };
    let rest_none = rest.is_nan();
    let (presence, values) = sparse(s, filled, |x| if rest_none { x.is_nan() } else { x.to_bits() == 0 }, |x, out: &mut [u8]| out.copy_from_slice(&x.to_le_bytes()), 4);
    Packed::Sparse { rest, presence, elem: Elem::F32, values, filled }
}

fn ids_how<T: Copy + Send + Sync>(s: &[T], at: impl Fn(T) -> usize + Send + Sync + Copy) -> How {
    if s.is_empty() {
        return How::Whole;
    }
    let labels = s.par_iter().map(|&x| at(x)).max().unwrap_or(0) + 1;
    // A task's rows are at least as many as the labels it counts.
    let counts = s
        .par_chunks(CHUNK.max(labels))
        .fold(
            || vec![0u32; labels],
            |mut c, rows| {
                for &x in rows {
                    c[at(x)] += 1;
                }
                c
            },
        )
        .reduce(
            || vec![0u32; labels],
            |mut a, b| {
                a.iter_mut().zip(&b).for_each(|(x, y)| *x += y);
                a
            },
        );
    let rest = (0..labels).fold(0, |m, k| if counts[k] > counts[m] { k } else { m });
    let filled = s.len() - counts[rest] as usize;
    if filled == 0 {
        return How::Same(rest as f64);
    }
    let (elem, width) = if labels <= 256 { (Elem::U8, 1) } else if labels <= 65536 { (Elem::U16, 2) } else { (Elem::U32, 4) };
    if !saves(filled, width, s.len()) {
        return if width == 1 && std::mem::size_of::<T>() > 1 { How::Narrow } else { How::Whole };
    }
    How::Sparse { rest: rest as f64, filled, elem, width }
}

fn ids<T: Copy + Send + Sync>(s: &[T], at: impl Fn(T) -> usize + Send + Sync + Copy) -> Packed {
    let (rest, filled, elem, width) = match ids_how(s, at) {
        How::Sparse { rest, filled, elem, width } => (rest, filled, elem, width),
        How::Same(v) => return Packed::Same(v),
        How::Narrow => return Packed::Narrow(s.par_iter().map(|&x| at(x) as u8).collect()),
        How::Whole => return Packed::Whole,
    };
    let own = rest as usize;
    let (presence, values) = sparse(s, filled, |x| at(x) == own, |x, out: &mut [u8]| out.copy_from_slice(&(at(x) as u32).to_le_bytes()[..width]), width);
    Packed::Sparse { rest, presence, elem, values, filled }
}

/// `v` packed for the core alone; None where its values are best kept as they are.
pub fn kept_of(v: View<'_>) -> Option<Kept> {
    let form = match pack(v) {
        Packed::Whole => return None,
        Packed::Same(x) => Form::Same(x),
        Packed::Narrow(b) => Form::Narrow(Bytes::Own(b)),
        Packed::Sparse { rest, presence, elem, values, .. } => Form::Sparse { rest, presence: Bytes::Own(le_bytes(&presence)), elem, values: Bytes::Own(values) },
    };
    Some(Kept { rows: v.len(), elem: v.elem(), form })
}

/// Words as the viewer reads them.
pub fn le_bytes(words: &[u32]) -> Vec<u8> {
    words.iter().flat_map(|w| w.to_le_bytes()).collect()
}

/// The rows `is_rest` does not take: their bits and counts, and their values, `width` bytes each.
fn sparse<T: Copy + Send + Sync>(s: &[T], filled: usize, is_rest: impl Fn(T) -> bool + Send + Sync, put: impl Fn(T, &mut [u8]) + Send + Sync, width: usize) -> (Vec<u32>, Vec<u8>) {
    let words = s.len().div_ceil(32);
    let mut presence = vec![0u32; words * 2];
    let (bits, before) = presence.split_at_mut(words);
    bits.par_iter_mut().zip(s.par_chunks(32)).with_min_len(CHUNK / 32).for_each(|(b, rows)| {
        *b = rows.iter().enumerate().fold(0, |m, (k, &x)| m | ((!is_rest(x) as u32) << k));
    });
    let mut n = 0u32;
    for (b, c) in bits.iter().zip(before.iter_mut()) {
        *c = n;
        n += b.count_ones();
    }
    debug_assert_eq!(n as usize, filled);
    let mut values = vec![0u8; filled * width];
    // Each task its own rows' part of the values.
    let mut parts: Vec<(&[T], &mut [u8])> = Vec::with_capacity(s.len().div_ceil(CHUNK));
    let mut left: &mut [u8] = &mut values;
    for (k, rows) in s.chunks(CHUNK).enumerate() {
        let from = before[k * CHUNK / 32] as usize;
        let to = before.get((k + 1) * CHUNK / 32).map_or(filled, |&x| x as usize);
        let (mine, rest) = left.split_at_mut((to - from) * width);
        parts.push((rows, mine));
        left = rest;
    }
    parts.into_par_iter().for_each(|(rows, out)| {
        for (&x, o) in rows.iter().filter(|&&x| !is_rest(x)).zip(out.chunks_exact_mut(width)) {
            put(x, o);
        }
    });
    (presence, values)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Reads a packed column as the page does (`readerOf` in src/data/packed.ts).
    fn read(p: &Packed, r: usize, whole: impl Fn(usize) -> f64) -> f64 {
        match p {
            Packed::Whole => whole(r),
            Packed::Same(v) => *v,
            Packed::Narrow(v) => v[r] as f64,
            Packed::Sparse { rest, presence, elem, values, .. } => {
                let words = presence.len() / 2;
                let (w, m) = (r >> 5, 1u32 << (r & 31));
                let b = presence[w];
                if b & m == 0 {
                    return *rest;
                }
                let k = (presence[words + w] + (b & (m - 1)).count_ones()) as usize * elem.size();
                let v = &values[k..k + elem.size()];
                match elem {
                    Elem::F32 => f32::from_le_bytes(v.try_into().unwrap()) as f64,
                    Elem::U32 => u32::from_le_bytes(v.try_into().unwrap()) as f64,
                    Elem::U16 => u16::from_le_bytes(v.try_into().unwrap()) as f64,
                    Elem::U8 => v[0] as f64,
                }
            }
        }
    }

    fn same(a: f64, b: f64) -> bool {
        a == b || (a.is_nan() && b.is_nan())
    }

    const N: usize = 3 * CHUNK + 77;

    #[test]
    fn numbers_come_back() {
        let cases: Vec<(&str, Box<dyn Fn(usize) -> f32>)> = vec![
            ("full", Box::new(|i| i as f32 * 0.5)),
            ("same", Box::new(|_| 7.0)),
            ("none", Box::new(|_| f32::NAN)),
            ("few", Box::new(|i| if i % 37 == 5 { i as f32 } else { f32::NAN })),
            ("few among zeros", Box::new(|i| if i % 41 == 0 { -(i as f32) - 1.0 } else { 0.0 })),
            ("first and last", Box::new(|i| if i == 0 || i == N - 1 { 3.0 } else { f32::NAN })),
            ("zeros are values where most are none", Box::new(|i| if i % 11 == 0 { 0.0 } else { f32::NAN })),
        ];
        let forms = ["whole", "same", "same", "sparse", "sparse", "sparse", "sparse"];
        for ((name, f), form) in cases.iter().zip(forms) {
            let v: Vec<f32> = (0..N).map(f).collect();
            let p = pack(View::F32(&v));
            assert_eq!(packed_bytes(View::F32(&v)), bytes(&p, N * 4), "{name}");
            kept_reads(View::F32(&v), name);
            let got = match p {
                Packed::Whole => "whole",
                Packed::Same(_) => "same",
                Packed::Narrow(_) => "narrow",
                Packed::Sparse { .. } => "sparse",
            };
            assert_eq!(got, form, "{name}");
            for r in 0..N {
                assert!(same(read(&p, r, |r| v[r] as f64), v[r] as f64), "{name}, row {r}");
            }
        }
    }

    /// What the core keeps reads as the values did, whole and from any row on.
    fn kept_reads(v: View, name: &str) {
        let Some(k) = kept_of(v) else { return };
        assert!(k.bytes() <= packed_bytes(v), "{name}");
        let whole = k.whole();
        let back = match &whole {
            Col::F32(x) => View::F32(x),
            Col::U32(x) => View::U32(x),
            Col::U16(x) => View::U16(x),
            Col::U8(x) => View::U8(x),
        };
        assert_eq!((back.elem(), back.len()), (v.elem(), v.len()), "{name}");
        assert!((0..v.len()).all(|r| same(back.f32_at(r) as f64, v.f32_at(r) as f64)), "{name}");
        for (start, len) in [(0, 1), (31, 2), (77, 1000), (UNPACK - 3, 70), (v.len() - 1, 1)] {
            let mut out = vec![0f32; len.min(v.len() - start)];
            k.floats(start, &mut out);
            assert!(out.iter().enumerate().all(|(j, x)| same(*x as f64, v.f32_at(start + j) as f64)), "{name} from {start}");
        }
    }

    fn bytes(p: &Packed, whole: usize) -> usize {
        match p {
            Packed::Whole => whole,
            Packed::Same(_) => 0,
            Packed::Narrow(v) => v.len(),
            Packed::Sparse { presence, values, .. } => presence.len() * 4 + values.len(),
        }
    }

    #[test]
    fn ids_come_back() {
        for (name, labels, f) in [
            ("byte", 200u32, Box::new(|i: usize| i as u32 % 200) as Box<dyn Fn(usize) -> u32>),
            ("two bytes", 900, Box::new(|i| i as u32 % 900)),
            ("mostly one, not the first", 4, Box::new(|i| if i % 29 == 0 { i as u32 % 4 } else { 3 })),
            ("few of many", 70_000, Box::new(|i| if i % 50 == 0 { (i as u32 / 50) % 70_000 } else { 9 })),
            ("one", 3, Box::new(|_| 2)),
        ] {
            let v: Vec<u32> = (0..N).map(&f).collect();
            let p = pack(View::U32(&v));
            assert_eq!(packed_bytes(View::U32(&v)), bytes(&p, N * 4), "{name}");
            kept_reads(View::U32(&v), name);
            for r in 0..N {
                assert_eq!(read(&p, r, |r| v[r] as f64), v[r] as f64, "{name}, row {r}");
            }
            if labels <= 65536 {
                let w: Vec<u16> = v.iter().map(|&x| x as u16).collect();
                assert_eq!(pack(View::U16(&w)), p, "{name}");
            }
        }
    }
}

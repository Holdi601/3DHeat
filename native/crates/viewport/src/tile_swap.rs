//! Replacing world tiles without a hole (`TileSwap`, `src/render/worldTiles.ts`): a tile taken out
//! of the set is drawn until every tile that replaces it is made, and those are not drawn before.

use std::collections::HashSet;

/// A tile mesh message's bounds (min x, y, z, max x, y, z), without reading its geometry.
pub fn message_bounds(b: &[u8]) -> Option<[f32; 6]> {
    // Kind and id, then the 16-word head of `LevelMesh::parse`: the bounds from its tenth word.
    let s = b.get(48..72)?;
    let mut out = [0.0; 6];
    for (o, c) in out.iter_mut().zip(s.chunks_exact(4)) {
        *o = f32::from_le_bytes([c[0], c[1], c[2], c[3]]);
    }
    Some(out)
}

/// `tilesOverlap`: the middle of the smaller one, seen from above, lies in the other.
fn overlap(a: &[f32; 6], b: &[f32; 6]) -> bool {
    let area = |t: &[f32; 6]| (t[3] - t[0]) * (t[5] - t[2]);
    let (small, big) = if area(a) <= area(b) { (a, b) } else { (b, a) };
    let (x, z) = ((small[0] + small[3]) / 2.0, (small[2] + small[5]) / 2.0);
    x > big[0] && x < big[3] && z > big[2] && z < big[5]
}

/// Which of the old tiles go now, and which made ones wait for their siblings.
pub fn settle(out: &[(u32, [f32; 6])], waiting: &[[f32; 6]], made: &[(u32, [f32; 6])]) -> (Vec<u32>, HashSet<u32>) {
    let (stay, free): (Vec<_>, Vec<_>) = out.iter().partition(|(_, b)| waiting.iter().any(|w| overlap(w, b)));
    let hidden = made.iter().filter(|(_, m)| stay.iter().any(|(_, b)| overlap(m, b))).map(|(k, _)| *k).collect();
    (free.into_iter().map(|(k, _)| k).collect(), hidden)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn square(x: f32, z: f32, w: f32) -> [f32; 6] {
        [x, 0.0, z, x + w, 1.0, z + w]
    }

    #[test]
    fn an_old_tile_stays_until_all_its_quarters_are_made() {
        let old = [(1, square(0.0, 0.0, 2.0)), (2, square(2.0, 0.0, 2.0))];
        let quarter = square(0.0, 0.0, 1.0);
        let made = [(10, square(1.0, 0.0, 1.0)), (11, square(4.0, 0.0, 1.0))];
        let (free, hidden) = settle(&old, &[quarter], &made);
        assert_eq!(free, vec![2]);
        assert_eq!(hidden, HashSet::from([10]));
        let (free, hidden) = settle(&old[..1], &[], &made);
        assert_eq!(free, vec![1]);
        assert!(hidden.is_empty());
    }
}

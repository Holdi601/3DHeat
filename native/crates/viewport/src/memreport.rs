//! What the viewport and the core hold, part by part, for the capacity probe (`viewport_times`
//! "vram" and "core"): the card's memory by buffer label from the allocator, and the core's
//! dataset by column. Each number the capacity benchmark gives per row is booked from these.

use std::collections::BTreeMap;

/// Allocations summed by name, largest first: (name, bytes, count).
pub fn by_name<'a>(allocs: impl IntoIterator<Item = (&'a str, u64)>) -> Vec<(String, u64, u64)> {
    let mut m: BTreeMap<&str, (u64, u64)> = BTreeMap::new();
    for (name, size) in allocs {
        let e = m.entry(if name.is_empty() { "(no label)" } else { name }).or_default();
        e.0 += size;
        e.1 += 1;
    }
    let mut v: Vec<(String, u64, u64)> = m.into_iter().map(|(k, (b, n))| (k.to_owned(), b, n)).collect();
    v.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    v
}

fn json_str(s: &str) -> String {
    format!("{s:?}")
}

/// `{"allocated":..,"reserved":..,"buffers":{"label":[bytes,count],..}}`, or null where the backend
/// keeps no allocator (a GL or software adapter).
pub fn vram_json(device: &wgpu::Device) -> String {
    let Some(r) = device.generate_allocator_report() else { return "null".to_owned() };
    let parts = by_name(r.allocations.iter().map(|a| (a.name.as_str(), a.size)));
    let list = parts.iter().map(|(n, b, c)| format!("{}:[{b},{c}]", json_str(n))).collect::<Vec<_>>().join(",");
    format!("{{\"allocated\":{},\"reserved\":{},\"buffers\":{{{list}}}}}", r.total_allocated_bytes, r.total_reserved_bytes)
}

/// `{"rows":..,"held":..,"parts":{"name":[bytes,shared],..}}` of the core's dataset the viewport draws.
pub fn core_json(ds: Option<&heat3d_core::dataset::Dataset>) -> String {
    let Some(ds) = ds else { return "null".to_owned() };
    let parts = ds.held_parts();
    let held: usize = parts.iter().map(|p| p.1).sum();
    let list = parts.iter().map(|(n, b, s)| format!("{}:[{b},{s}]", json_str(n))).collect::<Vec<_>>().join(",");
    format!("{{\"rows\":{},\"pageStep\":{},\"held\":{held},\"parts\":{{{list}}}}}", ds.rows, ds.page_step)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sums_by_name_largest_first() {
        let v = by_name([("chunk positions", 80), ("chunk times", 40), ("chunk positions", 80), ("", 4)]);
        assert_eq!(v, vec![("chunk positions".to_owned(), 160, 2), ("chunk times".to_owned(), 40, 1), ("(no label)".to_owned(), 4, 1)]);
    }

    #[test]
    fn json_of_nothing_is_null() {
        assert_eq!(core_json(None), "null");
    }
}

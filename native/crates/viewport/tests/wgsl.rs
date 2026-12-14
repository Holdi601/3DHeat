//! Every shader the viewport takes from the engine compiles with naga (no GPU needed).

#[test]
fn shaders_validate() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("wgsl");
    let mut n = 0;
    for entry in std::fs::read_dir(&dir).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().and_then(|e| e.to_str()) != Some("wgsl") {
            continue;
        }
        let src = std::fs::read_to_string(&path).unwrap();
        let module = naga::front::wgsl::parse_str(&src).unwrap_or_else(|e| panic!("{}: {}", path.display(), e.emit_to_string(&src)));
        naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::all())
            .validate(&module)
            .unwrap_or_else(|e| panic!("{}: {}", path.display(), e.emit_to_string(&src)));
        n += 1;
    }
    assert!(n >= 10, "only {n} shaders");
}

#[test]
fn plain_mesh_validates() {
    // The level's pipelines without discards (`occlusion::plain_mesh_wgsl`), made from mesh.wgsl at start.
    let src = heat3d_viewport::occlusion::plain_mesh_wgsl();
    assert!(!src.contains("discard;"));
    let module = naga::front::wgsl::parse_str(&src).unwrap_or_else(|e| panic!("{}", e.emit_to_string(&src)));
    naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::all()).validate(&module).unwrap_or_else(|e| panic!("{}", e.emit_to_string(&src)));
    assert!(module.entry_points.iter().any(|e| e.name == "fsDepth"));
}

#[test]
fn line_sum_validates() {
    // The line sums' sprites (`heat_line_sum.wgsli`) after the line heat's shader, as the viewport makes it.
    let src = heat3d_viewport::heatmodes::line_sum_wgsl();
    let module = naga::front::wgsl::parse_str(&src).unwrap_or_else(|e| panic!("{}", e.emit_to_string(&src)));
    naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::all()).validate(&module).unwrap_or_else(|e| panic!("{}", e.emit_to_string(&src)));
    assert!(module.entry_points.iter().any(|e| e.name == "vsLineSum"));
}

#[test]
fn line_kernel_table_validates() {
    // The fold's kernel table from the line sums' sprite (`lut_line_wgsl`), heat_lut.wgsl patched at start.
    let src = heat3d_viewport::renderer::lut_line_wgsl();
    let module = naga::front::wgsl::parse_str(&src).unwrap_or_else(|e| panic!("{}", e.emit_to_string(&src)));
    naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::all()).validate(&module).unwrap_or_else(|e| panic!("{}", e.emit_to_string(&src)));
    assert!(src.contains("rings[") && !src.contains("curveTex, curveSamp"));
}

#[test]
fn line_fold_validates() {
    // The fold with the line sums' sprite as its kernel (`fold_line_wgsl`): its rings past the coarse cells.
    let src = heat3d_viewport::renderer::fold_line_wgsl();
    let module = naga::front::wgsl::parse_str(&src).unwrap_or_else(|e| panic!("{}", e.emit_to_string(&src)));
    naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::all()).validate(&module).unwrap_or_else(|e| panic!("{}", e.emit_to_string(&src)));
    assert!(src.contains("@binding(18) var<storage, read> rings") && src.contains("@binding(17) var<storage, read> coarse"));
}

#[test]
fn line_presum_validates() {
    // The heat's sums shader (shared with the browser) with the line sums appended, as presum.rs makes it.
    let src = format!("{}\n{}", include_str!("../wgsl/presum.wgsl"), include_str!("../wgsl/presum_line.wgsli"));
    let module = naga::front::wgsl::parse_str(&src).unwrap_or_else(|e| panic!("{}", e.emit_to_string(&src)));
    naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::all()).validate(&module).unwrap_or_else(|e| panic!("{}", e.emit_to_string(&src)));
    for e in ["csLineKeys", "csLineAccum", "csLineLevel", "csLineFinish", "csLineWeights", "csLineScreen"] {
        assert!(module.entry_points.iter().any(|p| p.name == e), "{e}");
    }
}

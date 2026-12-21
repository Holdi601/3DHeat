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

/// How many `discard`s a compiled shader holds, in any function or block, however they are written.
fn kills(module: &naga::Module) -> usize {
    fn block(b: &naga::Block) -> usize {
        use naga::Statement as S;
        b.iter()
            .map(|s| match s {
                S::Kill => 1,
                S::Block(b) => block(b),
                S::If { accept, reject, .. } => block(accept) + block(reject),
                S::Loop { body, continuing, .. } => block(body) + block(continuing),
                S::Switch { cases, .. } => cases.iter().map(|c| block(&c.body)).sum(),
                _ => 0,
            })
            .sum()
    }
    module.functions.iter().map(|(_, f)| block(&f.body)).sum::<usize>() + module.entry_points.iter().map(|e| block(&e.function.body)).sum::<usize>()
}

/// Every level pass has two shaders: the one that cuts (a storey, a side, a box) and the plain one,
/// which discards nothing. A discard in the plain one switches early depth tests off and costs
/// frames on every big level, cut or not.
#[test]
fn level_passes_split_plain_and_cut() {
    use heat3d_viewport::{occlusion, plants, terrain};
    let passes = [
        ("mesh.wgsl", include_str!("../wgsl/mesh.wgsl"), occlusion::plain_mesh_wgsl()),
        ("terrain.wgsl", include_str!("../wgsl/terrain.wgsl"), terrain::plain_terrain_wgsl()),
        ("box.wgsl", include_str!("../wgsl/box.wgsl"), terrain::plain_box_wgsl()),
        ("plants.wgsl", include_str!("../wgsl/plants.wgsl"), plants::plain_plants_wgsl()),
    ];
    let parse = |name: &str, src: &str| naga::front::wgsl::parse_str(src).unwrap_or_else(|e| panic!("{name}: {}", e.emit_to_string(src)));
    for (name, cut, plain) in &passes {
        let m = parse(name, plain);
        naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::all()).validate(&m).unwrap_or_else(|e| panic!("{name}: {}", e.emit_to_string(plain)));
        assert_eq!(kills(&m), 0, "{name}: its plain variant discards");
        let main = plain.split("fn fsMesh(").nth(1).unwrap();
        for f in ["cutFade(", "cutAway(", "cutLine(", "cullsAway("] {
            assert!(!main.contains(f), "{name}: its plain variant still works out {f}");
        }
        assert!(kills(&parse(name, cut)) > 0, "{name}: its cut variant discards nothing");
        let main = cut.split("fn fsMesh(").nth(1).unwrap();
        assert!(main.contains("cutFade(") || main.contains("cutAway("), "{name}: its cut variant asks no cut");
    }
    // A new shader with the level's fragment stage belongs in the list above.
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("wgsl");
    for entry in std::fs::read_dir(&dir).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        if std::fs::read_to_string(&path).unwrap_or_default().contains("fn fsMesh(") {
            assert!(passes.iter().any(|p| p.0 == name), "{name}: no plain variant");
        }
    }
}

/// Which of the two is drawn: the plain one only while nothing would be discarded.
#[test]
fn plain_only_while_nothing_cuts() {
    use heat3d_viewport::occlusion::plain;
    assert!(plain(false, false, false));
    assert!(!plain(true, false, false) && !plain(false, true, false) && !plain(false, false, true));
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

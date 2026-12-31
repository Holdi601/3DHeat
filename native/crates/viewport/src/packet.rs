//! One frame from the page, as `src/render/native/framePacket.ts` writes it:
//! a header (magic, version, sequence, section count), then sections, each a
//! tag, its length in words and its words.

use anyhow::{bail, ensure, Result};

use crate::generated::*;
use crate::heattiles::TILES_NUMBERS;

#[derive(Clone)]
pub struct PlanEntry {
    pub chunk: u32,
    pub min_row: u32,
    pub max_row: u32,
    /// Chunk-relative first row of each block.
    pub starts: Vec<u32>,
}

#[derive(Clone)]
pub struct Filter {
    /// The core's name for the column.
    pub column: String,
    pub key: String,
}

#[derive(Clone)]
pub struct FilterSet {
    pub generation: u32,
    pub filters: Vec<Filter>,
    /// `packFilterTable` (src/render/filterTables.ts).
    pub table: Vec<u32>,
}

impl FilterSet {
    pub fn keys(&self) -> Vec<String> {
        self.filters.iter().map(|f| f.key.clone()).collect()
    }
}

#[derive(Clone, Default)]
pub struct Packet {
    pub seq: u32,
    /// The drawn picture the page shows its layers for now (`SECTION_SHOW`), by its packet's `seq`.
    pub show: Option<u32>,
    pub frame: Option<Vec<f32>>,
    pub plan: Vec<PlanEntry>,
    /// RGBA8, `LUT_WIDTH` x `LUT_HEIGHT`.
    pub color_lut: Option<Vec<u8>>,
    pub curve_lut: Option<Vec<f32>>,
    pub signs: Option<Vec<f32>>,
    pub filters: Option<FilterSet>,
    pub volumes: Option<Vec<f32>>,
    /// The difference split's column and the value weight's (core names, empty for none).
    pub values: Option<(String, String)>,
    /// The figures this frame: per batch its mesh id, instance count and the atlas it draws with
    /// in place of the mesh's (0: the mesh's own), the instances end to end (`INSTANCE_STRIDE`
    /// floats each, relative to `F_ORIGIN`).
    pub figures: Vec<FigureRun>,
    pub instances: Vec<f32>,
    /// The box replay's cubes, eight floats each.
    pub cubes: Vec<f32>,
    /// The raw samples' boxes (`SECTION_SAMPLES`): applied as the packet arrives, what it draws of them left in `samples`.
    pub sample_blocks: Option<crate::samples::SampleMsg>,
    pub samples: Vec<[u32; 3]>,
    /// The scene's triangles, trails and overlay lines, seven floats a vertex (xyz, rgba).
    pub tris: Vec<f32>,
    pub trails: Vec<f32>,
    pub overlay: Vec<f32>,
    /// The trails kept between frames (`SECTION_TRAILS`): applied as the packet arrives, their lines
    /// added to `trails` (`trailkeep.rs`).
    pub kept_trails: Option<crate::trailkeep::TrailMsg>,
    /// The far-off glyphs the CPU placed: style, mode, ticks, the sides' colours (64 floats), the
    /// instances (`INSTANCE_STRIDE` floats each).
    pub glyphs: Option<Glyphs>,
    /// The objectives' marks and the lines over the finished picture.
    pub top: Option<Top>,
    /// The scene's triangles and lines kept on the card (`SECTION_SCENE_STATIC`).
    pub scene_static: Option<SceneStatic>,
    /// The capture zones' discs, the spawn marks and the volumes' contours (`SECTION_OVERLAYS`).
    pub overlays: Option<Overlays>,
    /// The heroes' abilities (`SECTION_ABILITY_FX`, `ability_fx.rs`).
    pub ability_fx: AbilityFx,
    /// The engagement ranges (`SECTION_RANGES`).
    pub ranges: Option<Ranges>,
    /// The GPU tracks' frame (`SECTION_TRACKS`).
    pub tracks: Option<TracksFrame>,
    /// Heat from tiles (`SECTION_HEAT_TILES`, `heattiles.rs`).
    pub heat_tiles: Option<crate::heattiles::TilesFrame>,
    /// A tiled terrain's nodes and the placed objects' cells in view (`SECTION_TERRAIN`, `terrain.rs`).
    pub terrain: Option<crate::terrain::TerrainFrame>,
    /// The level's plants and placed models in view (`SECTION_PLANTS`, `plants.rs`).
    pub plants: Option<crate::plants::PlantsFrame>,
    /// The tactical display's screen pass (`SECTION_POST`, `post.rs`): `Some(None)` turned off,
    /// `Some(Some(..))` its quality and uniform block; none when unchanged.
    pub post: Option<Option<PostFrame>>,
    /// Surface or volume heat (`SECTION_WORLD_HEAT`, `renderer/world_heat.rs`).
    pub world: Option<WorldFrame>,
    /// The page's in-world labels (`SECTION_LABELS`, `labels.rs`).
    pub labels: Option<std::sync::Arc<crate::labels::LabelFrame>>,
    /// The figures as each video member sees them from its own camera (`SECTION_MEMBER_FIGURES`,
    /// `renderer/member_view.rs`): a member's view draws its own in place of `figures`.
    pub members: std::sync::Arc<Vec<MemberFigures>>,
    /// Each video member's scene triangles (`SECTION_MEMBER_TRIS`, the page's `memberEffects.ts`): the
    /// fires and hit marks from that member's camera; a member's view draws its own in place of `tris`.
    pub member_tris: std::sync::Arc<Vec<(u64, Vec<f32>)>>,
    /// The people walls and floors hide (`SECTION_PEOPLE`, the page's `peopleThrough.ts`), `PERSON_STRIDE` floats each.
    pub people: Vec<f32>,
    /// The World map's earth (`SECTION_GLOBE`, `globe.rs`): shown in place of the level's scene.
    pub globe: Option<crate::globe::GlobeFrame>,
}

impl Packet {
    /// It carries a picture: a frame of the level's scene, or one of the globe.
    pub fn pictures(&self) -> bool {
        self.frame.is_some() || self.globe.is_some()
    }
}

/// One batch of figures: mesh id, instance count, the atlas it draws with (0: the mesh's own), and the part of the
/// mesh drawn - first vertex and vertex count, `WHOLE` for all of it (one turret of a ship: `MESH_PART` in
/// framePacket.ts).
pub type FigureRun = (u32, u32, u32, u32, u32);
/// A batch's vertex count when it draws its whole mesh.
pub const WHOLE: u32 = u32::MAX;

/// A batch's mesh id word, its look's atlas id and its part after it (`writeFigures` in framePacket.ts).
fn figure_run(s: &mut Words<'_>, word: u32) -> Result<(u32, u32, u32, u32)> {
    let mesh = word & 0x3fff_ffff;
    let skin = if word & 0x8000_0000 != 0 { s.take()? } else { 0 };
    let (first, verts) = if word & 0x4000_0000 != 0 { (s.take()?, s.take()?) } else { (0, WHOLE) };
    Ok((mesh, skin, first, verts))
}

/// A video member's figures (`writeMemberFigures` in framePacket.ts): as `Packet`'s `figures`,
/// `instances`, the glyphs and `cubes`, built from that member's camera.
#[derive(Clone, Default)]
pub struct MemberFigures {
    pub id: u64,
    pub figures: Vec<FigureRun>,
    pub instances: Vec<f32>,
    pub glyphs: Option<Glyphs>,
    pub cubes: Vec<f32>,
}

/// `SECTION_WORLD_HEAT` (`writeWorldHeat` in framePacket.ts): this frame's surface or volume heat,
/// or (`release`) the grid let go.
#[derive(Clone, Default)]
pub struct WorldFrame {
    pub release: bool,
    pub volume: bool,
    pub channels: u32,
    /// `WORLD_RESET`, `WORLD_FLAG_STAMP`, `WORLD_PUBLISH`, `WORLD_UNIFORM_Y`, `WORLD_PROJECT_DOWN`,
    /// `WORLD_NO_LEVEL`, `WORLD_SPRITES` (drawn under it too), `WORLD_FLAG_RATE` (the rate map's sums).
    pub flags: u32,
    /// New when the grid's size or channels change: its buffers are made again.
    pub grid_id: u32,
    pub min_x: f32,
    pub min_z: f32,
    pub cell: f32,
    pub nx: u32,
    pub ny: u32,
    pub nz: u32,
    pub radius: f32,
    pub weight: f32,
    pub centre: f32,
    pub edge: f32,
    pub falloff: f32,
    /// How far the field has faded in over the sprites, 0..1.
    pub fade: f32,
    /// The layers' edges (`ny + 1`, world heights), when the viewport does not have this grid's yet.
    pub edges: Option<Vec<f32>>,
    /// The fold's weights when they changed: T, TY, the across weights then the up ones, and how many are across.
    pub fold: Option<WorldFold>,
    pub opacity: f32,
    pub band: Option<(f32, f32)>,
    /// The cut the rows of this build are taken by (cut/draw.ts `CUT_LANES`); none: every row.
    pub cut: Option<[f32; CUT_LANES as usize]>,
    /// The rows to add to the grid this frame.
    pub plan: Vec<PlanEntry>,
    /// The cloud from heat bricks (`heatBricks/`): its sums laid here from the core's octree, not rows.
    pub bricks: Option<WorldBricks>,
    /// Bars standing on the level (`render/worldBars.ts`) in place of the paint, with their look.
    pub bars: Option<WorldBars>,
}

/// The bars' look (`WorldHeatDraw.bars`): peaks or columns, the height (times the default), the peaks'
/// sharpness, and the ground height every bar stands at when the heat is laid on the ground.
#[derive(Clone, Copy, Default, Debug, PartialEq)]
pub struct WorldBars {
    /// Hexagonal columns (else square ones).
    pub hex: bool,
    pub height: f32,
    pub sharpness: f32,
    pub ground: Option<f32>,
    /// Height on a log scale of the heat; where on the colour scale the glow starts, and its strength.
    pub log: bool,
    pub glow_from: f32,
    pub glow: f32,
    /// The heat of a bar of one row: the log height's foot (worldBars.ts barHeightOf); 0 not known.
    pub one_row: f32,
    /// What the tallest bar is measured against (the action's wider side), world units; 0 the grid's wider side.
    pub span: f32,
    /// Bars the grid may have (`barsMaxFor`: the grid's side and the card's room); all of them listed.
    pub max: u32,
}

/// The bricks a cloud is laid from (`writeWorldHeat`): the octree's key, the set's version (a new one
/// replaces the sums), a row's weight, the placement (sx, sz, sv) and the bricks' ids.
#[derive(Clone, Default, Debug)]
pub struct WorldBricks {
    pub key: String,
    pub version: u32,
    pub scale: f32,
    pub place: [f32; 3],
    pub ids: Vec<u64>,
}

impl WorldFrame {
    pub fn has(&self, flag: u32) -> bool {
        self.flags & flag != 0
    }
}

#[derive(Clone, Default)]
pub struct WorldFold {
    pub t: u32,
    pub ty: u32,
    pub across: usize,
    pub taps: Vec<f32>,
}

/// `SECTION_POST`: the quality (0 low, 1 medium, 2 high) and the shared uniform block
/// (`packPostUniforms`, `POST_FLOATS`).
#[derive(Clone, Debug, PartialEq)]
pub struct PostFrame {
    pub quality: u32,
    pub block: Vec<f32>,
}

/// `SECTION_TRACKS`: the store's id, the place shader's uniform, the visibility bits when they
/// changed, the far-off glyphs' settings when the frame draws glyphs.
#[derive(Clone, Default)]
pub struct TracksFrame {
    pub id: u32,
    /// `TRACKS_UNIFORM_BYTES / 4` words.
    pub uniform: Vec<u32>,
    pub vis: Option<Vec<u32>>,
    /// Style, mode, ticks and the sides' colours for the glyphs' run (no instances: those are the GPU's).
    pub glyphs: Option<Glyphs>,
}

/// `SECTION_RANGES`: the page packs every uniform; the shell mesh comes once.
#[derive(Clone, Default)]
pub struct Ranges {
    pub count: u32,
    pub cone_start: u32,
    /// Vertices of the sphere and of the cone in the mesh.
    pub sphere: u32,
    pub cone: u32,
    pub mesh: Option<Vec<f32>>,
    /// `SHELL_UNIFORM_BYTES`.
    pub shell_uniform: Vec<f32>,
    /// `SHELL_FLOATS` each.
    pub instances: Vec<f32>,
    /// `GROUND_UNIFORM_BYTES`, when the ground is shaded.
    pub ground: Option<Vec<f32>>,
    /// The faces to take this frame: layer, its capture uniforms (16 floats).
    pub captures: Vec<(u32, Vec<f32>)>,
}

/// `SECTION_ABILITY_FX`: `FX_FLOATS` numbers an instance, the first `ground` of them on the ground.
#[derive(Clone, Default)]
pub struct AbilityFx {
    pub ground: u32,
    pub instances: Vec<f32>,
}

/// `SECTION_OVERLAYS`. The kept arrays (the zones' vertices, the spawn instances) come only when new.
#[derive(Clone, Default)]
pub struct Overlays {
    pub zones: Option<Zones>,
    pub spawns: Option<Spawns>,
    pub contours: Option<Contours>,
}

/// The capture zones' discs (`FrameParams.objectiveZones`, `zoneShaders.ts`).
#[derive(Clone, Default)]
pub struct Zones {
    /// On the ground in the scene as well (depth tested).
    pub ground: bool,
    pub xray: f32,
    /// The smallest radius drawn, device pixels.
    pub min_px: f32,
    pub count: u32,
    /// `ZONE_STATE_FLOATS` a zone, as many zones as there are.
    pub state: Vec<f32>,
    pub verts: Option<Vec<f32>>,
}

/// The layout's spawn points (`FrameParams.spawnMarks`, `spawnMarks.ts`).
#[derive(Clone, Default)]
pub struct Spawns {
    pub count: u32,
    pub lines: bool,
    pub dpr: f32,
    pub data: Option<Vec<f32>>,
}

/// Where the volumes cut the level (`FrameParams.volumeContours`, `volumeContours.ts`).
#[derive(Clone, Default)]
pub struct Contours {
    /// `VOLUME_BLOCK_FLOATS`.
    pub block: Vec<f32>,
    /// `MAX_GPU_VOLUMES` x rgba.
    pub colors: Vec<f32>,
    /// The inverse of the frame's view-projection.
    pub inv: Vec<f32>,
}

/// `SECTION_SCENE_STATIC`: the scene's triangles and lines that stay from frame to frame, with their
/// vertex counts; the lists come only when the version is new to the viewport.
#[derive(Clone, Default)]
pub struct SceneStatic {
    pub version: u32,
    pub tris: u32,
    pub lines: u32,
    pub data: Option<(Vec<f32>, Vec<f32>)>,
}

/// `SECTION_TOP`: seven floats a vertex throughout. The kept arrays come only when new.
#[derive(Clone, Default)]
pub struct Top {
    pub lines: Vec<f32>,
    pub static_version: u32,
    pub static_count: u32,
    pub static_data: Option<Vec<f32>>,
    pub tris_count: u32,
    pub tris_data: Option<Vec<f32>>,
    pub ground_count: u32,
    pub ground_data: Option<Vec<f32>>,
    /// The objectives drawn under the units, in the scene (`FrameParams.objectivesUnder`).
    pub under: bool,
    pub under_lines: Vec<f32>,
    /// The same lines as the last packet's: `under_lines` is empty, the viewport draws the ones it kept
    /// (with `under_runs`, in these colours: their vertex count and the runs, five floats each).
    pub under_keep: bool,
    pub under_runs: Option<(u32, Vec<f32>)>,
    /// The big kept arrays' points (`keptArrays.ts`): the viewport forgets all of them, the sets it
    /// lets go, the slices on their way. Taken in order, and taking them twice leaves them as once.
    pub points_clear: bool,
    pub points_drop: Vec<u64>,
    pub points: std::sync::Arc<Vec<PointPart>>,
    /// `tris` and `ground` as a kept set's points and colour runs, drawn once all the points are in.
    pub tris_keyed: Option<KeyedArray>,
    pub ground_keyed: Option<KeyedArray>,
}

/// A slice of a kept point set: its key, the set's vertex count, the first vertex, xyz a vertex.
#[derive(Clone, Debug, PartialEq)]
pub struct PointPart {
    pub key: u64,
    pub total: u32,
    pub first: u32,
    pub xyz: Vec<f32>,
}

/// A kept array by its points' key and its colours: runs of five floats (vertex count, rgba).
#[derive(Clone, Debug, PartialEq)]
pub struct KeyedArray {
    pub key: u64,
    pub runs: Vec<f32>,
}

/// The two key words as one.
pub fn key64(lo: u32, hi: u32) -> u64 {
    (hi as u64) << 32 | lo as u64
}

#[derive(Clone, Default)]
pub struct Glyphs {
    pub style: f32,
    pub mode: f32,
    pub ticks: f32,
    pub sides: Vec<f32>,
    pub instances: Vec<f32>,
}

impl Packet {
    /// One of the frame's numbers, by its `F_*` index.
    pub fn f(&self, at: usize) -> f32 {
        self.frame.as_ref().map_or(0.0, |f| f[at])
    }

    pub fn flag(&self, at: usize) -> bool {
        self.f(at) > 0.5
    }

    /// The level's side of the cut (cut/draw.ts), and the data's.
    /// The follow cut (`FrameParams.followCut`, followCut.ts): its far end and its radius there, then the ground that stays; a radius of 0, or a
    /// frame from before it, cuts nothing.
    pub fn follow_cut(&self) -> [f32; 8] {
        self.frame.as_ref().and_then(|f| f.get(F_FOLLOW_CUT..F_FOLLOW_CUT + 8)).and_then(|s| s.try_into().ok()).unwrap_or([0.0; 8])
    }

    /// The figures' follow cut (`FrameParams.figureCut`): who stands between the camera and the unit followed is
    /// left out of the figures; absolute, as the level's. A frame from before it cuts nothing.
    pub fn figure_cut(&self) -> [f32; 4] {
        self.frame.as_ref().and_then(|f| f.get(F_FIGURE_CUT..F_FIGURE_CUT + 4)).and_then(|s| s.try_into().ok()).unwrap_or([0.0; 4])
    }

    pub fn cut_level(&self) -> [f32; CUT_LANES as usize] {
        self.cut(F_CUT_LEVEL_ON, F_CUT_LEVEL)
    }

    pub fn cut_data(&self) -> [f32; CUT_LANES as usize] {
        self.cut(F_CUT_DATA_ON, F_CUT_DATA)
    }

    fn cut(&self, on: usize, at: usize) -> [f32; CUT_LANES as usize] {
        self.frame.as_ref().filter(|_| self.flag(on)).and_then(|f| f[at..at + CUT_LANES as usize].try_into().ok()).unwrap_or(NO_CUT)
    }
}

/// The lanes of nothing cut (`NO_CUT` of cut/draw.ts).
pub const NO_CUT: [f32; CUT_LANES as usize] = [-1e20, -1e20, -1e20, 0.0, 1e20, 1e20, 1e20, 0.0, 0.0, 0.0, 0.0, 0.0];

struct Words<'a> {
    w: &'a [u32],
    at: usize,
}

impl<'a> Words<'a> {
    fn take(&mut self) -> Result<u32> {
        ensure!(self.at < self.w.len(), "packet ends early");
        self.at += 1;
        Ok(self.w[self.at - 1])
    }

    fn slice(&mut self, n: usize) -> Result<&'a [u32]> {
        ensure!(self.at + n <= self.w.len(), "packet ends early");
        self.at += n;
        Ok(&self.w[self.at - n..self.at])
    }

    fn string(&mut self) -> Result<String> {
        let len = self.take()? as usize;
        let words = self.slice(len.div_ceil(4))?;
        let bytes: &[u8] = bytemuck::cast_slice(words);
        Ok(String::from_utf8_lossy(&bytes[..len]).into_owned())
    }
}

/// A plan as `writePlan` writes it: per entry its chunk, rows, blocks, then the block starts as runs or a list.
/// A big kept array's count and how it comes (`SECTION_TOP`): as before, whole, or by its points' key.
fn read_kept(s: &mut Words) -> Result<(u32, Option<Vec<f32>>, Option<KeyedArray>)> {
    let f = |w: &[u32]| w.iter().map(|x| f32::from_bits(*x)).collect::<Vec<f32>>();
    let count = s.take()?;
    Ok(match s.take()? {
        1 => (count, Some(f(s.slice(count as usize * 7)?)), None),
        2 => {
            let (lo, hi) = (s.take()?, s.take()?);
            let runs = s.take()? as usize;
            (count, None, Some(KeyedArray { key: key64(lo, hi), runs: f(s.slice(runs * 5)?) }))
        }
        _ => (count, None, None),
    })
}

fn read_plan(s: &mut Words) -> Result<Vec<PlanEntry>> {
    let n = s.take()?;
    let mut plan = Vec::new();
    for _ in 0..n {
        let chunk = s.take()?;
        let min_row = s.take()?;
        let max_row = s.take()?;
        let _blocks = s.take()?;
        let mode = s.take()?;
        let count = s.take()? as usize;
        let mut starts = Vec::new();
        if mode == 1 {
            for _ in 0..count {
                let first = s.take()?;
                let k = s.take()?;
                // A run lies within one chunk; more is a broken packet (the plan itself has no cap).
                ensure!(k <= CHUNK_ROWS / SAMPLE_BLOCK, "plan run of {k} blocks");
                starts.extend((0..k).map(|i| first + i * SAMPLE_BLOCK));
            }
        } else {
            starts.extend_from_slice(s.slice(count)?);
        }
        plan.push(PlanEntry { chunk, min_row, max_row, starts });
    }
    Ok(plan)
}

/// `SECTION_WORLD_HEAT`.
fn read_world(s: &mut Words) -> Result<WorldFrame> {
    let f = |w: u32| f32::from_bits(w);
    let kind = s.take()?;
    if kind == WORLD_RELEASE {
        return Ok(WorldFrame { release: true, ..Default::default() });
    }
    let mut w = WorldFrame { volume: kind == 1, channels: s.take()?, flags: s.take()?, grid_id: s.take()?, ..Default::default() };
    w.min_x = f(s.take()?);
    w.min_z = f(s.take()?);
    w.cell = f(s.take()?);
    w.nx = s.take()?;
    w.ny = s.take()?;
    w.nz = s.take()?;
    w.radius = f(s.take()?);
    w.weight = f(s.take()?);
    w.centre = f(s.take()?);
    w.edge = f(s.take()?);
    w.falloff = f(s.take()?);
    w.fade = f(s.take()?);
    let n = s.take()? as usize;
    if n > 0 {
        ensure!(n == w.ny as usize + 1, "world heat: {n} layer edges for {} layers", w.ny);
        w.edges = Some(s.slice(n)?.iter().map(|x| f(*x)).collect());
    }
    if s.take()? == 1 {
        let (t, ty) = (s.take()?, s.take()?);
        let n = s.take()? as usize;
        let mut taps: Vec<f32> = s.slice(n)?.iter().map(|x| f(*x)).collect();
        let m = s.take()? as usize;
        taps.extend(s.slice(m)?.iter().map(|x| f(*x)));
        w.fold = Some(WorldFold { t, ty, across: n, taps });
    }
    let v: Vec<f32> = s.slice(4 + CUT_LANES as usize)?.iter().map(|x| f(*x)).collect();
    w.opacity = v[0];
    w.band = (v[1] > 0.5).then_some((v[2], v[3]));
    w.cut = v[4..].try_into().ok();
    w.plan = read_plan(s)?;
    if s.at < s.w.len() && s.take()? == 1 {
        let key = s.string()?;
        let version = s.take()?;
        let scale = f(s.take()?);
        let place = [f(s.take()?), f(s.take()?), f(s.take()?)];
        let n = s.take()? as usize;
        let ids = s.slice(n * 2)?.chunks_exact(2).map(|p| p[0] as u64 | (p[1] as u64) << 32).collect();
        w.bricks = Some(WorldBricks { key, version, scale, place, ids });
    }
    if kind == 2 {
        let v: Vec<f32> = s.slice(5)?.iter().map(|x| f(*x)).collect();
        let mut bars = WorldBars { hex: v[0] > 0.5, height: v[1], sharpness: v[2], ground: (v[3] > 0.5).then_some(v[4]), log: false, glow_from: 0.9, glow: 1.0, one_row: 0.0, span: 0.0, max: crate::generated::BARS_MAX };
        if s.at + 3 <= s.w.len() {
            let g: Vec<f32> = s.slice(3)?.iter().map(|x| f(*x)).collect();
            (bars.log, bars.glow_from, bars.glow) = (g[0] > 0.5, g[1], g[2]);
        }
        if s.at < s.w.len() {
            bars.one_row = f(s.take()?);
        }
        if s.at < s.w.len() {
            bars.span = f(s.take()?);
        }
        if s.at < s.w.len() {
            bars.max = (f(s.take()?) as u32).max(1);
        }
        w.bars = Some(bars);
    }
    Ok(w)
}

/// Whether these bytes begin as a frame packet. A request can reach the app without its body (`AGAIN`).
pub fn is_packet(bytes: &[u8]) -> bool {
    bytes.len() % 4 == 0 && bytes.len() >= 16 && bytes[..4] == PACKET_MAGIC.to_le_bytes()
}

/// The answer to a frame whose packet did not come with it: the page then sends everything the viewport is to
/// hold with its next one (`src/render/native/packetLoss.ts`). Such packets carry what goes over only once
/// (the marks of a match, the trails' new points): dropped in silence they were missing for good.
pub const AGAIN: &str = r#"{"again":true}"#;

pub fn decode(bytes: &[u8]) -> Result<Packet> {
    ensure!(bytes.len() % 4 == 0 && bytes.len() >= 16, "not a frame packet");
    let words: Vec<u32> = bytes.chunks_exact(4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
    ensure!(words[0] == PACKET_MAGIC, "not a frame packet");
    ensure!(words[1] == PACKET_VERSION, "frame packet version {} (this viewport reads {})", words[1], PACKET_VERSION);
    let mut p = Packet { seq: words[2], ..Default::default() };
    let sections = words[3];
    let mut r = Words { w: &words, at: 4 };
    for _ in 0..sections {
        let tag = r.take()?;
        let len = r.take()? as usize;
        let body = r.slice(len)?;
        let mut s = Words { w: body, at: 0 };
        match tag {
            SECTION_FRAME => {
                ensure!(len >= FRAME_WORDS, "frame section of {len} words");
                p.frame = Some(body[..FRAME_WORDS].iter().map(|w| f32::from_bits(*w)).collect());
            }
            SECTION_PLAN => p.plan = read_plan(&mut s)?,
            SECTION_SHOW => p.show = Some(s.take()?),
            SECTION_COLOR_LUT => p.color_lut = Some(bytemuck::cast_slice::<u32, u8>(body).to_vec()),
            SECTION_CURVE_LUT => p.curve_lut = Some(body.iter().map(|w| f32::from_bits(*w)).collect()),
            SECTION_SIGNS => p.signs = Some(body.iter().map(|w| f32::from_bits(*w)).collect()),
            SECTION_VOLUMES => p.volumes = Some(body.iter().map(|w| f32::from_bits(*w)).collect()),
            SECTION_VALUES => {
                let split = s.string()?;
                let weight = s.string()?;
                p.values = Some((split, weight));
            }
            SECTION_FILTERS => {
                let generation = s.take()?;
                let n = s.take()?;
                let mut filters = Vec::new();
                for _ in 0..n {
                    let column = s.string()?;
                    let key = s.string()?;
                    filters.push(Filter { column, key });
                }
                let len = s.take()? as usize;
                let table = s.slice(len)?.to_vec();
                p.filters = Some(FilterSet { generation, filters, table });
            }
            SECTION_FIGURES => {
                let n = s.take()?;
                for _ in 0..n {
                    // The top bit: an atlas id follows (`LOOK_SKIN` in framePacket.ts).
                    let word = s.take()?;
                    let (mesh, skin, first, verts) = figure_run(&mut s, word)?;
                    let count = s.take()?;
                    let words = s.slice(count as usize * INSTANCE_STRIDE as usize)?;
                    p.figures.push((mesh, count, skin, first, verts));
                    p.instances.extend(words.iter().map(|w| f32::from_bits(*w)));
                }
            }
            SECTION_GEOMETRY => {
                // Each list as `read_list` reads it.
                for out in [&mut p.tris, &mut p.trails, &mut p.overlay] {
                    *out = read_list(&mut s)?;
                }
            }
            SECTION_SCENE_STATIC => {
                let (version, tris, lines) = (s.take()?, s.take()?, s.take()?);
                let data = if s.take()? != 0 { Some((read_list(&mut s)?, read_list(&mut s)?)) } else { None };
                p.scene_static = Some(SceneStatic { version, tris, lines, data });
            }
            SECTION_MEMBER_TRIS => {
                let n = s.take()? as usize;
                if n > 64 {
                    bail!("member triangles: {n} members");
                }
                let mut list = Vec::with_capacity(n);
                for _ in 0..n {
                    let (lo, hi) = (s.take()?, s.take()?);
                    list.push((key64(lo, hi), read_list(&mut s)?));
                }
                p.member_tris = std::sync::Arc::new(list);
            }
            SECTION_SYMBOLS => {
                let f = |w: &[u32]| w.iter().map(|x| f32::from_bits(*x)).collect::<Vec<f32>>();
                let head = f(s.slice(3)?);
                let sides = f(s.slice(64)?);
                let n = s.take()? as usize;
                let instances = f(s.slice(n * INSTANCE_STRIDE as usize)?);
                p.glyphs = Some(Glyphs { style: head[0], mode: head[1], ticks: head[2], sides, instances });
            }
            SECTION_TOP => {
                let f = |w: &[u32]| w.iter().map(|x| f32::from_bits(*x)).collect::<Vec<f32>>();
                let mut t = Top::default();
                let n = s.take()? as usize;
                t.lines = f(s.slice(n * 7)?);
                t.static_version = s.take()?;
                t.static_count = s.take()?;
                if s.take()? == 1 {
                    t.static_data = Some(f(s.slice(t.static_count as usize * 7)?));
                }
                // The kept points (`keptArrays.ts`): forget all, the sets let go, the slices on their way.
                t.points_clear = s.take()? == 1;
                let drops = s.take()? as usize;
                for _ in 0..drops {
                    let (lo, hi) = (s.take()?, s.take()?);
                    t.points_drop.push(key64(lo, hi));
                }
                let parts = s.take()? as usize;
                let mut list = Vec::with_capacity(parts);
                for _ in 0..parts {
                    let (lo, hi) = (s.take()?, s.take()?);
                    let total = s.take()?;
                    let first = s.take()?;
                    let n = s.take()? as usize;
                    list.push(PointPart { key: key64(lo, hi), total, first, xyz: f(s.slice(n * 3)?) });
                }
                t.points = std::sync::Arc::new(list);
                (t.tris_count, t.tris_data, t.tris_keyed) = read_kept(&mut s)?;
                (t.ground_count, t.ground_data, t.ground_keyed) = read_kept(&mut s)?;
                let under = s.take()?;
                t.under = under >= 1;
                t.under_keep = under >= 2;
                let n = s.take()? as usize;
                if under == 3 {
                    let runs = s.take()? as usize;
                    t.under_runs = Some((n as u32, f(s.slice(runs * 5)?)));
                } else {
                    t.under_lines = f(s.slice(n * 7)?);
                }
                p.top = Some(t);
            }
            SECTION_OVERLAYS => {
                let f = |w: &[u32]| w.iter().map(|x| f32::from_bits(*x)).collect::<Vec<f32>>();
                let mut o = Overlays::default();
                if s.take()? == 1 {
                    let ground = s.take()? == 1;
                    let head = f(s.slice(2)?);
                    let count = s.take()?;
                    let zones = s.take()? as usize;
                    let state = f(s.slice(zones * ZONE_STATE_FLOATS as usize)?);
                    let verts = if s.take()? == 1 { Some(f(s.slice(count as usize * ZONE_VERTEX_FLOATS as usize)?)) } else { None };
                    o.zones = Some(Zones { ground, xray: head[0], min_px: head[1], count, state, verts });
                }
                let count = s.take()?;
                if count > 0 {
                    let lines = s.take()? == 1;
                    let dpr = f32::from_bits(s.take()?);
                    let data = if s.take()? == 1 { Some(f(s.slice(count as usize * SPAWN_INSTANCE_FLOATS as usize)?)) } else { None };
                    o.spawns = Some(Spawns { count, lines, dpr, data });
                }
                if s.take()? == 1 {
                    let (n, points) = (s.take()? as usize, s.take()? as usize);
                    let most = MAX_GPU_VOLUMES as usize;
                    let (info, poly) = (4 + most * 12, 4 + most * 16);
                    let mut block = vec![0f32; VOLUME_BLOCK_FLOATS as usize];
                    if n > most || poly + points * 2 > block.len() {
                        bail!("{n} volumes with {points} outline points");
                    }
                    block[..4 + n * 12].copy_from_slice(&f(s.slice(4 + n * 12)?));
                    block[info..info + n * 4].copy_from_slice(&f(s.slice(n * 4)?));
                    block[poly..poly + points * 2].copy_from_slice(&f(s.slice(points * 2)?));
                    let mut colors = f(s.slice(n * 4)?);
                    colors.resize(most * 4, 0.0);
                    let inv = f(s.slice(16)?);
                    o.contours = Some(Contours { block, colors, inv });
                }
                p.overlays = Some(o);
            }
            SECTION_RANGES => {
                let f = |w: &[u32]| w.iter().map(|x| f32::from_bits(*x)).collect::<Vec<f32>>();
                let mut r = Ranges { count: s.take()?, cone_start: s.take()?, sphere: s.take()?, cone: s.take()?, ..Default::default() };
                if s.take()? == 1 {
                    let n = s.take()? as usize;
                    r.mesh = Some(f(s.slice(n)?));
                }
                r.shell_uniform = f(s.slice(SHELL_UNIFORM_BYTES as usize / 4)?);
                r.instances = f(s.slice(r.count as usize * SHELL_FLOATS as usize)?);
                if s.take()? == 1 {
                    r.ground = Some(f(s.slice(GROUND_UNIFORM_BYTES as usize / 4)?));
                }
                let n = s.take()?;
                for _ in 0..n {
                    let layer = s.take()?;
                    r.captures.push((layer, f(s.slice(16)?)));
                }
                p.ranges = Some(r);
            }
            SECTION_TRACKS => {
                let id = s.take()?;
                let uniform = s.slice(TRACKS_UNIFORM_BYTES as usize / 4)?.to_vec();
                let n = s.take()? as usize;
                let vis = (n > 0).then(|| s.slice(n).map(|v| v.to_vec())).transpose()?;
                let glyphs = if s.take()? != 0 {
                    let head = s.slice(3)?;
                    let f = |w: u32| f32::from_bits(w);
                    let (style, mode, ticks) = (f(head[0]), f(head[1]), f(head[2]));
                    let sides = s.slice(64)?.iter().map(|w| f(*w)).collect();
                    Some(Glyphs { style, mode, ticks, sides, instances: Vec::new() })
                } else {
                    None
                };
                p.tracks = Some(TracksFrame { id, uniform, vis, glyphs });
            }
            SECTION_HEAT_TILES => {
                let f = |w: &[u32]| w.iter().map(|x| f32::from_bits(*x)).collect::<Vec<f32>>();
                let key = s.string()?;
                let mut uniform = [0f32; TILES_NUMBERS];
                uniform.copy_from_slice(&f(s.slice(TILES_NUMBERS)?));
                let curve = if s.take()? == 1 { Some(f(s.slice(CURVE_LUT_SIZE as usize)?)) } else { None };
                let components = s.take()?;
                let wkey = s.take()?;
                let n = s.take()? as usize;
                let weights = f(s.slice(n)?);
                let n = s.take()? as usize;
                let mut tiles = Vec::with_capacity(n);
                for _ in 0..n {
                    let (l, x, y) = (s.take()?, s.take()?, s.take()?);
                    let mut inst = [0f32; TILE_INST_FLOATS as usize];
                    inst.copy_from_slice(&f(s.slice(TILE_INST_FLOATS as usize)?));
                    tiles.push((heat3d_core::tiles::tile_id(l, x, y), inst));
                }
                p.heat_tiles = Some(crate::heattiles::TilesFrame { key, uniform, curve, components, wkey, weights, tiles });
            }
            SECTION_CUBES => {
                let n = s.take()? as usize;
                p.cubes = s.slice(n * 8)?.iter().map(|w| f32::from_bits(*w)).collect();
            }
            SECTION_SAMPLES => p.sample_blocks = Some(crate::samples::read(body)?),
            SECTION_TERRAIN => {
                let count = s.take()?;
                let colours = s.take()? == 1;
                let nodes = s.slice(count as usize * TERRAIN_INSTANCE_FLOATS as usize)?.iter().map(|w| f32::from_bits(*w)).collect();
                let n = s.take()? as usize;
                let cells = s.slice(n)?.to_vec();
                p.terrain = Some(crate::terrain::TerrainFrame { nodes, count, colours, cells });
            }
            SECTION_PEOPLE => {
                let n = s.take()? as usize;
                p.people = s.slice(n.saturating_mul(PERSON_STRIDE as usize))?.iter().map(|w| f32::from_bits(*w)).collect();
            }
            SECTION_ABILITY_FX => {
                let (ground, air) = (s.take()?, s.take()?);
                let n = (ground as usize).saturating_add(air as usize).saturating_mul(FX_FLOATS as usize);
                p.ability_fx = AbilityFx { ground, instances: s.slice(n)?.iter().map(|w| f32::from_bits(*w)).collect() };
            }
            SECTION_GLOBE => p.globe = Some(crate::globe::GlobeFrame::read(body)?),
            SECTION_PLANTS => p.plants = crate::plants::PlantsFrame::read(body),
            SECTION_POST => {
                let f = |w: u32| f32::from_bits(w);
                p.post = Some(if f(s.take()?) > 0.5 {
                    let quality = f(s.take()?) as u32;
                    let block = s.slice(POST_FLOATS as usize)?.iter().map(|w| f32::from_bits(*w)).collect();
                    Some(PostFrame { quality, block })
                } else {
                    None
                });
            }
            SECTION_WORLD_HEAT => p.world = Some(read_world(&mut s)?),
            SECTION_LABELS => p.labels = Some(std::sync::Arc::new(crate::labels::read(body)?)),
            SECTION_TRAILS => p.kept_trails = Some(crate::trailkeep::read(body)?),
            SECTION_MEMBER_FIGURES => {
                let f = |w: &[u32]| w.iter().map(|x| f32::from_bits(*x)).collect::<Vec<f32>>();
                let n = s.take()? as usize;
                if n > 64 {
                    bail!("member figures: {n} members");
                }
                let mut list = Vec::with_capacity(n);
                for _ in 0..n {
                    let (lo, hi) = (s.take()?, s.take()?);
                    let mut m = MemberFigures { id: key64(lo, hi), ..Default::default() };
                    let batches = s.take()?;
                    for _ in 0..batches {
                        let word = s.take()?;
                        let (mesh, skin, first, verts) = figure_run(&mut s, word)?;
                        let count = s.take()?;
                        let words = s.slice(count as usize * INSTANCE_STRIDE as usize)?;
                        m.figures.push((mesh, count, skin, first, verts));
                        m.instances.extend(words.iter().map(|w| f32::from_bits(*w)));
                    }
                    if s.take()? == 1 {
                        let head = f(s.slice(3)?);
                        let sides = f(s.slice(64)?);
                        let c = s.take()? as usize;
                        let instances = f(s.slice(c * INSTANCE_STRIDE as usize)?);
                        m.glyphs = Some(Glyphs { style: head[0], mode: head[1], ticks: head[2], sides, instances });
                    }
                    let c = s.take()? as usize;
                    m.cubes = f(s.slice(c * 8)?);
                    list.push(m);
                }
                p.members = std::sync::Arc::new(list);
            }
            _ => bail!("unknown section {tag}"),
        }
    }
    Ok(p)
}

/// One list of `SECTION_GEOMETRY` (and of `SECTION_MEMBER_TRIS`): its vertex count, then (when any) 0
/// and seven floats a vertex, or 1, the points (three floats a vertex) and their colours as runs
/// (vertex count, rgba), or 2, the colours' top value, the points and a colour a vertex, a byte each
/// of r, g, b, a (0-255 for 0 to the top value). Seven floats a vertex out.
fn read_list(s: &mut Words<'_>) -> Result<Vec<f32>> {
    let f = |w: &[u32]| w.iter().map(|x| f32::from_bits(*x)).collect::<Vec<f32>>();
    let n = s.take()? as usize;
    Ok(match if n == 0 { 0 } else { s.take()? } {
        0 => f(s.slice(n * 7)?),
        1 => {
            let xyz = f(s.slice(n * 3)?);
            let runs = s.take()? as usize;
            let runs = f(s.slice(runs * 5)?);
            match crate::figures::build_keyed(n as u32, n as u32, &xyz, &runs) {
                Some(v) => v,
                None => bail!("geometry: colour runs that do not cover its {n} points"),
            }
        }
        2 => {
            let top = f32::from_bits(s.take()?);
            let xyz = s.slice(n * 3)?;
            let rgba = s.slice(n)?;
            let mut v = Vec::with_capacity(n * 7);
            for (p, c) in xyz.chunks_exact(3).zip(rgba) {
                v.extend(p.iter().map(|x| f32::from_bits(*x)));
                v.extend((0..4).map(|i| ((c >> (8 * i)) & 255) as f32 * top / 255.0));
            }
            v
        }
        m => bail!("geometry: list kind {m}"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Capacity benchmark 2026-12-13: a frame's plan was cut at 65,536 blocks (268M rows), so a moving frame drew
    /// half the rows at 400 million. A plan of any size is read whole; a run longer than a chunk is a broken packet.
    #[test]
    fn plan_reads_more_blocks_than_the_web_table() {
        let per = CHUNK_ROWS / SAMPLE_BLOCK;
        let entries = 100u32;
        let mut w = vec![entries];
        for c in 0..entries {
            // chunk, min row, max row, blocks, runs (mode 1), one run: first block start, count.
            w.extend([c, 0, CHUNK_ROWS, per, 1, 1, 0, per]);
        }
        let plan = read_plan(&mut Words { w: &w, at: 0 }).unwrap();
        let blocks: usize = plan.iter().map(|e| e.starts.len()).sum();
        assert_eq!(blocks, (entries * per) as usize);
        assert!(blocks > MAX_PLAN_BLOCKS as usize);
        assert_eq!(plan[99].starts[per as usize - 1], (per - 1) * SAMPLE_BLOCK);
        let bad = [1u32, 0, 0, CHUNK_ROWS, per + 1, 1, 1, 0, per + 1];
        assert!(read_plan(&mut Words { w: &bad, at: 0 }).is_err());
    }

    /// A ship's turrets each with its own yaw: a batch of one part of its mesh (`MESH_PART` in framePacket.ts) reads
    /// its first vertex and vertex count after the look's atlas id; a plain batch draws its whole mesh.
    #[test]
    fn figure_runs_with_mesh_parts() {
        let b = |x: f32| x.to_bits();
        let mut body = vec![3u32];
        body.extend([4, 1]);
        body.extend((0..16).map(|i| b(i as f32)));
        body.extend([0x4000_0000 | 4, 30, 12, 1]);
        body.extend((0..16).map(|i| b(i as f32)));
        body.extend([0xc000_0000 | 4, 9, 42, 6, 2]);
        body.extend((0..32).map(|i| b(i as f32)));
        let mut w = vec![PACKET_MAGIC, PACKET_VERSION, 1, 1, SECTION_FIGURES, body.len() as u32];
        w.extend_from_slice(&body);
        let bytes: Vec<u8> = w.iter().flat_map(|x| x.to_le_bytes()).collect();
        let p = decode(&bytes).unwrap();
        assert_eq!(p.figures, vec![(4, 1, 0, 0, WHOLE), (4, 1, 0, 30, 12), (4, 2, 9, 42, 6)]);
        assert_eq!(p.instances.len(), 64);
        assert_eq!(crate::figures::part_range(100, 30, 12), 30..42);
        assert_eq!(crate::figures::part_range(100, 0, WHOLE), 0..100);
        assert_eq!(crate::figures::part_range(40, 30, 12), 30..40);
    }

    /// FB12-S1/S2: each video member's figures, built from its own camera, read apart from the host's.
    #[test]
    fn member_figures_section() {
        let b = |v: f32| v.to_bits();
        // One member (id 1 << 32 | 7): one batch of mesh 5 in atlas 9, one instance; one glyph; one cube.
        let mut body = vec![1u32, 7, 1, 1, 0x8000_0000 | 5, 9, 1];
        body.extend((0..16).map(|i| b(i as f32)));
        body.extend([1, b(2.0), b(1.0), b(0.0)]);
        body.extend((0..64).map(|_| b(0.5)));
        body.push(1);
        body.extend((0..16).map(|i| b(100.0 + i as f32)));
        body.push(1);
        body.extend((0..8).map(|i| b(-(i as f32))));
        let mut w = vec![PACKET_MAGIC, PACKET_VERSION, 1, 1, SECTION_MEMBER_FIGURES, body.len() as u32];
        w.extend_from_slice(&body);
        let bytes: Vec<u8> = w.iter().flat_map(|x| x.to_le_bytes()).collect();
        let p = decode(&bytes).unwrap();
        assert!(p.figures.is_empty() && p.instances.is_empty(), "the host's own figures are not touched");
        assert_eq!(p.members.len(), 1);
        let m = &p.members[0];
        assert_eq!(m.id, (1u64 << 32) | 7);
        assert_eq!(m.figures, vec![(5, 1, 9, 0, WHOLE)]);
        assert_eq!(m.instances.len(), 16);
        assert_eq!(m.instances[15], 15.0);
        let g = m.glyphs.as_ref().unwrap();
        assert_eq!((g.style, g.mode, g.ticks, g.sides.len()), (2.0, 1.0, 0.0, 64));
        assert_eq!(g.instances[0], 100.0);
        assert_eq!(m.cubes.len(), 8);
        // Too many members is refused, not read.
        let mut bad = vec![PACKET_MAGIC, PACKET_VERSION, 1, 1, SECTION_MEMBER_FIGURES, 1, 65];
        bad[5] = 1;
        let bytes: Vec<u8> = bad.iter().flat_map(|x| x.to_le_bytes()).collect();
        assert!(decode(&bytes).is_err());
    }

    /// The people walls hide: every one the page sends, and a count past the section's end refused.
    #[test]
    fn people_section() {
        let n = 3000u32;
        let mut body = vec![n];
        body.extend((0..n * PERSON_STRIDE).map(|i| (i as f32).to_bits()));
        let packet = |body: &[u32]| {
            let mut w = vec![PACKET_MAGIC, PACKET_VERSION, 1, 1, SECTION_PEOPLE, body.len() as u32];
            w.extend_from_slice(body);
            w.iter().flat_map(|x| x.to_le_bytes()).collect::<Vec<u8>>()
        };
        let p = decode(&packet(&body)).unwrap();
        assert_eq!(p.people.len(), (n * PERSON_STRIDE) as usize);
        assert_eq!(*p.people.last().unwrap(), (n * PERSON_STRIDE - 1) as f32);
        body[0] = u32::MAX;
        assert!(decode(&packet(&body)).is_err());
    }

    /// The heroes' abilities: the two counts, then the instances; one that ends early is refused.
    #[test]
    fn ability_fx_section() {
        let mut body = vec![2u32, 1];
        body.extend((0..3 * FX_FLOATS).map(|i| (i as f32).to_bits()));
        let packet = |body: &[u32]| {
            let mut w = vec![PACKET_MAGIC, PACKET_VERSION, 1, 1, SECTION_ABILITY_FX, body.len() as u32];
            w.extend_from_slice(body);
            w.iter().flat_map(|x| x.to_le_bytes()).collect::<Vec<u8>>()
        };
        let p = decode(&packet(&body)).unwrap();
        assert_eq!((p.ability_fx.ground, p.ability_fx.instances.len() as u32), (2, 3 * FX_FLOATS));
        assert_eq!(p.ability_fx.instances[FX_FLOATS as usize], FX_FLOATS as f32);
        body[1] = u32::MAX;
        assert!(decode(&packet(&body)).is_err());
    }

    /// 2026-12-20: each video member's scene triangles (its fires and hit marks from its own camera), read
    /// apart from the host's: the host's `tris` untouched.
    #[test]
    fn member_tris_section() {
        let b = |v: f32| v.to_bits();
        // Two members: id 3 with one plain vertex (list kind 0), id 1 << 32 with none.
        let mut body = vec![2u32, 3, 0, 1, 0];
        body.extend((0..7).map(|i| b(i as f32 + 0.5)));
        body.extend([0, 1, 0]);
        let mut w = vec![PACKET_MAGIC, PACKET_VERSION, 1, 1, SECTION_MEMBER_TRIS, body.len() as u32];
        w.extend_from_slice(&body);
        let bytes: Vec<u8> = w.iter().flat_map(|x| x.to_le_bytes()).collect();
        let p = decode(&bytes).unwrap();
        assert!(p.tris.is_empty(), "the host's own triangles are not touched");
        assert_eq!(p.member_tris.len(), 2);
        assert_eq!(p.member_tris[0].0, 3);
        assert_eq!(p.member_tris[0].1, (0..7).map(|i| i as f32 + 0.5).collect::<Vec<f32>>());
        assert_eq!(p.member_tris[1], (1u64 << 32, Vec::new()));
        let bad = [PACKET_MAGIC, PACKET_VERSION, 1, 1, SECTION_MEMBER_TRIS, 1, 65];
        let bytes: Vec<u8> = bad.iter().flat_map(|x| x.to_le_bytes()).collect();
        assert!(decode(&bytes).is_err());
    }

    #[test]
    fn top_section_keeps_the_objectives_lines() {
        let top = |under: u32, lines: &[f32]| {
            // No lines over the picture, no static, no triangles, no ground; then the objectives under the units.
            // No kept points (forget none, drop none, no slices).
            let mut body = vec![0u32, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, under, (lines.len() / 7) as u32];
            body.extend(lines.iter().map(|v| v.to_bits()));
            let mut w = vec![PACKET_MAGIC, PACKET_VERSION, 1, 1, SECTION_TOP, body.len() as u32];
            w.extend_from_slice(&body);
            let bytes: Vec<u8> = w.iter().flat_map(|x| x.to_le_bytes()).collect();
            decode(&bytes).unwrap().top.unwrap()
        };
        let sent = top(1, &[1.0; 14]);
        assert!(sent.under && !sent.under_keep && sent.under_lines.len() == 14);
        let kept = top(2, &[]);
        assert!(kept.under && kept.under_keep && kept.under_lines.is_empty());
        assert!(!top(0, &[]).under);
    }

    #[test]
    fn top_section_keyed_arrays() {
        let b = |v: f32| v.to_bits();
        // No lines, no static; forget all, drop one set, one slice of two vertices of a set of three.
        let mut body = vec![0u32, 0, 0, 0, 1, 1, 7, 0, 1, 5, 9, 3, 0, 2];
        body.extend([1.0f32, 2.0, 3.0, 4.0, 5.0, 6.0].map(b));
        // The triangles by key (lo 5, hi 9) in one run; the ground as before; the lines under in other colours.
        body.extend([3, 2, 5, 9, 1, b(3.0), b(0.1), b(0.2), b(0.3), b(1.0), 6, 0, 3, 2, 1, b(2.0), b(1.0), b(1.0), b(1.0), b(0.5)]);
        let mut w = vec![PACKET_MAGIC, PACKET_VERSION, 1, 1, SECTION_TOP, body.len() as u32];
        w.extend_from_slice(&body);
        let bytes: Vec<u8> = w.iter().flat_map(|x| x.to_le_bytes()).collect();
        let t = decode(&bytes).unwrap().top.unwrap();
        assert!(t.points_clear);
        assert_eq!(t.points_drop, vec![key64(7, 0)]);
        assert_eq!(*t.points, vec![PointPart { key: key64(5, 9), total: 3, first: 0, xyz: vec![1.0, 2.0, 3.0, 4.0, 5.0, 6.0] }]);
        assert_eq!(t.tris_count, 3);
        assert_eq!(t.tris_keyed, Some(KeyedArray { key: key64(5, 9), runs: vec![3.0, 0.1, 0.2, 0.3, 1.0] }));
        assert!(t.tris_data.is_none() && t.ground_data.is_none() && t.ground_keyed.is_none() && t.ground_count == 6);
        assert!(t.under && t.under_keep && t.under_lines.is_empty());
        assert_eq!(t.under_runs, Some((2, vec![2.0, 1.0, 1.0, 1.0, 0.5])));
    }

    #[test]
    fn geometry_section_as_it_is_in_colour_runs_or_byte_colours() {
        let b = |v: f32| v.to_bits();
        let geo = |body: Vec<u32>| {
            let mut w = vec![PACKET_MAGIC, PACKET_VERSION, 1, 1, SECTION_GEOMETRY, body.len() as u32];
            w.extend_from_slice(&body);
            let bytes: Vec<u8> = w.iter().flat_map(|x| x.to_le_bytes()).collect();
            decode(&bytes).map(|p| (p.tris, p.trails, p.overlay))
        };
        // Triangles: three points in two colour runs; one trail vertex as it is; no overlay.
        let mut body = vec![3u32, 1];
        body.extend([1.0f32, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0].map(b));
        body.extend([2, b(2.0), b(0.1), b(0.2), b(0.3), b(1.0), b(1.0), b(0.5), b(0.5), b(0.5), b(0.25)]);
        body.extend([1, 0]);
        body.extend([1.0f32, 1.0, 1.0, 0.0, 0.0, 0.0, 1.0].map(b));
        body.push(0);
        let (tris, trails, overlay) = geo(body).unwrap();
        assert_eq!(tris, vec![1.0, 2.0, 3.0, 0.1, 0.2, 0.3, 1.0, 4.0, 5.0, 6.0, 0.1, 0.2, 0.3, 1.0, 7.0, 8.0, 9.0, 0.5, 0.5, 0.5, 0.25]);
        assert_eq!(trails, vec![1.0, 1.0, 1.0, 0.0, 0.0, 0.0, 1.0]);
        assert!(overlay.is_empty());
        // Runs that leave a point out, and a kind the app does not know, are refused.
        let mut short = vec![2u32, 1, b(0.0), b(0.0), b(0.0), b(1.0), b(1.0), b(1.0), 1, b(1.0), b(1.0), b(1.0), b(1.0), b(1.0)];
        short.extend([0, 0]);
        assert!(geo(short).is_err());
        assert!(geo(vec![1, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0]).is_err());
        // Points with a byte colour each: r, g, b, a from the low byte up, 255 for the top value (1 here).
        let mut body = vec![2u32, 2, b(1.0)];
        body.extend([1.0f32, 2.0, 3.0, 4.0, 5.0, 6.0].map(b));
        body.extend([u32::from_le_bytes([255, 0, 51, 255]), u32::from_le_bytes([0, 102, 255, 0])]);
        body.extend([0, 0]);
        let (tris, _, _) = geo(body).unwrap();
        assert_eq!(tris, vec![1.0, 2.0, 3.0, 1.0, 0.0, 0.2, 1.0, 4.0, 5.0, 6.0, 0.0, 0.4, 1.0, 0.0]);
    }

    #[test]
    fn scene_static_section_comes_whole_once_then_by_its_version() {
        let b = |v: f32| v.to_bits();
        let kept = |body: Vec<u32>| {
            let mut w = vec![PACKET_MAGIC, PACKET_VERSION, 1, 1, SECTION_SCENE_STATIC, body.len() as u32];
            w.extend_from_slice(&body);
            let bytes: Vec<u8> = w.iter().flat_map(|x| x.to_le_bytes()).collect();
            decode(&bytes).map(|p| p.scene_static.expect("the section"))
        };
        let v = [1.0f32, 2.0, 3.0, 0.5, 0.5, 0.5, 1.0].map(b);
        // One vertex of triangles, none of lines.
        let mut body = vec![9u32, 1, 0, 1, 1, 0];
        body.extend(v);
        body.push(0);
        let k = kept(body).unwrap();
        assert_eq!((k.version, k.tris, k.lines), (9, 1, 0));
        assert_eq!(k.data.unwrap(), (vec![1.0, 2.0, 3.0, 0.5, 0.5, 0.5, 1.0], vec![]));
        let k = kept(vec![9, 1, 0, 0]).unwrap();
        assert!(k.version == 9 && k.data.is_none());
        assert!(kept(vec![9, 1, 0, 1, 1, 0]).is_err(), "a list cut short is refused");
    }

    #[test]
    fn heat_tiles_section() {
        // Key "ab", 16 numbers, the cut's 12, no curve, one component, two channels' weights, one tile.
        let mut body = vec![2u32, u32::from_le_bytes([b'a', b'b', 0, 0])];
        body.extend((0..TILES_NUMBERS).map(|i| (i as f32).to_bits()));
        body.extend([0, 1, 7, 2, 1f32.to_bits(), (-1f32).to_bits(), 1, 3, 5, 6]);
        body.extend((0..TILE_INST_FLOATS).map(|i| (i as f32 * 0.5).to_bits()));
        let mut w = vec![PACKET_MAGIC, PACKET_VERSION, 1, 1, SECTION_HEAT_TILES, body.len() as u32];
        w.extend_from_slice(&body);
        let bytes: Vec<u8> = w.iter().flat_map(|x| x.to_le_bytes()).collect();
        let t = decode(&bytes).unwrap().heat_tiles.unwrap();
        assert_eq!((t.key.as_str(), t.uniform[15], t.curve.is_none(), t.components, t.wkey), ("ab", 15.0, true, 1, 7));
        assert_eq!(t.weights, vec![1.0, -1.0]);
        assert_eq!(t.tiles.len(), 1);
        assert_eq!(t.tiles[0].0, heat3d_core::tiles::tile_id(3, 5, 6));
        assert_eq!(t.tiles[0].1[2], 1.0);
    }

    #[test]
    fn world_heat_section() {
        let f = |v: f32| v.to_bits();
        // Volume, one channel, reset + publish, grid 7: corner, cell, 2 x 1 x 3, the kernel; two
        // edges; the fold (T 0, TY 0, one weight each); a band, nothing cut; one plan entry, one block.
        let mut body = vec![1u32, 1, WORLD_RESET | WORLD_PUBLISH, 7, f(-1.0), f(-2.0), f(0.5), 2, 1, 3, f(0.1), f(2.0), f(1.0), f(0.0), f(1.0), f(0.5)];
        body.extend([2, f(0.0), f(1.0)]);
        body.extend([1, 0, 0, 1, f(1.0), 1, f(1.0)]);
        body.extend([f(0.8), f(1.0), f(0.2), f(0.6)]);
        body.extend(NO_CUT.map(f));
        body.extend([1, 4, 0, 4096, 1, 0, 1, 0]);
        let mut w = vec![PACKET_MAGIC, PACKET_VERSION, 3, 1, SECTION_WORLD_HEAT, body.len() as u32];
        w.extend_from_slice(&body);
        let bytes: Vec<u8> = w.iter().flat_map(|x| x.to_le_bytes()).collect();
        let wf = decode(&bytes).unwrap().world.unwrap();
        assert!(wf.volume && !wf.release && wf.has(WORLD_RESET) && wf.has(WORLD_PUBLISH) && !wf.has(WORLD_FLAG_STAMP));
        assert_eq!((wf.grid_id, wf.nx, wf.ny, wf.nz, wf.cell, wf.weight, wf.fade), (7, 2, 1, 3, 0.5, 2.0, 0.5));
        assert_eq!(wf.edges, Some(vec![0.0, 1.0]));
        let fold = wf.fold.unwrap();
        assert_eq!((fold.t, fold.ty, fold.across, fold.taps), (0, 0, 1, vec![1.0, 1.0]));
        assert_eq!((wf.band, wf.cut), (Some((0.2, 0.6)), Some(NO_CUT)));
        assert_eq!((wf.plan.len(), wf.plan[0].chunk, wf.plan[0].starts.clone()), (1, 4, vec![0]));
        assert!(wf.bricks.is_none());
        // The cloud from heat bricks after the plan: key "o1", set 5, weight 4096, x flipped, two ids.
        let id = heat3d_core::bricks::brick_id(3, 5, 6, 1);
        body.extend([1, 2, u32::from_le_bytes([b'o', b'1', 0, 0]), 5, f(4096.0), f(-1.0), f(1.0), f(1.0), 2, 7, 0, id as u32, (id >> 32) as u32]);
        let mut w = vec![PACKET_MAGIC, PACKET_VERSION, 3, 1, SECTION_WORLD_HEAT, body.len() as u32];
        w.extend_from_slice(&body);
        let bytes: Vec<u8> = w.iter().flat_map(|x| x.to_le_bytes()).collect();
        let b = decode(&bytes).unwrap().world.unwrap().bricks.unwrap();
        assert_eq!((b.key.as_str(), b.version, b.scale, b.place, b.ids), ("o1", 5, 4096.0, [-1.0, 1.0, 1.0], vec![7, id]));
        // Bars (kind 2): no bricks, then the look - hexagons, height 1.5, sharpness 3, on the ground at -4.
        let mut bars = body.clone();
        bars[0] = 2;
        let at = bars.len() - 13;
        bars.truncate(at);
        bars.extend([0, f(1.0), f(1.5), f(3.0), f(1.0), f(-4.0), f(1.0), f(0.8), f(1.5), f(0.25), f(900.0)]);
        let mut w = vec![PACKET_MAGIC, PACKET_VERSION, 3, 1, SECTION_WORLD_HEAT, bars.len() as u32];
        w.extend_from_slice(&bars);
        let bytes: Vec<u8> = w.iter().flat_map(|x| x.to_le_bytes()).collect();
        let wf = decode(&bytes).unwrap().world.unwrap();
        assert!(!wf.volume && wf.bricks.is_none());
        assert_eq!(wf.bars, Some(WorldBars { hex: true, height: 1.5, sharpness: 3.0, ground: Some(-4.0), log: true, glow_from: 0.8, glow: 1.5, one_row: 0.25, span: 900.0, max: BARS_MAX }));
        // With the bars the grid may have (the app's, past a browser's 2048 x 2048): taken as sent.
        let mut more = bars.clone();
        more.push(f(16777216.0));
        let mut w = vec![PACKET_MAGIC, PACKET_VERSION, 3, 1, SECTION_WORLD_HEAT, more.len() as u32];
        w.extend_from_slice(&more);
        let bytes: Vec<u8> = w.iter().flat_map(|x| x.to_le_bytes()).collect();
        assert_eq!(decode(&bytes).unwrap().world.unwrap().bars.unwrap().max, 16_777_216);
        let mut w = vec![PACKET_MAGIC, PACKET_VERSION, 4, 1, SECTION_WORLD_HEAT, 1, WORLD_RELEASE];
        w[5] = 1;
        let bytes: Vec<u8> = w.iter().flat_map(|x| x.to_le_bytes()).collect();
        assert!(decode(&bytes).unwrap().world.unwrap().release);
    }

    #[test]
    fn plan_runs_expand() {
        let mut w = vec![PACKET_MAGIC, PACKET_VERSION, 9, 1, SECTION_PLAN, 0];
        let body = [1u32, 3, 12, 4096 * 3, 3, 1, 1, 12, 3];
        w[5] = body.len() as u32;
        w.extend_from_slice(&body);
        let bytes: Vec<u8> = w.iter().flat_map(|x| x.to_le_bytes()).collect();
        let p = decode(&bytes).unwrap();
        assert_eq!(p.seq, 9);
        assert_eq!(p.plan[0].chunk, 3);
        assert_eq!(p.plan[0].starts, vec![12, 12 + 4096, 12 + 8192]);
    }
}

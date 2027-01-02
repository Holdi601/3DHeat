/**
 * Local model packs: per-unit vehicle models kept on this machine only,
 * outside the repository, one pack per game, drawn in place of the catalogue
 * figure a unit would otherwise get. Without a pack nothing changes, and a
 * unit no pack covers keeps its figure.
 *
 * A pack is a folder: `model-pack.json` and one `.glb` per unit. The index is
 * `{ format: '3dheat-model-pack', version: 1, game, gameBuild, source, units:
 * { <unit id>: { file, name, names?, aliases?, kind, domain, type, ... } } }`:
 * `name` is the real vehicle's name, neutral over games ("T-80UD", "M1A2
 * SEP"), `aliases` further ids that share the file. A unit's file holds a
 * root node `unit` and, under it, `lod0`, `lod1` and `lod2` (full, coarse and
 * far), each with a mesh node per part: `hull`, `aerial` (antennas and other
 * thin parts: drawn, left out of the figure's size), `gear` (running gear,
 * drawn in the track colour; an aircraft's landing gear with extras
 * `{ retract: true, pivot }`, down on the ground and when slow and low, folded
 * away in flight), `turret` (extras `{ joint: 'yaw', pivot }`) and `gun`
 * (extras `{ joint: 'pitch', pivot, parent }`); numbered ones for units with
 * several (`turret.2`, its `gun.2` with `parent: 'turret.2'`, a turret's
 * `rest`: the yaw it was built facing) and `rotor.N` (a propeller or rotor:
 * extras `{ spin: 'rotor', pivot, axis, diameter }`). Positions are float32 metres
 * in the figure frame (x forward, y up, z right) about the unit's own origin,
 * where the game puts it. Every primitive of a part is read, with its
 * `COLOR_0`, `TEXCOORD_0` and material (`baseColorFactor`, base colour
 * texture, `alphaMode`, `extras.kind`: `modelSkin.ts`). A `dm` node may hold further parts (damage-model
 * parts with their armour in extras); they are not drawn. A unit whose `kind`
 * is `static` (a barrier, building or container) stands for no unit.
 *
 * The dev and preview servers hand out every pack at `MODEL_PACK_ROUTE`, from
 * `HEAT3D_MODEL_PACK` or the `modelPack` entry of the git-ignored
 * `tools/local-data.json` (vite.config.ts): the index as `{ version: 1, packs:
 * [{ game, units: { <unit id>: { tag, domain, type, name, names, aliases } } }] }`,
 * and each unit's model, converted on the server to a pack figure
 * (`figurepackBin.ts`), at `/u/<game>/<unit id>?v=<tag>` (with `&raw=1` the
 * `.glb` itself, whose images the atlas is made from: `skinWorker.ts`).
 *
 * A unit is drawn as, in turn: its own game's model (the data names the unit's
 * id), another game's model of the same vehicle (the catalogue figure both
 * ids stand for, or the real vehicle's name), then the built figure
 * (`installModelPackIndex` in `figurepack.ts`). Each model joins the catalogue
 * as a variant of the figure it replaces (`<figure>@model:<game>:<unit id>`),
 * so it is placed, lit, jointed and drawn by the same code as every figure.
 */

import { halfBits, modelMaterials, modelVariants, readFloats, toSrgb, type GltfSkinParts, type ModelImage, type ModelMaterial, type ModelVariant } from './modelSkin';
import type { ClipIndex, HandSocket, IconKind } from './clips';
import { attachmentFit, weaponFit, type AttachmentFit, type WeaponFit } from './weaponFit';

type Vec3 = [number, number, number];

/** One part of a model as a mesh figure part (`MeshPart` in `meshfig.ts`). */
export interface ModelPart {
  name: string;
  pivot: Vec3;
  joint?: 'yaw' | 'pitch' | 'spin' | 'gear';
  parent?: number;
  /** A spinning part's shaft and turns, radians a second at full power. */
  axis?: Vec3;
  rate?: number;
  /** A turret's yaw as built, radians, right positive (PI: a ship's after turret). */
  rest?: number;
  /** A turret's mount: its number N (`turret.N`) and, where the pack says, the weapon and gun index it is (`Mount` in kit.ts). */
  mount?: { n: number; weapon?: string; gunId?: number };
  track?: boolean;
  /** More of the part `of` (an index into the parts): a part over 65,535 vertices, in pieces that move with it. */
  of?: number;
  /** What hides it when an attachment is on the weapon (`weaponParts.ts`): the pack's word (its node's `tag`), lower case. */
  tag?: string;
}

/**
 * A model as a mesh figure (`MeshFigureData` in `meshfig.ts`, which it fits; this module imports nothing, so the
 * servers' config can take it).
 */
export interface ModelFigure {
  anchor: 'ground' | 'centre';
  box: number[];
  parts: ModelPart[];
  crease?: number;
  lods: Uint16Array[];
  /** An aircraft's propeller: drawn with the faint disc of a turning one. */
  prop?: { at: Vec3; diameter: number };
  /** The box of the body without its `aerial` parts (antennas, whips): what the figure's size is taken from. */
  bounds?: number[];
  /** The model's materials and base-colour images, where its file has any (`modelSkin.ts`). */
  materials?: ModelMaterial[];
  images?: ModelImage[];
  /** The model's looks (camouflages, `KHR_materials_variants`), the default first; absent with one look only. */
  variants?: ModelVariant[];
  /**
   * Per build (as `lods`), how each part looks (`SKIN_WORDS`): for every part in order its runs of triangles by material
   * (u16 count, then per run u16 material (`NO_MATERIAL`: the team's colour), u16 triangles low, u16 high), then per
   * vertex its colour (u16 r | g << 8, u16 b | a << 8, sRGB) and texture coordinates (two half floats; NaN: none).
   * Absent: a model with no material or vertex colour, drawn in the team's colour as before.
   */
  skins?: Uint16Array[];
  /** A weapon's sockets, and what an attachment says of itself (`weaponFit.ts`). */
  weapon?: WeaponFit;
  attachment?: AttachmentFit;
}

/** A run of triangles without a material in `ModelFigure.skins`: drawn in the team's colour. */
export const NO_MATERIAL = 0xffff;
/** Words per vertex in `ModelFigure.skins`: colour (2), texture coordinates (2). */
export const SKIN_WORDS = 4;

/** Where the servers serve the model packs' index (204 when there is none); a unit's model is at `/u/<game>/<unit>?v=<tag>` under it. */
export const MODEL_PACK_ROUTE = '/__heat3d/model-pack';

export interface ModelPackUnit {
  tag: string;
  domain?: string;
  type?: string;
  /** What the game's tool calls the unit ("helicopter", "mbt"): tells a helicopter from an aeroplane. */
  kind?: string;
  /** The real vehicle's name, the same in every game's pack ("T-80UD"): what other games' units are matched on. */
  name?: string;
  /** More names of the same vehicle (a long form beside the short one). */
  names?: string[];
  /** Further unit ids drawn with the same file. */
  aliases?: string[];
  /** Where its model is, when not at the server's route: `shared:<sha256>:<scale>` for a pack a session's host shared. */
  at?: string;
  /** Its looks as the pack's index lists them (the model's `KHR_materials_variants`), the default marked. */
  variants?: PackVariant[];
  /** A person's joints as its extractor wrote them (`personRig.ts` `parseRig`, format 1). */
  rig?: unknown;
  /** A person posed with no joints (seated, kneeling at a launcher): the unit of the same pack drawn in its place while it walks. */
  movingAs?: string;
  /** Its movements: the file beside the model and what is in it (`clips.ts`). */
  clips?: ClipIndex;
  /** An item's own place for the hand that holds it (`clips.ts` `HandSocket`). */
  sockets?: { handR: HandSocket };
}

/** A look as a pack's index lists it: what picks it (`figures/looks.ts`), without loading the model. */
export interface PackVariant {
  name: string;
  default?: boolean;
  team?: string;
  faction?: string;
  nation?: string;
  env?: string;
}

/** A pack index's `variants` list, cut to what picks a look; empty when it has none (or only the default). */
export function packVariants(x: unknown): PackVariant[] {
  if (!Array.isArray(x)) return [];
  const out: PackVariant[] = [];
  for (const v of x) {
    if (!v || typeof v !== 'object' || typeof (v as { name?: unknown }).name !== 'string') continue;
    const e = v as Record<string, unknown>;
    const o: PackVariant = { name: e.name as string };
    if (e.default === true) o.default = true;
    for (const k of ['team', 'faction', 'nation', 'env'] as const) if (typeof e[k] === 'string' && e[k]) o[k] = e[k] as string;
    out.push(o);
  }
  return out.length > 1 ? out : [];
}

/** A pack index's `levelEnv` (War Thunder: level -> the climates the game picks ground vehicles' camouflage by), cleaned. */
export function packLevelEnv(x: unknown): Record<string, string[]> | undefined {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return undefined;
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
    const list = Array.isArray(v) ? v.filter((c): c is string => typeof c === 'string' && c !== '') : [];
    if (k && list.length) out[k] = list;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * What a pack unit or a figure is, as far as one may stand for the other: a helicopter's model never sits on a
 * fighter's figure, a drone's never on a crewed aircraft's, a ship's never on a tank's. `static` (a game's barriers,
 * buildings, containers) stands for no unit at all.
 */
export type UnitSide = 'air' | 'heli' | 'drone' | 'ground' | 'sea' | 'person' | 'missile' | 'item' | 'static' | 'other';

const DRONE = /\b(uav|ucav|drones?|quadcopter|multicopter)\b|drone-/i;

/** A pack unit's side from its domain, its tool's kind word and its type word. */
export function packSide(info: Pick<ModelPackUnit, 'domain' | 'kind' | 'type'>): UnitSide {
  // A pack without domains is of ground vehicles, as packs began.
  const d = (info.domain ?? 'ground').toLowerCase();
  const words = `${info.kind ?? ''} ${info.type ?? ''}`.toLowerCase();
  if (d === 'static' || /(^|\s)static(\s|$)/.test(words)) return 'static';
  if (d === 'heli' || d === 'air') {
    if (DRONE.test(words)) return 'drone';
    return d === 'heli' || /heli|rotorcraft/.test(words) ? 'heli' : 'air';
  }
  // A missile, bomb, rocket or drop tank (DCS's weapon models): drawn on the replay's munition figures.
  if (d === 'ground' || d === 'sea' || d === 'person' || d === 'missile' || d === 'item') return d;
  return 'other';
}

/** A catalogue figure's side from its domain and class. */
export function figureSide(e: { domain?: string; cls?: string } | undefined): UnitSide {
  if (!e) return 'other';
  const cls = e.cls ?? '';
  if (e.domain === 'heli') return /drone/.test(cls) ? 'drone' : 'heli';
  if (e.domain === 'air') return /drone/.test(cls) ? 'drone' : 'air';
  if (e.domain === 'ground') return cls === 'building' ? 'static' : 'ground';
  if (e.domain === 'sea' || e.domain === 'person' || e.domain === 'missile') return e.domain;
  return 'other';
}

/** Whether a model of one side may be drawn on a figure of the other: the same side, or a tiltrotor's either way. */
export function sidesMeet(model: UnitSide, figure: UnitSide, figureCls = ''): boolean {
  if (model === 'static' || model === 'item' || model === 'other' || figure === 'other') return false;
  if (model === figure) return true;
  return /tiltrotor|vtol/.test(figureCls) && (model === 'air' || model === 'heli');
}

export interface ModelPackIndex {
  version: 1;
  /**
   * In order of precedence where two packs could stand for the same vehicle. `levelEnv`: the pack's level climates
   * (`packLevelEnv`), which pick its models' looks on the game's levels.
   */
  packs: { game: string; units: Record<string, ModelPackUnit>; levelEnv?: Record<string, string[]>; /** Its abilities' icons: the ability's id -> the file (`clips.ts` `iconIndex`). */ icons?: Record<string, string>; /** What an id is beside a cast ability (`clips.ts` `iconKindIndex`). */ iconKinds?: Record<string, IconKind> }[];
}

/** A name as names are matched across games: lower case, letters and digits only ("M1A2 SEP" -> "m1a2sep"). */
export function vehicleKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** The parts a pack model may have, by their name before any number (`turret.2`), in the order they are packed. */
// A person's (Siege's operators) are the body, the head and what it wears, all moved by the joints of `rig`.
const PARTS = ['hull', 'body', 'head', 'headgear', 'aerial', 'gear', 'turret', 'gun', 'rotor'] as const;
const PART_NAME = /^(hull|body|head|headgear|aerial|gear|turret|gun|rotor)(?:\.(\d+))?$/;
/** A numbered piece of a thing that has no moving parts. */
const NUMBERED_PIECE = /^(part|magazine)\d+$/;

/** The order parts are packed in: unnumbered first, then by number, a turret before its gun. */
function partRank(name: string): [number, number] {
  const m = PART_NAME.exec(name)!;
  return [m[2] ? Number(m[2]) : 0, PARTS.indexOf(m[1] as (typeof PARTS)[number])];
}

interface GltfNode {
  name?: string;
  mesh?: number;
  children?: number[];
  extras?: Record<string, unknown>;
}

interface GltfPrimitive {
  attributes: { POSITION: number; COLOR_0?: number; TEXCOORD_0?: number };
  indices: number;
  material?: number;
  mode?: number;
}

export interface Gltf extends GltfSkinParts {
  nodes: GltfNode[];
  meshes: { primitives: GltfPrimitive[] }[];
  accessors: { bufferView: number; componentType: number; count: number; byteOffset?: number; type?: string; normalized?: boolean }[];
  bufferViews: { byteOffset?: number; byteLength: number; byteStride?: number }[];
}

/** A `.glb`'s JSON and binary chunk. */
export function readGlb(bytes: Uint8Array): { json: Gltf; bin: Uint8Array } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('not a glb');
  let o = 12;
  let json: Gltf | null = null;
  let bin: Uint8Array | null = null;
  while (o + 8 <= bytes.length) {
    const len = dv.getUint32(o, true);
    const type = dv.getUint32(o + 4, true);
    const body = bytes.subarray(o + 8, o + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(body)) as Gltf;
    else if (type === 0x004e4942) bin = body;
    o += 8 + len;
  }
  if (!json || !bin) throw new Error('glb without its JSON or binary chunk');
  return { json, bin };
}

function accessor(g: Gltf, bin: Uint8Array, i: number): Float32Array | Uint16Array | Uint32Array {
  const a = g.accessors[i];
  const v = g.bufferViews[a.bufferView];
  // Positions interleaved with other attributes: read vertex by vertex.
  if (a.componentType === 5126 && v.byteStride && v.byteStride !== 12) {
    const r = readFloats(g, bin, i);
    if (!r) throw new Error('accessor does not read');
    return r.data;
  }
  const at = bin.byteOffset + (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const src = bin.buffer.slice(at, at + v.byteLength - (a.byteOffset ?? 0));
  if (a.componentType === 5121) return Uint16Array.from(new Uint8Array(src, 0, a.count));
  if (a.componentType === 5126) return new Float32Array(src, 0, a.count * 3);
  if (a.componentType === 5123) return new Uint16Array(src, 0, a.count);
  if (a.componentType === 5125) return new Uint32Array(src, 0, a.count);
  throw new Error(`accessor type ${a.componentType} not read`);
}

const vec3 = (x: unknown): Vec3 | null =>
  Array.isArray(x) && x.length === 3 && x.every((c) => typeof c === 'number' && Number.isFinite(c)) ? [x[0], x[1], x[2]] : null;

/** One primitive of a part as read: positions, triangles, colours (rgba, sRGB) and texture coordinates where it has them, its material. */
interface Prim {
  p: Float32Array;
  idx: ArrayLike<number>;
  col: Float32Array | null;
  uv: Float32Array | null;
  mat: number;
}

/** A part's vertices and triangles at one level as written, at most 65,535 vertices, with its runs of triangles by material. */
interface Piece {
  p: Float32Array;
  idx: Uint32Array;
  /** 4 a vertex (sRGB rgba) and 2 a vertex (NaN: none), with `runs` (material, triangles, ...): only for a model with a look. */
  col: Float32Array | null;
  uv: Float32Array | null;
  runs: number[];
}

function primsOf(g: Gltf, bin: Uint8Array, mesh: number): Prim[] {
  const out: Prim[] = [];
  for (const q of g.meshes[mesh]?.primitives ?? []) {
    if ((q.mode ?? 4) !== 4 || q.attributes.POSITION === undefined) continue;
    const p = accessor(g, bin, q.attributes.POSITION) as Float32Array;
    const n = p.length / 3;
    const idx = q.indices !== undefined ? accessor(g, bin, q.indices) : Uint32Array.from({ length: n - (n % 3) }, (_, i) => i);
    let col: Float32Array | null = null;
    const c = readFloats(g, bin, q.attributes.COLOR_0);
    if (c && (c.comps === 3 || c.comps === 4) && c.data.length === n * c.comps) {
      col = new Float32Array(n * 4);
      for (let v = 0; v < n; v++) {
        col[v * 4] = toSrgb(c.data[v * c.comps]);
        col[v * 4 + 1] = toSrgb(c.data[v * c.comps + 1]);
        col[v * 4 + 2] = toSrgb(c.data[v * c.comps + 2]);
        col[v * 4 + 3] = c.comps === 4 ? Math.max(0, Math.min(1, c.data[v * 4 + 3])) : 1;
      }
    }
    const t = readFloats(g, bin, q.attributes.TEXCOORD_0);
    const uv = t && t.comps === 2 && t.data.length === n * 2 ? t.data : null;
    out.push({ p, idx, col, uv, mat: q.material ?? NO_MATERIAL });
  }
  return out;
}

/** A vertex's colour and texture coordinates into a piece: its own colour, else its material's, else white. */
function lookOf(q: Prim, v: number, mats: ModelMaterial[], col: Float32Array | number[], uv: Float32Array | number[], at: number): void {
  const m = mats[q.mat];
  for (let c = 0; c < 4; c++) col[at * 4 + c] = q.col ? q.col[v * 4 + c] : m ? m.color[c] : 1;
  uv[at * 2] = q.uv ? q.uv[v * 2] : NaN;
  uv[at * 2 + 1] = q.uv ? q.uv[v * 2 + 1] : NaN;
}

/**
 * A part's primitives as one piece, or, past 65,535 vertices in all, as several (each triangle whole in one): a game's
 * full-detail hull in several materials may well be more.
 */
function piecesOf(prims: Prim[], mats: ModelMaterial[] | null): Piece[] {
  const total = prims.reduce((s, q) => s + q.p.length / 3, 0);
  const run = (runs: number[], mat: number, nt: number) => {
    const m = mats && mat < mats.length ? mat : NO_MATERIAL;
    if (runs.length && runs[runs.length - 2] === m) runs[runs.length - 1] += nt;
    else runs.push(m, nt);
  };
  if (total <= 0xffff) {
    const p = new Float32Array(total * 3);
    const idx = new Uint32Array(prims.reduce((s, q) => s + q.idx.length - (q.idx.length % 3), 0));
    const col = mats ? new Float32Array(total * 4) : null;
    const uv = mats ? new Float32Array(total * 2) : null;
    const runs: number[] = [];
    let vo = 0;
    let io = 0;
    for (const q of prims) {
      const nv = q.p.length / 3;
      const ni = q.idx.length - (q.idx.length % 3);
      p.set(q.p, vo * 3);
      for (let k = 0; k < ni; k++) idx[io + k] = q.idx[k] + vo;
      if (mats) for (let v = 0; v < nv; v++) lookOf(q, v, mats, col!, uv!, vo + v);
      run(runs, q.mat, ni / 3);
      vo += nv;
      io += ni;
    }
    return [{ p, idx, col, uv, runs }];
  }
  const out: Piece[] = [];
  let P: number[] = [];
  let I: number[] = [];
  let C: number[] = [];
  let U: number[] = [];
  let runs: number[] = [];
  let nv = 0;
  const flush = () => {
    if (I.length) out.push({ p: Float32Array.from(P), idx: Uint32Array.from(I), col: mats ? Float32Array.from(C) : null, uv: mats ? Float32Array.from(U) : null, runs });
    P = [];
    I = [];
    C = [];
    U = [];
    runs = [];
    nv = 0;
  };
  for (const q of prims) {
    const map = new Int32Array(q.p.length / 3).fill(-1);
    const nt = Math.floor(q.idx.length / 3);
    for (let t = 0; t < nt; t++) {
      const tri = [q.idx[t * 3], q.idx[t * 3 + 1], q.idx[t * 3 + 2]];
      const need = tri.reduce((s, v) => s + (map[v] < 0 ? 1 : 0), 0);
      if (nv + need > 0xffff) {
        flush();
        map.fill(-1);
      }
      for (const v of tri) {
        if (map[v] >= 0) continue;
        map[v] = nv++;
        P.push(q.p[v * 3], q.p[v * 3 + 1], q.p[v * 3 + 2]);
        if (mats) lookOf(q, v, mats, C, U, map[v]);
      }
      I.push(map[tri[0]], map[tri[1]], map[tri[2]]);
      run(runs, q.mat, 1);
    }
  }
  flush();
  return out;
}

/**
 * A pack model (`.glb` bytes in the layout above) as a mesh figure: its three levels of detail, 16-bit over their
 * common box, with the turret and gun as jointed parts. Every primitive of a part is read; where the model has
 * materials or vertex colours, their colours, images and texture coordinates come along (`skins`). Throws on a file of
 * another layout.
 */
export function figureFromModelGlb(bytes: Uint8Array, scale = 1): ModelFigure {
  const { json: g, bin } = readGlb(bytes);
  const root = g.nodes.find((n) => n.name === 'unit');
  if (!root) throw new Error('no unit node');
  const meta = root.extras ?? {};
  const lodNodes = (root.children ?? []).map((i) => g.nodes[i]).filter((n) => /^lod\d$/.test(n.name ?? '')).sort((a, b) => (a.name! < b.name! ? -1 : 1));
  if (!lodNodes.length) throw new Error('no levels of detail');
  // A thing with no part that moves may name its pieces as it likes (Rainbow Six's weapons: part0, magazine0): all hull.
  const pieceNames = [...new Set(lodNodes.flatMap((ln) => (ln.children ?? []).map((i) => g.nodes[i]).filter((n) => n.mesh !== undefined).map((n) => n.name ?? '')))];
  const plain = pieceNames.length > 0 && pieceNames.every((n) => NUMBERED_PIECE.test(n));
  const partOf = (name: string) => (!plain ? name : pieceNames.indexOf(name) ? `hull.${pieceNames.indexOf(name)}` : 'hull');
  const lods = lodNodes.map((ln) => {
    const parts = new Map<string, { prims: Prim[]; extras?: Record<string, unknown> }>();
    for (const ci of ln.children ?? []) {
      const n = g.nodes[ci];
      const name = partOf(n.name ?? '');
      if (n.mesh === undefined || !PART_NAME.test(name)) continue;
      const prims = primsOf(g, bin, n.mesh);
      if (prims.length) parts.set(name, { prims, extras: n.extras });
    }
    return parts;
  });
  // A look (materials, vertex colours) only where a part has one: a model without is drawn as before.
  const looks = lods.some((l) => [...l.values()].some((x) => x.prims.some((q) => q.mat !== NO_MATERIAL || q.col)));
  const look = looks ? modelMaterials(g, bin) : null;
  const variants = look ? modelVariants(g as Parameters<typeof modelVariants>[0], look.materials) : [];
  const present = [...new Set(lods.flatMap((l) => [...l.keys()]))].sort((a, b) => {
    const [ka, pa] = partRank(a);
    const [kb, pb] = partRank(b);
    return ka - kb || pa - pb;
  });
  const pieces = lods.map((l) => new Map([...l].map(([name, x]) => [name, piecesOf(x.prims, look ? look.materials : null)])));
  const extrasOf = (name: string) => lods.map((l) => l.get(name)?.extras).find((e) => e);
  // Joints: a turret turns about its ring when it has a pivot; a gun raises about its trunnion, on its turret when
  // there is one (`parent` counts jointed parts). Rotors are drawn where they stand (figures have no spinning joint);
  // a propeller gets the faint disc of a turning one.
  const parts: ModelPart[] = [];
  const order: { name: string; k: number }[] = [];
  const jointIndex = new Map<string, number>();
  let prop: ModelFigure['prop'];
  for (const name of present) {
    const base = PART_NAME.exec(name)![1];
    const x = extrasOf(name) ?? {};
    const pivot = vec3(x.pivot);
    const unnumbered = name === base;
    const own = parts.length;
    // An aircraft's landing gear (`retract`) is down on the ground and when slow and low, up in flight (`GEAR_UP`
    // in instances.ts): drawn in its own colour, folded into its pivot when up. A ground unit's is running gear.
    if (base === 'gear' && x.retract === true && pivot) {
      jointIndex.set(name, jointIndex.size);
      parts.push({ name, pivot, joint: 'gear' });
    } else if (base === 'gear') parts.push({ name, pivot: [0, 0, 0], track: true });
    else if (base === 'turret' && pivot && (x.joint === 'yaw' || unnumbered)) {
      jointIndex.set(name, jointIndex.size);
      // Which gun it is (`turret` rows of a replay name it): its number, and the weapon and gun index where the pack has them.
      const n = unnumbered ? 1 : Number(PART_NAME.exec(name)![2]);
      const mount = {
        n,
        ...(typeof x.weapon === 'string' && x.weapon ? { weapon: x.weapon } : {}),
        ...(typeof x.gunId === 'number' && Number.isInteger(x.gunId) ? { gunId: x.gunId } : {}),
      };
      parts.push({ name, pivot, joint: 'yaw', mount, ...(typeof x.rest === 'number' && Number.isFinite(x.rest) ? { rest: x.rest } : {}) });
    } else if (base === 'gun' && pivot && (x.joint === 'pitch' || unnumbered)) {
      const on = typeof x.parent === 'string' ? x.parent : unnumbered && present.includes('turret') ? 'turret' : null;
      const parent = on !== null ? jointIndex.get(on) : undefined;
      jointIndex.set(name, jointIndex.size);
      parts.push({ name, pivot, joint: 'pitch', ...(parent !== undefined ? { parent } : {}) });
    } else if (base === 'rotor' && pivot && vec3(x.axis)) {
      // A propeller or rotor spins on its own (a joint of its own kind): seen turning, not strobing at 60 frames a
      // second - a main rotor 3 turns a second, a tail rotor or propeller 4, the faint disc showing the speed. A
      // frame's turn stays within two fifths of the angle between two blades up to six blades (24 of 60 degrees; at 6
      // turns a second a five-blade propeller moved half its blade spacing a frame and read as standing or reversing).
      const axis = vec3(x.axis)!;
      const main = Math.abs(axis[1]) > 0.9;
      jointIndex.set(name, jointIndex.size);
      parts.push({ name, pivot, joint: 'spin', axis, rate: 2 * Math.PI * (main ? 3 : 4) });
      if (!prop && axis[0] > 0.9 && typeof x.diameter === 'number') prop = { at: pivot, diameter: x.diameter };
    } else parts.push({ name, pivot: [0, 0, 0] });
    if (typeof x.tag === 'string' && x.tag) parts[own].tag = x.tag.toLowerCase();
    order.push({ name, k: 0 });
    // A part in pieces: the further pieces move with the first.
    const n = Math.max(1, ...pieces.map((l) => l.get(name)?.length ?? 0));
    for (let k = 1; k < n; k++) {
      parts.push({ name, pivot: [0, 0, 0], of: own, ...(parts[own].track ? { track: true } : {}), ...(parts[own].tag ? { tag: parts[own].tag } : {}) });
      order.push({ name, k });
    }
  }
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const l of lods)
    for (const { prims } of l.values())
      for (const { p } of prims)
        for (let v = 0; v < p.length; v += 3)
          for (let a = 0; a < 3; a++) {
            if (p[v + a] < lo[a]) lo[a] = p[v + a];
            if (p[v + a] > hi[a]) hi[a] = p[v + a];
          }
  if (!Number.isFinite(lo[0])) throw new Error('no geometry');
  // The body's box without the thin parts that stand off it (antennas): what the figure's size is taken from.
  const blo = [Infinity, Infinity, Infinity];
  const bhi = [-Infinity, -Infinity, -Infinity];
  let aerials = false;
  for (const [name, { prims }] of lods[0]) {
    if (name.startsWith('aerial')) {
      aerials = true;
      continue;
    }
    for (const { p } of prims)
      for (let v = 0; v < p.length; v += 3)
        for (let a = 0; a < 3; a++) {
          if (p[v + a] < blo[a]) blo[a] = p[v + a];
          if (p[v + a] > bhi[a]) bhi[a] = p[v + a];
        }
  }
  const bounds = aerials && Number.isFinite(blo[0]) ? [...blo, ...bhi].map((x) => x * scale) : undefined;
  for (let a = 0; a < 3; a++) if (hi[a] - lo[a] < 1e-3) hi[a] = lo[a] + 1e-3;
  const words = pieces.map((l) => {
    // A full-detail part may have more than 65,535 triangles: then every triangle count takes two words
    // (`WIDE_COUNTS` in figurepackBin.ts; a count in one word wrapped and the rest of the build read as garbage).
    const at = (o: { name: string; k: number }) => l.get(o.name)?.[o.k];
    const wide = order.some((o) => (at(o)?.idx.length ?? 0) / 3 > 0xffff);
    const counts: number[] = [order.length | (wide ? 0x8000 : 0)];
    const body: Uint16Array[] = [];
    for (const o of order) {
      const q = at(o);
      const nv = q ? q.p.length / 3 : 0;
      const nt = q ? q.idx.length / 3 : 0;
      if (nv > 0xffff) throw new Error(`${o.name}: ${nv} vertices, over 16 bits`);
      if (wide) counts.push(nv, nt & 0xffff, Math.floor(nt / 0x10000));
      else counts.push(nv, nt);
      const w = new Uint16Array(nv * 3 + nt * 3);
      for (let v = 0; v < nv * 3; v++) {
        const a = v % 3;
        w[v] = Math.round(((q!.p[v] - lo[a]) / (hi[a] - lo[a])) * 65535);
      }
      if (q) w.set(q.idx, nv * 3);
      body.push(w);
    }
    const out = new Uint16Array(counts.length + body.reduce((s, b) => s + b.length, 0));
    out.set(counts, 0);
    let o = counts.length;
    for (const b of body) {
      out.set(b, o);
      o += b.length;
    }
    return out;
  });
  while (words.length < 3) words.push(words[words.length - 1]);
  const skins = look
    ? pieces.map((l) => {
        const out: number[] = [];
        const byte = (x: number) => Math.max(0, Math.min(255, Math.round(x * 255)));
        for (const o of order) {
          const q = l.get(o.name)?.[o.k];
          if (!q) {
            out.push(0);
            continue;
          }
          out.push(q.runs.length / 2);
          for (let r = 0; r < q.runs.length; r += 2) out.push(q.runs[r], q.runs[r + 1] & 0xffff, Math.floor(q.runs[r + 1] / 0x10000));
          const nv = q.p.length / 3;
          for (let v = 0; v < nv; v++) {
            const c = q.col!;
            out.push(byte(c[v * 4]) | (byte(c[v * 4 + 1]) << 8), byte(c[v * 4 + 2]) | (byte(c[v * 4 + 3]) << 8), halfBits(q.uv![v * 2]), halfBits(q.uv![v * 2 + 1]));
          }
        }
        return Uint16Array.from(out);
      })
    : undefined;
  if (skins) while (skins.length < 3) skins.push(skins[skins.length - 1]);
  // A pack whose models are in another measure than its game's data (`scale` in its index): the box and the pivots
  // scaled, the 16-bit positions span the box whatever it is.
  if (scale !== 1) {
    for (const q of parts) q.pivot = [q.pivot[0] * scale, q.pivot[1] * scale, q.pivot[2] * scale];
    if (prop) prop = { at: [prop.at[0] * scale, prop.at[1] * scale, prop.at[2] * scale], diameter: prop.diameter * scale };
  }
  const weapon = weaponFit(meta);
  const attachment = attachmentFit(meta);
  return {
    anchor: meta.anchor === 'centre' ? 'centre' : 'ground',
    box: [...lo, ...hi].map((x) => x * scale),
    parts,
    // Folds in cloth and skin bend more than a hull's edges and are round all the same.
    crease: meta.domain === 'person' ? 80 : 50,
    lods: words.slice(0, 3),
    ...(prop ? { prop } : {}),
    ...(bounds ? { bounds } : {}),
    ...(look && skins ? { materials: look.materials, images: look.images, skins: skins.slice(0, 3) } : {}),
    ...(look && skins && variants.length ? { variants } : {}),
    ...(weapon ? { weapon } : {}),
    ...(attachment ? { attachment } : {}),
  };
}

/** One damage-model part of a pack model (`dm:<name>` under its `dm` node): its triangles and its armour. */
export interface ModelPlate {
  name: string;
  /** The model part it moves with (`hull`, `turret`, `gun`, `turret.2`...); `hull` when the pack names none of them. */
  part: string;
  /** Thickness, mm, where the game gives one (`mm`, or `thickness`). */
  mm?: number;
  /** The armour or material class. */
  cls?: string;
  /**
   * What kind of region it is, where the pack says (`group`): `zone` (a part's face toward one side: Battlefield's
   * direction zones), `piece` (a destructible piece), `shell` (a collision shell), `armour`, `engine`, `fuel`...
   */
  group?: string;
  /** A direction zone's side: `front`, `rear`, `left`, `right`, `top`, `bottom`. */
  zone?: string;
  /** Its hit points, where the game gives them. */
  hp?: number;
  pos: Float32Array;
  idx: Uint16Array | Uint32Array;
}

const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
const str = (x: unknown): string | undefined => (typeof x === 'string' && x ? x : undefined);

/**
 * A pack model's damage-model parts; a model without a `dm` node (a DCS World aircraft, an unarmoured vehicle) gives
 * its outer surface instead (`outerPlates`), so a hit's way in still meets the model's own shape.
 */
export function platesFromModelGlb(bytes: Uint8Array): ModelPlate[] {
  const { json: g, bin } = readGlb(bytes);
  const dm = g.nodes.find((n) => n.name === 'dm');
  if (!dm) return outerPlates(g, bin);
  const out: ModelPlate[] = [];
  for (const ci of dm?.children ?? []) {
    const n = g.nodes[ci];
    if (n.mesh === undefined || !n.name?.startsWith('dm:')) continue;
    const prim = g.meshes[n.mesh].primitives[0];
    const x = n.extras ?? {};
    // A region's `part` is the model part it moves with where it names one (Reforger's names the hit zone itself).
    const part = str(x.part);
    const mm = num(x.mm) ?? num(x.thickness);
    out.push({
      name: n.name.slice(3),
      part: part && PART_NAME.test(part) ? part : 'hull',
      ...(mm !== undefined ? { mm } : {}),
      ...(str(x.class) ? { cls: str(x.class) } : str(x.material) ? { cls: str(x.material) } : {}),
      ...(str(x.group) ? { group: str(x.group) } : {}),
      ...(str(x.zone) ? { zone: str(x.zone) } : {}),
      ...(num(x.hp) !== undefined ? { hp: num(x.hp) } : {}),
      pos: accessor(g, bin, prim.attributes.POSITION) as Float32Array,
      idx: accessor(g, bin, prim.indices) as Uint16Array | Uint32Array,
    });
  }
  return out;
}

/**
 * A unit's damage-model parts as a server hands them out (`/dm/<game>/<unit>` under `MODEL_PACK_ROUTE`): the
 * development server's JSON (arrays in base64), or the unit's model itself (the app's window server), read here.
 * Null when the unit has none or the answer is not one.
 */
export async function modelPlatesFrom(r: Response): Promise<ModelPlate[] | null> {
  if (!r.ok || r.status === 204) return null;
  if ((r.headers.get('content-type') ?? '').includes('gltf-binary')) {
    const plates = platesFromModelGlb(new Uint8Array(await r.arrayBuffer()));
    return plates.length ? plates : null;
  }
  type Wire = { name: string; part?: string; mm?: number | null; cls?: string; group?: string; zone?: string; hp?: number; v: string; i: string; wide?: boolean };
  const doc = (await r.json()) as { plates?: Wire[] } | null;
  if (!doc || !Array.isArray(doc.plates)) return null;
  const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return doc.plates.map((p) => {
    const vb = bytes(p.v);
    const ib = bytes(p.i);
    return {
      name: p.name,
      part: p.part ?? 'hull',
      ...(typeof p.mm === 'number' ? { mm: p.mm } : {}),
      ...(p.cls ? { cls: p.cls } : {}),
      ...(p.group ? { group: p.group } : {}),
      ...(p.zone ? { zone: p.zone } : {}),
      ...(typeof p.hp === 'number' ? { hp: p.hp } : {}),
      pos: new Float32Array(vb.buffer, vb.byteOffset, vb.byteLength >> 2),
      idx: p.wide ? new Uint32Array(ib.buffer, ib.byteOffset, ib.byteLength >> 2) : new Uint16Array(ib.buffer, ib.byteOffset, ib.byteLength >> 1),
    };
  });
}

/** Outer-surface regions of an aircraft's hull, by where a triangle's middle lies (x forward, z right, the model's box). */
function airZone(x: number, z: number, lo: number[], hi: number[]): string {
  const len = hi[0] - lo[0], span = hi[2] - lo[2];
  if (x < lo[0] + 0.25 * len) return 'tail';
  if (x > hi[0] - 0.2 * len) return 'nose';
  if (Math.abs(z) > 0.12 * span) return z < 0 ? 'left wing' : 'right wing';
  return 'fuselage';
}

/**
 * The outer surface of a model with no damage model: its finest level's hull, turret and gun meshes (not the gear,
 * rotors or aerials) as plates of group `outer`, no thickness. An aircraft's hull (the unit's `domain` air) is cut
 * into nose, fuselage, wings and tail, so hits on its parts can be told apart.
 */
function outerPlates(g: Gltf, bin: Uint8Array): ModelPlate[] {
  const lod = g.nodes.find((n) => n.name === 'lod0');
  if (!lod) return [];
  const unit = g.nodes.find((n) => n.name === 'unit');
  const air = unit?.extras?.domain === 'air';
  const out: ModelPlate[] = [];
  for (const ci of lod.children ?? []) {
    const n = g.nodes[ci];
    const m = n?.name ? PART_NAME.exec(n.name) : null;
    if (!n || n.mesh === undefined || !m || !/^(hull|turret|gun)$/.test(m[1])) continue;
    for (const prim of g.meshes[n.mesh].primitives) {
      if (((prim as { mode?: number }).mode ?? 4) !== 4 || prim.indices === undefined) continue;
      const pos = accessor(g, bin, prim.attributes.POSITION) as Float32Array;
      const idx = accessor(g, bin, prim.indices) as Uint16Array | Uint32Array;
      if (!air || m[1] !== 'hull') {
        out.push({ name: m[0], part: m[0], group: 'outer', pos, idx: Uint32Array.from(idx) });
        continue;
      }
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let k = 0; k < pos.length; k += 3)
        for (let a = 0; a < 3; a++) {
          if (pos[k + a] < lo[a]) lo[a] = pos[k + a];
          if (pos[k + a] > hi[a]) hi[a] = pos[k + a];
        }
      const zones = new Map<string, number[]>();
      for (let k = 0; k + 2 < idx.length; k += 3) {
        const a = idx[k] * 3, b = idx[k + 1] * 3, c = idx[k + 2] * 3;
        const z = airZone((pos[a] + pos[b] + pos[c]) / 3, (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3, lo, hi);
        let l = zones.get(z);
        if (!l) zones.set(z, (l = []));
        l.push(idx[k], idx[k + 1], idx[k + 2]);
      }
      for (const [z, l] of zones) out.push({ name: z, part: 'hull', group: 'outer', zone: z, pos, idx: Uint32Array.from(l) });
    }
  }
  return out;
}

/** The variant name a pack unit is drawn as: the figure it would have been, marked as this game's unit's model. */
export function modelVariantName(kin: string, game: string, unit: string): string {
  const at = kin.indexOf('@');
  return `${at > 0 ? kin.slice(0, at) : kin}@model:${game}:${unit.toLowerCase()}`;
}

/** Whether a figure name is a pack model of the given unit id itself (not another unit's or game's model standing in). */
export function isOwnModel(figure: string, unit: string): boolean {
  return figure.includes('@model:') && figure.endsWith(`:${unit.toLowerCase()}`);
}

/**
 * The figures a pack unit without an alias stands in for, by its side and its kind and type words: figure names or
 * classes (the class's first figure), the first the catalogue has.
 */
const TYPE_KIN: Record<string, [RegExp, string[]][]> = {
  ground: [
    [/static|stationary|emplacement|fortif/i, ['emplacement-gun']],
    [/spaa|anti.?air|\baaa?\b|flak/i, ['spaa']],
    [/\bsam\b|missile/i, ['sam']],
    [/light|destroyer/i, ['light-tank', 'mbt']],
    [/\bifv\b/i, ['ifv']],
    [/\bapc\b|armou?red.?car/i, ['apc-wheeled', 'apc-tracked']],
    [/artillery|howitzer/i, ['sp-artillery']],
    [/mlrs|rocket/i, ['mlrs']],
    [/horse|cavalry/i, ['horse']],
    [/\b(car|jeep|buggy)\b/i, ['jeep']],
    [/truck|vehicle|trailer|rail/i, ['truck']],
    [/./, ['mbt']],
  ],
  air: [
    [/bomber/i, ['ww2-bomber', 'bomber']],
    [/assault|attack|stormovik/i, ['ww2-attack', 'attack']],
    [/transport|cargo|tanker|awacs|patrol/i, ['transport']],
    [/airship|zeppelin|blimp/i, ['zeppelin']],
    [/./, ['ww2-fighter', 'fighter', 'multirole']],
  ],
  heli: [
    [/attack|gunship/i, ['attack-helicopter', 'heli-attack']],
    [/scout|light|recon/i, ['scout-helicopter', 'heli-scout']],
    [/./, ['transport-helicopter', 'heli-transport']],
  ],
  drone: [
    [/heli|rotor|copter/i, ['quadcopter', 'drone-rotary']],
    [/./, ['drone-fixed']],
  ],
  sea: [
    [/carrier/i, ['carrier']],
    [/submarine/i, ['submarine']],
    [/boat|launch/i, ['patrol-boat', 'rhib']],
    [/./, ['destroyer', 'patrol-boat']],
  ],
  // A game's people (CS2's agents) stand in for the soldier; its weapons and items stand in for nothing.
  person: [[/./, ['soldier']]],
  // A munition (DCS's weapons) the catalogue knows by none of its names: its class's first figure.
  missile: [
    [/cluster/i, ['cluster-bomb', 'bomb']],
    [/bomb/i, ['bomb']],
    [/store|tank/i, ['drop-tank']],
    [/rocket/i, ['rocket']],
    [/./, ['agm']],
  ],
};

/**
 * The catalogue figure a pack unit is a variant of: the figure its id or one of its aliases names, of the unit's
 * side (DCS's `AGM_65D` by its alias `AGM-65D`), else the first figure its side and kind and type words name. A static object (a game's barrier, building, container) and an
 * item is none: they stand for no unit. `entry` looks a figure up, `byClass` a class's first figure.
 */
export function kinFor(
  unit: string,
  info: ModelPackUnit,
  entry: (name: string) => { domain?: string; cls?: string } | undefined,
  aliases: Record<string, string>,
  byClass: (cls: string) => string | null = () => null,
): string | null {
  const side = packSide(info);
  if (side === 'static' || side === 'item' || side === 'other') return null;
  for (const k of [unit, ...(info.aliases ?? [])]) {
    const a = typeof k === 'string' ? aliases[k.trim().toLowerCase()] : undefined;
    const ae = a ? entry(a.indexOf('@') > 0 ? a.slice(0, a.indexOf('@')) : a) : undefined;
    if (a && ae && sidesMeet(side, figureSide(ae), ae.cls)) return a;
  }
  const words = `${info.kind ?? ''} ${info.type ?? ''}`;
  for (const [re, names] of TYPE_KIN[side] ?? []) {
    if (!re.test(words)) continue;
    for (const n of names) {
      const f = entry(n) ? n : byClass(n);
      if (f && sidesMeet(side, figureSide(entry(f)), entry(f)?.cls)) return f;
    }
  }
  return null;
}

/** The pack's index the server hands out, or null (no route, no pack: 204 or 404). Never throws. */
export async function fetchModelPackIndex(): Promise<ModelPackIndex | null> {
  try {
    const r = await fetch(MODEL_PACK_ROUTE, { cache: 'no-cache' });
    if (!r.ok || !(r.headers.get('content-type') ?? '').includes('json')) return null;
    const p = (await r.json()) as ModelPackIndex;
    return p && p.version === 1 && Array.isArray(p.packs) ? p : null;
  } catch {
    return null;
  }
}

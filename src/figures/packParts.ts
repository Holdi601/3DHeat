/**
 * Whether a pack model is whole: its drawn parts checked against what the game's own data in the same file says the
 * unit has (the damage model's parts, which the game reads from its own files, and the joints the extractor found),
 * in place of a silhouette score against a hand-built figure. A finding is `missing` (a part the game has is not
 * drawn, a joint cannot move, the drawn model is smaller than the game's damage model) or `check` (worth a look: a
 * moving part a coarser build lacks, running gear not apart from the hull).
 *
 * Reads the glTF's JSON only (node names, extras, the POSITION accessors' min and max): no geometry is decoded, so a
 * whole pack is checked in seconds (`packParts.test.ts` with `PACK_PARTS`).
 */

import { packSide, type ModelPackUnit } from './modelpack';

export type PartLevel = 'missing' | 'check';

export interface PartFinding {
  rule: string;
  level: PartLevel;
  detail: string;
}

interface GltfNode {
  name?: string;
  mesh?: number;
  children?: number[];
  extras?: Record<string, unknown>;
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
}

/** The parts of a glTF that the check reads. */
export interface GltfJson {
  nodes?: GltfNode[];
  meshes?: { primitives?: { attributes?: { POSITION?: number } }[] }[];
  accessors?: { min?: number[]; max?: number[] }[];
  scenes?: { nodes?: number[] }[];
  scene?: number;
}

/** A pack unit's index entry, as far as the check reads it. */
export type PackEntry = Pick<ModelPackUnit, 'domain' | 'kind' | 'type'> & {
  pivots?: Record<string, unknown>;
  joints?: Record<string, unknown>;
  mounts?: number;
  box?: number[];
};

type Box = [number, number, number, number, number, number];

/** The binary glTF's JSON chunk; null for a file that is not one. */
export function glbJson(bytes: Uint8Array): GltfJson | null {
  if (bytes.length < 20) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.getUint32(0, true) !== 0x46546c67) return null;
  const len = v.getUint32(12, true);
  if (v.getUint32(16, true) !== 0x4e4f534a || 20 + len > bytes.length) return null;
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + len))) as GltfJson;
}

const base = (n: string) => n.replace(/\.\d+$/, '');
/** Parts that move or matter for the check, by their base name. */
const MOVING = new Set(['turret', 'gun', 'rotor']);
/** Ground units that have no running gear of their own: guns, emplacements, buildings, statics. */
const NO_GEAR = /static|emplacement|fortif|structure|building|bunker|towed|\bgun\b|aaa|mortar|radar|sam.?site|launcher|tower|container|barrier|tent|crate|soldier|infantry|person|cargo|trailer|train|rail|wagon|locomotive|boat|ship/i;

function grow(b: Box | null, min: number[] | undefined, max: number[] | undefined): Box | null {
  if (!min || !max || min.length < 3 || max.length < 3) return b;
  if (!b) return [min[0], min[1], min[2], max[0], max[1], max[2]];
  for (let a = 0; a < 3; a++) {
    b[a] = Math.min(b[a], min[a]);
    b[a + 3] = Math.max(b[a + 3], max[a]);
  }
  return b;
}

/**
 * Checks one pack unit: `g` its file's glTF JSON, `e` its index entry. Returns what is missing or worth a look; []
 * for a whole model. People and items (agents, heroes, weapons) are checked for a drawn body only.
 */
export function checkPackUnit(e: PackEntry, g: GltfJson): PartFinding[] {
  const out: PartFinding[] = [];
  const nodes = g.nodes ?? [];
  const add = (rule: string, level: PartLevel, detail: string) => out.push({ rule, level, detail });
  const root = (g.scenes?.[g.scene ?? 0]?.nodes ?? [0])[0] ?? 0;
  const kids = (i: number) => (nodes[i]?.children ?? []).map((c) => nodes[c]).filter((n): n is GltfNode => !!n);
  const top = kids(root);
  const lods = ['lod0', 'lod1', 'lod2'].map((l) => top.find((n) => n.name === l)).filter((n): n is GltfNode => !!n);
  const lod0 = lods[0] && lods[0].name === 'lod0' ? lods[0] : undefined;
  if (!lod0) {
    add('no-lod0', 'missing', 'no lod0 node: nothing to draw');
    return out;
  }
  const meshBox = (n: GltfNode, b: Box | null): Box | null => {
    if (n.mesh === undefined) return b;
    for (const p of g.meshes?.[n.mesh]?.primitives ?? []) {
      const a = p.attributes?.POSITION;
      if (a !== undefined) b = grow(b, g.accessors?.[a]?.min, g.accessors?.[a]?.max);
    }
    return b;
  };
  const placed = (n: GltfNode) => !!(n.matrix || n.translation || n.rotation || n.scale);
  const parts0 = kids(nodes.indexOf(lod0)).filter((n) => n.name);
  const drawn = parts0.filter((n) => n.mesh !== undefined);
  const names = new Set(drawn.map((n) => n.name!));
  const bases = new Set([...names].map(base));
  const side = packSide(e);
  if (!drawn.length) {
    add('no-mesh', 'missing', 'lod0 has no drawn part');
    return out;
  }
  if (side === 'person' || side === 'item' || side === 'static' || side === 'other') return out;
  // The game's damage model: its parts and the part each moves with.
  const dmNode = top.find((n) => n.name === 'dm');
  const dm = dmNode ? kids(nodes.indexOf(dmNode)) : [];
  // A hull the game itself moves with the turret (the Strv 103 aims by turning its body): the turret is the hull.
  const hullTurns = bases.has('turret') && dm.some((d) => d.extras?.group === 'hull' && typeof d.extras?.part === 'string' && base(d.extras.part) === 'turret');
  if (!bases.has('hull') && !hullTurns) add('no-hull', 'missing', `lod0 parts: ${[...names].join(', ')}`);
  const dmParts = new Map<string, number>();
  for (const d of dm) {
    const p = typeof d.extras?.part === 'string' ? d.extras.part : '';
    if (p) dmParts.set(base(p), (dmParts.get(base(p)) ?? 0) + 1);
  }
  const dmNames = dm.map((d) => (d.name ?? '').replace(/^dm:/, ''));
  const joints = { ...(e.pivots ?? {}), ...(e.joints ?? {}) };
  const said = (p: string) => Object.keys(joints).some((k) => base(k) === p) || (dmParts.get(p) ?? 0) > 0;

  // Turret and gun: where the game's own data says the unit has them.
  if (said('turret') && !bases.has('turret')) add('turret-missing', 'missing', `the game's data has a turret (${dmParts.get('turret') ?? 0} damage-model parts), none is drawn`);
  if (said('gun') && !bases.has('gun')) add('gun-missing', 'missing', `the game's data has a gun (${dmParts.get('gun') ?? 0} damage-model parts), none is drawn`);
  // Rotors and propellers.
  const rotors = [...names].filter((n) => base(n) === 'rotor').length;
  if ((side === 'heli' || side === 'drone') && /heli|rotor|copter/i.test(`${e.kind ?? ''} ${e.type ?? ''} ${e.domain ?? ''}`) && !rotors) add('rotor-missing', 'missing', 'a helicopter with no rotor drawn apart');
  else if (side === 'heli' && rotors === 1) add('one-rotor', 'check', 'one rotor apart: the tail rotor is fixed in the hull or missing (fine for a coaxial or tandem helicopter)');
  if (side === 'air' && !rotors && dmNames.some((n) => /prop(eller)?|airscrew|blade/i.test(n))) add('prop-missing', 'missing', "the game's damage model has a propeller, none spins");
  // Running gear apart from the hull (drawn in the track colour, turned, folded away in flight).
  if (side === 'ground' && !bases.has('gear') && !NO_GEAR.test(`${e.kind ?? ''} ${e.type ?? ''}`)) add('gear-not-apart', 'check', 'wheels or tracks are not a part of their own');
  if (side === 'sea' && (e.mounts ?? 0) > 0 && !bases.has('turret')) add('mounts-not-apart', 'check', `${e.mounts} weapon mounts in the game's data, no turret drawn apart`);

  // Joints: a turret turns, a gun pitches from where it sits.
  for (const n of parts0) {
    const b = base(n.name!);
    if (!MOVING.has(b)) continue;
    const x = n.extras ?? {};
    const pivot = Array.isArray(x.pivot) && x.pivot.length === 3;
    if (b === 'turret' && (x.joint !== 'yaw' || !pivot)) add('joint-broken', 'missing', `${n.name}: no yaw joint with a pivot`);
    if (b === 'gun' && (x.joint !== 'pitch' || !pivot)) add('joint-broken', 'missing', `${n.name}: no pitch joint with a pivot`);
    if (b === 'gun' && typeof x.parent === 'string' && !parts0.some((p) => p.name === x.parent)) add('joint-broken', 'missing', `${n.name}: its parent ${x.parent} is not a part`);
    if (b === 'rotor' && !pivot) add('joint-broken', 'missing', `${n.name}: no pivot to spin about`);
    else if (b === 'rotor' && !(Array.isArray(x.axis) && x.axis.length === 3)) add('joint-broken', 'missing', `${n.name}: no axis to spin about (drawn still)`);
  }
  // A moving part the coarser builds lack: it pops in and out, or stops moving, with distance.
  for (const l of lods.slice(1)) {
    const have = new Set(kids(nodes.indexOf(l)).map((n) => n.name));
    const lost = [...names].filter((n) => MOVING.has(base(n)) && !have.has(n));
    if (lost.length) add('lod-part-missing', 'check', `${l.name} lacks ${lost.join(', ')}`);
  }

  // Side by side with the game's damage model: a drawn model smaller than it lacks geometry the game has.
  let drawnBox: Box | null = null;
  let anyPlaced = false;
  for (const n of drawn) {
    anyPlaced ||= placed(n);
    if (base(n.name!) !== 'aerial') drawnBox = meshBox(n, drawnBox);
  }
  let dmBox: Box | null = null;
  for (const d of dm) {
    anyPlaced ||= placed(d);
    dmBox = meshBox(d, dmBox);
  }
  if (drawnBox && dmBox && !anyPlaced) {
    const over: string[] = [];
    const axes = ['x', 'y', 'z'];
    for (let a = 0; a < 3; a++) {
      const size = Math.max(dmBox[a + 3] - dmBox[a], 0.01);
      const tol = Math.max(0.3, 0.1 * size);
      // A ship's hull under the waterline is no drawn part in every game (WT cuts it): its damage model reaches below.
      if (drawnBox[a] - dmBox[a] > tol && !(side === 'sea' && a === 1)) over.push(`-${axes[a]} ${(drawnBox[a] - dmBox[a]).toFixed(2)} m`);
      if (dmBox[a + 3] - drawnBox[a + 3] > tol) over.push(`+${axes[a]} ${(dmBox[a + 3] - drawnBox[a + 3]).toFixed(2)} m`);
    }
    if (over.length) add('smaller-than-damage-model', 'missing', `the game's damage model reaches past the drawn model: ${over.join(', ')}`);
  }
  return out;
}

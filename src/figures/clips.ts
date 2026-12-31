/**
 * A figure's movements from a local model pack (`<unit>.clips.glb`): glTF animations on the skeleton's joints, joined
 * by the joints' names. Optional in every way: a unit without clips, an ability without one, or a clip that does not
 * move falls back to a more general clip and at last to the built movement (`personRig.ts`) - never to a still figure.
 *
 * Imports nothing, so a worker can read a pack's clips.
 */

/** Numbers a joint has in a key: rotation (x y z w), translation (x y z). */
export const KEY_FLOATS = 7;

export interface Clip {
  name: string;
  seconds: number;
  keys: number;
  joints: string[];
  /** keys x joints x `KEY_FLOATS`, evenly spaced over `seconds`. */
  data: Float32Array;
  /** What the file itself says of it (`extras`): a file shared by many figures, whose entries name no clips. */
  facts?: ClipFacts;
}

interface Gltf {
  nodes?: { name?: string; rotation?: number[]; translation?: number[] }[];
  animations?: { name?: string; extras?: { loop?: unknown; speed?: unknown; layer?: unknown }; channels: { sampler: number; target: { node?: number; path: string } }[]; samplers: { input: number; output: number; interpolation?: string }[] }[];
  accessors?: { bufferView?: number; byteOffset?: number; componentType: number; count: number; type: string; normalized?: boolean }[];
  bufferViews?: { byteOffset?: number; byteLength: number; byteStride?: number }[];
}

const GLB = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;
/** The most keys a second a clip is kept with, and the most of one clip. */
export const CLIP_FPS = 15;
const MOST_KEYS = 256;

/** The clips of a `.clips.glb`, each at `fps` keys a second. Throws on a file that is no glb. */
export function readClips(file: ArrayBuffer, fps = CLIP_FPS): Clip[] {
  return readClipFile(file, fps).clips;
}

/** A `.clips.glb` with its own joints: their names and how high the first of them (the pelvis) stands at rest, metres. */
export function readClipFile(file: ArrayBuffer, fps = CLIP_FPS): { clips: Clip[]; joints: string[]; hip: number } {
  const v = new DataView(file);
  if (file.byteLength < 20 || v.getUint32(0, true) !== GLB) throw new Error('not a glb');
  let gltf: Gltf | null = null;
  let bin = -1;
  for (let at = 12; at + 8 <= file.byteLength; ) {
    const length = v.getUint32(at, true);
    const kind = v.getUint32(at + 4, true);
    if (at + 8 + length > file.byteLength) throw new Error('a glb cut short');
    if (kind === JSON_CHUNK) gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(file, at + 8, length))) as Gltf;
    else if (kind === BIN_CHUNK) bin = at + 8;
    at += 8 + length;
  }
  if (!gltf || bin < 0) return { clips: [], joints: [], hip: 0 };
  const g = gltf;
  const floats = (i: number, width: number): Float32Array | null => {
    const a = g.accessors?.[i];
    const view = a?.bufferView === undefined ? undefined : g.bufferViews?.[a.bufferView];
    // Floats, or 16 bit numbers standing for -1..1 (rotations: half the size, a turn exact to 0.004 degrees).
    const short = a?.componentType === 5122 && a.normalized === true;
    if (!a || !view || (a.componentType !== 5126 && !short)) return null;
    const size = short ? 2 : 4;
    const step = view.byteStride ?? size * width;
    const from = bin + (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
    if (a.count > 0 && from + (a.count - 1) * step + size * width > file.byteLength) return null;
    const out = new Float32Array(a.count * width);
    for (let k = 0; k < a.count; k++) for (let j = 0; j < width; j++) out[k * width + j] = short ? Math.max(-1, v.getInt16(from + k * step + 2 * j, true) / 32767) : v.getFloat32(from + k * step + 4 * j, true);
    return out;
  };
  const out: Clip[] = [];
  for (const a of g.animations ?? []) {
    const tracks: { node: number; path: string; time: Float32Array; value: Float32Array; width: number; step: boolean }[] = [];
    for (const c of a.channels) {
      const s = a.samplers[c.sampler];
      const width = c.target.path === 'rotation' ? 4 : c.target.path === 'translation' ? 3 : 0;
      if (!s || !width || c.target.node === undefined || !g.nodes?.[c.target.node]?.name) continue;
      const time = floats(s.input, 1);
      const value = floats(s.output, width);
      if (!time?.length || !value || value.length !== time.length * width) continue;
      tracks.push({ node: c.target.node, path: c.target.path, time, value, width, step: s.interpolation === 'STEP' });
    }
    if (!a.name || !tracks.length) continue;
    const seconds = Math.max(...tracks.map((t) => t.time[t.time.length - 1]));
    const nodes = [...new Set(tracks.map((t) => t.node))].sort((x, y) => x - y);
    const keys = seconds > 0 ? Math.min(MOST_KEYS, Math.max(2, Math.ceil(seconds * fps) + 1)) : 1;
    const data = new Float32Array(keys * nodes.length * KEY_FLOATS);
    for (const [j, node] of nodes.entries()) {
      const rest = [...(g.nodes![node].rotation ?? [0, 0, 0, 1]), ...(g.nodes![node].translation ?? [0, 0, 0])];
      const mine = tracks.filter((t) => t.node === node);
      for (let k = 0; k < keys; k++) {
        const at = (k * nodes.length + j) * KEY_FLOATS;
        data.set(rest, at);
        for (const t of mine) sample(t, keys > 1 ? (seconds * k) / (keys - 1) : 0, data, at + (t.width === 4 ? 0 : 4));
      }
    }
    const x = a.extras;
    const facts: ClipFacts | undefined = x && { seconds, loop: x.loop === true, ...(typeof x.speed === 'number' && x.speed > 0 ? { speed: x.speed } : {}), ...(x.layer === true ? { layer: true } : {}) };
    out.push({ name: a.name, seconds, keys, joints: nodes.map((n) => g.nodes![n].name!), data, ...(facts ? { facts } : {}) });
  }
  return { clips: out, joints: (g.nodes ?? []).map((n) => n.name ?? ''), hip: g.nodes?.[0]?.translation?.[1] ?? 0 };
}

/** Between two keys the short way round, straight and made a unit again: at 15 keys a second no eye sees the arc. */
function blend(a: ArrayLike<number>, ai: number, b: ArrayLike<number>, bi: number, f: number, width: number, out: Float32Array, at: number): void {
  let sign = 1;
  if (width === 4 && a[ai] * b[bi] + a[ai + 1] * b[bi + 1] + a[ai + 2] * b[bi + 2] + a[ai + 3] * b[bi + 3] < 0) sign = -1;
  let l = 0;
  for (let j = 0; j < width; j++) {
    out[at + j] = a[ai + j] * (1 - f) + sign * b[bi + j] * f;
    l += out[at + j] * out[at + j];
  }
  if (width === 4 && l > 0) for (let j = 0; j < 4; j++) out[at + j] /= Math.sqrt(l);
}

function sample(t: { time: Float32Array; value: Float32Array; width: number; step: boolean }, at: number, out: Float32Array, to: number): void {
  let i = 0;
  while (i + 1 < t.time.length && t.time[i + 1] <= at) i++;
  const next = Math.min(i + 1, t.time.length - 1);
  const span = t.time[next] - t.time[i];
  const f = t.step || span <= 0 ? 0 : Math.min(1, Math.max(0, (at - t.time[i]) / span));
  blend(t.value, i * t.width, t.value, next * t.width, f, t.width, out, to);
}

/** The joints at `t` seconds into a clip (`KEY_FLOATS` each); round and round for a `loop`, else held at its end. */
export function poseAt(c: Clip, t: number, loop: boolean, out: Float32Array = new Float32Array(c.joints.length * KEY_FLOATS)): Float32Array {
  const s = c.seconds > 0 ? (loop ? ((t % c.seconds) + c.seconds) % c.seconds : Math.min(c.seconds, Math.max(0, t))) : 0;
  const k = c.seconds > 0 ? (s / c.seconds) * (c.keys - 1) : 0;
  const i = Math.min(c.keys - 1, Math.floor(k));
  const next = Math.min(c.keys - 1, i + 1);
  const row = c.joints.length * KEY_FLOATS;
  for (let j = 0; j < row; j += KEY_FLOATS) {
    blend(c.data, i * row + j, c.data, next * row + j, k - i, 4, out, j);
    blend(c.data, i * row + j + 4, c.data, next * row + j + 4, k - i, 3, out, j + 4);
  }
  return out;
}

/** Whether anything in a clip moves: a single pose played as a run would be a figure sliding along stiff. */
export function moves(c: Clip): boolean {
  const row = c.joints.length * KEY_FLOATS;
  for (let i = row; i < c.data.length; i++) if (Math.abs(c.data[i] - c.data[i % row]) > 1e-3) return true;
  return false;
}

export type Doing = 'idle' | 'walk' | 'run' | 'attack' | 'stun' | 'death' | 'cast' | 'channel';

/** The names to look for, the most fitting first. */
function wanted(doing: Doing, ability: string): string[] {
  switch (doing) {
    case 'channel': return [`channel:${ability}`, 'channel', `cast:${ability}`, 'cast'];
    case 'cast': return [`cast:${ability}`, 'cast'];
    case 'walk': return ['walk', 'run'];
    case 'run': return ['run', 'walk'];
    default: return [doing];
  }
}

/** The clip for what a hero does; null: none that moves, the built movement is drawn. */
export function clipFor(clips: readonly Clip[], doing: Doing, ability = ''): Clip | null {
  for (const name of wanted(doing, ability)) {
    const c = clips.find((x) => x.name === name);
    if (c && moves(c)) return c;
  }
  return null;
}

/** What a unit's entry in `model-pack.json` says of its clips (format 1, or 2: a `skin`); undefined where it says none we read. */
export interface ClipIndex {
  file: string;
  /** Format 2: the file of this figure's joints and weights; the clips' file is every person's of the pack and says itself what is in it. */
  skin?: string;
  names: Record<string, ClipFacts>;
  /** The joint of the figure's right hand: what it holds goes there, by the item's own place for that hand (`HandSocket`). */
  hand?: string;
}

/** Where an item's own frame has the hand that holds it: the joint's place (metres), its y axis (`forward`) and its z axis (`up`). */
export interface HandSocket {
  at: number[];
  forward: number[];
  up: number[];
}

/** A unit's `sockets.handR` as the index carries it; undefined for none. */
export function handSocket(x: unknown): HandSocket | undefined {
  const h = (x as { handR?: Partial<HandSocket> } | null | undefined)?.handR;
  const three = (v: unknown): v is number[] => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
  return h && three(h.at) && three(h.forward) && three(h.up) ? { at: h.at, forward: h.forward, up: h.up } : undefined;
}

export interface ClipFacts {
  seconds: number;
  loop: boolean;
  /** Seconds into it where the attack or the cast goes off. */
  eventAt?: number;
  /** It moves only the joints it has keys for; the others keep what they do (a cast while running). */
  layer?: boolean;
  /** The speed a run was made for, m/s. */
  speed?: number;
  /** How a death ends: lying (also where it does not say), still upright or under the ground (the built lying body follows), or dropped from a flier's height. */
  end?: 'lies' | 'stands' | 'sinks' | 'falls';
}

const ENDS: readonly unknown[] = ['lies', 'stands', 'sinks', 'falls'];

export function clipIndex(x: unknown): ClipIndex | undefined {
  if (!x || typeof x !== 'object') return undefined;
  const c = x as { format?: unknown; file?: unknown; names?: unknown; skin?: unknown; hand?: unknown };
  const named = (f: unknown, end: RegExp): f is string => typeof f === 'string' && !/[\\/]|\.\./.test(f) && end.test(f);
  if (c.format === 2) return named(c.file, /\.clips\.glb$/i) && named(c.skin, /\.skin\.glb$/i) ? { file: c.file, skin: c.skin, names: {} } : undefined;
  if (c.format !== 1 || typeof c.file !== 'string' || /[\\/]|\.\./.test(c.file) || !/\.clips\.glb$/i.test(c.file) || !c.names || typeof c.names !== 'object') return undefined;
  const names: ClipIndex['names'] = {};
  for (const [name, v] of Object.entries(c.names as Record<string, { seconds?: unknown; loop?: unknown; eventAt?: unknown; layer?: unknown; speed?: unknown; end?: unknown } | null>)) {
    if (typeof v?.seconds !== 'number' || !(v.seconds > 0)) continue;
    const at = v.eventAt;
    names[name] = { seconds: v.seconds, loop: v.loop === true, ...(typeof at === 'number' && at >= 0 && at <= v.seconds ? { eventAt: at } : {}), ...(v.layer === true ? { layer: true } : {}), ...(typeof v.speed === 'number' && v.speed > 0 ? { speed: v.speed } : {}), ...(ENDS.includes(v.end) ? { end: v.end as ClipFacts['end'] } : {}) };
  }
  return Object.keys(names).length ? { file: c.file, names, ...(typeof c.hand === 'string' && c.hand ? { hand: c.hand } : {}) } : undefined;
}

/** Ability id -> the address of its icon, from every pack installed; the first pack's where two have one. */
const icons = new Map<string, string>();
/** Ability or item id -> what it is beside a cast ability (`iconKinds`): an item, a toggle, one shown on the map. */
const kinds = new Map<string, IconKind>();
/** The id of a pack's plain sign, for what the game has no picture for (`icons/_sign.webp`). */
export const SIGN_ICON = '_sign';

export type IconKind = 'item' | 'toggle' | 'map';

export function setPackIcons(packs: readonly { game: string; icons?: Record<string, string>; iconKinds?: Record<string, IconKind> }[], route: string): void {
  icons.clear();
  kinds.clear();
  for (const p of packs) {
    for (const id of Object.keys(p?.icons ?? {})) if (!icons.has(id)) icons.set(id, `${route}/icon/${encodeURIComponent(p.game)}/${encodeURIComponent(id)}`);
    for (const [id, k] of Object.entries(iconKindIndex(p?.iconKinds))) if (!kinds.has(id)) kinds.set(id, k);
  }
}

/** An ability's or item's icon; a pack's plain sign where it has none; undefined: no pack has either, its name stands alone. */
export function abilityIcon(id: string): string | undefined {
  return icons.get(id) ?? icons.get(SIGN_ICON);
}

/** What an ability or item is beside a cast one; undefined: a cast ability (or not said). */
export function iconKind(id: string): IconKind | undefined {
  return kinds.get(id);
}

/** The ids every pack names as toggles: their on and off come from the recording's `modifier` rows (`match/toggles.ts`). */
export function toggleIds(): string[] {
  return [...kinds].filter(([, k]) => k === 'toggle').map(([id]) => id);
}

/** A pack's `iconKinds`: id -> item, toggle or map; anything else left out. */
export function iconKindIndex(x: unknown): Record<string, IconKind> {
  if (!x || typeof x !== 'object') return {};
  return Object.fromEntries(Object.entries(x as Record<string, unknown>).filter((e): e is [string, IconKind] => /^[\w-]+$/.test(e[0]) && (e[1] === 'item' || e[1] === 'toggle' || e[1] === 'map')));
}

/** A pack's ability icons (`icons`): the files inside its own folder `icons`, by the ability's id. */
export function iconIndex(x: unknown): Record<string, string> {
  if (!x || typeof x !== 'object') return {};
  return Object.fromEntries(Object.entries(x as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string' && /^icons\/[\w-]+\.(png|webp)$/.test(e[1])));
}

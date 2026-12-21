import { describe, expect, it } from 'vitest';
import { abilityIcon, clipFor, clipIndex, iconIndex, iconKind, iconKindIndex, setPackIcons, toggleIds, KEY_FLOATS, moves, poseAt, readClips, type Clip } from './clips';

/** A made-up two-joint crane, Tilda: its arm turns about y, its base slides. */
function glb(animations: { name: string; seconds: number; turn: number }[], short = false): ArrayBuffer {
  const bytes: number[] = [];
  const accessors: object[] = [];
  const bufferViews: object[] = [];
  const add = (v: number[], width: number) => {
    const small = short && width === 4;
    const f = small ? Int16Array.from(v, (x) => Math.round(x * 32767)) : Float32Array.from(v);
    bufferViews.push({ buffer: 0, byteOffset: bytes.length, byteLength: f.byteLength });
    accessors.push({ bufferView: bufferViews.length - 1, componentType: small ? 5122 : 5126, ...(small ? { normalized: true } : {}), count: v.length / width, type: width === 4 ? 'VEC4' : width === 3 ? 'VEC3' : 'SCALAR' });
    bytes.push(...new Uint8Array(f.buffer));
    return accessors.length - 1;
  };
  const anims = animations.map((a) => {
    const input = add([0, a.seconds], 1);
    const turn = add([0, 0, 0, 1, 0, Math.sin(a.turn / 2), 0, Math.cos(a.turn / 2)], 4);
    const slide = add([0, 0, 0, a.turn ? 2 : 0, 0, 0], 3);
    return { name: a.name, channels: [{ sampler: 0, target: { node: 1, path: 'rotation' } }, { sampler: 1, target: { node: 0, path: 'translation' } }], samplers: [{ input, output: turn }, { input, output: slide }] };
  });
  let json = JSON.stringify({ asset: { version: '2.0' }, nodes: [{ name: 'base' }, { name: 'arm', translation: [0, 3, 0] }], animations: anims, accessors, bufferViews, buffers: [{ byteLength: bytes.length }] });
  while (json.length % 4) json += ' ';
  const out = new ArrayBuffer(12 + 8 + json.length + 8 + bytes.length);
  const v = new DataView(out);
  [0x46546c67, 2, out.byteLength, json.length, 0x4e4f534a].forEach((x, i) => v.setUint32(4 * i, x, true));
  new Uint8Array(out).set(new TextEncoder().encode(json), 20);
  v.setUint32(20 + json.length, bytes.length, true);
  v.setUint32(24 + json.length, 0x004e4942, true);
  new Uint8Array(out).set(bytes, 28 + json.length);
  return out;
}

const names = (list: string[], still: string[] = []): Clip[] => readClips(glb(list.map((name) => ({ name, seconds: 1, turn: still.includes(name) ? 0 : 1 }))));

describe('a figure\'s clips', () => {
  it('reads joints by name and keeps few keys', () => {
    const [c] = readClips(glb([{ name: 'run', seconds: 2, turn: Math.PI / 2 }]), 5);
    expect([c.name, c.seconds, c.keys, c.joints]).toEqual(['run', 2, 11, ['base', 'arm']]);
    const half = poseAt(c, 1, false);
    expect(half[4]).toBeCloseTo(1);
    // The arm: an eighth turn, a unit rotation, at its own place on the base.
    expect(2 * Math.asin(half[KEY_FLOATS + 1])).toBeCloseTo(Math.PI / 4, 3);
    expect(Math.hypot(...half.subarray(KEY_FLOATS, KEY_FLOATS + 4))).toBeCloseTo(1);
    expect([...half.subarray(KEY_FLOATS + 4)]).toEqual([0, 3, 0]);
  });

  it('reads rotations of 16 bits as those of floats', () => {
    const clip = [{ name: 'run', seconds: 2, turn: Math.PI / 2 }];
    const [a, b] = [readClips(glb(clip))[0], readClips(glb(clip, true))[0]];
    expect(moves(b)).toBe(true);
    for (let i = 0; i < a.data.length; i++) expect(b.data[i]).toBeCloseTo(a.data[i], 4);
  });

  it('goes round for a loop and holds its end otherwise', () => {
    const [c] = names(['run']);
    expect([...poseAt(c, 1.25, true)]).toEqual([...poseAt(c, 0.25, true)]);
    expect([...poseAt(c, 9, false)]).toEqual([...poseAt(c, 1, false)]);
  });

  it('falls back from the ability to the general clip, then to the built movement', () => {
    const clips = names(['run', 'cast', 'cast:ember_ring']);
    expect(clipFor(clips, 'cast', 'ember_ring')?.name).toBe('cast:ember_ring');
    expect(clipFor(clips, 'cast', 'lamp_oil')?.name).toBe('cast');
    expect(clipFor(clips, 'channel', 'ember_ring')?.name).toBe('cast:ember_ring');
    expect(clipFor(clips, 'walk')?.name).toBe('run');
    expect(clipFor(clips, 'stun')).toBeNull();
    expect(clipFor([], 'run')).toBeNull();
  });

  it('never plays a clip that stands still', () => {
    const clips = names(['walk', 'run'], ['run']);
    expect(clips.map(moves)).toEqual([true, false]);
    expect(clipFor(clips, 'run')?.name).toBe('walk');
    expect(clipFor(names(['run'], ['run']), 'run')).toBeNull();
  });

  it('finds an ability icon in the first pack that has one', () => {
    setPackIcons([{ game: 'a' }, { game: 'b c', icons: { ember_ring: 'icons/1.png' } }, { game: 'd', icons: { ember_ring: 'icons/2.png' } }], '/r');
    expect([abilityIcon('ember_ring'), abilityIcon('lamp_oil')]).toEqual(['/r/icon/b%20c/ember_ring', undefined]);
    setPackIcons([], '/r');
    expect(abilityIcon('ember_ring')).toBeUndefined();
  });

  it('every cast shows a sign: its own icon, else the pack\'s plain sign; items and toggles said', () => {
    setPackIcons([{ game: 'm', icons: { ember_ring: 'icons/e.webp', _sign: 'icons/_sign.webp', item_lamp: 'icons/lamp.webp' }, iconKinds: { item_lamp: 'item', windrunner_windrun: 'toggle', ward: 'map' } }], '/r');
    expect(abilityIcon('ember_ring')).toBe('/r/icon/m/ember_ring');
    expect(abilityIcon('firework')).toBe('/r/icon/m/_sign');
    expect([iconKind('item_lamp'), iconKind('windrunner_windrun'), iconKind('ward'), iconKind('ember_ring')]).toEqual(['item', 'toggle', 'map', undefined]);
    expect(toggleIds()).toEqual(['windrunner_windrun']);
    expect(iconKindIndex({ a: 'item', b: 'spell', '../c': 'toggle', d: 3 })).toEqual({ a: 'item' });
    setPackIcons([], '/r');
    expect([abilityIcon('firework'), toggleIds()]).toEqual([undefined, []]);
  });

  it('refuses what is no pack file, and files outside the pack', () => {
    expect(() => readClips(new ArrayBuffer(64))).toThrow('not a glb');
    expect(() => readClips(glb([{ name: 'run', seconds: 1, turn: 1 }]).slice(0, -8))).toThrow('cut short');
    const ok = { format: 1, file: 'tilda.clips.glb', names: { run: { seconds: 1, loop: true, speed: 3 }, cast: { seconds: 1, eventAt: 3, layer: true, speed: 0 }, bad: { seconds: 0 } } };
    expect(clipIndex(ok)).toEqual({ file: 'tilda.clips.glb', names: { run: { seconds: 1, loop: true, speed: 3 }, cast: { seconds: 1, loop: false, layer: true } } });
    for (const x of [{ ...ok, file: '../x.clips.glb' }, { ...ok, format: 2 }, { ...ok, names: {} }, null]) expect(clipIndex(x)).toBeUndefined();
    expect(iconIndex({ ember_ring: 'icons/ember_ring.png', out: '../x.png', far: 'http://x/y.png' })).toEqual({ ember_ring: 'icons/ember_ring.png' });
  });
});

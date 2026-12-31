import { describe, expect, it } from 'vitest';
import { shownAt, type AbilityFacts } from '../match/abilityShown';
import type { Use } from '../match/abilityUses';
import type { Doings } from '../match/doings';
import { strongColour } from '../figures/iconColour';
import { PacketWriter, SECTION, writeAbilityFx } from './native/framePacket';
import { AbilityFx, HIT_S, RANGE_S, type AbilityFxDraw, type FxView } from './abilityFx';
import { FX_AIR, FX_FLOATS, FX_GROUND, FX_LOOK, FX_UNIFORM_FLOATS, FX_WGSL, SHARED, fxGlslFs, fxGlslVs, fxUniforms, toWgsl } from './abilityFxShaders';

const OWN = [0.9, 0.3, 0.1] as const;
const SIDE = [0.2, 0.4, 0.9] as const;
const facts: AbilityFacts = { name: 'Gear Ring', castRange: 8, duration: 4, area: { shape: 'circle', at: 'point', radius: 2 } };
const use = (more: Partial<Use> = {}): Use => ({ person: 0, row: 3, time: 10, start: 9, ability: 'gear_ring', kind: 'ability', level: 1, target: '', placeRow: -1, at: [5, 0, 0], ...more });
const none: Doings = { begun: new Map(), channelEnds: new Map(), swings: new Map(), objects: [], longest: 0, hits: new Map(), hasSwings: false };

/** Person 0 stood at 0 and is at x = 1 now, person 1 ("foe") at x = 4. */
const view = (t: number, more: Partial<FxView> & { facts?: AbilityFacts; use?: Use } = {}): FxView => ({
  t, shown: shownAt([more.use ?? use()], t, () => more.facts ?? facts), doings: none, metre: 1, scale: 1, eye: [0, 30, 30], dpr: 1,
  body: () => 1, now: (p) => (p === 0 ? [1, 0, 0] : p === 1 ? [4, 0, 0] : null), aimed: (s) => s.use.at ?? null, then: () => [0, 0, 0], person: (n) => (n === 'foe' ? 1 : -1), match: (row) => (row < 100 ? 0 : 1),
  colour: () => OWN, side: () => SIDE, says: (id) => ({ name: id.replaceAll('_', ' ') }), mine: () => true, ranges: 'all', followed: null, rings: true, targets: true, effects: true, ...more,
});
interface Inst { x: number; y: number; z: number; kind: number; d: number[]; a: number; b: number; c: number; age: number; fill: number; rgb: number[]; alpha: number; look: number; px: number; dash: number }
const read = (v: Float32Array, n: number): Inst[] =>
  Array.from({ length: n }, (_, i) => {
    const f = [...v.subarray(i * FX_FLOATS, (i + 1) * FX_FLOATS)].map((x) => Math.round(x * 1e4) / 1e4);
    return { x: f[0], y: f[1], z: f[2], kind: f[3], d: f.slice(4, 7), a: f[7], b: f[8], c: f[9], age: f[10], fill: f[11], rgb: f.slice(12, 15), alpha: f[15], look: f[16], px: f[18], dash: f[19] };
  });
const all = (d: AbilityFxDraw | null) => {
  // Not a number anywhere: nothing would be drawn of it (one ball of smoke stood at none, 2026-12-31).
  if (d) for (const [v, n] of [[d.ground, d.groundCount], [d.air, d.airCount]] as const) expect(v.subarray(0, n * FX_FLOATS).every(Number.isFinite)).toBe(true);
  return { ground: d ? read(d.ground, d.groundCount) : [], air: d ? read(d.air, d.airCount) : [] };
};
const at = (t: number, more: Parameters<typeof view>[1] = {}) => all(new AbilityFx().build(view(t, more)));

describe('flames seen from above', () => {
  it('lean up the picture, or they would be a line without width (2026-12-31, the app\'s test on a card without one)', () => {
    for (const code of [FX_WGSL, fxGlslVs(true)]) expect(code).toMatch(/\+ up \* smoothstep\(0\.5, 1\.0, abs\(away\.y\)\)\)/);
  });
});

describe('a large hero', () => {
  it('has a glow as large as they are, out of their body towards the eye: it is not hidden in it', () => {
    const glow = (body: number) => at(9.5, { body: () => body }).air.find((x) => x.kind === FX_AIR.glow)!;
    expect(glow(3).a).toBeCloseTo(3 * glow(1).a, 3);
    expect(glow(3).b).toBeCloseTo(3 * glow(1).b, 3);
    expect(glow(1).b).toBeGreaterThan(0);
    // A small one is not smaller, a tower not a wall of light.
    expect(glow(0.3).a).toBe(glow(1).a);
    expect(glow(40).a).toBeLessThan(6 * glow(1).a);
    expect(FX_WGSL).toContain('- away * out;');
    expect(fxGlslVs(true)).toContain('- away * outBy;');
  });
});

describe('the ground an ability covers', () => {
  it('the area and the range are two things: one where it lands in its own colour, one round the hero, dotted, in the side\'s', () => {
    const [area, range] = at(10.2).ground;
    expect(area).toMatchObject({ kind: FX_GROUND.circle, x: 5, a: 2, dash: 0, rgb: [...OWN] });
    expect(area.fill).toBeGreaterThan(0.1);
    expect(range).toMatchObject({ kind: FX_GROUND.circle, x: 0, a: 8, fill: 0, dash: 2, rgb: [...SIDE], look: FX_LOOK.none });
  });

  it('is drawn round as the cast goes on, with no fill until it goes off, and is there until it ends', () => {
    const [area] = at(9.5).ground;
    expect(area.d[1]).toBeCloseTo(0.5);
    expect(area.fill).toBe(0);
    expect(at(13.9).ground[0].d[1]).toBe(1);
    expect(at(14.1).ground).toEqual([]);
  });

  it('the range goes a moment after the cast, one over the whole map is no ring, and it is whose was asked for', () => {
    const rings = (t: number, more: Parameters<typeof view>[1] = {}) => at(t, more).ground.filter((g) => g.dash === 2).length;
    expect(rings(10 + RANGE_S + 0.1)).toBe(0);
    expect(rings(10.2, { facts: { ...facts, castRange: 90000 } })).toBe(0);
    expect(rings(10.2, { ranges: 'off' })).toBe(0);
    expect(rings(10.2, { ranges: 'followed', followed: 1 })).toBe(0);
    expect(rings(10.2, { ranges: 'followed', followed: 0 })).toBe(1);
  });

  it('what lasts round a hero goes with them, what is over at once stays', () => {
    const self = (duration?: number): AbilityFacts => ({ area: { shape: 'circle', at: 'self', radius: 3 }, duration });
    expect(at(10.2, { facts: self(5) }).ground[0].x).toBe(1);
    expect(at(10.2, { facts: self() }).ground[0].x).toBe(0);
  });

  it('is not filled by the camera of whoever plays it: the shader takes the fill away where the picture\'s own eye is in it', () => {
    const wide: AbilityFacts = { ...facts, area: { shape: 'circle', at: 'point', radius: 10 } };
    expect(at(10.2, { facts: wide, eye: [5, 5, 5] }).ground).toEqual(at(10.2, { facts: wide, eye: [5, 20, 20] }).ground);
    for (const code of [FX_WGSL, fxGlslVs(false)]) expect(code).toMatch(/smoothstep\(0\.65, 0\.85, reach \/ max\(length\(heart\), /);
  });

  it('a ring closes in on whom it hit', () => {
    const doings: Doings = { ...none, hits: new Map([[0, [{ time: 10.1, ability: 'gear_ring', target: 'foe', match: 0 }]]]) };
    const ring = (t: number) => at(t, { doings }).ground.find((g) => g.x === 4);
    expect(ring(10.05)).toBeUndefined();
    expect(ring(10.2)!.a).toBeLessThan(ring(10.11)!.a);
    expect(ring(10.1 + HIT_S + 0.05)).toBeUndefined();
    // Another match loaded with this one: its hit at the same moment is not theirs.
    expect(at(10.2, { doings, use: use({ row: 103 }) }).ground.find((g) => g.x === 4)).toBeUndefined();
  });
});

describe('the effects', () => {
  it('a glow at the hero who casts, a burst as wide as the area where it lands', () => {
    const cast = at(9.8).air;
    expect(cast.map((x) => x.kind)).toEqual([FX_AIR.glow]);
    expect(cast[0].x).toBe(1);
    const lands = at(10.05, { facts: { ...facts, duration: undefined } }).air;
    expect(lands.find((x) => x.kind === FX_AIR.burst)).toMatchObject({ x: 5, a: 1.9 });
  });

  it('one with no place and no target shows at who used it', () => {
    const { ground, air } = at(10.05, { facts: { name: 'Quick Step' }, use: use({ at: undefined }) });
    expect(ground).toEqual([]);
    expect(air.find((x) => x.kind === FX_AIR.burst)).toMatchObject({ x: 1, a: 1.1 });
  });

  it('a beam to whom it hit, unless it is recorded flying there', () => {
    const u = use({ target: 'foe', at: undefined });
    const beams = (doings: Doings) => at(10.05, { use: u, doings }).air.filter((x) => x.kind === FX_AIR.beam && x.dash === 0);
    expect(beams(none)).toHaveLength(1);
    expect(beams(none)[0]).toMatchObject({ x: 1, d: [4, 1.1, 0] });
    const flying: Doings = { ...none, longest: 1, objects: [{ person: 0, row: 4, ability: 'gear_ring', effect: false, from: 10, to: 11, path: [10, 0, 0, 0, 11, 4, 0, 0] }] };
    expect(beams(flying).every((x) => x.d[0] < 1)).toBe(true);
    // One flying in another match loaded with this one is no reason.
    expect(beams({ ...flying, objects: [{ ...flying.objects[0], row: 104 }] }).some((x) => x.d[0] === 4)).toBe(true);
  });

  it('a flying thing trails back the way it came, brightest at its head, and bursts where it ends', () => {
    const doings: Doings = { ...none, longest: 2, objects: [{ person: 0, row: 0, ability: 'gust', effect: false, from: 20, to: 22, path: [20, 0, 0, 0, 22, 20, 0, 0] }] };
    const { air } = at(21, { doings });
    const trail = air.filter((x) => x.kind === FX_AIR.beam).sort((a, b) => a.x - b.x);
    expect(trail[0].x).toBeCloseTo(7);
    expect(trail.at(-1)!.d[0]).toBeCloseTo(10);
    expect(trail.map((x) => x.alpha)).toEqual([...trail.map((x) => x.alpha)].sort((a, b) => a - b));
    expect(air.find((x) => x.kind === FX_AIR.glow)!.x).toBeCloseTo(10);
    expect(at(22.1, { doings }).air).toMatchObject([{ kind: FX_AIR.burst, x: 20 }]);
  });

  it('smoke covers the area, fire stands on it, both inside its edge', () => {
    const named = (name: string, more: Parameters<typeof view>[1] = {}) => at(11.7, { says: () => ({ name }), use: use({ ability: name.toLowerCase().replaceAll(' ', '_') }), ...more }).air;
    const wide: AbilityFacts = { ...facts, area: { shape: 'circle', at: 'point', radius: 9 } };
    for (const x of named('Smoke Veil', { facts: wide }).filter((y) => y.kind === FX_AIR.smoke)) expect(Math.hypot(x.x - 5, x.z) + x.a).toBeLessThanOrEqual(9.01);
    expect(named('Smoke Veil').filter((x) => x.kind === FX_AIR.smoke)).toHaveLength(1);
    const flames = named('Ember Floor').filter((x) => x.kind === FX_AIR.flame);
    expect(flames.length).toBeGreaterThan(3);
    for (const x of flames) expect(Math.hypot(x.x - 5, x.z)).toBeLessThanOrEqual(2);
  });

  it('switched off: the plain areas and the line to the target stay', () => {
    const off = at(10.05, { effects: false, use: use({ target: 'foe' }) });
    expect(off.ground[0].look).toBe(FX_LOOK.none);
    expect(off.air).toHaveLength(1);
    expect(off.air[0]).toMatchObject({ kind: FX_AIR.beam, dash: 1 });
  });

  it('the furthest first', () => {
    const { air } = at(10.05, { use: use({ target: 'foe' }), eye: [-20, 1, 0] });
    const far = air.map((x) => Math.hypot(x.x + 20, x.y - 1, x.z));
    expect(far).toEqual([...far].sort((a, b) => b - a));
  });
});

describe('from frame to frame', () => {
  it('shows the same picture at the same moment, whatever was shown before', () => {
    const fx = new AbilityFx();
    for (const t of [13, 9.2, 10.4]) fx.build(view(t));
    expect(all(fx.build(view(10.4)))).toEqual(at(10.4));
  });

  it('keeps its arrays, and holds as many as there are', () => {
    const fx = new AbilityFx();
    const many = (t: number) => view(t, { shown: Array.from({ length: 200 }, (_, i) => shownAt([use({ row: i })], t, () => facts)[0]) });
    const first = fx.build(many(10.2))!;
    expect(first.groundCount).toBe(400);
    const [ground, air] = [first.ground, first.air];
    const next = fx.build(many(10.3))!;
    expect(next.ground).toBe(ground);
    expect(next.air).toBe(air);
    expect(next).toBe(first);
    expect(fx.build(view(50))).toBeNull();
  });
});

describe('the shaders', () => {
  it('the WGSL is the GLSL of the look, rewritten: no GLSL words are left', () => {
    const w = toWgsl(SHARED);
    expect(w).not.toMatch(/^\s*(float|vec[234]) /m);
    expect(w.match(/^fn /gm)).toHaveLength(SHARED.match(/^(float|vec4) \w+\(/gm)!.length);
    expect(w).toContain('fn edgeOf(p: vec2f, s: vec4f) -> f32 {');
    expect(FX_WGSL).toContain(w);
    for (const air of [false, true]) expect(fxGlslFs(air)).toContain(SHARED);
    expect(SHARED).not.toContain('?');
  });

  it('every smoothstep runs upwards: the other way round is undefined', () => {
    for (const [, lo, hi] of SHARED.matchAll(/smoothstep\((-?[\d.]+), (-?[\d.]+),/g)) expect(Number(lo)).toBeLessThan(Number(hi));
  });

  it('take the instance as it is written', () => {
    for (const air of [false, true]) expect(fxGlslVs(air).match(/layout\(location = \d\) in vec4/g)).toHaveLength(FX_FLOATS / 4);
    const u = fxUniforms({ viewProjRel: Array(16).fill(1), proj: [0, 0, 0, 0, 0, 2], height: 500, cameraPos: [1, 2, 3], cameraForward: [0, 0, -1], perspective: true }, new Float32Array(FX_UNIFORM_FLOATS));
    expect([...u.subarray(16)]).toEqual([500, 1, 0, 0, 1, 2, 3, 0, 0, 0, -1, 0]);
  });
});

describe('the packet of the native viewport', () => {
  it('holds the counts, then the ground and what is over it, as many as there are', () => {
    const fx = new AbilityFx().build(view(10.1))!;
    const w = new PacketWriter();
    w.begin(1);
    writeAbilityFx(w, fx);
    const words = new Uint32Array(w.view().slice().buffer).slice(4);
    const n = (fx.groundCount + fx.airCount) * FX_FLOATS;
    expect(Array.from(words.slice(0, 4))).toEqual([SECTION.abilityFx, n + 2, fx.groundCount, fx.airCount]);
    const floats = new Float32Array(words.slice(4).buffer);
    expect(floats).toHaveLength(n);
    expect(floats.subarray(0, FX_FLOATS)).toEqual(fx.ground.subarray(0, FX_FLOATS));
    expect(floats.subarray(fx.groundCount * FX_FLOATS, (fx.groundCount + 1) * FX_FLOATS)).toEqual(fx.air.subarray(0, FX_FLOATS));
  });
  it('is not there without an ability', () => {
    const w = new PacketWriter();
    w.begin(1);
    writeAbilityFx(w, null);
    expect(w.view().byteLength).toBe(16);
  });
});

it("an icon's colour is its strongest one, grey none", () => {
  const px = [...Array(40).fill([90, 90, 90, 255]).flat(), ...Array(10).fill([20, 60, 180, 255]).flat()];
  expect(strongColour(px)).toMatch(/^rgb\(26 78 235\)$/);
  expect(strongColour(Array(40).fill([90, 90, 90, 255]).flat())).toBeNull();
});

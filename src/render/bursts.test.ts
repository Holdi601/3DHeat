import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { VertexBuffer } from '../race/geometry';
import type { AttributeColumn, Dataset } from '../state/types';
import { CUBE_STRIDE } from '../data/tracks';
import { blastPixels, blastRadius, blastReader, calibreIn, effectNumber, warThunderEffect } from '../data/blasts';
import { InstanceBatches } from '../figures/instances';
import { MotionModel } from '../figures/motion';
import { ALL_UP_TO, effectScopeOf, SCOPE_ALL, SCOPE_NONE, togetherSteps, type Together } from '../match/together';
import { EV_FIREBALL, EV_POP, EVENT_F32, EVENT_GLSL_VS, EVENT_WGSL, eventRange } from './gpuTracks/events';
import { gpuTrackStore } from './gpuTracks/store';
import { WeaponLayer } from './weapons';

/**
 * Bursts, in every game (2026-12-21: War Thunder replays full of explosions from the first second to the last, more so
 * with all of a map's matches loaded): each detonation once, as big as what burst, nothing for what did not, one
 * match's where many play together, and nothing of it hides what is behind it. All data here is made up.
 */

type Row = { t: number; ev: string; p?: number; m?: number; at?: [number, number, number]; pitch?: number; [col: string]: unknown };

function table(rows: Row[], o: { persons?: string[]; sessions?: number; units?: number } = {}): Dataset {
  rows = [...rows].sort((a, b) => a.t - b.t);
  const n = rows.length;
  const known = new Set(['t', 'ev', 'p', 'm', 'at', 'pitch']);
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((k) => !known.has(k));
  const cat = (name: string, values: string[]): AttributeColumn => {
    const labels = [...new Set(values)];
    return { name, kind: 'category', data: Uint32Array.from(values, (v) => labels.indexOf(v)), min: 0, max: labels.length - 1, categories: labels };
  };
  const attrs = cols.map((c) => {
    if (!rows.some((r) => typeof r[c] === 'number')) return cat(c, rows.map((r) => String(r[c] ?? '')));
    return { name: c, kind: 'number', data: Float32Array.from(rows, (r) => (r[c] === undefined ? NaN : Number(r[c]))), min: 0, max: 1 } as unknown as AttributeColumn;
  });
  const persons = o.persons ?? ['one'];
  return {
    id: 'bursts', name: 'bursts', count: n,
    px: Float32Array.from(rows, (r) => r.at?.[0] ?? 0), py: Float32Array.from(rows, (r) => r.at?.[1] ?? 1), pz: Float32Array.from(rows, (r) => r.at?.[2] ?? 0),
    time: Float32Array.from(rows, (r) => r.t), epochMs: null, lifetime: null, maxLifetimeGap: 0, personShared: null,
    yaw: new Float32Array(n), pitch: Float32Array.from(rows, (r) => r.pitch ?? 0),
    personId: Uint32Array.from(rows, (r) => r.p ?? 0), teamId: new Uint16Array(n), personLabels: persons, teamLabels: ['a'],
    sessionId: o.sessions ? Uint32Array.from(rows, (r) => r.m ?? 0) : null, sessionLabels: Array.from({ length: o.sessions ?? 0 }, (_, i) => `match ${i + 1}`),
    sessionRows: null, sessionStart: null, sessionEnd: null, personTeam: new Uint16Array(persons.length), personSlot: null, teamSizes: Uint32Array.of(persons.length),
    metresPerUnit: 1, attrs: [cat('event', rows.map((r) => r.ev)), ...attrs], warnings: [],
    bounds: { minX: -100, minY: 0, minZ: -100, maxX: 100, maxY: 10, maxZ: 100 }, timeRange: [rows[0].t, rows[n - 1].t], timeSorted: true,
  } as unknown as Dataset;
}

const position = (p: number, m = 0, t1 = 100): Row[] => [0, t1].map((t) => ({ t, ev: 'position', p, m }));

/** What the CPU layer draws at `t`: things, and the balls among them with their radius and colour. */
function drawn(d: Dataset, t: number, scope = SCOPE_ALL, session = -1) {
  const batches = new InstanceBatches();
  const layer = new WeaponLayer();
  const n = layer.build(
    d,
    { t, session, scope, eye: [0, 20, 20], pixelSize: () => 0.001, motion: MotionModel.of(d), kindOfRow: () => null, colorOfPerson: () => [1, 1, 1], balls: { batches, origin: [0, 0, 0] } },
    { cubes: new Float32Array(0), stride: CUBE_STRIDE, count: 0, rows: new Int32Array(0), kinds: [] },
    new VertexBuffer(),
  );
  const balls = batches.list.flatMap((b) => Array.from({ length: b.count }, (_, i) => ({ x: b.data[i * 16], r: b.data[i * 16 + 3], alpha: b.data[i * 16 + 7], col: Array.from(b.data.subarray(i * 16 + 12, i * 16 + 15)) })));
  return { n, balls };
}

const steps = (d: Dataset): Together => {
  const g = togetherSteps(d);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
};

const hex = (n: number) => Array.from({ length: 4 }, (_, i) => ((n >> (8 * i)) & 255).toString(16).padStart(2, '0')).join('');

describe('what a burst is', () => {
  it('reads the effect numbers of War Thunder tables, a round apart from a shell and a battery', () => {
    expect(effectNumber('27020000')).toBe(551);
    expect(effectNumber('ffffffff')).toBe(0xffffffff);
    expect(effectNumber('medium_tank')).toBeNaN();
    expect(warThunderEffect(551, 0.3)).toBe('autocannon');
    expect(warThunderEffect(9, 0)).toBe('shell');
    expect(warThunderEffect(396, -0.85)).toBe('artillery');
    expect(warThunderEffect(396, 0.1)).toBe('autocannon');
    expect(warThunderEffect(8, -0.8)).toBe('artillery_ranging');
    expect(warThunderEffect(814, 0)).toBe('heat');
    expect(warThunderEffect(77, 0)).toBeNull();
  });

  it('is as big as its calibre, and far off as many pixels as that is worth', () => {
    expect(blastRadius(20)).toBeLessThan(0.5);
    expect(blastRadius(122)).toBeGreaterThan(2.5);
    expect(blastRadius(406)).toBeLessThan(10);
    expect(blastPixels(blastRadius(20))).toBeLessThan(2);
    expect(blastPixels(blastRadius(20))).toBeLessThan(blastPixels(blastRadius(122)));
    expect(calibreIn('30mm HE')).toBe(30);
    expect(calibreIn('no calibre')).toBeNaN();
  });

  /** One burst row a case, in the shape each game's converter writes; the radius it may have, metres, and its look. */
  const CASES: [string, Row, null | [least: number, most: number, look: string]][] = [
    ['War Thunder, a 20 mm round', { t: 5, ev: 'explosion', type: hex(551) }, [0.1, 0.6, 'spark']],
    ['War Thunder, a tank shell', { t: 5, ev: 'explosion', type: hex(9) }, [1, 3, 'fire']],
    ['War Thunder, artillery', { t: 5, ev: 'explosion', type: hex(396), pitch: -1 }, [2, 4, 'fire']],
    ['War Thunder, the converter names it', { t: 5, ev: 'explosion', effect: 'shell', calibre: 152 }, [3, 4, 'fire']],
    ['War Thunder, flak', { t: 5, ev: 'flak' }, [1, 4, 'fire']],
    ['World of Warships, a 380 mm shell on a ship', { t: 5, ev: 'impact', calibre: 380, ammoType: 'HE', reason: '99' }, [6, 10, 'fire']],
    ['World of Warships, in the water', { t: 5, ev: 'impact', calibre: 380, ammoType: 'HE', reason: '64' }, [6, 10, 'water']],
    ['World of Warships, a ricochet', { t: 5, ev: 'impact', calibre: 380, ammoType: 'AP', reason: '97' }, [1, 4, 'spark']],
    ['World of Warships, a torpedo whose run ended', { t: 5, ev: 'impact', calibre: 533, ammoType: 'torpedo', reason: '0' }, null],
    ['World of Tanks, a shell', { t: 5, ev: 'impact' }, [1, 3, 'fire']],
    ['Squad, a mortar', { t: 5, ev: 'explosion', weapon: 'BP_Mortar_81mm' }, [1.5, 3, 'fire']],
    ['Battlefield, a grenade', { t: 5, ev: 'explosion', weapon: 'M67 Frag' }, [1, 3, 'fire']],
    ['Counter-Strike, the bomb', { t: 5, ev: 'explode' }, [2, 10, 'fire']],
    ['Rainbow Six, a frag grenade', { t: 5, ev: 'effect_start', detail: '{"effect": "frag"}' }, [1, 3, 'fire']],
    ['Rainbow Six, gas', { t: 5, ev: 'effect_start', detail: '{"effect": "gas"}' }, [1, 3, 'gas']],
    ['Rainbow Six, a stun grenade', { t: 5, ev: 'effect_start', detail: '{"effect": "stun", "radius": 3.0}' }, [1, 3, 'stun']],
    ['Rainbow Six, an effect it does not name', { t: 5, ev: 'effect_start', detail: '{"effect": "?"}' }, null],
    ['Rainbow Six, a mark on a wall', { t: 5, ev: 'impact', markKind: '9890127690' }, null],

    ['a reload', { t: 5, ev: 'reload' }, null],
    ['a repair', { t: 5, ev: 'repair' }, null],
  ];
  it.each(CASES)('%s', (_, row, want) => {
    const d = table([...position(0), row]);
    const at = d.attrs[0].categories!.indexOf(row.ev);
    const r = Array.from(d.attrs[0].data).indexOf(at);
    const shown = drawn(d, 5.05);
    if (!want) {
      expect(shown.n).toBe(0);
      return;
    }
    const b = blastReader(d)(r, row.ev)!;
    expect(b.look).toBe(want[2]);
    expect(b.r).toBeGreaterThanOrEqual(want[0]);
    expect(b.r).toBeLessThanOrEqual(want[1]);
    expect(shown.n).toBe(1);
    // No ball bigger than what burst, and none so solid that it would write depth.
    for (const x of shown.balls) {
      expect(x.r).toBeLessThanOrEqual(b.r * 1.1 + 1e-6);
      expect(x.alpha).toBeLessThan(0.98);
    }
    // Gone when it is over: nothing hangs in the air.
    expect(drawn(d, 5 + b.seconds + 0.01).n).toBe(0);
  });

  it('leaves no dark ball behind: the dust is lighter than a shadow on the level', () => {
    const d = table([...position(0), { t: 5, ev: 'explosion', type: hex(396), pitch: -1 }]);
    for (const t of [5.1, 5.4, 5.7]) for (const b of drawn(d, t).balls) expect(Math.max(...b.col)).toBeGreaterThan(0.4);
  });
});

describe('a detonation the recording repeats', () => {
  const at: [number, number, number] = [3, 1, 4];
  const twice = table([...position(0), { t: 5, ev: 'explosion', at }, { t: 5, ev: 'explosion', at }, { t: 5, ev: 'explosion', at: [3, 1, 5] }, { t: 5, ev: 'explosion', at }]);
  it('is drawn once on the page', () => expect(drawn(twice, 5.1).n).toBe(2));
  it('is drawn once on the graphics card', () => expect(gpuTrackStore(twice, { maxKeys: 1e9 })!.events!.count).toBe(2));
  it('two matches with the same burst keep one each', () => {
    const d = table([...position(0, 0), ...position(1, 1), { t: 5, ev: 'explosion', at, m: 0 }, { t: 5, ev: 'explosion', at, m: 1, p: 1 }], { persons: ['a', 'b'], sessions: 2 });
    expect(drawn(d, 5.1).n).toBe(2);
  });
});

describe('matches played together', () => {
  const MATCHES = 40;
  const PER_SECOND = 3;
  const SECONDS = 20;
  const rows: Row[] = [];
  for (let m = 0; m < MATCHES; m++) {
    rows.push(...position(m, m, SECONDS));
    for (let i = 0; i < PER_SECOND * SECONDS; i++) {
      const burst: Row = { t: (i + m / MATCHES) / PER_SECOND, ev: 'explosion', p: m, m, at: [m, 1, i], type: hex(i % 3 ? 551 : 9) };
      rows.push(burst, { ...burst });
    }
  }
  const d = table(rows, { persons: Array.from({ length: MATCHES }, (_, i) => `p${i}`), sessions: MATCHES });
  const m = steps(d);
  /** At most as many bursts of one match as can be under way: its rate times the longest of them. */
  const rule = Math.ceil(PER_SECOND * 2.5) + 1;

  it('knows how many play at once, not how many are loaded', () => {
    expect(m.atOnce).toBe(MATCHES);
    const after = table(Array.from({ length: 24 }, (_, i) => position(0, i, 1).map((r) => ({ ...r, t: r.t + i * 2 }))).flat(), { sessions: 24 });
    expect(steps(after).atOnce).toBe(1);
    expect(effectScopeOf(steps(after), 'auto', -1, -1)).toBe(SCOPE_ALL);
  });

  it('shows the match of the unit picked, none before one is, all of a few or on request', () => {
    expect(effectScopeOf(m, 'auto', -1, 7)).toBe(7);
    expect(effectScopeOf(m, 'auto', -1, -1)).toBe(SCOPE_NONE);
    expect(effectScopeOf(m, 'all', -1, -1)).toBe(SCOPE_ALL);
    expect(effectScopeOf(m, 'auto', 3, -1)).toBe(SCOPE_ALL);
    const few = steps(table(Array.from({ length: ALL_UP_TO }, (_, i) => position(i, i)).flat(), { persons: ['a', 'b', 'c', 'd'], sessions: ALL_UP_TO }));
    expect(effectScopeOf(few, 'auto', -1, -1)).toBe(SCOPE_ALL);
    // Somebody followed: their match, however few play.
    expect(effectScopeOf(few, 'auto', -1, 1)).toBe(1);
    expect(effectScopeOf(few, 'one', -1, 1)).toBe(1);
    // A person in several matches: the match of the row it is at.
    expect(effectScopeOf({ ids: Uint32Array.of(4, 5), labels: [], atOnce: 9, ofPerson: Int32Array.of(-1) }, 'auto', -1, 0, 1)).toBe(5);
  });

  it('asks for the unit index a slice a frame, and lets go of the match when it goes', () => {
    const engine = readFileSync(resolve(__dirname, 'engine.ts'), 'utf8').replace(/\r\n/g, '\n');
    const find = engine.slice(engine.indexOf('private findEffectScope('), engine.indexOf('private findEffectScope(') + 1200);
    expect(find).toContain('unitsSoon(d)');
    expect(find).not.toContain('unitsOf(d)');
    expect(engine).toContain('this.together = null;');
  });

  it('never draws more than one match has, on the page', () => {
    let all = 0;
    for (let t = 1; t < SECONDS; t += 0.37) {
      const one = drawn(d, t, 7);
      expect(one.n).toBeLessThanOrEqual(rule);
      expect(one.balls.every((b) => b.x === 7)).toBe(true);
      expect(drawn(d, t, SCOPE_NONE).n).toBe(0);
      all = Math.max(all, drawn(d, t).n);
    }
    expect(all).toBeGreaterThan(rule * 2);
  });

  it('nor on the graphics card', () => {
    const e = gpuTrackStore(d, { maxKeys: 1e9 })!.events!;
    expect(e.count).toBe(MATCHES * PER_SECOND * SECONDS);
    for (let t = 1; t < SECONDS; t += 0.37) {
      const [from, n] = eventRange(e, t);
      let one = 0;
      for (let i = from; i < from + n; i++) {
        const o = i * EVENT_F32;
        expect([EV_FIREBALL, EV_POP]).toContain(e.data[o + 8]);
        // The match in the event is the one its place says.
        expect(e.data[o + 10]).toBe(e.data[o]);
        if (e.data[o + 3] <= t && t <= e.data[o + 3] + e.data[o + 7] && e.data[o + 10] === 7) one++;
      }
      expect(one).toBeLessThanOrEqual(rule);
    }
    // Both shaders leave the others out by it.
    for (const sh of [EVENT_WGSL, EVENT_GLSL_VS]) expect(sh).toContain('abs(ek.z - whose) > 0.5');
  });
});

describe('what is behind a burst stays to be seen', () => {
  const src = (p: string) => readFileSync(resolve(__dirname, '..', '..', p), 'utf8').replace(/\r\n/g, '\n');
  const after = (text: string, first: string, then: string) => {
    expect(text.indexOf(first), first).toBeGreaterThan(-1);
    expect(text.indexOf(then), then).toBeGreaterThan(text.indexOf(first));
  };
  it('the graphics card\'s bursts write no depth, in every engine', () => {
    const gpu = src('src/render/webgpu/tracks.ts');
    expect(gpu.slice(gpu.indexOf("label: 'tracks events',\n        layout"))).toMatch(/^[\s\S]{0,700}depthWriteEnabled: false/);
    const gl = src('src/render/webgl2/tracks.ts');
    after(gl.slice(gl.indexOf('drawEvents(p:')), 'gl.depthMask(false)', 'gl.drawArraysInstanced');
    const native = src('native/crates/viewport/src/tracks.rs');
    expect(native.slice(native.indexOf('let event_pipeline'))).toMatch(/^[\s\S]{0,1600}depth\(false\)/);
  });
  it('and are drawn over the see-through level, not under it', () => {
    after(src('src/render/webgpu/renderer.ts'), 'this.drawLevel(pass, model, mapOffset, slots, true)', 'this.tracks.drawEvents(pass)');
    after(src('src/render/webgl2/renderer.ts'), 'this.figures.draw(params.figureBatches, params.viewProjRel, this.relCamera, null, 2)', 'this.tracks.drawEvents(');
    after(src('native/crates/viewport/src/renderer.rs'), 'self.tracks.draw(&mut pass, &self.figures, plain, true)', 'self.tracks.draw_events(&mut pass)');
  });
});

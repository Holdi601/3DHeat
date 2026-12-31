import { readdirSync, readFileSync } from 'node:fs';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { aimOf } from '../figures/aim';
import { gearUpRows } from '../figures/gearstate';
import { KeptTrails } from '../render/native/keptTrails';
import { SampleCurves } from '../render/sampleTrailCurve';
import { FigureReplay } from '../figures/replay';
import type { AttributeColumn, Dataset } from '../state/types';
import { sessionIndexSteps } from './sessionIndex';
import { TrackCursor } from './tracks';
import { releaseVehicleView, vehicleView } from '../vehicle/view';
import { useVehicleStore } from '../state/vehicleStore';
import { letGo, usePicked } from '../ui/chartsBar/link';

/**
 * The page's own memory for a load's rows, over what the core's columns take (those are the core's one copy, mapped
 * into the page). A page ends at about 15.75 GB of arrays whatever the PC has, so what the Match tab works out from
 * the rows has a budget a million rows, measured here on made-up rows: tank matches of many people, one row in three
 * with a turret's aim. `tools/probe-page-memory.mjs` measures the whole page in the app.
 */
const MB_PER_MILLION_ROWS = 20;

const PEOPLE = 40;
const SESSIONS = 5;

function match(count: number): Dataset {
  const f = (at: (i: number) => number) => Float32Array.from({ length: count }, (_, i) => at(i));
  const number = (name: string, at: (i: number) => number): AttributeColumn => ({ name, kind: 'number', data: f(at), categories: undefined, min: -360, max: 360 }) as unknown as AttributeColumn;
  const category = (name: string, categories: string[], at: (i: number) => number): AttributeColumn =>
    ({ name, kind: 'category', data: Uint32Array.from({ length: count }, (_, i) => at(i)), categories, min: 0, max: categories.length - 1 }) as unknown as AttributeColumn;
  const aimed = (i: number) => i % 3 === 0;
  return {
    name: 'made up',
    count,
    px: f((i) => i % 997),
    py: f(() => 0),
    pz: f((i) => i % 661),
    time: f((i) => (i * 600) / count),
    yaw: f((i) => (i % 628) / 100),
    pitch: f(() => 0),
    personId: Uint32Array.from({ length: count }, (_, i) => i % PEOPLE),
    teamId: Uint8Array.from({ length: count }, (_, i) => i % 2),
    sessionId: Uint16Array.from({ length: count }, (_, i) => (i % PEOPLE) % SESSIONS),
    personLabels: Array.from({ length: PEOPLE }, (_, i) => `p${i}`),
    teamLabels: ['a', 'b'],
    sessionLabels: Array.from({ length: SESSIONS }, (_, i) => `m${i}`),
    timeRange: [0, 600],
    bounds: { minX: 0, maxX: 997, minY: 0, maxY: 1, minZ: 0, maxZ: 661 },
    attrs: [
      category('event', ['position', 'hit'], (i) => (i % 5000 === 0 ? 1 : 0)),
      category('Vehicle', ['tank'], () => 0),
      number('turretYaw', (i) => (aimed(i) ? (i * 7) % 360 : NaN)),
      number('gunPitch', (i) => (aimed(i) ? i % 20 : NaN)),
      number('viewYaw', (i) => (aimed(i) ? (i * 7) % 360 : NaN)),
      number('viewPitch', (i) => (aimed(i) ? i % 20 : NaN)),
      number('gear', () => 1),
    ],
  } as unknown as Dataset;
}

/** Every array buffer reachable from `roots` that `d` does not hold itself, bytes. */
function ownBytes(roots: unknown[], d: Dataset): number {
  const theirs = new Set<ArrayBufferLike>();
  for (const v of [...Object.values(d), ...d.attrs.map((a) => a.data)]) if (ArrayBuffer.isView(v)) theirs.add(v.buffer);
  const seen = new Set<unknown>([d]);
  const stack = [...roots];
  let n = 0;
  while (stack.length) {
    const v = stack.pop();
    if (typeof v !== 'object' || v === null || seen.has(v)) continue;
    seen.add(v);
    if (ArrayBuffer.isView(v)) {
      if (!theirs.has(v.buffer) && !seen.has(v.buffer)) n += v.buffer.byteLength;
      seen.add(v.buffer);
    } else if (v instanceof Map) stack.push(...v.keys(), ...v.values());
    else if (Array.isArray(v) || v instanceof Set) for (const x of v) stack.push(x);
    else stack.push(...Object.values(v));
  }
  return n;
}

/** Whether `root` still holds `d` or one of its columns. */
function reaches(root: unknown, d: Dataset): boolean {
  const theirs = new Set<unknown>([d, ...Object.values(d).filter((v) => ArrayBuffer.isView(v)), ...d.attrs, ...d.attrs.map((a) => a.data)]);
  const seen = new Set<unknown>();
  const stack = [root];
  while (stack.length) {
    const v = stack.pop();
    if (typeof v !== 'object' || v === null || seen.has(v)) continue;
    if (theirs.has(v)) return true;
    seen.add(v);
    if (ArrayBuffer.isView(v)) continue;
    if (v instanceof Map) stack.push(...v.keys(), ...v.values());
    else if (Array.isArray(v) || v instanceof Set) for (const x of v) stack.push(x);
    else stack.push(...Object.values(v));
  }
  return false;
}

function run<T>(steps: Generator<unknown, T, unknown>): T {
  for (;;) {
    const s = steps.next();
    if (s.done) return s.value;
  }
}

function held(count: number): { all: number; each: Record<string, number> } {
  const d = match(count);
  const cursor = new TrackCursor(d);
  cursor.setSession(1);
  cursor.update(300);
  const made = { aim: aimOf(d), gear: gearUpRows(d), sessions: run(sessionIndexSteps(d)), cursor };
  expect(made.aim, 'the aim was worked out').not.toBeNull();
  expect(made.sessions, 'the matches were indexed').not.toBeNull();
  const each = Object.fromEntries(Object.entries(made).map(([k, v]) => [k, ownBytes([v], d)]));
  return { all: ownBytes(Object.values(made), d), each };
}

describe("the page's memory beside the core's rows", () => {
  it(`takes at most ${MB_PER_MILLION_ROWS} MB a million rows for the replay`, () => {
    const small = held(60_000);
    const large = held(300_000);
    const perMillion = (large.all - small.all) / 0.24 / 1e6;
    expect(perMillion, JSON.stringify(large.each)).toBeLessThan(MB_PER_MILLION_ROWS);
    // The aim holds the aimed rows alone (a third of them here), not every row.
    expect(large.each.aim / 300_000).toBeLessThan(9);
  });

  it('is given back when the data is unloaded', () => {
    const d = match(30_000);
    const fr = new FigureReplay();
    for (let row = 0; row < 200; row++) {
      fr.kindOf(d, row);
      fr.noseOn(d, row);
    }
    expect(reaches(fr, d), 'it holds the rows while they are shown').toBe(true);
    fr.release();
    expect(reaches(fr, d)).toBe(false);
  });

  it('is let go by everything the engine draws the data with', () => {
    // Each of these held the rows of an unloaded match once (`tools/heap-holders.mjs` names them in the running app).
    const engine = readFileSync(new URL('../render/engine.ts', import.meta.url), 'utf8');
    const unload = engine.slice(engine.indexOf('// Gone, for another match or none: nothing here keeps'));
    const block = unload.slice(0, unload.indexOf('releaseFigures();'));
    for (const holder of ['uploadAnnounced = null', 'figureReplay.release()', 'vehicleStage = new VehicleStage()', 'markView.dataset = null', 'hitMarkLayer.release()', 'sampleCurves.release()', 'effectsAt = null', 'weaponsAt = null', 'lastKnownAt = null'])
      expect(block, holder).toContain(`this.${holder}`);
    const native = readFileSync(new URL('../render/native/nativeRenderer.ts', import.meta.url), 'utf8');
    expect(native.slice(native.indexOf('  setDataset(dataset')).slice(0, 400)).toMatch(/if \(!dataset\) \{\s+this\.keptTrails\.release\(\);\s+this\.releaseMeshes\(\);/);
  });

  it('is in no filter row of the panel', () => {
    // React keeps the last tree: a row's function that named the column held its rows after they had gone back to the files.
    const panel = readFileSync(new URL('../ui/panels/FilterPanel.tsx', import.meta.url), 'utf8');
    expect(panel).toMatch(/listed\(dataset\.attrs\)\.map\(\(a\) => \{[^}]*const attr = withData\(a, NO_ROWS\);\s*return <FilterRow (?:(?!\ba\b[.,)]).)*\/>;/s);
  });

  it('is let go by the level surface follower', () => {
    // The follower keeps its hooks while it runs: an arrow made in the chip kept the chip's first render, its dataset with it (b10970acc).
    const chip = readFileSync(new URL('../ui/panels/autoLevel.tsx', import.meta.url), 'utf8');
    expect(chip).toContain('useEffect(() => followLevelSurfaces(surfaceHooks()), []);');
    expect(chip).toMatch(/^function surfaceHooks\(\)/m);
    expect(chip.match(/followLevelSurfaces\(/g)).toHaveLength(1);
  });

  it('is let go by the signs and the Charts bar', async () => {
    let d: Dataset | null = match(30_000);
    const seen = new WeakRef(d);
    usePicked.setState({ row: 3, ds: d });
    letGo();
    d = null;
    expect(usePicked.getState()).toEqual({ row: -1, ds: null });
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    for (let k = 0; k < 5 && seen.deref(); k++) {
      await new Promise((r) => setTimeout(r, 5));
      gc();
    }
    expect(seen.deref()).toBeUndefined();
    // A listener made in a component that names the dataset kept the first match it was drawn with (54d67961a).
    for (const file of ['signs/VolumeSigns.tsx', 'chartsBar/ChartsBar.tsx']) {
      const src = readFileSync(new URL(`../ui/${file}`, import.meta.url), 'utf8');
      const inside = src.split(/^(?=(?:export )?function )/m).filter((f) => /^(?:export )?function [A-Z]/.test(f));
      expect(inside.length, file).toBeGreaterThan(1);
      for (const f of inside) expect(f, file).not.toMatch(/\.subscribe\(|new (?:Resize|Mutation)Observer/);
    }
  });

  it('is let go by the menus, the level panel and the signs under way', () => {
    // Seen in the new layout after an unload: the first `close` of a menu, the level panel's simplifier and the last build's
    // ack each kept the match (check-unload.mjs --layout docks).
    const src = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    const ui = readdirSync(new URL('../ui/', import.meta.url), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx'));
    expect(ui.length).toBeGreaterThan(50);
    for (const f of ui) expect(src(`ui/${f.replaceAll('\\', '/')}`), f).not.toMatch(/useCallback\(\(\) => (?:set[A-Z]\w*|on[A-Z]\w*|use[A-Z]\w*\.setState)\([^()]*\), \[\w*\]\)/);
    expect(src('ui/docks/Filters.tsx')).toMatch(/^const close = /m);
    expect(src('ui/panels/LevelPanel.tsx')).toMatch(/^function simplifyTo\(/m);
    const client = src('volumes/signs/client.ts');
    expect(client.match(/this\.dropBuild\(\);/g)).toHaveLength(2);
    expect(client.match(/this\.onAck = null;/g)).toHaveLength(2);
  });

  it('is let go by the Vehicles tab', async () => {
    let d: Dataset | null = match(30_000);
    const seen = new WeakRef(d);
    vehicleView(d, useVehicleStore.getState());
    // Another match on show, or none: the last view of this one goes, and with it nothing at all may hold its rows.
    releaseVehicleView(null);
    d = null;
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    for (let k = 0; k < 5 && seen.deref(); k++) {
      await new Promise((r) => setTimeout(r, 5));
      gc();
    }
    expect(seen.deref()).toBeUndefined();
  });

  it('is let go by the trails', () => {
    const d = match(30_000);
    const curves = new SampleCurves();
    const kept = new KeptTrails();
    kept.begin(curves.at(d, 100, 60, -1, 0.1), 100, 1, '');
    expect(reaches(curves, d) && reaches(kept, d)).toBe(true);
    curves.release();
    kept.release();
    expect(reaches(curves, d) || reaches(kept, d)).toBe(false);
  });
});

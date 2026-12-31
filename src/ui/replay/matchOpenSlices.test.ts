import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sliceBudget, sliceFrame } from '../../data/slices';
import type { Dataset } from '../../state/types';
import { unitsOf, unitsSoon } from './units';
import { eventKindsSteps } from './replayData';
import { Words } from '../../data/words';

/**
 * The Match tab opened as a big recording comes in: its panels and the frame took the units (50 ms), the matches
 * (65 ms), the events (25 ms) and the subtitles (22 ms) whole in one task each. They wait for a slice a frame now.
 */

function many(n: number, persons: number): Dataset {
  const personId = Uint32Array.from({ length: n }, (_, r) => r % persons);
  return {
    id: 'm',
    name: 'm',
    count: n,
    px: new Float32Array(n),
    py: new Float32Array(n),
    pz: new Float32Array(n),
    time: Float32Array.from({ length: n }, (_, r) => Math.floor(r / persons) / 10),
    epochMs: null,
    lifetime: null,
    maxLifetimeGap: 0,
    personShared: null,
    yaw: null,
    pitch: null,
    personId,
    teamId: null,
    personLabels: Array.from({ length: persons }, (_, p) => `Unit ${p}`),
    teamLabels: [],
    sessionId: null,
    sessionLabels: [],
    sessionRows: null,
    sessionStart: null,
    sessionEnd: null,
    personTeam: null,
    personSlot: null,
    teamSizes: null,
    attrs: [],
    warnings: [],
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 },
    timeRange: [0, n / persons / 10],
    timeSorted: true,
  };
}

describe('the Match tab opened with the data', () => {
  afterEach(() => {
    sliceBudget.ms = Infinity;
    vi.unstubAllGlobals();
  });

  it('the units for the frame: a slice a frame, the same index in the end (unitsSoon)', () => {
    const whole = unitsOf(many(1 << 20, 500));
    const d = many(1 << 20, 500);
    // A frame loop by hand (as `data/slices.test.ts`): each frame runs what asked for it.
    let asked: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => asked.push(f));
    sliceBudget.ms = 2;
    sliceFrame();
    expect(unitsSoon(d)).toBeNull();
    let got = null;
    let frames = 0;
    for (; frames < 5000 && !got; frames++) {
      sliceFrame();
      const now = asked;
      asked = [];
      for (const f of now) f(performance.now());
      got = unitsSoon(d);
    }
    expect(frames).toBeGreaterThan(1);
    expect(got!.units.map((u) => u.key)).toEqual(whole.units.map((u) => u.key));
    expect(unitsSoon(d)).toBe(got);
  });

  it('the panels and the frame path ask for the sliced work, never the whole', () => {
    const src = (f: string) => readFileSync(join(__dirname, f), 'utf8');
    expect(src('TacticalMap.tsx')).not.toMatch(/\bunitsOf\(/);
    expect(src('../../render/tactical.ts')).not.toMatch(/\bunitsOf\(/);
    expect(src('../match/MatchPicker.tsx')).not.toMatch(/\bmatchesOf\(/);
    expect(src('Subtitles.tsx')).not.toMatch(/\bsubtitlesOf\(/);
    const overlay = src('ReplayOverlay.tsx');
    expect(overlay).not.toMatch(/\beventRows\(/);
    // Its frame (`useAnimationFrame`) takes the units as they are worked out; clicks may still ask for them whole.
    const frame = overlay.slice(overlay.indexOf('useAnimationFrame(() => {'));
    expect(frame).not.toMatch(/\bunitsOf\(/);
    expect(frame).toMatch(/unitsSoon\(dataset\)/);
  });

  it('the warm-up after a load takes the events and their kinds in steps (FB12-D1: 73 ms whole after 165 CS2 matches)', () => {
    const warm = readFileSync(join(__dirname, 'warmMatch.ts'), 'utf8');
    expect(warm).not.toMatch(/\beventRows\(|\beventKinds\(/);
    expect(warm).toMatch(/yield\* eventRowsSteps\(/);
    expect(warm).toMatch(/yield\* eventKindsSteps\(/);
    const labels = Array.from({ length: 300_000 }, (_, i) => (i % 3 ? 'kill' : 'fire'));
    const row = Uint32Array.from(labels, (_, i) => i);
    const ev = { rows: new Uint32Array(labels.length), labels: Words.few(labels.length, row, labels), texts: Words.few(labels.length, row, labels.map(() => '')), persons: new Int32Array(labels.length) };
    const g = eventKindsSteps(ev);
    let yields = 0;
    let r = g.next();
    for (; !r.done; r = g.next()) yields++;
    expect(yields).toBeGreaterThanOrEqual(4);
    expect(r.value.names).toEqual(['fire', 'kill']);
    expect(Array.from(r.value.counts)).toEqual([100_000, 200_000]);
  });
});

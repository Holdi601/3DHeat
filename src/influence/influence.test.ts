import { describe, expect, it, vi } from 'vitest';
import { sliceBudget } from '../data/slices';
import { datasetOf, type Row } from '../nearmiss/fixture';
import { influenceRowSpans } from './rows';
import { activeAt, firstInfluences, influencesOf, shotInfluences, unitInfluencesAt } from './store';
import { registerInfluenceSource, type InfluenceSpan } from './types';
import { cs2StateSpans } from './cs2States';
import { changeText, effectWord, influenceName, spanChanges } from './words';

// Synthetic only: two ships, an upgrade that helps and hinders, a consumable, the target's concealment upgrade.
const rows: Row[] = [
  { time: 1, who: 'A', event: 'position' },
  { time: 1, who: 'B', event: 'position' },
  { time: 5, who: 'A', event: 'influence', inflId: 'PCM013', inflName: 'Main Battery Mod 3', inflKind: 'upgrade', inflEffect: 1, inflWhat: 'reload', inflFactor: 0.88, inflFrom: 0, inflOn: 'own', inflSource: 'recorded', inflSizeSource: 'game-files' },
  { time: 5, who: 'A', event: 'influence', inflId: 'PCM013', inflName: 'Main Battery Mod 3', inflKind: 'upgrade', inflEffect: -1, inflWhat: 'traverse', inflFactor: 0.87, inflFrom: 0, inflOn: 'own', inflSource: 'recorded', inflSizeSource: 'game-files' },
  { time: 100, who: 'A', event: 'influence', inflId: 'consumable:scout', inflName: 'scout', inflKind: 'consumable', inflEffect: 1, inflWhat: 'range', inflFactor: 1.2, inflFrom: 100, inflTo: 200, inflOn: 'own', inflSource: 'recorded', inflSizeSource: 'game-files' },
  { time: 6, who: 'B', event: 'influence', inflId: 'PCM027', inflName: 'Concealment System Mod 1', inflKind: 'upgrade', inflEffect: 1, inflWhat: 'spread', inflFactor: 1.05, inflFrom: 0, inflOn: 'incoming', inflSource: 'recorded', inflSizeSource: 'game-files' },
];

describe('influence rows', () => {
  const d = datasetOf(rows);

  it('joins the rows of one span into one span with a change each', () => {
    const spans = influenceRowSpans(d)!;
    expect(spans).toHaveLength(3);
    const mod = spans.find((s) => s.id === 'PCM013')!;
    expect(mod.changes.map((c) => [c.what, c.factor])).toEqual([['reload', 0.88], ['traverse', 0.87]]);
    // It helps the reload and hinders the traverse: both, the diamond.
    expect(mod.effect).toBe(0);
    expect(mod.mixed).toBe(true);
    expect(mod.to).toBeNull();
    expect(mod.unit).toBe('A');
  });

  it('gives the shot what the shooter had on and what the target had against it', () => {
    const set = influencesOf(d);
    const A = d.personLabels.indexOf('A');
    const B = d.personLabels.indexOf('B');
    const early = shotInfluences(set, 0, A, B, 50);
    expect(early.own.map((s) => s.id)).toEqual(['PCM013']);
    expect(early.incoming.map((s) => s.id)).toEqual(['PCM027']);
    const spotter = shotInfluences(set, 0, A, B, 150);
    expect(spotter.own.map((s) => s.id).sort()).toEqual(['PCM013', 'consumable:scout']);
    expect(shotInfluences(set, 0, A, B, 200).own.map((s) => s.id)).toEqual(['PCM013']);
  });

  it('keeps the same set while no adapter changed, and builds a new one when one did', () => {
    const a = influencesOf(d);
    expect(influencesOf(d)).toBe(a);
    let extra: readonly InfluenceSpan[] | undefined = undefined;
    registerInfluenceSource('test-late', () => extra);
    expect(influencesOf(d).partial).toBe(true);
    extra = [];
    const b = influencesOf(d);
    expect(b.partial).toBe(false);
    registerInfluenceSource('test-late', () => null);
  });

  it('indexes a big load a slice a frame, and reads no span in a frame with nothing new', () => {
    const own = datasetOf(rows);
    let read = 0;
    const span = { ...influenceRowSpans(own)![0], id: 'crouched', kind: 'stance', to: 20 } as InfluenceSpan;
    const spans = Array.from({ length: 8000 }, (_, i) => {
      const s = { ...span, person: i % 7, from: 8000 - i };
      Object.defineProperty(s, 'id', { enumerable: true, get: () => 'crouched' });
      Object.defineProperty(s, 'to', { enumerable: true, get: () => (read++, 20) });
      return s;
    });
    const before = influencesOf(own);
    registerInfluenceSource('test-many', (d) => (d === own ? spans : null));
    const was = sliceBudget.ms;
    // A clock on which every step takes longer than a frame has for it: one step a frame, on any machine.
    let clock = performance.now();
    const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 200));
    try {
      sliceBudget.ms = 1;
      let set = influencesOf(own);
      expect(set).toMatchObject({ partial: true, spans: before.spans });
      // The one look for spans with no end; then only what a step takes.
      read = 0;
      let frames = 0;
      for (; set.partial && frames < 5000; frames++) {
        read = 0;
        set = influencesOf(own);
        expect(read).toBeLessThan(3000);
      }
      expect(frames).toBeGreaterThan(5);
      expect(set.spans).toHaveLength(8000 + before.spans.length);
      const first = set.byPerson.get(3)!;
      expect(first.every((s, i) => i === 0 || first[i - 1].from <= s.from)).toBe(true);
      read = 0;
      expect(influencesOf(own)).toBe(set);
      expect(read).toBe(0);
    } finally {
      now.mockRestore();
      sliceBudget.ms = was;
      registerInfluenceSource('test-many', () => null);
    }
  });

  it('says the sizes as a player would', () => {
    expect(changeText({ what: 'spread', factor: 0.93 })).toBe('Spread 7 % tighter');
    expect(changeText({ what: 'spread', factor: 1.05 })).toBe('Spread 5 % wider');
    expect(changeText({ what: 'reload', factor: 0.88 })).toBe('Reload 12 % faster');
    expect(changeText({ what: 'attackSpeed', add: -40 })).toBe('Attack speed −40');
    expect(changeText({ what: 'noCast' })).toBe("Can't cast");
    expect(spanChanges({ changes: [], sizeSource: '' })).toBe('how much is not known');
    expect(influenceName({ id: 'crouched', name: '' })).toBe('Crouched');
    expect(influenceName({ id: 'turret-out:2', name: 'Main turret 2 out of action' })).toBe('Main turret 2 out of action');
    expect(influenceName({ id: 'turret-destroyed:1', name: '' })).toBe('Main turret 1 destroyed');
    // A level the recording gives, not "how much is not known".
    expect(spanChanges({ changes: [], sizeSource: '', level: 0.6, levelUnit: '' })).toBe('60 %');
    expect(spanChanges({ changes: [], sizeSource: '', level: 5.6, levelUnit: 'g' })).toBe('5.6 g');
    // Effect 0: both only where the rows say both; crouched is "does not say".
    expect(effectWord(0, true)).toBe('helps and hinders');
    expect(effectWord(0)).toBe('the recording does not say whether it helps or hinders');
    expect(influenceName({ id: 'PCM027', name: 'Concealment System Mod 1' })).toBe('Concealment System Mod 1');
  });

  it("puts the spans on the view's clock: a table that starts at 30 s", () => {
    const late = datasetOf([{ time: 0, who: 'A', event: 'position' }, { time: 70, who: 'A', event: 'influence', inflId: 'scout', inflEffect: 1, inflFrom: 100, inflTo: 200 }]);
    late.timeOrigin = 30;
    expect(influenceRowSpans(late)![0]).toMatchObject({ from: 70, to: 170 });
    const wall = datasetOf([{ time: 0, who: 'A', event: 'position' }, { time: 5, who: 'A', event: 'influence', inflId: 'scout', inflEffect: 1, inflFrom: 1010, inflTo: 1020 }]);
    wall.epochMs = 1_000_000;
    wall.timeOrigin = 99;
    expect(influenceRowSpans(wall)![0]).toMatchObject({ from: 10, to: 20 });
  });

  it("keeps a round's span in its round, and a match-long one in the later rounds of the same match only", () => {
    const at = (time: number, match: string, extra: Partial<Row> = {}) => ({ time, who: 'A', event: 'position', match, ...extra });
    const rounds = datasetOf([
      at(0, 'm1', { event: 'influence', inflId: 'fit', inflKind: 'upgrade', inflEffect: 1, inflFrom: 0 }),
      at(0, 'm1', { event: 'influence', inflId: 'crouched', inflKind: 'stance', inflEffect: 0, inflFrom: 0 }),
      at(1, 'm1'), at(10, 'm1'), at(20, 'm2'), at(30, 'm2'),
    ]);
    rounds.sessionId = new Uint32Array([0, 0, 0, 1, 2, 3]);
    rounds.sessionLabels = ['1', '2', '3', '4'];
    rounds.sessionStart = new Float32Array([0, 10, 20, 30]);
    const set = influencesOf(rounds);
    const A = rounds.personLabels.indexOf('A');
    expect(shotInfluences(set, 1, A, -1, 12).own.map((s) => s.id)).toEqual(['fit']);
    // A stance never passes the round's end.
    expect(shotInfluences(set, 0, A, -1, 5).own.map((s) => s.id).sort()).toEqual(['crouched', 'fit']);
    expect(shotInfluences(set, 2, A, -1, 22).own).toEqual([]);
  });

  it('ends an open state at the death of its unit, and keeps what is fitted', () => {
    const life = datasetOf([
      { time: 1, who: 'A', event: 'position' },
      { time: 2, who: 'A', event: 'influence', inflId: 'crouched', inflKind: 'stance', inflEffect: 0, inflFrom: 100 },
      { time: 2, who: 'A', event: 'influence', inflId: 'fit', inflKind: 'upgrade', inflEffect: 1, inflFrom: 0 },
      { time: 110, who: 'A', event: 'death' },
      { time: 130, who: 'A', event: 'spawn' },
      { time: 200, who: 'A', event: 'shot' },
    ]);
    const A = life.personLabels.indexOf('A');
    const ids = (t: number) => unitInfluencesAt(influencesOf(life), A, -1, t).map((s) => s.id).sort();
    expect(ids(105)).toEqual(['crouched', 'fit']);
    expect(ids(115)).toEqual(['fit']);
    expect(ids(200)).toEqual(['fit']);
  });

  it("ends an open state at a death of the same match only", () => {
    const two = datasetOf([
      { time: 1, who: 'A', event: 'position' },
      { time: 100, who: 'A', event: 'influence', inflId: 'crouched', inflKind: 'stance', inflEffect: 0, inflFrom: 100 },
      { time: 150, who: 'A', event: 'death' },
      { time: 2, who: 'A', event: 'position' },
      { time: 110, who: 'A', event: 'death' },
    ]);
    two.sessionId = new Uint32Array([0, 0, 0, 1, 1]);
    two.sessionLabels = ['m1', 'm2'];
    const A = two.personLabels.indexOf('A');
    const ids = (t: number) => unitInfluencesAt(influencesOf(two), A, 0, t).map((s) => s.id);
    expect(ids(120)).toEqual(['crouched']);
    expect(ids(155)).toEqual([]);
  });

  it('runs an open span to the end', () => {
    expect(activeAt({ from: 0, to: null } as InfluenceSpan, 1e9)).toBe(true);
    expect(activeAt({ from: 10, to: 20 } as InfluenceSpan, 20)).toBe(false);
  });
});

describe('CS2 states', () => {
  const r = (time: number, who: string, airborne: number, duck: number, flash: number) => ({ time, who, event: 'position', airborne, duck, flash, scoped: 0, walking: 0 });
  const d = datasetOf([r(0, 'P', 0, 0, 0), r(0.125, 'P', 1, 0, 0), r(0.25, 'P', 1, 0.8, 2), r(0.375, 'P', 0, 0.8, 0), r(0.5, 'P', 0, 0.2, 0)], { game: 'cs2' } as never);

  it('makes spans where a state changed, open when still on at the end', () => {
    const spans = cs2StateSpans(d)!;
    const by = Object.fromEntries(spans.map((s) => [s.id, [s.from, s.to, s.effect]]));
    expect(by.airborne).toEqual([0.125, 0.375, -1]);
    expect(by.crouched).toEqual([0.25, 0.5, 0]);
    expect(by.flashed).toEqual([0.25, 0.375, -1]);
  });

  it('ends a state with the round: crouched at the end of round 1 is not crouched in round 2', () => {
    const q = (time: number, duck: number) => ({ time, who: 'P', event: 'position', airborne: 0, duck, flash: 0, scoped: 0, walking: 0 });
    const two = datasetOf([q(0, 0), q(1, 1), q(2, 0), q(3, 0)], { game: 'cs2' } as never);
    two.sessionId = new Uint32Array([0, 0, 1, 1]);
    two.sessionLabels = ['1', '2'];
    const set = influencesOf(two);
    expect((set.byPerson.get(0) ?? []).filter((s) => activeAt(s, 3)).map((s) => s.id)).toEqual([]);
    expect(unitInfluencesAt(set, 0, 0, 1).map((s) => s.id)).toEqual(['crouched']);
    expect(unitInfluencesAt(set, 0, 1, 1).map((s) => s.id)).toEqual([]);
  });

  it('says nothing for another game', () => {
    expect(cs2StateSpans(datasetOf([r(0, 'P', 1, 0, 0)], { game: 'wows' } as never))).toBeNull();
  });
});

describe('before the first ask', () => {
  it('a dataset waits (loading), never shows "nothing held" while its side file may still be read', () => {
    expect(firstInfluences({}).partial).toBe(true);
    expect(firstInfluences(null).partial).toBe(false);
    expect(firstInfluences({}).spans).toEqual([]);
  });
});

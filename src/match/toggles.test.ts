import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import { modifierNames, modifierSteps, OFF_SHOWN_S, togglesAt, togglesOfNames } from './toggles';

function table(rows: { p: number; t: number; event: string; text: string }[]): Dataset {
  const n = rows.length;
  const events = [...new Set(rows.map((r) => r.event))];
  const texts = [...new Set(rows.map((r) => r.text))];
  const attrs: AttributeColumn[] = [
    { name: 'event', kind: 'category', data: Uint32Array.from(rows, (r) => events.indexOf(r.event)), min: 0, max: events.length - 1, categories: events },
    { name: 'text', kind: 'category', data: Uint32Array.from(rows, (r) => texts.indexOf(r.text)), min: 0, max: texts.length - 1, categories: texts },
  ];
  return { id: 't', name: 't', count: n, px: new Float32Array(n), py: new Float32Array(n), pz: new Float32Array(n), time: Float32Array.from(rows, (r) => r.t), personId: Uint32Array.from(rows, (r) => r.p), personLabels: ['A', 'B'], attrs, timeSorted: true } as unknown as Dataset;
}

function drain<T>(g: Generator<unknown, T, void>): T {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

describe('toggles from the modifier rows', () => {
  it('names the toggle each modifier belongs to, the longest id first, two-sided ones too', () => {
    const of = togglesOfNames(['modifier_windrunner_windrun', 'modifier_kez_switch_weapons_sai', 'modifier_kez_switch_weapons_flutter_katana', 'modifier_windrunner_windrun_slow', 'modifier_stunned', 'windrunner_windrun'], ['kez_switch_weapons', 'windrunner_windrun', 'windrunner']);
    expect(of).toEqual(['windrunner_windrun', 'kez_switch_weapons', 'kez_switch_weapons', 'windrunner_windrun', '', '']);
  });

  it('on while it lasts, greyed a moment after off, open ones to the end', () => {
    const d = table([
      { p: 0, t: 1, event: 'modifier', text: 'modifier_windrunner_windrun' },
      { p: 1, t: 2, event: 'modifier', text: 'modifier_kez_switch_weapons_sai' },
      { p: 0, t: 4, event: 'modifier_end', text: 'modifier_windrunner_windrun' },
      { p: 0, t: 5, event: 'position', text: '' },
    ]);
    const spans = drain(modifierSteps(d));
    const of = togglesOfNames(modifierNames(d), ['windrunner_windrun', 'kez_switch_weapons']);
    expect(togglesAt(spans.get(0), of, 0.5)).toEqual([]);
    expect(togglesAt(spans.get(0), of, 2)).toEqual([{ ability: 'windrunner_windrun', on: true }]);
    expect(togglesAt(spans.get(0), of, 4 + OFF_SHOWN_S / 2)).toEqual([{ ability: 'windrunner_windrun', on: false }]);
    expect(togglesAt(spans.get(0), of, 4 + OFF_SHOWN_S + 0.1)).toEqual([]);
    // Never turned off in the recording: on to its end.
    expect(togglesAt(spans.get(1), of, 999)).toEqual([{ ability: 'kez_switch_weapons', on: true }]);
  });
});

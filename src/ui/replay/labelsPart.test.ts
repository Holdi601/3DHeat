import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Dataset } from '../../state/types';
import { datasetFields, fieldText, stanceAssumed, stancesAssumed, type FieldContext } from './fields';
import { everydayValues } from './ReplayPanel';

describe('the Labels part of the new layout', () => {
  it('offers name, vehicle, health and one speed, where the data has them', () => {
    expect(everydayValues(['name', 'team', 'vehicle', 'health', 'gs', 'tas'])).toEqual(['name', 'vehicle', 'health', 'gs']);
    expect(everydayValues(['name', 'tas'])).toEqual(['name', 'tas']);
    expect(everydayValues(['team'])).toEqual([]);
  });

  it('keeps every control of the classic panel: the values in their window, the rest folded, units in Settings', () => {
    const src = readFileSync(new URL('./ReplayPanel.tsx', import.meta.url), 'utf8');
    const docks = src.slice(src.indexOf('if (docks)'), src.indexOf('<UnitsSettings />'));
    for (const part of ['<LabelValues', "t('replay.labels.show')", '<LabelSize />', "t('replay.labels.declutter')", '<LabelSubtitles />', 'setSettings(true)']) expect(docks).toContain(part);
    expect(docks).not.toContain('UnitsSettings');
  });
});

describe('Stance as a label value', () => {
  const people = (): Dataset =>
    ({
      id: `st${Math.random()}`, name: 'st', count: 3, px: new Float32Array(3), py: new Float32Array(3), pz: new Float32Array(3),
      time: Float32Array.from([0, 1, 2]), personId: new Uint32Array(3), personLabels: ['A'], teamLabels: [], timeSorted: true,
      attrs: [{ name: 'stance', kind: 'category', categories: ['stand', 'crouch'], data: Uint32Array.from([0, 1, 1]), min: 0, max: 1 }],
    }) as unknown as Dataset;

  it('is offered where the recording says how people hold themselves, in the place of the vehicle', () => {
    const fields = datasetFields(people());
    expect(fields).toContain('stance');
    expect(everydayValues(fields)).toContain('stance');
    expect(everydayValues(fields)).not.toContain('vehicle');
    expect(everydayValues(['name', 'vehicle'])).toEqual(['name', 'vehicle']);
  });

  it('says the stance the figure holds, nothing for standing', () => {
    const d = people();
    const c = (time: number) => ({ d, unit: { name: 'A', team: -1 }, person: 0, time, session: -1, units: 'metric', pos: { x: 0, y: 0, z: 0 }, k: 1, ref: null }) as unknown as FieldContext;
    expect(fieldText(c(0.5), 'stance', () => '')).toBe('');
    expect(fieldText(c(1.5), 'stance', () => '')).toBe('crouched');
  });
});

describe('A stance the recording never says', () => {
  const made = (attrs: unknown[]): Dataset =>
    ({
      id: `sa${Math.random()}`, name: 'sa', count: 3, px: new Float32Array(3), py: new Float32Array(3), pz: new Float32Array(3),
      time: Float32Array.from([0, 1, 2]), personId: new Uint32Array(3), personLabels: ['A'], teamLabels: [], timeSorted: true, attrs,
    }) as unknown as Dataset;
  const word = (name: string, ...categories: string[]) => ({ name, kind: 'category', categories, data: Uint32Array.from([0, 0, categories.length - 1]), min: 0, max: 1 });

  it('is called assumed for a soldier, not where it is said, for a hero or a tank', () => {
    const agent = word('agent', 'Jett');
    const downed = { name: 'downed', kind: 'number', data: Float32Array.from([0, 0, 1]), min: 0, max: 1 };
    expect(stanceAssumed(made([agent, downed]), 0, 0)).toBe(true);
    // Knocked out is said.
    expect(stanceAssumed(made([agent, downed]), 0, 2)).toBe(false);
    expect(stancesAssumed(made([agent]))).toBe(true);
    expect(stancesAssumed(made([agent, word('stance', 'stand', 'crouch')]))).toBe(false);
    expect(stancesAssumed(made([word('hero', 'axe')]))).toBe(false);
    expect(stancesAssumed(made([word('kind', 'tank')]))).toBe(false);
  });
});

describe('Weapon held, state and side as label values', () => {
  const people = (): Dataset =>
    ({
      id: `ps${Math.random()}`, name: 'ps', count: 3, px: new Float32Array(3), py: new Float32Array(3), pz: new Float32Array(3),
      time: Float32Array.from([0, 1, 2]), personId: new Uint32Array(3), personLabels: ['A'], teamLabels: [], timeSorted: true,
      attrs: [
        { name: 'weaponState', kind: 'category', categories: ['low_ready', 'ads'], data: Uint32Array.from([0, 1, 1]), min: 0, max: 1 },
        { name: 'arrested', kind: 'number', data: Float32Array.from([0, 0, 1]), min: 0, max: 1 },
        { name: 'kind', kind: 'category', categories: ['suspect'], data: Uint32Array.from([0, 0, 0]), min: 0, max: 0 },
      ],
    }) as unknown as Dataset;

  it('are offered where the recording has them, and as everyday ticks', () => {
    const fields = datasetFields(people());
    for (const f of ['weapon', 'state', 'side']) expect(fields).toContain(f);
    expect(everydayValues(fields)).toEqual(expect.arrayContaining(['weapon', 'state']));
    expect(datasetFields({ ...people(), attrs: [] } as unknown as Dataset)).not.toContain('weapon');
  });

  it('say how the weapon is held, what became of them and whose side', () => {
    const d = people();
    const c = (time: number) => ({ d, unit: { name: 'A', team: -1 }, person: 0, time, session: -1, units: 'metric', pos: { x: 0, y: 0, z: 0 }, k: 1, ref: null }) as unknown as FieldContext;
    expect(fieldText(c(0.5), 'weapon', () => '')).toBe('low ready');
    expect(fieldText(c(1.5), 'weapon', () => '')).toBe('aiming down sights');
    expect(fieldText(c(0.5), 'state', () => '')).toBe('');
    expect(fieldText(c(2.5), 'state', () => '')).toBe('cuffed');
    expect(fieldText(c(0.5), 'side', () => '')).toBe('suspect');
  });
});

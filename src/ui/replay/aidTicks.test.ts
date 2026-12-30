/** The new layout's Lines and aids as ticks (aidTicks.ts): which ticks, grey where the recording lacks a line, and "For". */

import { describe, expect, it } from 'vitest';
import { DEFAULT_AIDS } from '../../state/replayStore';
import { aidTicks, aidsFor, forPatch } from './aidTicks';
import { headValues } from './rightNow';
import { linesIn } from '../docks/PartMore';
import { createElement, Fragment } from 'react';

const has = { radar: false, locks: true, links: true, engagement: false, sight: false };

describe('Lines and aids as ticks', () => {
  it('has four everyday ticks, and the aircraft lines only with aircraft', () => {
    expect(aidTicks(false, has).map((x) => x.key)).toEqual(['vectors', 'pathAhead', 'engagements', 'lineOfSight']);
    const air = aidTicks(true, has);
    expect(air.map((x) => x.key)).toEqual(['vectors', 'pathAhead', 'engagements', 'lineOfSight', 'attitudeLines', 'locks', 'radar', 'links']);
    // A line the recording cannot draw stays, grey.
    expect(air.filter((x) => x.missing).map((x) => x.key)).toEqual(['radar']);
  });

  it('"For" says the reach of the lines on, and changes only those', () => {
    const ticks = aidTicks(true, has);
    const aids = { ...DEFAULT_AIDS, vectors: 'off', pathAhead: 'all', engagements: 'off', attitudeLines: 'off', locks: 'all', radar: 'off', links: 'off' } as const;
    expect(aidsFor({ ...aids }, ticks, 'selected')).toBe('all');
    expect(aidsFor({ ...aids, pathAhead: 'off', locks: 'off' }, ticks, 'air')).toBe('air');
    expect(forPatch({ ...aids }, ticks, 'air')).toEqual({ pathAhead: 'air', locks: 'air' });
  });
});

describe('Right now on the card', () => {
  const text = (v: Record<string, string>) => (f: string) => v[f] ?? '';
  it('says the two main values the recording has now', () => {
    // Standing says nothing: speed and heading then.
    expect(headValues('person', ['stance', 'gs', 'heading', 'health'], text({ gs: '3 m/s', heading: '90°', health: '100' }))).toEqual(['3 m/s', '90°']);
    expect(headValues('person', ['stance', 'gs', 'heading'], text({ stance: 'crouched', gs: '1 m/s', heading: '9°' }))).toEqual(['crouched', '1 m/s']);
    // One speed for an aircraft: through the air where the data has it.
    expect(headValues('air', ['alt', 'tas', 'gs', 'g'], text({ alt: '4121 m', tas: '864 km/h', gs: '850 km/h' }))).toEqual(['4121 m', '864 km/h']);
    expect(headValues('air', ['alt', 'gs'], text({ alt: '4121 m', gs: '850 km/h' }))).toEqual(['4121 m', '850 km/h']);
    expect(headValues('ground', ['gs', 'heading', 'turretHeading'], text({ gs: '—', heading: '12°', turretHeading: '40°' }))).toEqual(['12°', '40°']);
    expect(headValues('sea', [], text({}))).toEqual([]);
  });
});

describe('More settings (n) in a part', () => {
  it('counts the lines that draw something', () => {
    const el = (k: string) => createElement('div', { key: k });
    expect(linesIn([el('a'), false, null, createElement(Fragment, null, el('b'), false, el('c')), [el('d'), el('e')]])).toBe(5);
    expect(linesIn([false, null, undefined])).toBe(0);
  });
});

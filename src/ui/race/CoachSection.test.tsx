import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => vi.stubGlobal('location', { search: '' }));

import type { Coach, CoachCorner } from '../../race/coach';
import { aboutTheCar, CornerRow, influenceSentence } from './CoachSection';

const corner = (over: Partial<CoachCorner>): CoachCorner => ({
  corner: 1, start: [0, 0, 0], middle: [1, 0, 1], end: [2, 0, 2], seconds: 5.4, best: 5, driver: 0.3, line: 0.1, unproven: 0, unsure: 0, certainty: 'medium', next: null, ...over,
} as CoachCorner);
const coach = { driver: 'Ann', seconds: 21, best: 20, paper: 20, laps: [], missing: [], influences: [], corners: [], order: [] } as unknown as Coach;
const html = (k: CoachCorner, open = true) => renderToStaticMarkup(<CornerRow coach={coach} k={k} rank={1} top={1} open={open} onOpen={() => {}} />);

describe('what a rally recording leaves open', () => {
  it('a wet road only makes it slower, and damage is said without a number', () => {
    expect(aboutTheCar({ kind: 'wet', seconds: 12.3 })).toBe('If the road was wet, the best time is up to 12.30 s slower.');
    expect(aboutTheCar({ kind: 'damage', seconds: 0 })).toBe('Damage is not counted: this is the best time of a car with nothing broken.');
  });
});

it('says what the fuel and the tyres cost the best lap', () => {
  expect(influenceSentence({ id: 'fuel', level: 41.5, seconds: 0.832 })).toBe('The 42 l of fuel on board cost 0.83 s in the best lap. (Calculated, not checked against real laps.)');
  expect(influenceSentence({ id: 'tyre-temp', factor: 0.971, seconds: 0.9, checked: true })).toBe('The tyres were not at their best temperature: 2.9% less grip, 0.90 s in the best lap.');
});

it('a gap in the recording names the corners it leaves out', () => {
  expect(aboutTheCar({ kind: 'gap', seconds: 0, corners: [3, 4] })).toBe('The recording has a gap here, so nothing is said about these corners: 3, 4. The rest of the lap counts.');
});

it('a best lap learned from laps alone says so', () => {
  expect(aboutTheCar({ kind: 'ownLaps', seconds: 1.4 })).toBe('Worked out from the recorded laps alone: it shows what this driver can already do, put together in one lap. The car itself may have more in it. It can be off by up to 1.40 s.');
});

describe('a corner of the simulated best lap', () => {
  it('puts what a driven lap shows first and keeps measured and calculated apart', () => {
    const k = corner({ next: { change: { kind: 'brakeLater', metres: 8 }, gain: 0.15 } });
    const row = (over: { quicker?: string; gain?: number; basis?: boolean }) => renderToStaticMarkup(<CornerRow coach={coach} k={k} rank={1} top={1} open={false} onOpen={() => {}} {...over} />);
    const measured = row({ quicker: 'Corner 1: lap 4 was 0.45 s faster here.', gain: 0.45, basis: true });
    // The number beside a row is the one it is sorted by.
    expect(measured).toMatch(/0\.45 s<\/span>.*measured<\/span>/);
    expect(measured).not.toContain('0.40 s');
    expect(row({ basis: true })).toMatch(/0\.40 s<\/span>.*calculated<\/span>/);
    expect(measured.indexOf('lap 4 was')).toBeLessThan(measured.indexOf('Measured:'));
    expect(measured).not.toContain('Rule of thumb');
    // Nothing driven to go by: the simple rule, which the simulation's own step did not beat on laps held back.
    expect(row({ basis: true })).toMatch(/Corner 1: carry more speed at the slowest point.*Rule of thumb.*No other loaded lap/);
    expect(row({})).toContain('The recorded lap is not loaded');
    for (const h of [measured, row({ basis: true })]) expect(h).not.toContain('Calculated only');
    expect(html(k)).toContain('Calculated only, and right less often than the rule of thumb when checked: Corner 1: brake 8 m later than in Ann&#x27;s lap, worth 0.15 s.');
  });

  it('splits its time into driving and line once opened', () => {
    expect(html(corner({}), false)).not.toContain('Driving a better line');
    expect(html(corner({}))).toContain('Driving the same line closer to the limit: 0.30 s');
    expect(html(corner({}))).toContain('Driving a better line: 0.10 s');
  });

  it('never shows a time to gain below zero', () => {
    const h = html(corner({ driver: -0.2, line: 0.6 }));
    expect(h).toContain('In Ann&#x27;s lap this line was driven 0.20 s faster than the simulated driver does it');
    expect(h).not.toMatch(/[-−]\d/);
    expect(html(corner({ driver: 0.5, line: -0.1 }))).toContain('costs 0.10 s here and wins it back elsewhere');
    expect(html(corner({ driver: 0.4, line: 0.001 }))).not.toContain('better line');
  });
});

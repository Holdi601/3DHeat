import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FOLLOW_MODES } from '../../state/replayStore';
import en from '../../i18n/locales/en/docks.json';
import { SHORTCUTS } from '../shell/shortcuts';
import { foeOf, neighbour } from './FollowChip';

const list = ['a', 'b', 'c', 'd'].map((key) => ({ key }));
const all = () => true;

describe('the players before and after the one followed', () => {
  it('go by the list and round its ends', () => {
    expect(neighbour(list, 'b', 1, all)?.key).toBe('c');
    expect(neighbour(list, 'd', 1, all)?.key).toBe('a');
    expect(neighbour(list, 'a', -1, all)?.key).toBe('d');
  });

  it('pass over who is hidden or gone, and say when nobody is left', () => {
    expect(neighbour(list, 'a', 1, (u) => u.key !== 'b' && u.key !== 'c')?.key).toBe('d');
    expect(neighbour(list, 'a', 1, (u) => u.key === 'a')).toBeNull();
    expect(neighbour([], null, 1, all)).toBeNull();
  });

  it('start at the list\'s start when the one followed is not in it', () => {
    expect(neighbour(list, 'x', 1, all)?.key).toBe('a');
    expect(neighbour(list, 'x', -1, all)?.key).toBe('d');
  });
});

describe('whom they are fighting', () => {
  const x = (a: number, b: number, t0: number, t1: number) => ({ a, b, t0, t1, byA: 1, byB: 0, hardEnd: t1 + 60, reason: 'contact' as const, by: -1, hardStart: 0, match: -1 });
  const e = { exchanges: [x(1, 2, 10, 20), x(1, 3, 24, 30), x(4, 5, 24, 30)], maxSpan: 60 };

  it('is the exchange nearest in time that they are in', () => {
    expect(foeOf(e, 1, 15)).toBe(2);
    expect(foeOf(e, 2, 15)).toBe(1);
    expect(foeOf(e, 1, 23)).toBe(3);
    expect(foeOf(e, 1, 27)).toBe(3);
    expect(foeOf(e, 6, 27)).toBeNull();
    expect(foeOf(e, 1, 90)).toBeNull();
  });
});

describe('the chip', () => {
  it('names every camera there is', () => {
    for (const m of FOLLOW_MODES) expect((en as Record<string, string>)[`docks.follow.${m}`]).toBeTruthy();
  });

  it('leaves the arrow keys to the camera', () => {
    for (const id of ['nextPlayer', 'prevPlayer', 'followToggle']) {
      const s = SHORTCUTS.find((k) => k.id === id)!;
      expect(s.keys.flat().some((c) => /[←→↑↓]/.test(c))).toBe(false);
    }
  });

  it('keeps no recording and lets go of its listener', () => {
    const src = readFileSync(join(__dirname, 'FollowChip.tsx'), 'utf8');
    expect(src).toMatch(/let cameFrom: \{ of: string;/);
    expect(src.match(/addEventListener/g)).toHaveLength(src.match(/removeEventListener/g)!.length);
  });
});

describe('the camera picker of the follow chip', () => {
  it('has what the Follow panel had for each camera: distance, target and swap, head-up display, looking ahead, the keys', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { createElement } = await import('react');
    const { CameraMore } = await import('./FollowChip');
    const index = { units: [], byKey: new Map(), personUnit: [] } as never;
    const html = (mode: (typeof FOLLOW_MODES)[number]) => renderToStaticMarkup(createElement(CameraMore, { mode, index, now: 0 }));
    expect(html('chase')).toContain('type="range"');
    expect(html('chase')).not.toContain('<select');
    expect(html('padlock')).toContain('<select');
    expect(html('padlock')).toContain('type="checkbox"');
    expect(html('satellite')).toContain(en['docks.follow.keys'].split(' · ')[0].replace('/', '&#x2F;').slice(0, 5));
  });
});

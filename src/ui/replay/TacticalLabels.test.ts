import { describe, expect, it } from 'vitest';
import { rangePairs, type LineText } from './TacticalLabels';
import { LabelRoom, TIER } from './labelRoom';

/** The words the shared pass writes, as the tactical labels write them ("1.2 km +3"). */
function readableTexts(items: LineText[], width: number, height: number): LineText[] {
  const room = new LabelRoom();
  let out: LineText[] = [];
  room.ask('lines', TIER.lines, items, width, height, (w) => (out = w.map(({ item, more }) => (more ? { ...item, s: `${item.s} +${more}` } : item))));
  room.flush();
  return out;
}

const text = (key: number, x: number, y: number, far: number): LineText => ({ key, x, y, w: 50, h: 15, far, s: `${key} m`, cls: 'replay-engage', at: [0, 0, far] });

describe('engagement lines and their words', () => {
  it('pairs every opponent in range, more than the old 60, the nearest first', () => {
    // 40 against 40 on a line, all within range of each other: 1,600 pairs.
    const tracks = Array.from({ length: 80 }, (_, i) => ({ person: i, x: i, team: i < 40 ? 0 : 1 }));
    const pairs = rangePairs(tracks, (p) => tracks[p].team, (p) => tracks[p].team, (a, b) => Math.abs(a.x - b.x), 1000);
    expect(pairs.length).toBe(1600);
    for (let i = 1; i < pairs.length; i++) expect(pairs[i].dist).toBeGreaterThanOrEqual(pairs[i - 1].dist);
    expect(new Set(pairs.map(({ a, b }) => `${a.person}:${b.person}`)).size).toBe(1600);
  });

  it('leaves out who is no one and those out of range', () => {
    const tracks = [0, 1, 2, 3].map((p) => ({ person: p, x: p * 10 }));
    const team = [0, 1, -1, 1];
    const pairs = rangePairs(tracks, (p) => team[p], (p) => team[p], (a, b) => Math.abs(a.x - b.x), 25);
    expect(pairs.map(({ a, b }) => [a.person, b.person])).toEqual([[0, 1]]);
  });

  it('writes every word that has room, more than 60', () => {
    const texts = Array.from({ length: 200 }, (_, i) => text(i, 40 + (i % 20) * 60, 20 + Math.floor(i / 20) * 20, i));
    const shown = readableTexts(texts, 1300, 260);
    expect(shown.length).toBe(200);
    expect(shown.every((t) => !/\+/.test(t.s))).toBe(true);
  });

  it('words on top of each other: the nearest written, the others counted at it', () => {
    const texts = Array.from({ length: 120 }, (_, i) => text(i, 500 + (i % 3), 300, 1000 - i));
    const shown = readableTexts(texts, 1000, 600);
    expect(shown.length).toBe(1);
    expect(shown[0].key).toBe(119);
    expect(shown[0].s).toBe('119 m +119');
  });
});

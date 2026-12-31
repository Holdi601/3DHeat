import { describe, expect, it } from 'vitest';
import { BigParts, cutBig, MAX_WHOLE, utf8 } from './viewParts';

const BYTES = 44 * 1024;
const text = JSON.stringify({ l: 5, s: { filters: Array.from({ length: 4000 }, (_, i) => `игрок "${i}" \u0000 漢字 😀`) } });

describe('a view message in pieces', () => {
  it('each fits, and together they are the message', () => {
    const cut = cutBig(text, 3, 'state', BYTES);
    expect(cut.length).toBeGreaterThan(3);
    for (const c of cut) expect(utf8(c)).toBeLessThanOrEqual(BYTES);
    const p = new BigParts();
    const got = cut.map((c, i) => p.take(1, c, i));
    expect(got.slice(0, -1).every((g) => g === null)).toBe(true);
    expect(got.at(-1)).toEqual({ kind: 'state', json: text });
    expect(p.take(1, '{"l":1,"s":{}}', 0)).toBeUndefined();
  });

  it('two members’ pieces do not mix, and one that lost a piece makes nothing', () => {
    const p = new BigParts();
    const a = cutBig(text, 1, 'change', BYTES);
    const b = cutBig(text.replaceAll('игрок', 'борец'), 1, 'change', BYTES);
    for (let i = 0; i < a.length - 1; i++) {
      expect(p.take(1, a[i], 0)).toBeNull();
      expect(p.take(2, b[i], 0)).toBeNull();
    }
    expect(p.take(1, a.at(-1)!, 0)?.json).toBe(text);
    expect(p.take(2, b.at(-1)!, 0)?.json).toContain('борец');
    for (let i = 0; i < a.length; i++) if (i !== 1) expect(p.take(1, a[i], 0)).toBeNull();
  });

  it('what a hostile member sends is bounded: sizes, counts, messages left open, forms', () => {
    const p = new BigParts();
    const big = (o: object) => JSON.stringify({ big: { id: 1, i: 0, n: 2, k: 'change', part: 'x', ...o } });
    for (const o of [{ n: 100_000 }, { n: -1 }, { i: 7 }, { i: 0.5 }, { id: 'a' }, { part: 5 }, { k: 'want' }, { k: '__proto__' }]) expect(p.take(1, big(o), 0)).toBeNull();
    expect(p.take(1, '{"big":null}', 0)).toBeNull();
    expect(p.take(1, '{"big":', 0)).toBeNull();
    // More text than a message may be: dropped on the way, not kept.
    const part = 'y'.repeat(40_000);
    for (let i = 0; i < 100; i++) expect(p.take(1, big({ i, n: 100, part }), 0)).toBeNull();
    // Messages begun and never ended: the oldest go.
    for (let id = 0; id < 500; id++) p.take(1, big({ id, part }), 0);
    for (let from = 0; from < 500; from++) p.take(from, big({ id: 1, part }), 0);
    const open = (p as unknown as { open: Map<number, unknown[]> }).open;
    expect(open.size).toBeLessThanOrEqual(64);
    expect(Math.max(...[...open.values()].map((o) => o.length))).toBeLessThanOrEqual(2);
    expect(MAX_WHOLE).toBeLessThanOrEqual(1_000_000);
    // Too late: what lay there half done is gone.
    p.clear();
    p.take(1, big({}), 0);
    expect(p.take(1, big({ i: 1 }), 60_000)).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import { packParts, partBuffers, unpackParts } from './partTable';

describe("a level's parts packed for the page", () => {
  it('come back as they went, each distinct reason said once', () => {
    const names = ['ground:Test', 'structure:Test @w breakable 7', '', 'Straße'];
    const classes = ['ground', 'structure', 'water', 'structure'] as const;
    const reasons = [{ key: 'a' }, { key: 'b', values: { n: 2 } }, { key: 'a' }, { key: 'b', values: { n: 2 } }];
    const packed = packParts(names, [...classes], reasons);
    expect(packed.reasons).toHaveLength(2);
    expect(partBuffers(packed).every((b) => b instanceof ArrayBuffer)).toBe(true);
    let said = 0;
    const out = unpackParts(packed, (m) => (said++, `${m.key}${m.values?.n ?? ''}`));
    expect(said).toBe(2);
    expect(out.names).toEqual(names);
    expect(out.classes).toEqual([...classes]);
    expect(out.reasons).toEqual(['a', 'b2', 'a', 'b2']);
  });

  it('hold no parts at all', () => {
    expect(unpackParts(packParts([], [], []), () => '')).toEqual({ names: [], classes: [], reasons: [] });
  });
});

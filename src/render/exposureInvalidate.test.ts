import { describe, expect, it } from 'vitest';
import { ExposureFollower } from './exposureFollow';

describe('a follow reading taken before the kind of heat changed', () => {
  it('is dropped when it lands, and a glide towards an old one stops', () => {
    const f = new ExposureFollower({ settleFrames: 1 });
    f.frame(true, true);
    const g = f.frame(false, true)!;
    expect(g).not.toBeNull();
    // A new kind of heat is metered afresh meanwhile.
    f.invalidate();
    expect(f.propose(g, 10, 40, 0)).toBe(false);
    expect(f.value(100)).toBeNull();
  });
});

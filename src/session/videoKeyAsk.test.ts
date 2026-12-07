import { describe, expect, it } from 'vitest';
import { keyAskDue } from './video';

describe('video key frame ask', () => {
  it('asks once the picture stood still past a resend, and again only as late', () => {
    // 150 ms round trip: a resend is in by about 200 ms; asked after 210 ms.
    expect(keyAskDue(1200, 1000, 0, 150)).toBe(false);
    expect(keyAskDue(1220, 1000, 0, 150)).toBe(true);
    // Asked at 1220: not again at once, again after another 210 ms still standing.
    expect(keyAskDue(1400, 1000, 1220, 150)).toBe(false);
    expect(keyAskDue(1440, 1000, 1220, 150)).toBe(true);
    // A frame shown (nothing announced since): never.
    expect(keyAskDue(5000, 0, 0, 150)).toBe(false);
    // On the LAN at least 200 ms; a long route waits longer.
    expect(keyAskDue(1190, 1000, 0, 2)).toBe(false);
    expect(keyAskDue(1210, 1000, 0, 2)).toBe(true);
    expect(keyAskDue(1450, 1000, 0, 400)).toBe(false);
    expect(keyAskDue(1470, 1000, 0, 400)).toBe(true);
  });
});

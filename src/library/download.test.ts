/** What a converter asks to download: read from the job's hint, and put together for several replays. */

import { describe, expect, it } from 'vitest';
import { downloadOf, minutes, together } from './download';

const game = { what: 'game', name: 'version 3', bytes: 2e9 };
const map = { what: 'map', name: 'Isle', bytes: 5e7 };
const d = (parts: Array<typeof game>, optional = false) => ({ bytes: parts.reduce((a, p) => a + p.bytes, 0), disk: 2 * parts.reduce((a, p) => a + p.bytes, 0), parts, folder: 'D:/games', optional });

describe('a download a converter asks for', () => {
  it('is read from the hint, and nothing else is', () => {
    expect(downloadOf(`download:${JSON.stringify(d([game]))}`)).toEqual(d([game]));
    for (const h of [null, 'oodle', 'install:x', 'download:', 'download:{}', 'download:{"bytes":1}']) expect(downloadOf(h)).toBeNull();
  });

  it('counts what two replays need once', () => {
    const all = together([d([game]), d([game, map])]);
    expect([all.bytes, all.parts.length, all.folder]).toEqual([2.05e9, 2, 'D:/games']);
    expect(all.disk).toBeCloseTo(4.1e9);
  });

  it('can be left out only when nobody needs it', () => {
    expect(together([d([map], true), d([game])]).optional).toBe(false);
    expect(together([d([map], true)]).optional).toBe(true);
  });

  it('takes some minutes', () => {
    expect([minutes(2e9), minutes(1e6)]).toEqual([5, 1]);
  });
});

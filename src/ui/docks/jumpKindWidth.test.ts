import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// DESIGN.md R3-4: the jump button on the transport row says its kind in full. German "Ausgeschaltet" lost its end at
// 86 px on 1366; the narrow cap now leaves room for the longest kind of every language (about 7 px a letter at 12 px,
// plus the chevron, gap and padding).
const KINDS = ['kills', 'mine', 'shots', 'nearMiss', 'objectives', 'gadgets', 'bookmarks', 'all', 'corners'];

describe('jump kind button width', () => {
  it('fits the longest kind in every language at every width', () => {
    const css = readFileSync(new URL('./docks.css', import.meta.url), 'utf8');
    const caps = [...css.matchAll(/\.dock-jump-kind \{[^}]*?max-width: (\d+)px/g)].map((m) => Number(m[1]));
    expect(caps.length).toBeGreaterThanOrEqual(2);
    const dir = new URL('../../i18n/locales/', import.meta.url);
    let longest = 0;
    for (const loc of readdirSync(dir)) {
      const d = JSON.parse(readFileSync(new URL(`${loc}/docks.json`, dir), 'utf8')) as Record<string, string>;
      for (const k of KINDS) longest = Math.max(longest, [...(d[`docks.jump.${k}`] ?? '')].length);
    }
    for (const cap of caps) expect(longest * 7 + 30).toBeLessThanOrEqual(cap);
  }, 30_000);
});

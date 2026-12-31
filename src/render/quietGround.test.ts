// The quiet ground where no level is loaded (DESIGN.md RA-21): faint lines, neutral centre lines, in every renderer.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GROUND_LINES } from './quietGround';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');

describe('the quiet ground', () => {
  it('only hints at the scale: no line past a third of full opacity, the tenth lines a little stronger', () => {
    for (const [, a] of Object.values(GROUND_LINES)) expect(a).toBeLessThanOrEqual(0.4);
    expect(GROUND_LINES.major[1]).toBeGreaterThan(GROUND_LINES.minor[1]);
  });

  it('is what both page renderers and the desktop viewport draw, with no red or blue centre line', () => {
    for (const f of ['./webgpu/renderer.ts', './webgl2/renderer.ts']) {
      const s = read(f);
      expect(s, f).toContain('GROUND_LINES.major : GROUND_LINES.minor');
      expect(s, f).not.toContain('0.45, 0.3, 0.3, 0.8');
    }
    const rs = read('../../native/crates/viewport/src/renderer.rs');
    expect(rs).toContain(`if major { (${GROUND_LINES.major.join(', ')}) } else { (${GROUND_LINES.minor.join(', ')}) }`);
    expect(rs).toContain(`let (cc, ca) = (${GROUND_LINES.centre.join(', ')});`);
    expect(rs).not.toContain('0.45, 0.3, 0.3, 0.8');
  });
});

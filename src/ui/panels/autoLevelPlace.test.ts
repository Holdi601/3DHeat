import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(__dirname, '../../app.css'), 'utf8');
const rule = (selector: string) => css.slice(css.indexOf(`${selector} {`)).split('}')[0];

describe('the notice that the map shown is another one', () => {
  // At 1444 px its start lay under the open coordinate box, so it could not be read (2026-12-31).
  it('starts right of the open coordinate box and wraps', () => {
    const beside = rule('.inspect-hud:has(.cam-readout) ~ :is(.auto-level-mismatch, .auto-level-error)');
    const hudLeft = Number(/\n\s*left: (\d+)px/.exec(rule('.inspect-hud'))![1]);
    // The coordinate box is about 300 px wide with long numbers.
    expect(Number(/\n\s*left: (\d+)px/.exec(beside)![1])).toBeGreaterThanOrEqual(hudLeft + 300 + 8);
    expect(beside).toMatch(/transform: none/);
    expect(beside).toMatch(/white-space: normal/);
    // Both sit in the same stage, the coordinate box first: the sibling selector reaches the notice.
    const app = readFileSync(join(__dirname, '../../App.tsx'), 'utf8');
    expect(app.indexOf('<InspectHud />')).toBeLessThan(app.indexOf('<AutoLevelChip />'));
  });
});

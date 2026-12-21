import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = (f: string) => readFileSync(join(__dirname, f), 'utf8');
const rule = (text: string, selector: string) => text.slice(text.indexOf(`${selector} {`)).split('}')[0];

describe('the note that the last work is back', () => {
  // It lay over the quick bar for half a minute after every start (2026-12-21). On a real page: tools/check-ui-parts.mjs.
  it('stands at the bottom, the quick bar and the marking bar at the top', () => {
    expect(rule(css('restoredBar.css'), '.restored-bar')).toMatch(/\n\s*bottom:/);
    expect(rule(css('restoredBar.css'), '.restored-bar')).not.toMatch(/\n\s*top:/);
    expect(rule(css('../shell/shell.css'), '.quick-bar')).toMatch(/\n\s*top:/);
    expect(rule(css('../marks/marks.css'), '.mark-bar')).toMatch(/\n\s*top:/);
  });

  // At 1000 px it covered the legend's scale (2026-12-21): both stand at the bottom, and the middle meets the right end.
  it('goes over the heat legend before the two can meet', () => {
    const own = css('restoredBar.css');
    const px = (text: string, prop: string) => Number(new RegExp(`\\n\\s*${prop}: (\\d+)px`).exec(text)![1]);
    const legend = rule(css('../../app.css'), '.heat-legend');
    const narrow = Number(/@container stage \(max-width: (\d+)px\)/.exec(own)![1]);
    // The note on one line is 366 px wide.
    expect(narrow / 2).toBeGreaterThanOrEqual(px(legend, 'right') + px(legend, 'width') + 366 / 2);
    // The legend is up to 90 px high.
    expect(px(rule(own, '.stage:has(.heat-legend) .restored-bar'), 'bottom')).toBeGreaterThanOrEqual(px(legend, 'bottom') + 90);
  });
});

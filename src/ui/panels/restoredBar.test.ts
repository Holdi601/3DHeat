import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = (f: string) => readFileSync(join(__dirname, f), 'utf8');
const rule = (text: string, selector: string) => text.slice(text.indexOf(`${selector} {`)).split('}')[0];

describe('the note that the last work is back', () => {
  // It lay over the quick bar for half a minute after every start (2026-12-21). On a real page: tools/check-notice-clear.mjs.
  it('stands at the bottom, the quick bar and the marking bar at the top', () => {
    expect(rule(css('restoredBar.css'), '.restored-bar')).toMatch(/\n\s*bottom:/);
    expect(rule(css('restoredBar.css'), '.restored-bar')).not.toMatch(/\n\s*top:/);
    expect(rule(css('../shell/shell.css'), '.quick-bar')).toMatch(/\n\s*top:/);
    expect(rule(css('../marks/marks.css'), '.mark-bar')).toMatch(/\n\s*top:/);
  });
});

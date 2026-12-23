import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (f: string) => readFileSync(f, 'utf8').replace(/\r\n/g, '\n');

describe('"Find a setting" on a Display page', () => {
  it('has class names of its own: sharing the top bar\'s .dock-find stacked "Find anything" into two lines', () => {
    const css = read('src/ui/docks/docks.css');
    expect(css.match(/\n\.dock-find \{/g)).toHaveLength(1);
    expect(css).toContain('\n.set-find {');
    const find = read('src/ui/docks/FindSetting.tsx');
    expect(find).not.toMatch(/dock-find/);
    expect(find).toContain('set-find-box');
    expect(read('src/ui/docks/TopBar.tsx')).toContain('className="dock-find"');
  });
});

describe('the abilities arrow\'s four parts', () => {
  it('stand under the arrow whatever the order of the style sheets: the pop wins over .dock-pop', () => {
    const css = read('src/ui/docks/caption.css');
    const at = css.indexOf('\n.dock-pop.ability-pop {');
    expect(at).toBeGreaterThan(0);
    const rule = css.slice(at, css.indexOf('}', at));
    for (const p of ['position: fixed;', 'right: auto;', 'bottom: auto;']) expect(rule).toContain(p);
  });
});

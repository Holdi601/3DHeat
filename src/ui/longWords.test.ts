import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const rule = (css: string, sel: string) => {
  const at = css.indexOf(`\n${sel} {`);
  return at < 0 ? '' : css.slice(at, css.indexOf('}', at));
};

describe('long words: the Data window side column', () => {
  it('lets the start-over buttons wrap, so a long German label stays in the column', () => {
    const css = readFileSync('src/ui/docks/dataWindow.css', 'utf8').replace(/\r\n/g, '\n');
    expect(rule(css, '.dw-over .row button')).toMatch(/white-space: normal;/);
  });
});

describe('the analysis window head', () => {
  it('keeps its X in the corner when the tools wrap onto a second line', () => {
    const css = readFileSync('src/ui/notes/notes.css', 'utf8').replace(/\r\n/g, '\n');
    expect(rule(css, '.analysis-head')).toMatch(/position: relative;/);
    expect(rule(css, '.analysis-head > .way-x')).toMatch(/position: absolute;[\s\S]*right: var\(--sp-3\);/);
  });
});

describe('the race bar at 1366', () => {
  it('shows the graphs button as its icon, so the bar ends inside its row in German too', () => {
    const css = readFileSync('src/ui/docks/docks.css', 'utf8').replace(/\r\n/g, '\n');
    const narrow = css.slice(css.indexOf('@media (max-width: 1499px) {\n  .app.docks .race-transport {'));
    expect(narrow.slice(0, narrow.indexOf('\n}\n'))).toMatch(/\.app\.docks \.race-transport \.dock-charts > span \{\s*display: none;/);
  });
});

describe('the + Filter menu', () => {
  it('stands under its button whatever the order of the style sheets: it wins over .dock-pop', () => {
    const css = readFileSync('src/ui/docks/lens.css', 'utf8').replace(/\r\n/g, '\n');
    const r = rule(css, '.dock-pop.filter-pop');
    for (const p of ['position: fixed;', 'right: auto;', 'bottom: auto;', 'top: var(--pop-top']) expect(r).toContain(p);
  });
});

describe('pop-ups that are a .dock-pop as well', () => {
  it('place themselves over .dock-pop, whatever sheet comes last and wherever in it the rule stands', () => {
    const dir = 'src/ui/docks';
    const tsx = readdirSync(dir).filter((f) => f.endsWith('.tsx')).map((f) => readFileSync(`${dir}/${f}`, 'utf8')).join('\n');
    const kinds = new Set([...tsx.matchAll(/["`]dock-pop ([a-z-]+)/g)].map((m) => m[1]));
    expect(kinds.size).toBeGreaterThan(1);
    const css = readdirSync(dir).filter((f) => f.endsWith('.css')).map((f) => readFileSync(`${dir}/${f}`, 'utf8').replace(/\r\n/g, '\n')).join('\n');
    for (const k of kinds) {
      // Its own place: written as `.dock-pop.<kind>`, never as `.<kind>` alone, which the base rule may beat.
      expect(css, k).not.toMatch(new RegExp(`\\n\\.${k} \\{[^}]*\\b(position|top|right|bottom|left):`));
    }
  });
});

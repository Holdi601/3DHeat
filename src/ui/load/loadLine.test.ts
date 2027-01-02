import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

/** The z-index the last rule for exactly `selector` gives. */
function zOf(file: string, selector: string): number {
  const css = readFileSync(join(__dirname, file), 'utf8');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].replace(/\/\*[\s\S]*?\*\//g, '').trim() === selector);
  return Number(/z-index:\s*(\d+)/.exec(rules.map((m) => m[2]).join(''))?.[1]);
}

it('the load line lies under the load card: its Load button can always be pressed', () => {
  const line = zOf('loadLine.css', '.stage:has(.load-card) .load-line');
  expect(line).toBeGreaterThan(0);
  expect(line).toBeLessThan(zOf('../../app.css', '.load-card'));
});

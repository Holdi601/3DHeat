import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The Match tab's panels take the matches' spans and the unit index from the frames' jobs (`useSoon`), never by
 * working them out whole in their render: with 17 War Thunder matches (4M rows) opened at load, `matchesOf` held a
 * frame 48 ms in the matches list and `unitsOf` 32 ms in the chart dock. The places still asking for the unit
 * index whole (in a frame callback, a handler, or a panel's render) are listed by file and count, so none is added;
 * the insights caster (not in the tab) may take the matches whole.
 */
const WHOLE = /\b(matchesOf|unitsOf)\(\s*dataset\s*\)/;
const ALLOWED: Record<string, number> = {
  'Caster.tsx': 1,
  'CockpitHud.tsx': 1,
  'DisplayPanel.tsx': 1,
  'RangesPanel.tsx': 1,
  'ReplayMarks.tsx': 1,
  'StatsPanel.tsx': 2,
  'TacticalHud.tsx': 2,
  'TacticalLabels.tsx': 1,
};

function tsx(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...tsx(p));
    else if (e.name.endsWith('.tsx')) out.push(p);
  }
  return out;
}

describe('whole jobs in the panels’ render', () => {
  it('no matchesOf(dataset) or unitsOf(dataset) in a component of the Match tab', () => {
    const bad: string[] = [];
    for (const f of tsx(join(__dirname, '..'))) {
      const name = f.split(/[\\/]/).pop()!;
      const hits = readFileSync(f, 'utf8')
        .split(/\r?\n/)
        .map((line, i) => (WHOLE.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line) ? `${name}:${i + 1}: ${line.trim()}` : ''))
        .filter(Boolean);
      if (hits.length > (ALLOWED[name] ?? 0)) bad.push(...hits);
    }
    expect(bad).toEqual([]);
  });
});

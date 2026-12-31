import { describe, expect, it } from 'vitest';
import { sourceFiles } from '../../../tools/source-files.mjs';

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

describe('whole jobs in the panels’ render', () => {
  it('no matchesOf(dataset) or unitsOf(dataset) in a component of the Match tab', () => {
    const bad: string[] = [];
    for (const { rel, text } of sourceFiles({ tests: true })) {
      if (!rel.startsWith('ui/') || !rel.endsWith('.tsx')) continue;
      const name = rel.split('/').pop()!;
      const hits = text
        .split(/\r?\n/)
        .map((line, i) => (WHOLE.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line) ? `${name}:${i + 1}: ${line.trim()}` : ''))
        .filter(Boolean);
      if (hits.length > (ALLOWED[name] ?? 0)) bad.push(...hits);
    }
    expect(bad).toEqual([]);
  });
});

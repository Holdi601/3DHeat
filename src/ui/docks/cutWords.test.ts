import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const src = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('no cut words in the legend and the area row (DESIGN.md RA-19)', () => {
  it("wraps a difference side's name to two lines before cutting it", () => {
    const css = src('../../app.css');
    const rule = css.slice(css.indexOf('.heat-legend-sides span {'), css.indexOf('}', css.indexOf('.heat-legend-sides span {')));
    expect(rule).toContain('-webkit-line-clamp: 2;');
    expect(rule).not.toContain('white-space: nowrap');
  });

  it('gives the include / exclude choice of an area the width of its longest word', () => {
    const row = src('../panels/VolumePanel.tsx');
    expect(row).toContain("title={t('volumes.row.opTitle')} style={{ flex: '0 0 auto', width: 'auto' }}");
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { csvToTsv } from './VersusPanel';

const en = (file: string) => JSON.parse(readFileSync(new URL(`../../i18n/locales/en/${file}.json`, import.meta.url), 'utf8')) as Record<string, string>;

// DESIGN.md RA-6: one word list for the whole app, the mock's: moments, knock-outs made / knocked out, "Copy as a table" and "Picture".
describe('the workshop words are gone', () => {
  it('says moments and knock-outs, not rows, kills and deaths', () => {
    expect(en('compare')['compare.m.rows']).toBe('Moments');
    expect(en('versus')['versus.metric.kills']).toBe('Knock-outs made');
    expect(en('versus')['versus.metric.deaths']).toBe('Knocked out');
    for (const f of ['compare', 'versus', 'mass', 'breakdown', 'charts']) for (const v of Object.values(en(f))) expect(['Rows', 'Kills', 'Deaths', 'K/D']).not.toContain(v);
  });
  it('names no sidebar and no samples in the team view', () => {
    for (const [k, v] of Object.entries(en('heat'))) if (k.startsWith('heat.teamPanel.')) expect(v).not.toMatch(/sidebar|sample|\bCube/i);
  });
  it('copies the table as tab-separated cells, quotes and commas inside a cell kept', () => {
    expect(csvToTsv('group,"a, b","say ""hi"""\nx,1,2')).toBe('group\ta, b\tsay "hi"\nx\t1\t2');
    expect(csvToTsv('"two\nlines",1')).toBe('two lines\t1');
  });
  it('shows Copy as a table and Picture; CSV, SVG and Pin behind More', () => {
    const src = readFileSync(new URL('./VersusPanel.tsx', import.meta.url), 'utf8');
    expect(src).not.toMatch(/>\s*(CSV|SVG|PNG)\s*</);
    expect(src.indexOf('data-testid="vs-picture"')).toBeLessThan(src.indexOf('<details className="vs-more">'));
    expect(src.indexOf('<details className="vs-more">')).toBeLessThan(src.indexOf("t('versus.pin')"));
  });
});

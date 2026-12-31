import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// DESIGN.md RA-12: a session opened with gaps says it in one line with the file's name, and one button "Find it…".
describe('the open report of a session with gaps', () => {
  it('names the missing file in one line and has one button before More', () => {
    const en = JSON.parse(readFileSync(new URL('../../i18n/locales/en/session.json', import.meta.url), 'utf8')) as Record<string, string>;
    expect(en['session.report.needs']).toContain('{name}');
    expect(en['session.report.findIt']).toBe('Find it…');
    const src = readFileSync(new URL('./SessionPanel.tsx', import.meta.url), 'utf8');
    const find = src.indexOf('data-testid="session-find-it"');
    const more = src.indexOf('<details className="session-more">', find);
    expect(find).toBeGreaterThan(0);
    expect(more).toBeGreaterThan(find);
    expect(src.indexOf("t('session.report.findFiles')", find)).toBeGreaterThan(more);
    expect(src.indexOf("t('session.report.whereData')", find)).toBeGreaterThan(more);
  });
});

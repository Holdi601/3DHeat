import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// DESIGN.md RA-26: one state per report. While it waits: "Waiting: it goes out by itself when the service is back."
// The thank-you only once it is sent.
describe('a report says one state at a time', () => {
  it('thanks only once the report is sent', () => {
    const src = readFileSync(new URL('./ReportsWindow.tsx', import.meta.url), 'utf8');
    expect(src).toContain("{!!m.issue && !m.refused && !m.deleting && !m.thread.some((s) => s.who !== 'you') && <p className=\"reports-dim\">{t('reports.kept')}</p>}");
    const en = JSON.parse(readFileSync(new URL('../../i18n/locales/en/reports.json', import.meta.url), 'utf8')) as Record<string, string>;
    expect(en['reports.state.waiting']).toBe('Waiting: it goes out by itself when the service is back.');
    expect(en['reports.kept']).toMatch(/was sent/);
    expect(en['reports.wait.old']).not.toMatch(/sent by itself/);
  });
});

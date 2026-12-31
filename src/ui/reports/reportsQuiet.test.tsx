import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Words } from './ReportsWindow';
import { shortWhen } from '../../i18n';
import { toast, toastTexts, windowOpened } from '../shell/kit';

const src = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('reports said quietly (DESIGN.md RA-27, RA-28, RA-29)', () => {
  it('draws what was written as text, never as HTML, and says when as short as it can (RA-27)', () => {
    const html = renderToStaticMarkup(<Words who="developer" at={new Date(2026, 11, 30, 23, 59)} text="The heat <b>vanished</b>" />);
    expect(html).toContain('&lt;b&gt;vanished&lt;/b&gt;');
    const now = new Date(2026, 11, 30, 23, 59, 30);
    expect(shortWhen(new Date(2026, 11, 30, 23, 59, 1), now)).toMatch(/^Today \d/);
    expect(shortWhen(new Date(2026, 11, 30, 23, 59, 1), now)).not.toMatch(/:\d\d:\d\d/);
    expect(shortWhen(new Date(2026, 10, 3), now)).toBe('Nov 3');
    expect(shortWhen(new Date(2025, 10, 3), now)).toBe('Nov 3, 2025');
  });

  it('puts the word beside the icon from 1600 px, and the review pictures write a normal sentence (RA-27)', () => {
    expect(src('./ReportsButton.tsx')).toContain('<span className="reports-word">{t(\'reports.word\')}</span>');
    expect(src('./reports.css')).toMatch(/@media \(min-width: 1600px\) \{[^@]*\.reports-btn \.reports-word \{\n {4}display: inline;/);
    expect(src('../../../tools/smoke-reports.mjs')).not.toContain('<b>vanished</b>');
  });

  it('keeps Send the one main button, the ZIP buttons behind More (RA-28)', () => {
    const w = src('./ReportsWindow.tsx');
    const more = w.slice(w.indexOf('<details className="reports-more"'), w.indexOf('</details>', w.indexOf('<details className="reports-more"')));
    expect(more).toContain("t('reports.addZip')");
    expect(more).toContain("t('reports.saveZip')");
    expect(more).not.toContain('reports-send');
  });

  it('asks the question as the title, and news waits while a window is open (RA-29)', () => {
    expect(src('./ReportsWindow.tsx')).toContain("confirmDialog(t('reports.delete.ask'), t('reports.delete'), t('reports.delete.title'))");
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    windowOpened(true);
    toast('Your last level and view are back');
    toast('This did not work', 'warn');
    // The failure is said at once; the news waits for the window.
    expect(toastTexts()).toEqual(['This did not work']);
    windowOpened(false);
    expect(toastTexts()).toEqual(['This did not work', 'Your last level and view are back']);
    vi.runAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
});

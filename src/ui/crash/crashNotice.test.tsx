import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { useCrashReports } from '../../crash/reports';
import { CrashHost, CrashNotices } from './CrashUI';

// DESIGN.md RA-1: the first-start sentence about crash reports is a notice of the caption row in the docks layout, not a
// bar across the whole window; the sentence itself stays whole and readable before anything is sent.
describe('crash notice place', () => {
  it('reads the whole sentence on first start, with its OK', () => {
    useCrashReports.getInitialState().told = false;
    const html = renderToStaticMarkup(<CrashNotices />);
    expect(html).toContain('data-testid="crash-first"');
    expect(html).toContain('never your data');
  });
  it('is not drawn by the host when the caption row has it', () => {
    useCrashReports.getInitialState().told = false;
    expect(renderToStaticMarkup(<CrashHost notices={false} />)).not.toContain('crash-first');
    expect(renderToStaticMarkup(<CrashHost />)).toContain('crash-first');
  });
  it('stands in the caption row of the docks layout, the host keeps it only in the classic one', () => {
    const app = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8');
    expect(app).toMatch(/<div className="dock-caption">\s*<CrashNotices \/>/);
    expect(app).toContain('<CrashHost notices={!docks} />');
    const css = readFileSync(new URL('./crash.css', import.meta.url), 'utf8');
    expect(css).toContain('.dock-caption .crash-notice');
  });
});

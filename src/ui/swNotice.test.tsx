import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { useStore } from '../state/store';
import { useShell } from './shell/shellStore';
import { SoftwareRenderingNotice, SoftwareRenderingWarning } from './SoftwareRenderingWarning';

// DESIGN.md RA-11: running without the graphics card is a caption-row notice in the new layout, with "How to fix it";
// not a card inside the Display page that nobody sees with the page closed.
describe('the software rendering notice', () => {
  it('stands in the caption row in the new layout, the card only in the classic one', () => {
    useStore.getInitialState().budgets = { ...useStore.getInitialState().budgets, gpuName: 'Google SwiftShader' };
    useShell.getInitialState().layout = 'docks';
    expect(renderToStaticMarkup(<SoftwareRenderingWarning />)).toBe('');
    const notice = renderToStaticMarkup(<SoftwareRenderingNotice />);
    expect(notice).toContain('data-testid="software-rendering-notice"');
    expect(notice).toContain('data-testid="software-rendering-fix"');
    useShell.getInitialState().layout = 'classic';
    expect(renderToStaticMarkup(<SoftwareRenderingWarning />)).toContain('software-rendering-warning');
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    expect(app).toMatch(/<CrashNotices \/>\s*<SoftwareRenderingNotice \/>/);
  });
});

import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { useShell } from '../shell/shellStore';
import { useStore } from '../../state/store';
import type { Dataset } from '../../state/types';
import { showAsk, useAskShown } from './askPlace';
import { DockStrip } from './Inspector';
import { openPage, pressPage } from './pages';

beforeEach(() => {
  useAskShown.setState({ shown: false });
  useShell.setState({ pageHidden: false });
});

describe('Ask, the rail entry below Views', () => {
  it('is not on the rail with nothing loaded: it cannot answer yet (DESIGN.md RA-10)', () => {
    useStore.getInitialState().dataset = null;
    expect(renderToStaticMarkup(<DockStrip />)).not.toContain('data-testid="page-ask"');
  });
  it('is on the rail after the five pages', () => {
    useStore.getInitialState().dataset = {} as Dataset;
    const html = renderToStaticMarkup(<DockStrip />);
    expect(html).toContain('data-testid="page-ask"');
    expect(html.indexOf('data-testid="page-views"')).toBeLessThan(html.indexOf('data-testid="page-ask"'));
    useStore.getInitialState().dataset = null;
  });
  it('takes the page place, and a page button brings the page back instead of closing it', () => {
    useShell.setState({ pageHidden: true });
    showAsk(true);
    expect(useAskShown.getState().shown).toBe(true);
    expect(useShell.getState().pageHidden).toBe(false);
    pressPage('display');
    expect(useAskShown.getState().shown).toBe(false);
    expect(useShell.getState().pageHidden).toBe(false);
    showAsk(true);
    openPage('analyse');
    expect(useAskShown.getState().shown).toBe(false);
  });
});

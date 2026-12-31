import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import en from '../../i18n/locales/en/insights.json';
import { sureOf } from '../../insights/sure';
import { useAi } from '../../insights/ai/settings';
import { AiSettingsDialog } from './AiSettings';
import { apart } from './FindingOverlay';
import { clockText, formatParam, sideName } from './say';
import { SureCell, useExpert } from './Sure';

afterEach(() => useExpert.setState({ open: false }));

describe('how sure, in plain words (DESIGN.md RA-20)', () => {
  it('has three steps', () => expect([0.001, 0.02, 0.05, 0.4].map(sureOf)).toEqual(['high', 'medium', 'low', 'low']));
  it('shows the number to those who ask only', () => {
    const plain = renderToStaticMarkup(<SureCell q={0.02} />);
    expect(plain).toContain(en['insights.sure.medium']);
    expect(plain).not.toMatch(/0\.02|q /);
    useExpert.getInitialState().open = true;
    expect(renderToStaticMarkup(<SureCell q={0.02} />)).toContain('q 0.02');
    useExpert.getInitialState().open = false;
  });
});

describe('the numbers on the map keep apart (RA-23)', () => {
  it('none lies on another, and one that has room stays where it is', () => {
    const at: [number, number][] = [
      [100, 100],
      [104, 100],
      [100, 103],
      [98, 99],
      [300, 100],
    ];
    const put: [number, number][] = [];
    for (const [x, y] of at) {
      const [dx, dy] = apart(x, y, put, [0, 0]);
      put.push([x + dx, y + dy]);
    }
    expect(put[0]).toEqual([100, 100]);
    expect(put[4]).toEqual([300, 100]);
    for (let i = 0; i < put.length; i++) for (let j = 0; j < i; j++) expect(Math.hypot(put[i][0] - put[j][0], put[i][1] - put[j][1])).toBeGreaterThan(24);
  });
});

describe('connecting an assistant (RA-24)', () => {
  it('begins with three places and what goes there; the form is under Advanced', () => {
    expect(useAi.getState().enabled).toBe(false);
    const html = renderToStaticMarkup(<AiSettingsDialog inline onClose={() => {}} />);
    expect(html.match(/type="radio"/g)).toHaveLength(3);
    const [first, advanced] = html.split('<details class="ins-ai-more">');
    expect(first).not.toMatch(/type="(url|password)"|<select/);
    expect(first).toContain('Never: single rows');
    expect(advanced).toMatch(/type="url"/);
  });
});

describe('sides and things by a reader’s words', () => {
  it('a colour in their language, a bare number with "side", the rest as the data has it', () => {
    expect(['red', 'Blue', '2', 'Dire', 'Redoubt'].map(sideName)).toEqual(['Red', 'Blue', 'side 2', 'Dire', 'Redoubt']);
    expect(formatParam('team', 'red', false)).toBe('Red');
    expect([267, 5400, 141235].map(clockText)).toEqual(['4:27', '90:00', '39:13:55']);
    expect(formatParam('used', 'smoke_screen__mk2', false)).toBe('smoke screen mk2');
  });
});

import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import en from '../../i18n/locales/en/insights.json';
import { sureOf } from '../../insights/sure';
import { useAi } from '../../insights/ai/settings';
import { AiSettingsDialog } from './AiSettings';
import { apart } from './FindingOverlay';
import { setLanguage, t } from '../../i18n';
import { clockText, formatParam, pctText, sentenceValues, sideName } from './say';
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
  it('says before anything goes out that a server is elsewhere and the way to it is open', () => {
    const was = useAi.getInitialState().local;
    const shown = (url: string) => {
      useAi.getInitialState().local = [url, 'm'];
      return renderToStaticMarkup(<AiSettingsDialog inline onClose={() => {}} />).split('<details class="ins-ai-more">')[0];
    };
    const away = shown('http://100.64.0.1:8000/v1');
    expect(away).toContain('It is not on this computer');
    expect(away).toContain('Not encrypted: whoever runs a network on the way to 100.64.0.1:8000');
    expect(shown('http://192.168.1.5:8000/v1')).toContain('another machine in your network');
    expect(shown('http://192.168.1.5:8000/v1')).not.toContain('Not encrypted');
    expect(shown('http://localhost:8000/v1')).toContain('The model server on this computer');
    useAi.getInitialState().local = was;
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

describe('none and all are said as that', () => {
  afterEach(() => void setLanguage('en'));
  const say = (key: string, params: Record<string, number | string>) => t(`analysis.ins.${key}`, sentenceValues(params, false));
  it('no fight and every fight, never 0% or 100%', async () => {
    await setLanguage('de');
    expect(say('contrast.sidePlace.weak.what', { team: 'red', herePct: 0, kills: 0, deaths: 166 })).toBe('Rot gewinnt hier keinen Kampf (0 Abschüsse, 166 Tode).');
    expect(say('contrast.sidePlace.what', { team: 'blue', herePct: 1, kills: 1200, deaths: 0 })).toBe('Blau gewinnt hier jeden Kampf (1.200 Abschüsse, 0 Tode).');
    expect(say('contrast.sidePlace.what', { team: 'blue', herePct: 0.995, kills: 182, deaths: 1 })).toBe('Blau gewinnt 99,5% der Kämpfe aus diesem Gebiet (182 Abschüsse, 1 Tod).');
    expect(say('conditions.weapon.less.what', { weapon: 'X', herePct: 0, hits: 0, total: 40 })).toBe('X traf mit keinem von 40 Schüssen.');
    expect(say('conditions.height.what', { leastMetres: 200, herePct: 1, hits: 30, total: 30 })).toContain('gewann jeden Kampf (30)');
    await setLanguage('en');
    expect(say('contrast.vehicle.weak.what', { vehicle: 'X', herePct: 0, kills: 0, deaths: 1 })).toBe('X does not win a single fight (0 knock-outs, 1 death).');
    expect(say('contrast.weaponPlace.compare', { elsePct: 0 })).toBe('Everywhere else it makes none.');
  });
  it('a share short of all is not said as all, and a thousand is no "one"', async () => {
    expect([0.9951, 0.99999, 1, 0].map(pctText)).toEqual(['99.5%', '99.9%', '100%', '0%']);
    await setLanguage('de');
    expect(t('analysis.ins.contrast.vehicle.what', sentenceValues({ vehicle: 'X', herePct: 0.5, kills: 1000, deaths: 1000 }, false))).toContain('1.000 Abschüsse, 1.000 Tode');
  });
});

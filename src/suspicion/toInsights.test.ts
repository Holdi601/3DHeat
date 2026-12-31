import { beforeEach, describe, expect, it } from 'vitest';
import { debriefPrompt } from '../insights/ai/prompt';
import { isPersonal, mergeLater, withoutPersonal } from '../insights/later';
import { baseDebrief } from '../insights/narrate';
import { reportForModel } from '../insights/seam';
import { useInsights } from '../insights/store';
import type { Insight, InsightReport } from '../insights/types';
import { viewerHost } from '../commands/host';
import { t } from '../i18n';
import { insightText } from '../ui/insights/say';
import type { Scored } from './score';
import { suspicionInsights, withSuspicion } from './toInsights';
import type { PlayerVerdict } from './types';

const NAME = 'Made Up Marta';
const KEY = '7656-made-up';

function player(name: string, key: string, likelihood: number, range: [number, number]): PlayerVerdict {
  return {
    key, name, matches: ['m1', 'm2'], likelihood, range, moments: 240, llr: 3, top: [],
    signals: { enter: { n: 60, unusual: 40, llr: 2.4, p: 1e-6 }, snap: { n: 90, unusual: 3, llr: 0.6, p: 0.01 }, pull: { n: 90, unusual: 0, llr: 0, p: 0.7 } },
  };
}

const scored = {
  players: [player(NAME, KEY, 0.991, [0.7, 0.999]), player('Someone Else', 'k2', 0.3, [0.01, 0.6]), player('Not Loaded', 'k3', 0.9, [0.4, 0.95])],
} as unknown as Scored;

const place: Insight = {
  id: 'zones.hot:1', detector: 'zones', kind: 'zones.hot', sentence: { key: 'insights.say.zones.hot', params: { deaths: 9, ratio: 3 } }, strength: 0.6,
  effect: { measure: 'rateRatio', value: 3, raw: 3, lo: 2, hi: 4 }, confidence: { p: 0.001, q: 0.01, level: 'high', tests: 20, method: '' }, evidence: { deaths: 9 },
  place: null, time: null, filters: [], subject: {},
};

const report = (): InsightReport =>
  ({
    schema: 'heat3d.insights/1', dataset: { name: 'made up', matches: 2, persons: 3, shownRows: 100, rows: 100, exposure: 'seconds', upm: 1 }, grid: { nx: 1, nz: 1, fine: 1 }, baseline: {}, fdr: 0.05,
    detectors: [{ id: 'zones', ran: true, tests: 20, found: 1, ms: 1 }], insights: [place], elapsedMs: 1,
  }) as unknown as InsightReport;

const persons = ['Someone Else', NAME];

describe('players worth a look among the findings', () => {
  it('tells of those the check is fairly sure about and the data has, with the caution in the sentence', () => {
    const { list, run } = suspicionInsights(scored, persons);
    expect(list).toHaveLength(1);
    expect(run).toMatchObject({ id: 'suspicion', ran: true, tests: 3, found: 1 });
    const text = insightText(list[0], false);
    expect(text).toContain(NAME);
    expect(text).toContain('not a verdict');
    expect(text).toContain(t('suspicion.signal.enter'));
    expect(text).not.toContain(t('suspicion.signal.pull'));
    // Never more than the panel's own ceiling.
    expect(text).toContain('95%');
    expect(text).not.toMatch(/9[6-9]%|\{/);
  });

  it('keeps the name out of the id, the numbers and the kind', () => {
    const [i] = suspicionInsights(scored, persons).list;
    const bare = JSON.stringify([i.id, i.kind, i.evidence, i.confidence, i.effect]);
    for (const x of [NAME, KEY]) expect(bare).not.toContain(x);
    expect(suspicionInsights(scored, persons).list[0].id).toBe(i.id);
  });

  it('goes to the end, replaces what an earlier check said and leaves the old report as it was', () => {
    const r = report();
    const a = withSuspicion(r, scored, persons);
    expect(a.insights.map((i) => i.detector)).toEqual(['zones', 'suspicion']);
    const b = withSuspicion(a, { ...scored, players: [] } as Scored, persons);
    expect(b.insights.map((i) => i.detector)).toEqual(['zones']);
    expect(b.detectors.map((d) => d.id)).toEqual(['zones', 'suspicion']);
    expect(r.insights).toHaveLength(1);
    expect(r.detectors).toHaveLength(1);
    expect(mergeLater(r, { id: 'suspicion', ran: true, tests: 0, found: 0, ms: 0 }, []).insights).toEqual(r.insights);
  });
});

describe('what leaves the list', () => {
  beforeEach(() => useInsights.setState({ report: withSuspicion(report(), scored, persons), key: 'x' }));

  it('Ask hears nothing of them, and the numbers of the others stay', () => {
    const said = viewerHost(() => null).findings();
    expect(said.map((f) => f.number)).toEqual([1]);
    expect(JSON.stringify(said)).not.toContain(NAME);
    expect(JSON.stringify(said)).not.toContain('suspicion');
  });

  it('no model, no debrief and no copy gets them', () => {
    const r = useInsights.getState().report!;
    expect(r.insights.some(isPersonal)).toBe(true);
    const say = (key: string, params: Record<string, number | string>) => `${key} ${JSON.stringify(params)}`;
    const out = [
      JSON.stringify(reportForModel(r, say)),
      JSON.stringify(debriefPrompt(r, say, { language: 'en', names: true, lens: false })),
      JSON.stringify(baseDebrief(r, (i) => insightText(i, false), false)),
      JSON.stringify(withoutPersonal(r)),
    ];
    for (const x of out) {
      expect(x).not.toContain(NAME);
      expect(x).not.toContain('suspicion');
    }
    const plain = report();
    expect(withoutPersonal(plain)).toBe(plain);
  });
});

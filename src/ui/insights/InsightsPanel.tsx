/**
 * Insights: what the built-in detectors (`src/insights`) found in the data,
 * strongest first, one sentence each. A click shows it - the camera on the
 * place, the filters that isolate it - and opens its numbers: the effect with
 * its interval, the test, the counts. Counted in a worker when the panel is
 * first opened on a dataset, and again on request; a change of filters or
 * data marks the list as stale rather than recounting under the user's hands.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { CANON } from '../../data/canonical';
import { labelOf } from './say';
import { showInsight, volumeFor } from '../../insights/apply';
import { fitInsight } from '../../insights/fit';
import { clearHighlight, showHighlight } from '../../insights/highlight';
import { droppedLine, plainInsight, sessionUnit } from './plain';
import { analysisScope, runInsights } from '../../insights/run';
import { toggledSelection, useInsights } from '../../insights/store';
import type { Insight, InsightMoment, InsightReport } from '../../insights/types';
import { matchesOf, pickMatches } from '../../match/matches';
import { flyTo } from '../replay/replayView';
import { unitsPerMetre } from '../replay/replayData';
import { clockText, metresText } from './say';
import { int, num, t, useLang } from '../../i18n';
import { useStore } from '../../state/store';
import { currentScope, scopeKey } from '../../volumes/scope';
import { Section, Segmented } from '../controls';
import { Caster } from './Caster';
import { Maneuvers } from './Maneuvers';
import { parseValueColumn } from '../../data/costs/columns';
import { valueColumnLabel } from '../panels/ValueSection';
import { Debrief } from './Debrief';
import { useEngine } from '../EngineContext';
import { SortControl } from '../sort/SortControl';
import { useSort, useSorted } from '../sort/useSort';
import { NoteBadge } from '../notes/NoteBadge';
import { insertBlock, noteAbout } from '../notes/actions';
import { insightAnchor, insightBlock } from '../notes/from';
import './insights.css';
import { SubsetNote } from '../panels/WholeMatches';

type Tab = 'findings' | 'debrief' | 'caster' | 'maneuvers';
const NONE: Insight[] = [];
/** Findings shown before "Show more": the list reads top down, and the tail is weaker. */
const FIRST = 10;
/** Outside the panel: the sidebar is rebuilt when the replay opens, and the tab stays. */
const useTab = create<{ tab: Tab }>(() => ({ tab: 'findings' }));

export function InsightsPanel() {
  useLang();
  const dataset = useStore((s) => s.dataset);
  const tab = useTab((s) => s.tab);
  const setTab = (v: Tab) => useTab.setState({ tab: v });
  if (!dataset) return null;
  return (
    <Section title={t('insights.title')}>
      <SubsetNote />
      <Segmented
        value={tab}
        onChange={setTab}
        options={[
          { value: 'findings', label: t('insights.tab.findings') },
          { value: 'debrief', label: t('insights.tab.debrief') },
          { value: 'caster', label: t('insights.tab.caster') },
          { value: 'maneuvers', label: t('maneuver.tab') },
        ]}
      />
      {/* Kept mounted: opening the panel counts, whichever tab is shown. */}
      <div style={tab === 'findings' ? undefined : { display: 'none' }}>
        <InsightsBody />
      </div>
      {tab === 'debrief' && <DebriefTab />}
      {tab === 'caster' && <Caster />}
      {tab === 'maneuvers' && <Maneuvers />}
    </Section>
  );
}

/**
 * Show an insight: its filters over those from before the first one shown;
 * its place fitted to its events, outlined and pulsed in the view with its
 * events marked, and the camera framed on it (`insights/highlight.ts`).
 */
function pickInsight(ins: Insight, engine: ReturnType<typeof useEngine>) {
  const s = useInsights.getState();
  const before = s.before ?? useStore.getState().filters;
  s.set({ selected: ins.id, before });
  const ds = useStore.getState().dataset;
  showInsight(ins, engine, before, !ins.place || !ds);
  const redraw = () => engine?.invalidate(2);
  if ((!ins.place && !ins.moments?.length) || !ds) {
    clearHighlight(redraw);
    return;
  }
  void fitInsight(ds, ins).then((f) => {
    if (!f || useInsights.getState().selected !== ins.id) return;
    engine?.frameAround(f.x, (f.floor + f.ceil) / 2, f.z, Math.max(f.radius * 1.8, (f.ceil - f.floor) * 0.8, 2));
    showHighlight(ins.id, f, ds, redraw);
  });
}

function DebriefTab() {
  const engine = useEngine();
  const report = useInsights((s) => s.report);
  if (!report) return <div className="hint">{t('insights.debrief.notCounted')}</div>;
  return <Debrief report={report} onPick={(ins) => pickInsight(ins, engine)} />;
}

function useAnalysisKey(): string {
  const dataset = useStore((s) => s.dataset);
  const filters = useStore((s) => s.filters);
  const teamVisibility = useStore((s) => s.teamVisibility);
  const mode = useStore((s) => s.mode);
  const session = useStore((s) => s.team.session);
  return useMemo(
    () => (dataset ? `${dataset.id}|${scopeKey(analysisScope(currentScope(useStore.getState(), 0)))}` : ''),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dataset, filters, teamVisibility, mode, session],
  );
}

function InsightsBody() {
  const engine = useEngine();
  const st = useInsights();
  const key = useAnalysisKey();
  const ctl = useRef<AbortController | null>(null);

  const run = () => {
    const s = useStore.getState();
    const ds = s.dataset;
    if (!ds) return;
    ctl.current?.abort();
    const c = new AbortController();
    ctl.current = c;
    const k = key;
    useInsights.getState().set({ running: true, progress: 0, error: null });
    runInsights(ds, currentScope(s, 0), s.level, { signal: c.signal, onProgress: (f) => useInsights.getState().set({ progress: f }), pick: { filters: s.filters, session: s.team.session } })
      .then((report) => {
        clearHighlight(() => engine?.invalidate(2));
        useInsights.getState().set({ report, key: k, running: false, selected: null });
      })
      .catch((e) => {
        if ((e as Error).name !== 'AbortError') useInsights.getState().set({ running: false, error: String((e as Error).message ?? e) });
      });
  };

  // First opened on this dataset: count. A new dataset drops the old report.
  const dsId = key.split('|')[0];
  useEffect(() => {
    const cur = useInsights.getState();
    if (cur.key && cur.key.split('|')[0] !== dsId) cur.set({ report: null, key: null, selected: null, before: null });
    if (!useInsights.getState().report && !useInsights.getState().running) run();
    return () => ctl.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dsId]);

  const r = st.report;
  const stale = !!r && st.key !== key && st.before === null;
  const sort = useSort<Insight>(
    'insights.findings',
    [
      { id: 'importance', label: t('ui.sort.importance'), key: (ins) => ins.usefulness ?? ins.strength, kind: 'number' },
      { id: 'kind', label: t('ui.sort.kind'), key: (ins) => t(`insights.det.${ins.detector}`) },
      { id: 'vehicle', label: t('ui.sort.vehicle'), key: (ins) => (ins.subject.vehicleClass ? labelOf(CANON.vehicleClass, ins.subject.vehicleClass) : null) },
      { id: 'time', label: t('ui.sort.time'), key: (ins) => ins.time?.from, kind: 'number', dir: 'asc' },
    ],
    'importance',
  );
  const findings = useSorted(r?.insights ?? NONE, sort);
  const [all, setAll] = useState(false);
  // The open finding stays in view when the list is folded.
  const openAt = findings.findIndex((i) => i.id === st.selected);
  const shown = all ? findings : findings.slice(0, Math.max(FIRST, openAt + 1));
  // The open one's title closes it again; the camera and filters it set stay.
  const pick = (ins: Insight) => {
    if (toggledSelection(useInsights.getState().selected, ins.id) !== null) return pickInsight(ins, engine);
    st.set({ selected: null });
    clearHighlight(() => engine?.invalidate(2));
  };
  const restore = () => {
    clearHighlight(() => engine?.invalidate(2));
    const s = useInsights.getState();
    if (s.before) useStore.getState().setFilters(s.before);
    s.set({ before: null, selected: null });
  };
  const copy = () => r && navigator.clipboard?.writeText(JSON.stringify(r, null, 1)).catch(() => undefined);

  return (
    <div className="ins">
      <div className="row wrap" style={{ gap: 6 }}>
        <button onClick={run} disabled={st.running} title={t('insights.runTitle')}>
          {r ? t('insights.rerun') : t('insights.run')}
        </button>
        {st.before && (
          <button onClick={restore} title={t('insights.resetTitle')}>
            {t('insights.reset')}
          </button>
        )}
        {r && (
          <button className="link" onClick={copy} title={t('insights.copyTitle')}>
            {t('insights.copy')}
          </button>
        )}
      </div>
      {st.running && <div className="hint">{t('insights.counting', { pct: `${num(st.progress * 100, 0)}%` })}</div>}
      {st.error && <div className="hint" style={{ color: 'var(--warm)' }}>{t('insights.error', { error: st.error })}</div>}
      {stale && !st.running && <div className="hint" style={{ color: 'var(--warm)' }}>{t('insights.stale')}</div>}
      {r && (
        <>
          <div className="hint">
            {t('insights.summary', { n: int(r.insights.length), matches: int(r.dataset.matches), unit: sessionUnit(r) })}
          </div>
          {!!r.values?.length && (
            <details className="hint ins-totals">
              <summary>{t('insights.totals', { n: int(r.values.length) })}</summary>
              {r.values.map((v) => {
                const col = parseValueColumn(v.column);
                const top = v.topPlayers[0];
                return col ? (
                  <div key={v.column}>
                    {t('value.insightTotal', { kind: valueColumnLabel(col), total: int(v.total), player: top?.person ?? '—', value: int(top?.value ?? 0) })}
                  </div>
                ) : null;
              })}
            </details>
          )}
          {r.insights.length === 0 && <div className="hint">{t('insights.none', { fdr: `${num(r.fdr * 100)}%` })}</div>}
          {r.insights.length > 1 && <SortControl sort={sort} />}
          <ol className="ins-list">
            {shown.map((ins) => (
              <InsightRow key={ins.id} ins={ins} report={r} samples={r.dataset.exposure === 'samples'} open={st.selected === ins.id} onPick={() => pick(ins)} />
            ))}
          </ol>
          {findings.length > FIRST && (
            <button className="link" onClick={() => setAll(!all)}>
              {all ? t('analysis.ins.less') : t('analysis.ins.more', { n: int(findings.length - shown.length) })}
            </button>
          )}
          {droppedLine(r) && <div className="hint ins-dropped">{droppedLine(r)}</div>}
          {!!r.rejected?.length && <div className="hint ins-dropped">{t('insights.left', { n: int(r.rejected.length) })}</div>}
          <Skipped />
        </>
      )}
    </div>
  );
}

function InsightRow({ ins, report, samples, open, onPick }: { ins: Insight; report: InsightReport; samples: boolean; open: boolean; onPick: () => void }) {
  const plain = plainInsight(ins, report, samples);
  const text = plain.what;
  const c = ins.confidence;
  return (
    <li className={`ins-item${open ? ' open' : ''}`}>
      <button className="ins-head" onClick={onPick} title={t('insights.showTitle')} aria-expanded={open}>
        <span className="ins-bar" aria-hidden>
          <span style={{ width: `${Math.round((ins.usefulness ?? ins.strength) * 100)}%` }} />
        </span>
        <span className="ins-text">{text}</span>
        <span className="ins-tags">
          {ins.detector === 'story' ? <span className="ins-conf high">{t('insights.counted')}</span> : <span className={`ins-conf ${c.level}`}>{t(`insights.conf.${c.level}`)}</span>}
          <span>{t(`insights.det.${ins.detector}`)}</span>
          {ins.subject.vehicleClass && <span>{labelOf(CANON.vehicleClass, ins.subject.vehicleClass)}</span>}
        </span>
      </button>
      {open && <Details ins={ins} samples={samples} />}
    </li>
  );
}

const fmtRatio = (v: number | null) => (v !== null && Number.isFinite(v) ? `${num(v, v >= 10 ? 1 : 2)}×` : '∞');
const fmtP = (p: number) => (p <= 0 ? '< 1e-300' : p < 1e-4 ? p.toExponential(1) : num(p, p < 0.01 ? 4 : 3));

function Details({ ins, samples }: { ins: Insight; samples: boolean }) {
  const report = useInsights((s) => s.report);
  const engine = useEngine();
  const e = ins.effect;
  const c = ins.confidence;
  const plain = plainInsight(ins, report, samples);
  return (
    <div className="ins-details">
      {plain.compare && <p className="ins-compare">{plain.compare}</p>}
      {plain.why && (
        <p className="ins-why">
          <b>{t('analysis.ins.why')}:</b> {plain.why}
        </p>
      )}
      {plain.todo && (
        <p className="ins-do">
          <b>{t('analysis.ins.do')}:</b> {plain.todo}
        </p>
      )}
      <p className="hint">{plain.evidence}</p>
      <p className="hint ins-legend">
        <span className="ins-cross" aria-hidden>
          +
        </span>{' '}
        {ins.place ? t('insights.legend', { n: int(legendCount(ins)) }) : t('insights.legendNoPlace')}
      </p>
      {!!ins.moments?.length && <Moments ins={ins} />}
      {ins.detector !== 'story' && <details className="ins-numbers">
        <summary>{t('analysis.ins.numbers')}</summary>
      <div>{t('insights.effect', { value: fmtRatio(e.value), raw: fmtRatio(e.raw), lo: fmtRatio(e.lo), hi: fmtRatio(e.hi) })}</div>
      <div>{t('insights.test', { p: fmtP(c.p), q: fmtP(c.q), tests: int(c.tests) })}</div>
      <dl>
        {Object.entries(ins.evidence).map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{typeof v === 'number' ? (Number.isInteger(v) ? int(v) : num(v, 2)) : v}</dd>
          </div>
        ))}
      </dl>
      </details>}
      {ins.place && (
        <button onClick={() => volumeFor(ins)} title={t('insights.volumeTitle')}>
          {t('insights.volume')}
        </button>
      )}
      <div className="row wrap" style={{ gap: 4, marginTop: 4 }}>
        <button onClick={() => noteAbout(engine, insightAnchor(ins, report))} title={t('notes.noteOnInsightTitle')}>
          {t('notes.noteShort')}
        </button>
        <button onClick={() => insertBlock(insightBlock(ins, report))} title={t('notes.toAnalysisTitle')}>
          {t('notes.toAnalysis')}
        </button>
        <NoteBadge anchor={`insight:${ins.id}`} />
      </div>
    </div>
  );
}

function Skipped() {
  const r = useInsights((s) => s.report);
  const off = r?.detectors.filter((d) => !d.ran) ?? [];
  if (!off.length) return null;
  return (
    <div className="hint">
      {t('insights.skipped', { list: off.map((d) => `${t(`insights.det.${d.id}`)} (${t(d.skipped ?? '')})`).join('; ') })}
    </div>
  );
}

/** The events a finding's crosses mark: its moments, or the count its place rests on. */
function legendCount(ins: Insight): number {
  if (ins.moments?.length) return ins.moments.length;
  const e = ins.evidence;
  for (const k of ['count', 'deaths', 'kills', 'crossings']) if (typeof e[k] === 'number') return e[k] as number;
  return 0;
}

/** Seconds of replay before a moment: enough to see it coming. */
const LEAD_IN = 5;

/**
 * Watch one of a finding's kills: its match played, the playhead a few
 * seconds before it, the camera over the shooter and the target, and play.
 */
export function watchMoment(ins: Insight, m: InsightMoment, engine: ReturnType<typeof useEngine>): void {
  const st = useStore.getState();
  const d = st.dataset;
  if (!d) return;
  if (st.mode !== 'team') {
    st.setMode('team');
    window.setTimeout(() => watchMoment(ins, m, engine), 150);
    return;
  }
  const set = matchesOf(d);
  const id = ins.matchIds?.[m.match];
  const entry = id !== undefined ? set.entries.find((e) => e.id === id) : undefined;
  if (entry && set.entries.length > 1) pickMatches(d, [entry.index]);
  const s = useStore.getState();
  if (s.timeline.mode === 'all') s.patchTimeline({ mode: 'play', window: 'lifetime' });
  s.setPlaying(false);
  s.seek(m.t - LEAD_IN);
  const a = m.from ?? [m.x, m.y, m.z];
  const b = m.to ?? [m.x, m.y, m.z];
  const k = unitsPerMetre(d);
  const apart = Math.hypot(a[0] - b[0], a[2] - b[2]) / k;
  if (engine) flyTo(engine, d, { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, z: (a[2] + b[2]) / 2 }, Math.max(90, apart * 1.6));
  // Play once the camera is there.
  window.setTimeout(() => useStore.getState().setPlaying(true), 900);
}

/** A match told apart in a list over several: its date and time from its name ("11-23 04:57"), else its number. */
function matchLabel(ins: Insight, m: InsightMoment): string {
  const ids = ins.matchIds ?? [];
  if (ids.length < 2) return '';
  const d = /\d{4}[-_.](\d{2})[-_.](\d{2})[_ T-](\d{2})[-.:](\d{2})/.exec(ids[m.match] ?? '');
  return d ? `${d[1]}-${d[2]} ${d[3]}:${d[4]}` : `#${m.match + 1}`;
}

function momentText(ins: Insight, m: InsightMoment): string {
  const v = { clock: clockText(m.clock), killer: m.killer, victim: m.victim, dist: m.metres ? metresText(m.metres) : '' };
  const line = !m.killer ? t('insights.moment.lost', v) : !m.victim ? t('insights.moment.noVictim', v) : t(m.metres && m.metres >= 100 ? 'insights.moment.killFar' : 'insights.moment.kill', v);
  const match = matchLabel(ins, m);
  return match ? `${match} · ${line}` : line;
}

function Moments({ ins }: { ins: Insight }) {
  const engine = useEngine();
  const list = ins.moments ?? [];
  return (
    <details className="ins-moments" open={list.length <= 12}>
      <summary>{t('insights.watch', { n: int(list.length) })}</summary>
      <ul>
        {list.map((m, i) => (
          <li key={i}>
            <button className="link" title={t('insights.watchTitle')} onClick={() => watchMoment(ins, m, engine)}>
              {momentText(ins, m)}
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}

/**
 * Insights: what the built-in detectors (`src/insights`) found in the data,
 * strongest first, one sentence each. A click shows it - the camera on the
 * place, the filters that isolate it - and opens its numbers: the effect with
 * its interval, the test, the counts. Counted when its button is pressed and
 * never by itself (`insights/search.ts`): in a worker and in the frames'
 * slices, the list filling part by part; a change of filters or data after it
 * marks the list as stale rather than recounting under the user's hands.
 */

import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import { CANON } from '../../data/canonical';
import { labelOf } from './say';
import { volumeFor } from '../../insights/apply';
import { clearHighlight } from '../../insights/highlight';
import { isPersonal, withoutPersonal } from '../../insights/later';
import { cancelSearch, searchKey, startSearch } from '../../insights/search';
import { FINDING_GROUPS, groupOf, numbered, pickInsight, type FindingGroup } from './show';
import { droppedLine, plainInsight, sessionUnit } from './plain';
import { SEARCH_PARTS } from '../../insights/run';
import { toggledSelection, useInsights } from '../../insights/store';
import type { Insight, InsightMoment, InsightReport } from '../../insights/types';
import { matchesOf } from '../../match/matches';
import { leanOverlayOf } from '../../overlay/lean/load';
import { pickMatches } from '../../match/pick';
import { flyTo } from '../replay/replayView';
import { unitsPerMetre } from '../replay/replayData';
import { clockText, metresText } from './say';
import { int, num, t, useLang } from '../../i18n';
import { useStore } from '../../state/store';
import { Section, Segmented } from '../controls';
import { Caster } from './Caster';
import { Maneuvers } from './Maneuvers';
import { parseValueColumn } from '../../data/costs/columns';
import { valueColumnLabel } from '../panels/ValueSection';
import { Debrief } from './Debrief';
import { useEngine } from '../EngineContext';
import { SortControl } from '../sort/SortControl';
import { useSort, useSorted } from '../sort/useSort';
import { LookDetails } from '../suspicion/LookDetails';
import { NoteBadge } from '../notes/NoteBadge';
import { insertBlock, noteAbout } from '../notes/actions';
import { insightAnchor, insightBlock } from '../notes/from';
import { Icon } from '../shell/Icon';
import { Sure, useExpert } from './Sure';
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
      {/* Kept mounted: the list keeps its place while another tab is shown. */}
      <div style={tab === 'findings' ? undefined : { display: 'none' }}>
        <InsightsBody />
      </div>
      {tab === 'debrief' && <DebriefTab />}
      {tab === 'caster' && <Caster />}
      {tab === 'maneuvers' && <Maneuvers />}
    </Section>
  );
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
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => searchKey(), [dataset, filters, teamVisibility, mode, session]);
}

const pct = (f: number) => `${num(Math.floor(f * 100), 0)}%`;

/** The search under way: how far, which part, and the way out. It covers nothing; the program stays usable. */
function Searching() {
  const p = useInsights((s) => s.progress);
  const restarted = useInsights((s) => s.restarted);
  const found = useInsights((s) => (s.partial ? s.report?.insights.length ?? 0 : 0));
  const all = p?.all ?? 0;
  const at = SEARCH_PARTS.indexOf(p?.part ?? 'read');
  return (
    <div className="ins-search">
      <div className="ins-search-head">
        <b>{t('insights.looking', { pct: pct(all) })}</b>
        <button onClick={cancelSearch}>{t('insights.cancel')}</button>
      </div>
      <div className="ins-progress" role="progressbar" aria-label={t('insights.run')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(all * 100)}>
        <span style={{ transform: `scaleX(${all})` }} />
      </div>
      <ul className="ins-parts">
        {SEARCH_PARTS.map((q, i) => (
          <li key={q} className={i < at ? 'done' : i === at ? 'now' : ''} aria-current={i === at ? 'step' : undefined}>
            <span aria-hidden>{i < at ? '✓' : i === at ? '›' : '·'}</span> {t(`insights.part.${q}`)}
            {i === at && p?.matches && p.matches.of > 1 && <em>{t('insights.part.matches', { done: int(p.matches.done), of: int(p.matches.of) })}</em>}
          </li>
        ))}
      </ul>
      <div className="hint">
        {restarted ? `${t('insights.restarted')} ` : ''}
        {found ? `${t('insights.soFar', { n: int(found) })}. ` : ''}
        {t('insights.goOn')}
      </div>
    </div>
  );
}

/** Findings shown after "Show fewer". */
const FEWER = 3;

function InsightsBody() {
  const engine = useEngine();
  const st = useInsights();
  const key = useAnalysisKey();
  const share = useStore((s) => s.dataset?.native?.pageStep ?? 1);
  const eventsOnly = useStore((s) => !!leanOverlayOf(s.dataset));

  // Nothing is counted by itself. Another dataset drops the old report: it is about nothing any more.
  const dsId = key.split('|')[0];
  useEffect(() => {
    const cur = useInsights.getState();
    if (cur.key && cur.key.split('|')[0] !== dsId) {
      clearHighlight(() => engine?.invalidate(2));
      cur.set({ report: null, key: null, selected: null, before: null, beforeView: null, partial: false });
    }
  }, [dsId, engine]);

  const r = st.report;
  const stale = !!r && !st.running && st.key !== key && st.before === null;
  // In the report's own order, most useful first: the numbers run down the list as they stand on the map.
  const no = useMemo(() => numbered(r?.insights), [r]);
  const sort = useSort<Insight>(
    'insights.findings',
    [
      { id: 'importance', label: t('ui.sort.importance'), key: (ins) => -(no.get(ins.id) ?? 0), kind: 'number' },
      { id: 'kind', label: t('ui.sort.kind'), key: (ins) => t(`insights.det.${ins.detector}`) },
      { id: 'vehicle', label: t('ui.sort.vehicle'), key: (ins) => (ins.subject.vehicleClass ? labelOf(CANON.vehicleClass, ins.subject.vehicleClass) : null) },
      { id: 'time', label: t('ui.sort.time'), key: (ins) => ins.time?.from, kind: 'number', dir: 'asc' },
    ],
    'importance',
  );
  const [group, setGroup] = useState<FindingGroup | 'all'>('all');
  const groups = FINDING_GROUPS.filter((g) => r?.insights.some((i) => groupOf(i) === g));
  const only = groups.includes(group as FindingGroup) ? group : 'all';
  const picked = useMemo(() => (only === 'all' ? r?.insights ?? NONE : (r?.insights ?? NONE).filter((i) => groupOf(i) === only)), [r, only]);
  const findings = useSorted(picked, sort);
  const [most, setMost] = useState(FIRST);
  // The open finding stays in view when the list is folded.
  const openAt = findings.findIndex((i) => i.id === st.selected);
  const shown = findings.slice(0, Math.max(most, openAt + 1));
  // The open one's title closes it again; the camera and filters it set stay.
  const pick = (ins: Insight) => {
    if (toggledSelection(useInsights.getState().selected, ins.id) !== null) return pickInsight(ins, engine);
    st.set({ selected: null });
    clearHighlight(() => engine?.invalidate(2));
  };
  const copy = () => r && navigator.clipboard?.writeText(JSON.stringify(withoutPersonal(r), null, 1)).catch(() => undefined);

  return (
    <div className="ins">
      {!r && !st.running && (
        <>
          <p className="ins-intro">{t('insights.intro')}</p>
          <button className="primary" onClick={() => void startSearch()} title={t('insights.runTitle')} data-testid="ins-run">
            {t('insights.run')}
          </button>
        </>
      )}
      {st.running && <Searching />}
      {/* The desktop app's page keeps only a share of a load past its memory (`native.pageStep`): what is counted is counted from that. */}
      {eventsOnly && <div className="hint" data-testid="ins-events-only">{t('insights.eventsOnly')}</div>}
      {(st.running || r) && share > 1 && <div className="hint" data-testid="ins-thinned">{t('insights.thinned', { step: int(share) })}</div>}
      {st.error && <div className="hint" style={{ color: 'var(--warm)' }}>{t('insights.error', { error: st.error })}</div>}
      {stale && (
        <div className="hint ins-stale" style={{ color: 'var(--warm)' }}>
          {t('insights.stale')} <button onClick={() => void startSearch()}>{t('insights.rerun')}</button>
        </div>
      )}
      {r && (
        <>
          {!st.running && (
            <div className="ins-sum">
              <span className="hint">{!r.insights.length ? t('insights.none') : t('insights.summary', { n: int(r.insights.length), matches: int(r.dataset.matches), unit: sessionUnit(r) })}</span>
              <button className="ghost icon-btn" onClick={() => void startSearch()} title={t('insights.rerun')} aria-label={t('insights.rerun')} data-testid="ins-run">
                <Icon name="sync" size={14} />
              </button>
            </div>
          )}
          {groups.length > 1 && (
            <div className="ins-groups" role="group" aria-label={t('insights.title')}>
              {(['all', ...groups] as const).map((g) => (
                <button key={g} className={g === only ? 'on' : ''} aria-pressed={g === only} onClick={() => setGroup(g)}>
                  {t(`insights.group.${g}`)}
                </button>
              ))}
            </div>
          )}
          {r.insights.length > 1 && <SortControl sort={sort} />}
          {!st.running && r.insights.length > 0 && r.insights.every((i) => i.detector === 'story' || isPersonal(i)) && <p className="hint ins-sure-all">{t('insights.restChance')}</p>}
          {shown.some((i) => i.detector !== 'story' && i.confidence.level === 'high') && <p className="hint ins-sure-all">{t('insights.sureAll')}</p>}
          <ol className="ins-list">
            {shown.map((ins) => (
              <InsightRow key={ins.id} no={no.get(ins.id) ?? 0} ins={ins} report={r} samples={r.dataset.exposure === 'samples'} open={st.selected === ins.id} onPick={() => pick(ins)} />
            ))}
          </ol>
          {findings.length > FIRST && (
            <button className="link" onClick={() => setMost(most > findings.length ? FIRST : Infinity)}>
              {most > findings.length ? t('analysis.ins.less') : t('analysis.ins.more', { n: int(findings.length - shown.length) })}
            </button>
          )}
          {most === FIRST && findings.length > FEWER && (
            <button className="link" onClick={() => setMost(FEWER)}>
              {t('insights.fewer')}
            </button>
          )}
          {most === FEWER && findings.length > FEWER && findings.length <= FIRST && (
            <button className="link" onClick={() => setMost(FIRST)}>
              {t('analysis.ins.more', { n: int(findings.length - shown.length) })}
            </button>
          )}
          {r.insights.some((i) => i.place) && (
            <label className="ins-marks-on">
              <input type="checkbox" checked={st.marks} onChange={(e) => st.set({ marks: e.target.checked })} /> {t('insights.marks')}
            </label>
          )}
          {!st.running && (
            <details className="ins-more">
              <summary>{t('insights.more')}</summary>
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
              {droppedLine(r) && <div className="hint ins-dropped">{droppedLine(r)}</div>}
              {!!r.rejected?.length && <div className="hint ins-dropped">{t('insights.left', { n: int(r.rejected.length) })}</div>}
              <Skipped />
              <button className="link" onClick={copy} title={t('insights.copyTitle')}>
                {t('insights.copy')}
              </button>
            </details>
          )}
        </>
      )}
    </div>
  );
}

function InsightRow({ no, ins, report, samples, open, onPick }: { no: number; ins: Insight; report: InsightReport; samples: boolean; open: boolean; onPick: () => void }) {
  const plain = plainInsight(ins, report, samples);
  const text = plain.what;
  return (
    <li className={`ins-item${open ? ' open' : ''}`}>
      <button className="ins-head" onClick={onPick} title={t('insights.showTitle')} aria-expanded={open}>
        <span className="ins-line">
          <span className="ins-no" aria-hidden>{no}</span>
          <span className="ins-text">{text}</span>
        </span>
        <span className="ins-tags">
          {/* What is very likely no coincidence is said once, over the list. */}
          {ins.detector !== 'story' && !isPersonal(ins) && ins.confidence.level !== 'high' && <Sure level={ins.confidence.level} />}
          {ins.detector !== 'contrast' && ins.detector !== 'conditions' ? <span>{t(`insights.det.${ins.detector}`)}</span> : !open && plain.compare && <span className="ins-else">{plain.compare}</span>}
          {ins.subject.vehicleClass && <span>{labelOf(CANON.vehicleClass, ins.subject.vehicleClass)}</span>}
        </span>
      </button>
      {open && (isPersonal(ins) ? <LookDetails ins={ins} /> : <Details ins={ins} samples={samples} />)}
    </li>
  );
}

const fmtRatio = (v: number | null) => (v !== null && Number.isFinite(v) ? `${num(v, v >= 10 ? 1 : 2)}×` : '∞');
const fmtP = (p: number) => (p <= 0 ? '< 1e-300' : p < 1e-4 ? p.toExponential(1) : num(p, p < 0.01 ? 4 : 3));

function Details({ ins, samples }: { ins: Insight; samples: boolean }) {
  const report = useInsights((s) => s.report);
  const engine = useEngine();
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
      {ins.detector !== 'story' && <Expert ins={ins} />}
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

/** The numbers behind a finding, for those who ask: the size of the effect, the tests, the counts. */
function Expert({ ins }: { ins: Insight }) {
  const open = useExpert((s) => s.open);
  const e = ins.effect;
  const { p, q, tests } = ins.confidence;
  return (
    <details className="ins-numbers" open={open} onToggle={(ev) => useExpert.setState({ open: ev.currentTarget.open })}>
      <summary>{t('insights.expert')}</summary>
      <div>{t('insights.effect', { value: fmtRatio(e.value), raw: fmtRatio(e.raw), lo: fmtRatio(e.lo), hi: fmtRatio(e.hi) })}</div>
      <dl className="ins-expert">
        <dt>p {fmtP(p)}</dt>
        <dd>{t('insights.expert.p')}</dd>
        <dt>q {fmtP(q)}</dt>
        <dd>{t('insights.expert.q', { tests: int(tests) })}</dd>
        <dt>{t('insights.expert.false')}</dt>
        <dd>{t('insights.expert.falseLine')}</dd>
      </dl>
      <dl>
        {Object.entries(ins.evidence).map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{typeof v === 'number' ? (Number.isInteger(v) ? int(v) : num(v, 2)) : v}</dd>
          </div>
        ))}
      </dl>
    </details>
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
  const line = ins.people && m.victim ? t(m.killer ? 'insights.moment.killed' : 'insights.moment.died', v) : !m.killer ? t('insights.moment.lost', v) : !m.victim ? t('insights.moment.noVictim', v) : t(m.metres && m.metres >= 100 ? 'insights.moment.killFar' : 'insights.moment.kill', v);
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

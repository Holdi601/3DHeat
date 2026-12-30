/**
 * The Charts bar: a row between the view and the time line with charts side by
 * side, opened by one button at the same place on every tab with a time line.
 * On Heatmap and Match they are charts of what the view shows (counted by the
 * row workers the signs use), linked with it both ways: pointing at a mark
 * shows only its moments, a click keeps that as a filter, and what is picked
 * in the view stays bright here. On Match the followed vehicle's own curves
 * and how many are still alive come first; Tactics has times of the ways on
 * the map (`TravelCharts.tsx`); a race's charts are its own (ui/race).
 *
 * A row of the layout, not a layer over the view: it covers nothing in it.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChartView } from '../../charts/ChartView';
import { runChart } from '../../charts/run';
import { localizeChart } from '../../charts/format';
import type { ChartData, ChartEntity } from '../../charts/types';
import { num, t, useLang } from '../../i18n';
import { deathsSteps } from '../../data/deaths';
import { rowsOf } from '../../state/lineage';
import { useLit } from '../../state/litStore';
import { useStore } from '../../state/store';
import { barSigns, STARTER, useBar } from '../../volumes/signs/bar';
import { signClient } from '../../volumes/signs/client';
import { ALL, type Sign } from '../../volumes/signs/sign';
import { currentScope } from '../../volumes/scope';
import { useSignStore } from '../../volumes/signs/store';
import { useVolumeStore } from '../../volumes/store';
import { useEngine } from '../EngineContext';
import { useGraphed } from '../docks/Graphs';
import { usePopover } from '../docks/TimeParts';
import { TrackGraph } from '../replay/TrackGraph';
import { usePlayhead } from '../replay/hooks';
import { unitsSteps } from '../replay/units';
import { Icon } from '../shell/Icon';
import { CloseX } from '../shell/wayBack';
import { addChartTo } from '../signs/addChart';
import { applyMarkFilter } from '../signs/markFilter';
import { sampleNote, sendSign } from '../signs/SignEditor';
import { diffText, signTitle } from '../signs/signText';
import { useSoon } from '../useSoon';
import { aliveChart } from './alive';
import { focusOf, pointAt, usePicked } from './link';
import { own, takeOut, toWorld } from './place';
import './chartsBar.css';

/** Height of a card's chart, px. */
const H = 132;

export function ChartsButton() {
  const open = useBar((s) => s.open);
  return (
    <button type="button" className={`ghost dock-charts${open ? ' on' : ''}`} aria-pressed={open} title={t('chartsBar.buttonTitle')} data-usage="panel:charts" data-testid="charts-button" onClick={() => useBar.setState({ open: !open })}>
      <Icon name="analyse" /> <span>{t('chartsBar.title')}</span>
    </button>
  );
}

/** The bar's frame, the same on every tab: its head with what is lit, its cards in a row that scrolls. */
export function BarFrame({ says, more, children }: { says?: ReactNode; more?: ReactNode; children: ReactNode }) {
  return (
    <section className="charts-bar" aria-label={t('chartsBar.title')} data-testid="charts-bar">
      <header>
        <b>{t('chartsBar.title')}</b>
        <span className="cb-says" aria-live="polite" data-testid="charts-says">
          {says}
        </span>
        {more}
        <CloseX way="charts-bar" beside onClose={() => useBar.setState({ open: false })} />
      </header>
      <div className="cb-row">{children}</div>
    </section>
  );
}

export function ChartsBar() {
  useLang();
  const open = useBar((s) => s.open);
  const ds = useStore((s) => s.dataset);
  return open && ds ? <Bar /> : null;
}

// Outside the components: a listener made in one keeps the dataset it was first drawn with, after that was unloaded.
function followCounts(redraw: (f: (n: number) => number) => void): () => void {
  return signClient.subscribe(() => redraw((n) => n + 1));
}
function followWidth(el: HTMLElement, set: (w: number) => void): () => void {
  const read = () => set(Math.floor(el.clientWidth));
  read();
  const ro = new ResizeObserver(read);
  ro.observe(el);
  return () => ro.disconnect();
}

function Bar() {
  const ds = useStore((s) => s.dataset);
  const match = useStore((s) => s.mode === 'team');
  const signs = useSignStore((s) => s.signs);
  const volumes = useVolumeStore((s) => s.volumes);
  const off = useBar((s) => s.off);
  const lit = useLit((s) => s.lit);
  const picked = usePicked();
  const person = useGraphed();
  const [, redraw] = useState(0);
  useEffect(() => followCounts(redraw), []);
  const cards = useMemo(() => barSigns(ds, signs, volumes, off), [ds, signs, volumes, off]);
  const chosen = picked.ds === ds && picked.row >= 0 && ds?.personId ? ds.personLabels[ds.personId[picked.row]] : '';
  const gone = off.length > 0;
  return (
    <BarFrame
      says={lit ? t('chartsBar.lit', { name: lit.label }) : chosen ? t('chartsBar.picked', { name: chosen }) : t('chartsBar.hint')}
      more={
        <>
          {gone && (
            <button type="button" className="ghost" title={t('chartsBar.startersTitle')} data-testid="charts-starters" onClick={() => useBar.setState({ off: [] })}>
              {t('chartsBar.starters')}
            </button>
          )}
          <button type="button" data-testid="charts-add" title={t('chartsBar.addTitle')} onClick={() => addChartTo(ALL)}>
            {t('chartsBar.add')}
          </button>
        </>
      }
    >
      {match && person !== null && (
        <Card first title={t('chartsBar.followed')}>{() => <TrackGraph person={person} />}</Card>
      )}
      {match && <Alive />}
      {cards.map((s) => (
        <SignCard key={s.id} sign={s} />
      ))}
      {!cards.length && <p className="hint">{t('chartsBar.none')}</p>}
    </BarFrame>
  );
}

/** A card: its title and tools, and its chart drawn at the width there is. */
export function Card({ title, note, tools, children, id, first = false }: { title: string; note?: string; tools?: ReactNode; children: (w: number) => ReactNode; id?: string; /** It comes in front of the others: the row shows it, rather than staying at the card it was at. */ first?: boolean }) {
  const body = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const row = first ? el.closest('.cb-row') : null;
    if (row) row.scrollLeft = 0;
    return followWidth(el, setW);
  }, [first]);
  return (
    <figure className="cb-card" data-testid="charts-card" data-chart={id}>
      <figcaption>
        <span title={title}>{title}</span>
        {note && <small title={note}>{note}</small>}
        {tools}
      </figcaption>
      <div className="cb-body" ref={body}>
        {w > 0 && children(w)}
      </div>
    </figure>
  );
}

/** Each chart's colours, kept while the viewer runs: a side keeps its own whatever is filtered. */
const colours = new Map<string, Map<string, number>>();
const coloursOf = (id: string) => {
  let m = colours.get(id);
  if (!m) colours.set(id, (m = new Map()));
  return m;
};

const starterTitle = (s: Sign) => (s.id.startsWith(STARTER) ? t(`chartsBar.start.${s.id.slice(STARTER.length)}`) : signTitle(s));

function SignCard({ sign }: { sign: Sign }) {
  const engine = useEngine();
  const area = useVolumeStore((s) => s.volumes.find((v) => v.id === sign.volumeId));
  const whole = useWholeMatch(sign);
  const d = whole ?? signClient.results.get(sign.id);
  const [menu, setMenu] = useState(false);
  const close = useCallback(() => setMenu(false), []);
  const box = usePopover('charts-more', menu, close);
  const title = starterTitle(sign);
  // What was lit from here goes with the card.
  useEffect(() => () => pointAt(sign.id, null, engine), [sign.id, engine]);
  const edit = () => {
    const id = own(sign.id.startsWith(STARTER) ? { ...sign, title } : sign);
    useSignStore.getState().openEditor(sign.volumeId, id);
  };
  const notes = [area?.name, diffText(sign.spec), d ? sampleNote(d) : ''].filter(Boolean).join(' · ');
  const does = (f: () => void) => () => (f(), close());
  return (
    <Card
      id={sign.id}
      title={title}
      note={notes}
      tools={
        <span className="cb-tools" ref={box}>
          <button type="button" className="ghost icon-btn" aria-label={t('charts.sign.editTitle')} title={t('charts.sign.editTitle')} data-testid="charts-edit" onClick={edit}>
            ✎
          </button>
          <button type="button" className="ghost icon-btn" aria-expanded={menu} aria-label={t('chartsBar.menu')} title={t('chartsBar.menu')} data-testid="charts-menu" onClick={() => setMenu(!menu)}>
            <Icon name="more" />
          </button>
          {menu && (
            <span className="cb-menu" role="menu">
              <button type="button" role="menuitem" onClick={does(() => useSignStore.getState().update(own({ ...sign, title }), { table: !sign.table }))}>
                {t(sign.table ? 'chartsBar.asChart' : 'chartsBar.asTable')}
              </button>
              <button type="button" role="menuitem" data-testid="charts-pin" onClick={does(() => toWorld({ ...sign, title }, engine))}>
                {t('chartsBar.pin')}
              </button>
              <button type="button" role="menuitem" disabled={!d} onClick={does(() => void sendSign({ ...sign, title }, area ?? { id: ALL, name: '' }))}>
                {t('chartsBar.send')}
              </button>
              <button type="button" role="menuitem" data-testid="charts-remove" onClick={does(() => takeOut(sign))}>
                {t('charts.sign.removeTitle')}
              </button>
            </span>
          )}
        </span>
      }
    >
      {(w) => (d ? <Linked id={sign.id} d={d} w={w} table={sign.table} /> : <div className="cb-wait">{waiting()}</div>)}
    </Card>
  );
}

/** On Match a chart over the time of the match shows all of it with the playhead on it, whatever window the view plays; null where the sign's own count is that. */
function useWholeMatch(sign: Sign): ChartData | null {
  const ds = useStore((s) => s.dataset);
  const on = useStore((s) => s.mode === 'team' && s.timeline.mode !== 'all') && !!ds?.time && !sign.upToNow && (sign.spec.kind === 'line' || sign.spec.kind === 'area');
  const session = useStore((s) => s.team.session);
  const filters = useStore((s) => s.filters);
  const sides = useStore((s) => s.teamVisibility);
  const area = useVolumeStore((s) => s.volumes.find((v) => v.id === sign.volumeId));
  const { id, spec } = sign;
  const [d, setD] = useState<ChartData | null>(null);
  useEffect(() => {
    if (!on || !ds) return setD(null);
    const stop = new AbortController();
    const timer = setTimeout(() => {
      const scope = { ...currentScope(useStore.getState(), 0), timeLo: -Infinity, timeHi: Infinity, lifetimeNow: null };
      runChart(ds, spec, { scope, volume: area ?? null, signal: stop.signal, inFlight: 1 }).then(
        (r) => !stop.signal.aborted && setD(signClient.dress(id, r)),
        () => {}, // Stopped, or it failed: the sign's own count stays.
      );
    }, 200);
    return () => (clearTimeout(timer), stop.abort());
  }, [on, ds, session, filters, sides, area, id, spec]);
  return on ? d : null;
}

const waiting = () => (signClient.progress !== null ? t('chartsBar.reading', { pct: num(signClient.progress * 100, 0) }) : t('charts.sign.counting'));

/** A chart linked with the view both ways. */
function Linked({ id, d, w, table = false }: { id: string; d: ChartData; w: number; table?: boolean }) {
  const engine = useEngine();
  const picked = usePicked();
  const focus = useMemo(() => focusOf(d, picked.ds, picked.row), [d, picked]);
  const hover = useCallback((e: ChartEntity | null) => pointAt(id, e, engine), [id, engine]);
  const props = { data: d, width: w, height: H, table, focus, colorMemory: coloursOf(id), onHover: hover, onPick: (e: ChartEntity) => void (e.filter && applyMarkFilter(e.filter, e.label)) };
  return d.axis?.time ? <WithNow {...props} /> : <ChartView {...props} />;
}

/** With the playhead's hairline, a few times a second; a chart of anything else is not drawn again while it runs. */
function WithNow(props: Parameters<typeof ChartView>[0]) {
  usePlayhead(250);
  return <ChartView {...props} now={signClient.nowOn(props.data)} />;
}

function Alive() {
  const ds = useStore((s) => s.dataset);
  const session = useStore((s) => s.team.session);
  const units = useSoon(unitsSteps, ds ? rowsOf(ds) : null);
  const deaths = useSoon(deathsSteps, ds ? rowsOf(ds) : null);
  const d = useMemo(() => {
    const c = ds && units && deaths ? aliveChart(ds, units.units, deaths, session) : null;
    if (!c) return null;
    c.valueLabel = t('chartsBar.alive');
    c.axis!.label = '@axis.matchTime';
    return localizeChart(c);
  }, [ds, units, deaths, session]);
  if (!d) return null;
  return (
    <Card first id="alive" title={t('chartsBar.alive')}>
      {(w) => <Linked id="alive" d={d} w={w} />}
    </Card>
  );
}

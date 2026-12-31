/**
 * The inspector's own parts: the strip with its five buttons at the right
 * edge, the open page's head, "More settings", and the note that says how a
 * page just closed comes back. The sections between them are the panels'
 * (pages.ts says which is where). It draws again when a page is turned or a
 * panel comes or goes, never per frame.
 */

import { AskBody } from '../assistant/AskPanel';
import { showAsk, useAskShown } from './askPlace';
import { YouFilterQuestions, YouHead } from './YouHead';
import { useEffect, useRef, useState } from 'react';
import { int, t, useLang } from '../../i18n';
import { useRaceStore } from '../../state/raceStore';
import { useStore } from '../../state/store';
import { MapRow } from './Caption';
import { useRowsDataset } from '../replay/hooks';
import { Slider } from '../controls';
import { useDash } from '../../dashboards/store';
import { Icon, type IconName } from '../shell/Icon';
import { SectionSlot } from '../shell/placement';
import { keyText } from '../shell/shortcuts';
import { useShell } from '../shell/shellStore';
import type { Workspace } from '../shell/keys';
import { FindSetting } from './FindSetting';
import { openSection } from '../shell/sections';
import { useVersus } from '../versus/VersusPanel';
import { MORE, moreKey, openPage, pageLabelKey, pageOf, PAGE_BARS, PAGES, pressPage, usePageCount, type Page } from './pages';

const PAGE_ICON: Record<Page, IconName> = { display: 'eye', filter: 'filter', list: 'list', analyse: 'analyse', views: 'camera' };

/** The open page of this tab, and its name. */
function usePage(): { tab: string; page: Page; name: string } {
  useLang();
  const tab = useRaceStore((s) => s.tab);
  const page = useShell((s) => pageOf(s.page, tab));
  return { tab, page, name: t(pageLabelKey(page, tab)) };
}

/** The tabs that draw the map; the vehicle and the globe have looks of their own. */
const MAP_TABS = ['heat', 'race', 'match', 'plan'];

/** How bright the map is, on every page that says how things look: the rest of its look is needed once (window "Data, map, memory"). */
function MapBrightness() {
  const bright = useStore((s) => s.level?.brightness ?? null);
  if (bright === null) return null;
  return (
    <div className="dock-page-bar" style={{ order: -1 }} data-testid="map-brightness">
      <Slider label={t('docks.page.mapBrightness')} value={bright} min={0} max={2} ceiling={64} step={0.01} onChange={(brightness) => useStore.getState().patchLevel({ brightness })} />
    </div>
  );
}

/**
 * Analyse's head row (DESIGN.md R3-14): the analyst's and the player's parts one click away, above the folds of equal
 * weight. Each opens its part; the work itself stays a button inside it. "The map" opens Map check.
 */
export function AnalyseHead() {
  const ds = useStore((s) => !!s.dataset);
  const toPart = (id: string) => {
    openSection(id);
    requestAnimationFrame(() => document.querySelector(`[data-section="${id}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  };
  return (
    <div className="dock-page-bar analyse-head" style={{ order: -1 }} role="group" aria-label={t('docks.analyse.head')} data-testid="analyse-head">
      <button type="button" disabled={!ds} title={t('versus.openTitle')} data-usage="analyse:groups" onClick={() => useVersus.getState().set({ open: true })}>
        {t('docks.analyse.groups')}
      </button>
      <button type="button" data-usage="analyse:standsOut" onClick={() => toPart('insights.title')}>
        {t('docks.analyse.standsOut')}
      </button>
      <button type="button" disabled={!ds} data-usage="analyse:map" onClick={() => toPart('docks.mapCheck.title')}>
        {t('docks.analyse.map')}
      </button>
    </div>
  );
}

/** The page's title, and what to say while a tab has nothing on it. */
export function PageHead() {
  const { tab, page, name } = usePage();
  const { all } = usePageCount(page);
  const charts = useDash((s) => s.shown);
  const head = useRef<HTMLDivElement>(null);
  // A page is read from its top (a section the search turned to scrolls into view after this).
  useEffect(() => {
    head.current?.parentElement?.scrollTo(0, 0);
  }, [tab, page]);
  return (
    <>
      <div className="dock-page-head" data-testid="dock-page-head" ref={head}>
        <h2>{name}</h2>
        {page === 'analyse' && (
          <button type="button" className={`ghost icon-btn${charts ? ' on' : ''}`} aria-label={t('dash.quick')} title={t('dash.quick')} aria-pressed={charts} data-usage="panel:dashboards" onClick={() => useDash.getState().setShown(!charts)}>
            <Icon name="all" size={14} />
          </button>
        )}
        <button type="button" className="ghost icon-btn" aria-label={t('docks.page.close', { page: name })} title={`${t('docks.page.close', { page: name })} (${keyText('sidebar')})`} data-usage="page:close" onClick={() => useShell.getState().setPageHidden(true)}>
          <Icon name="close" size={14} />
        </button>
      </div>
      {page === 'display' && all > 0 && <FindSetting tab={tab as Workspace} page={page} />}
      {page === 'display' && tab === 'match' && <DisplayMapRow />}
      {page === 'display' && MAP_TABS.includes(tab) && <MapBrightness />}
      {page === 'analyse' && (tab === 'heat' || tab === 'match') && <AnalyseHead />}
      {page === 'list' && tab === 'match' && <YouHead />}
      {page === 'filter' && (tab === 'heat' || tab === 'match') && <YouFilterQuestions />}
      {all === 0 && <p className="dock-page-none">{t('docks.page.none')}</p>}
      {/* All of them all the time, or a bar without its place would be drawn in its panel. */}
      {PAGE_BARS.map(([id, of]) => (
        <SectionSlot key={id} id={id} className={`dock-page-bar${of === page ? '' : ' elsewhere'}`} />
      ))}
    </>
  );
}

/** What is needed now and then, under one line at the end of its page. */
export function PageMore() {
  const { tab, page } = usePage();
  const { more } = usePageCount(page);
  const key = moreKey(tab, page);
  const open = useShell((s) => s.more[key] ?? false);
  if (!more) return null;
  return (
    <button type="button" className={`dock-more${open ? ' on' : ''}`} style={{ order: MORE }} aria-expanded={open} data-usage={`page:more.${page}`} onClick={() => useShell.getState().setMore(key, !open)}>
      <Icon name="chevron" size={13} />
      <span>{t('docks.page.more')}</span>
      <span className="dock-more-n">({int(more)})</span>
    </button>
  );
}

/** Ask, below Views (DESIGN.md): the assistant in the page's place; its button again brings the page back. */
function AskEntry() {
  const hidden = useShell((s) => s.pageHidden);
  const on = useAskShown((s) => s.shown) && !hidden;
  // Only once it can answer: with nothing loaded there is nothing to ask about (DESIGN.md RA-10).
  const loaded = useStore((s) => !!s.dataset);
  if (!loaded && !on) return null;
  return (
    <button type="button" className={on ? 'on' : ''} aria-pressed={on} title={t('assistant.title')} data-usage="page:ask" data-testid="page-ask" onClick={() => showAsk(!on)}>
      <Icon name="note" size={18} />
      <span>{t('docks.page.ask')}</span>
    </button>
  );
}

/** Ask in the page's place: the assistant's own body (ui/assistant/AskPanel.tsx). */
export function AskPage() {
  return (
    <div className="ask-page" data-testid="ask-page">
      <div className="dock-page-head">
        <h2>{t('assistant.title')}</h2>
        <button type="button" className="ghost icon-btn" aria-label={t('docks.page.askBack')} title={t('docks.page.askBack')} data-usage="page:askBack" onClick={() => showAsk(false)}>
          <Icon name="close" size={14} />
        </button>
      </div>
      <AskBody />
    </div>
  );
}

/** The five pages, always in the same places; the open one's button closes it. */
export function DockStrip() {
  const { tab, page: open } = usePage();
  const hidden = useShell((s) => s.pageHidden);
  const asking = useAskShown((s) => s.shown);
  return (
    <nav className="dock-strip" aria-label={t('docks.strip')} data-testid="dock-strip">
      {PAGES.map((p, i) => {
        const name = t(pageLabelKey(p, tab));
        const on = p === open && !hidden && !asking;
        return (
          <button
            key={p}
            type="button"
            className={on ? 'on' : p === open ? 'was' : ''}
            aria-pressed={on}
            // Not on Tactics: there the digits give tasks.
            title={tab === 'plan' || tab === 'globe' ? name : `${name} (Shift+${i + 1})`}
            data-usage={`page:${p}`}
            data-testid={`page-${p}`}
            onClick={() => pressPage(p)}
          >
            <Icon name={PAGE_ICON[p]} size={18} />
            <span>{name}</span>
          </button>
        );
      })}
      <AskEntry />
      <span className="dock-space" />
      <button type="button" className="dock-fold" aria-pressed={!hidden} aria-label={hidden ? t('docks.page.showAll') : t('docks.page.hideAll')} title={`${hidden ? t('docks.page.showAll') : t('docks.page.hideAll')} (${keyText('sidebar')})`} data-usage="cmd:sidebar" onClick={() => useShell.getState().setPageHidden(!hidden)}>
        <Icon name="panelRight" size={18} />
      </button>
    </nav>
  );
}

/** How long the note stays. */
const CUE_MS = 6000;

/** "Display is closed. Its button on the right opens it again.", at the view's edge, for a moment after closing. */
export function CloseCue() {
  const { page, name } = usePage();
  const hidden = useShell((s) => s.pageHidden);
  const [shown, setShown] = useState(false);
  const was = useRef(hidden);
  useEffect(() => {
    const closed = hidden && !was.current;
    was.current = hidden;
    setShown(closed);
    if (!closed) return;
    const id = window.setTimeout(() => setShown(false), CUE_MS);
    return () => window.clearTimeout(id);
  }, [hidden]);
  if (!shown) return null;
  return (
    <button type="button" className="dock-cue" role="status" data-testid="dock-cue" onClick={() => openPage(page)}>
      <span>{t('docks.page.closed', { page: name })}</span>
      <Icon name="chevron" size={14} />
    </button>
  );
}

/**
 * What a match viewer switches all the time (names, trails, shots, sight lines, ranges, gadgets...) at the top of the
 * Display page, always in view while it is open: the same switches as the row over the view (DESIGN.md RA-22).
 */
function DisplayMapRow() {
  const d = useRowsDataset();
  if (!d) return null;
  return (
    <div className="dock-page-bar display-map-row" style={{ order: -1 }} data-testid="display-map-row">
      <MapRow d={d} keys={false} />
    </div>
  );
}

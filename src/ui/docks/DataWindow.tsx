/**
 * "Data, map, memory": the things done once a session in one window over the
 * view (homes.ts), out of the way the rest of the time. Its left column says
 * what is loaded without opening anything; the right side has the folds of the
 * part picked, each filled by the panel it belongs to (Home.tsx).
 *
 * The two panels behind it are its children: mounted once for every tab, so a
 * pick and what it is being prepared for stay when the tab changes. Closed,
 * the window draws nothing and its lines ask nothing.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { inApp } from '../../appHost';
import { useLiveMemory } from '../../data/liveBudget';
import { mapTitle } from '../../data/mapNames';
import { residentColumns } from '../../data/resident';
import { formatBytes } from '../../data/memory';
import { listLevels } from '../../data/levelLibrary';
import { t, useLang } from '../../i18n';
import { useLevelRequest } from '../../session/levelRequest';
import { useSessionOpen } from '../../session/sessionOpen';
import { useHitsLoaded } from '../../session/unload';
import { useColumnStore } from '../../data/columnStore';
import { FIGURES_ONLY, OTHER_DATA, useModelChoice } from '../../figures/modelChoice';
import { useLevelDetail } from '../../render/levelDetail';
import { useCatalogSelection } from '../../state/catalogSelection';
import { useStore } from '../../state/store';
import { stem } from '../panels/levelMismatch';
import { useAutoLevel } from '../panels/autoLevel';
import { dropData } from '../panels/OpenData';
import { Icon, type IconName } from '../shell/Icon';
import { CloseX } from '../shell/wayBack';
import { columnsLine, dataLine, mapLine, memoryLine, muchNote, percent, usePickStatus } from './partLines';
import { usePageKeys } from './FullPage';
import { foldOpen, FOLDS, giveSlot, openHomes, PARTS, sectionOfHome, useHomes, type Fold, type Part } from './homes';
import { matchesHeld } from './mapRow';
import { ramRoom } from './room';
import './dataWindow.css';

const ICON: Record<Part, IconName> = { data: 'folder', map: 'plan', cols: 'list', mem: 'all' };

export function DataWindow({ children }: { children: ReactNode }) {
  const shown = useHomes((s) => s.shown);
  useGaps();
  // A layout without the window: it is not up there, and not on the way back here.
  useEffect(() => () => useHomes.getState().close(), []);
  return (
    // The panels are drawn into the window from here: what is dropped on any of it comes by.
    <div
      className="dw-root"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        void dropData(e.dataTransfer);
      }}
    >
      {shown && <Window />}
      {children}
    </div>
  );
}

/** A session file that misses something brings its list up by itself; one that is whole does not. */
function useGaps(): void {
  const report = useSessionOpen((s) => s.report);
  const missing = useSessionOpen((s) => s.missing.length > 0);
  const lost = useLevelRequest((s) => s.status === 'notFound');
  const gap = !!report && (missing || (!!report.level && lost));
  useEffect(() => {
    if (gap) openHomes('data.gaps');
  }, [gap, report]);
}

function Window() {
  useLang();
  const box = useRef<HTMLDivElement>(null);
  const part = useHomes((s) => s.part);
  const close = useHomes((s) => s.close);
  usePageKeys(box);
  const main = useRef<HTMLDivElement>(null);
  useEffect(() => {
    main.current?.scrollTo(0, 0);
  }, [part]);
  const title = t('docks.dw.title');
  return (
    <div className="dw-scrim" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dw" ref={box} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} data-testid="data-window" data-usage-area="dataWindow">
        <div className="dw-side">
          <h2>{title}</h2>
          <p>{t('docks.dw.lead')}</p>
          <nav aria-label={title}>
            {PARTS.map((p) => (
              <button key={p} type="button" className={p === part ? 'on' : ''} aria-current={p === part || undefined} data-usage={`page:dw.${p}`} data-testid={`dw-${p}`} onClick={() => useHomes.getState().setPart(p)}>
                <Icon name={ICON[p]} size={16} />
                <span>
                  <b>{t(`docks.dw.part.${p}`)}</b>
                  <PartLine part={p} />
                </span>
              </button>
            ))}
          </nav>
          <StartOver />
        </div>
        <div className="dw-main">
          <header>
            <h3>{t(`docks.dw.part.${part}`)}</h3>
            <button type="button" className="dw-done" data-testid="dw-done" data-usage="page:dw.close" onClick={close}>
              {t('docks.dw.done')}
            </button>
            <CloseX way="data-window" onClose={close} title={t('docks.dw.close')} />
          </header>
          <div className="dw-folds" ref={main}>
            <Folds part={part} />
          </div>
        </div>
      </div>
    </div>
  );
}

/** The state of a part under its name. */
function PartLine({ part }: { part: Part }) {
  const Line = { data: DataLine, map: MapLine, cols: ColumnsLine, mem: MemoryLine }[part];
  return (
    <small data-testid={`dw-line-${part}`}>
      <Line />
    </small>
  );
}

function DataLine() {
  const loading = useStore((s) => s.load.active);
  const fraction = useStore((s) => (s.load.active && s.load.fraction !== null ? Math.floor(s.load.fraction * 100) / 100 : null));
  const dataset = useStore((s) => s.dataset);
  const hits = useHitsLoaded();
  const pick = usePickStatus();
  return dataLine({ loading, fraction, matches: dataset ? matchesHeld(dataset) : 0, rows: dataset?.count ?? 0, hits, pick });
}

/** The map on screen by the name a person knows it by; empty for none. */
export function useMapName(): string {
  const name = useStore((s) => s.level?.name ?? '');
  const label = useAutoLevel((s) => (s.level === s.label ? null : s.label));
  const auto = useAutoLevel((s) => s.level);
  const picked = useCatalogSelection().level;
  if (!name) return '';
  return picked?.title ?? (auto === name && label ? label : mapTitle('', stem(name)) || stem(name));
}

/** The map on screen came with the data, not picked by hand. */
export function useMapByItself(): boolean {
  const auto = useAutoLevel((s) => (s.picked ? null : s.level));
  return useStore((s) => !!auto && s.level?.name === auto);
}

function MapLine() {
  const name = useMapName();
  const auto = useMapByItself();
  const loading = useAutoLevel((s) => (s.status === 'loading' ? (s.label ?? '') : null));
  return mapLine({ name, auto, loading });
}

function ColumnsLine() {
  return columnsLine(usePickStatus());
}

export function useMemoryUsed(): number {
  const dataset = useStore((s) => s.dataset);
  const version = useColumnStore((s) => s.version);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => (dataset ? residentColumns(dataset).reduce((a, c) => a + c.bytes, 0) : 0), [dataset, version]);
}

function MemoryLine() {
  const budgets = useStore((s) => s.budgets);
  const host = useLiveMemory((s) => s.host);
  return memoryLine(useMemoryUsed(), ramRoom(budgets, host, inApp()));
}

/** The foot of the column: the data, the map, or both put away (DatasetPanel.tsx's buttons). */
function StartOver() {
  const any = useHomes((s) => !!s.there['sheet.unload']);
  const loaded = useStore((s) => !!s.dataset || !!s.level);
  const hits = useHitsLoaded();
  const slot = useSlot('sheet.unload');
  return (
    <div className="dw-over" data-home="sheet.unload" hidden={!any || !(loaded || hits)}>
      <h4>{t('docks.dw.over')}</h4>
      <div className="home-slot" ref={slot} />
    </div>
  );
}

function useSlot(id: Fold['id'] | 'sheet.unload'): (el: HTMLElement | null) => void {
  return useCallback((el) => giveSlot(id, el), [id]);
}

// ---------------------------------------------------------------- the folds

function Folds({ part }: { part: Part }) {
  const gaps = useHomes((s) => !!s.there['data.gaps']);
  const all = useHomes((s) => s.allColumns);
  const pick = usePickStatus();
  // A recording says what its columns are: nothing to set up, and nothing in the way.
  if (part === 'cols' && !all && (pick.columns === 'ok' || !pick.name))
    return (
      <div className="dw-none" data-testid="dw-no-columns">
        <p>
          <b>{t('docks.dw.cols.none')}</b> {t('docks.dw.cols.noneWhy')}
        </p>
        {pick.name && (
          <button type="button" className="link" onClick={() => useHomes.setState({ allColumns: true })}>
            {t('docks.dw.cols.showAll')}
          </button>
        )}
      </div>
    );
  return FOLDS.filter((f) => f.part === part && (f.id !== 'data.gaps' || gaps)).map((f) => <FoldBox key={f.id} fold={f} />);
}

function FoldBox({ fold }: { fold: Fold }) {
  const open = useHomes((s) => foldOpen(s, fold));
  const picked = usePickStatus((s) => !!s.name);
  const there = useHomes((s) => !!s.there[fold.id]);
  // Its choices are for the files picked; the panel's piece is there without any.
  const filled = there && (fold.id !== 'data.much' || picked);
  const slot = useSlot(fold.id);
  const set = () => useHomes.getState().setFold(fold.id, !open);
  const empty = EMPTY[fold.id];
  return (
    <div className={`section${open ? ' open' : ''}`} data-section={sectionOfHome(fold.id)} data-home={fold.id}>
      <header
        role="button"
        tabIndex={0}
        aria-expanded={open}
        data-usage={`page:dw.fold.${fold.id}`}
        onClick={set}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
          e.preventDefault();
          set();
        }}
      >
        <span>
          <span className="chev" aria-hidden="true">
            ▶
          </span>{' '}
          {t(`docks.dw.fold.${fold.id}`)}
        </span>
        <span className="dw-note">
          <Note id={fold.id} />
        </span>
      </header>
      {open && (
        <div className="body">
          {!filled && empty && <p className="hint">{t(empty)}</p>}
          <div className="home-slot" ref={slot} />
        </div>
      )}
    </div>
  );
}

/** What a fold says while its panel has nothing for it. */
const EMPTY: Partial<Record<Fold['id'], string>> = {
  'data.much': 'docks.dw.empty.pick',
  'data.rows': 'docks.dw.empty.pick',
  'map.place': 'docks.dw.empty.place',
  'cols.map': 'docks.dw.empty.pick',
  'cols.cost': 'docks.dw.empty.pick',
  'mem.use': 'docks.dw.empty.memory',
};

/** The state of a fold in its heading, where a word says it. */
function Note({ id }: { id: Fold['id'] }) {
  const N = NOTES[id];
  return N ? <N /> : null;
}

const NOTES: Partial<Record<Fold['id'], () => string | null>> = {
  'data.much': () => muchNote(usePickStatus()),
  'data.rows': () => {
    const { name, rules } = usePickStatus();
    return name ? t('docks.dw.note.rules', { count: rules }) : null;
  },
  'map.shown': useMapName,
  'map.models': function Models() {
    const { dataGame } = useCatalogSelection();
    const choice = useModelChoice((s) => (s.host ? s.host.choice : (s.choices[dataGame || OTHER_DATA] ?? '')));
    return t(choice === FIGURES_ONLY ? 'docks.dw.note.simple' : 'docks.dw.note.models');
  },
  'map.look': function Look() {
    const detail = useLevelDetail((s) => s.detail);
    const bright = useStore((s) => s.level?.brightness ?? null);
    if (bright === null) return null;
    return t('docks.dw.note.look', { detail: t(`heat.levelPanel.${detail === 'auto' ? 'detailAuto' : detail === 'full' ? 'detailFull' : 'detailSimple'}`), brightness: percent(bright) });
  },
  'map.own': function Own() {
    const [n, setN] = useState<number | null>(null);
    useEffect(() => {
      let gone = false;
      listLevels().then(
        (l) => !gone && setN(l.length),
        () => undefined,
      );
      return () => void (gone = true);
    }, []);
    return n ? t('docks.dw.note.saved', { count: n }) : t('docks.dw.note.own');
  },
  'map.place': () => (useStore((s) => s.level?.kind === 'image') ? null : t('docks.dw.note.place')),
  'map.world': () => (useStore((s) => s.level?.kind === 'model' && !!s.level.credits) ? null : t('docks.dw.note.world')),
  'cols.map': () => {
    const p = usePickStatus();
    return p.name ? columnsLine(p) : null;
  },
  'mem.use': function Memory() {
    const used = useMemoryUsed();
    return used ? formatBytes(used) : null;
  },
};

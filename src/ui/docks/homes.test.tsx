/**
 * "Data, map, memory" (homes.ts, DataWindow.tsx): every control the panels of
 * it had has a home there, the panels say the same homes in their markup, and
 * the parts say their state in words.
 */

import { readFileSync } from 'node:fs';
import { parseAst } from 'rolldown/parseAst';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A server render draws a store's first state: the docks from the start.
vi.hoisted(() => vi.stubGlobal('location', { search: '?layout=docks' }));

import { setLanguage } from '../../i18n';
import { useRaceStore } from '../../state/raceStore';
import { LevelPanel } from '../panels/LevelPanel';
import { SourcePanel } from '../panels/SourcePanel';
import { hostPlace, showInHost } from '../shell/placement';
import inventory from '../shell/uiInventory.json';
import { useShell } from '../shell/shellStore';
import { FOLDS, homeOf, onOpenMenu, openHomes, SECTION_HOME, sectionOfHome, useHomes, type HomeId, type Where } from './homes';
import { PAGE_MAP } from './pages';
import { columnsLine, dataLine, mapLine, memoryLine, muchNote, NO_PICK, type DataNow } from './partLines';

const sections = inventory.sections as Record<string, string[]>;
const every = Object.keys(SECTION_HOME).flatMap((s) => (sections[s] ?? []).map((label) => ({ section: s, label, home: homeOf(s, label)! })));

describe('the homes', () => {
  it('take every control of the panels they replace', () => {
    expect(every.length).toBeGreaterThanOrEqual(241);
    const homes = new Set<Where>([...FOLDS.map((f) => f.id), 'sheet.unload', 'open.menu']);
    expect(every.filter((e) => !homes.has(e.home))).toEqual([]);
    // No fold is left with nothing in it.
    expect([...homes].filter((h) => !every.some((e) => e.home === h))).toEqual([]);
  });

  it('are where the design has them', () => {
    const at = (section: string, label: string) => homeOf(`heat.${section}`, label);
    expect(at('sourcePanel.title', 'live.open')).toBe('open.menu');
    expect(at('sourcePanel.title', 'session.report.findFolder')).toBe('data.gaps');
    expect(at('sourcePanel.title', 'heat.unload.data')).toBe('sheet.unload');
    expect(at('levelPanel.title', 'heat.unload.level')).toBe('sheet.unload');
    expect(at('sourcePanel.title', 'wholeMatches.order.random')).toBe('data.much');
    expect(at('sourcePanel.title', 'heat.sourcePanel.openFiles')).toBe('data.loaded');
    expect(at('loadPlan.filterTitle', 'heat.loadPlan.killsOnly')).toBe('data.rows');
    expect(at('levelPanel.title', 'catalog.map')).toBe('map.shown');
    expect(at('levelPanel.title', 'catalog.models.simple')).toBe('map.models');
    expect(at('levelPanel.title', 'heat.levelPanel.water')).toBe('map.look');
    expect(at('levelPanel.title', 'heat.levelPanel.saveToLibrary')).toBe('map.own');
    expect(at('levelPanel.title', 'heat.levelPanel.elevation')).toBe('map.place');
    expect(at('levelPanel.title', 'heat.levelPanel.elevationRamp')).toBe('map.look');
    expect(at('levelPanel.title', 'heat.world.runways')).toBe('map.world');
    expect(at('sourcePanel.mappingAdvanced', 'heat.sourcePanel.look')).toBe('cols.map');
    expect(at('loadPlan.columnsTitle', 'heat.loadPlan.later')).toBe('cols.cost');
    expect(at('memoryPanel.title', 'heat.memoryPanel.evict')).toBe('mem.use');
    expect(homeOf('heat.filterPanel.title', 'x')).toBeNull();
  });

  it('are on no page beside the view as well', () => {
    const paged = Object.values(PAGE_MAP).flatMap((m) => Object.values(m.pages).flatMap((p) => [...p.main, ...(p.more ?? [])]));
    expect(paged.filter((id) => id in SECTION_HOME)).toEqual([]);
  });

  it('each stand for a section, so the search by section finds them', () => {
    for (const f of FOLDS) expect(sectionOfHome(f.id) in SECTION_HOME, f.id).toBe(true);
  });
});

// ---------------------------------------------------------------- the markup

type Node = { type: string; [k: string]: unknown };
const below = (n: Node): Node[] =>
  Object.values(n)
    .flat()
    .filter((c): c is Node => !!c && typeof (c as Node).type === 'string');
const nameOf = (el: Node) => ((el.openingElement as Node).name as Node).name as string;
const attr = (el: Node, name: string): Node | undefined => {
  const a = ((el.openingElement as Node).attributes as Node[]).find((x) => x.type === 'JSXAttribute' && (x.name as Node).name === name);
  return a?.value as Node | undefined;
};
const strings = (n: Node | undefined): string[] => (!n ? [] : n.type === 'Literal' && typeof n.value === 'string' ? [n.value] : below(n).flatMap(strings));

interface Piece {
  /** A message key, or a component's name as `<Name>`. */
  what: string;
  section: string;
  home: string | null;
}

/** Every message key and component in the sections of a panel, with the home its markup gives it. */
function pieces(file: string): Piece[] {
  const out: Piece[] = [];
  const visit = (n: Node, section: string | null, home: string | null) => {
    if (n.type === 'JSXElement') {
      const tag = nameOf(n);
      if (tag === 'Section') {
        section = strings(attr(n, 'title')).find((k) => k in SECTION_HOME) ?? null;
        home = strings(attr(n, 'home'))[0] ?? null;
        if (section) for (const c of (n.children as Node[]) ?? []) visit(c, section, home);
        return;
      }
      if (tag === 'Home') home = strings(attr(n, 'id'))[0];
      else if (tag === 'ClassicOnly') home = strings(attr(n, 'in'))[0];
      else if (section && /^[A-Z]/.test(tag)) out.push({ what: `<${tag}>`, section, home });
    }
    if (section && n.type === 'Literal' && typeof n.value === 'string' && n.value.includes('.')) out.push({ what: n.value, section, home });
    below(n).forEach((c) => visit(c, section, home));
  };
  visit(parseAst(readFileSync(`src/ui/panels/${file}.tsx`, 'utf8'), { lang: 'tsx' }) as unknown as Node, null, null);
  return out;
}

describe('the panels', () => {
  const all = ['SourcePanel', 'LevelPanel', 'LoadPlan', 'MemoryPanel'].flatMap(pieces);

  it('draw each control at the home the rules give it', () => {
    const known = new Set(every.map((e) => e.label));
    const keys = all.filter((p) => known.has(p.what));
    // `t('heat.sourcePanel.title')` of a heading among them.
    expect(keys.length).toBeGreaterThan(90);
    expect(keys.filter((p) => homeOf(p.section, p.what) !== p.home)).toEqual([]);
  });

  it('draw the parts from other files at theirs', () => {
    const home = (what: string) => [...new Set(all.filter((p) => p.what === what).map((p) => p.home))];
    expect(home('<WholeMatchesField>')).toEqual(['data.much']);
    expect(home('<SubsetLoadedLine>')).toEqual(['data.much']);
    expect(home('<SessionOpenReport>')).toEqual(['data.gaps']);
    expect(home('<WorkspaceActions>')).toEqual(['sheet.unload']);
    expect(home('<DatasetSummary>')).toEqual(['data.loaded']);
    expect(home('<WorldBackdrop>')).toEqual(['map.world']);
    expect(home('<PartList>')).toEqual(['map.look']);
    expect(home('<AnchorEditor>')).toEqual(['map.place']);
  });

  it('leave no home without a piece', () => {
    const source = ['SourcePanel', 'LevelPanel', 'LoadPlan', 'MemoryPanel', 'CatalogSection'].map((f) => readFileSync(`src/ui/panels/${f}.tsx`, 'utf8')).join('\n');
    for (const f of [...FOLDS.map((x) => x.id), 'sheet.unload']) expect(source, f).toMatch(new RegExp(`<Home id="${f}"|home="${f}"`));
  });

  it('draw nothing while the window is closed', () => {
    expect(renderToStaticMarkup(<SourcePanel />)).toBe('');
    expect(renderToStaticMarkup(<LevelPanel />)).toBe('');
  });
});

// ---------------------------------------------------------------- opening

describe('leading there', () => {
  beforeEach(() => {
    useShell.setState({ layout: 'docks' });
    useHomes.setState({ shown: false, part: 'data', folds: {}, allColumns: false });
    useRaceStore.setState({ tab: 'race' });
  });

  it('opens the window on the part and the fold, on every tab', () => {
    expect(showInHost('heat.levelPanel.title', 'heat.levelPanel.water')).toBe(true);
    expect(useHomes.getState()).toMatchObject({ shown: true, part: 'map', folds: { 'map.look': true } });
    expect(useRaceStore.getState().tab).toBe('race');
    showInHost('heat.sourcePanel.mappingAdvanced');
    expect(useHomes.getState()).toMatchObject({ part: 'cols', allColumns: true });
  });

  it('comes up as it was left when no part is named', () => {
    openHomes('mem');
    useHomes.getState().close();
    openHomes();
    expect(useHomes.getState()).toMatchObject({ shown: true, part: 'mem' });
  });

  it('opens the Open menu for what is in it', () => {
    const open = vi.fn();
    const gone = onOpenMenu(open);
    showInHost('heat.sourcePanel.title', 'live.open');
    expect(open).toHaveBeenCalled();
    expect(useHomes.getState().shown).toBe(false);
    gone();
  });

  it('is not there in the classic layout', () => {
    useShell.setState({ layout: 'classic' });
    expect(showInHost('heat.levelPanel.title')).toBe(false);
    expect(hostPlace('heat.levelPanel.title')).toBeUndefined();
    expect(useHomes.getState().shown).toBe(false);
  });
});

// ---------------------------------------------------------------- the lines

describe('the lines', () => {
  afterEach(() => setLanguage('en'));
  const none: DataNow = { loading: false, fraction: null, matches: 0, rows: 0, hits: false, pick: NO_PICK };
  const pick = { ...NO_PICK, name: 'a.parquet' };

  it('say the state of each part in English', async () => {
    await setLanguage('en');
    expect(dataLine(none)).toBe('nothing loaded');
    expect(dataLine({ ...none, matches: 10, rows: 94377 })).toBe('10 matches · 94,377 moments');
    expect(dataLine({ ...none, matches: 1, rows: 5 })).toBe('1 match · 5 moments');
    expect(dataLine({ ...none, pick })).toBe('picked, not loaded yet');
    expect(dataLine({ ...none, loading: true })).toBe('Reading the files…');
    expect(dataLine({ ...none, matches: 3, rows: 9, loading: true, fraction: 0.42 })).toMatch(/^Loading… 42\s?%$/);
    expect(mapLine({ name: '', auto: false, loading: null })).toBe('no map');
    expect(mapLine({ name: 'Demo valley', auto: true, loading: null })).toBe('Demo valley · picked by itself');
    expect(mapLine({ name: 'Demo valley', auto: false, loading: null })).toBe('Demo valley');
    expect(mapLine({ name: '', auto: false, loading: 'Demo valley' })).toBe('Getting Demo valley…');
    expect(columnsLine(NO_PICK)).toBe('nothing to set up');
    expect(columnsLine({ ...pick, columns: 'unsure' })).toBe('guessed · please check');
    expect(columnsLine({ ...pick, columns: 'bad' })).toBe('something is missing');
    expect(memoryLine(1.4 * 1024 ** 3, 8 * 1024 ** 3)).toMatch(/^1\.4.* of 8/);
    expect(muchNote({ ...pick, way: 'some', fit: 'tight' })).toBe('Some matches, complete · tight');
    expect(muchNote({ ...pick, way: 'all', fit: 'too-big' })).toBe('Everything · does not fit');
    expect(muchNote(NO_PICK)).toBe('');
  });

  it('say it in German', async () => {
    await setLanguage('de');
    expect(dataLine({ ...none, matches: 10, rows: 94377 })).toBe('10 Matches · 94.377 Momente');
    expect(mapLine({ name: 'Demo valley', auto: true, loading: null })).toBe('Demo valley · von selbst gewählt');
    expect(columnsLine({ ...pick, columns: 'unsure' })).toBe('geraten · bitte prüfen');
    expect(muchNote({ ...pick, way: 'thin', fit: 'fits' })).toBe('Ausgedünnt · passt');
  });

  it('have words for every fold, part and way', async () => {
    const en = JSON.parse(readFileSync('src/i18n/locales/en/docks.json', 'utf8')) as Record<string, string>;
    const de = JSON.parse(readFileSync('src/i18n/locales/de/docks.json', 'utf8')) as Record<string, string>;
    const keys = [...FOLDS.map((f) => `docks.dw.fold.${f.id satisfies HomeId}`), ...['data', 'map', 'cols', 'mem'].map((p) => `docks.dw.part.${p}`), ...['all', 'some', 'thin'].map((w) => `docks.dw.way.${w}`), ...['fits', 'tight', 'no'].map((f) => `docks.dw.fit.${f}`)];
    expect(keys.filter((k) => !en[k] || !de[k] || (en[k] === de[k]))).toEqual([]);
  });
});

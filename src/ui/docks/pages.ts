/**
 * The inspector of the docks: five pages beside the view, the same five in the
 * same places on every tab. A page is nothing of its own: every section stays
 * in its panel where it is in the code, and on the page only carries which page
 * it is on (`data-page`), its place there and whether it is one for now and
 * then (`data-rank="more"`, folded under "More settings"). The style sheet
 * shows one page at a time. So turning a page draws nothing again, and nothing
 * is unmounted by it or by going to the classic layout and back.
 *
 * A section not named here goes to the page its task group stands for: a new
 * panel is never out of reach, only not yet in its best place.
 */

import { useAskShown } from './askPlace';
import { createContext, useContext, useLayoutEffect, useSyncExternalStore } from 'react';
import { useRaceStore } from '../../state/raceStore';
import { registerHost, type MOVABLES } from '../shell/placement';
import { useShell, type Task } from '../shell/shellStore';

export const PAGES = ['display', 'filter', 'list', 'analyse', 'views'] as const;
export type Page = (typeof PAGES)[number];

/** The sections of a page in their order; those after `more` under "More settings". */
interface Pages {
  /** The page a tab opens on. */
  first: Page;
  pages: Partial<Record<Page, { main: string[]; more?: string[] }>>;
}

const CAMERA = 'heat.viewPanel.camera.title';
const SLICE = 'heat.slicePanel.title';

const VIEWS = { main: ['analysis.views.title', CAMERA, 'heat.pathPanel.title'], more: ['heat.viewPanel.performance'] };
const HEAT_DISPLAY = ['heat.linePanel.title', 'heat.heatPanel.shape', 'heat.heatPanel.colours', 'value.section', 'direction.section', 'heat.heatPanel.depth'];
const FILTERS = ['heat.filterPanel.title', 'nearmiss.title', SLICE, 'heat.teamsList.title', 'heat.entityPanel.title'];

export const PAGE_MAP: Record<string, Pages> = {
  heat: {
    first: 'display',
    pages: {
      display: { main: ['replay.overlay.title', 'heat.teamPanel.title', ...HEAT_DISPLAY], more: ['heat.heatPanel.culling', 'heat.heatPanel.clamps'] },
      filter: { main: FILTERS },
      // What is loaded, the map and the memory are in a window of their own (homes.ts).
      list: { main: ['extractors.title'], more: ['lean.title', 'shell.dev.title'] },
      analyse: { main: ['heat.splitPanel.title', 'volumes.title', 'insights.title', 'docks.mapCheck.title', 'mass.title', 'heat.measurePanel.title', 'notes.title'] },
      views: VIEWS,
    },
  },
  match: {
    first: 'list',
    pages: {
      display: {
        main: ['replay.labels.title', 'docks.style.title', 'replay.look.title', 'units.figures.title', 'docks.shots.title', 'docks.people.title', 'docks.abilities.title', 'docks.abilities.titleSiege', 'ranges.title', 'replay.aids.title', 'objectives.title', 'docks.smallMap.title', ...HEAT_DISPLAY],
        more: ['replay.time.title', 'heat.teamPanel.title', 'heat.heatPanel.culling', 'heat.heatPanel.clamps'],
      },
      filter: { main: FILTERS },
      list: {
        // DELTA4.md: the list, then Events, Scoreboard, Rounds, Objectives, Bookmarks, the matches and across them.
        main: ['match.picker.title', 'match.picker.titleRounds', 'replay.units.title', 'docks.objectivesNow.title', 'replay.events.title', 'match.panel.scoreboard', 'match.panel.match', 'replay.bookmarks.title', 'match.matches.title', 'match.panel.across'],
        more: ['match.series.title', 'match.recording.section'],
      },
      analyse: { main: ['replay.stats.title', 'teamwork.title', 'volumes.title', 'insights.title', 'docks.mapCheck.title', 'suspicion.title', 'notes.title'] },
      views: { main: ['replay.title', 'analysis.views.title', CAMERA, 'replay.geo.title', 'replay.media.title'] },
    },
  },
  race: {
    first: 'list',
    pages: {
      display: { main: ['race.ui.view.title'] },
      filter: { main: [SLICE] },
      list: { main: ['race.ui.laps.title'] },
      analyse: { main: ['race.ui.coach.title', 'race.ui.stats.title', 'race.ui.insights.title', 'race.ui.corners.title', 'race.ui.control.title', 'race.ui.influences.title', 'race.ui.cars.title', 'race.ui.cars.titleOne'] },
      views: { main: [CAMERA] },
    },
  },
  plan: {
    first: 'list',
    pages: {
      display: { main: ['tactics.layers.title', 'tactics.show.title'] },
      filter: { main: [SLICE] },
      list: {
        main: ['tactics.tools', 'tactics.selected', 'tactics.palette', 'tactics.tasks.title', 'tactics.move.title', 'tactics.timing.title', 'tactics.file'],
        more: ['objectives.title'],
      },
      analyse: { main: ['planDebrief.title', 'planDebrief.mission.title', 'tactics.tele.title'] },
      views: { main: [CAMERA] },
    },
  },
  vehicle: {
    first: 'list',
    pages: {
      display: { main: ['vehicle.look.title', 'vhits.heat.title', 'vhits.colour.title', 'phits.view.title'] },
      filter: { main: ['vehicle.area.title', 'vehicle.filter.title', 'vhits.filter.title', 'vhits.filter.titleA', 'vhits.filter.titleB', 'phits.filter.title', 'nearmiss.unitRange'] },
      list: {
        main: ['vehicle.panel.title', 'vhits.vehicle.title', 'vhits.load.title', 'phits.load.title', 'vhits.entry.title', 'phits.entry.title'],
        more: ['phits.sources.title'],
      },
      analyse: {
        main: ['vhits.plate.title', 'vhits.hit.title', 'phits.hit.title', 'vehicle.stats.title', 'vehicle.breakdown.title', 'vehicle.sectors.title', 'vehicle.regions.title', 'vehicle.modules.title', 'vhits.compare.title', 'vhits.charts.title', 'phits.charts.title', 'nearmiss.passBy.title', 'vhits.top.title', 'phits.top.title'],
      },
      views: { main: [CAMERA] },
    },
  },
  globe: {
    first: 'display',
    pages: {
      display: { main: ['globe.goto.title', 'globe.units.title', 'globe.data.title', 'globe.countries.title', 'globe.look.title', 'globe.heat.title', 'globe.about.title'] },
      filter: { main: ['globe.days.title', 'globe.paths.filterTitle', 'globe.area.title'] },
      list: { main: ['globe.places.title', 'globe.pins.title'] },
      analyse: { main: ['globe.values.title', 'globe.compare.title'] },
      views: { main: ['globe.story.name'] },
    },
  },
};

/** The bars of the tabs that need more than the one line over the view, at the top of the page they belong to. */
export const PAGE_BARS = [
  ['bar.difference', 'display'],
  ['bar.heatDisplay', 'display'],
  ['bar.matches', 'list'],
  ['bar.planHead', 'list'],
] as const satisfies readonly (readonly [(typeof MOVABLES)[number], Page])[];

/** The page a task group's sections are on when they are not named above. */
export const TASK_PAGE: Record<Exclude<Task, 'all'>, Page> = { load: 'list', explore: 'display', compare: 'analyse', analyse: 'analyse', draw: 'list', plan: 'list', present: 'views' };

export interface PagePlace {
  page: Page;
  order: number;
  more: boolean;
}

/** Sections not named come after those that are; "More settings" and what is under it last. */
export const UNNAMED = 500;
export const MORE = 900;

/** Where a section is in the inspector of a tab. */
export function placeOnPage(tab: string, id: string, task: Exclude<Task, 'all'> | null): PagePlace {
  const map = PAGE_MAP[tab]?.pages ?? {};
  for (const page of PAGES) {
    const at = map[page]?.main.indexOf(id) ?? -1;
    if (at >= 0) return { page, order: at + 1, more: false };
    const m = map[page]?.more?.indexOf(id) ?? -1;
    if (m >= 0) return { page, order: MORE + 1 + m, more: true };
  }
  return { page: task ? TASK_PAGE[task] : (PAGE_MAP[tab]?.first ?? 'display'), order: UNNAMED, more: false };
}

/** The page open on a tab: the one left open, else the tab's own. */
export function pageOf(kept: Record<string, string>, tab: string): Page {
  const p = kept[tab] as Page;
  return PAGES.includes(p) ? p : (PAGE_MAP[tab]?.first ?? 'display');
}

/** The word for a page: the third is what the tab lists. */
export const pageLabelKey = (page: Page, tab: string): string => (page === 'list' ? `docks.list.${tab}` : `docks.page.${page}`);

// ---------------------------------------------------------- what is on the pages now

/** The task group a section stands in, for one without a page of its own. */
export const GroupTask = createContext<Exclude<Task, 'all'> | null>(null);
/** Inside another section: it goes where that one goes. */
export const InSection = createContext(false);

interface Here extends PagePlace {
  id: string;
}
const here = new Set<Here>();
const listeners = new Set<() => void>();
let asked = false;
let version = 0;
/** Panels come and go many at once (a tab opening): said once for all of them. */
const tell = () => {
  version++;
  if (asked) return;
  asked = true;
  queueMicrotask(() => {
    asked = false;
    for (const f of [...listeners]) f();
  });
};

/** For a section: its page and place while the docks are on, null in the classic layout, inside another section, and for one that is on no page (null). */
export function usePagePlace(id: string | null): PagePlace | null {
  const docks = useShell((s) => s.layout === 'docks');
  const tab = useRaceStore((s) => s.tab);
  const task = useContext(GroupTask);
  const inner = useContext(InSection);
  const place = docks && !inner && id ? placeOnPage(tab, id, task) : null;
  const page = place?.page;
  const order = place?.order ?? 0;
  const more = !!place?.more;
  useLayoutEffect(() => {
    if (!page || !id) return;
    const me: Here = { id, page, order, more };
    here.add(me);
    tell();
    return () => {
      here.delete(me);
      tell();
    };
  }, [id, page, order, more]);
  return place;
}

/** How many sections a page has now, and how many of them are under "More settings". */
export function usePageCount(page: Page): { all: number; more: number } {
  useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => void listeners.delete(f);
    },
    () => version,
    () => 0,
  );
  let all = 0;
  let more = 0;
  for (const h of here)
    if (h.page === page) {
      all++;
      if (h.more) more++;
    }
  return { all, more };
}

// ---------------------------------------------------------------- turning pages

const tabNow = () => useRaceStore.getState().tab;

/** The page's own "More settings", as kept in the shell. */
export const moreKey = (tab: string, page: Page) => `docks.${tab}.${page}`;

/** Shows a page of the open tab. */
export function openPage(page: Page): void {
  useAskShown.setState({ shown: false });
  const s = useShell.getState();
  s.setPage(tabNow(), page);
  if (s.pageHidden) s.setPageHidden(false);
}

/** A page's button or key: shows it, or closes it when it is the one open. */
export function pressPage(page: Page): void {
  const s = useShell.getState();
  if (!s.pageHidden && !useAskShown.getState().shown && pageOf(s.page, tabNow()) === page) s.setPageHidden(true);
  else openPage(page);
}

const find = (id: string) => (useShell.getState().layout === 'docks' ? [...here].find((h) => h.id === id) : undefined);

// The palette, "show me where" and the Open menu turn to the page that has the section.
registerHost({
  has: (id) => !!find(id),
  show: (id) => {
    const h = find(id);
    if (!h) return;
    if (h.more) useShell.getState().setMore(moreKey(tabNow(), h.page), true);
    openPage(h.page);
  },
});

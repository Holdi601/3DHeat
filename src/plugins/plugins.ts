/**
 * Game plugins (docs/plugins.md): everything 3DHeat does for one game - its
 * maps, catalogue, models and replays - as one thing to install. A plugin is
 * a program released on GitHub with a manifest (`plugin.json`) that says what
 * it does and how it is called; the manager of the app (`/__heat3d/extractors/plugins`)
 * reads it, finds the game on this computer, installs, updates and removes
 * the plugin's programs together and gets its maps. The manifests of the
 * known plugins are built in (manifests/*.json), the same files the native
 * manager builds in.
 */

import { t } from '../i18n';
import { ask, findManager, type Check, type Extract, type Held, type Job, type MapCounts, type MapStatus, type Route, type Settings } from '../extractors/manager';

export interface ManifestGame {
  id: string;
  name: string;
}

/** A plugin manifest, as far as the viewer reads it. */
export interface Manifest {
  format: '3dheat-plugin';
  version: 1;
  id: string;
  name: string;
  kind: 'game' | 'tool';
  what: string;
  games: ManifestGame[];
  platforms: string[];
  programs: {
    id: string;
    repo: string;
    legacy?: boolean;
    until?: string;
    verbs: Record<string, string[]>;
  }[];
  companions?: string[];
  capabilities: Partial<Record<Cap, { program: string; verb?: string; live?: boolean; manual?: boolean }>>;
  /** The replays its games write, and how their files are called (`*.dem`). */
  replays?: { game: string; format: string; patterns?: string[] }[];
}

export type Cap = 'maps' | 'catalogue' | 'models' | 'replays';
export const CAPS: Cap[] = ['maps', 'replays', 'catalogue', 'models'];

/** The built-in manifests, games first, by name. */
export const MANIFESTS: Manifest[] = Object.values(
  import.meta.glob<Manifest>('./manifests/*.json', {
    eager: true,
    import: 'default',
  }),
).sort((a, b) => Number(a.kind === 'tool') - Number(b.kind === 'tool') || a.name.localeCompare(b.name));

export interface PluginProgram {
  id: string;
  role: 'main' | 'legacy' | 'companion';
  needed: boolean;
  name: string | null;
  installed: string | null;
  latest: string | null;
  latestError: string | null;
  /** A newer release that asks for a newer 3DHeat than this one. */
  held?: Held | null;
  latestSize: number | null;
  job: Job | null;
  check: Check | null;
  running: boolean | null;
  skipped: boolean | null;
  notes: string | null;
  published: string | null;
}

export interface PluginUpdate {
  id: string;
  from: string;
  to: string;
  notes: string | null;
  published: string | null;
}

export interface PluginJob {
  phase: 'installing' | 'extracting' | 'done' | 'failed';
  error: string | null;
  extract: boolean;
}

/** One plugin as the manager sees it. */
export interface Plugin {
  id: string;
  name: string;
  kind: 'game' | 'tool';
  what: string;
  games: ManifestGame[];
  platforms: string[];
  /** It can be installed on this system. */
  available: boolean;
  caps: Cap[];
  main: string;
  /** The installed program brought an icon (served at `/plugins/icon/<id>`). */
  icon: boolean;
  /** Where the game is on this computer, if it is. */
  detected: string | null;
  /** The folders of its games the user showed it (`GameFolder.tsx`); none from an older manager. */
  givenFolders?: string[];
  replayFolders: { game: string; format: string; path: string }[];
  installed: boolean;
  partial: boolean;
  version: string | null;
  programs: PluginProgram[];
  needed: string[];
  missing: string[];
  updates: PluginUpdate[];
  retired: string[];
  maps: {
    program: string;
    manual: boolean;
    counts: MapCounts | null;
    status: MapStatus | null;
    extract: Extract | null;
  } | null;
  /** The vehicle and weapon list, and the model packs: the content entries the program's status lists. */
  catalogue?: PluginContent | null;
  models?: PluginContent | null;
  setup: PluginJob | null;
  replays: { program: string | null; live: boolean } | null;
}

/** A catalogue or the model packs of a plugin, as the manager lists them (plugins.rs `content_kinds`). */
export interface PluginContent {
  program: string;
  /** Only in the program's own window. */
  manual: boolean;
  /** The program's status was read (else `entries` is empty because nobody asked yet). */
  known: boolean;
  entries: { game: string; id: string; title: string; state: string }[];
  extract: Extract | null;
}

/** What the Games page offers for a catalogue or the models: get them, update them, they are ready, or nothing. */
export type ContentAction = 'get' | 'update' | 'ready' | 'none';

export function contentAction(c: PluginContent | null | undefined): ContentAction {
  if (!c || c.manual) return 'none';
  if (!c.known) return 'get';
  const states = c.entries.map((e) => e.state).filter((s) => s !== 'missing');
  if (!states.length) return 'none';
  if (states.includes('new')) return 'get';
  if (states.some((s) => s === 'changed' || s === 'outdated')) return 'update';
  return 'ready';
}

/** The entries one click gets: those not up to date (or all of them, to get them again). */
export function contentToGet(c: PluginContent): string[] {
  const usable = c.entries.filter((e) => e.state !== 'missing');
  const due = usable.filter((e) => e.state !== 'current');
  return [...new Set((due.length ? due : usable).map((e) => e.id))];
}

export interface PluginsState {
  format: '3dheat-plugins-state';
  platform: string;
  data: string;
  levels: string;
  free: number | null;
  settings: Settings & { welcomed?: boolean };
  plugins: Plugin[];
}

export function isPluginsState(x: unknown): x is PluginsState {
  return !!x && typeof x === 'object' && (x as PluginsState).format === '3dheat-plugins-state' && Array.isArray((x as PluginsState).plugins);
}

/** The manager reachable from this page and its plugins, or null (a plain web build, a session's member). */
export async function findPlugins(): Promise<{
  route: Route;
  state: PluginsState;
} | null> {
  const m = await findManager();
  if (!m) return null;
  try {
    const state = await ask(m.route, 'GET', '/plugins');
    return isPluginsState(state) ? { route: m.route, state } : null;
  } catch {
    return null;
  }
}

export type PluginStatus = 'unavailable' | 'busy' | 'extracting' | 'failed' | 'update' | 'installed' | 'partial' | 'found' | 'missing';

/** What the Games page says about a plugin, most urgent first. */
export function pluginStatus(p: Plugin): PluginStatus {
  if (!p.available && !p.installed) return 'unavailable';
  if (p.setup?.phase === 'installing' || p.programs.some((x) => x.job && x.job.phase !== 'failed')) return 'busy';
  if (p.setup?.phase === 'extracting' || p.maps?.extract?.running || p.catalogue?.extract?.running || p.models?.extract?.running) return 'extracting';
  if (p.setup?.phase === 'failed' || p.programs.some((x) => x.needed && x.job?.phase === 'failed')) return 'failed';
  if (p.installed && p.updates.length) return 'update';
  if (p.installed) return 'installed';
  if (p.partial) return 'partial';
  return p.detected ? 'found' : 'missing';
}

/** Download progress over the plugin's programs, 0..1, or null when nothing downloads. */
export function pluginProgress(p: Plugin): number | null {
  const jobs = p.programs.map((x) => x.job).filter((j): j is Job => !!j && j.phase !== 'failed');
  if (!jobs.length) return null;
  const total = jobs.reduce((s, j) => s + (j.total || 0), 0);
  const done = jobs.reduce((s, j) => s + (j.phase === 'download' ? j.done : j.total), 0);
  return total > 0 ? Math.min(1, done / total) : null;
}

/** The first error to show: the plugin's own, or a needed program's. */
export function pluginError(p: Plugin): string | null {
  return p.setup?.error ?? p.programs.find((x) => x.needed && x.job?.error)?.job?.error ?? null;
}

/** What keeps a game from being added, told from the manager's words: no internet, or its part is not out yet. */
export type Hold = 'noNet' | 'notOut' | null;
export function holdOf(error: string | null | undefined): Hold {
  if (!error) return null;
  if (/could not be reached|the download broke off/i.test(error)) return 'noNet';
  return /no release published yet/i.test(error) ? 'notOut' : null;
}

/** An error of the manager as a sentence for the player: what stands in the way, not which program said so. */
export function errorSentence(error: string): string {
  const hold = holdOf(error);
  if (hold) return t(hold === 'noNet' ? 'games.noNet' : 'games.notOutYet');
  return t('games.failed', { error: error.replace(/(^|; )heat3d-[\w-]+: /g, '$1') });
}

/** Its part is not out yet, as far as was looked up. */
export const notOutYet = (p: Plugin): boolean => !p.installed && p.programs.some((x) => x.needed && !x.installed && holdOf(x.latestError) === 'notOut');

/** `?only=` for the plugin's updates the user confirmed. */
export const updatesQuery = (u: PluginUpdate[]) => u.map((x) => `${encodeURIComponent(x.id)}@${encodeURIComponent(x.to)}`).join(',');

/** The games of the welcome: game plugins that can be installed here, found on this computer first. */
export function welcomeGames(state: PluginsState): Plugin[] {
  return state.plugins
    .filter((p) => p.kind === 'game' && p.available)
    .sort((a, b) => Number(!a.detected) - Number(!b.detected) || a.name.localeCompare(b.name));
}

/** The welcome is due: the manager answers, it was never answered, and nothing is installed yet. */
export function welcomeDue(state: PluginsState): boolean {
  return !state.settings.welcomed && !state.plugins.some((p) => p.installed || p.partial);
}

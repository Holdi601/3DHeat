/**
 * One map of a game, fetched because a match on it is open; and what fetching
 * all of a game's maps would take. The manager fetches by itself only the maps
 * of the user's own matches (native/crates/extractors/src/my_maps.rs): a game
 * has up to 158 of them and tens of gigabytes, and nobody waits hours for the
 * one under their first replay.
 */

import { create } from 'zustand';
import { levelFolderOf } from '../data/catalogIndex';
import { int, t } from '../i18n';
import { canonGame } from '../library/games';
import { formatBytes } from '../data/memory';
import { confirmDialog } from '../ui/shell/kit';
import { oneMapWords } from './extractWords';
import { mapsHeld } from './gameLine';
import { useGames } from './gamesStore';
import { errorSentence, pluginError, type Plugin, type PluginsState } from './plugins';

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const canon = (g: string) => canonGame(levelFolderOf(g)) || canonGame(g) || plain(g);

/** The plugin of the game a match names; null for a game none is for, or one not made for this computer. */
export function pluginOfGame(s: PluginsState | null, game: string | null): Plugin | null {
  if (!s || !game) return null;
  const want = canon(game);
  return s.plugins.find((p) => p.kind === 'game' && (p.available || p.installed) && p.caps.includes('maps') && !p.maps?.manual && p.games.some((g) => canon(g.id) === want || canon(g.name) === want)) ?? null;
}

export interface MapHit {
  /** The game's key in the program's status. */
  game: string;
  id: string;
  title: string;
  state: string;
}

/** Digital Combat Simulator's own names of theatres whose folder is called otherwise (`DCS_FOLDERS` in world/theatres.ts). */
const ALSO: Record<string, string> = { germanycw: 'germanycoldwar', marianaislandswwii: 'marianaswwii', sinaimap: 'sinai' };

/** The map a match names, among those the plugin's program can fetch (the same rule as `same_map` in my_maps.rs). */
export function mapOfPlugin(p: Plugin, game: string, map: string): MapHit | null {
  const found = (p.maps?.status?.games ?? []).filter((g) => g.found);
  const own = found.filter((g) => canon(g.game) === canon(game) || canon(g.label) === canon(game));
  const names = [map, map.split(/[\\/]/).pop() ?? map].map(plain).filter(Boolean);
  names.push(...names.flatMap((n) => ALSO[n] ?? []));
  for (const g of own.length ? own : found.length === 1 ? found : []) {
    // A race track's layout is a map of its own (`ks_barcelona@layout_gp`); a lap may name the track alone.
    const m = g.maps.find((x) => names.some((n) => n === plain(x.id) || n === plain(x.title) || plain(g.game) + n === plain(x.id))) ?? g.maps.find((x) => x.id.includes('@') && names.includes(plain(x.id.split('@')[0])));
    if (m) return { game: g.game, id: m.id, title: m.title, state: m.state };
  }
  return null;
}

/** Megabytes and seconds a map takes, by the program's own game key: means of the maps fetched on one fast computer (2026-12-31). */
const EACH: Record<string, readonly [mb: number, seconds: number]> = {
  ac: [101, 10], acc: [83, 55], acevo: [199, 60], acrally: [197, 56], 'arma-reforger': [174, 58], arma3: [444, 91], bc2: [159, 71], bf1: [137, 30], bf4: [127, 36], bf6: [792, 640], bfv: [159, 115],
  cs2: [278, 270], dcs: [3274, 1290], forza: [158, 270], il2: [714, 334], warthunder: [205, 36], wows: [69, 65],
};
const USUAL = [200, 90] as const;

/** What the maps still missing would take, in bytes and seconds: a round figure to decide by. */
export function allMapsCost(p: Plugin): { count: number; bytes: number; seconds: number } {
  let count = 0;
  let mb = 0;
  let seconds = 0;
  for (const g of p.maps?.status?.games ?? []) {
    if (!g.found) continue;
    const [m, s] = EACH[g.game] ?? USUAL;
    count += g.counts.new;
    mb += g.counts.new * m;
    seconds += g.counts.new * s;
  }
  return { count, bytes: mb * 1e6, seconds };
}

/** A length of time as a person says it: `about 20 minutes`, `about 3 hours`. */
export function roughTime(seconds: number): string {
  const min = seconds / 60;
  if (min < 55) return t('maps.minutes', { count: Math.max(5, Math.ceil(min / 5) * 5) });
  return t('maps.hours', { count: Math.max(1, Math.round(min / 60)) });
}

/** A game of which only some maps were fetched, in words: nothing is missing. */
export function someMapsWords(p: Plugin): string {
  const held = mapsHeld(p)?.held ?? 0;
  return held ? t('maps.all.lineHeld', { held }) : t('maps.all.line');
}

/** Asks before a whole game's maps are fetched, with time and room on the disk. */
export function askAllMaps(p: Plugin, free: number | null): Promise<boolean> {
  const c = allMapsCost(p);
  const text = t('maps.all.ask', { game: p.name, count: int(c.count), size: formatBytes(c.bytes), time: roughTime(c.seconds) });
  const tight = free !== null && free < c.bytes * 1.1 ? ` ${t('maps.all.tight', { free: formatBytes(free) })}` : '';
  return confirmDialog(text + tight, t('maps.all.ok'), t('maps.all.title'));
}

export type GetStep = 'adding' | 'getting' | 'failed';
interface Getting {
  plugin: string;
  /** The program that fetches it, once known. */
  program: string | null;
  map: string;
  step: GetStep;
  error: string | null;
  /** How far the map is, where its tool tells. */
  far?: string;
  /** It failed because the game was not found: its folder can be shown. */
  where?: Pick<Plugin, 'id' | 'name'> | null;
}

export const useMapGet = create<{ now: Getting | null }>(() => ({ now: null }));

/** How often the manager is asked, ms. */
export const POLL = { ms: 1000 };
let run = 0;

/** Ends the waiting, and the fetching of that map with it (not of all maps, where they made room for it). */
export async function stopMap(): Promise<void> {
  const now = useMapGet.getState().now;
  run++;
  useMapGet.setState({ now: null });
  if (now?.step === 'getting' && now.program) await useGames.getState().act('POST', `/cancel/${encodeURIComponent(now.program)}?first=1`).catch(() => undefined);
}

/** Forgets one that failed, or belongs to a match closed meanwhile (the fetching goes on). */
export function leaveMap(): void {
  run++;
  useMapGet.setState({ now: null });
}

/**
 * Fetches the map a match is on, before everything else the program has to do;
 * adds the game first where it is not. True once the map is there.
 */
export async function getMap(game: string, map: string): Promise<boolean> {
  const r = ++run;
  const games = useGames.getState();
  const mine = () => r === run;
  const plugin = () => pluginOfGame(useGames.getState().state, game);
  const put = (p: Partial<Getting>) => mine() && useMapGet.setState((s) => (s.now ? { now: { ...s.now, ...p } } : s));
  const fail = (error: string) => (put({ step: 'failed', error }), false);
  let p = plugin();
  if (!p) return false;
  useMapGet.setState({ now: { plugin: p.name, program: null, map, step: p.installed ? 'getting' : 'adding', error: null } });
  try {
    if (!p.installed) {
      await games.act('POST', '/plugins/setup', { plugins: [p.id], extract: false });
      for (let k = 0; !p?.installed; k++) {
        await new Promise((go) => setTimeout(go, POLL.ms));
        await games.reload();
        if (!mine()) return false;
        p = plugin();
        const err = p && pluginError(p);
        // The first answers may still hold the state from before the click.
        if (err && k > 1) return fail(errorSentence(err));
      }
    }
    const program = p.maps?.program ?? p.main;
    put({ step: 'getting', program });
    if (!p.maps?.status) {
      await games.act('POST', `/status/${encodeURIComponent(program)}?fresh=1`);
      await games.reload();
      if (!mine()) return false;
      p = plugin() ?? p;
    }
    const hit = mapOfPlugin(p, game, map);
    if (!hit) {
      if (p.maps?.status?.games.some((g) => g.found)) return fail(t('maps.unknown', { game: p.name, map }));
      put({ where: { id: p.id, name: p.name } });
      return fail(t('maps.noGame', { game: p.name }));
    }
    put({ map: hit.title });
    await games.act('POST', `/extract/${encodeURIComponent(program)}`, { game: hit.game, maps: [hit.id], first: true });
    // Between two extracts the program rests for a moment: only a longer rest means that it ended without the map.
    for (let idle = 0; idle < 6; ) {
      await new Promise((go) => setTimeout(go, POLL.ms));
      await games.reload();
      if (!mine()) return false;
      const m = plugin()?.maps;
      const bad = m?.extract?.maps.find((x) => x.id === hit.id && x.state === 'failed');
      if (bad) return fail(bad.detail || t('maps.noReason'));
      const done = m?.extract?.maps.some((x) => x.id === hit.id && x.state === 'ok');
      if (done || (hit.state === 'new' && m?.status && mapOfPlugin(plugin()!, game, map)?.state === 'current')) {
        useMapGet.setState({ now: null });
        return true;
      }
      put({ far: oneMapWords(m?.extract, hit.id) });
      idle = m?.extract?.running ? 0 : idle + 1;
      if (idle === 6) return fail(errorSentence(m?.extract?.error ?? t('maps.noReason')));
    }
  } catch (e) {
    return fail(errorSentence(String((e as Error).message ?? e)));
  }
  return false;
}

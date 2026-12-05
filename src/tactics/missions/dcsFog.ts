/**
 * What a DCS mission shows each coalition's players before the round, on the
 * groups and places `dcs.ts` read (`vis`, `fog.ts`), and what they read: the
 * briefing in every language the mission has, the briefing pictures, the map
 * drawings of their layer.
 *
 * The rules, as the mission editor sets them:
 * - a group is its own coalition's; "Hidden on map", "Hidden on planner" and
 *   "Late activation" keep it off everyone's map before the round;
 * - the other coalitions' groups are shown only when the mission forces the
 *   map view to show everything (`forcedOptions.optionsView` "All" or "Only
 *   map"); with fog of war, allies only, own aircraft only, or no forced
 *   view (each player's own setting), they are not;
 * - each coalition's bullseye is its own; airfields are everyone's;
 *   trigger zones are the mission maker's (players do not see them);
 * - map drawings: the Common layer everyone's, Blue, Red and Neutral their
 *   coalition's, Author the mission maker's;
 * - the situation (`descriptionText`) everyone's, each task text
 *   (`descriptionBlueTask` ...) and each coalition's pictures its own.
 *
 * "Hidden on MFD" hides a unit from the cockpit's datalink, not from the map,
 * and changes nothing here.
 */

import { zipEntries } from '../../data/zip';
import { luaList, luaNum, luaStr, luaTable, parseLuaAssignments, type LuaTable, type LuaValue } from './lua';
import type { MissionLine, MissionState } from './index';
import type { MissionBriefing } from '../missionLink';

const SIDE_OF: Record<string, string> = { blue: 'blue', red: 'red', neutrals: 'neutral' };
const ALL = ['blue', 'red', 'neutral'];
/** Forced map views that show every unit not hidden. */
const SHOWS_ALL = new Set(['optview_all', 'optview_onlymap']);

export interface DcsFiles {
  /** Per language folder of `l10n` (`DEFAULT`, `DE`, `RU` ...): its dictionary and map resources. */
  langs: { lang: string; dictionary: LuaTable | null; resources: LuaTable | null }[];
  /** A file of the .miz by its path. */
  file: (path: string) => Promise<Uint8Array | null>;
}

/** The .miz's language folders and a reader of its files. */
export async function dcsFiles(bytes: Uint8Array): Promise<DcsFiles> {
  const entries = zipEntries(bytes);
  const byPath = new Map(entries.map((e) => [e.name.replace(/\\/g, '/').toLowerCase(), e]));
  const text = async (path: string) => {
    const e = byPath.get(path.toLowerCase());
    return e ? new TextDecoder('utf-8').decode(await e.bytes()) : null;
  };
  const table = async (path: string, key: string): Promise<LuaTable | null> => {
    const t = await text(path);
    if (!t) return null;
    try {
      return luaTable(parseLuaAssignments(t)[key] as LuaValue) ?? null;
    } catch {
      return null;
    }
  };
  const folders = new Set<string>();
  for (const e of entries) {
    const m = /^l10n\/([^/]+)\//i.exec(e.name.replace(/\\/g, '/'));
    if (m) folders.add(m[1]);
  }
  const langs: DcsFiles['langs'] = [];
  for (const lang of [...folders].sort((a, b) => Number(b.toUpperCase() === 'DEFAULT') - Number(a.toUpperCase() === 'DEFAULT') || a.localeCompare(b))) {
    langs.push({ lang, dictionary: await table(`l10n/${lang}/dictionary`, 'dictionary'), resources: await table(`l10n/${lang}/mapResource`, 'mapResource') });
  }
  return {
    langs,
    file: async (path) => {
      const e = byPath.get(path.toLowerCase());
      return e ? e.bytes() : null;
    },
  };
}

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

/** Applies the rules above to a mission `dcs.ts` read; `files` adds the briefings of every language and the pictures. */
export async function applyDcsFog(m: MissionState, mission: LuaTable, files: DcsFiles | null): Promise<void> {
  const forced = luaTable(mission.forcedOptions);
  const view = luaStr(forced?.optionsView);
  const enemiesShown = SHOWS_ALL.has(view);
  const rules = ['dcs.coalition', 'dcs.hidden', 'dcs.hiddenOnPlanner', 'dcs.lateActivation', enemiesShown ? 'dcs.view.all' : view ? 'dcs.view.limited' : 'dcs.view.unset', 'dcs.zones', 'dcs.drawings', 'dcs.briefing'];
  // Each group's flags, by its id.
  const flags = new Map<string, { hidden: boolean }>();
  const coalitions = luaTable(mission.coalition);
  for (const key of Object.keys(SIDE_OF)) {
    for (const country of luaList(luaTable(coalitions?.[key])?.country)) {
      const ct = luaTable(country);
      for (const cat of ['plane', 'helicopter', 'vehicle', 'ship', 'static']) {
        for (const gv of luaList(luaTable(ct?.[cat])?.group)) {
          const g = luaTable(gv);
          if (!g || typeof g.groupId !== 'number') continue;
          flags.set(String(g.groupId), { hidden: g.hidden === true || g.hiddenOnPlanner === true || g.lateActivation === true });
        }
      }
    }
  }
  const seenOf = (side: string, hidden: boolean) => (hidden ? [] : enemiesShown ? [...ALL] : [side]);
  for (const g of m.groups) g.vis = seenOf(g.side, g.ref !== undefined && !!flags.get(g.ref)?.hidden);
  for (const p of m.places) {
    if (p.kind === 'bullseye') p.vis = p.side ? [p.side] : [];
    else if (p.kind === 'zone') p.vis = [];
    else if (p.kind === 'farp') p.vis = seenOf(p.side ?? 'neutral', false);
    // Airfields: everyone's.
  }
  // Map drawings, by layer.
  const lines: MissionLine[] = m.lines ?? [];
  for (const lv of luaList(luaTable(luaTable(mission.drawings)?.layers) ?? null)) {
    const layer = luaTable(lv);
    if (!layer) continue;
    const name = luaStr(layer.name).toLowerCase();
    const vis = name === 'common' ? undefined : name === 'blue' ? ['blue'] : name === 'red' ? ['red'] : name === 'neutral' ? ['neutral'] : [];
    for (const ov of luaList(luaTable(layer.objects) ?? null)) {
      const o = luaTable(ov);
      if (!o || o.visible === false) continue;
      const x0 = luaNum(o.mapX);
      const z0 = luaNum(o.mapY);
      const label = luaStr(o.text) || luaStr(o.name);
      const type = luaStr(o.primitiveType);
      const mode = luaStr(o.polygonMode);
      if (type === 'Polygon' && (mode === 'circle' || mode === 'oval')) {
        const r = luaNum(o.radius, Math.max(luaNum(o.r1), luaNum(o.r2)));
        if (r > 0) m.places.push({ name: label || 'Circle', kind: 'zone', at: { x: x0, y: 0, z: z0 }, radius: r, ...(vis ? { vis } : {}) });
        continue;
      }
      const pts = luaList(luaTable(o.points) ?? null)
        .map((pv) => luaTable(pv))
        .filter((p): p is LuaTable => !!p)
        .map((p) => ({ x: x0 + luaNum(p.x), y: 0, z: z0 + luaNum(p.y) }));
      if ((type === 'Line' || type === 'Polygon') && pts.length >= 2) {
        if (type === 'Polygon' || o.closed === true) pts.push({ ...pts[0] });
        lines.push({ name: label || type, points: pts, ...(vis ? { vis } : {}) });
      } else if (type === 'Polygon' && mode === 'rect') {
        const w = luaNum(o.width) / 2;
        const h = luaNum(o.height) / 2;
        if (w > 0 && h > 0)
          lines.push({ name: label || 'Rectangle', points: [{ x: x0 - h, y: 0, z: z0 - w }, { x: x0 + h, y: 0, z: z0 - w }, { x: x0 + h, y: 0, z: z0 + w }, { x: x0 - h, y: 0, z: z0 + w }, { x: x0 - h, y: 0, z: z0 - w }], ...(vis ? { vis } : {}) });
      } else if (label) {
        m.places.push({ name: label, kind: 'marker', at: { x: x0, y: 0, z: z0 }, ...(vis ? { vis } : {}) });
      }
    }
  }
  if (lines.length) m.lines = lines;
  // The briefing, in each language: the situation for all, each side's task its own.
  const briefings: MissionBriefing[] = [];
  const texts: { key: string; title: string; vis?: string[] }[] = [
    { key: 'descriptionText', title: 'Situation' },
    { key: 'descriptionBlueTask', title: 'Task', vis: ['blue'] },
    { key: 'descriptionRedTask', title: 'Task', vis: ['red'] },
    { key: 'descriptionNeutralsTask', title: 'Task', vis: ['neutral'] },
  ];
  const langs = files?.langs.length ? files.langs : [{ lang: 'DEFAULT', dictionary: null, resources: null }];
  const seen = new Set<string>();
  for (const l of langs) {
    for (const t of texts) {
      const raw = luaStr(mission[t.key]);
      const text = raw.startsWith('DictKey_') ? (typeof l.dictionary?.[raw] === 'string' ? (l.dictionary[raw] as string) : '') : raw;
      if (!text.trim()) continue;
      const key = `${t.key}|${text}`;
      // A language that repeats the default's words adds nothing.
      if (seen.has(key)) continue;
      seen.add(key);
      briefings.push({ ...(l.lang.toUpperCase() !== 'DEFAULT' ? { lang: l.lang.toLowerCase() } : {}), title: t.title, text: text.trim(), ...(t.vis ? { vis: t.vis } : {}) });
    }
  }
  if (briefings.length) m.info = { ...(m.info ?? {}), briefings };
  // The pictures of each coalition's briefing.
  if (files) {
    const pics: NonNullable<MissionState['pictureFiles']> = [];
    const done = new Set<string>();
    for (const [key, side] of [['pictureFileNameB', 'blue'], ['pictureFileNameR', 'red'], ['pictureFileNameN', 'neutral']] as const) {
      for (const rv of luaList(luaTable(mission[key]) ?? null)) {
        const res = luaStr(rv);
        if (!res) continue;
        for (const l of langs) {
          const name = luaStr(l.resources?.[res]);
          if (!name) continue;
          const ext = name.split('.').pop()?.toLowerCase() ?? '';
          const bytes = MIME[ext] ? await files.file(`l10n/${l.lang}/${name}`) : null;
          if (!bytes) continue;
          const id = `${side}|${name}`;
          if (done.has(id)) break;
          done.add(id);
          pics.push({ name, bytes, mime: MIME[ext], vis: [side] });
          break;
        }
      }
    }
    if (pics.length) m.pictureFiles = pics;
  }
  m.visibility = rules;
}

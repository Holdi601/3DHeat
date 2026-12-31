/**
 * War Thunder user missions: the text `.blk` the game's mission editor saves
 * (`UserMissions/`). Read: every unit block of `units` - aircraft
 * (`armada`), tanks and other vehicles, anti-aircraft guns, infantry, ships, structures - as a
 * group of its own on its army's side (army 1 Blue, army 2 Red), where its
 * matrix puts it and facing where the matrix's forward axis points; its
 * `way` waypoints as its route with their speeds; its `attack_type` as its
 * weapons state; the orders its triggers give it as its tasks
 * (`wtTriggers.ts`); the mission's level, time of day, weather and date; the
 * `areas` as zones and markers. Each unit block's name is its id, so a plan
 * made of it can be written back into the same file (`wtWrite.ts`).
 *
 * War Thunder's world is x east, y up, z north; the War Thunder levels lie in
 * the viewer with z mirrored, so a mission's (x, y, z) is the board's
 * (x, y, -z). A unit block stands for a whole flight or platoon (`count`):
 * that many figures, the first where the block stands (named with the
 * block's name), the others in rows behind it, as the game lines them up.
 */

import { ownSideFog } from './fogRules';
import { blkAll, blkChild, blkNum, blkParam, blkStr, blkValue, parseBlk, type BlkBlock } from './blk';
import { figureFor } from '../../figures/match';
import { CATALOG } from '../../figures/catalog';
import { OWN_PREFIX, readWtOrders, WT_ROE, type WtScene } from './wtTriggers';
import type { MissionGroup, MissionImporter, MissionInfo, MissionPlace, MissionState, MissionTask, MissionUnit, MissionWaypoint, UnitCategory } from './index';

/** Unit blocks by the kind of unit they hold. */
export const WT_UNIT_BLOCKS: Record<string, UnitCategory> = {
  armada: 'air',
  tankModels: 'ground',
  tracked_vehicles: 'ground',
  wheeled_vehicles: 'ground',
  air_defence: 'ground',
  infantry: 'infantry',
  humans: 'infantry',
  ships: 'sea',
  structures: 'static',
  objectGroups: 'static',
  radars: 'static',
  phys_obj: 'static',
};

/** Blocks that name other units (`squad_members`), not units of their own. */
const SQUADS = new Set(['squad', 'area_squad']);

export { WT_ROE };

const SIDES: { army: number; id: string; name: string; color: [number, number, number] }[] = [
  { army: 1, id: 'blue', name: 'Blue', color: [0.26, 0.55, 0.95] },
  { army: 2, id: 'red', name: 'Red', color: [0.93, 0.33, 0.27] },
  { army: 0, id: 'neutral', name: 'Neutral', color: [0.8, 0.8, 0.8] },
];

/** A block's matrix: its three axis rows and its position, game coordinates. */
export function wtMatrix(b: BlkBlock | undefined): number[][] | null {
  const v = blkValue(blkParam(b, 'tm'));
  if (!Array.isArray(v) || v.length < 12) return null;
  return [v.slice(0, 3), v.slice(3, 6), v.slice(6, 9), v.slice(9, 12)];
}

/** Board position of a game position (z mirrored). */
export const wtToBoard = (p: number[]) => ({ x: p[0], y: p[1], z: -p[2] });

/** Box yaw (0 along the board's -z, which is north) from a matrix's forward row: the heading, clockwise from north. */
export const wtYaw = (row0: number[]) => Math.atan2(row0[0], row0[2]);

/** Hours of the day the editor's named times stand for. */
const TIMES: Record<string, number> = { dawn: 5, morning: 7, day: 12, noon: 12, evening: 18, dusk: 19, night: 0 };

function wtInfo(root: BlkBlock): MissionInfo {
  const mission = blkChild(blkChild(root, 'mission_settings'), 'mission');
  const info: MissionInfo = {};
  const env = blkStr(mission, 'environment');
  const h = /^\d+(\.\d+)?$/.test(env) ? Number(env) : TIMES[env.toLowerCase()];
  if (h !== undefined) info.start = Math.round(h * 3600);
  const stars = blkChild(mission, 'stars');
  const y = blkNum(stars, 'year');
  const mo = blkNum(stars, 'month');
  const d = blkNum(stars, 'day');
  if (y && mo && d) info.date = { year: y, month: mo, day: d };
  const weather = blkStr(mission, 'weather');
  if (weather) info.weather = { preset: weather };
  return info;
}

/** A level's name from its path (`levels/avg_poland.bin` -> `avg_poland`). */
export const wtLevelName = (path: string) => path.replace(/^.*[\\/]/, '').replace(/\.bin$/i, '');

/** An area's radius: a sphere's or cylinder's axis, half a box's longer side. */
export function wtAreaRadius(kind: string, m: number[][]): number {
  const a = Math.max(Math.hypot(...m[0]), Math.hypot(...m[2]));
  return Math.max(1, /box/i.test(kind) ? a / 2 : a);
}

/** Where the `k`th unit of a block stands (k 0 the block's place): in rows behind the first, `perRow` abreast. */
export function formationAt(lead: { x: number; y: number; z: number }, yaw: number, k: number, category: UnitCategory, perRow: number): { x: number; y: number; z: number } {
  if (!k) return lead;
  const air = category === 'air' || category === 'heli';
  const n = Math.max(1, perRow);
  const across = air ? 40 : category === 'sea' ? 300 : category === 'infantry' ? 4 : 12;
  const back = air ? 40 : category === 'sea' ? 400 : category === 'infantry' ? 4 : 15;
  const col = air ? (k % 2 ? 1 : -1) * Math.ceil(k / 2) : k % n;
  const row = air ? Math.ceil(k / 2) : Math.floor(k / n);
  const fx = Math.sin(yaw);
  const fz = -Math.cos(yaw);
  const s = col * across;
  const b = row * back;
  return { x: lead.x + fz * -s - fx * b, y: lead.y, z: lead.z + fx * s - fz * b };
}

/** A mission's units, areas and squads by name, as triggers name them. */
export function wtScene(root: BlkBlock): WtScene {
  const s: WtScene = { units: new Map(), areas: new Map(), squads: new Map() };
  for (const b of blkChild(root, 'units')?.blocks ?? []) {
    const name = blkStr(b, 'name');
    if (!name) continue;
    if (SQUADS.has(b.name)) {
      s.squads.set(name, blkAll(blkChild(b, 'props'), 'squad_members'));
      continue;
    }
    const category = WT_UNIT_BLOCKS[b.name];
    const tm = wtMatrix(b);
    if (!category || !tm) continue;
    const route = [tm[3], ...(blkChild(b, 'way')?.blocks ?? []).map((w) => wtMatrix(w)?.[3]).filter((p): p is number[] => !!p)].map(wtToBoard);
    s.units.set(name, { category, route });
  }
  for (const a of blkChild(root, 'areas')?.blocks ?? []) {
    const m = wtMatrix(a);
    if (m) s.areas.set(a.name, { at: wtToBoard(m[3]), radius: wtAreaRadius(blkStr(a, 'type'), m) });
  }
  return s;
}

export function readWtMission(text: string, file: string): MissionState {
  const root = parseBlk(text);
  const groups: MissionGroup[] = [];
  const places: MissionPlace[] = [];
  const notes: string[] = [];
  const units = blkChild(root, 'units');
  const skipped = new Set<string>();
  const scene = wtScene(root);
  const orders = new Map<string, { wp: number; task: MissionTask }[]>();
  for (const o of readWtOrders(root, scene)) {
    const list = orders.get(o.unit) ?? [];
    list.push(o);
    orders.set(o.unit, list);
  }
  for (const b of units?.blocks ?? []) {
    let category = WT_UNIT_BLOCKS[b.name];
    if (!category) {
      if (!SQUADS.has(b.name)) skipped.add(b.name);
      continue;
    }
    const tm = wtMatrix(b);
    const name = blkStr(b, 'name');
    if (!tm || !name) continue;
    const type = blkStr(b, 'unit_class');
    const figure = figureFor([type], []);
    if (category === 'air' && figure && CATALOG[figure]?.domain === 'heli') category = 'heli';
    const props = blkChild(b, 'props');
    const army = blkNum(props, 'army', 0);
    const side = SIDES.find((s) => s.army === army) ?? SIDES[2];
    const at = wtToBoard(tm[3]);
    const route: MissionWaypoint[] = [
      { at },
      ...(blkChild(b, 'way')?.blocks ?? [])
        .map((w) => {
          const m = wtMatrix(w);
          if (!m) return null;
          const speed = blkNum(blkChild(w, 'props'), 'speed', 0) / 3.6;
          return { at: wtToBoard(m[3]), ...(speed > 0 ? { speed } : {}), name: w.name, kind: blkStr(w, 'type') || 'normal' };
        })
        .filter((w): w is NonNullable<typeof w> => !!w),
    ];
    const roe = WT_ROE[blkStr(props, 'attack_type')];
    const tasks: MissionTask[] = roe ? [{ name: 'attack_type', kind: 'roe', state: roe }] : [];
    if (tasks.length) route[0] = { ...route[0], tasks };
    // The orders the triggers give it, at their waypoints.
    if (category !== 'static')
      for (const o of orders.get(name) ?? []) {
        const i = Math.min(o.wp, route.length - 1);
        route[i] = { ...route[i], tasks: [...(route[i].tasks ?? []), o.task] };
      }
    const yaw = wtYaw(tm[0]);
    const count = category === 'static' ? 1 : Math.max(1, Math.floor(blkNum(props, 'count', 1)));
    const perRow = blkNum(props, 'formation_div', 3);
    const members: MissionUnit[] = [];
    for (let k = 0; k < count; k++) {
      members.push({ name: k ? `${name} ${k + 1}` : name, type, category, at: formationAt(at, yaw, k, category, perRow), yaw, ref: k ? `${name}#${k + 1}` : name });
    }
    groups.push({
      name,
      side: side.id,
      category,
      ref: name,
      units: members,
      route: category === 'static' ? [] : route,
    });
  }
  if (skipped.size) notes.push(`unit kinds not read: ${[...skipped].join(', ')}`);
  for (const a of blkChild(root, 'areas')?.blocks ?? []) {
    const m = wtMatrix(a);
    // The board's own areas (where its triggers wait) are part of its tasks.
    if (!m || a.name.startsWith(OWN_PREFIX)) continue;
    const kind = blkStr(a, 'type');
    const at = wtToBoard(m[3]);
    if (/point/i.test(kind)) places.push({ name: a.name, kind: 'marker', at });
    else places.push({ name: a.name, kind: 'zone', at, radius: wtAreaRadius(kind, m) });
  }
  if (!groups.length) notes.push('the mission has no units');
  const level = wtLevelName(blkStr(blkChild(blkChild(root, 'mission_settings'), 'mission'), 'level'));
  return {
    format: 'wt-blk',
    game: 'air',
    title: file.replace(/^.*[\\/]/, '').replace(/\.blk$/i, ''),
    map: level ? `War Thunder: ${level}` : '',
    sides: SIDES.map((s) => ({ id: s.id, name: s.name, color: s.color })),
    groups,
    places,
    notes,
    info: wtInfo(root),
  };
}

export const wtBlk: MissionImporter = {
  id: 'wt-blk',
  name: 'War Thunder (.blk)',
  accepts: (name) => name.endsWith('.blk'),
  read: async (bytes, name) => {
    const text = new TextDecoder('utf-8').decode(bytes);
    // The game's own archives hold BLKs in a binary form; a user mission is text.
    if (bytes.length && (bytes[0] < 9 || !/[{:]/.test(text.slice(0, 4096)))) throw new Error('not a text BLK: save the mission from the War Thunder mission editor');
    // Each team sees its own units; the mission's areas are the editor's (`fogRules.ts`).
    return ownSideFog(readWtMission(text, name), ['wt.team', 'wt.areas'], () => []);
  },
};

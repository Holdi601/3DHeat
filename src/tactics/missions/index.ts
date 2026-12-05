/**
 * Mission files as the board's starting state: a game's mission (DCS .miz,
 * War Thunder .blk, Arma 3 mission.sqm or mission .pbo, IL-2 .Mission, Arma
 * Reforger .layer, an Arma OCAP recording's first moments) read into one neutral shape - the
 * sides, the groups with their units and routes, and the places that matter
 * (airbases, zones, markers) - and that shape made into a plan: a layer per
 * side, so one side's planners can hide the other's, every unit a figure
 * where the mission puts it, every group's route its route in the first step.
 *
 * A reader for another game implements `MissionImporter` and is added to
 * `IMPORTERS`; nothing else changes. Falcon BMS campaign and TE files
 * (.cam, .tac) are read as far as their text part goes; a pilot's data
 * cartridge (.ini) is read and written (`bms.ts`).
 */

import { briefingContacts } from './briefingContacts';
import { BASE_LAYER, baseLayer, emptyPlan, newId, type Plan, type PlanFigure, type PlanTeam, type Vec3 } from '../plan';
import { taskDef, type PlanTask, type TaskKind } from '../tasks';
import { gamePreset } from '../games';
import { figureFor } from '../../figures/match';
import { CATALOG } from '../../figures/catalog';
import { figureLabel } from '../names';
import { dcsMiz } from './dcs';
import { armaSqm } from './arma';
import { wtBlk } from './wt';
import { ocapRecording } from './ocap';
import { il2Mission } from './il2';
import { reforgerLayer } from './reforger';
import { bmsDtc } from './bms';
import type { MissionInfo, PlanMission } from '../missionLink';
import type { MissionPlacement } from './placement';

export type { MissionInfo, MissionWeather, PlanMission } from '../missionLink';

export type UnitCategory = 'air' | 'heli' | 'ground' | 'sea' | 'infantry' | 'static';

export interface MissionUnit {
  name: string;
  /** The game's type name, matched to a figure (`figures/match.ts`). */
  type: string;
  category: UnitCategory;
  /** The figure the reader judged it to be, when its type name is not one the catalogue knows. */
  figure?: string;
  /** Board world coordinates (the importer converts from the game's), metres. */
  at: Vec3;
  /** Box yaw, radians (0 looks along -z, pi/2 along +x). */
  yaw: number;
  /** A slot a player takes, not the computer. */
  player?: boolean;
  /** Its id in the file (a DCS unitId), for writing it back. */
  ref?: string;
  /** The game's skill name (DCS: Average, Good, High, Excellent, Random, Client, Player). */
  skill?: string;
}

/**
 * A task a mission gives a group at a waypoint (DCS waypoint tasks and
 * options, Arma waypoint types, combat modes and behaviours), as the board's
 * task where the reader knows one (`tasks.ts`), else by the game's name.
 */
export interface MissionTask {
  /** The game's own name for it. */
  name: string;
  kind?: TaskKind;
  /** Where it acts, board coordinates: a target, an area's middle and edge, an orbit's anchor and far end. Absent: the waypoint. */
  points?: Vec3[];
  /** Metres: a sector's or an orbit turn's radius. */
  range?: number;
  /** An orbit's height, board y (metres above the board's zero). */
  altitude?: number;
  /** Metres a second. */
  speed?: number;
  duration?: number;
  /** A hold's end, seconds from the mission's start, when the board holds it until a time. */
  until?: number;
  loops?: number;
  /** A weapons or alarm state (`tasks.ts` ROE_STATES, ALARM_STATES). */
  state?: string;
  /** The group it acts on (followed, escorted, attacked): that group's `ref`, else its name. */
  target?: string;
  /** How a patrol goes round (`PlanTask.pattern`). */
  pattern?: string;
}

export interface MissionWaypoint {
  at: Vec3;
  /** What the group does there. */
  tasks?: MissionTask[];
  /** Speed on the leg to it, m/s, when the mission sets one. */
  speed?: number;
  /** Seconds from the mission's start it is to be reached, when the mission holds it to that. */
  eta?: number;
  name?: string;
  /** The game's kind of waypoint (DCS: TakeOffParking, Turning Point, Land), when it has one. */
  kind?: string;
  /** Written from a plan: an aircraft's waypoint that lies on the ground, where the board's click put it. */
  onGround?: boolean;
}

export interface MissionGroup {
  name: string;
  side: string;
  category: UnitCategory;
  units: MissionUnit[];
  /** Its route, the first point where it starts. */
  route: MissionWaypoint[];
  /** The group's own task from the start (DCS's main task), when it has one. */
  task?: MissionTask;
  /** Its id in the file (a DCS groupId), for writing it back; absent for a group the board made. */
  ref?: string;
  /** The country it belongs to, by the game's name. */
  country?: string;
  /** The sides whose players see it before the round (`fog.ts`); [] none (hidden, late activation); absent all. */
  vis?: string[];
}

export interface MissionPlace {
  name: string;
  kind: 'airbase' | 'farp' | 'zone' | 'marker' | 'bullseye' | 'objective';
  at: Vec3;
  side?: string;
  /** A zone's radius, metres. */
  radius?: number;
  text?: string;
  /** The sides that see it (`fog.ts`); [] the mission maker only; absent all. */
  vis?: string[];
  /** A place where the briefing or a marker says enemy contact is to be expected. */
  expected?: { source: 'briefing' | 'marker'; quote?: string; threat?: string };
}

/** A line the mission draws (a Falcon BMS cartridge's FLOT lines), board coordinates. */
export interface MissionLine {
  name: string;
  points: Vec3[];
  side?: string;
  vis?: string[];
}

export interface MissionState {
  /** Which reader read it. */
  format: string;
  /** The board game it plans for (`games.ts`). */
  game: string;
  title: string;
  /** The map it is set on (a DCS theatre, an Arma world), for picking the level. */
  map: string;
  sides: PlanTeam[];
  groups: MissionGroup[];
  places: MissionPlace[];
  /** Lines it draws, where the game has them. */
  lines?: MissionLine[];
  /** What could not be read, said plainly (a unit type without a figure, a binarised file). */
  notes: string[];
  /** Start time, date, weather and briefing, where the file has them. */
  info?: MissionInfo;
  /** Written from a plan: the `ref`s of the file's groups the plan took off the board. */
  removed?: string[];
  /** Where it was moved onto its level, when the level is not in the game's own metres (`placement.ts`). */
  placement?: MissionPlacement;
  /** The game's rules of who sees what, as the reader applied them (`vis` on groups and places): short codes. Present: the plan starts under fog of war. */
  visibility?: string[];
  /** The briefing's pictures as the file holds them; the board makes them small before they go on the plan. */
  pictureFiles?: { name: string; bytes: Uint8Array; mime: string; vis?: string[] }[];
}

export interface MissionImporter {
  id: string;
  name: string;
  /** File names it reads, lower case: an extension or a whole name. */
  accepts: (name: string) => boolean;
  read: (bytes: Uint8Array, name: string) => Promise<MissionState>;
}

export const IMPORTERS: MissionImporter[] = [dcsMiz, armaSqm, ocapRecording, wtBlk, il2Mission, reforgerLayer, bmsDtc];

/** The file chooser's accept list. */
export const MISSION_ACCEPT = '.miz,.sqm,.pbo,.json,.gz,.jsonl,.blk,.mission,.msnbin,.layer,.ent,.ini,.cam,.tac';

/** Reads a mission file with the reader that takes its name; refuses one no reader takes. */
export async function readMission(name: string, bytes: Uint8Array): Promise<MissionState> {
  const imp = IMPORTERS.find((i) => i.accepts(name.toLowerCase()));
  if (!imp) throw new Error(`no mission reader for "${name}" (reads ${IMPORTERS.map((i) => i.name).join(', ')})`);
  return imp.read(bytes, name);
}

/** The colour of expected contact: an amber that reads as "maybe" beside the sides' own. */
export const CONTACT_RGB: [number, number, number] = [1, 0.72, 0.2];

const FALLBACK: Record<UnitCategory, string> = { air: 'f-16c', heli: 'uh-1h-huey', ground: 'truck', sea: 'patrol-boat', infantry: 'soldier', static: 'forward-base' };
const TAG: Record<UnitCategory, string> = { air: 'Air+FixedWing', heli: 'Air+Rotorcraft', ground: 'Ground', sea: 'Sea', infantry: 'Infantry', static: 'Building' };

/** The figure for a mission unit: its type, else its category's. */
export function figureOfUnit(u: { type: string; category: UnitCategory; figure?: string }): string {
  return figureFor([u.type], u.figure ? [] : [TAG[u.category]]) ?? (u.figure && CATALOG[u.figure] ? u.figure : null) ?? FALLBACK[u.category];
}

/**
 * A plan from a mission: a layer per side (and one for the places), each
 * unit a figure on its side's layer, each group's route given to every unit
 * of the group in the first step (the lead's points, each other unit's moved
 * by where it stands from the lead), with the mission's speeds and the times
 * it holds waypoints to; airbases and FARPs as markers, zones as areas,
 * markers and bullseyes as notes.
 */
export function missionToPlan(m: MissionState): Plan {
  const preset = gamePreset(m.game);
  const sides = m.sides.length ? m.sides : preset.teams;
  const plan = emptyPlan(preset.id, sides, m.map);
  plan.title = m.title;
  plan.unitsPerMetre = 1;
  plan.steps = [{ name: '1', seconds: 10 }];
  const layerOfSide = new Map<string, string>();
  for (const s of sides) {
    if (!m.groups.some((g) => g.side === s.id) && !m.places.some((p) => p.side === s.id)) continue;
    const id = newId('l');
    layerOfSide.set(s.id, id);
    plan.layers.push({ id, name: s.name, visible: true, locked: false });
  }
  const placesLayer = newId('l');
  if (m.places.length) plan.layers.push({ id: placesLayer, name: 'Mission places', visible: true, locked: false });
  const team = (id: string) => (sides.some((s) => s.id === id) ? id : sides[0].id);
  const aimed: [PlanTask, string][] = [];
  const link: PlanMission = { format: m.format, source: m.title, map: m.map, ...(m.info ? { info: m.info } : {}), ...(m.placement ? { placement: m.placement } : {}), ...(m.places.length || m.lines?.length ? { placesLayer } : {}), groups: [] };
  const fog = !!m.visibility;
  for (const g of m.groups) {
    const layer = layerOfSide.get(g.side);
    const lead = g.units[0];
    const first = plan.figures.length;
    // Under fog: the units for the sides that see them; their routes and tasks (the side's own orders) for their own side only.
    const seen = fog ? { vis: g.vis ? [...g.vis] : plan.teams.map((t) => t.id) } : {};
    const orders = fog ? { vis: !g.vis || g.vis.includes(g.side) ? [g.side] : [] } : {};
    const linked: PlanMission['groups'][number] | null = g.ref !== undefined ? { ref: g.ref, name: g.name, side: g.side, category: g.category, ...(g.country ? { country: g.country } : {}), units: [], ...seen } : null;
    if (linked) link.groups.push(linked);
    for (const u of g.units) {
      const kind = figureOfUnit(u);
      const f: PlanFigure = { id: newId('f'), kind, team: team(g.side), label: u.name || figureLabel(kind), keys: { 0: { ...u.at, yaw: u.yaw } }, from: 0, ...(layer && layer !== BASE_LAYER ? { layer } : {}), ...seen };
      if (linked && u.ref !== undefined) linked.units.push({ figure: f.id, ref: u.ref, type: u.type, kind, ...(u.skill ? { skill: u.skill } : {}) });
      const speed = g.route.find((w, i) => i > 0 && w.speed && w.speed > 0)?.speed;
      // The mission's leg speed as the figure's own cruise (air) or normal (ground) speed.
      if (speed && u.category !== 'static') f.speeds = u.category === 'air' || u.category === 'heli' ? { cruise: speed } : u.category === 'infantry' ? { run: speed } : { normal: speed };
      plan.figures.push(f);
      if (g.route.length >= 2 && lead && u.category !== 'static') {
        const off = { x: u.at.x - lead.at.x, z: u.at.z - lead.at.z };
        const points = [{ ...u.at }, ...g.route.slice(1).map((w) => ({ x: w.at.x + off.x, y: w.at.y, z: w.at.z + off.z }))];
        const at = g.route.map((w, i) => (i > 0 && w.eta !== undefined && w.eta > 0 ? w.eta : null));
        plan.arrows.push({
          id: newId('r'),
          step: 0,
          team: f.team,
          style: 'move',
          points,
          figure: f.id,
          ...(at.some((x) => x !== null) ? { at } : {}),
          ...(u.category === 'air' || u.category === 'heli' ? { mode: 'cruise' as const } : {}),
          ...(layer ? { layer } : {}),
          ...orders,
        });
      }
    }
    // The group's tasks: one task for all its units, at the waypoint the mission gives it.
    const ids = plan.figures.slice(first).filter((f) => !f.kind.includes('base')).map((f) => f.id);
    const routed = g.route.length >= 2 && g.category !== 'static';
    const make = (t: MissionTask, at: Vec3, point: number | null): PlanTask => {
      const kind = t.kind ?? 'game';
      const pts = t.points ?? (taskDef(kind).min > 0 || kind === 'orbit' ? [at] : undefined);
      const task: PlanTask = {
        id: newId('k'),
        kind,
        team: team(g.side),
        figures: ids,
        step: 0,
        label: t.name,
        ...(kind === 'game' ? { game: t.name } : {}),
        ...(point !== null && routed ? { on: { step: 0, from: point } } : { start: 0 }),
        ...(pts ? { points: pts } : {}),
        ...(t.range ? { range: t.range } : {}),
        ...(t.altitude !== undefined && pts?.length ? { altitude: t.altitude - pts[0].y } : {}),
        ...(t.speed ? { speed: t.speed } : {}),
        ...(t.duration ? { duration: t.duration } : {}),
        ...(t.loops ? { loops: t.loops } : {}),
        ...(t.state ? { state: t.state } : {}),
        ...(t.pattern === 'loop' || t.pattern === 'back' ? { pattern: t.pattern } : {}),
        ...(layer ? { layer } : {}),
        ...orders,
      };
      plan.tasks.push(task);
      if (t.target) aimed.push([task, t.target]);
      return task;
    };
    if (ids.length && g.task) {
      const main = make(g.task, g.route[0]?.at ?? lead?.at ?? { x: 0, y: 0, z: 0 }, null);
      if (linked) linked.mainTask = main.id;
    }
    if (ids.length) g.route.forEach((w, i) => w.tasks?.forEach((t) => make(t, w.at, i)));
  }
  const seen = new Set<string>();
  // Where the side's briefing and markers say to expect the enemy (`briefingContacts.ts`).
  for (const p of [...m.places, ...briefingContacts(m)]) {
    const key = `${p.kind}|${p.name}|${Math.round(p.at.x)}|${Math.round(p.at.z)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const layer = { layer: placesLayer, ...(fog && p.vis ? { vis: [...p.vis] } : {}) };
    if (p.expected) {
      const threat = p.expected.threat ?? p.name;
      const note = newId('n');
      plan.areas.push({ id: newId('a'), step: 0, team: team(p.side ?? sides[0].id), centre: p.at, radius: p.radius ?? 1000, label: `? ${threat}`, ...layer, expected: { source: p.expected.source, ...(p.expected.quote ? { quote: p.expected.quote } : {}), threat, note } });
      plan.notes.push({ id: note, step: 0, at: p.at, text: `? ${threat}`, show: 'always', color: CONTACT_RGB, ...layer });
    } else if (p.kind === 'zone' && p.radius) {
      plan.areas.push({ id: newId('a'), step: 0, team: team(p.side ?? sides[0].id), centre: p.at, radius: p.radius, label: p.name, ...layer });
      plan.notes.push({ id: newId('n'), step: 0, at: p.at, text: p.name, show: 'always', ...layer });
    } else if (p.kind === 'airbase' || p.kind === 'farp' || p.kind === 'objective') {
      const kind = p.kind === 'objective' ? 'objective-flag' : 'forward-base';
      plan.figures.push({ id: newId('f'), kind, team: team(p.side ?? sides[0].id), label: p.name, keys: { 0: { ...p.at, yaw: 0 } }, from: 0, ...layer });
    } else {
      plan.notes.push({ id: newId('n'), step: 0, at: p.at, text: p.text ? `${p.name}: ${p.text}` : p.name, show: 'always', ...(p.kind === 'bullseye' ? { color: [0.6, 0.85, 1] as [number, number, number] } : {}), ...layer });
    }
  }
  // Lines the mission draws, on the places layer.
  for (const l of m.lines ?? [])
    plan.drawings.push({ id: newId('d'), step: 0, kind: 'stroke', points: l.points.map((p) => ({ ...p })), color: [0.95, 0.85, 0.3], width: 150, always: true, layer: placesLayer, ...(fog && l.vis ? { vis: [...l.vis] } : {}) });
  if (m.lines?.length && !plan.layers.some((x) => x.id === placesLayer)) plan.layers.push({ id: placesLayer, name: 'Mission places', visible: true, locked: false });
  // Tasks on another group (followed, escorted, attacked): the lead of the group the mission names.
  const leadOf = new Map<string, string>();
  for (const g of link.groups) if (g.units[0]) leadOf.set(g.ref, g.units[0].figure);
  for (const [task, target] of aimed) {
    const lead = leadOf.get(target);
    if (lead) task.target = lead;
  }
  // The base layer carries nothing of a mission; it stays for the planners' own work.
  if (!plan.layers.some((l) => l.id === BASE_LAYER)) plan.layers.unshift(baseLayer());
  if (fog) {
    link.visibility = [...m.visibility!];
    plan.fog = { on: true };
  }
  if (link.groups.length || fog || m.info?.briefings?.length) plan.mission = link;
  return plan;
}

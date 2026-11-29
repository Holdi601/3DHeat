/**
 * War Thunder gives its units their orders in the mission's triggers, not at
 * their waypoints: a trigger fires on an event (the mission's start, a check
 * every second) when its conditions hold (a unit inside an area) and runs its
 * actions (attack that unit, follow that one, set the weapons state).
 *
 * **Read.** Each trigger's unit orders as tasks of the units they name:
 * `unitAttackTarget` an attack on that unit (aimed at an area: an attack on
 * the area, close air support for aircraft), `unitMoveTo` with
 * `follow_target` a follow, any other `unitMoveTo` a game task at its area,
 * `unitSetProperties` with an `attack_type` a weapons state. Each is set at
 * the waypoint whose area a `unitWhenInArea` condition waits for, else at the
 * start. A squad stands for its members. The task is named after its trigger.
 *
 * **Write.** The board's tasks as triggers of their own in a folder
 * `p3d_plan` of `triggers`, at the mission's start or when the unit comes
 * within reach of the waypoint the task is bound to (an area `p3d_..._wp`
 * there). Each keeps the task it was made from in its comment, so the board
 * reads it back as it was; each save rewrites the folder's triggers and the
 * `p3d_` areas they use, from the board. The mission's own triggers stay as
 * they are.
 */

import { blkAll, blkBlockText, blkChild, blkMatrix, blkParam, blkReal, blkStr, blkText, blkValue, type BlkBlock, type BlkLine } from './blk';
import type { MissionTask, UnitCategory } from './index';

type Vec3 = { x: number; y: number; z: number };

/** Weapons states (`attack_type`) as the board's. */
export const WT_ROE: Record<string, string> = {
  fire_at_will: 'free',
  return_fire: 'return',
  hold_fire: 'hold',
};
export const WT_ATTACK_TYPE: Record<string, string> = Object.fromEntries(Object.entries(WT_ROE).map(([k, v]) => [v, k]));

/** The folder the board's triggers go in, and what the names of everything the board writes for them start with. */
export const PLAN_FOLDER = 'p3d_plan';
export const OWN_PREFIX = 'p3d_';
/** How a trigger's comment starts when the board wrote it; the task follows as JSON. */
const MARK = '3DHeat plan ';

/** What the triggers act on: units by name (their kind, their route on the board, the start first), areas, squads. */
export interface WtScene {
  units: Map<string, { category: UnitCategory; route: Vec3[] }>;
  areas: Map<string, { at: Vec3; radius: number }>;
  squads: Map<string, string[]>;
}

export interface WtOrder {
  /** The unit block's name. */
  unit: string;
  /** The waypoint of its route it is given at (0: the start). */
  wp: number;
  task: MissionTask;
  trigger: string;
  /** Written by the board (in `p3d_plan`, with the task in its comment). */
  own: boolean;
}

const isAir = (c: UnitCategory | undefined) => c === 'air' || c === 'heli';
const game = (p: Vec3) => [p.x, p.y, -p.z];
const r1 = (v: number) => Math.round(v * 10) / 10;

/** Every trigger of a mission and the folder it is in ('' for none). */
export function wtTriggerBlocks(root: BlkBlock): { b: BlkBlock; folder: string; parent: BlkBlock }[] {
  const out: { b: BlkBlock; folder: string; parent: BlkBlock }[] = [];
  const walk = (b: BlkBlock, folder: string) => {
    for (const c of b.blocks) {
      if (blkChild(c, 'actions')) out.push({ b: c, folder, parent: b });
      else if (blkParam(c, 'isCategory')) walk(c, c.name);
    }
  };
  const t = blkChild(root, 'triggers');
  if (t) walk(t, '');
  return out;
}

/** The task a trigger the board wrote holds, else null. */
export function ownTask(b: BlkBlock, folder: string): { unit: string; wp: number; task: MissionTask } | null {
  if (folder !== PLAN_FOLDER) return null;
  const c = blkStr(b, 'comments');
  if (!c.startsWith(MARK)) return null;
  try {
    const o = JSON.parse(c.slice(MARK.length));
    if (typeof o?.unit !== 'string' || typeof o?.task?.name !== 'string') return null;
    return {
      unit: o.unit,
      wp: Math.max(0, Math.floor(Number(o.wp) || 0)),
      task: o.task as MissionTask,
    };
  } catch {
    return null;
  }
}

/** A trigger the board wrote (and rewrites each save). */
export const isOwnTrigger = (b: BlkBlock, folder: string) => ownTask(b, folder) !== null;

function resolve(s: WtScene, name: string, seen = new Set<string>()): string[] {
  if (s.units.has(name)) return [name];
  const m = s.squads.get(name);
  if (!m || seen.has(name)) return [];
  seen.add(name);
  return m.flatMap((n) => resolve(s, n, seen));
}

/** The units' orders in a mission's triggers. */
export function readWtOrders(root: BlkBlock, s: WtScene): WtOrder[] {
  const out: WtOrder[] = [];
  for (const { b, folder } of wtTriggerBlocks(root)) {
    const own = ownTask(b, folder);
    if (own) {
      if (s.units.has(own.unit)) out.push({ ...own, trigger: b.name, own: true });
      continue;
    }
    // The waypoint a unit is waited for at: the route's point nearest an area a condition names.
    const waits = (blkChild(b, 'conditions')?.blocks ?? [])
      .filter((c) => c.name === 'unitWhenInArea')
      .map((c) => ({
        objects: new Set(blkAll(c, 'object').flatMap((n) => resolve(s, n))),
        areas: blkAll(c, 'target')
          .map((n) => s.areas.get(n))
          .filter((a): a is NonNullable<typeof a> => !!a),
      }));
    const wpOf = (unit: string) => {
      const route = s.units.get(unit)?.route ?? [];
      for (const w of waits) {
        if (!w.objects.has(unit)) continue;
        for (const a of w.areas) {
          let best = -1;
          let bd = Infinity;
          route.forEach((p, i) => {
            const d = Math.hypot(p.x - a.at.x, p.z - a.at.z);
            if (d < bd) [bd, best] = [d, i];
          });
          if (best >= 0 && bd <= 2 * a.radius + 50) return best;
        }
      }
      return 0;
    };
    for (const a of blkChild(b, 'actions')?.blocks ?? []) {
      const objects = [...new Set(blkAll(a, 'object').flatMap((n) => resolve(s, n)))];
      if (!objects.length) continue;
      for (const unit of objects) {
        const air = isAir(s.units.get(unit)?.category);
        const tasks: MissionTask[] = [];
        if (a.name === 'unitAttackTarget') {
          for (const t of blkAll(a, 'target')) {
            const us = resolve(s, t).filter((u) => u !== unit);
            const ar = s.areas.get(t);
            if (us.length) tasks.push({ name: b.name, kind: 'attack', target: us[0] });
            else if (ar)
              tasks.push(
                air
                  ? {
                      name: b.name,
                      kind: 'cas',
                      points: [ar.at, { ...ar.at, x: ar.at.x + ar.radius }],
                    }
                  : { name: b.name, kind: 'attack', points: [ar.at] },
              );
          }
        } else if (a.name === 'unitMoveTo') {
          const t = blkAll(a, 'target')[0] ?? '';
          const us = resolve(s, t).filter((u) => u !== unit);
          const ar = s.areas.get(t);
          if (blkValue(blkParam(a, 'follow_target')) === true && us.length) tasks.push({ name: b.name, kind: 'follow', target: us[0] });
          else if (ar) tasks.push({ name: b.name, points: [ar.at] });
          else if (us.length) tasks.push({ name: b.name, target: us[0] });
        } else if (a.name === 'unitSetProperties') {
          const state = WT_ROE[blkStr(a, 'attack_type')];
          if (state) tasks.push({ name: b.name, kind: 'roe', state });
        }
        for (const task of tasks) out.push({ unit, wp: wpOf(unit), task, trigger: b.name, own: false });
      }
    }
  }
  return out;
}

/** A task's key for telling whether the board changed it: its unit, name, kind, target and state. */
export const orderKey = (unit: string, t: MissionTask) => `${unit}|${t.name}|${t.kind ?? ''}|${t.target ?? ''}|${t.state ?? ''}`;

/** A board task to write as a trigger. */
export interface WtPlanOrder {
  unit: string;
  category: UnitCategory;
  side: string;
  wp: number;
  /** The waypoint's place, board coordinates. */
  at: Vec3;
  task: MissionTask;
}

export interface WtWriteContext {
  /** The unit block a task's target (a group's ref or name) is now. */
  target: (ref: string) => string | undefined;
  /** The other sides' unit blocks standing within `radius` of a place. */
  enemies: (side: string, at: Vec3, radius: number) => string[];
  warn: (code: string, group: string, what?: string) => void;
}

const MARKING = ['object_marking:i=0', 'object_var_name:t=""', 'object_var_comp_op:t="equal"', 'object_var_value:i=0'];

function sphere(name: string, at: Vec3, r: number): [string, BlkLine[]] {
  return [name, ['type:t="Sphere"', `tm:m=${blkMatrix([[r, 0, 0], [0, r, 0], [0, 0, r], game(at)])}`, 'objLayer:i=0', ['props', []]]];
}

/** The task a trigger keeps in its comment: the board's, numbers rounded so it reads back the same. */
function stored(t: MissionTask): MissionTask {
  const out: MissionTask = { ...t };
  // A task on a unit acts wherever that unit is: its point on the board is only where the board drew it.
  if (t.target) delete out.points;
  else if (t.points) out.points = t.points.map((p) => ({ x: r1(p.x), y: r1(p.y), z: r1(p.z) }));
  for (const k of ['range', 'altitude', 'speed', 'duration'] as const) if (out[k] !== undefined) out[k] = r1(out[k]!);
  return out;
}

/**
 * The board's tasks as triggers (each a block named `p3d_...` for the
 * `p3d_plan` folder) and the areas they use, as text at `indent` (a trigger)
 * and `areaIndent` (an area); a task War Thunder has no order for is a warning.
 */
export function wtPlanTriggers(
  orders: WtPlanOrder[],
  ctx: WtWriteContext,
  indent: string,
  areaIndent: string,
  step: string,
): {
  triggers: { name: string; text: string; unit: string }[];
  areas: { name: string; text: string }[];
} {
  const triggers: { name: string; text: string; unit: string }[] = [];
  const areas: { name: string; text: string }[] = [];
  const taken = new Set<string>();
  const unique = (base: string) => {
    const b = base.replace(/[^A-Za-z0-9_]+/g, '_');
    let n = b;
    for (let i = 2; taken.has(n); i++) n = `${b}_${String(i).padStart(2, '0')}`;
    taken.add(n);
    return n;
  };
  for (const o of orders) {
    // A unit block is one unit in the game: a figure of it acting on another of it acts on nothing; a target not in the mission is none.
    const aimed = o.task.target ? ctx.target(o.task.target) : undefined;
    const target = aimed !== o.unit ? aimed : undefined;
    const t: MissionTask = { ...o.task, ...(target ? { target } : {}) };
    if (!target) delete t.target;
    // A hold until a time from the start: that long, when it begins at the start.
    if (t.until !== undefined) {
      if (!t.duration && o.wp === 0 && t.until > 0) t.duration = t.until;
      delete t.until;
    }
    const kind = t.kind ?? 'game';
    const air = isAir(o.category);
    const name = unique(`${OWN_PREFIX}${o.unit}_${kind}`);
    const own: [string, BlkLine[]][] = [];
    const actions: BlkLine[] = [];
    const object = `object:t=${blkText(o.unit)}`;
    if (kind === 'attack' || kind === 'strike' || kind === 'intercept' || kind === 'cas' || kind === 'sead') {
      if (target) actions.push(['unitAttackTarget', ['playerAttracted:b=no', object, `target:t=${blkText(target)}`]]);
      else if (t.points?.length) {
        // The points as the trigger keeps them, so the next save finds the same units.
        const pts = stored(t).points!;
        const c = pts[0];
        const r = pts[1] ? Math.max(50, Math.hypot(pts[1].x - c.x, pts[1].z - c.z)) : air ? 500 : 150;
        const near = ctx.enemies(o.side, c, r);
        if (near.length) actions.push(['unitAttackTarget', ['playerAttracted:b=no', object, ...near.map((n) => `target:t=${blkText(n)}`)]]);
        else {
          const a = `${name}_tgt`;
          own.push(sphere(a, c, r));
          actions.push(['unitAttackTarget', ['playerAttracted:b=no', object, `target:t=${blkText(a)}`]]);
          ctx.warn('wt-area', o.unit, t.name);
        }
      } else ctx.warn('no-target', o.unit, t.name);
    } else if (kind === 'follow' || kind === 'escort') {
      if (target)
        actions.push([
          'unitMoveTo',
          [
            ...MARKING,
            `target:t=${blkText(target)}`,
            'target_marking:i=0',
            'waypointReachedDist:r=10.0',
            'recalculatePathDist:r=-1.0',
            'follow_target:b=yes',
            'teleportHeightType:t="absolute"',
            'useUnitHeightForTele:b=no',
            'shouldKeepFormation:b=no',
            'teleportHeightValue:r=1000.0',
            'horizontalDirectionForTeleport:b=yes',
            'fastClimb:b=no',
            'destTimeMode:b=no',
            'target_var_name:t=""',
            'target_var_comp_op:t="equal"',
            'target_var_value:i=0',
            'shouldKeepAirFormation:b=yes',
            object,
            `follow_radius:r=${air ? '400.0' : '50.0'}`,
            `follow_offset:p3=${air ? '-150.0, 200.0, 20.0' : '-30.0, 0.0, 0.0'}`,
          ],
        ]);
      else ctx.warn('no-target', o.unit, t.name);
    } else if (kind === 'roe') {
      const at = t.state ? WT_ATTACK_TYPE[t.state] : undefined;
      if (at) actions.push(['unitSetProperties', [object, ...MARKING, `attack_type:t=${blkText(at)}`]]);
      else ctx.warn('state', o.unit, t.state ?? t.name);
    } else if (kind === 'hold' && !air) {
      actions.push(['unitSetProperties', [object, ...MARKING, 'cannotMove:b=yes']]);
      if (t.duration && t.duration > 0) actions.push(['wait', [`time:r=${blkReal(t.duration)}`]], ['unitSetProperties', [object, ...MARKING, 'cannotMove:b=no']]);
    } else ctx.warn('wt-task', o.unit, t.name);
    if (!actions.length) continue;
    const wpArea = `${name}_wp`;
    if (o.wp > 0) own.push(sphere(wpArea, o.at, air ? 500 : o.category === 'sea' ? 150 : 30));
    const lines: BlkLine[] = [
      'is_enabled:b=yes',
      `comments:t=${blkText(MARK + JSON.stringify({ unit: o.unit, wp: o.wp, task: stored(t) }))}`,
      ['props', ['actionsType:t="PERFORM_ONE_BY_ONE"', 'conditionsType:t="ALL"', 'enableAfterComplete:b=no']],
      ['events', [o.wp > 0 ? ['periodicEvent', ['time:r=1.0']] : ['initMission', []]]],
      [
        'conditions',
        o.wp > 0 ? [['unitWhenInArea', ['math:t="2D"', 'object_type:t="isAlive"', 'object_marking:i=0', 'check_objects:t="any"', ...MARKING.slice(1), object, `target:t=${blkText(wpArea)}`]]] : [],
      ],
      ['actions', actions],
      ['else_actions', []],
    ];
    triggers.push({
      name,
      text: blkBlockText(name, lines, indent, step),
      unit: o.unit,
    });
    for (const [n, l] of own) areas.push({ name: n, text: blkBlockText(n, l, areaIndent, step) });
  }
  return { triggers, areas };
}

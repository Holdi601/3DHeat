/**
 * IL-2 gives its units their tasks with command MCUs: a waypoint (or a
 * timer, a trigger) leads to a command, the command's `Objects` name the
 * group's lead entity, and the group does it until another command or a
 * `ForceComplete` ends it. The mission's own commands are read by `il2.ts`.
 *
 * **Write.** The board's tasks as commands of their own, as the game's
 * missions build them:
 *
 * - attack, strike, intercept, CAS, SEAD, suppress on a unit:
 *   `MCU_CMD_AttackTarget` on that unit's lead entity;
 * - CAS, SEAD, attack, suppress on a point or area: `MCU_CMD_AttackArea` on
 *   ground units there, a strike on ground targets (buildings, bridges);
 *   sweep, intercept, orbit, patrol and screen of aircraft: an AttackArea on
 *   air targets; defend, guard, block and overwatch of ground units: an
 *   AttackArea round the waypoint;
 * - escort and follow of aircraft: `MCU_CMD_Cover` on the other unit;
 * - a hold of ground units and ships: a timer between the waypoint and the
 *   next (a hold of aircraft: an AttackArea on air targets there);
 * - take-off and landing (game tasks `TakeOff`, `Land`): their commands;
 * - the weapons state: the waypoints' `Priority` (low: engage at will;
 *   medium: when attacked; high: ignore the enemy), from the waypoint it is
 *   set at on, as the editor's priority means it.
 *
 * A task at the start fires a second after the mission begins. A task at a
 * later waypoint fires when the group reaches it; while there is a waypoint
 * after it, the group goes on after the task's time (10 minutes when it has
 * none): a timer that ends the command (`MCU_CMD_ForceComplete`) and leads on
 * along the route, as the game's own missions do.
 *
 * Every block the board writes is named `p3d_...`; the one holding a task
 * keeps it in its `Desc` (`3DHeat plan ` and the task as URL-encoded JSON), so
 * the board reads the task back as it was. Each save takes them all out and
 * writes them again from the board; the mission's own commands stay as they
 * are.
 */

import type { MissionTask, UnitCategory } from './index';
import type { Il2Block } from './il2';

const il2Str = (b: Il2Block | undefined, name: string) => b?.params.find((p) => p.name === name)?.raw ?? '';

/** What the names of the blocks the board writes start with. */
export const IL2_OWN = 'p3d_';
const MARK = '3DHeat plan ';

/** A block the board wrote (and rewrites each save). */
export const il2IsOwn = (b: Il2Block | undefined): boolean => !!b && il2Str(b, 'Name').startsWith(IL2_OWN) && il2Str(b, 'Desc').startsWith('3DHeat');

/** The task a block the board wrote holds, else null. */
export function il2OwnTask(b: Il2Block | undefined): MissionTask | null {
  if (!il2IsOwn(b)) return null;
  const d = il2Str(b, 'Desc');
  if (!d.startsWith(MARK)) return null;
  try {
    const t = JSON.parse(decodeURIComponent(d.slice(MARK.length)));
    return t && typeof t.name === 'string' ? (t as MissionTask) : null;
  } catch {
    return null;
  }
}

/**
 * The `Desc` of a block holding a task: its numbers to the centimetre (a
 * mission moved onto its level and back differs by far less), a task on a
 * unit without the point the board gives it, so what the board reads back
 * writes the same text again.
 */
export function il2TaskDesc(t: MissionTask): string {
  const { points, ...rest } = t;
  const kept = t.target ? rest : t;
  return MARK + encodeURIComponent(JSON.stringify(kept, (_, v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v)));
}

/** The editor's waypoint priorities as weapons states, and back. */
export const IL2_PRIORITY_ROE = ['free', 'return', 'hold'];
export const il2PriorityOf = (state: string | undefined): number | null =>
  state === 'free' ? 0 : state === 'return' || state === 'tight' ? 1 : state === 'hold' ? 2 : null;

/** A task as one key, to tell the mission's own tasks from changed ones. */
export const il2TaskKey = (t: MissionTask) => {
  const r = (v: number) => Math.round(v);
  const pts = (t.target ? [] : (t.points ?? [])).map((p) => `${r(p.x)},${r(p.z)}`).join(';');
  return `${t.name}|${t.kind ?? ''}|${t.target ?? ''}|${pts}|${t.duration ?? ''}`;
};

export type Il2Command =
  | { kind: 'command'; head: string; params: string[]; at: { x: number; y: number; z: number }; target?: string }
  | { kind: 'hold' }
  | { kind: 'roe' }
  | { kind: 'none'; code: 'il2-task' | 'no-target' | 'state' | 'il2-hold' };

const isAir = (c: UnitCategory) => c === 'air' || c === 'heli';
const AREA_ON_GROUND = new Set(['cas', 'sead', 'attack', 'suppress', 'strike']);
const AREA_IN_AIR = new Set(['sweep', 'intercept', 'orbit', 'patrol', 'screen']);
const AREA_DEFEND = new Set(['defend', 'guard', 'block', 'overwatch']);
/** How long a command lasts with no time on the board: the game's missions' "for good" (999 minutes). */
export const IL2_FOR_GOOD = 59940;
/** How long the group stays at a task with no time before it goes on along its route. */
export const IL2_TASK_TIME = 600;

/**
 * The command for a board task of a group of `category`, at the waypoint
 * `at` (board coordinates); `aa` when the unit is an anti-aircraft gun.
 */
export function il2CommandFor(t: MissionTask, category: UnitCategory, at: { x: number; y: number; z: number }, aa = false): Il2Command {
  const kind = t.kind ?? 'game';
  const air = isAir(category);
  if (kind === 'roe') return { kind: 'roe' };
  if (kind === 'alarm') return { kind: 'none', code: 'state' };
  if (kind === 'game') {
    if (air && /^take-?off$/i.test(t.name)) return { kind: 'command', head: 'MCU_CMD_TakeOff', params: ['NoTaxiTakeoff = 0;'], at };
    if (air && /^land$/i.test(t.name)) return { kind: 'command', head: 'MCU_CMD_Land', params: ['Priority = 1;'], at };
    return { kind: 'none', code: 'il2-task' };
  }
  if (kind === 'hold' && !air) return { kind: 'hold' };
  // A task's own point to the centimetre, as its Desc keeps it: the command stands at the same place when the board reads it back.
  const cm = (v: number) => Math.round(v * 100) / 100;
  const pts = t.points?.map((p) => ({ x: cm(p.x), y: cm(p.y), z: cm(p.z) }));
  const p0 = pts?.[0] ?? at;
  const radius = (fallback: number) => {
    const r = t.range ?? (pts && pts.length >= 2 ? Math.hypot(pts[1].x - pts[0].x, pts[1].z - pts[0].z) : 0);
    return Math.max(50, Math.round(r > 1 ? r : fallback));
  };
  const time = Math.round(t.duration && t.duration > 0 ? t.duration : IL2_FOR_GOOD);
  const area = (ground: number, airT: number, gTargets: number, r: number) => ({
    kind: 'command' as const,
    head: 'MCU_CMD_AttackArea',
    params: [`AttackGround = ${ground};`, `AttackAir = ${airT};`, `AttackGTargets = ${gTargets};`, `AttackArea = ${r};`, `Time = ${time};`, 'Priority = 2;'],
    at: p0,
  });
  // On a unit: attack it.
  if ((AREA_ON_GROUND.has(kind) || kind === 'intercept') && t.target) return { kind: 'command', head: 'MCU_CMD_AttackTarget', params: ['AttackGroup = 1;', 'Priority = 1;'], at, target: t.target };
  if (kind === 'escort' || kind === 'follow') {
    // The game's missions give Cover to aircraft only.
    if (!air) return { kind: 'none', code: 'il2-task' };
    if (!t.target) return { kind: 'none', code: 'no-target' };
    return { kind: 'command', head: 'MCU_CMD_Cover', params: ['CoverGroup = 1;', 'Priority = 1;'], at, target: t.target };
  }
  if (AREA_ON_GROUND.has(kind)) return kind === 'strike' ? area(0, 0, 1, radius(200)) : kind === 'cas' ? area(1, 0, 1, radius(1000)) : area(1, 0, 0, radius(kind === 'suppress' ? 200 : 500));
  if (AREA_IN_AIR.has(kind)) return air ? area(0, 1, 0, radius(kind === 'orbit' ? 2000 : 5000)) : kind === 'intercept' && aa ? area(0, 1, 0, radius(3000)) : { kind: 'none', code: 'il2-task' };
  if (kind === 'hold') return area(0, 1, 0, radius(2000));
  if (AREA_DEFEND.has(kind)) return air ? { kind: 'none', code: 'il2-task' } : aa ? area(0, 1, 0, radius(3000)) : area(1, 0, 1, radius(500));
  return { kind: 'none', code: 'il2-task' };
}

/**
 * A plan written back as a War Thunder user mission (`.blk`, text): the
 * mission it was made from, patched, or a new one for a level.
 *
 * **Patch.** Each unit block the board left as it was stays byte for byte. A
 * unit moved or turned gets a new matrix (its axes kept when it only moved);
 * a unit changed to another figure a new `unit_class`; a block with more or
 * fewer figures a new `count` (the game lines them up behind the first, so
 * only the first one's place is written); a changed weapons state at the
 * start a new `attack_type`; a route whose waypoints moved gets their
 * positions, one with waypoints added or taken away a new `way` block (the
 * waypoints that stay keep their text). A figure no unit block holds becomes
 * a new block in `units`; a unit block whose figure was taken off the board
 * is taken out. A zone of the mission moved or resized on the board gets a
 * new matrix; a new zone becomes a sphere area.
 *
 * **Tasks.** War Thunder's orders live in triggers (`wtTriggers.ts`): the
 * board's tasks are written as triggers of their own in the folder
 * `p3d_plan`, rewritten each save; tasks read from the mission's own
 * triggers stay in those triggers as they are.
 *
 * **New.** A minimal single mission on a level: the plan's units, the first
 * Blue one the player's, the plan's time of day, weather and date.
 */

import { blkBlockText, blkChild, blkMatrix, blkParam, blkReal, blkStr, blkText, lineIndent, parseBlk, type BlkBlock, type BlkLine } from './blk';
import { applyEdits, takeSpan, type TextEdit } from './luaWrite';
import { alignRoute, type ExportWarning, type MissionExportSummary } from './dcsWrite';
import { WT_UNIT_BLOCKS, formationAt, wtAreaRadius, wtLevelName, wtMatrix, wtScene, wtYaw } from './wt';
import { OWN_PREFIX, PLAN_FOLDER, WT_ATTACK_TYPE, isOwnTrigger, orderKey, ownTask, readWtOrders, wtPlanTriggers, wtTriggerBlocks, type WtPlanOrder } from './wtTriggers';
import { WT_ALIASES } from '../../figures/specs/aliases-wt';
import { CATALOG } from '../../figures/catalog';
import type { MissionGroup, MissionPlace, MissionState, MissionWaypoint, UnitCategory } from './index';
import { asNewGroups } from './asNew';

const BLOCK_OF: Partial<Record<UnitCategory, string>> = { air: 'armada', heli: 'armada', ground: 'tankModels', infantry: 'infantry', sea: 'ships' };
const DOMAIN: Partial<Record<UnitCategory, string>> = { air: 'air', heli: 'heli', ground: 'ground', sea: 'sea' };

let byFigure: Map<string, string> | null = null;
/** A War Thunder unit class for a figure: one the game names it by, else one of its kind of unit. */
export function wtClassFor(kind: string, c: UnitCategory): { type: string; guessed: boolean } {
  if (!byFigure) {
    byFigure = new Map();
    for (const [id, fig] of Object.entries(WT_ALIASES.aliases ?? {})) if (!byFigure.has(fig)) byFigure.set(fig, id);
  }
  const own = byFigure.get(kind);
  if (own) return { type: own, guessed: false };
  for (const [fig, id] of byFigure) if (CATALOG[fig]?.domain === DOMAIN[c]) return { type: id, guessed: true };
  return { type: '', guessed: true };
}

const flat = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z);
const angle = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
const game = (p: { x: number; y: number; z: number }) => [p.x, p.y, -p.z];
const isAir = (c: UnitCategory) => c === 'air' || c === 'heli';
/** A name as War Thunder's editor makes them: letters, digits and underscores. */
const safeName = (s: string) => s.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'unit';

/** The axis rows of a unit facing `yaw` (the heading, clockwise from north), each as long as `scale`. */
function axes(yaw: number, scale = 1): number[][] {
  return [
    [Math.sin(yaw) * scale, 0, Math.cos(yaw) * scale],
    [0, scale, 0],
    [-Math.cos(yaw) * scale, 0, Math.sin(yaw) * scale],
  ];
}

/** Heights of an aircraft's new waypoints drawn on the ground: the height before them. */
function lifted(route: MissionWaypoint[], isNew: (i: number) => boolean, c: UnitCategory, warn: (n: number) => void): number[] {
  let last = c === 'heli' ? 150 : 1500;
  let n = 0;
  const out = route.map((w, i) => {
    if (isAir(c) && isNew(i) && w.onGround) {
      n++;
      return last;
    }
    if (!w.onGround && w.at.y > 30) last = w.at.y;
    return w.at.y;
  });
  if (n) warn(n);
  return out;
}

function waypointLines(w: MissionWaypoint, y: number): BlkLine[] {
  return [
    'type:t="normal"',
    `tm:m=${blkMatrix([[1, 0, 0], [0, 1, 0], [0, 0, 1], game({ ...w.at, y })])}`,
    ['props', [`speed:r=${blkReal((w.speed ?? 10) * 3.6)}`, 'moveType:t="MOVETO_STRAIGHT"', 'shouldKeepFormation:b=no', 'tas:b=no', 'canUsePathFinder:b=no']],
  ];
}

class WtPatch {
  readonly edits: TextEdit[] = [];
  readonly warnings: ExportWarning[] = [];
  readonly names = new Set<string>();
  /** The board's tasks to write as triggers. */
  readonly orders: WtPlanOrder[] = [];
  /** Tasks the mission's own triggers give (`orderKey`), and which unit each of those triggers gives a task (`unit|trigger`). */
  fileKeys = new Set<string>();
  fileTriggers = new Set<string>();
  step = '  ';
  constructor(readonly text: string) {}
  replace(start: number, end: number, text: string) {
    this.edits.push({ start, end, text });
  }
  /** Sets a parameter of a block: its value replaced, else a line added at the block's end. */
  set(b: BlkBlock, name: string, type: string, value: string) {
    const p = blkParam(b, name);
    if (p) {
      if (this.text.slice(p.valueStart, p.valueEnd) !== value) this.replace(p.valueStart, p.valueEnd, value);
      return;
    }
    this.insertAtEnd(b, `${name}:${type}=${value}`);
  }
  /** Lines (or blocks' text, one after another) added as the last things in a block. */
  insertAtEnd(b: BlkBlock, ...texts: string[]) {
    const ind = lineIndent(this.text, b.start) + this.step;
    const ls = this.text.lastIndexOf('\n', b.close - 1) + 1;
    if (this.text.slice(ls, b.close).trim() === '' && ls > b.open) this.replace(ls, ls, texts.map((t) => `${ind}${t}\n`).join(''));
    else this.replace(b.close, b.close, ` ${texts.join(' ')} `);
  }
  /** A block taken out with its line. */
  remove(b: BlkBlock) {
    const ls = this.text.lastIndexOf('\n', b.start - 1) + 1;
    const nl = this.text.indexOf('\n', b.end);
    const end = nl < 0 ? this.text.length : nl + 1;
    takeSpan(this.text, ls, end, this.edits);
    this.replace(ls, end, '');
  }
  unique(base: string) {
    let n = base || 'unit';
    for (let i = 2; this.names.has(n); i++) n = `${base}_${String(i).padStart(2, '0')}`;
    this.names.add(n);
    return n;
  }
  /**
   * The group's tasks sorted out: the weapons state at the start (for
   * `attack_type`), the mission's own triggers' tasks left to them, every
   * other task an order to write.
   */
  sortTasks(g: MissionGroup, unit: string): string | undefined {
    let roe: string | undefined;
    g.route.forEach((w, i) => {
      for (const t of w.tasks ?? []) {
        // A structure takes no orders.
        if (g.category === 'static') {
          this.warnings.push({ code: 'wt-task', group: g.name, what: t.name });
          continue;
        }
        if (this.fileKeys.has(orderKey(unit, t))) continue;
        // A task the mission's trigger gives this unit, changed on the board: the trigger stays as it is.
        if (this.fileTriggers.has(`${unit}|${t.name}`)) {
          this.warnings.push({ code: 'wt-trigger', group: g.name, what: t.name });
          continue;
        }
        if (t.kind === 'roe' && (i === 0 || t.name === 'attack_type')) {
          roe = t.state;
          continue;
        }
        this.orders.push({ unit, category: g.category, side: g.side, wp: i, at: w.at, task: t });
      }
    });
    return roe;
  }
}

function newUnitBlock(p: WtPatch, g: MissionGroup, indent: string, sides: string[]): string | null {
  const block = BLOCK_OF[g.category];
  const u = g.units[0];
  if (!block || !u) {
    p.warnings.push({ code: 'static', group: g.name });
    return null;
  }
  const cls = u.type ? { type: u.type, guessed: false } : wtClassFor(u.figure ?? '', g.category);
  if (!cls.type) {
    p.warnings.push({ code: 'type-guess', what: `${u.name} → ?` });
    return null;
  }
  if (cls.guessed) p.warnings.push({ code: 'type-guess', what: `${u.name} → ${cls.type}` });
  if (g.units.length > 1) p.warnings.push({ code: 'wt-count', group: g.name, n: g.units.length });
  const name = p.unique(safeName(g.name));
  g.name = name;
  const army = g.side === 'red' || sides.indexOf(g.side) === 1 ? 2 : 1;
  const route = g.route.length ? g.route : [{ at: u.at }];
  const alts = lifted(route, () => true, g.category, (n) => p.warnings.push({ code: 'ground', group: name, n }));
  const roe = p.sortTasks({ ...g, route }, name);
  const attack = `attack_type:t="${WT_ATTACK_TYPE[roe ?? ''] ?? 'fire_at_will'}"`;
  const props: BlkLine[] = [`army:i=${army}`, `count:i=${g.units.length}`];
  if (isAir(g.category))
    props.push('free_distance:r=70.0', 'floating_distance:r=50.0', 'minimum_distance_to_earth:r=20.0', 'altLimit:r=6000.0', attack, 'skill:i=4', [
      'plane',
      ['wing_formation:t="Diamond"', 'row_distances:r=3.0', 'col_distances:r=3.0', 'super_formation:t="Diamond"', 'super_row_distances:r=1.5', 'super_col_distances:r=1.5', 'ai_skill:t="NORMAL"', 'task:t="FLY_WAYPOINT"'],
    ]);
  else props.push('formation_type:t="rows"', 'formation_div:i=3', 'formation_step:p2=2.5, 2.0', 'formation_noise:p2=0.1, 0.1', ...(g.category === 'infantry' ? [] : ['uniqueName:t=""']), attack);
  const way: BlkLine[] = route.slice(1).map((w, i) => [`${name}_wp_${String(i + 1).padStart(2, '0')}`, waypointLines(w, alts[i + 1])]);
  const lines: BlkLine[] = [
    `name:t=${blkText(name)}`,
    `tm:m=${blkMatrix([...axes(u.yaw), game({ ...u.at, y: alts[0] })])}`,
    `unit_class:t=${blkText(cls.type)}`,
    'objLayer:i=1',
    'closed_waypoints:b=no',
    'isShipSpline:b=no',
    'shipTurnRadius:r=100.0',
    'weapons:t=""',
    ...[0, 1, 2, 3].map((k) => `bullets${k}:t=""`),
    ...[0, 1, 2, 3].map((k) => `bulletsCount${k}:i=0`),
    ['props', props],
    ['way', way],
  ];
  return blkBlockText(block, lines, indent, p.step);
}

function patchUnit(p: WtPatch, b: BlkBlock, g: MissionGroup): boolean {
  const before = p.edits.length;
  const u = g.units[0];
  const tm = wtMatrix(b);
  const tmp = blkParam(b, 'tm');
  if (!u || !tm || !tmp) return false;
  const pos = game(u.at);
  const moved = Math.hypot(pos[0] - tm[3][0], pos[1] - tm[3][1], pos[2] - tm[3][2]) > 0.5;
  const turned = angle(wtYaw(tm[0]), u.yaw) > 0.003;
  if (moved || turned) p.replace(tmp.valueStart, tmp.valueEnd, blkMatrix([...(turned ? axes(u.yaw, Math.hypot(...tm[0]) || 1) : tm.slice(0, 3)), pos]));
  // A unit without a class (a dynamic campaign's slot) keeps it so.
  if (!u.type && blkStr(b, 'unit_class')) {
    const cls = wtClassFor(u.figure ?? '', g.category);
    if (cls.type && cls.type.toLowerCase() !== blkStr(b, 'unit_class').toLowerCase()) {
      p.set(b, 'unit_class', 't', blkText(cls.type));
      p.warnings.push({ code: 'retyped', group: g.name, what: cls.type });
    }
  }
  const props = blkChild(b, 'props');
  if (props && g.category !== 'static') {
    const count = Number(blkParam(props, 'count')?.raw ?? 1);
    if (count !== g.units.length) p.set(props, 'count', 'i', String(g.units.length));
    // One of the others placed on the board by itself: neither where the block had it nor behind the first one's new place.
    const perRow = Number(blkParam(props, 'formation_div')?.raw ?? 3);
    const lead = { x: tm[3][0], y: tm[3][1], z: -tm[3][2] };
    const placed = g.units.some((x) => {
      const k = Number(x.ref?.split('#')[1] ?? 1) - 1;
      return k > 0 && flat(x.at, formationAt(lead, wtYaw(tm[0]), k, g.category, perRow)) > 0.5 && flat(x.at, formationAt(u.at, u.yaw, k, g.category, perRow)) > 0.5;
    });
    if (g.units.length > 1 && (count !== g.units.length || placed)) p.warnings.push({ code: 'wt-count', group: g.name, n: g.units.length });
  }
  const roe = p.sortTasks(g, blkStr(b, 'name'));
  const want = roe ? WT_ATTACK_TYPE[roe] : undefined;
  if (props && want && want !== blkStr(props, 'attack_type')) p.set(props, 'attack_type', 't', blkText(want));
  else if (roe && !want) p.warnings.push({ code: 'state', group: g.name, what: roe });
  // The route: the unit's place, then its `way`.
  if (g.category !== 'static') {
    const way = blkChild(b, 'way');
    const old = (way?.blocks ?? []).map((w) => ({ b: w, m: wtMatrix(w) })).filter((w): w is { b: BlkBlock; m: number[][] } => !!w.m);
    const oldAt = [{ x: tm[3][0], z: -tm[3][2] }, ...old.map((w) => ({ x: w.m[3][0], z: -w.m[3][2] }))];
    const route = g.route.length ? g.route : [{ at: u.at }];
    const m = alignRoute(
      route.map((w) => w.at),
      oldAt,
    );
    const alts = lifted(route, (i) => m[i] < 0, g.category, (n) => p.warnings.push({ code: 'ground', group: g.name, n }));
    const movedAt = route.map((w, i) => m[i] < 0 || (i > 0 && (flat(w.at, oldAt[m[i]]) > 0.5 || Math.abs(alts[i] - old[m[i] - 1].m[3][1]) > 0.5)));
    route.forEach((w, i) => {
      if (i === 0 || m[i] <= 0) return;
      const o = old[m[i] - 1];
      const t = blkParam(o.b, 'tm')!;
      if (movedAt[i]) p.replace(t.valueStart, t.valueEnd, blkMatrix([...o.m.slice(0, 3), game({ ...w.at, y: alts[i] })]));
      const op = blkChild(o.b, 'props');
      const was = Number(blkParam(op, 'speed')?.raw ?? NaN);
      if (op && w.speed !== undefined && (movedAt[i] || movedAt[i - 1]) && Math.abs(was - w.speed * 3.6) > 1) p.set(op, 'speed', 'r', blkReal(w.speed * 3.6));
    });
    const identity = route.length === oldAt.length && m.every((j, i) => j === i);
    if (!identity) {
      const indent = way ? lineIndent(p.text, way.start) : lineIndent(p.text, b.start) + p.step;
      for (const o of old) p.names.add(o.b.name);
      const items = route.slice(1).map((w, k) => {
        const i = k + 1;
        if (m[i] > 0) return takeSpan(p.text, old[m[i] - 1].b.start, old[m[i] - 1].b.end, p.edits);
        return blkBlockText(p.unique(`${g.name}_wp_${String(i).padStart(2, '0')}`), waypointLines(w, alts[i]), indent + p.step, p.step);
      });
      const body = items.map((t) => `${indent}${p.step}${t}\n`).join('');
      if (way) {
        takeSpan(p.text, way.open + 1, way.close, p.edits);
        p.replace(way.open + 1, way.close, `\n${body}${indent}`);
      } else p.insertAtEnd(b, `way{\n${body}${indent}}`);
    }
  }
  return p.edits.length !== before;
}

/** A sphere area's text. */
function sphereText(name: string, at: { x: number; y: number; z: number }, r: number, indent: string, step: string): string {
  return blkBlockText(name, ['type:t="Sphere"', `tm:m=${blkMatrix([[r, 0, 0], [0, r, 0], [0, 0, r], game(at)])}`, 'objLayer:i=0', ['props', []]], indent, step);
}

/** The board's zones: a mission's zone moved or resized, a new zone a new sphere area (texts to add returned). */
function patchZones(p: WtPatch, areas: BlkBlock | undefined, places: MissionPlace[], indent: string): string[] {
  const byName = new Map((areas?.blocks ?? []).filter((b) => !b.name.startsWith(OWN_PREFIX)).map((b) => [b.name, b]));
  for (const b of areas?.blocks ?? []) p.names.add(b.name);
  const out: string[] = [];
  for (const z of places) {
    if (z.kind !== 'zone' || !z.radius) continue;
    const b = byName.get(z.name);
    if (b) {
      byName.delete(z.name);
      const m = wtMatrix(b);
      const tp = blkParam(b, 'tm');
      if (!m || !tp) continue;
      const kind = blkStr(b, 'type');
      const was = wtAreaRadius(kind, m);
      const round = /sphere|cylinder/i.test(kind);
      const moved = flat(z.at, { x: m[3][0], z: -m[3][2] }) > 0.5;
      const resized = round && Math.abs(z.radius - was) > 0.5;
      if (!moved && !resized) continue;
      const k = resized ? z.radius / was : 1;
      const rows = [m[0].map((v) => v * k), /sphere/i.test(kind) ? m[1].map((v) => v * k) : m[1], m[2].map((v) => v * k)];
      p.replace(tp.valueStart, tp.valueEnd, blkMatrix([...rows, [z.at.x, m[3][1], -z.at.z]]));
      continue;
    }
    out.push(sphereText(p.unique(safeName(z.name)), z.at, z.radius, indent, p.step));
  }
  return out;
}

/** The board's tasks as the `p3d_plan` triggers and the `p3d_` areas they use, the old ones replaced. */
function writeOrders(p: WtPatch, root: BlkBlock, m: MissionState, nameOf: Map<string, string>, newAreas: string[]): Set<string> {
  const touched = new Set<string>();
  const text = p.text;
  const triggers = blkChild(root, 'triggers');
  const folder = triggers?.blocks.find((b) => b.name === PLAN_FOLDER && blkParam(b, 'isCategory'));
  const areas = blkChild(root, 'areas');
  const folderIndent = triggers ? lineIndent(text, triggers.start) + p.step : p.step;
  const areaIndent = areas ? lineIndent(text, areas.start) + p.step : p.step;
  // The other sides' units near a place, for a task aimed at a place.
  const leads = m.groups.filter((g) => g.units[0]).map((g) => ({ side: g.side, at: g.units[0].at, name: nameOf.get(g.ref ?? g.name) ?? g.name }));
  const want = wtPlanTriggers(
    p.orders,
    {
      target: (ref) => nameOf.get(ref),
      enemies: (side, at, r) => leads.filter((l) => l.side !== side && l.side !== 'neutral' && flat(l.at, at) <= r).map((l) => l.name),
      warn: (code, group, what) => p.warnings.push({ code, group, what }),
    },
    (folder ? lineIndent(text, folder.start) : folderIndent) + p.step,
    areaIndent,
    p.step,
  );
  // Triggers: the folder's own ones replaced or taken out, new ones added.
  const mine = new Map(
    wtTriggerBlocks(root)
      .filter((x) => x.folder === PLAN_FOLDER && isOwnTrigger(x.b, x.folder))
      .map((x) => [x.b.name, x.b]),
  );
  const wanted = new Map(want.triggers.map((t) => [t.name, t]));
  // The units whose orders change, for the summary.
  for (const [n, b] of mine) {
    const t = wanted.get(n);
    if (!t || text.slice(b.start, b.end) !== t.text) touched.add(ownTask(b, PLAN_FOLDER)!.unit);
  }
  for (const t of want.triggers) if (!mine.has(t.name)) touched.add(t.unit);
  if (folder && !want.triggers.length && folder.blocks.every((b) => mine.has(b.name))) p.remove(folder);
  else if (folder) {
    const add: string[] = [];
    for (const [n, b] of mine) {
      const t = wanted.get(n);
      if (t === undefined) p.remove(b);
      else if (text.slice(b.start, b.end) !== t.text) p.replace(b.start, b.end, t.text);
    }
    for (const t of want.triggers) if (!mine.has(t.name)) add.push(t.text);
    if (add.length) p.insertAtEnd(folder, ...add);
  } else if (want.triggers.length) {
    const inner = folderIndent + p.step;
    const body = `${PLAN_FOLDER}{\n${inner}isCategory:b=yes\n${inner}is_enabled:b=yes\n${want.triggers.map((t) => `${inner}${t.text}\n`).join('')}${folderIndent}}`;
    if (triggers) p.insertAtEnd(triggers, body);
    else p.replace(text.length, text.length, `${text.endsWith('\n') || !text ? '' : '\n'}triggers{\n${p.step}isCategory:b=yes\n${p.step}is_enabled:b=yes\n${p.step}${body}\n}\n`);
  }
  // Areas: the board's own ones replaced or taken out; new ones and new zones added.
  const wantedAreas = new Map(want.areas.map((a) => [a.name, a.text]));
  const add = [...newAreas];
  const have = new Set<string>();
  for (const b of areas?.blocks ?? []) {
    if (!b.name.startsWith(OWN_PREFIX)) continue;
    have.add(b.name);
    const t = wantedAreas.get(b.name);
    if (t === undefined) p.remove(b);
    else if (text.slice(b.start, b.end) !== t) p.replace(b.start, b.end, t);
  }
  for (const a of want.areas) if (!have.has(a.name)) add.push(a.text);
  if (add.length) {
    if (areas) p.insertAtEnd(areas, ...add);
    else p.replace(text.length, text.length, `areas{\n${add.map((t) => `${p.step}${t}\n`).join('')}}\n`);
  }
  return touched;
}

/** The mission's text with the plan's changes made (`MissionState` from `planToMission`). */
export function patchWtMissionText(text: string, m: MissionState): { text: string; summary: MissionExportSummary } {
  const root = parseBlk(text);
  const p = new WtPatch(text);
  const units = blkChild(root, 'units');
  if (!units) throw new Error('not a War Thunder mission: no units block');
  const byName = new Map<string, BlkBlock>();
  for (const b of units.blocks) {
    const n = blkStr(b, 'name');
    if (n) p.names.add(n);
    if (n && WT_UNIT_BLOCKS[b.name]) byName.set(n, b);
    for (const w of blkChild(b, 'way')?.blocks ?? []) p.names.add(w.name);
  }
  // What the mission's own triggers order, so those tasks are left to them.
  for (const o of readWtOrders(root, wtScene(root))) {
    if (o.own) continue;
    p.fileKeys.add(orderKey(o.unit, o.task));
    p.fileTriggers.add(`${o.unit}|${o.trigger}`);
  }
  const first = units.blocks.find((b) => blkParam(b, 'name'));
  if (first) {
    const fp = blkParam(first, 'name')!;
    const d = lineIndent(text, fp.start).slice(lineIndent(text, first.start).length);
    if (d) p.step = d;
  }
  const level = wtLevelName(blkStr(blkChild(blkChild(root, 'mission_settings'), 'mission'), 'level'));
  const summary: MissionExportSummary = { mode: 'patch', map: level, groups: 0, units: 0, waypoints: 0, changed: [], added: [], removed: [], untouched: 0, warnings: p.warnings };
  const fresh: MissionGroup[] = [];
  const nameOf = new Map<string, string>();
  for (const g of m.groups) {
    summary.groups++;
    summary.units += g.units.length;
    summary.waypoints += g.route.length;
    const b = g.ref ? byName.get(g.ref) : undefined;
    if (!b) {
      fresh.push(g);
      continue;
    }
    nameOf.set(g.ref!, g.ref!);
    if (patchUnit(p, b, g)) summary.changed.push(g.name);
  }
  for (const ref of m.removed ?? []) {
    const b = byName.get(ref);
    if (!b) continue;
    p.remove(b);
    summary.removed.push(ref);
  }
  if (summary.removed.length) p.warnings.push({ code: 'removed', n: summary.removed.length });
  const indent = (first ? lineIndent(text, first.start) : lineIndent(text, units.start) + p.step) || p.step;
  const added = fresh
    .map((g) => {
      const key = g.ref ?? g.name;
      const t = newUnitBlock(p, g, indent, m.sides.map((s) => s.id));
      if (t) nameOf.set(key, g.name);
      return t;
    })
    .filter((t, i): t is string => !!t && !!summary.added.push(fresh[i].name));
  if (added.length) {
    const ls = text.lastIndexOf('\n', units.close - 1) + 1;
    const own = text.slice(ls, units.close).trim() === '' && ls > units.open;
    p.replace(own ? ls : units.close, own ? ls : units.close, `${own ? '' : '\n'}${added.map((t) => `${indent}${t}\n`).join('')}`);
  }
  for (const g of fresh) if (isAir(g.category) && summary.added.includes(g.name)) p.warnings.push({ code: 'new-air', group: g.name });
  const areas = blkChild(root, 'areas');
  const zones = patchZones(p, areas, m.places, areas ? lineIndent(text, areas.start) + p.step : p.step);
  // A unit whose orders changed is a changed unit, as one whose route did.
  for (const u of writeOrders(p, root, m, nameOf, zones)) {
    const g = m.groups.find((x) => (nameOf.get(x.ref ?? x.name) ?? x.name) === u);
    const n = g?.name ?? u;
    if (byName.has(u) && !summary.changed.includes(n) && !summary.removed.includes(u)) summary.changed.push(n);
  }
  summary.untouched = byName.size - summary.changed.length - summary.removed.length;
  return { text: applyEdits(text, p.edits), summary };
}

/** A minimal single mission on a level, with the plan's units (all of them new). */
export function newWtMissionText(level: string, m: MissionState): { text: string; summary: MissionExportSummary } {
  const info = m.info;
  const hour = info?.start !== undefined ? String(Math.round(info.start / 3600) % 24) : 'Day';
  const date = info?.date;
  const base = [
    'selected_tag:t=""',
    'bin_dump_file:t=""',
    'mission_settings{',
    '  player{',
    '    army:i=1',
    '    wing:t=""',
    '  }',
    '  player_teamB{',
    '    army:i=2',
    '  }',
    '  mission{',
    `    level:t=${blkText(`levels/${level}.bin`)}`,
    '    type:t="singleMission"',
    `    environment:t=${blkText(hour)}`,
    `    weather:t=${blkText(info?.weather?.preset ?? 'clear')}`,
    '    restoreType:t="attempts"',
    '    optionalTakeOff:b=no',
    ...(date ? ['    stars{', `      year:i=${date.year}`, `      month:i=${date.month}`, `      day:i=${date.day}`, '    }'] : []),
    '  }',
    '  spectator_points{',
    '  }',
    '}',
    'imports{',
    '}',
    'triggers{',
    '  isCategory:b=yes',
    '  is_enabled:b=yes',
    '}',
    'mission_objectives{',
    '  isCategory:b=yes',
    '  is_enabled:b=yes',
    '}',
    'variables{',
    '}',
    'dialogs{',
    '}',
    'airfields{',
    '}',
    'effects{',
    '}',
    'units{',
    '}',
    'areas{',
    '}',
    'objLayers{',
    // Units go on layer 1, areas on layer 0, as the editor puts them.
    ...[0, 1, 2, 3].flatMap(() => ['  layer{', '    enabled:b=yes', '  }']),
    '}',
    'wayPoints{',
    '}',
    '',
  ].join('\n');
  const plain = asNewGroups(m);
  const r = patchWtMissionText(base, plain);
  // The player flies (or drives) the first Blue unit.
  const player = plain.groups.find((g) => r.summary.added.includes(g.name) && (g.side === 'blue' || g.side === m.sides[0]?.id));
  if (player) r.text = r.text.replace('    wing:t=""', `    wing:t=${blkText(player.name)}`);
  else r.summary.warnings.push({ code: 'wt-player' });
  return { text: r.text, summary: { ...r.summary, mode: 'new', map: level } };
}

/** The mission for a plan: `original` patched when given, else a new mission on `level`. */
export function writeWtBlk(m: MissionState, original: Uint8Array | null, level?: string): { bytes: Uint8Array; summary: MissionExportSummary } {
  const enc = new TextEncoder();
  if (original) {
    const text = new TextDecoder('utf-8').decode(original);
    const r = patchWtMissionText(text, m);
    return { bytes: r.text === text ? original : enc.encode(r.text), summary: r.summary };
  }
  const lv = level || m.map.replace(/^War Thunder:\s*/i, '');
  if (!lv) throw new Error('a new mission needs a level');
  const r = newWtMissionText(lv, m);
  return { bytes: enc.encode(r.text), summary: r.summary };
}

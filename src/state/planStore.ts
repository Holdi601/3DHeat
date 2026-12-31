/**
 * The tactics board's state: the plan being made, the tool in hand, the step
 * shown, what is selected and what is half drawn, playback, and an undo
 * history of whole plans (plans are small; a copy per edit is simpler and
 * safer than inverse operations).
 *
 * The board answers clicks on the level with a world point (the engine finds
 * it, see `Engine.boardClick`); everything a click does is here.
 */

import { create } from 'zustand';
import { BASE_LAYER, editable, shown, emptyPlan, keyAt, layerOf, newId, onBoard, playbackAt, posesAt, readPlan, type AimLock, type ArrowStyle, type NoteShow, type Plan, type PlanDrawing, type PlanFigure, type PlanNote, type TrackChannel, type Vec3 } from '../tactics/plan';
import { aimAt, KEY_EPS, withKey } from '../tactics/keyframes';
import { withAim } from '../tactics/aimLock';
import { nextSideColour, nextSquadName, sideOf, sidesOf, squadShade, squadsOf, teamUse } from '../tactics/teams';
import { parseThrow, projectileById, projectilesFor, solveThrow, throwKey, type ThrowMove } from '../tactics/ballistics';
import { templateOf } from '../tactics/scene';
import { applyOps, diffPlans, isOpBatch, type OpBatch } from '../tactics/ops';
import { loadAuthor, loadLocal, loadView, saveAuthor, saveLocal, saveView } from '../tactics/autosave';
import { gamePreset } from '../tactics/games';
import { ownOf } from './sharedDocs';
import { CATALOG } from '../figures/catalog';
import { figureLabel } from '../tactics/names';
import { cruiseHeight, flies } from '../tactics/motionPath';
import { t } from '../i18n';
import { applyTransform, type GizmoMode, type Transform } from '../tactics/gizmo';
import type { Mode } from '../tactics/speeds';
import { groundAt, routeModes, stepStart, unitsPerMetre } from '../tactics/timing';
import { taskDef, type GoCode, type PlanTask, type TaskKind } from '../tactics/tasks';
import { routesIn, type ArrowLook, type ExpectedContact, type PlanArrow } from '../tactics/plan';
import { defaultSpacing, formationPoints, type FormationKind } from '../tactics/formation';
import { routeArrows, setFigureSize, wantsRouting } from '../tactics/router';
import { fittingLegs, legsComplete } from '../tactics/groundPath';
import { routable } from '../tactics/routeLine';
import { ALL_ROUTES, type RouteFilter } from '../tactics/scene';
import { redactPlan, redactValue, type FogView } from '../tactics/fog';
import { useMoveMap } from '../tactics/movemap/store';
import type { PlanDebrief } from '../tactics/debriefModel';

export type BoardTool = 'select' | 'place' | 'waypoints' | 'throw' | 'area' | 'note' | 'draw' | 'erase' | 'measure';

/**
 * The board's tools in toolbar order, with their keys: a letter each the camera does not fly with. Draw, Erase
 * and Measure are the marking keys every tab shares (B, X, U; the note also Shift+B, the pin's key elsewhere).
 * `was`: the digit each had until 2026-12-20, when the digits became the heat's on every tab - said in the
 * tooltip so a hand used to it finds the tool.
 */
export const BOARD_TOOLS: { id: BoardTool; letter: string; was: string }[] = [
  { id: 'select', letter: 'V', was: '1' },
  { id: 'place', letter: 'P', was: '2' },
  { id: 'waypoints', letter: 'L', was: '3' },
  { id: 'throw', letter: 'H', was: '4' },
  { id: 'area', letter: 'O', was: '5' },
  { id: 'note', letter: 'N', was: '6' },
  { id: 'draw', letter: 'B', was: '7' },
  { id: 'erase', letter: 'X', was: '8' },
  { id: 'measure', letter: 'U', was: '9' },
];

interface Draft {
  /** A route or arrow, a throw, an area, or a drawn circle. */
  kind: 'arrow' | 'throw' | 'area' | 'circle';
  style?: ArrowStyle;
  points: Vec3[];
  team: string;
  /** The figure a route starts at, when it was begun on one. */
  figure?: string;
  /** A group route: every figure that gets it, each from where it stands (`figure` is the first). */
  group?: string[];
}

/** A ruler on the board: points clicked with the Measure tool; `done` once finished, kept on screen until the next. */
export interface BoardMeasure {
  points: Vec3[];
  done: boolean;
}

export interface PlanState {
  /** The plan as this viewer sees it: under fog of war (`tactics/fog.ts`) its side's part of `full`. */
  plan: Plan;
  /** The whole plan while fog of war applies (what `plan` is made from, saved and shared); null otherwise. */
  full: Plan | null;
  /** The side this viewer plays and the mission maker view. */
  view: FogView;
  /** Plays another side, or turns the mission maker view on or off: the board shows that side's part (undo starts afresh). */
  setView: (view: FogView) => void;
  /** The whole plan from elsewhere (a session, a file): shown as this viewer's side sees it. */
  setWhole: (plan: Plan) => void;
  /** After the round: everything shown to everyone (the after-action view), or hidden again. */
  setReveal: (on: boolean) => void;
  /** The next area drawn is expected contact, from this source (a briefing picture, the team). */
  contactNext: ExpectedContact | null;
  setContactNext: (c: ExpectedContact | null) => void;
  /** An expected contact area's threat (its label too). */
  setContactThreat: (area: string, threat: string) => void;
  /** How hard ground routes keep out of expected contact (`Plan.avoidContact`). */
  setAvoidContact: (w: number) => void;
  /** The round compared with the plan (`Plan.debrief`): which replay, its offset, the matches; null removes it. */
  setDebrief: (d: PlanDebrief | null) => void;
  tool: BoardTool;
  /** The palette's choice: what `place` puts down, what a throw lands. */
  kind: string;
  team: string;
  arrowStyle: ArrowStyle;
  /** Heading for the next placed figure, radians (box yaw). */
  yaw: number;
  step: number;
  /** The primary selection (the last picked): a figure, arrow, area or note id, or `<arrow>#<point>`. */
  selected: string | null;
  /** Everything selected; `selected` is its last. */
  selection: string[];
  /** What the gizmo does: move, turn or size (`R` steps through them). */
  gizmo: GizmoMode;
  /** Moved things that stand on the ground land on the surface. */
  snapGround: boolean;
  /** Grid for Ctrl-snapped moves, plan units (0: a metre); angle step for Ctrl-snapped turns, degrees. */
  grid: number;
  angleStep: number;
  /** The plan as a gizmo drag began, while one is under way. */
  dragBase: Plan | null;
  draft: Draft | null;
  /** The shape a group route takes (`tactics/formation.ts`): kept as they stand, a column, a line, a wedge... */
  formation: FormationKind;
  /** Metres between the units of a shape; 0: by their size. */
  spacing: number;
  /** Which routes this viewer sees (the Show routes list): only the view, never the plan. */
  routeView: RouteFilter;
  /** Routes being led over the ground before they go on the board: how far (0..1), and the routes meanwhile (drawn faintly). */
  routing: { progress: number; arrows: PlanArrow[] } | null;
  /** The last routing's routes that could not get all the way (they stop at the nearest place they can reach). */
  routeShort: number;
  measure: BoardMeasure | null;
  /** Moving a selected figure: the next click puts it there. */
  moving: boolean;
  playing: boolean;
  /** Playback time, seconds from the plan's start. */
  playTime: number;
  past: Plan[];
  future: Plan[];
  /** The layer new things go on. */
  activeLayer: string;
  /** Draw only the active layer's routes and arrows; the other shown layers' routes still play. */
  routesActiveOnly: boolean;
  /** Who this viewer's edits are signed with. */
  author: string;
  /** Every edit of this session as operations (`tactics/ops.ts`), oldest first; at most `LOG_KEEP`. */
  log: OpBatch[];
  /** Counts the batches, never reset: what a peer asks "since" in a shared session. */
  rev: number;
  /** The browser copy: when it was last written or read back, and whether it failed for want of room. */
  autosave: { at: string | null; restored: boolean; full: boolean };
  /** A moment of playback shown while paused (the time slider), seconds from the plan's start; null shows the step's start. */
  scrub: number | null;
  /** The next click on the board points the selected figure's turret (and gun), eyes or sensor there, keyed at the moment shown. */
  aiming: 'turret' | 'view' | 'sensor' | null;
  setScrub: (t: number | null) => void;
  /** A keyframe of a figure's channel at `t` (the moment shown when absent); null removes it. */
  setTrackKey: (figure: string, channel: TrackChannel, v: number | null, t?: number) => void;
  /** When a route is to be at one of its points, seconds from its step's start; null: by its modes. */
  setArrival: (arrow: string, point: number, seconds: number | null) => void;
  startAim: (what: 'turret' | 'view' | 'sensor' | null) => void;
  /** Aiming keeps the turret, eyes or sensor on the clicked point as the figure moves (true), or keys the angle from the hull there (false). */
  aimHold: boolean;
  setAimHold: (on: boolean) => void;
  /** From the moment shown, the figure's turret, eyes or sensor stop following a point and keep their angle from the hull. */
  releaseAim: (figure: string, what: AimLock['what']) => void;
  /** Takes out the aim change of a figure at a time (`AimLock`). */
  removeAim: (figure: string, what: AimLock['what'], t: number) => void;
  /** Metres above the ground new waypoints and placed units of aircraft and helicopters go at; null: their kind's usual. */
  airHeight: number | null;
  setAirHeight: (m: number | null) => void;
  /** A route point's height above the ground under it, metres (aircraft routes). */
  setPointHeight: (arrow: string, point: number, metres: number) => void;
  /** The class the next placed figure is (its label), and the squad the next click places whole (`games.ts`). */
  placeClass: string | null;
  squadPick: string | null;
  setPlaceClass: (cls: string | null) => void;
  setSquadPick: (squad: string | null) => void;
  /** A new side (team) of its own colour; a squad of a team in a shade of its colour; both made the team placed with. */
  addTeam: (name?: string) => string;
  addSquad: (parent: string, name?: string) => string;
  renameTeam: (id: string, name: string) => void;
  setTeamColour: (id: string, color: [number, number, number]) => void;
  /** Removes a team: a squad's units go to its team; a side only when nothing on the board is its. */
  removeTeam: (id: string) => void;
  /** The selected figures (and their routes) to another team or squad. */
  setSelectionTeam: (team: string) => void;
  /** The Draw tool: what it draws, in which colour and width (metres), shown in its step or in all. */
  drawStyle: { kind: PlanDrawing['kind']; color: [number, number, number]; width: number; always: boolean };
  /** A freehand stroke being drawn (the button is down). */
  stroke: Vec3[] | null;
  /** How the next note looks and when it shows. */
  noteStyle: { color: [number, number, number]; size: number; show: NoteShow; duration: number };
  /** How the Throw tool throws: the projectile (`tactics/throws.json`), the strength and how the thrower moves. */
  throwSpec: { projectile: string; strength: string; move: ThrowMove };
  setThrowSpec: (s: Partial<PlanState['throwSpec']>) => void;
  setDrawStyle: (s: Partial<PlanState['drawStyle']>) => void;
  setNoteStyle: (s: Partial<PlanState['noteStyle']>) => void;
  beginStroke: (at: Vec3) => void;
  extendStroke: (at: Vec3) => void;
  endStroke: () => void;
  /** A note's text, colour, size and when it shows. */
  setNote: (id: string, patch: Partial<Pick<PlanNote, 'text' | 'color' | 'size' | 'show' | 'start' | 'duration'>>) => void;
  setDrawing: (id: string, patch: Partial<Pick<PlanDrawing, 'color' | 'width' | 'always'>>) => void;

  setGame: (game: string) => void;
  setTool: (tool: BoardTool) => void;
  setKind: (kind: string) => void;
  setTeam: (team: string) => void;
  setArrowStyle: (s: ArrowStyle) => void;
  setStep: (step: number) => void;
  addStep: () => void;
  removeStep: (step: number) => void;
  setStepSeconds: (step: number, seconds: number) => void;
  setFigureScale: (k: number) => void;
  setTitle: (t: string) => void;
  /** A click on the board at a world point; `hit` is the figure under the click, if any. */
  click: (at: Vec3, hit: string | null, additive?: boolean) => void;
  /** Select these references; `additive` toggles them in the selection instead. */
  selectRefs: (refs: string[], additive: boolean) => void;
  setGizmo: (m: GizmoMode) => void;
  setSnapGround: (on: boolean) => void;
  setGrid: (grid: number, angleStep: number) => void;
  beginDrag: () => void;
  /** The drag so far, from where it began. */
  dragPreview: (t: Transform) => void;
  endDrag: () => void;
  cancelDrag: () => void;
  /** One recorded transform of the selection (typed numbers). */
  transformSelection: (t: Transform) => void;
  setFigureAngles: (id: string, a: { yaw?: number; pitch?: number; roll?: number }) => void;
  setAreaRadius: (id: string, r: number) => void;
  setSegmentMode: (arrow: string, segment: number | 'all', mode: Mode) => void;
  setPause: (arrow: string, point: number, seconds: number) => void;
  setProfile: (figure: string, profile: string | null) => void;
  setSpeedOverride: (figure: string, mode: Mode, metresPerSecond: number | null) => void;
  setUnitsPerMetre: (k: number | null) => void;
  setRealTime: (on: boolean) => void;
  /** Ends the route, arrow, area or ruler being drawn (Enter, double click, right click, Esc). */
  finish: () => void;
  /** Takes back the last point of what is being drawn (Backspace); drops it when only its start is left. */
  undoPoint: () => void;
  setFormation: (kind: FormationKind) => void;
  setSpacing: (metres: number) => void;
  setRouteView: (patch: Partial<RouteFilter>) => void;
  /** The board's arrow look (null: the usual), and one arrow's own (null: the board's). */
  setBoardLook: (patch: Partial<ArrowLook> | null) => void;
  setArrowLook: (id: string, patch: Partial<ArrowLook> | null) => void;
  /** A route laid on the ground and led round obstacles (false), or a straight line (true). */
  setStraight: (id: string, on: boolean) => void;
  /** Finds a route's way over the ground again. */
  reroute: (id: string) => void;
  cancel: () => void;
  /** Removes every selected thing in one undo step. */
  removeSelection: () => void;
  selectAll: () => void;
  rotateSelected: (by: number) => void;
  setLabel: (id: string, label: string) => void;
  remove: (id: string) => void;
  select: (id: string | null) => void;
  startMove: () => void;
  undo: () => void;
  redo: () => void;
  play: (on: boolean) => void;
  setPlayTime: (t: number) => void;
  load: (text: string, level: string) => void;
  /** A whole plan made elsewhere (a mission file read in), in place of the board's; one undo step. */
  replacePlan: (plan: Plan) => void;
  clear: () => void;

  addLayer: (name?: string) => string;
  renameLayer: (id: string, name: string) => void;
  setLayerVisible: (id: string, on: boolean) => void;
  setLayerLocked: (id: string, on: boolean) => void;
  setActiveLayer: (id: string) => void;
  /** Up (+1, over the next) or down (-1) the stack. */
  moveLayer: (id: string, by: -1 | 1) => void;
  /** A copy of a layer: its routes, areas, notes, drawings and figures, the routes of figures on other layers still theirs - an alternative plan for the same figures. */
  duplicateLayer: (id: string) => string | null;
  /** Removes a layer and what is on it (not the base layer). */
  removeLayer: (id: string) => void;
  moveSelectionToLayer: (id: string) => void;
  setRoutesActiveOnly: (on: boolean) => void;
  setAuthor: (name: string) => void;
  /** A batch from elsewhere (a peer, a file of operations): applied, logged, not undoable here. */
  applyRemote: (batch: OpBatch) => void;

  /** The task being edited (`tactics/tasks.ts`), and the points of one being drawn on the map (clicks add, Enter ends). */
  task: string | null;
  taskDraft: { task: string; points: Vec3[] } | null;
  /** The task picker and the legend of task symbols, open. */
  taskPicker: boolean;
  taskLegend: boolean;
  setTaskPicker: (on: boolean) => void;
  setTaskLegend: (on: boolean) => void;
  /** Gives the selected figures (a group: all of them) a task, at the moment shown; a control measure needs none. Its id, or null when it needs a unit and none is selected. */
  addTask: (kind: TaskKind) => string | null;
  setTask: (id: string, patch: Partial<PlanTask>, unset?: (keyof PlanTask)[]) => void;
  removeTask: (id: string) => void;
  selectTask: (id: string | null) => void;
  /** Draws a task's points on the map anew. */
  drawTask: (id: string) => void;
  addCode: (name?: string) => string;
  setCode: (id: string, patch: Partial<GoCode>) => void;
  removeCode: (id: string) => void;
}

/** Batches the session log keeps. */
export const LOG_KEEP = 2000;

/** The log entry for a change from one plan to the next; nothing when nothing changed. */
function logged(state: PlanState, from: Plan, to: Plan): Partial<PlanState> {
  if (from === to) return {};
  const ops = diffPlans(from, to);
  if (!ops.length) return {};
  const batch: OpBatch = { id: newId('o'), author: state.author || 'local', at: Date.now(), ops };
  return { log: [...(state.log.length >= LOG_KEEP ? state.log.slice(-LOG_KEEP + 1) : state.log), batch], rev: state.rev + 1, ...(state.full ? { full: intoWhole(state.full, ops, state.view) } : {}) };
}

/**
 * An edit of the side's view made on the whole plan: what changed of what the
 * side sees. A field of the plan's own that holds hidden parts (the mission's
 * groups) keeps them when the view's copy of it did not change.
 */
function intoWhole(full: Plan, ops: ReturnType<typeof diffPlans>, view: FogView): Plan {
  const own = ops.map((o) => {
    if (o.op !== 'meta') return o;
    const fields = Object.fromEntries(
      Object.entries(o.fields).filter(([k, v]) => {
        const was = (full as unknown as Record<string, unknown>)[k];
        return JSON.stringify(redactValue(was, view.side)) !== JSON.stringify(v);
      }),
    );
    return { ...o, fields };
  });
  return applyOps(full, own);
}

/** What `full` shows `view`: the board's plan and the whole one under fog, the plan alone without. */
function viewOf(whole: Plan, view: FogView): { plan: Plan; full: Plan | null } {
  return whole.fog?.on ? { plan: redactPlan(whole, view), full: whole } : { plan: whole, full: null };
}

function edit(state: PlanState, next: Plan): Partial<PlanState> {
  return { plan: next, past: [...state.past.slice(-99), state.plan], future: [], ...logged(state, state.plan, next) };
}

/**
 * A whole new plan on the board (a file, a mission). Under fog of war on
 * either side of it, it is the whole plan and the board shows the side's
 * part; undo starts afresh then, as an undo across it could not tell the
 * side's part from the rest.
 */
function replaceWhole(state: PlanState, whole: Plan): Partial<PlanState> {
  if (!whole.fog?.on && !state.full) return edit(state, whole);
  const v = viewOf(whole, state.view);
  const ops = diffPlans(state.full ?? state.plan, whole);
  const batch: OpBatch = { id: newId('o'), author: state.author || 'local', at: Date.now(), ops };
  return { ...v, past: [], future: [], ...(ops.length ? { log: [...state.log.slice(-LOG_KEEP + 1), batch], rev: state.rev + 1 } : {}) };
}

/** The Draw tool's line width, plan units: the pen's metres (a highlighter three times as wide). */
export function drawWidth(s: Pick<PlanState, 'drawStyle' | 'plan'>): number {
  const st = s.drawStyle;
  // The pen's width in metres (a highlighter three times as wide); 0, or anything not a number, is the thinnest line.
  const metres = penWidth(st.width) * (st.kind === 'highlight' ? 3 : 1);
  return metres * unitsPerMetre(s.plan);
}

/** The thinnest and widest a drawn line is, metres, and the pen's width to start with. */
export const PEN_MIN = 0.05;
export const PEN_MAX = 50;
export const PEN_DEFAULT = 1;

/** A pen width as typed (metres), in range: 0 or less is the thinnest line, not a line that vanishes. */
export function penWidth(w: number): number {
  return Number.isFinite(w) ? Math.max(PEN_MIN, Math.min(PEN_MAX, w)) : PEN_DEFAULT;
}

/** A point lifted to flying height for a kind that flies (`airHeight`, else its usual), over the ground at it; others as they are. */
export function airLift(s: Pick<PlanState, 'airHeight' | 'plan'>, kind: string, at: Vec3): Vec3 {
  if (!flies(kind)) return at;
  const m = s.airHeight ?? cruiseHeight(kind);
  return { ...at, y: at.y + m * unitsPerMetre(s.plan) };
}

/** A class's name for a figure's label (`tactics.class.<id>`). */
export function className(cls: string): string {
  return t(`tactics.class.${cls}`);
}

/**
 * A squad from the game's list (`squadPick`) placed round a point: a new
 * squad of the team placed with, in a shade of its colour, each member the
 * figure of their class, in a wedge facing the way set for placing.
 */
function placeSquad(s: PlanState, at: Vec3, step: number): { plan: Plan; team: string; ids: string[] } | null {
  const preset = gamePreset(s.plan.game);
  const sq = preset.squads?.find((x) => x.id === s.squadPick);
  if (!sq) return null;
  const plan = clone(s.plan);
  const top = plan.teams.find((x) => x.id === sideOf(plan, s.team));
  if (!top) return null;
  const team = newId('t');
  const after = Math.max(plan.teams.indexOf(top), ...squadsOf(plan, top.id).map((x) => plan.teams.indexOf(x)));
  plan.teams.splice(after + 1, 0, { id: team, name: nextSquadName(plan, top.id), color: squadShade(top.color, squadsOf(plan, top.id).length), parent: top.id });
  const upm = unitsPerMetre(plan);
  const gap = 2.5 * upm;
  const ids: string[] = [];
  sq.members.forEach((cls, i) => {
    const kind = preset.classes?.find((c) => c.id === cls)?.kind ?? 'soldier';
    if (!CATALOG[kind]) return;
    // A wedge: the leader in front, the others behind to either side by turns.
    const row = Math.ceil(i / 2);
    const side = i === 0 ? 0 : i % 2 ? -1 : 1;
    // Forward is where yaw looks (0: -z), right a quarter turn to its right.
    const [fx, fz] = [Math.sin(s.yaw), -Math.cos(s.yaw)];
    const [rx, rz] = [Math.cos(s.yaw), Math.sin(s.yaw)];
    const x = at.x + (-fx * row + rx * side * row) * gap;
    const z = at.z + (-fz * row + rz * side * row) * gap;
    const y = groundAt(x, at.y + 3 * upm, z, 20 * upm) ?? at.y;
    const id = newId('f');
    plan.figures.push({ id, kind, team, label: `${className(cls)} ${i + 1}`, keys: { [step]: { x, y, z, yaw: s.yaw } }, from: step, ...onLayer(s) });
    ids.push(id);
  });
  return ids.length ? { plan, team, ids } : null;
}

/** What a new thing on the board carries for the layer it goes on. */
function onLayer(s: PlanState): { layer?: string } {
  return s.activeLayer !== BASE_LAYER && s.plan.layers.some((l) => l.id === s.activeLayer) ? { layer: s.activeLayer } : {};
}

/** Whether new things can go on the active layer (it is not locked). */
function canDraw(s: PlanState): boolean {
  return !s.plan.layers.find((l) => l.id === s.activeLayer)?.locked;
}

function clone(p: Plan): Plan {
  return structuredClone(p);
}

/**
 * The figure nearest a point on the board in `step`, within that figure's own
 * reach - `reachOf(f)`, about its size - so a tank on the board does not make
 * every soldier grabbable from tank lengths away.
 */
export function figureNear(plan: Plan, step: number, at: Vec3, reachOf: (f: PlanFigure) => number): PlanFigure | null {
  let best: PlanFigure | null = null;
  let bestD = Infinity;
  for (const f of plan.figures) {
    // A figure on a locked layer still starts a route or a throw (on the active layer); a hidden one does not.
    if (!onBoard(f, step) || !shown(plan, f)) continue;
    const k = keyAt(f, step);
    if (!k) continue;
    const d = Math.hypot(k.x - at.x, k.z - at.z);
    if (d < reachOf(f) && d < bestD) {
      bestD = d;
      best = f;
    }
  }
  return best;
}

const first = gamePreset('cs2');
// The board as it was left, when the browser kept it (`tactics/autosave.ts`).
const restored = loadLocal();
const startView = loadView();
const start = viewOf(restored?.plan ?? emptyPlan(first.id, first.teams), startView);
const startPlan = start.plan;

export const usePlanStore = create<PlanState>((set, get) => ({
  plan: startPlan,
  full: start.full,
  view: startView,
  setView: (view) => {
    const s = get();
    saveView(view);
    if (!s.full) return set({ view });
    const plan = redactPlan(s.full, view);
    set({ view, plan, past: [], future: [], selection: [], selected: null, draft: null, dragBase: null, team: view.side && plan.teams.some((t) => t.id === view.side) ? view.side : s.team });
  },
  setWhole: (whole) => {
    const s = get();
    const v = viewOf(whole, s.view);
    set({ ...v, ...(v.full || s.full ? { past: [], future: [] } : {}) });
  },
  setReveal: (on) => {
    const s = get();
    const whole = s.full ?? s.plan;
    if (!whole.fog?.on || !!whole.fog.reveal === on) return;
    const next = { ...structuredClone(whole), fog: { ...whole.fog, ...(on ? { reveal: true } : {}) } };
    if (!on) delete next.fog.reveal;
    const ops = diffPlans(whole, next);
    const batch: OpBatch = { id: newId('o'), author: s.author || 'local', at: Date.now(), ops };
    set({ ...viewOf(next, s.view), past: [], future: [], log: [...s.log.slice(-LOG_KEEP + 1), batch], rev: s.rev + 1 });
  },
  contactNext: null,
  setContactNext: (c) => set(c ? { contactNext: c, tool: 'area', draft: null } : { contactNext: null }),
  setContactThreat: (id, threat) => {
    const s = get();
    const plan = clone(s.plan);
    const a = plan.areas.find((x) => x.id === id);
    if (!a?.expected) return;
    const text = threat.trim().slice(0, 80);
    a.expected.threat = text || undefined;
    if (!text) delete a.expected.threat;
    a.label = `? ${text}`;
    const n = plan.notes.find((x) => x.id === a.expected!.note);
    if (n) n.text = `? ${text}`;
    set(edit(s, plan));
  },
  setAvoidContact: (w) => {
    const s = get();
    const plan = clone(s.plan);
    if (w > 0) plan.avoidContact = Math.min(20, w);
    else delete plan.avoidContact;
    set(edit(s, plan));
  },
  setDebrief: (d) => {
    const s = get();
    if (JSON.stringify(s.plan.debrief ?? null) === JSON.stringify(d)) return;
    const plan = clone(s.plan);
    if (d) plan.debrief = d;
    else delete plan.debrief;
    set(edit(s, plan));
  },
  tool: 'select',
  kind: 'soldier',
  team: startPlan.teams[0].id,
  activeLayer: BASE_LAYER,
  routesActiveOnly: false,
  author: loadAuthor(),
  log: [],
  rev: 0,
  autosave: { at: restored?.at ?? null, restored: !!restored, full: false },
  scrub: null,
  aiming: null,
  task: null,
  taskDraft: null,
  taskPicker: false,
  taskLegend: false,
  setTaskPicker: (taskPicker) => set({ taskPicker }),
  setTaskLegend: (taskLegend) => set({ taskLegend }),
  addTask: (kind) => {
    const s = get();
    if (!canDraw(s)) return null;
    const def = taskDef(kind);
    const plan = clone(s.plan);
    let figs = def.for ? movableSelection(plan, s.step, s.selection) : [];
    if (def.for && !figs.length) return null;
    const m = momentOf(s);
    const task: PlanTask = { id: newId('k'), kind, team: figs.length ? (plan.figures.find((f) => f.id === figs[0])?.team ?? s.team) : s.team, figures: figs, step: s.step, ...onLayer(s) };
    // Following, escorting, intercepting: the last picked is the one followed.
    if (def.moves === 'follow' && figs.length > 1 && s.selected && figs.includes(s.selected)) {
      task.target = s.selected;
      task.figures = figs = figs.filter((x) => x !== s.selected);
    }
    // A hold, and a task that moves the figure, at its route's waypoint where it has a route in this step: the route waits for it there.
    const route = figs.length ? routesIn(plan, s.step).get(figs[0]) : undefined;
    if (route && (kind === 'hold' || def.moves === 'path')) task.on = { step: s.step, from: kind === 'hold' ? 0 : route.points.length - 1 };
    else if (def.for) task.start = Math.round(m.time * 10) / 10;
    if (kind === 'hold') task.trigger = { kind: 'time', at: Math.round(m.time) + 10 };
    if (kind === 'patrol') task.loops = 2;
    if (kind === 'sweep') task.pattern = 'lanes';
    if (kind === 'roe') task.state = 'hold';
    if (kind === 'alarm') task.state = 'red';
    plan.tasks = [...(plan.tasks ?? []), task];
    set({ ...edit(s, plan), task: task.id, taskPicker: false, taskDraft: def.min > 0 ? { task: task.id, points: [] } : null, draft: null, aiming: null });
    return task.id;
  },
  setTask: (id, patch, unset) => {
    const s = get();
    const plan = clone(s.plan);
    const t = plan.tasks.find((x) => x.id === id);
    if (!t) return;
    Object.assign(t, structuredClone(patch));
    for (const k of unset ?? []) delete t[k];
    set(edit(s, plan));
  },
  removeTask: (id) => {
    const s = get();
    const plan = clone(s.plan);
    plan.tasks = plan.tasks.filter((x) => x.id !== id);
    set({ ...edit(s, plan), task: s.task === id ? null : s.task, taskDraft: s.taskDraft?.task === id ? null : s.taskDraft });
  },
  selectTask: (task) => set({ task, taskDraft: null }),
  drawTask: (id) => {
    if (!get().plan.tasks.some((t) => t.id === id)) return;
    set({ task: id, taskDraft: { task: id, points: [] }, draft: null, aiming: null });
  },
  addCode: (name) => {
    const s = get();
    const plan = clone(s.plan);
    const id = newId('c');
    plan.codes = [...(plan.codes ?? []), { id, name: name ?? `Code ${(plan.codes?.length ?? 0) + 1}`, at: Math.round(momentOf(s).time) }];
    set(edit(s, plan));
    return id;
  },
  setCode: (id, patch) => {
    const s = get();
    const plan = clone(s.plan);
    const c = plan.codes.find((x) => x.id === id);
    if (!c) return;
    Object.assign(c, patch);
    if (patch.at === undefined && 'at' in patch) delete c.at;
    set(edit(s, plan));
  },
  removeCode: (id) => {
    const s = get();
    const plan = clone(s.plan);
    plan.codes = plan.codes.filter((x) => x.id !== id);
    set(edit(s, plan));
  },
  setScrub: (t) => {
    const s = get();
    if (t === null) {
      set({ scrub: null });
      return;
    }
    const at = playbackAt(s.plan, t);
    set({ scrub: Math.max(0, Math.min(playEnd(s.plan), t)), step: at.step, playing: false, draft: null });
  },
  setTrackKey: (id, channel, v, t) => {
    const s = get();
    const plan = clone(s.plan);
    const f = plan.figures.find((x) => x.id === id);
    if (!f) return;
    const tracks = withKey(f.tracks, channel, t ?? momentOf(s).time, v);
    if (tracks) f.tracks = tracks;
    else delete f.tracks;
    set(edit(s, plan));
  },
  setArrival: (id, point, seconds) => {
    const s = get();
    const plan = clone(s.plan);
    const a = plan.arrows.find((x) => x.id === id);
    if (!a || point < 1 || point >= a.points.length) return;
    const at = Array.from({ length: a.points.length }, (_, i) => a.at?.[i] ?? null);
    at[point] = seconds !== null && Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
    if (at.some((x) => x !== null)) a.at = at;
    else delete a.at;
    set(edit(s, plan));
  },
  startAim: (aiming) => set({ aiming: aiming && get().selected ? aiming : null, draft: null }),
  aimHold: true,
  setAimHold: (aimHold) => set({ aimHold }),
  releaseAim: (id, what) => {
    const s = get();
    const m = momentOf(s);
    const pose = posesAt(s.plan, m.step, m.u).get(id);
    const plan = clone(s.plan);
    const f = plan.figures.find((x) => x.id === id);
    if (!f || !pose) return;
    // It keeps the angle it has now, from the hull: a key there, so it holds rather than swinging back.
    const now = what === 'turret' ? { yaw: pose.turret ?? 0, pitch: pose.gun ?? 0 } : what === 'view' ? pose.view : pose.sensor;
    const [ych, pch]: [TrackChannel, TrackChannel] = what === 'turret' ? ['turret', 'gun'] : what === 'view' ? ['viewYaw', 'viewPitch'] : ['sensorYaw', 'sensorPitch'];
    if (now) f.tracks = withKey(withKey(f.tracks, ych, m.time, now.yaw), pch, m.time, now.pitch);
    f.aims = withAim(f.aims, { what, t: m.time, at: null });
    set(edit(s, plan));
  },
  removeAim: (id, what, t) => {
    const s = get();
    const plan = clone(s.plan);
    const f = plan.figures.find((x) => x.id === id);
    if (!f?.aims) return;
    f.aims = f.aims.filter((a) => !(a.what === what && Math.abs(a.t - t) <= KEY_EPS));
    if (!f.aims.length) delete f.aims;
    set(edit(s, plan));
  },
  airHeight: null,
  setAirHeight: (m) => set({ airHeight: m === null || !Number.isFinite(m) ? null : Math.max(0, Math.min(20000, m)) }),
  setPointHeight: (id, i, metres) => {
    const s = get();
    const plan = clone(s.plan);
    const a = plan.arrows.find((x) => x.id === id);
    const p = a?.points[i];
    if (!a || !p || !Number.isFinite(metres)) return;
    const upm = unitsPerMetre(plan);
    const floor = groundAt(p.x, p.y + 20000 * upm, p.z, 40000 * upm) ?? 0;
    a.points[i] = { ...p, y: floor + Math.max(0, metres) * upm };
    // The figure starts its route where it stands: the first point's height is its own there.
    if (i === 0 && a.figure) {
      const f = plan.figures.find((x) => x.id === a.figure);
      if (f?.keys[a.step]) f.keys[a.step] = { ...f.keys[a.step], y: a.points[0].y };
    }
    set(edit(s, plan));
  },
  placeClass: null,
  squadPick: null,
  setPlaceClass: (placeClass) => set({ placeClass }),
  setSquadPick: (squadPick) => set({ squadPick, tool: squadPick ? 'place' : get().tool, draft: null }),
  addTeam: (name) => {
    const s = get();
    const plan = clone(s.plan);
    const id = newId('t');
    plan.teams.push({ id, name: name || `Team ${sidesOf(plan).length + 1}`, color: nextSideColour(plan) });
    set({ ...edit(s, plan), team: id });
    return id;
  },
  addSquad: (parent, name) => {
    const s = get();
    const plan = clone(s.plan);
    const top = plan.teams.find((t) => t.id === sideOf(plan, parent));
    if (!top) return '';
    const id = newId('t');
    // Squads go after their team's others, so the list reads team by team.
    const after = Math.max(plan.teams.indexOf(top), ...squadsOf(plan, top.id).map((t) => plan.teams.indexOf(t)));
    plan.teams.splice(after + 1, 0, { id, name: name || nextSquadName(plan, top.id), color: squadShade(top.color, squadsOf(plan, top.id).length), parent: top.id });
    set({ ...edit(s, plan), team: id });
    return id;
  },
  renameTeam: (id, name) => {
    const s = get();
    const plan = clone(s.plan);
    const t = plan.teams.find((x) => x.id === id);
    if (!t || !name.trim() || t.name === name.trim()) return;
    t.name = name.trim();
    set(edit(s, plan));
  },
  setTeamColour: (id, color) => {
    const s = get();
    const plan = clone(s.plan);
    const t = plan.teams.find((x) => x.id === id);
    if (!t) return;
    t.color = color;
    // A side's squads keep to shades of it.
    if (!t.parent) squadsOf(plan, id).forEach((q, i) => (q.color = squadShade(color, i)));
    set(edit(s, plan));
  },
  removeTeam: (id) => {
    const s = get();
    const t = s.plan.teams.find((x) => x.id === id);
    if (!t) return;
    if (!t.parent && (sidesOf(s.plan).length <= 1 || teamUse(s.plan, id) > 0)) return;
    const plan = clone(s.plan);
    const to = t.parent ?? '';
    const gone = new Set([id, ...squadsOf(plan, id).map((q) => q.id)]);
    plan.teams = plan.teams.filter((x) => !gone.has(x.id));
    // A squad's units, routes, areas and tasks go back to its team.
    if (to) for (const coll of [plan.figures, plan.arrows, plan.areas, plan.tasks ?? []] as { team: string }[][]) for (const e of coll) if (e.team === id) e.team = to;
    set({ ...edit(s, plan), team: gone.has(s.team) ? (to || plan.teams[0].id) : s.team });
  },
  setSelectionTeam: (team) => {
    const s = get();
    if (!s.plan.teams.some((t) => t.id === team)) return;
    const ids = new Set(s.selection.map((r) => r.split('#')[0]));
    const plan = clone(s.plan);
    const figs = new Set(plan.figures.filter((f) => ids.has(f.id) && editable(plan, f)).map((f) => f.id));
    if (!figs.size) return;
    for (const f of plan.figures) if (figs.has(f.id)) f.team = team;
    // Their routes, throws and attacks are drawn in their new colour.
    for (const a of plan.arrows) if (a.figure && figs.has(a.figure)) a.team = team;
    set(edit(s, plan));
  },
  throwSpec: { projectile: projectilesFor(startPlan.game)[0].id, strength: projectilesFor(startPlan.game)[0].strengths[0].id, move: 'stand' },
  setThrowSpec: (p) => {
    const next = { ...get().throwSpec, ...p };
    const proj = projectileById(next.projectile);
    // A strength the projectile does not have becomes its first.
    if (proj && !proj.strengths.some((x) => x.id === next.strength)) next.strength = proj.strengths[0].id;
    set({ throwSpec: next });
  },
  drawStyle: { kind: 'stroke', color: [1, 0.85, 0.25], width: PEN_DEFAULT, always: false },
  stroke: null,
  noteStyle: { color: [1, 1, 1], size: 13, show: 'step', duration: 5 },
  setDrawStyle: (p) => set({ drawStyle: { ...get().drawStyle, ...p, ...(p.width !== undefined ? { width: penWidth(p.width) } : {}) }, tool: 'draw', draft: null }),
  setNoteStyle: (p) => set({ noteStyle: { ...get().noteStyle, ...p } }),
  beginStroke: (at) => {
    const s = get();
    if (s.tool !== 'draw' || s.drawStyle.kind === 'circle' || !canDraw(s)) return;
    set({ stroke: [at], scrub: null });
  },
  extendStroke: (at) => {
    const s = get();
    if (!s.stroke) return;
    const last = s.stroke[s.stroke.length - 1];
    // A point every so often along the way, not one per pointer event (a thin pen no more often than every 10 cm).
    if (Math.hypot(at.x - last.x, at.z - last.z) < Math.max(drawWidth(s) * 0.5, 0.1 * unitsPerMetre(s.plan))) return;
    set({ stroke: [...s.stroke, at] });
  },
  endStroke: () => {
    const s = get();
    const pts = s.stroke;
    if (!pts) return;
    const plan = clone(s.plan);
    const st = s.drawStyle;
    plan.drawings.push({ id: newId('d'), step: s.step, kind: st.kind === 'highlight' ? 'highlight' : 'stroke', points: pts, color: st.color, width: drawWidth(s), ...(st.always ? { always: true } : {}), ...onLayer(s) });
    set({ ...edit(s, plan), stroke: null });
  },
  setNote: (id, patch) => {
    const s = get();
    const plan = clone(s.plan);
    const n = plan.notes.find((x) => x.id === id);
    if (!n) return;
    Object.assign(n, patch);
    if (n.show !== 'timed') {
      delete n.start;
      delete n.duration;
    } else {
      n.start = Math.max(0, n.start ?? momentOf(s).time);
      n.duration = Math.max(0.1, n.duration ?? s.noteStyle.duration);
    }
    if (n.show === 'step') delete n.show;
    set(edit(s, plan));
  },
  setDrawing: (id, patch) => {
    const s = get();
    const plan = clone(s.plan);
    const d = plan.drawings.find((x) => x.id === id);
    if (!d) return;
    Object.assign(d, patch);
    // A width of 0 (or less) is the thinnest line.
    if (patch.width !== undefined) d.width = penWidth(patch.width / unitsPerMetre(plan)) * unitsPerMetre(plan);
    if (!d.always) delete d.always;
    set(edit(s, plan));
  },
  arrowStyle: 'move',
  yaw: 0,
  step: 0,
  selected: null,
  selection: [],
  gizmo: 'move',
  snapGround: true,
  grid: 0,
  angleStep: 15,
  dragBase: null,
  draft: null,
  formation: 'keep',
  spacing: 0,
  routeView: ALL_ROUTES,
  routing: null,
  routeShort: 0,
  measure: null,
  moving: false,
  playing: false,
  playTime: 0,
  past: [],
  future: [],

  setGame: (game) => {
    const s = get();
    const preset = gamePreset(game);
    const plan = clone(s.plan);
    plan.game = preset.id;
    // Keep the figures; the sides follow the game where the plan is still empty of them.
    if (!plan.figures.length && !plan.arrows.length) plan.teams = preset.teams;
    const proj = projectilesFor(preset.id)[0];
    set({ ...edit(s, plan), team: plan.teams[0].id, kind: preset.palette[0].items[0] ?? 'soldier', throwSpec: { projectile: proj.id, strength: proj.strengths[0].id, move: 'stand' } });
  },
  setTool: (tool) => {
    // A route half drawn is kept, not lost, when the tool changes.
    if (get().draft) get().finish();
    set({ tool, draft: null, moving: false, measure: tool === 'measure' ? get().measure : null });
  },
  setKind: (kind) => set({ kind, tool: 'place', draft: null, placeClass: null, squadPick: null }),
  setTeam: (team) => set({ team }),
  setArrowStyle: (arrowStyle) => set({ arrowStyle, tool: 'waypoints', draft: null }),
  setStep: (step) => set({ step: Math.max(0, Math.min(get().plan.steps.length - 1, step)), draft: null, playing: false, scrub: null }),
  addStep: () => {
    const s = get();
    const plan = clone(s.plan);
    plan.steps.push({ name: String(plan.steps.length + 1), seconds: 4 });
    // Each figure starts the new step where its route in the last one ended.
    const last = plan.steps.length - 2;
    for (const f of plan.figures) {
      const route = plan.arrows.find((a) => a.step === last && a.figure === f.id && a.style === 'move');
      const end = route?.points[route.points.length - 1];
      const k = keyAt(f, last);
      if (end && k) {
        // The way it came in: its last leg's last stretch where it was led over the ground.
        const leg = fittingLegs(route!)?.[route!.points.length - 2];
        const prev = (leg && leg.length >= 2 ? leg[leg.length - 2] : null) ?? route!.points[route!.points.length - 2] ?? k;
        const moved = Math.hypot(end.x - prev.x, end.z - prev.z) > 1e-3;
        f.keys[last + 1] = { ...end, yaw: moved ? Math.atan2(end.x - prev.x, -(end.z - prev.z)) : k.yaw };
      }
    }
    set({ ...edit(s, plan), step: plan.steps.length - 1 });
  },
  removeStep: (step) => {
    const s = get();
    if (s.plan.steps.length <= 1) return;
    const plan = clone(s.plan);
    plan.steps.splice(step, 1);
    const shift = <T extends { step: number }>(xs: T[]) => xs.filter((x) => x.step !== step).map((x) => (x.step > step ? { ...x, step: x.step - 1 } : x));
    plan.arrows = shift(plan.arrows);
    plan.areas = shift(plan.areas);
    plan.notes = shift(plan.notes);
    plan.drawings = plan.drawings.filter((d) => d.always || d.step !== step).map((d) => (d.step > step ? { ...d, step: d.step - 1 } : d.step === step ? { ...d, step: Math.max(0, step - 1) } : d));
    for (const f of plan.figures) {
      const keys: PlanFigure['keys'] = {};
      for (const [k, v] of Object.entries(f.keys)) {
        const n = Number(k);
        if (n < step) keys[n] = v;
        else if (n > step) keys[n - 1] = v;
        else if (!f.keys[n - 1] && n > 0) keys[n - 1] = v;
        else if (n === 0) keys[0] = v;
      }
      f.keys = keys;
      if (f.from > step) f.from--;
      if (f.to !== undefined && f.to >= step) f.to = Math.max(f.from, f.to - 1);
    }
    plan.figures = plan.figures.filter((f) => Object.keys(f.keys).length);
    // Tasks on the step's routes go with them; later steps' move up.
    plan.tasks = (plan.tasks ?? [])
      .filter((t) => t.on?.step !== step)
      .map((t) => ({ ...t, step: t.step > step ? t.step - 1 : t.step === step ? Math.max(0, step - 1) : t.step, ...(t.on && t.on.step > step ? { on: { ...t.on, step: t.on.step - 1 } } : {}) }));
    set({ ...edit(s, plan), step: Math.min(s.step, plan.steps.length - 1) });
  },
  setStepSeconds: (step, seconds) => {
    const s = get();
    const plan = clone(s.plan);
    if (!plan.steps[step]) return;
    plan.steps[step].seconds = Math.max(0.5, Math.min(120, seconds));
    set(edit(s, plan));
  },
  setFigureScale: (k) => {
    const s = get();
    const plan = clone(s.plan);
    plan.figureScale = Math.max(0.1, Math.min(200, k));
    set({ plan, ...logged(s, s.plan, plan) });
  },
  setTitle: (title) => {
    const s = get();
    const plan = { ...s.plan, title };
    set({ plan, ...logged(s, s.plan, plan) });
  },

  click: (at, ref, additive) => {
    // "Fastest way" asks where to go (or where from): its clicks are its own while it asks.
    const move = useMoveMap.getState();
    if (move.picking) {
      move.click({ x: at.x, y: at.y, z: at.z });
      return;
    }
    const s = get();
    // Placing and drawing start from figures only.
    const hit = s.tool === 'select' || s.tool === 'erase' ? ref : ref && s.plan.figures.some((f) => f.id === ref) ? ref : null;
    const step = s.step;
    // A task's points: each click one more; a point or a sector's target ends with the first, an orbit with its second.
    if (s.taskDraft) {
      const t = s.plan.tasks.find((x) => x.id === s.taskDraft!.task);
      if (!t) {
        set({ taskDraft: null });
        return;
      }
      const points = [...s.taskDraft.points, at];
      set({ taskDraft: { ...s.taskDraft, points } });
      const def = taskDef(t.kind);
      if (def.shape === 'point' || def.shape === 'sector' || def.shape === 'figure' || def.shape === 'none' || (t.kind === 'orbit' && points.length >= 2)) get().finish();
      return;
    }
    // Aiming: the selected figure's turret and gun, eyes or sensor at the clicked point, at the moment shown.
    if (s.aiming) {
      const f = s.plan.figures.find((x) => x.id === s.selected);
      const m = momentOf(s);
      const pose = f && posesAt(s.plan, m.step, m.u).get(f.id);
      if (f && pose) {
        const t = templateOf(f.kind);
        const eye = { x: pose.x, y: pose.y + (t ? t.max[1] * 0.8 * Math.max(0.05, s.plan.figureScale) : 1.6), z: pose.z };
        const aim = aimAt(eye, pose.yaw, at);
        const plan = clone(s.plan);
        const g = plan.figures.find((x) => x.id === f.id)!;
        const [ych, pch]: [TrackChannel, TrackChannel] = s.aiming === 'turret' ? ['turret', 'gun'] : s.aiming === 'view' ? ['viewYaw', 'viewPitch'] : ['sensorYaw', 'sensorPitch'];
        if (s.aimHold) {
          // Kept on the point from now on, however the figure moves (`aimLock.ts`).
          g.aims = withAim(g.aims, { what: s.aiming, t: m.time, at });
        } else {
          g.tracks = withKey(withKey(g.tracks, ych, m.time, aim.yaw), pch, m.time, aim.pitch);
          // An angle from the hull from now on: any point it was kept on is let go here.
          const held = (g.aims ?? []).filter((x) => x.what === s.aiming && x.t <= m.time + KEY_EPS).pop();
          if (held?.at) g.aims = withAim(g.aims, { what: s.aiming, t: m.time, at: null });
        }
        set({ ...edit(s, plan), aiming: null });
      } else set({ aiming: null });
      return;
    }
    // Drawing works on the step's start: a moment shown from the time slider gives way to it.
    if (s.scrub !== null && s.tool !== 'select' && s.tool !== 'measure') set({ scrub: null });
    // Nothing new goes on a locked layer.
    if ((s.tool === 'place' || s.tool === 'waypoints' || s.tool === 'throw' || s.tool === 'area' || s.tool === 'note' || s.tool === 'draw') && !canDraw(s)) return;
    switch (s.tool) {
      case 'select': {
        if (s.moving && s.selected) {
          const plan = clone(s.plan);
          const f = plan.figures.find((x) => x.id === s.selected);
          if (f) {
            const k = keyAt(f, step);
            const yaw = k ? (Math.hypot(at.x - k.x, at.z - k.z) > 0.01 ? Math.atan2(at.x - k.x, -(at.z - k.z)) : k.yaw) : 0;
            // Moving in a later step than the figure's first is a new place for this step on.
            f.keys[step] = { ...at, yaw: k && step > f.from ? yaw : (k?.yaw ?? yaw) };
          }
          set({ ...edit(s, plan), moving: false });
          return;
        }
        get().selectRefs(hit ? [hit] : [], !!additive);
        return;
      }
      case 'place': {
        // A whole squad: a new squad of the team placed with, its members by class round the click.
        if (s.squadPick) {
          const placed = placeSquad(s, at, step);
          if (placed) set({ ...edit(s, placed.plan), team: placed.team, selected: placed.ids[0] ?? null, selection: placed.ids, squadPick: null });
          return;
        }
        if (!CATALOG[s.kind]) return;
        const plan = clone(s.plan);
        const id = newId('f');
        const n = plan.figures.filter((f) => f.kind === s.kind && f.team === s.team).length + 1;
        const name = s.placeClass ? className(s.placeClass) : figureLabel(s.kind);
        plan.figures.push({ id, kind: s.kind, team: s.team, label: `${name} ${n}`, keys: { [step]: { ...airLift(s, s.kind, at), yaw: s.yaw } }, from: step, ...onLayer(s) });
        set({ ...edit(s, plan), selected: id, selection: [id] });
        return;
      }
      case 'waypoints':
      case 'throw': {
        if (!s.draft) {
          const kind = s.tool === 'throw' ? 'throw' : 'arrow';
          const style = s.tool === 'throw' ? 'throw' : s.arrowStyle;
          // Several figures selected and the click on one of them, or off every figure: one route for the group.
          const group = s.tool === 'waypoints' && style === 'move' ? movableSelection(s.plan, step, s.selection) : [];
          if (group.length > 1 && (!hit || group.includes(hit))) {
            const keys = group.map((id) => keyAt(s.plan.figures.find((f) => f.id === id)!, step)!);
            const c = keys.reduce((a, k) => ({ x: a.x + k.x / keys.length, y: a.y + k.y / keys.length, z: a.z + k.z / keys.length }), { x: 0, y: 0, z: 0 });
            const lead = s.plan.figures.find((f) => f.id === group[0])!;
            set({ draft: { kind, style, points: [c], team: lead.team, figure: group[0], group } });
            return;
          }
          // Begun on a figure: the arrow starts at it and becomes its route (or its throw).
          const f = hit ? s.plan.figures.find((x) => x.id === hit) : null;
          const k = f ? keyAt(f, step) : null;
          const start = k ? { x: k.x, y: k.y, z: k.z } : at;
          set({ draft: { kind, style, points: [start], team: f?.team ?? s.team, figure: f?.id } });
          return;
        }
        // A double click to finish delivers two clicks on the same spot first:
        // a point where the last one is adds nothing (and would leave a
        // zero-length last segment with no direction for the head).
        const last = s.draft.points[s.draft.points.length - 1];
        if (Math.hypot(at.x - last.x, at.y - last.y, at.z - last.z) < 1e-3) return;
        // An aircraft's or helicopter's waypoint is in the air, its height over the ground there.
        const flier = s.tool === 'waypoints' && s.draft.figure ? s.plan.figures.find((x) => x.id === s.draft!.figure) : undefined;
        const draft = { ...s.draft, points: [...s.draft.points, flier ? airLift(s, flier.kind, at) : at] };
        // A throw needs just its two ends.
        if (s.tool === 'throw') {
          set({ draft });
          get().finish();
          return;
        }
        set({ draft });
        return;
      }
      case 'area': {
        if (!s.draft) {
          set({ draft: { kind: 'area', points: [at], team: s.team } });
          return;
        }
        set({ draft: { ...s.draft, points: [s.draft.points[0], at] } });
        get().finish();
        return;
      }
      case 'note': {
        const text = typeof window !== 'undefined' && typeof window.prompt === 'function' ? window.prompt('Note') : '';
        if (!text) return;
        const plan = clone(s.plan);
        const ns = s.noteStyle;
        const white = ns.color.every((c) => c >= 0.999);
        plan.notes.push({
          id: newId('n'),
          step,
          at,
          text,
          ...(white ? {} : { color: ns.color }),
          ...(ns.size !== 13 ? { size: ns.size } : {}),
          ...(ns.show !== 'step' ? { show: ns.show } : {}),
          ...(ns.show === 'timed' ? { start: momentOf(s).time, duration: ns.duration } : {}),
          ...onLayer(s),
        });
        set(edit(s, plan));
        return;
      }
      case 'erase': {
        const f = hit ? s.plan.figures.find((x) => x.id === hit) : undefined;
        const id = (f && !editable(s.plan, f) ? null : hit) ?? nearestThing(s.plan, step, at);
        if (id) get().remove(id);
        return;
      }
      case 'measure': {
        const m = s.measure;
        if (!m || m.done) {
          set({ measure: { points: [at], done: false } });
          return;
        }
        const last = m.points[m.points.length - 1];
        if (Math.hypot(at.x - last.x, at.y - last.y, at.z - last.z) < 1e-3) return;
        set({ measure: { points: [...m.points, at], done: false } });
        return;
      }
      case 'draw': {
        // Freehand strokes come from a drag (`beginStroke`); a click draws a circle: the middle, then the edge.
        if (s.drawStyle.kind !== 'circle') return;
        if (!s.draft) {
          set({ draft: { kind: 'circle', points: [at], team: s.team } });
          return;
        }
        set({ draft: { ...s.draft, points: [s.draft.points[0], at] } });
        get().finish();
        return;
      }
    }
  },

  finish: () => {
    const s = get();
    if (s.taskDraft) {
      const d = s.taskDraft;
      set({ taskDraft: null });
      if (d.points.length) get().setTask(d.task, { points: d.points });
      return;
    }
    if (s.tool === 'measure' && s.measure && !s.measure.done) {
      set({ measure: s.measure.points.length >= 2 ? { ...s.measure, done: true } : null });
      return;
    }
    const d = s.draft;
    if (!d) return;
    if (s.routing) return;
    const plan = clone(s.plan);
    if (d.group && d.points.length >= 2) {
      // Each figure of the group its own route: from where it stands to its
      // place in the shape at each clicked point (`formation.ts`), replacing
      // its route in this step; all of them one move, one undo step.
      const members = d.group.map((fid) => ({ f: plan.figures.find((x) => x.id === fid), fid })).filter((m) => m.f && keyAt(m.f, s.step));
      const starts = members.map((m) => {
        const k = keyAt(m.f!, s.step)!;
        return { x: k.x, y: k.y, z: k.z };
      });
      const each = formationPoints(s.formation, starts, d.points, groupSpacing(s, d.group));
      const group = newId('g');
      const made: PlanArrow[] = [];
      members.forEach((m, i) => {
        plan.arrows = plan.arrows.filter((a) => !(a.step === s.step && a.figure === m.fid && a.style === 'move' && layerOf(a) === s.activeLayer));
        made.push({ id: newId('r'), step: s.step, team: m.f!.team, style: 'move', points: each[i], figure: m.fid, group, formation: s.formation, ...onLayer(s) });
      });
      plan.arrows.push(...made);
      commitRouted(s, plan, made);
      return;
    }
    if (d.kind === 'circle' && d.points.length >= 2) {
      const st = s.drawStyle;
      plan.drawings.push({ id: newId('d'), step: s.step, kind: 'circle', points: d.points.slice(0, 2), color: st.color, width: drawWidth(s), ...(st.always ? { always: true } : {}), ...onLayer(s) });
    } else if (d.kind === 'area' && d.points.length >= 2) {
      const [c, e] = d.points;
      const radius = Math.max(0.5, Math.hypot(e.x - c.x, e.z - c.z));
      if (s.contactNext) {
        // Expected contact the team put on the map: for its own side under fog of war, labelled as a maybe.
        const note = newId('n');
        const vis = (s.full ?? s.plan).fog?.on && s.view.side ? { vis: [s.view.side] } : {};
        const threat = s.contactNext.threat ?? '';
        plan.areas.push({ id: newId('a'), step: s.step, team: s.view.side ?? d.team, centre: c, radius, label: `? ${threat}`, ...onLayer(s), ...vis, expected: { ...s.contactNext, note } });
        plan.notes.push({ id: note, step: s.step, at: c, text: `? ${threat}`, show: 'always', color: [1, 0.72, 0.2], ...onLayer(s), ...vis });
        set({ contactNext: null });
      } else plan.areas.push({ id: newId('a'), step: s.step, team: d.team, centre: c, radius, label: '', ...onLayer(s) });
    } else if (d.kind !== 'area' && d.kind !== 'circle' && d.points.length >= 2) {
      const id = newId('r');
      const arrow = { id, step: s.step, team: d.team, style: d.style ?? 'move', points: d.points, ...(d.figure ? { figure: d.figure } : {}), ...onLayer(s) } as Plan['arrows'][number];
      if (d.kind === 'throw') {
        // No further than the game's physics carry it: a landing past the reach comes in to its edge.
        const ts = s.throwSpec;
        const spec = parseThrow(throwKey(ts.projectile, ts.strength, ts.move));
        if (spec) {
          const upm = unitsPerMetre(plan);
          const m = (p: Vec3) => ({ x: p.x / upm, y: p.y / upm, z: p.z / upm });
          const r = solveThrow(spec, m(d.points[0]), m(d.points[d.points.length - 1]));
          if (!r.reachable) {
            const l = { x: r.landing.x * upm, y: d.points[d.points.length - 1].y, z: r.landing.z * upm };
            arrow.points = [d.points[0], l];
          }
          arrow.weapon = throwKey(ts.projectile, ts.strength, ts.move);
        }
        // The utility lands at the end and stays from this step on.
        const kind = CATALOG[s.kind]?.domain === 'marker' ? s.kind : 'cs2-smoke';
        const lands = newId('f');
        const end = arrow.points[arrow.points.length - 1];
        plan.figures.push({ id: lands, kind, team: d.team, label: figureLabel(kind), keys: { [s.step]: { ...end, yaw: 0 } }, from: s.step, ...onLayer(s) });
        arrow.lands = lands;
      }
      // A figure's new route replaces its old one in this step on this layer (another layer's is an alternative).
      if (arrow.figure && arrow.style === 'move') plan.arrows = plan.arrows.filter((a) => !(a.step === s.step && a.figure === arrow.figure && a.style === 'move' && layerOf(a) === s.activeLayer));
      plan.arrows.push(arrow);
      commitRouted(s, plan, [arrow]);
      return;
    } else {
      set({ draft: null });
      return;
    }
    set({ ...edit(s, plan), draft: null });
  },
  undoPoint: () => {
    const s = get();
    if (s.taskDraft) {
      set({ taskDraft: s.taskDraft.points.length ? { ...s.taskDraft, points: s.taskDraft.points.slice(0, -1) } : null });
      return;
    }
    if (s.tool === 'measure' && s.measure && !s.measure.done) {
      set({ measure: s.measure.points.length > 1 ? { ...s.measure, points: s.measure.points.slice(0, -1) } : null });
      return;
    }
    if (!s.draft) return;
    set({ draft: s.draft.points.length > 1 ? { ...s.draft, points: s.draft.points.slice(0, -1) } : null });
  },
  setFormation: (formation) => set({ formation }),
  setSpacing: (spacing) => set({ spacing: Math.max(0, Math.min(500, spacing)) }),
  setRouteView: (patch) => set({ routeView: { ...get().routeView, ...patch } }),
  setBoardLook: (patch) => {
    const s = get();
    const plan = clone(s.plan);
    if (patch === null) delete plan.arrowLook;
    else plan.arrowLook = { ...plan.arrowLook, ...patch };
    set(edit(s, plan));
  },
  setArrowLook: (id, patch) => {
    const s = get();
    const plan = clone(s.plan);
    const a = plan.arrows.find((x) => x.id === id);
    if (!a) return;
    if (patch === null) delete a.look;
    else a.look = { ...a.look, ...patch };
    set(edit(s, plan));
  },
  setStraight: (id, on) => {
    const s = get();
    const plan = clone(s.plan);
    const a = plan.arrows.find((x) => x.id === id);
    if (!a || !!a.straight === on) return;
    if (on) {
      a.straight = true;
      delete a.legs;
      set(edit(s, plan));
      return;
    }
    delete a.straight;
    commitRouted(s, plan, [a], false);
  },
  reroute: (id) => {
    const s = get();
    const plan = clone(s.plan);
    const a = plan.arrows.find((x) => x.id === id);
    if (!a) return;
    delete a.legs;
    commitRouted(s, plan, [a], false);
  },
  cancel: () => {
    if (useMoveMap.getState().picking) useMoveMap.getState().setPicking(false);
    set({ draft: null, moving: false, measure: null, taskDraft: null, ...(get().routing ? { routing: null } : {}) });
  },
  removeSelection: () => {
    const s = get();
    if (!s.selection.length) return;
    const start = s.plan;
    // Whole things first; a point of an arrow removed with it is gone already.
    const whole = s.selection.filter((r) => !r.includes('#'));
    const points = s.selection.filter((r) => r.includes('#')).sort((a, b) => Number(b.split('#')[1]) - Number(a.split('#')[1]));
    for (const r of [...whole, ...points]) get().remove(r);
    // One undo step for the lot.
    const after = get();
    if (after.plan !== start) set({ past: [...s.past.slice(-99), start], future: [], selection: [], selected: null });
  },
  selectAll: () => {
    const s = get();
    const p = s.plan;
    const ok = (e: { layer?: string }) => editable(p, e);
    const refs = [
      ...p.figures.filter((f) => onBoard(f, s.step) && ok(f)).map((f) => f.id),
      ...p.arrows.filter((a) => a.step === s.step && ok(a)).map((a) => a.id),
      ...p.areas.filter((a) => a.step === s.step && ok(a)).map((a) => a.id),
      ...p.notes.filter((n) => n.step === s.step && ok(n)).map((n) => n.id),
      ...(p.drawings ?? []).filter((x) => (x.always || x.step === s.step) && ok(x)).map((x) => x.id),
    ];
    set({ selection: refs, selected: refs[refs.length - 1] ?? null, tool: 'select', draft: null });
  },
  rotateSelected: (by) => {
    const s = get();
    if (!s.selected) {
      set({ yaw: s.yaw + by });
      return;
    }
    const plan = clone(s.plan);
    const f = plan.figures.find((x) => x.id === s.selected);
    if (!f) return;
    const k = keyAt(f, s.step);
    if (!k) return;
    f.keys[s.step] = { ...k, yaw: k.yaw + by };
    set(edit(s, plan));
  },
  setLabel: (id, label) => {
    const s = get();
    const plan = clone(s.plan);
    const f = plan.figures.find((x) => x.id === id);
    if (f) f.label = label;
    set(edit(s, plan));
  },
  remove: (id) => {
    const s = get();
    const plan = clone(s.plan);
    if (id.includes('#')) {
      // A waypoint: out of its arrow, which keeps at least its two ends.
      const [aid, idx] = id.split('#');
      const a = plan.arrows.find((x) => x.id === aid);
      const i = Number(idx);
      if (!a || a.points.length <= 2) return;
      a.points.splice(i, 1);
      a.modes?.splice(Math.min(i, a.modes.length - 1), 1);
      a.pauses?.splice(i, 1);
      const selection = s.selection.filter((r) => !r.startsWith(`${aid}#`));
      set({ ...edit(s, plan), selection, selected: selection[selection.length - 1] ?? null });
      return;
    }
    const f = plan.figures.find((x) => x.id === id);
    if (f && s.step > f.from) {
      // Gone from this step on, kept before it.
      f.to = s.step - 1;
    } else {
      plan.figures = plan.figures.filter((x) => x.id !== id);
      plan.arrows = plan.arrows.filter((a) => a.figure !== id && a.lands !== id);
      // Its tasks lose it; one left with nobody to do it goes too.
      plan.tasks = (plan.tasks ?? [])
        .map((t) => (t.figures.includes(id) ? { ...t, figures: t.figures.filter((x) => x !== id) } : t))
        .filter((t) => t.figures.length || !taskDef(t.kind).for);
      for (const t of plan.tasks) if (t.target === id) delete t.target;
    }
    plan.arrows = plan.arrows.filter((a) => a.id !== id);
    // An expected contact area takes its label with it.
    const label = plan.areas.find((a) => a.id === id)?.expected?.note;
    plan.areas = plan.areas.filter((a) => a.id !== id);
    plan.notes = plan.notes.filter((n) => n.id !== id && n.id !== label);
    plan.drawings = plan.drawings.filter((d) => d.id !== id);
    const selection = s.selection.filter((r) => r !== id && !r.startsWith(`${id}#`));
    set({ ...edit(s, plan), selection, selected: selection[selection.length - 1] ?? null });
  },
  select: (selected) => set({ selected, selection: selected ? [selected] : [], moving: false }),
  selectRefs: (refs, additive) => {
    const s = get();
    let selection = refs;
    if (additive) {
      selection = [...s.selection];
      for (const r of refs) {
        const i = selection.indexOf(r);
        if (i >= 0 && refs.length === 1) selection.splice(i, 1);
        else if (i < 0) selection.push(r);
      }
    }
    set({ selection, selected: selection[selection.length - 1] ?? null, moving: false });
  },
  setGizmo: (gizmo) => set({ gizmo, tool: 'select', draft: null }),
  setSnapGround: (snapGround) => set({ snapGround }),
  setGrid: (grid, angleStep) => set({ grid: Math.max(0, grid), angleStep: Math.max(0.1, angleStep) }),
  beginDrag: () => set({ dragBase: get().plan }),
  dragPreview: (t) => {
    const s = get();
    if (!s.dragBase) return;
    set({ plan: applyTransform(s.dragBase, s.step, s.selection, t) });
  },
  endDrag: () => {
    const s = get();
    if (!s.dragBase) return;
    if (s.dragBase !== s.plan) set({ past: [...s.past.slice(-99), s.dragBase], future: [], ...logged(s, s.dragBase, s.plan) });
    set({ dragBase: null });
  },
  cancelDrag: () => {
    const s = get();
    if (s.dragBase) set({ plan: s.dragBase, dragBase: null });
  },
  transformSelection: (t) => {
    const s = get();
    if (!s.selection.length) return;
    set(edit(s, applyTransform(s.plan, s.step, s.selection, t)));
  },
  setFigureAngles: (id, a) => {
    const s = get();
    const plan = clone(s.plan);
    const f = plan.figures.find((x) => x.id === id);
    const k = f && keyAt(f, s.step);
    if (!f || !k) return;
    const nk = { ...k, ...a };
    if (!nk.pitch) delete nk.pitch;
    if (!nk.roll) delete nk.roll;
    f.keys[s.step] = nk;
    set(edit(s, plan));
  },
  setAreaRadius: (id, r) => {
    const s = get();
    const plan = clone(s.plan);
    const a = plan.areas.find((x) => x.id === id);
    if (!a || !(r > 0)) return;
    a.radius = r;
    set(edit(s, plan));
  },
  setSegmentMode: (id, segment, mode) => {
    const s = get();
    const plan = clone(s.plan);
    const a = plan.arrows.find((x) => x.id === id);
    if (!a) return;
    if (segment === 'all') {
      a.mode = mode;
      delete a.modes;
    } else {
      const f = plan.figures.find((x) => x.id === a.figure);
      const now = f ? routeModes(a, f) : Array.from({ length: a.points.length - 1 }, () => mode);
      a.modes = now.map((m, i) => (i === segment ? mode : m));
    }
    set(edit(s, plan));
  },
  setPause: (id, point, seconds) => {
    const s = get();
    const plan = clone(s.plan);
    const a = plan.arrows.find((x) => x.id === id);
    if (!a) return;
    const p = Array.from({ length: a.points.length }, (_, i) => a.pauses?.[i] ?? 0);
    p[point] = Math.max(0, Math.min(600, seconds || 0));
    a.pauses = p;
    set(edit(s, plan));
  },
  setProfile: (id, profile) => {
    const s = get();
    const plan = clone(s.plan);
    const f = plan.figures.find((x) => x.id === id);
    if (!f) return;
    if (profile) f.profile = profile;
    else delete f.profile;
    set(edit(s, plan));
  },
  setSpeedOverride: (id, mode, v) => {
    const s = get();
    const plan = clone(s.plan);
    const f = plan.figures.find((x) => x.id === id);
    if (!f) return;
    const sp = { ...(f.speeds ?? {}) };
    if (v && v > 0) sp[mode] = v;
    else delete sp[mode];
    if (Object.keys(sp).length) f.speeds = sp;
    else delete f.speeds;
    set(edit(s, plan));
  },
  setUnitsPerMetre: (k) => {
    const s = get();
    const plan = clone(s.plan);
    if (k && k > 0) plan.unitsPerMetre = k;
    else delete plan.unitsPerMetre;
    set(edit(s, plan));
  },
  setRealTime: (on) => {
    const s = get();
    const plan = clone(s.plan);
    if (on) delete plan.realTime;
    else plan.realTime = false;
    set(edit(s, plan));
  },
  startMove: () => set({ moving: !!get().selected, tool: 'select' }),
  undo: () => {
    const s = get();
    const prev = s.past[s.past.length - 1];
    if (!prev) return;
    quietly(() => set({ plan: prev, past: s.past.slice(0, -1), future: [s.plan, ...s.future], draft: null, dragBase: null, step: Math.min(s.step, prev.steps.length - 1), ...logged(s, s.plan, prev) }));
  },
  redo: () => {
    const s = get();
    const next = s.future[0];
    if (!next) return;
    quietly(() => set({ plan: next, past: [...s.past, s.plan], future: s.future.slice(1), draft: null, step: Math.min(s.step, next.steps.length - 1), ...logged(s, s.plan, next) }));
  },
  play: (on) => {
    const s = get();
    if (on) {
      // From the moment on the time slider, else from the start of the shown step.
      const before = s.scrub ?? stepStart(s.plan, s.step);
      set({ playing: true, playTime: before, draft: null, scrub: null });
    } else set({ playing: false });
  },
  setPlayTime: (t) => {
    const s = get();
    const at = playbackAt(s.plan, t);
    const end = playEnd(s.plan);
    set({ playTime: Math.min(t, end), step: at.step, playing: s.playing && t < end });
  },
  load: (text, level) => {
    const s = get();
    const plan = readPlan(text);
    if (!plan.level) plan.level = level;
    set({ ...replaceWhole(s, plan), step: 0, selected: null, selection: [], draft: null, team: plan.teams[0].id, activeLayer: BASE_LAYER });
  },
  replacePlan: (plan) => {
    const s = get();
    const proj = projectilesFor(plan.game)[0];
    set({ ...replaceWhole(s, plan), step: 0, selected: null, selection: [], draft: null, scrub: null, team: plan.teams[0].id, activeLayer: BASE_LAYER, throwSpec: { projectile: proj.id, strength: proj.strengths[0].id, move: 'stand' } });
  },
  clear: () => {
    const s = get();
    const preset = gamePreset(s.plan.game);
    set({ ...edit(s, emptyPlan(preset.id, preset.teams, s.plan.level)), step: 0, selected: null, selection: [], draft: null, activeLayer: BASE_LAYER });
  },

  addLayer: (name) => {
    const s = get();
    const plan = clone(s.plan);
    const id = newId('l');
    plan.layers.push({ id, name: name || `Layer ${plan.layers.length + 1}`, visible: true, locked: false });
    set({ ...edit(s, plan), activeLayer: id });
    return id;
  },
  renameLayer: (id, name) => {
    const s = get();
    const plan = clone(s.plan);
    const l = plan.layers.find((x) => x.id === id);
    if (!l || !name.trim() || l.name === name.trim()) return;
    l.name = name.trim();
    set(edit(s, plan));
  },
  setLayerVisible: (id, on) => layerFlag(id, 'visible', on),
  setLayerLocked: (id, on) => layerFlag(id, 'locked', on),
  setActiveLayer: (id) => {
    const s = get();
    const l = s.plan.layers.find((x) => x.id === id);
    if (!l) return;
    set({ activeLayer: id, draft: null });
    // The layer drawn on is shown.
    if (!l.visible) get().setLayerVisible(id, true);
  },
  moveLayer: (id, by) => {
    const s = get();
    const plan = clone(s.plan);
    const i = plan.layers.findIndex((l) => l.id === id);
    const j = i + by;
    // The base layer stays at the bottom.
    if (i <= 0 || j <= 0 || j >= plan.layers.length) return;
    [plan.layers[i], plan.layers[j]] = [plan.layers[j], plan.layers[i]];
    set(edit(s, plan));
  },
  duplicateLayer: (id) => {
    const s = get();
    const plan = clone(s.plan);
    const src = plan.layers.find((l) => l.id === id);
    if (!src) return null;
    const nid = newId('l');
    plan.layers.splice(plan.layers.indexOf(src) + 1, 0, { id: nid, name: `${src.name} (2)`, visible: true, locked: false });
    const on = (e: { layer?: string }) => layerOf(e) === id;
    // Figures on the layer are copied; routes of figures on other layers stay theirs.
    const figureIds = new Map<string, string>();
    for (const f of plan.figures.filter(on)) {
      const nf = { ...structuredClone(f), id: newId('f'), layer: nid };
      figureIds.set(f.id, nf.id);
      plan.figures.push(nf);
    }
    for (const a of plan.arrows.filter(on)) {
      plan.arrows.push({ ...structuredClone(a), id: newId('r'), layer: nid, ...(a.figure ? { figure: figureIds.get(a.figure) ?? a.figure } : {}), ...(a.lands ? { lands: figureIds.get(a.lands) ?? a.lands } : {}) });
    }
    for (const a of plan.areas.filter(on)) plan.areas.push({ ...structuredClone(a), id: newId('a'), layer: nid });
    for (const n of plan.notes.filter(on)) plan.notes.push({ ...structuredClone(n), id: newId('n'), layer: nid });
    for (const x of plan.drawings.filter(on)) plan.drawings.push({ ...structuredClone(x), id: newId('d'), layer: nid });
    for (const x of (plan.tasks ?? []).filter(on)) plan.tasks.push({ ...structuredClone(x), id: newId('k'), layer: nid, figures: x.figures.map((f) => figureIds.get(f) ?? f), ...(x.target ? { target: figureIds.get(x.target) ?? x.target } : {}) });
    // The copy is the one worked on: the original hidden, so its routes do not play under it.
    src.visible = false;
    set({ ...edit(s, plan), activeLayer: nid, selection: [], selected: null });
    return nid;
  },
  removeLayer: (id) => {
    const s = get();
    if (id === BASE_LAYER || !s.plan.layers.some((l) => l.id === id)) return;
    const plan = clone(s.plan);
    const on = (e: { layer?: string }) => layerOf(e) === id;
    const gone = new Set(plan.figures.filter(on).map((f) => f.id));
    plan.layers = plan.layers.filter((l) => l.id !== id);
    plan.figures = plan.figures.filter((f) => !on(f));
    plan.arrows = plan.arrows.filter((a) => !on(a) && !(a.figure && gone.has(a.figure)) && !(a.lands && gone.has(a.lands)));
    plan.areas = plan.areas.filter((a) => !on(a));
    plan.notes = plan.notes.filter((n) => !on(n));
    plan.drawings = plan.drawings.filter((x) => !on(x));
    plan.tasks = (plan.tasks ?? []).filter((x) => !on(x)).map((t) => (t.figures.some((f) => gone.has(f)) ? { ...t, figures: t.figures.filter((f) => !gone.has(f)) } : t));
    set({ ...edit(s, plan), activeLayer: s.activeLayer === id ? BASE_LAYER : s.activeLayer, selection: [], selected: null });
  },
  moveSelectionToLayer: (id) => {
    const s = get();
    if (!s.plan.layers.some((l) => l.id === id) || !s.selection.length) return;
    set(edit(s, movedToLayer(s.plan, s.selection.map((r) => r.split('#')[0]), id)));
  },
  setRoutesActiveOnly: (routesActiveOnly) => set({ routesActiveOnly }),
  setAuthor: (author) => {
    saveAuthor(author);
    set({ author });
  },
  applyRemote: (batch) => {
    const s = get();
    if (!isOpBatch(batch) || s.log.some((b) => b.id === batch.id)) return;
    // Under fog: onto the whole plan, the side's part of it shown.
    const v = s.full ? viewOf(applyOps(s.full, batch.ops), s.view) : null;
    const plan = v ? v.plan : applyOps(s.plan, batch.ops);
    quietly(() => set({
      plan,
      ...(v ? { full: v.full } : {}),
      log: [...(s.log.length >= LOG_KEEP ? s.log.slice(-LOG_KEEP + 1) : s.log), batch],
      rev: s.rev + 1,
      step: Math.min(s.step, Math.max(0, plan.steps.length - 1)),
      activeLayer: plan.layers.some((l) => l.id === s.activeLayer) ? s.activeLayer : BASE_LAYER,
    }));
  },
}));

/** Spacing for a group move, plan units: the one set, else a few widths of its widest unit. */
function groupSpacing(s: PlanState, group: string[]): number {
  const upm = unitsPerMetre(s.plan);
  if (s.spacing > 0) return s.spacing * upm;
  let widest = 0;
  for (const id of group) {
    const f = s.plan.figures.find((x) => x.id === id);
    const t = f && templateOf(f.kind);
    if (t) widest = Math.max(widest, t.max[0] - t.min[0], t.max[2] - t.min[2]);
  }
  return defaultSpacing(widest || 1.5) * upm;
}

/** The spacing of the group route being drawn, plan units (what the board's preview places them by). */
export function draftSpacing(s: PlanState): number {
  return groupSpacing(s, s.draft?.group ?? []);
}

/** The spacing the Formation options show, metres: the one set, else the one a group of the selection would get. */
export function shownSpacing(s: PlanState): number {
  return s.spacing > 0 ? s.spacing : groupSpacing(s, movableSelection(s.plan, s.step, s.selection)) / unitsPerMetre(s.plan);
}

// A figure's size for the router (how wide a gap it fits through, how tall a tunnel it needs): its model's, in metres.
setFigureSize((kind) => {
  const t = templateOf(kind);
  return t ? { width: Math.min(t.max[0] - t.min[0], t.max[2] - t.min[2]), height: t.max[1] - t.min[1] } : null;
});

/** Changes made while this runs are not this viewer's own edits (undo, redo, a peer's): nothing is led over the ground for them. */
let quiet = 0;
function quietly(fn: () => void): void {
  quiet++;
  try {
    fn();
  } finally {
    quiet--;
  }
}

let routeToken = 0;

/**
 * Puts `plan` on the board with `made` (routes in it) led over the ground
 * first where they are ground routes and there is a level to lead them on;
 * at once otherwise. The board meanwhile shows them faintly, and a change
 * someone else made in the meantime is kept: what this edit changes is laid
 * over the board as it is by then (its operations, `ops.ts`). `newEdit`
 * false folds it into the last undo step (a route moved and found again).
 */
function commitRouted(s: PlanState, plan: Plan, made: PlanArrow[], newEdit = true): void {
  const base = s.plan;
  if (!wantsRouting(plan, made)) {
    usePlanStore.setState({ ...edit(s, plan), draft: null });
    return;
  }
  const token = ++routeToken;
  usePlanStore.setState({ draft: null, routing: { progress: 0, arrows: made }, routeShort: 0 });
  void routeArrows(
    plan,
    made,
    (f) => {
      const st = usePlanStore.getState();
      if (token === routeToken && st.routing && Math.abs(st.routing.progress - f) > 0.02) usePlanStore.setState({ routing: { ...st.routing, progress: f } });
    },
    () => token !== routeToken || !usePlanStore.getState().routing,
  ).then((r) => {
    if (token !== routeToken || !usePlanStore.getState().routing) return;
    const routed = clone(plan);
    if (r) for (const a of r.arrows) routed.arrows = routed.arrows.map((x) => (x.id === a.id ? a : x));
    const now = usePlanStore.getState();
    // What this edit does, on the board as it is now.
    const next = now.plan === base ? routed : applyOps(now.plan, diffPlans(base, routed));
    if (newEdit) usePlanStore.setState({ ...edit(now, next), routing: null, routeShort: r?.short ?? 0 });
    else usePlanStore.setState({ plan: next, ...logged(now, now.plan, next), routing: null, routeShort: r?.short ?? 0 });
  });
}

/**
 * A ground route moved (a waypoint dragged, one taken out, its figure moved
 * with it): found again over the ground a moment later, folded into the same
 * undo step. Only for this viewer's own edits - a peer finds its own.
 */
let rerouteTimer: ReturnType<typeof setTimeout> | null = null;
usePlanStore.subscribe((s, prev) => {
  if (s.plan === prev.plan || s.dragBase || quiet || s.routing) return;
  const before = new Map(prev.plan.arrows.map((a) => [a.id, a]));
  const moved = s.plan.arrows.filter((a) => {
    const was = before.get(a.id);
    return !!was && was !== a && routable(s.plan, a) && !legsComplete(a) && JSON.stringify(was.points) !== JSON.stringify(a.points);
  });
  if (!moved.length) return;
  if (rerouteTimer) clearTimeout(rerouteTimer);
  const ids = moved.map((a) => a.id);
  rerouteTimer = setTimeout(() => {
    rerouteTimer = null;
    const st = usePlanStore.getState();
    if (st.routing || st.dragBase) return;
    const arrows = st.plan.arrows.filter((a) => ids.includes(a.id) && !legsComplete(a));
    if (!arrows.length || !wantsRouting(st.plan, arrows)) return;
    const plan = clone(st.plan);
    commitRouted(st, plan, plan.arrows.filter((a) => ids.includes(a.id)), false);
  }, 250);
});

/**
 * The moment the board shows: while playing, the playback time (`engineTime`
 * when the engine's clock is newer than the store's); paused on the time
 * slider, that moment; else the start of the shown step.
 */
export function momentOf(s: Pick<PlanState, 'plan' | 'playing' | 'playTime' | 'scrub' | 'step'>, engineTime?: number | null): { step: number; u: number; time: number } {
  const t = s.playing ? (engineTime ?? s.playTime) : s.scrub;
  if (t !== null && t !== undefined) {
    const at = playbackAt(s.plan, t);
    return { step: at.step, u: at.u, time: Math.min(t, playEnd(s.plan)) };
  }
  return { step: s.step, u: 0, time: stepStart(s.plan, s.step) };
}

/** Seconds past the plan's end the board plays on: a debrief's round that ran longer than its plan (`debriefStore.ts`). */
let playExtent = 0;
export function setPlayExtent(seconds: number): void {
  playExtent = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
}

/** How far the board plays: the plan's end, or a debrief's round's when it is longer. */
export function playEnd(plan: Plan): number {
  return Math.max(playbackAt(plan, Infinity).total, playExtent);
}

/**
 * A plan with things moved onto a layer: figures, routes, areas, notes,
 * drawings and tasks by id. A unit takes along what it does on the layer it
 * was on - its routes, throws and attacks there, and the tasks only it has -
 * so hiding its new layer hides it with all of that; its routes on other
 * layers (alternatives) stay where they are.
 */
export function movedToLayer(p: Plan, ids: string[], id: string): Plan {
  const plan = clone(p);
  const want = new Set(ids);
  const put = (e: { layer?: string }) => {
    if (id === BASE_LAYER) delete e.layer;
    else e.layer = id;
  };
  for (const f of plan.figures) {
    if (!want.has(f.id)) continue;
    const was = layerOf(f);
    for (const a of plan.arrows) if ((a.figure === f.id || a.lands === f.id) && layerOf(a) === was) want.add(a.id);
    for (const t of plan.tasks ?? []) if (t.figures.length && t.figures.every((x) => x === f.id || want.has(x)) && layerOf(t) === was) want.add(t.id);
  }
  // The utility a moved throw lands goes with it.
  for (const a of plan.arrows) if (want.has(a.id) && a.lands) want.add(a.lands);
  for (const coll of [plan.figures, plan.arrows, plan.areas, plan.notes, plan.drawings, plan.tasks ?? []] as { id: string; layer?: string }[][]) for (const e of coll) if (want.has(e.id)) put(e);
  return plan;
}

/** Shows or hides, locks or unlocks a layer; what can no longer be changed leaves the selection. */
function layerFlag(id: string, flag: 'visible' | 'locked', on: boolean): void {
  const s = usePlanStore.getState();
  const plan = clone(s.plan);
  const l = plan.layers.find((x) => x.id === id);
  if (!l || l[flag] === on) return;
  l[flag] = on;
  const keep = s.selection.filter((r) => {
    const e = entityOf(plan, r.split('#')[0]);
    return !e || editable(plan, e);
  });
  usePlanStore.setState({ ...edit(s, plan), selection: keep, selected: keep[keep.length - 1] ?? null });
}

/** A figure, arrow, area, note or drawing by id. */
export function entityOf(plan: Plan, id: string): { id: string; layer?: string } | undefined {
  return plan.figures.find((x) => x.id === id) ?? plan.arrows.find((x) => x.id === id) ?? plan.areas.find((x) => x.id === id) ?? plan.notes.find((x) => x.id === id) ?? plan.drawings?.find((x) => x.id === id);
}

// The browser copy (`tactics/autosave.ts`): written a moment after the plan last changed, never on the frame path.
let saveTimer: ReturnType<typeof setTimeout> | null = null;
usePlanStore.subscribe((s, prev) => {
  if (s.plan === prev.plan || s.dragBase) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const st = usePlanStore.getState();
    const r = saveLocal(ownOf('tactics', st.full ?? st.plan));
    if (r !== 'off') usePlanStore.setState({ autosave: { at: r === 'ok' ? new Date().toISOString() : st.autosave.at, restored: false, full: r === 'full' } });
  }, 800);
});

// Handle for the board's smoke test (tools/smoke-tactics.mjs); dev only.
if (import.meta.env?.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__3dheat_plan = usePlanStore;

/** The selected figures that move by themselves and stand on the board in `step`: who a group route is for. */
export function movableSelection(plan: Plan, step: number, selection: string[]): string[] {
  return selection.filter((id) => {
    const f = plan.figures.find((x) => x.id === id);
    return !!f && onBoard(f, step) && !!keyAt(f, step) && CATALOG[f.kind]?.domain !== 'marker' && CATALOG[f.kind]?.domain !== 'missile';
  });
}

/** The arrow, area or note nearest a point, for the eraser. */
function nearestThing(plan: Plan, step: number, at: Vec3): string | null {
  let best: string | null = null;
  let bestD = Infinity;
  const consider = (id: string, p: Vec3, reach: number) => {
    const d = Math.hypot(p.x - at.x, p.z - at.z);
    if (d < reach && d < bestD) {
      bestD = d;
      best = id;
    }
  };
  const w = gamePreset(plan.game).arrowWidth;
  const ok = (e: { layer?: string }) => editable(plan, e);
  for (const a of plan.arrows) if (a.step === step && ok(a)) for (const p of a.points) consider(a.id, p, w * 4);
  for (const a of plan.areas) if (a.step === step && ok(a)) consider(a.id, a.centre, a.radius);
  for (const n of plan.notes) if (n.step === step && ok(n)) consider(n.id, n.at, w * 4);
  for (const d of plan.drawings ?? []) if ((d.always || d.step === step) && ok(d)) for (const p of d.points) consider(d.id, p, Math.max(w * 2, d.width * 3));
  return best;
}

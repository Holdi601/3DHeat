import { planesAt } from '../../data/squadrons';
import { matchOfRow } from '../../data/matchRows';
import { useEffect, useRef } from 'react';
import { followWheel } from './followWheel';
import { useStore } from '../../state/store';
import { useSettled } from '../../state/settle';
import { watchSize } from '../watchSize';
import { braa, useReplayStore } from '../../state/replayStore';
import { useInspectStore } from '../../state/inspectStore';
import { rgbToCss, teamBaseColor } from '../../render/colors';
import { useAnimationFrame, useEngine } from '../EngineContext';
import { labelsFrom, labelsWanted, type WorldLabel } from '../../session/videoLabels';
import { defaultKindsOf, eventRowsSteps, eventWords, markedInView, unitsPerMetre, wholeEvent, type EventRows } from './replayData';
import { domainAt, wrongForDomain } from './kindFields';
import { allFields, fieldName, fieldShort, fieldText, isNumeric, type FieldContext } from './fields';
import { personAt, trackStart, unitsOf, unitsSoon, type Unit } from './units';
import { soon } from '../../data/slices';
import { groundProbe, teamName } from './replayView';
import { labelCategory, labelRank, labelSigns, labelSpot, ruleFields, spotDx, spotDy } from './labelRules';
import type { LabelRule } from '../../state/replayStore';
import { isScenery, unitCategory } from './objectType';
import { isOverlay } from '../../match/overlay';
import { limitSide } from './altitudeLimits';
import { num, t } from '../../i18n';
import type { Engine } from '../../render/engine';
import './replay.css';
import { length2, length3 } from '../../data/length';
import { unitPrefs } from '../../state/unitsStore';
import { lookAtUnit } from './pair';
import { nativeLabels } from '../../render/native/labels/layer';
import { warmReplay } from './prefetch';
import { inPicture, type Written } from './abilityDraw';
import { labelRoom, TIER } from './labelRoom';
import { workedOutAt, workedOutRows } from '../../data/workedOut';
import { namedByCaster } from '../insights/cinemaStore';

/** An event's box on screen per letter, around its words and high, CSS pixels at label size 1 (`.replay-event` 11 px). */
const EVENT_LETTER = 6.3;
const EVENT_PAD = 12;
const EVENT_ROW = 17;
/** An event's words as written, made once per different event (thousands of events go through a frame). */
const eventTexts = new WeakMap<EventRows, Map<number, string>>();
function eventText(ev: EventRows, i: number): string {
  let m = eventTexts.get(ev);
  if (!m) eventTexts.set(ev, (m = new Map()));
  const id = ev.labels.ids[i];
  let s = m.get(id);
  if (s === undefined) {
    const w = eventWords(wholeEvent(ev, i));
    m.set(id, (s = w.length > 60 ? `${w.slice(0, 59)}…` : w));
  }
  return s;
}

/** An event's words at their place on screen. */
interface EventWord extends Written {
  words: string;
  age: number;
}

/**
 * The events (`rows`, in time order) of the last `seconds` before `now`, as the range `[from, to)` of `rows`: all of
 * them, no most (`readable` decides which words can be read).
 */
export function eventsSince(rows: ArrayLike<number>, time: ArrayLike<number>, now: number, seconds: number): [number, number] {
  const first = (before: (t: number) => boolean) => {
    let lo = 0;
    let hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (before(time[rows[mid]])) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  return [first((t) => t < now - seconds), first((t) => t <= now)];
}

/** Pixels a click may be off a unit and still be on it. */
const HIT_PX = 16;

interface Placed {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  person: number;
}

/**
 * Labels whose words are made afresh in a frame, beyond the ones in question.
 * The rest keep last frame's words and take their turn: with 2000 units on show
 * each label's words are at most a quarter of a second old, and making them all
 * every frame cost 9 ms of a 16 ms frame.
 */
const TEXTS_PER_FRAME = 150;
/**
 * Frames between two makings of a label's words at least (the ones in question aside): ten times a second at
 * 60 fps. Words that changed every frame were laid out and read back for the viewport every frame, a label at
 * a time - most of the page's 20-40 ms frames with the figures on at 1 million rows (capacity benchmark
 * 2026-12-13); numbers that change ten times a second read the same.
 */
const LABEL_TEXT_FRAMES = 6;
/** Frames a label not placed (covered, off screen) is kept hidden before it is let go: it is back unchanged. */
const LABEL_KEEP_FRAMES = 120;
/**
 * A label drawn last frame claims its room as if its unit were this much nearer: a unit a little nearer (or one whose
 * place was just worked out afresh, `AllTracks`) does not take its room each other frame. Without it the labels drawn
 * changed hands every few frames where the GPU places the figures, each with its words made again: 31 looks made a
 * frame against 8 on the CPU path at 2,000 figures (capacity benchmark 2026-12-14).
 */
export const LABEL_STAY = 0.8;
/** The distance a label claims its room by (`LABEL_STAY`). */
export function claimDistance(dist: number, drawnLastFrame: boolean): number {
  return drawnLastFrame ? dist * LABEL_STAY : dist;
}

/** A label's words as last made, and what they were made from. */
interface LabelText {
  text: string;
  w: number;
  h: number;
  rule: unknown;
  fields: unknown;
  prefs: unknown;
  follow: number | null;
  /** Whether it carries the line of what acts on the unit (`labelSigns`). */
  signs: boolean;
  /** The frame it was last asked for, made, and drawn (-1: not yet). */
  frame: number;
  made: number;
  shown: number;
}

/** Names at a vehicle, before a number stands for the rest. */
const NAMED = 3;
/** Who is in a vehicle, on its label: `Ann, Bo, Cy +9`. */
export function namesOf(names: string[]): string {
  const l = names.filter(Boolean).sort((a, b) => a.localeCompare(b));
  return l.slice(0, NAMED).join(', ') + (l.length > NAMED ? ` +${l.length - NAMED}` : '');
}

/** Side of a cell of the grid the overlap test looks labels up in, in CSS pixels. */
const LABEL_CELL = 128;

/**
 * The labels placed so far, by the cells they cover: the overlap test asks only its neighbours, not all 2000.
 * Kept from frame to frame (`clear` empties its cells): thousands of tests a frame make nothing.
 */
export class LabelGrid {
  private cells = new Map<number, Placed[]>();
  clear(): void {
    for (const c of this.cells.values()) c.length = 0;
    // Cells a far-off label once took are let go now and then.
    if (this.cells.size > 4096) this.cells.clear();
  }
  covers(x0: number, y0: number, x1: number, y1: number): boolean {
    const cx0 = Math.floor(x0 / LABEL_CELL);
    const cx1 = Math.floor(x1 / LABEL_CELL);
    const cy0 = Math.floor(y0 / LABEL_CELL);
    const cy1 = Math.floor(y1 / LABEL_CELL);
    for (let cy = cy0; cy <= cy1; cy++)
      for (let cx = cx0; cx <= cx1; cx++) {
        const c = this.cells.get((cy + 4096) * 8192 + cx + 4096);
        if (!c) continue;
        for (let i = 0; i < c.length; i++) {
          const o = c[i];
          if (o.x0 < x1 && x0 < o.x1 && o.y0 < y1 && y0 < o.y1) return true;
        }
      }
    return false;
  }
  add(b: Placed): void {
    const cx0 = Math.floor(b.x0 / LABEL_CELL);
    const cx1 = Math.floor(b.x1 / LABEL_CELL);
    const cy0 = Math.floor(b.y0 / LABEL_CELL);
    const cy1 = Math.floor(b.y1 / LABEL_CELL);
    for (let cy = cy0; cy <= cy1; cy++)
      for (let cx = cx0; cx <= cx1; cx++) {
        const key = (cy + 4096) * 8192 + cx + 4096;
        const c = this.cells.get(key);
        if (c) c.push(b);
        else this.cells.set(key, [b]);
      }
  }
}

/**
 * The units that may have a label this frame, in columns kept from frame to frame: where each is on screen,
 * its rank and distance (the order labels claim space in), its unit and rule.
 */
export class LabelCandidates {
  track = new Uint32Array(0);
  rank = new Float64Array(0);
  dist = new Float64Array(0);
  sx = new Float64Array(0);
  sy = new Float64Array(0);
  unit: (Unit | null)[] = [];
  rule: (LabelRule | null)[] = [];
  private idx = new Uint32Array(0);
  private packed = new Float64Array(0);

  /** Room for `n` candidates. */
  ensure(n: number): this {
    if (this.track.length < n) {
      const m = Math.max(n, this.track.length * 2, 64);
      this.track = new Uint32Array(m);
      this.rank = new Float64Array(m);
      this.dist = new Float64Array(m);
      this.sx = new Float64Array(m);
      this.sy = new Float64Array(m);
      this.idx = new Uint32Array(m);
    }
    return this;
  }

  /** The first `n` candidates' indices, most important first (rank, then the nearest); their unit and rule let go past `n`. */
  order(n: number): Uint32Array {
    for (let i = n; i < this.unit.length; i++) {
      this.unit[i] = null;
      this.rule[i] = null;
    }
    const idx = this.idx.subarray(0, n);
    const { rank, dist } = this;
    if (n > PACK_INDEX || this.packed.length < n) {
      if (n > PACK_INDEX) {
        for (let i = 0; i < n; i++) idx[i] = i;
        return idx.sort((a, b) => rank[a] - rank[b] || dist[a] - dist[b]);
      }
      this.packed = new Float64Array(this.track.length);
    }
    // Rank, distance (a sixteenth of a data unit, ties by index) and index in one number each, sorted as numbers:
    // no comparator called a few thousand times a frame.
    const keys = this.packed.subarray(0, n);
    for (let i = 0; i < n; i++) keys[i] = (rank[i] * 4294967296 + Math.min(4294967295, Math.floor(dist[i] * 16))) * PACK_INDEX + i;
    keys.sort();
    for (let i = 0; i < n; i++) idx[i] = keys[i] % PACK_INDEX;
    return idx;
  }
}

/** Candidates the packed sort takes (2^17): rank (below 8), distance (32 bits) and index fit a double's 53 bits. */
const PACK_INDEX = 131072;

/** Select a unit and follow it with the camera. */
export function selectAndFollow(unit: Unit, person: number): void {
  useReplayStore.setState({ selected: unit.key, follow: person, followUnit: unit.key });
}

/**
 * Over the match replay: each live unit's label - the fields the viewer
 * chose, placed so they do not pile up - a card of every field for the unit
 * under the pointer, the range and bearing between a picked pair, and the
 * events of the last seconds where they happened. Built straight into the DOM
 * each frame - units come and go every frame, and React would re-render the
 * sidebar with them.
 *
 * A click on a label or a unit selects it (its data top left) and follows it;
 * a shift-click picks it for the pair. While following, the wheel moves the
 * camera in and out.
 */
export function ReplayOverlay() {
  const engine = useEngine();
  const dataset = useStore((s) => s.dataset);
  const mode = useStore((s) => s.mode);
  const root = useRef<HTMLDivElement>(null);
  const line = useRef<SVGLineElement>(null);
  const lineText = useRef<HTMLDivElement>(null);
  const hover = useRef<HTMLDivElement>(null);
  const nodes = useRef(new Map<number, HTMLDivElement>());
  /** Labels not placed lately, and the frame they went (`LABEL_KEEP_FRAMES`). */
  const unseen = useRef(new Map<HTMLDivElement, number>());
  const events = useRef(new Map<number, HTMLDivElement>());
  /** The words of the events in the picture, the same objects frame after frame (hundreds in a fight). */
  const eventPool = useRef<EventWord[]>([]);
  const eventList = useRef<EventWord[]>([]);
  /** The kinds of events drawn, while neither the choice nor the data changes. */
  const eventKinds = useRef<{ from: readonly string[] | null; kinds: Set<string> }>({ from: null, kinds: new Set() });
  const moreBadges = useRef<HTMLDivElement[]>([]);
  const cursor = useRef<{ x: number; y: number } | null>(null);
  const placed = useRef<Placed[]>([]);
  const texts = useRef(new Map<number, LabelText>());
  const labelGrid = useRef(new LabelGrid());
  const unitRules = useRef<UnitRules>(noRules());
  const candidates = useRef(new LabelCandidates());
  const projected = useRef({ x: 0, y: 0 });
  const projectedUp = useRef({ x: 0, y: 0 });
  const frameNo = useRef(0);
  /** The dataset whose label glyphs were drawn ahead (`NativeLabels.warm`). */
  const warmed = useRef<unknown>(null);
  const suppressPick = useRef(0);
  /** The overlay's size from a ResizeObserver: read in the frame, it laid out the whole page there (200 ms as the Match tab opened at 4K). */
  const size = useRef<{ w: number; h: number } | null>(null);
  const on = mode === 'team' && !!dataset;
  const settled = useSettled();

  useEffect(() => {
    const host = root.current;
    if (host) return watchSize(host, size);
  }, [on]);

  useEffect(() => {
    // A new dataset: no labels of the old one.
    for (const el of nodes.current.values()) el.remove();
    for (const el of events.current.values()) el.remove();
    nodes.current.clear();
    unseen.current.clear();
    events.current.clear();
    placed.current = [];
    texts.current.clear();
    unitRules.current = noRules();
    warmed.current = null;
    const r = useReplayStore.getState();
    useReplayStore.setState({ follow: null, followUnit: null, selected: null, pair: null, pairFrom: null, eventUnit: null, target: null, targetPerson: null, chart: { ...r.chart, units: [] } });
  }, [dataset]);

  // What a jump in the replay needs, worked out in idle time once the match is open: the motion model, the
  // guns' aim, the hits, the fires and every kind's figure (`prefetch.ts`). Left to the first jump, they were
  // built in the frames right after it, each kind's figure up to tens of milliseconds.
  useEffect(() => {
    if (!on || !dataset) return;
    return warmReplay(engine, dataset, useStore.getState().team.session, []);
  }, [on, engine, dataset]);

  // The pointer, for the hover card; clicks on units; the wheel while following.
  useEffect(() => {
    if (!engine || !on) return;
    const canvas = engine.canvas;
    let down: { x: number; y: number; travel: number } | null = null;
    const local = (e: MouseEvent) => {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const onMove = (e: MouseEvent) => {
      if (down) down.travel += Math.abs(e.movementX) + Math.abs(e.movementY);
      const p = local(e);
      const inside = p.x >= 0 && p.y >= 0 && p.x <= canvas.clientWidth && p.y <= canvas.clientHeight;
      cursor.current = inside && e.buttons === 0 && !document.pointerLockElement ? p : null;
    };
    const onDown = (e: MouseEvent) => {
      if (e.target !== canvas || e.button !== 0) return;
      down = { ...local(e), travel: 0 };
    };
    const onUp = (e: MouseEvent) => {
      const d = down;
      down = null;
      if (!d || e.button !== 0 || d.travel > 4) return;
      const ds = useStore.getState().dataset;
      if (!ds) return;
      const hit = nearestTrack(engine, d.x, d.y, placed.current);
      if (hit === null) return;
      const u = unitsOf(ds);
      const unit = u.units[u.personUnit[hit]];
      if (!unit) return;
      if (e.shiftKey) useReplayStore.getState().pick(hit);
      // Ctrl or Alt: the camera stays on the followed unit and looks at this one.
      else if (e.ctrlKey || e.altKey) lookAtUnit(unit, hit);
      else selectAndFollow(unit, hit);
      // The click also asked the inspector what is there; the unit is the answer.
      suppressPick.current = performance.now() + 1500;
      engine.inspector.clear();
    };
    const onWheel = (e: WheelEvent) => {
      if (e.target !== canvas || useReplayStore.getState().follow === null) return;
      // Ctrl on the keyboard with the wheel cuts a parallel view's front away, following or not.
      if (e.ctrlKey && engine.camera.ctrlHeld && engine.camera.projection === 'orthographic') return;
      // With Shift it sizes the circle through the walls (`seeThrough.ts`).
      if (e.shiftKey && !e.ctrlKey && !e.altKey && engine.openingNow() !== null) return;
      e.preventDefault();
      e.stopPropagation();
      const perNotch = e.deltaMode === 1 ? 3 : e.deltaMode === 2 ? 1 : 100;
      const notches = Math.max(-4, Math.min(4, e.deltaY / perNotch));
      followWheel(engine.camera, notches);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('mouseup', onUp);
    // Capturing, so it is answered before the fly camera turns it into fly speed.
    window.addEventListener('wheel', onWheel, { capture: true, passive: false });
    const unsub = useInspectStore.subscribe((s, prev) => {
      const p = s.pick;
      if (!p || p === prev.pick) return;
      if (performance.now() < suppressPick.current) {
        if (p.kind !== 'pending') engine.inspector.clear();
        return;
      }
      // A click that found a drawn sample of a unit: that unit.
      if (p.kind !== 'data' || p.row === undefined || !p.dataset?.personId || useStore.getState().mode !== 'team') return;
      const person = p.dataset.personId[p.row];
      const u = unitsOf(p.dataset);
      const unit = u.units[u.personUnit[person]];
      if (!unit) return;
      selectAndFollow(unit, person);
      engine.inspector.clear();
    });
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('wheel', onWheel, { capture: true });
      unsub();
    };
  }, [engine, on, settled]);

  useAnimationFrame(() => {
    const host = root.current;
    if (!engine || !host || !dataset) return;
    const r = useReplayStore.getState();
    const s = useStore.getState();
    const now = engine.live.playhead;
    const k = unitsPerMetre(dataset);
    // Worked out a slice a frame: the overlay waits for it (whole in this frame it held one for 50 ms).
    const ui = unitsSoon(dataset);
    if (!ui) return;
    const session = s.team.session;
    const groundAt = groundProbe(engine, dataset);
    const team = (i: number) => teamName(dataset, i);
    // The figure overlay has a figure per player per round: labels and markers only when asked.
    const overlayed = isOverlay(dataset);
    const showLabels = overlayed ? r.overlayLabels : r.labels;

    // The followed unit moves on to its next life when one ends.
    if (r.followUnit) {
      const u = ui.byKey.get(r.followUnit);
      if (u) {
        const p = personAt(u, now);
        if (p !== r.follow && engine.trackOf(p)) r.followTo(p);
      }
    }

    // The target of the padlock and target views likewise.
    if (r.target) {
      const u = ui.byKey.get(r.target);
      const p = u ? personAt(u, now) : null;
      if (p !== null && p !== r.targetPerson && engine.trackOf(p)) useReplayStore.setState({ targetPerson: p });
    }

    const live = engine.liveTracks;
    // A live track by person, looked up where one is wanted: a map of every unit made a frame cost more.
    const posOf = (person: number) => {
      for (const tr of live) if (tr.person === person) return tr;
      return undefined;
    };
    const refPos = r.follow !== null ? posOf(r.follow) : undefined;
    const ref = r.follow !== null && refPos ? { person: r.follow, pos: refPos } : null;
    const ctxOf = (unit: Unit, person: number, p: { x: number; y: number; z: number }): FieldContext => ({
      d: dataset,
      unit,
      person,
      time: now,
      session,
      units: unitPrefs(),
      pos: p,
      k,
      ref: ref && ref.person !== person ? ref : null,
      groundAt,
    });

    // ---- labels, most important first, each where it does not cover another
    // Every unit's place, also where the GPU places the figures (which keeps only the units in question on the CPU).
    if (showLabels) engine.askAllTracks();
    const cam = engine.cameraPose().position;
    const weaponMarks = useStore.getState().team.weaponMarks;
    const out: Placed[] = [];
    // The names placed, for the one pass with every other kind of word (`labelRoom.ts`).
    const nameBoxes: (Written & { at: [number, number, number] })[] = [];
    const grid = labelGrid.current;
    grid.clear();
    const seen = new Set<number>();
    const fno = ++frameNo.current;
    const prefs = unitPrefs();
    const cache = texts.current;
    // Not known before the observer's first answer: no labels placed until then (a frame).
    if (!size.current) return;
    const { w: W, h: H } = size.current;
    // The labels' size, as the viewer set it; the layout below is in the same scale.
    const scale = r.labelScale;
    // The CSS side (--label-scale) is set on the document by App, for every kind of label.
    const limits = r.limits.on && (r.limits.floor !== null || r.limits.ceiling !== null) ? r.limits : null;
    // The words for members watching as video, anchored in the world (`videoLabels.ts`).
    const said: WorldLabel[] = [];
    const wanted = labelsWanted();
    // In the app the native viewport draws the labels from their words (`NativeLabels.text`).
    const drawnNatively = nativeLabels.on;
    // One label a unit: its newest track. A track that has just ended can still be drawn beside the next for a moment.
    // (Only units of more than one track need looking at.)
    const newest = new Map<Unit, number>();
    for (const tr of live) {
      const unit = ui.units[ui.personUnit[tr.person]];
      if (!unit || unit.persons.length < 2) continue;
      const was = newest.get(unit);
      if (was === undefined || trackStart(unit, tr.person) > trackStart(unit, was)) newest.set(unit, tr.person);
    }
    // The units that may have a label, with their place on screen: those off it only for members watching as
    // video. Sorted, placed and given words below; thousands of units go through here a frame (`LabelCandidates`).
    const view = engine.viewSize();
    const c = candidates.current.ensure(live.length);
    // Each unit's rule and rank when it is not one in question, kept while the rules and the data stay.
    const rk = unitRules.current;
    if (rk.d !== dataset || rk.rules !== r.labelRules || rk.weaponMarks !== weaponMarks) {
      rk.d = dataset;
      rk.rules = r.labelRules;
      rk.weaponMarks = weaponMarks;
      rk.of = new Map();
    }
    const rules = rk.of;
    const pt = projected.current;
    // Those inside a vehicle have no figure of their own: their names stand at the vehicle, where it has a label.
    const riders = engine.ridersInside();
    const carrierNamed = (p: number): boolean => {
      const u = ui.units[ui.personUnit[p]];
      return !!u && r.labelRules[labelCategory(dataset, u, false)].show;
    };
    let nc = 0;
    let warm = false;
    for (let i = 0; i < live.length; i++) {
      const tr = live[i];
      const unit = ui.units[ui.personUnit[tr.person]];
      if (!unit) continue;
      const special =
        r.follow === tr.person ? 0 : r.selected === unit.key ? 1 : r.pair?.includes(tr.person) || r.pairFrom === tr.person || r.targetPerson === tr.person ? 2 : null;
      if (special !== null && special <= 1) warm = true;
      if (!showLabels && (special === null || special > 1)) continue;
      if (unit.persons.length > 1 && newest.get(unit) !== tr.person) continue;
      const within = special === null ? riders?.insideOf.get(tr.person) : undefined;
      if (within !== undefined && carrierNamed(within)) continue;
      // Each kind of object labelled by its own rule; the units in question by theirs.
      // Decoys and shells are never labelled; weapons only as their rule (or "drop lines and labels on weapons") says.
      let base: LabelRule;
      let show: boolean;
      let rank: number;
      if (special === null) {
        // The same frame after frame: worked out once a unit (`unitRules`).
        let u = rules.get(unit);
        if (!u) {
          const b = r.labelRules[labelCategory(dataset, unit, false)];
          u = { base: b, show: unit.decoy || isScenery(dataset, unit) ? false : unit.kind === 'weapon' && weaponMarks ? true : b.show, rank: labelRank(null, b.priority) };
          rules.set(unit, u);
        }
        base = u.base;
        show = u.show;
        rank = u.rank;
      } else {
        base = r.labelRules[labelCategory(dataset, unit, true)];
        show = base.show;
        rank = labelRank(special, base.priority);
      }
      // A kind of object whose rule hides its labels is labelled only when it is one in question.
      if (rank > 2 && !show) continue;
      // The caster's tag names it by its ring: one name, not two (FB12-M4).
      if (namedByCaster(tr.person)) continue;
      const ok = engine.projectTo(tr.x, tr.y, tr.z, pt, view);
      const onScreen = ok && pt.x >= -50 && pt.y >= -50 && pt.x <= W + 50 && pt.y <= H + 50;
      // Off the host's screen: words only for members watching as video (their own camera may see it).
      if (!onScreen && !wanted) continue;
      c.track[nc] = i;
      c.rank[nc] = rank;
      const dx = tr.x - cam.x, dy = tr.y - cam.y, dz = tr.z - cam.z;
      c.dist[nc] = claimDistance(Math.sqrt(dx * dx + dy * dy + dz * dz), cache.get(tr.person)?.shown === fno - 1);
      c.sx[nc] = ok ? pt.x : NaN;
      c.sy[nc] = ok ? pt.y : NaN;
      c.unit[nc] = unit;
      c.rule[nc] = base;
      nc++;
    }
    const order = c.order(nc);
    // Each label made afresh every `period` frames, a different share of them each frame (by the units live, not
    // those in view: a period that moved with the camera brought turns early).
    const period = Math.max(LABEL_TEXT_FRAMES, Math.ceil(live.length / TEXTS_PER_FRAME));
    // Their glyphs drawn in idle time before the first frame that shows them (`NativeLabels.warm`).
    if (drawnNatively && (showLabels || warm) && warmed.current !== dataset) {
      warmed.current = dataset;
      nativeLabels.warm('replay-label', labelChars(ui.units));
    }
    // Whose place is worked out, not recorded, has the sign for "about" before its name (`data/workedOut.ts`).
    const guessRows = workedOutRows(dataset);
    const makeWords = (tr: (typeof live)[number], unit: Unit, base: LabelRule, withSigns: boolean): LabelText => {
      const ctx = ctxOf(unit, tr.person, tr);
      const head: string[] = [];
      const nums: string[] = [];
      let signs = '';
      for (const f of ruleFields(dataset, base, r.labelFields, unitCategory(dataset, unit))) {
        if (f === 'influences' && !withSigns) continue;
        const v = fieldText(ctx, f, team);
        if (!v) continue;
        // What acts on the unit now: a line of its own under the rest.
        if (f === 'influences') {
          if (withSigns) signs = v;
        }
        else if (isNumeric(f)) nums.push(`${fieldShort(f)} ${v}`);
        else head.push(v);
      }
      if (!head.length) head.push(unit.name);
      // A squadron: how many planes it has now (`data/squadrons.ts`).
      const planes = planesAt(dataset, tr.person, now, matchOfRow(dataset, tr.row));
      if (planes !== null) head.push(t('replay.planes', { n: planes }));
      const lines = [(guessRows && workedOutAt(dataset, guessRows, tr.person, now, matchOfRow(dataset, tr.row)) ? '≈ ' : '') + head.join(' · ')];
      if (nums.length) lines.push(nums.join(' · '));
      const inIt = riders?.inside.get(tr.person);
      if (inIt) lines.push(namesOf(inIt.map((p) => ui.units[ui.personUnit[p]]?.name || dataset.personLabels[p] || '')));
      if (signs) lines.push(signs);
      // Sized from the text rather than measured: a layout read per label per frame costs more than it buys.
      let longest = 0;
      for (const l of lines) longest = Math.max(longest, l.length);
      const words = { text: lines.join('\n'), w: longest * 6.2 + 12, h: lines.length * 14 + 4, rule: base, fields: r.labelFields, prefs, follow: r.follow, signs: withSigns, frame: fno, made: fno, shown: -1 };
      cache.set(tr.person, words);
      return words;
    };
    const pu = projectedUp.current;
    // Each team's colour as CSS, written once a frame.
    const teamColours: string[] = [];
    const colourOf = (unit: Unit) => (unit.team >= 0 ? (teamColours[unit.team] ??= rgbToCss(teamBaseColor(unit.team))) : '#9aa3ad');
    let fresh = 0;
    let near = 0;
    for (let o = 0; o < nc; o++) {
      const ci = order[o];
      const tr = live[c.track[ci]];
      const unit = c.unit[ci]!;
      const base = c.rule[ci]!;
      const rank = c.rank[ci];
      const px = c.sx[ci];
      const py = c.sy[ci];
      const onScreen = px >= -50 && py >= -50 && px <= W + 50 && py <= H + 50;
      let words = cache.get(tr.person);
      // In order of importance, then the nearest first: the first few in view carry the line of what acts on them.
      const withSigns = labelSigns(rank, onScreen, near);
      if (rank > 2 && onScreen) near++;
      // Words never made: at most `TEXTS_PER_FRAME` a frame beside the ones in question, the rest in the frames after
      // (thousands of labels turned on at once made all their words in one frame).
      if (!words && rank > 2 && fresh >= TEXTS_PER_FRAME) continue;
      if (!words) fresh++;
      if (!words || rank <= 2 || words.rule !== base || words.fields !== r.labelFields || words.prefs !== prefs || words.follow !== r.follow || words.signs !== withSigns) words = makeWords(tr, unit, base, withSigns);
      // Its turn to be made afresh: where it was drawn last frame. A label covered keeps its words (only their size
      // is read) until it is drawn again, and is made afresh then if they are older than its turn.
      else if ((tr.person + fno) % period === 0 && words.shown === fno - 1) words = makeWords(tr, unit, base, withSigns);
      words.frame = fno;
      const w = words.w * scale;
      const h = words.h * scale;
      if (!onScreen) {
        const color = colourOf(unit);
        said.push({ p: [tr.x, tr.y, tr.z], t: words.text, g: 'replay-overlay', k: 'replay-label', dx: -w / 2, dy: -h - (rank === 0 ? 22 : 10), st: { borderLeftColor: color } });
        continue;
      }
      // Clear of the figure: as far out as about six metres of it reach on screen, within reason.
      const up = engine.projectTo(tr.x, tr.y + 8 * k, tr.z, pu, view);
      const m = Math.max(rank === 0 ? 22 : 10, Math.min(110, up ? length2(pu.x - px, pu.y - py) : 10));
      const spot = labelSpot(rank, r.declutter, grid, px, py, w, h, m);
      if (spot < 0) continue;
      const atX = px + spotDx(spot, w, m);
      const atY = py + spotDy(spot, h, m);
      const b = { x0: atX, y0: atY, x1: atX + w, y1: atY + h, person: tr.person };
      out.push(b);
      grid.add(b);
      nameBoxes.push({ key: tr.person, x: atX + w / 2, y: atY + h / 2, w, h, far: 0, at: [tr.x, tr.y, tr.z] });
      if (fno - words.made > period) words = makeWords(tr, unit, base, withSigns);
      words.shown = fno;
      seen.add(tr.person);
      // Placed exactly where the GPU places its figure from the next frame on (`Engine.labelPlaced`).
      engine.labelPlaced(tr.person);
      const text = words.text;
      const color = colourOf(unit);
      if (drawnNatively) {
        // Drawn by the native viewport from the words alone: no element of the page laid out or read back each frame.
        const cls = labelClass(r, unit, tr.person, !!limits && unit.kind !== 'weapon' && limitSide(tr.y / k, limits) !== 0);
        nativeLabels.text(labelKey(tr.person), tr.x, tr.y, tr.z, atX - px, atY - py, text, cls, `border-left-color:${color}`);
        if (wanted) said.push({ p: [tr.x, tr.y, tr.z], t: text, g: 'replay-overlay', k: cls, dx: atX - px, dy: atY - py, st: { borderLeftColor: color } });
        continue;
      }
      let el = nodes.current.get(tr.person);
      if (!el) {
        el = document.createElement('div');
        el.className = 'replay-label';
        host.appendChild(el);
        nodes.current.set(tr.person, el);
      }
      unseen.current.delete(el);
      if (el.style.display) el.style.display = '';
      el.style.transform = `translate(${atX.toFixed(1)}px, ${atY.toFixed(1)}px)`;
      nativeLabels.anchor(el, tr.x, tr.y, tr.z);
      setWords(el, text);
      if (el.style.borderLeftColor !== color) el.style.borderLeftColor = color;
      el.classList.toggle('followed', r.follow === tr.person);
      el.classList.toggle('selected', r.selected === unit.key);
      el.classList.toggle('picked', r.pairFrom === tr.person || (r.pair !== null && r.pair.includes(tr.person)));
      el.classList.toggle('ai', unit.kind !== 'player');
      // Outside the altitude restriction: the label turns red.
      el.classList.toggle('alarm', !!limits && unit.kind !== 'weapon' && limitSide(tr.y / k, limits) !== 0);
      if (wanted) said.push({ p: [tr.x, tr.y, tr.z], t: text, g: 'replay-overlay', k: el.className, dx: atX - px, dy: atY - py, st: { borderLeftColor: color } });
    }
    placed.current = out;
    // Words of units gone from the view a while are let go.
    if (fno % 300 === 0) for (const [person, e] of cache) if (fno - e.frame > 300) cache.delete(person);
    // Not placed this frame: hidden, and kept a while - a label that comes and goes as others cover it is
    // made (and read back for the viewport) once, not each time it comes back.
    for (const [person, el] of nodes.current) {
      if (seen.has(person)) continue;
      const since = unseen.current.get(el);
      if (since === undefined) {
        unseen.current.set(el, fno);
        el.style.display = 'none';
      } else if (fno - since > LABEL_KEEP_FRAMES) {
        unseen.current.delete(el);
        el.remove();
        nodes.current.delete(person);
      }
    }

    // ---- the card under the pointer: every field the unit has
    const card = hover.current;
    if (card) {
      const at = cursor.current;
      const hit = at ? nearestTrack(engine, at.x, at.y, out, true) : null;
      const tr = hit !== null ? posOf(hit) : undefined;
      const unit = hit !== null ? ui.units[ui.personUnit[hit]] : undefined;
      if (at && hit !== null && tr && unit) {
        const c = ctxOf(unit, hit, tr);
        const rows: string[] = [];
        const dom = domainAt(dataset, hit, engine.live.playhead);
        for (const f of allFields()) {
          // As the card: no Mach number for a tank or a soldier.
          if (f === 'name' || wrongForDomain(f, dom)) continue;
          const v = fieldText(c, f, team);
          if (v) rows.push(`<span>${esc(fieldName(f))}</span><b>${esc(v)}</b>`);
        }
        const html = `<div class="hh">${esc(unit.name)}</div><div class="hg">${rows.join('')}</div><div class="hf">${esc(t('replay.hoverHint'))}</div>`;
        if (card.innerHTML !== html) card.innerHTML = html;
        card.style.display = '';
        const cw = card.offsetWidth;
        const ch = card.offsetHeight;
        const x = at.x + 18 + cw > W ? at.x - 18 - cw : at.x + 18;
        const y = Math.max(4, Math.min(H - ch - 4, at.y - ch / 2));
        card.style.transform = `translate(${x.toFixed(0)}px, ${y.toFixed(0)}px)`;
      } else if (card.style.display !== 'none') card.style.display = 'none';
    }

    // ---- the pair: a line between them and its numbers at the middle
    const a = r.pair ? posOf(r.pair[0]) : undefined;
    const b = r.pair ? posOf(r.pair[1]) : undefined;
    const pa = a ? engine.project(a.x, a.y, a.z) : null;
    const pb = b ? engine.project(b.x, b.y, b.z) : null;
    if (line.current && lineText.current) {
      if (a && b && pa && pb) {
        const m = braa({ x: a.x / k, y: a.y / k, z: a.z / k }, { x: b.x / k, y: b.y / k, z: b.z / k });
        line.current.setAttribute('x1', String(pa.x));
        line.current.setAttribute('y1', String(pa.y));
        line.current.setAttribute('x2', String(pb.x));
        line.current.setAttribute('y2', String(pb.y));
        line.current.style.display = '';
        lineText.current.style.display = '';
        // Line of sight, as Tacview draws it: red and dashed where the ground is between them.
        const blocked = r.aids.lineOfSight && losBlocked(engine, a, b);
        line.current.setAttribute('stroke', blocked ? '#ff5a5a' : '#ffd166');
        line.current.setAttribute('stroke-dasharray', blocked ? '3 5' : '6 4');
        lineText.current.classList.toggle('blocked', blocked);
        lineText.current.style.transform = `translate(${((pa.x + pb.x) / 2).toFixed(1)}px, ${((pa.y + pb.y) / 2).toFixed(1)}px) translate(-50%, -50%)`;
        // Drawn by the native viewport where it draws the world (`labels/layer.ts`); its place as the page's.
        nativeLabels.segments(line.current, [a.x, a.y, a.z, b.x, b.y, b.z]);
        nativeLabels.anchor(lineText.current, (a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
        lineText.current.textContent = t('replay.braa', {
          bearing: String(Math.round(m.bearing) % 360).padStart(3, '0'),
          range: m.slant >= 1000 ? t('replay.km', { v: num(m.slant / 1000, 1) }) : t('replay.m', { v: num(m.slant, 0) }),
          dy: (m.dy >= 0 ? '+' : '−') + num(Math.abs(m.dy), 0),
        });
        if (wanted) {
          said.push({ p: [a.x, a.y, a.z], q: [b.x, b.y, b.z], t: '', g: '', k: '', st: { stroke: blocked ? '#ff5a5a' : '#ffd166', width: '1.5', dash: blocked ? '3 5' : '6 4' } });
          said.push({ p: [(a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2], t: lineText.current.textContent ?? '', g: 'replay-overlay', k: lineText.current.className, tf: 'translate(-50%, -50%)' });
        }
      } else {
        line.current.style.display = 'none';
        lineText.current.style.display = 'none';
      }
    }

    // ---- events of the last ten seconds, where they happened, fading
    const evSoon = soon(eventRowsSteps, dataset);
    const ev = evSoon instanceof Promise ? null : evSoon.value;
    const cands = eventList.current;
    let inView = 0;
    const chosen = r.eventKinds ?? (ev ? defaultKindsOf(ev) : NO_KINDS);
    if (eventKinds.current.from !== chosen) eventKinds.current = { from: chosen, kinds: new Set(chosen.filter(markedInView)) };
    const kinds = eventKinds.current.kinds;
    if (ev && dataset.time && (!overlayed || r.overlayMarkers)) {
      const [lo, end] = eventsSince(ev.rows, dataset.time, now, 10);
      const shownPerson = engine.shownPersons();
      // Every event of the last ten seconds in the picture: placed with every other kind of word, after them, the
      // nearest first; the others counted at the word they would lie over ("death +4"). No fixed number.
      for (let i = lo; i < end; i++) {
        const row = ev.rows[i];
        const age = now - dataset.time[row];
        if (session >= 0 && dataset.sessionId && dataset.sessionId[row] !== session) continue;
        if (!kinds.has(ev.labels.at(i))) continue;
        // A side switched off, or filtered out: its events are neither written nor counted at another's.
        if (dataset.personId && !shownPerson(dataset.personId[row])) continue;
        const words = eventText(ev, i);
        if (!engine.projectTo(dataset.px[row], dataset.py[row], dataset.pz[row], pt, view)) {
          if (wanted) said.push({ p: [dataset.px[row], dataset.py[row], dataset.pz[row]], t: words, g: 'replay-overlay', k: 'replay-event', tf: 'translate(-50%, -50%)', st: { opacity: String(1 - age / 10) } });
          continue;
        }
        const e = (eventPool.current[inView] ??= { key: 0, x: 0, y: 0, w: 0, h: 0, far: 0, words, age });
        e.key = row;
        e.x = pt.x;
        e.y = pt.y;
        e.w = (words.length * EVENT_LETTER + EVENT_PAD) * scale;
        e.h = EVENT_ROW * scale;
        e.far = length3(dataset.px[row] - cam.x, dataset.py[row] - cam.y, dataset.pz[row] - cam.z);
        e.words = words;
        e.age = age;
        if (inPicture(e, W, H)) cands[inView++] = e;
      }
    }
    if (cands.length > inView) cands.length = inView;
    if (wanted) labelsFrom('replay', said);
    // The names first, as placed above: whatever would lie over one is counted at it, beside the name.
    labelRoom.placed('names', nameBoxes, W, H, (written) => {
      const badges = moreBadges.current;
      let n = 0;
      for (const { item, more } of written) {
        if (!more) continue;
        let el = badges[n];
        if (!el) {
          el = document.createElement('div');
          el.className = 'replay-more';
          host.appendChild(el);
          badges.push(el);
        }
        n++;
        const words = `+${more}`;
        if (el.textContent !== words) el.textContent = words;
        if (el.style.display) el.style.display = '';
        el.style.transform = `translate(${(item.x + item.w / 2).toFixed(1)}px, ${(item.y - item.h / 2).toFixed(1)}px) translate(-50%, -50%)`;
        nativeLabels.anchor(el, ...item.at);
      }
      for (let i = n; i < badges.length; i++) if (badges[i].style.display !== 'none') badges[i].style.display = 'none';
    });
    labelRoom.ask('events', TIER.events, cands, W, H, (written) => {
      const shown = new Set<number>();
      const saidHere: WorldLabel[] = [];
      for (const { item, more } of written) {
        const row = item.key;
        shown.add(row);
        const words = more ? `${item.words} +${more}` : item.words;
        let el = events.current.get(row);
        if (!el) {
          el = document.createElement('div');
          el.className = 'replay-event';
          el.translate = false;
          host.appendChild(el);
          events.current.set(row, el);
        }
        if (el.textContent !== words) el.textContent = words;
        el.style.opacity = String(1 - item.age / 10);
        el.style.transform = `translate(${item.x.toFixed(1)}px, ${item.y.toFixed(1)}px) translate(-50%, -50%)`;
        nativeLabels.anchor(el, dataset.px[row], dataset.py[row], dataset.pz[row]);
        if (wanted) saidHere.push({ p: [dataset.px[row], dataset.py[row], dataset.pz[row]], t: words, g: 'replay-overlay', k: 'replay-event', tf: 'translate(-50%, -50%)', st: { opacity: String(1 - item.age / 10) } });
      }
      if (wanted) labelsFrom('replay-events', saidHere);
      for (const [row, el] of events.current) {
        if (shown.has(row)) continue;
        el.remove();
        events.current.delete(row);
      }
    });
  }, on);

  if (!on) return null;
  return (
    <div className="replay-overlay" ref={root}>
      <svg className="replay-pair">
        <line ref={line} stroke="#ffd166" strokeWidth={1.5} strokeDasharray="6 4" style={{ display: 'none' }} />
      </svg>
      <div className="replay-braa" ref={lineText} style={{ display: 'none' }} />
      <div className="replay-hover" ref={hover} style={{ display: 'none' }} />
    </div>
  );
}

const NO_KINDS: string[] = [];

/**
 * The live track under a canvas point: a label there, else the figure drawn there, else the nearest unit within reach.
 * A `hover`, asked each frame, may answer from a pick a few frames old (`Engine.figureAt`).
 */
function nearestTrack(engine: Engine, x: number, y: number, labels: Placed[], hover = false): number | null {
  for (let i = labels.length - 1; i >= 0; i--) {
    const l = labels[i];
    if (x >= l.x0 && x <= l.x1 && y >= l.y0 && y <= l.y1) return l.person;
  }
  // The figure as drawn - turned, and grown to its smallest size on screen - that the pointer is on.
  const onFigure = engine.figureAt(x, y, hover);
  if (onFigure !== null) return onFigure;
  let best: number | null = null;
  let bestD = HIT_PX;
  for (const tr of engine.liveTracks) {
    const p = engine.project(tr.x, tr.y, tr.z);
    if (!p) continue;
    const d = Math.hypot(p.x - x, p.y - y);
    if (d < bestD) {
      bestD = d;
      best = tr.person;
    }
  }
  return best;
}

/** Whether the level's surface is between two points (on its index; false while it cannot say). */
function losBlocked(engine: Engine, a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-6) return false;
  const hit = engine.inspector.surfaceHit({ origin: a, dir: { x: dx / len, y: dy / len, z: dz / len } });
  if (!hit) return false;
  const along = Math.hypot(hit.x - a.x, hit.y - a.y, hit.z - a.z);
  // Not the ground right under either end (a tank sits on it).
  return along > len * 0.02 && along < len * 0.98;
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;'));
}

/** A label's words, in its one text node: changing the node's data is cheaper than replacing the node. */
/** The key of a unit's label among the native viewport's text labels. */
const labelKeys = new Map<number, string>();
function labelKey(person: number): string {
  let k = labelKeys.get(person);
  if (k === undefined) {
    if (labelKeys.size > 100_000) labelKeys.clear();
    labelKeys.set(person, (k = `replay-label:${person}`));
  }
  return k;
}

/** A unit label's classes, as the page's own label toggles them. */
export function labelClass(
  r: { follow: number | null; selected: string | null; pairFrom: number | null; pair: number[] | readonly number[] | null },
  unit: { key: string; kind: string },
  person: number,
  alarm: boolean,
): string {
  let c = 'replay-label';
  if (r.follow === person) c += ' followed';
  if (r.selected === unit.key) c += ' selected';
  if (r.pairFrom === person || (r.pair !== null && r.pair.includes(person))) c += ' picked';
  if (unit.kind !== 'player') c += ' ai';
  if (alarm) c += ' alarm';
  return c;
}

/** Every character a unit label may show: the units' names, the numbers and their units, the separators. */
export function labelChars(units: readonly { name: string }[]): string {
  let s = '0123456789 .,:;-+−·/%°\'"()[]#▲▼◆●';
  for (let c = 0x41; c <= 0x5a; c++) s += String.fromCharCode(c, c + 32);
  const seen = new Set(s);
  for (const u of units) for (const ch of u.name) if (!seen.has(ch)) {
    seen.add(ch);
    s += ch;
  }
  return s;
}

function setWords(el: HTMLElement, text: string): void {
  const n = el.firstChild;
  if (n && n.nodeType === Node.TEXT_NODE && !n.nextSibling) {
    if ((n as Text).data !== text) (n as Text).data = text;
  } else if (el.textContent !== text) el.textContent = text;
}

interface UnitRules {
  d: unknown;
  rules: unknown;
  weaponMarks: boolean;
  of: Map<Unit, { base: LabelRule; show: boolean; rank: number }>;
}
const noRules = (): UnitRules => ({ d: null, rules: null, weaponMarks: false, of: new Map() });

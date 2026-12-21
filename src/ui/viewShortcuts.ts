/**
 * The view's own keys on the heat, match, race, vehicle and tactics
 * workspaces (ui/shell/shortcuts.ts, scopes `look`, `view`, `heat`,
 * `session`, `race`): time, framing and camera views, the heat's kind, display
 * and values, the side panel's sections, and the multiplayer session.
 *
 * One handler for all of them, asking the shortcut table which key was
 * pressed. The tactics board's keys go first on its tab (ui/tactics/boardKeys.ts),
 * the figure replay's are heard in ui/replay/ReplayExtras.tsx, the notes' in
 * ui/notes/keys.ts, the camera's held keys in render/camera.ts.
 *
 * Value keys (spot size, max and min heat, the far cut) say the new value
 * over the view and, held, keep changing smoothly with the frame rather than
 * at the keyboard's repeat rate; Shift makes the steps bigger.
 */

import { stepBarSize } from '../render/barSize';
import { barWidth } from '../render/worldBars';
import { datasetCapabilities, modeBlockedReason, splitHasTwoSides } from '../data/validate';
import { num, t } from '../i18n';
import type { Engine } from '../render/engine';
import type { HeatDisplay } from '../render/worldHeat';
import { session } from '../session/client';
import { MARK_SHAPES, useMarks, type MarkTool } from '../session/marks';
import { dropDraft } from './marks/MarksOverlay';
import { currentDraft } from '../marks/draft';
import { rankOf, useSessionStore } from '../session/store';
import { PLAYBACK_SPEEDS, saveSpeed, speedDigits } from '../state/playbackSpeed';
import { raceClock, useRaceStore } from '../state/raceStore';
import { useReplayStore } from '../state/replayStore';
import { applyView, useSavedViews } from '../state/savedViews';
import { useStore } from '../state/store';
import type { ViewMode } from '../state/types';
import { useInspectStore } from '../state/inspectStore';
import { lengthText } from '../state/unitsStore';
import { copyCameraPose } from './CameraReadout';
import { setCameraShown } from './cameraShown';
import { clearLook } from './replay/pair';
import { stepEvent } from './replay/eventStep';
import { boardActions, boardKeyDown, boardMark } from './tactics/boardKeys';
import { toast } from './shell/kit';
import { saveViewNow } from './shell/commands';
import { forgetEyeLevel, leaveEyeLevel, toggleEyeLevel, useEyeLevel } from './docks/eyeLevel';
import { PAGES, pressPage } from './docks/pages';
import { stepLap } from './docks/lapStep';
import { panelHidden, setPanelHidden, useShell } from './shell/shellStore';
import { bindActions, digitOf, hitIndex, placesOf, shortcut, type Place, type ShortcutAction } from './shell/shortcuts';
import { typesCharacter, typing, viewHasKeys } from './viewKeys';

const MODES: ViewMode[] = ['heat-simple', 'heat-difference', 'heat-teams', 'heat-lines'];
const DISPLAYS: HeatDisplay[] = ['sprites', 'surface', 'volume', 'bars'];
const ISO = ['Iso NE', 'Iso SE', 'Iso SW', 'Iso NW'];
const PRESET_LABEL: Record<string, string> = {
  'Iso NE': 'heat.viewPanel.camera.preset.isoNE',
  'Iso NW': 'heat.viewPanel.camera.preset.isoNW',
  'Iso SE': 'heat.viewPanel.camera.preset.isoSE',
  'Iso SW': 'heat.viewPanel.camera.preset.isoSW',
};

/** Says a value over the view, the newer in place of the older while a key is held. */
function say(text: string): void {
  toast(text, 'info', 1400, 'value');
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** A value key: `amount` steps one way (a press is one, Shift's five; held, a fraction a frame). */
interface ValueKey {
  step: (dir: 1 | -1, amount: number) => void;
}

/** The far cut last put, so the toggle does not lose the spot. */
let lastCullFar = 6000;
let isoAt = -1;

/** Multiplies a heat setting by `f`, clamped, and says it. */
function scaleHeat(field: 'radius' | 'saturation', f: number, lo: number, hi: number): void {
  const st = useStore.getState();
  const v = clamp(st.heat[field] * f, lo, hi);
  // A hand-set top of the scale is a locked one: following the view would undo it the next time the camera stopped.
  st.patchHeat(field === 'saturation' ? { saturation: v, followExposure: false } : { radius: v });
  if (field === 'radius') say(t('shell.value.radius', { value: lengthText(v) }));
  else say(t('shell.value.maxHeat', { value: num(v, v < 10 ? 2 : 0) }));
}

/** The value keys: a step of 1 is a press, Shift's is bigger; `amount` is a fraction of a step while held. */
const VALUES: Record<string, ValueKey> = {
  radius: {
    // Showing bars, the same keys set the bars' width: a press one step of the 1-1.25-1.5-2 series (Shift five),
    // held a smooth change a frame (render/barSize.ts).
    step: (d, a) => {
      const st = useStore.getState();
      if (st.heat.display !== 'bars') return scaleHeat('radius', Math.pow(1.08, d * a), 0.05, 50_000);
      const w = barWidth(st.heat);
      const v = a >= 1 ? stepBarSize(w, d, Math.round(a)) : clamp(w * Math.pow(1.08, d * a), 0.01, 50_000);
      st.patchHeat({ barSize: v });
      say(t('shell.value.barSize', { value: lengthText(v) }));
    },
  },
  maxHeat: { step: (d, a) => scaleHeat('saturation', Math.pow(1.1, d * a), 0.1, 1e7) },
  minHeat: {
    step: (d, a) => {
      const st = useStore.getState();
      const v = clamp(Math.round((st.heat.floor + d * a * 0.01) * 1000) / 1000, 0, 1);
      st.patchHeat({ floor: v });
      say(t('shell.value.minHeat', { value: v <= 0 ? t('heat.heatPanel.off') : t('heat.heatPanel.percent', { value: num(v * 100, 0) }) }));
    },
  },
  cull: {
    // Geometric steps: the useful range spans four orders of magnitude, a room to the map.
    step: (d, a) => {
      const h = useStore.getState().heat;
      const from = h.cullFar > 0 ? h.cullFar : lastCullFar;
      const v = clamp(from * Math.pow(1.12, d * a), 100, 400_000);
      lastCullFar = v;
      useStore.getState().patchHeat({ cullFar: v });
      say(t('shell.value.cull', { value: lengthText(v) }));
    },
  },
};

/** Which value and which way each value shortcut moves. */
const VALUE_KEYS: Record<string, [keyof typeof VALUES, 1 | -1]> = {
  radiusDown: ['radius', -1],
  radiusUp: ['radius', 1],
  maxHeatDown: ['maxHeat', -1],
  maxHeatUp: ['maxHeat', 1],
  minHeatDown: ['minHeat', -1],
  minHeatUp: ['minHeat', 1],
  cullIn: ['cull', -1],
  cullOut: ['cull', 1],
};
/** Shift's step, in plain steps. */
const BIG = 5;

// ---------------------------------------------------------------- held value keys

/** The value key held, changed with the frame until it is let go. */
let held: { id: string; code: string; since: number; last: number; raf: number } | null = null;
let shiftDown = false;
/** Held this long, a value key starts changing by itself; then this many steps a second. */
const HOLD_DELAY = 300;
const HOLD_RATE = 14;

function stopHold(): void {
  if (held) cancelAnimationFrame(held.raf);
  held = null;
}

function startHold(id: string, code: string): void {
  stopHold();
  const now = performance.now();
  const h = { id, code, since: now, last: now, raf: 0 };
  const tick = (at: number) => {
    if (held !== h) return;
    const dt = Math.min(0.1, (at - h.last) / 1000);
    h.last = at;
    if (at - h.since >= HOLD_DELAY) {
      const [value, dir] = VALUE_KEYS[id];
      VALUES[value].step(dir, HOLD_RATE * dt * (shiftDown ? BIG : 1));
    }
    h.raf = requestAnimationFrame(tick);
  };
  h.raf = requestAnimationFrame(tick);
  held = h;
}

// ---------------------------------------------------------------- actions

type Act = (ev: KeyboardEvent | null, combo: number) => void;

function seekBy(engine: Engine | null, seconds: number): void {
  const st = useStore.getState();
  const d = st.dataset;
  if (!d) return;
  st.setPlaying(false);
  const at = engine?.live.playhead ?? st.timeline.playhead;
  st.seek(clamp(at + seconds, d.timeRange[0], d.timeRange[1]));
}

function speedBy(dir: 1 | -1): void {
  const st = useStore.getState();
  const s = st.timeline.speed;
  const next = dir > 0 ? (PLAYBACK_SPEEDS.find((x) => x > s + 1e-9) ?? s) : ([...PLAYBACK_SPEEDS].reverse().find((x) => x < s - 1e-9) ?? s);
  st.patchTimeline({ speed: next });
  saveSpeed(next);
  say(`${t('heat.timeline.speed')} ${t('heat.timeline.speedOption', { speed: num(next, speedDigits(next)) })}`);
}

/** Plays one way; the same key again pauses. */
function playWay(back: boolean): void {
  const s = useStore.getState();
  if (s.timeline.playing && !!s.timeline.reverse === back) s.setPlaying(false);
  else {
    s.patchTimeline({ reverse: back, mode: 'play' });
    s.setPlaying(true);
  }
}

function nextFrame(): Promise<void> {
  return new Promise((r) => requestAnimationFrame(() => r()));
}

/** The side panel's sections as shown, top to bottom (the nested ones left out). */
export function panelSections(): HTMLElement[] {
  if (typeof document === 'undefined') return [];
  const root = document.querySelector('.sidebar');
  if (!root) return [];
  return [...root.querySelectorAll<HTMLElement>('.section')].filter((el) => !el.parentElement?.closest('.section') && el.getClientRects().length > 0);
}

/** Opens the n-th section of the side panel (1-based) and shows it; the keyboard stays with the view. */
export async function openPanelSection(n: number): Promise<void> {
  const shell = useShell.getState();
  if (panelHidden(shell)) {
    setPanelHidden(false);
    await nextFrame();
  }
  const el = panelSections()[n - 1];
  if (!el) {
    say(t('shell.value.noSection', { n }));
    return;
  }
  if (!el.classList.contains('open')) el.querySelector<HTMLElement>(':scope > header')?.click();
  await nextFrame();
  el.scrollIntoView({ block: 'start' });
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
  window.setTimeout(() => el.classList.remove('flash'), 1600);
  say(el.querySelector(':scope > header')?.textContent?.replace('▶', '').trim() ?? '');
}

function setDisplay(engine: Engine | null, i: number): void {
  const st = useStore.getState();
  const v = DISPLAYS[i];
  if (!v) return;
  if (st.mode === 'team') return say(t('shell.value.displayNeedsHeat'));
  if (v !== 'sprites' && engine && !engine.worldHeatSupported()) return say(t('heat.display.unsupported'));
  st.patchHeat({ display: v });
  say(`${t('heat.display.label')}: ${t(`heat.display.${v}`)}`);
}

function setModeKey(i: number): void {
  const next = MODES[i];
  const st = useStore.getState();
  if (!next) return;
  // Through the same check as the mode bar, so a key cannot reach a mode the bar shows as unavailable and leave an empty view.
  const columnSplit = splitHasTwoSides(st.split, st.dataset);
  if (!st.dataset || !modeBlockedReason(next, datasetCapabilities(st.dataset), columnSplit)) st.setMode(next);
}

function preset(engine: Engine | null, name: string): void {
  forgetEyeLevel();
  engine?.applyPreset(name);
  say(PRESET_LABEL[name] ? `${t(PRESET_LABEL[name])} · ${t('shell.key.isoView')}` : t('shell.key.topView'));
}

/**
 * A marking tool from a key, a button, the palette or the wheel: on the
 * Tactics tab the board's own (its Note, Draw, Erase and Measure), so there is
 * one Measure and one Draw wherever it is asked for.
 */
function markToggle(tool: Exclude<MarkTool, 'off' | 'draw'>): void {
  if (useRaceStore.getState().tab === 'plan') return boardMark(MARK_IDS[tool]);
  const m = useMarks.getState();
  const next = m.tool === tool ? 'off' : tool;
  m.setTool(next);
  say(next === 'off' ? t('marks.toolOff') : t(`marks.tool.${next}`));
}

const MARK_IDS = { pin: 'markPin', erase: 'markErase', measure: 'markMeasure' } as const;

/** Draw in hand; pressed again, its next shape: pen, highlighter, circle, line, arrow. */
function markDrawKey(): void {
  if (useRaceStore.getState().tab === 'plan') return boardMark('markDraw');
  const m = useMarks.getState();
  if (m.tool === 'draw') {
    dropDraft();
    m.setShape(MARK_SHAPES[(MARK_SHAPES.indexOf(m.shape) + 1) % MARK_SHAPES.length]);
  } else m.setTool('draw');
  say(`${t('marks.tool.draw')}: ${t(`marks.shape.${useMarks.getState().shape}`)}`);
}

/** In a session, or says it needs one. */
function joined(): boolean {
  if (useSessionStore.getState().state === 'joined') return true;
  say(t('shell.value.needSession'));
  return false;
}

/** The view's actions by shortcut id. `combo` is which of the shortcut's keys was pressed (-1 from a click). */
export function viewActions(engine: Engine | null): Record<string, Act> {
  const value = (id: string): Act => (ev) => {
    const [v, dir] = VALUE_KEYS[id];
    VALUES[v].step(dir, ev?.shiftKey ? BIG : 1);
    if (ev && shortcut(id)?.smooth) startHold(id, ev.code);
  };
  const out: Record<string, Act> = {
    // Framing and camera views.
    frame: () => engine?.frameDataset(true, false),
    frameAll: () => engine?.frameDataset(true, true),
    resetView: () => {
      forgetEyeLevel();
      engine?.applyPreset('Perspective');
      engine?.frameDataset(true, true);
      say(t('shell.value.reset'));
    },
    topView: () => preset(engine, 'Top'),
    isoView: () => {
      isoAt = (isoAt + 1) % ISO.length;
      preset(engine, ISO[isoAt]);
    },
    eyeLevel: () => {
      if (!engine) return;
      if (!toggleEyeLevel(engine)) return say(t('docks.rail.noGround'));
      say(t(useEyeLevel.getState().from ? 'docks.rail.eyeOn' : 'docks.rail.eyeLeft'));
    },
    saveView: () => saveViewNow(engine),
    goView: (ev, i) => {
      const n = ev ? digitOf(ev) : i + 1;
      const v = useSavedViews.getState().views[n - 1];
      if (!v) return say(t('docks.rail.slotFree', { n }));
      if (engine) applyView(engine, v.view);
      say(v.name);
    },
    copyPose: () => void copyCameraPose(engine),
    goTo: () => {
      setCameraShown(true);
      useInspectStore.getState().requestJumpFocus();
    },
    tactical: () => {
      const r = useReplayStore.getState();
      r.setLook({ on: !r.look.on });
    },
    // Time.
    play: () => useStore.getState().setPlaying(!useStore.getState().timeline.playing),
    playBack: () => playWay(true),
    playForward: () => playWay(false),
    stepBack: () => seekBy(engine, -1),
    stepForward: () => seekBy(engine, 1),
    stepBackBig: () => seekBy(engine, -10),
    stepForwardBig: () => seekBy(engine, 10),
    slower: () => speedBy(-1),
    faster: () => speedBy(1),
    toStart: () => {
      const d = useStore.getState().dataset;
      if (d) useStore.getState().seek(d.timeRange[0]);
    },
    toEnd: () => {
      const d = useStore.getState().dataset;
      if (d) useStore.getState().seek(d.timeRange[1]);
    },
    nextEvent: () => void stepEvent(engine, true),
    prevEvent: () => void stepEvent(engine, false),
    clear: () => {
      // Down at eye level: back up first.
      if (engine && leaveEyeLevel(engine)) return;
      engine?.inspector.clear();
      // The second unit goes first, then the follow.
      if (!clearLook()) useReplayStore.getState().stopFollow();
    },
    // The docks: Shift+1 to 5 are the inspector's pages, the open one's key closes it.
    sections: (ev) => {
      const n = ev ? digitOf(ev) : 1;
      if (useShell.getState().layout !== 'docks') void openPanelSection(n);
      else if (PAGES[n - 1]) pressPage(PAGES[n - 1]);
    },
    // The heat.
    modes: (ev, i) => setModeKey(ev ? digitOf(ev) - 1 : Math.max(0, i)),
    display: (ev, i) => setDisplay(engine, ev ? digitOf(ev) - 5 : Math.max(0, i)),
    cullToggle: () => {
      // Off and on again at the distance it was left, so a comparison against the whole field is one keystroke away.
      const h = useStore.getState().heat;
      if (h.cullFar > 0) {
        lastCullFar = h.cullFar;
        useStore.getState().patchHeat({ cullFar: 0 });
        say(t('shell.value.cullOff'));
      } else {
        useStore.getState().patchHeat({ cullFar: lastCullFar });
        say(t('shell.value.cull', { value: lengthText(lastCullFar) }));
      }
    },
    // Together.
    lookHere: () => joined() && session.lookHere({}),
    followMe: () => {
      if (!joined()) return;
      const ss = useSessionStore.getState();
      if (rankOf(ss.role) >= rankOf('admin')) session.setFollow('follow', ss.me ?? 0);
      else session.lookHere({ follow: true });
    },
    stopFollow: () => joined() && session.followMember(null),
    releaseAll: () => joined() && session.releaseFollowers(),
    // The marking tools, with or without a session (docs/marking-tools.md).
    markDraw: () => markDrawKey(),
    markPin: () => markToggle('pin'),
    markErase: () => markToggle('erase'),
    markMeasure: () => markToggle('measure'),
    markUndo: () => say(useMarks.getState().undo() ? t('marks.undone') : t('marks.nothingToUndo')),
    markRedo: () => say(useMarks.getState().redo() ? t('marks.redone') : t('marks.nothingToRedo')),
    markOff: () => {
      if (!dropDraft()) useMarks.getState().setTool('off');
    },
    // Race analysis.
    racePlay: () => {
      const race = useRaceStore.getState();
      race.patchReplay({ playing: !race.replay.playing });
    },
    raceStart: () => raceClock.set(0),
    nextLap: () => void stepLap(1),
    prevLap: () => void stepLap(-1),
  };
  for (const id of Object.keys(VALUE_KEYS)) out[id] = value(id);
  return out;
}

/** Whether a key that only acts sometimes acts now: Esc with a marking tool in hand, undo and redo with the marking bar open, the event keys. */
export function markKeyLive(id: string): boolean {
  const m = useMarks.getState();
  if (id === 'markOff') return m.tool !== 'off' || !!currentDraft();
  if (id === 'markUndo' || id === 'markRedo') return m.bar || m.tool !== 'off';
  // Outside the figure replay, Page Up and Page Down scroll the side panel unless the view has the keyboard.
  const race = useRaceStore.getState().tab === 'race';
  if (id === 'nextLap' || id === 'prevLap' || (race && (id === 'nextEvent' || id === 'prevEvent'))) return useShell.getState().layout === 'docks' && viewHasKeys();
  if (id === 'nextEvent' || id === 'prevEvent') return useStore.getState().mode === 'team' || viewHasKeys();
  return true;
}

/** Keys that may repeat while held: the steps through time. Value keys run their own smooth repeat. */
const REPEATS = new Set(['stepBack', 'stepForward', 'stepBackBig', 'stepForwardBig']);

/**
 * Handles a view key; true when it was one. `hint` is called for a view key
 * pressed with the focus elsewhere (the caller says once in a while to click
 * the view).
 */
export function viewKeyDown(ev: KeyboardEvent, acts: Record<string, Act>, hint: () => void): boolean {
  if (ev.key === 'Shift') shiftDown = true;
  // Nothing while typing - a text field, an editor, the palette - or with a modal dialog open (ui/viewKeys.ts).
  if (typing(ev)) return false;
  // A key that types a character is a shortcut only with the view focused: a sentence typed with the focus elsewhere sets off nothing.
  if (typesCharacter(ev) && !viewHasKeys()) {
    if (/^(Key|Digit|Bracket|Backslash|Minus|Equal|Semicolon|Quote|Comma|Period)/.test(ev.code)) hint();
    return false;
  }
  const tab = useRaceStore.getState().tab as Place;
  // The board's own keys first (ui/tactics/boardKeys.ts).
  if (tab === 'plan' && boardKeyDown(ev)) return true;
  // A held value key changes with the frame: the keyboard's own repeats are not more steps.
  if (held && ev.repeat && held.code === ev.code) {
    ev.preventDefault();
    return true;
  }
  // Esc with a marking tool in hand puts it down before it closes the pick card (`markOff` goes over `clear`).
  if (placesOf(shortcut('markOff')!).includes(tab) && markKeyLive('markOff') && hitIndex('markOff', ev) >= 0) {
    ev.preventDefault();
    acts.markOff(ev, 0);
    return true;
  }
  for (const id of Object.keys(acts)) {
    const s = shortcut(id)!;
    if (!placesOf(s).includes(tab)) continue;
    // Only with a marking tool in hand (or a mark of one's own to take back): else the key is the next one's (Esc closes the pick card).
    if (!markKeyLive(id)) continue;
    const i = hitIndex(id, ev);
    if (i < 0) continue;
    if (ev.repeat && !REPEATS.has(id)) return true;
    ev.preventDefault();
    acts[id](ev, i);
    return true;
  }
  return false;
}

/** Installs the view's keys; returns their removal. */
export function installViewKeys(engine: Engine | null, hint: () => void): () => void {
  const acts = viewActions(engine);
  const onKey = (ev: KeyboardEvent) => {
    if (ev.isComposing) return;
    viewKeyDown(ev, acts, hint);
  };
  const onUp = (ev: KeyboardEvent) => {
    if (ev.key === 'Shift') shiftDown = false;
    if (held && held.code === ev.code) stopHold();
  };
  const onBlur = () => {
    shiftDown = false;
    stopHold();
  };
  window.addEventListener('keydown', onKey);
  window.addEventListener('keyup', onUp);
  window.addEventListener('blur', onBlur);
  // The overview's clicks and the quick wheel run the same actions; the board's too (ui/tactics/boardKeys.ts).
  const clicks: Record<string, ShortcutAction> = { ...boardActions() };
  for (const [id, fn] of Object.entries(acts)) clicks[id] = (arg) => fn(null, arg ?? -1);
  const unbind = bindActions(clicks);
  return () => {
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('keyup', onUp);
    window.removeEventListener('blur', onBlur);
    stopHold();
    unbind();
  };
}

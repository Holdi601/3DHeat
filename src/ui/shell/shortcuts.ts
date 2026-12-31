/**
 * Every key the viewer answers to, in one table, and the one matcher every key
 * handler asks: `hit(id, ev)`. The keyboard overview (F1 or `?`) draws this
 * table, the command palette writes a command's key from it, the usage
 * statistics name a key press by it, and docs/keyboard-reference.md lists the
 * same. A handler never compares key codes of its own for a shortcut: it asks
 * whether the press is the shortcut `id`, so a key changed here is changed
 * everywhere and the overview cannot be out of date (shortcuts.test.ts checks
 * the handlers for stray codes).
 *
 * A key is written as its parts: modifiers first, then the key as printed on
 * a US keyboard (the overview shows the user's own layout). Alternatives are
 * separate combos. `1…5` is a run of digits.
 *
 * Where it works: each scope belongs to some workspaces (`SCOPE_PLACES`), and
 * a shortcut may narrow that (`places`). A key that types a character acts
 * only while the view has the focus, and none acts while typing in a box
 * (ui/viewKeys.ts).
 *
 * Actions: a handler may bind a shortcut's action (`bindActions`), so the
 * overview can run it from a click, and the quick wheel (`radial.ts`) can
 * offer the same actions by id.
 */

export type ShortcutScope =
  | 'shell'
  | 'view'
  | 'heat'
  | 'look'
  | 'camera'
  | 'parallel'
  | 'replay'
  | 'session'
  | 'marks'
  | 'volumes'
  | 'race'
  | 'tactics'
  | 'library'
  | 'dashboard'
  | 'globe';

/** Where keys are heard: the five workspaces, the Library over them, a dashboard window. */
export type Place = 'heat' | 'match' | 'race' | 'plan' | 'vehicle' | 'globe' | 'library' | 'dashboard';
export const PLACES: Place[] = ['heat', 'match', 'race', 'plan', 'vehicle', 'globe', 'library', 'dashboard'];

export interface Shortcut {
  /** Stable id; commands and the usage statistics refer to it. */
  id: string;
  scope: ShortcutScope;
  /** One or more combos, each a list of key caps. */
  keys: string[][];
  /** The message saying what it does (`shell.key.<id>` unless given). */
  label: string;
  /** Held down rather than pressed: the camera's flying keys and modifiers. */
  hold?: boolean;
  /** Shift held makes the step bigger (or takes the selection along) rather than being another key. */
  shiftBig?: boolean;
  /** Held, it keeps changing smoothly (a value key). */
  smooth?: boolean;
  /** Only under a condition, said by this message ("with something selected"); it then goes ahead of others on the key. */
  when?: string;
  /** Narrower than the scope's places. */
  places?: Place[];
  /**
   * The shortcuts this one goes ahead of on the same key or mouse action, on
   * purpose: an open window's `Esc` before the view's, a volume being drawn
   * before the pick card. Any other two on one press in one place are a
   * collision, and shortcuts.test.ts fails on it (FB12-I1).
   */
  over?: string[];
}

const ALL_3D: Place[] = ['heat', 'match', 'race', 'plan', 'vehicle'];

export const SCOPE_PLACES: Record<ShortcutScope, Place[]> = {
  shell: PLACES,
  view: ['heat', 'match'],
  heat: ['heat', 'match'],
  look: ALL_3D,
  camera: ALL_3D,
  parallel: ALL_3D,
  replay: ['heat', 'match'],
  session: ['heat', 'match', 'race'],
  // The marking tools: the same keys on every 3D tab (on the Tactics tab they pick the board's own).
  marks: ALL_3D,
  volumes: ['heat', 'match'],
  race: ['race'],
  tactics: ['plan'],
  library: ['library'],
  dashboard: ['dashboard'],
  globe: ['globe'],
};

type Opt = Partial<Pick<Shortcut, 'hold' | 'shiftBig' | 'smooth' | 'when' | 'places' | 'label' | 'over'>>;

const k = (id: string, scope: ShortcutScope, keys: string[][], o: Opt = {}): Shortcut => ({ id, scope, keys, label: `shell.key.${id}`, ...o });
const hold: Opt = { hold: true };
const NOT_PLAN: Place[] = ['heat', 'match', 'race', 'vehicle'];
const VALUE: Opt = { shiftBig: true, smooth: true };
/** The cut bar's keys are the new layout's: the classic one has its Slice panel. */
const CUT: Opt = { places: ['heat', 'match', 'plan'], when: 'shell.when.docks' };

export const SHORTCUTS: Shortcut[] = [
  // The shell: the same everywhere.
  k('sheet', 'shell', [['F1'], ['?']]),
  k('palette', 'shell', [['Ctrl', 'K'], ['F2']]),
  k('help', 'shell', [['Shift', 'F1']]),
  k('sidebar', 'shell', [['Ctrl', 'B']]),
  k('clean', 'shell', [['F4']], { places: ['heat', 'match', 'race', 'plan', 'vehicle', 'globe'] }),
  k('workspace', 'shell', [['Ctrl', 'Shift', '1…6']]),
  k('settings', 'shell', [['Ctrl', ',']]),
  k('library', 'shell', [['Ctrl', 'O']]),
  k('openFiles', 'shell', [['Ctrl', 'Shift', 'O']], { places: ['heat', 'match', 'race', 'plan', 'vehicle', 'globe'] }),
  // The assistant's last step (ui/assistant), while its page has the focus and there is a step to take back.
  k('askUndo', 'shell', [['Ctrl', 'Z']], { when: 'shell.when.askSteps', places: ALL_3D, over: ['markUndo', 'volUndo', 'undo'] }),
  k('close', 'shell', [['Esc']], { when: 'shell.when.overlay', over: ['clear', 'volCancel', 'cancel', 'libClear', 'dashBack', 'markOff'] }),

  // Flying (perspective).
  k('forward', 'camera', [['W'], ['↑']], hold),
  k('back', 'camera', [['S'], ['↓']], hold),
  k('left', 'camera', [['A'], ['←']], hold),
  k('right', 'camera', [['D'], ['→']], hold),
  k('up', 'camera', [['Space'], ['E']], hold),
  k('down', 'camera', [['Q']], hold),
  k('downAlt', 'camera', [['Z'], ['Ctrl']], { hold: true, when: 'shell.when.downKey' }),
  k('boost', 'camera', [['Shift']], hold),
  k('slow', 'camera', [['Alt']], hold),
  k('look', 'camera', [['Drag']]),
  // Ids stay as they were (the usage counts and the commands refer to them); the labels say what they do now.
  k('wheel', 'camera', [['Wheel']], { label: 'shell.key.zoom' }),
  k('flySpeed', 'camera', [['Ctrl', 'Wheel']]),
  k('lookAt', 'camera', [['Double-click']]),
  // The isometric, top and elevation views (parallel projections): a map's controls.
  k('isoPan', 'parallel', [['Drag'], ['Middle drag'], ['W'], ['A'], ['S'], ['D']], hold),
  k('isoTurn', 'parallel', [['Right drag']]),
  k('isoZoom', 'parallel', [['Wheel'], ['Pinch']], { label: 'shell.key.zoom' }),
  k('isoCut', 'parallel', [['Ctrl', 'Wheel']]),
  k('isoCentre', 'parallel', [['Double-click']]),
  k('isoTouch', 'parallel', [['Touch']]),

  // Camera views and framing, on every 3D workspace.
  k('frame', 'look', [['F']], { label: 'shell.key.frameAction' }),
  k('frameAll', 'look', [['Shift', 'F']]),
  k('resetView', 'look', [['R']], { places: NOT_PLAN }),
  k('topView', 'look', [['O']], { places: NOT_PLAN }),
  k('isoView', 'look', [['I']], { places: NOT_PLAN }),
  k('eyeLevel', 'look', [['Shift', 'G']]),
  k('copyPose', 'look', [['Shift', 'C']], { places: ['heat', 'match', 'race', 'plan'] }),
  k('goTo', 'look', [['G']], { places: ['heat', 'match', 'race', 'plan'] }),
  k('tactical', 'look', [['T']], { places: ['heat', 'match', 'race', 'plan'] }),
  k('radial', 'look', [['C'], ['Middle hold']], hold),

  // Time, on the heat and match views.
  k('play', 'view', [['K']]),
  k('playBack', 'view', [['J']]),
  k('playForward', 'view', [['L']]),
  k('stepBack', 'view', [[',']]),
  k('stepForward', 'view', [['.']]),
  k('stepBackBig', 'view', [['Alt', ',']]),
  k('stepForwardBig', 'view', [['Alt', '.']]),
  k('slower', 'view', [['Shift', ',']]),
  k('faster', 'view', [['Shift', '.']]),
  k('toStart', 'view', [['Home']]),
  k('toEnd', 'view', [['End']]),
  // Every view with events, not only the figure replay (ui/replay/eventStep.ts).
  // On the Race tab of the new layout to the next corner or mistake (ui/docks/lapStep.ts).
  k('nextEvent', 'view', [['PgDn']], { places: ['heat', 'match', 'race'] }),
  k('prevEvent', 'view', [['PgUp']], { places: ['heat', 'match', 'race'] }),
  k('clear', 'view', [['Esc']], { places: ['heat', 'match', 'race'] }),
  k('saveView', 'view', [['Y']]),
  k('goView', 'view', [['Alt', '1…3']]),
  k('noteHere', 'view', [['N']]),
  k('notesPanel', 'view', [['Shift', 'N']]),
  k('sections', 'view', [['Shift', '1…9']], { places: ['heat', 'match', 'race', 'vehicle'] }),

  // The heat: which, how it is shown, and its values.
  k('modes', 'heat', [['1'], ['2'], ['3'], ['4']]),
  k('display', 'heat', [['5'], ['6'], ['7'], ['8']]),
  k('radiusDown', 'heat', [['[']], VALUE),
  k('radiusUp', 'heat', [[']']], VALUE),
  k('maxHeatDown', 'heat', [['-']], VALUE),
  k('maxHeatUp', 'heat', [['=']], VALUE),
  k('minHeatDown', 'heat', [[';']], VALUE),
  k('minHeatUp', 'heat', [["'"]], VALUE),
  k('cullIn', 'heat', [['Alt', '[']], VALUE),
  k('cullOut', 'heat', [['Alt', ']']], VALUE),
  // The picture of the view (ui/docks/picture.ts): a text marked on the page is copied as ever.
  k('picture', 'look', [['Ctrl', 'C']], { when: 'shell.when.docksNoText' }),
  k('cullToggle', 'heat', [['\\']]),

  // The cut (ui/docks/cutKeys.ts): the key left of 1, whatever it prints.
  k('cutTap', 'view', [['`']], CUT),
  k('cutWheel', 'view', [['`', 'Wheel']], { ...CUT, hold: true, over: ['wheel', 'isoZoom', 'followZoom'] }),
  k('cutThick', 'view', [['`', 'Shift', 'Wheel']], { ...CUT, hold: true, over: ['seeThrough'] }),
  k('cutUp', 'view', [['Alt', 'PgUp']], CUT),
  k('cutDown', 'view', [['Alt', 'PgDn']], CUT),
  k('cutSelect', 'view', [['Shift', '`']], CUT),
  k('cutFollow', 'view', [['Ctrl', '`']], CUT),
  k('cutSide', 'view', [['\\']], { ...CUT, over: ['cullToggle'] }),
  k('cutPull', 'view', [['Alt', '[']], { ...CUT, over: ['cullIn'] }),
  k('cutPush', 'view', [['Alt', ']']], { ...CUT, over: ['cullOut'] }),

  // The row "On the map" of the new layout (ui/docks/mapRow.ts).
  k('rowNames', 'replay', [['Shift', 'L']], { when: 'shell.when.docksFigures' }),
  k('rowTrails', 'replay', [['Shift', 'T']], { when: 'shell.when.docksFigures' }),
  k('rowShots', 'replay', [['Shift', 'X']], { when: 'shell.when.docksFigures' }),
  k('rowSight', 'replay', [['Shift', 'R']], { when: 'shell.when.docksFigures' }),
  k('rowObjectives', 'replay', [['Shift', 'O']], { when: 'shell.when.docksFigures' }),

  // The figure replay.
  // Was B, which is Draw on every tab now (2026-12-20): Shift+M, "mark the moment".
  k('bookmark', 'replay', [['Shift', 'M']], { when: 'shell.when.figures' }),
  k('map', 'replay', [['M']], { when: 'shell.when.figures' }),
  k('followView', 'replay', [['V'], ['Shift', 'V']], { when: 'shell.when.figures' }),
  // The new layout's: V starts and stops following there, Shift+V is the next camera (ui/docks/FollowChip.tsx).
  k('followToggle', 'replay', [['V']], { when: 'shell.when.docksFigures', over: ['followView'] }),
  k('nextPlayer', 'replay', [['Shift', ']']], { when: 'shell.when.following', over: ['radiusUp'] }),
  k('prevPlayer', 'replay', [['Shift', '[']], { when: 'shell.when.following', over: ['radiusDown'] }),
  k('hud', 'replay', [['H']], { when: 'shell.when.figures' }),
  // Aim and shells (ui/salvo): each volley's aim, spread and landings in the view, off and on again.
  k('aimShells', 'replay', [['Shift', 'H']], { when: 'shell.when.figures' }),
  // Following a unit, the wheel brings the camera closer to it or further away instead of zooming at the pointer.
  k('followZoom', 'replay', [['Wheel']], { when: 'shell.when.following', over: ['wheel', 'isoZoom'] }),
  // And with Shift the circle that shows it through walls gets bigger or smaller (ui/replay/seeThrough.ts).
  k('seeThrough', 'replay', [['Shift', 'Wheel']], { when: 'shell.when.following', places: ['heat', 'match', 'race'] }),
  // A match of rounds (CS2, Siege): the buttons beside play (ui/match/Rounds.tsx). 1-8 are the heat's.
  k('nextRound', 'replay', [['0'], ['Shift', 'PgDn']], { when: 'shell.when.figures' }),
  k('prevRound', 'replay', [['9'], ['Shift', 'PgUp']], { when: 'shell.when.figures' }),
  k('replayRound', 'replay', [['Shift', 'Home']], { when: 'shell.when.figures' }),

  // Together: a multiplayer session.
  k('lookHere', 'session', [['P']], { when: 'shell.when.session' }),
  k('followMe', 'session', [['Shift', 'P']], { when: 'shell.when.session' }),
  // Was U, which is Measure on every tab now (2026-12-20). Esc also takes the camera back.
  k('stopFollow', 'session', [['Alt', 'U']], { when: 'shell.when.session' }),
  k('releaseAll', 'session', [['Shift', 'U']], { when: 'shell.when.session' }),

  // The marking tools, the same keys everywhere (docs/marking-tools.md): with or without a session. On the
  // Tactics tab the same keys pick the board's Draw, Note, Erase and Measure. Ids kept from the session's pin
  // and pen (X and Shift+X until 2026-12-20), so the usage counts go on.
  k('markDraw', 'marks', [['B']], { label: 'shell.key.markDrawShapes' }),
  k('markPin', 'marks', [['Shift', 'B']], { label: 'shell.key.markPinTool' }),
  k('markErase', 'marks', [['X']]),
  k('markMeasure', 'marks', [['U']]),
  k('markUndo', 'marks', [['Ctrl', 'Z']], { places: NOT_PLAN }),
  k('markRedo', 'marks', [['Ctrl', 'Y'], ['Ctrl', 'Shift', 'Z']], { places: NOT_PLAN }),
  k('markOff', 'marks', [['Esc']], { when: 'shell.when.markTool', places: NOT_PLAN, over: ['clear', 'volCancel'] }),

  // The volumes being drawn or picked.
  k('volFinish', 'volumes', [['Enter']], { when: 'shell.when.volume' }),
  k('volCancel', 'volumes', [['Esc']], { when: 'shell.when.volume', over: ['clear'] }),
  k('volPoint', 'volumes', [['Backspace']], { when: 'shell.when.volume' }),
  k('volUndo', 'volumes', [['Ctrl', 'Z']], { when: 'shell.when.volume', over: ['markUndo'] }),
  k('volRedo', 'volumes', [['Ctrl', 'Y'], ['Ctrl', 'Shift', 'Z']], { when: 'shell.when.volume', over: ['markRedo'] }),
  k('volRemove', 'volumes', [['Delete']], { when: 'shell.when.volume' }),
  k('volDuplicate', 'volumes', [['Ctrl', 'D']], { when: 'shell.when.volume' }),

  // Race analysis.
  k('racePlay', 'race', [['K']]),
  k('raceStart', 'race', [['Home']]),
  k('nextLap', 'race', [['0']], { when: 'shell.when.docks' }),
  k('prevLap', 'race', [['9']], { when: 'shell.when.docks' }),

  // The tactics board.
  // The board's tools by letter. The digits were its keys too until 2026-12-20; the digits are the heat's on
  // every tab now, and Draw, Erase and Measure are the marking keys (B, X, U), the same as on the other tabs.
  k('tools', 'tactics', [['V'], ['P'], ['L'], ['H'], ['O'], ['N']]),
  k('undo', 'tactics', [['Ctrl', 'Z']]),
  k('redo', 'tactics', [['Ctrl', 'Y'], ['Ctrl', 'Shift', 'Z']]),
  k('selectAll', 'tactics', [['Ctrl', 'A']]),
  k('finish', 'tactics', [['Enter']], { when: 'shell.when.drawing' }),
  k('cancel', 'tactics', [['Esc']]),
  k('undoPoint', 'tactics', [['Backspace']], { when: 'shell.when.drawing', over: ['remove'] }),
  k('remove', 'tactics', [['Delete'], ['Backspace']], { when: 'shell.when.selection' }),
  // One key steps the gizmo through move, turn and size: W / E / R (and Blender's G / R / S) took W, E, S
  // and G from flying, panning the top view and Go to whenever something was selected (FB12-I1, FB12-I2).
  k('gizmo', 'tactics', [['R']], { when: 'shell.when.selection', label: 'shell.key.gizmoCycle' }),
  k('rotateLeft', 'tactics', [[',']]),
  k('rotateRight', 'tactics', [['.']]),
  k('move', 'tactics', [['M']], { when: 'shell.when.selection' }),
  k('boardPlay', 'tactics', [['K']]),
  k('taskPicker', 'tactics', [['I']]),
  k('taskLegend', 'tactics', [['Shift', 'I']]),
  k('quickTask', 'tactics', [['Shift', '1…9']], { when: 'shell.when.selection' }),

  // The Library over the view.
  k('libMove', 'library', [['↑'], ['↓'], ['←'], ['→']], { shiftBig: true }),
  k('libRate', 'library', [['0…5']]),
  k('libPick', 'library', [['P']]),
  k('libReject', 'library', [['X']]),
  k('libUnflag', 'library', [['U']]),
  k('libGrid', 'library', [['G']]),
  k('libList', 'library', [['L']]),
  k('libGroups', 'library', [['M']]),
  k('libInfo', 'library', [['I']]),
  k('libOpen', 'library', [['Enter']]),
  k('libClear', 'library', [['Esc']]),
  k('libAll', 'library', [['Ctrl', 'A']]),
  k('libSearch', 'library', [['Ctrl', 'F']]),

  // A dashboard window.
  k('dashUndo', 'dashboard', [['Ctrl', 'Z']]),
  k('dashRedo', 'dashboard', [['Ctrl', 'Y'], ['Ctrl', 'Shift', 'Z']]),
  k('dashRemove', 'dashboard', [['Delete'], ['Backspace']], { when: 'shell.when.tile' }),
  k('dashDuplicate', 'dashboard', [['Ctrl', 'D']], { when: 'shell.when.tile' }),
  k('dashBack', 'dashboard', [['Esc']]),

  // The World map tab (src/globe/input.ts): the map views' keys and mouse, the free camera's up and down,
  // and the camera views' O, I, R, F and Shift+F - the same keys as on the other tabs (user 2026-12-20).
  k('globePan', 'globe', [['Drag'], ['Middle drag'], ['W'], ['A'], ['S'], ['D'], ['↑'], ['←'], ['↓'], ['→']], { hold: true, label: 'shell.key.isoPan' }),
  k('globeOrbit', 'globe', [['Right drag'], ['Shift', 'Drag']], { label: 'shell.key.globeOrbit' }),
  k('globeTilt', 'globe', [['Shift', 'W'], ['Shift', 'S'], ['Shift', '↑'], ['Shift', '↓']], { hold: true, label: 'shell.key.globeTilt' }),
  k('globeTurn', 'globe', [['Shift', 'A'], ['Shift', 'D'], ['Shift', '←'], ['Shift', '→']], { hold: true, label: 'shell.key.globeTurn' }),
  k('globeUp', 'globe', [['Space'], ['E']], { hold: true, label: 'shell.key.up' }),
  k('globeDown', 'globe', [['Q']], { hold: true, label: 'shell.key.down' }),
  k('globeZoom', 'globe', [['Wheel'], ['Pinch'], ['='], ['-']], { label: 'shell.key.globeZoom' }),
  k('globeCloser', 'globe', [['Double-click']], { label: 'shell.key.globeCloser' }),
  k('globeTop', 'globe', [['O']], { label: 'shell.key.globeTop' }),
  k('globeOblique', 'globe', [['I']], { label: 'shell.key.globeOblique' }),
  k('globeReset', 'globe', [['R']], { label: 'shell.key.globeReset' }),
  k('globeFrame', 'globe', [['F']], { label: 'shell.key.globeFrame' }),
  k('globePlay', 'globe', [['K']], { label: 'shell.key.play' }),
  k('globeEarth', 'globe', [['Shift', 'F']], { label: 'shell.key.globeEarth' }),
];

export const SCOPES: ShortcutScope[] = ['shell', 'look', 'view', 'heat', 'camera', 'parallel', 'replay', 'session', 'marks', 'volumes', 'race', 'tactics', 'library', 'dashboard', 'globe'];

const BY_ID = new Map(SHORTCUTS.map((s) => [s.id, s]));

/** A shortcut by id. */
export function shortcut(id: string): Shortcut | undefined {
  return BY_ID.get(id);
}

/** Where a shortcut works. */
export function placesOf(s: Shortcut): Place[] {
  return s.places ?? SCOPE_PLACES[s.scope];
}

/** A combo as text: "Ctrl+K". */
export function comboText(combo: string[]): string {
  return combo.join('+');
}

/** A shortcut's keys for a tooltip, from the table: "Ctrl+Y / Ctrl+Shift+Z". */
export function keyText(id: string): string {
  const s = BY_ID.get(id);
  if (!s) throw new Error(`no shortcut "${id}"`);
  return s.keys.map(comboText).join(' / ');
}

// ---------------------------------------------------------------- caps and codes

const NAMED: Record<string, string[]> = {
  '↑': ['ArrowUp'],
  '↓': ['ArrowDown'],
  '←': ['ArrowLeft'],
  '→': ['ArrowRight'],
  Space: ['Space'],
  Esc: ['Escape'],
  Enter: ['Enter', 'NumpadEnter'],
  Backspace: ['Backspace'],
  Delete: ['Delete'],
  Home: ['Home'],
  End: ['End'],
  PgUp: ['PageUp'],
  PgDn: ['PageDown'],
  Tab: ['Tab'],
  '[': ['BracketLeft'],
  ']': ['BracketRight'],
  '\\': ['Backslash'],
  ',': ['Comma'],
  '.': ['Period'],
  ';': ['Semicolon'],
  "'": ['Quote'],
  '-': ['Minus'],
  '=': ['Equal'],
  '/': ['Slash'],
  '`': ['Backquote'],
  // On their own, the modifiers are held keys (the camera's).
  Ctrl: ['ControlLeft'],
  Shift: ['ShiftLeft', 'ShiftRight'],
  Alt: ['AltLeft'],
};

/** Mouse and touch: in the table, never a key code. */
export const POINTER_CAPS = new Set(['Drag', 'Right drag', 'Middle drag', 'Middle hold', 'Wheel', 'Pinch', 'Double-click', 'Touch']);
const MODIFIERS = new Set(['Ctrl', 'Shift', 'Alt']);

/** The key codes a cap stands for; empty for a mouse action, `null` for a character matched by itself (`?`). */
export function capCodes(cap: string): string[] | null {
  if (POINTER_CAPS.has(cap)) return [];
  if (cap === '?') return null;
  const range = /^(\d)…(\d)$/.exec(cap);
  if (range) {
    const out: string[] = [];
    for (let d = Number(range[1]); d <= Number(range[2]); d++) out.push(`Digit${d}`);
    return out;
  }
  if (/^\d$/.test(cap)) return [`Digit${cap}`];
  if (/^[A-Z]$/.test(cap)) return [`Key${cap}`];
  if (/^F\d{1,2}$/.test(cap)) return [cap];
  return NAMED[cap] ?? [];
}

export interface Combo {
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  /** The key codes it answers to (the last cap). */
  codes: string[];
  /** A character it answers to whatever key makes it (`?`). */
  char?: string;
  /** A mouse or touch action. */
  pointer: boolean;
  /** The last cap is a modifier held on its own. */
  modifierOnly: boolean;
}

const parsed = new Map<string, Combo[]>();

/** A shortcut's combos, parsed. */
export function combosOf(s: Shortcut): Combo[] {
  let out = parsed.get(s.id);
  if (out) return out;
  out = s.keys.map((parts) => {
    const cap = parts[parts.length - 1];
    const mods = new Set(parts.slice(0, -1));
    const codes = capCodes(cap);
    return {
      ctrl: mods.has('Ctrl'),
      shift: mods.has('Shift'),
      alt: mods.has('Alt'),
      codes: codes ?? [],
      char: codes === null ? cap : undefined,
      pointer: parts.some((p) => POINTER_CAPS.has(p)),
      modifierOnly: MODIFIERS.has(cap) && parts.length === 1,
    };
  });
  parsed.set(s.id, out);
  return out;
}

type KeyLike = Pick<KeyboardEvent, 'code' | 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>;

/** Whether a combo is this key press: the key, and exactly its modifiers (Shift free where it only makes the step bigger). */
export function comboHits(c: Combo, ev: KeyLike, shiftBig = false): boolean {
  if (c.pointer || c.modifierOnly) return false;
  if ((ev.ctrlKey || ev.metaKey) !== c.ctrl || ev.altKey !== c.alt) return false;
  if (c.char !== undefined) return ev.key === c.char;
  if (!shiftBig && ev.shiftKey !== c.shift) return false;
  // The digits of the number pad count as the row's.
  const code = /^Numpad\d$/.test(ev.code) ? `Digit${ev.code.slice(6)}` : ev.code;
  return c.codes.includes(code);
}

/**
 * Which of the shortcut's combos this press is, or -1: the one question every
 * key handler asks of the table.
 */
export function hitIndex(id: string, ev: KeyLike): number {
  const s = BY_ID.get(id);
  if (!s) throw new Error(`no shortcut "${id}"`);
  const cs = combosOf(s);
  for (let i = 0; i < cs.length; i++) if (comboHits(cs[i], ev, s.shiftBig)) return i;
  return -1;
}

/** Whether this press is the shortcut `id`. */
export function hit(id: string, ev: KeyLike): boolean {
  return hitIndex(id, ev) >= 0;
}

/** The digit a press of a digit shortcut stands for (`1…9`, `0…5`), or NaN. */
export function digitOf(ev: Pick<KeyboardEvent, 'code'>): number {
  const m = /^(?:Digit|Numpad)(\d)$/.exec(ev.code);
  return m ? Number(m[1]) : NaN;
}

/** The key codes a held shortcut (the camera's) is held with. */
export function codesOf(id: string): string[] {
  const s = BY_ID.get(id);
  if (!s) throw new Error(`no shortcut "${id}"`);
  return combosOf(s).flatMap((c) => (c.pointer ? [] : c.codes));
}

/** The shortcuts heard at a place, in the table's order. */
export function shortcutsAt(place: Place): Shortcut[] {
  return SHORTCUTS.filter((s) => placesOf(s).includes(place));
}

/** The first shortcut at a place a key press is, or null (the usage statistics). */
export function shortcutAt(place: Place, ev: KeyLike): Shortcut | null {
  for (const s of shortcutsAt(place)) if (s.scope !== 'parallel' && combosOf(s).some((c) => comboHits(c, ev, s.shiftBig))) return s;
  return null;
}

// ---------------------------------------------------------------- actions

/** A shortcut's action; `arg` picks one of several where the shortcut has a run of keys (a heat mode, a board tool), from 0. */
export type ShortcutAction = (arg?: number) => void;

const actions = new Map<string, ShortcutAction>();

/**
 * The actions of some shortcuts, by id, for as long as their owner is there:
 * the overview runs them from a click, and the quick wheel offers them.
 * Returns their removal.
 */
export function bindActions(map: Record<string, ShortcutAction>): () => void {
  for (const [id, fn] of Object.entries(map)) {
    if (!BY_ID.has(id)) throw new Error(`no shortcut "${id}"`);
    actions.set(id, fn);
  }
  return () => {
    for (const [id, fn] of Object.entries(map)) if (actions.get(id) === fn) actions.delete(id);
  };
}

/** Whether the shortcut's action can be run from a click now. */
export function hasAction(id: string): boolean {
  return actions.has(id);
}

/** Runs a shortcut's action (`arg`: which of its run); false when nothing is bound for it now. */
export function runShortcut(id: string, arg?: number): boolean {
  const fn = actions.get(id);
  if (!fn) return false;
  fn(arg);
  return true;
}

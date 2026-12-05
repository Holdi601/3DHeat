/**
 * The debrief while it is open: the replay loaded (the app's dataset) read
 * into units, laid over the board's plan by the plan's debrief settings
 * (`Plan.debrief`, saved and shared with the plan), and the comparison and
 * its drawing on the board, worked out again whenever plan or settings
 * change. Each member of a session works it out from their own copy of the
 * replay; only the settings travel.
 */

import { create } from 'zustand';
import type { Dataset } from './types';
import { useStore } from './store';
import { setPlayExtent, usePlanStore } from './planStore';
import { compareDebrief, defaultOffset, replaySessions, replayUnits, suggestMatches, type DebriefResult, type ReplaySession, type ReplayUnit } from '../tactics/debrief';
import { debriefOverlay, type DebriefOverlay } from '../tactics/debriefOverlay';
import type { MatchHow, PlanDebrief } from '../tactics/debriefModel';
import { fogActive } from '../tactics/fog';

export interface DebriefState {
  /** Whether the debrief is shown on the board. */
  on: boolean;
  /** The replay read: which dataset and match, its units. */
  dataset: Dataset | null;
  session: number;
  sessions: ReplaySession[];
  units: ReplayUnit[];
  result: DebriefResult | null;
  overlay: DebriefOverlay | null;
  /** Why it cannot be shown: no replay loaded, another one than the plan's, nothing matched. */
  problem: 'noReplay' | 'otherReplay' | 'noMatch' | 'fog' | null;
  open: () => void;
  close: () => void;
  /** Lay the loaded replay (its match `session`) over the plan: matches suggested, the user's own picks kept. */
  start: (session?: number) => void;
  setMatch: (figure: string, unit: string) => void;
  setOffset: (seconds: number) => void;
  setTolerance: (metres: number | null) => void;
  /** Suggest the matches again, the user's own picks kept. */
  rematch: () => void;
  refresh: () => void;
}

function sessionOf(d: Dataset, deb: PlanDebrief | undefined): number {
  if (!deb?.session) return -1;
  return replaySessions(d).find((s) => s.label === deb.session)?.index ?? -1;
}

/** Whether the board's plan is under fog of war not yet lifted: the debrief waits for the after-action view. */
function fogged(): boolean {
  const p = usePlanStore.getState();
  return fogActive(p.full ?? p.plan);
}

export const useDebrief = create<DebriefState>((set, get) => ({
  on: false,
  dataset: null,
  session: -1,
  sessions: [],
  units: [],
  result: null,
  overlay: null,
  problem: null,
  open: () => {
    set({ on: true });
    get().refresh();
  },
  close: () => {
    setPlayExtent(0);
    set({ on: false, overlay: null });
  },
  start: (session) => {
    const d = useStore.getState().dataset;
    if (!d) return set({ problem: 'noReplay', on: true });
    if (fogged()) return set({ problem: 'fog', on: true });
    const board = usePlanStore.getState();
    const sessions = replaySessions(d);
    const s = session ?? (sessions.length > 1 ? sessions[sessions.length - 1].index : sessions[0].index);
    const units = replayUnits(d, s);
    const offset = defaultOffset(d, s);
    const keep = board.plan.debrief?.replay === d.name ? board.plan.debrief : null;
    const m = suggestMatches(board.plan, units, offset, keep);
    const label = sessions.find((x) => x.index === s)?.label ?? '';
    board.setDebrief({ replay: d.name, ...(label ? { session: label } : {}), offset: keep && (keep.session ?? '') === label ? keep.offset : offset, units: m.units, how: m.how, ...(keep?.tolerance ? { tolerance: keep.tolerance } : {}) });
    set({ on: true });
    get().refresh();
  },
  setMatch: (figure, unit) => {
    const deb = usePlanStore.getState().plan.debrief;
    if (!deb) return;
    const units = { ...deb.units };
    const how: Record<string, MatchHow> = { ...(deb.how ?? {}), [figure]: 'hand' };
    // A unit stands for one figure: whoever had it gives it up.
    if (unit)
      for (const [f, u] of Object.entries(units))
        if (u === unit && f !== figure) {
          units[f] = '';
          how[f] = 'hand';
        }
    units[figure] = unit;
    usePlanStore.getState().setDebrief({ ...deb, units, how });
  },
  setOffset: (seconds) => {
    const deb = usePlanStore.getState().plan.debrief;
    if (deb && Number.isFinite(seconds)) usePlanStore.getState().setDebrief({ ...deb, offset: seconds });
  },
  setTolerance: (metres) => {
    const deb = usePlanStore.getState().plan.debrief;
    if (!deb) return;
    const next = { ...deb };
    if (metres && metres > 0) next.tolerance = metres;
    else delete next.tolerance;
    usePlanStore.getState().setDebrief(next);
  },
  rematch: () => {
    const deb = usePlanStore.getState().plan.debrief;
    const { units } = get();
    if (!deb) return;
    const m = suggestMatches(usePlanStore.getState().plan, units, deb.offset, deb);
    usePlanStore.getState().setDebrief({ ...deb, units: m.units, how: m.how });
  },
  refresh: () => {
    if (!get().on) return;
    const plan = usePlanStore.getState().plan;
    const deb = plan.debrief;
    const d = useStore.getState().dataset;
    const none = { result: null, overlay: null } as const;
    if (!deb) {
      setPlayExtent(0);
      return set({ ...none, problem: d ? null : 'noReplay', dataset: d });
    }
    if (!d) {
      setPlayExtent(0);
      return set({ ...none, problem: 'noReplay', dataset: null });
    }
    if (d.name !== deb.replay) {
      setPlayExtent(0);
      return set({ ...none, problem: 'otherReplay', dataset: d });
    }
    if (fogged()) {
      setPlayExtent(0);
      return set({ ...none, problem: 'fog', dataset: d });
    }
    const st = get();
    const session = sessionOf(d, deb);
    const units = st.dataset === d && st.session === session && st.units.length ? st.units : replayUnits(d, session);
    const result = compareDebrief(plan, units, deb);
    const overlay = debriefOverlay(plan, units, deb, result);
    setPlayExtent(result.end);
    const matched = result.units.some((u) => u.unit);
    set({ dataset: d, session, sessions: replaySessions(d), units, result, overlay, problem: matched ? null : 'noMatch' });
  },
}));

// Worked out again when the plan, its debrief settings or the replay change - a moment after, so a run of edits is one.
let timer: ReturnType<typeof setTimeout> | null = null;
const later = () => {
  if (!useDebrief.getState().on) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    useDebrief.getState().refresh();
  }, 150);
};
usePlanStore.subscribe((s, prev) => {
  if (s.plan !== prev.plan || s.full !== prev.full) later();
});
useStore.subscribe((s, prev) => {
  if (s.dataset !== prev.dataset) later();
});

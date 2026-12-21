/**
 * The next and the previous event of the data played, wherever it is asked
 * for: Page Down and Page Up, the command palette, the quick wheel, a button
 * (`runShortcut('nextEvent')`, or `stepEvent` with the engine at hand). The
 * events are those the event list shows (its kinds, the match played). In the
 * figure replay the camera flies there unless it follows a unit; in a heat
 * view only the time moves, so the picture being compared stays where it is.
 */

import { soon } from '../../data/slices';
import { t } from '../../i18n';
import type { Engine } from '../../render/engine';
import type { Dataset } from '../../state/types';
import { useRaceStore } from '../../state/raceStore';
import { useReplayStore } from '../../state/replayStore';
import { useStore } from '../../state/store';
import { toast } from '../shell/kit';
import { defaultEventKinds, eventColumn, eventRows, eventRowsSteps, type EventRows } from './replayData';
import { flyTo } from './replayView';
import { jump } from '../docks/jump';
import { raceJump } from '../docks/lapStep';
import { useShell } from '../shell/shellStore';

/** Whether the data names events at all: cheap, from its columns. */
export function hasEvents(d: Dataset | null): boolean {
  return !!d?.time && !!eventColumn(d);
}

type Of = Pick<Dataset, 'time' | 'sessionId'>;

/** Whether event `i` is one the list shows, in the match played (`session` below 0: every match). */
const shown = (d: Of, ev: EventRows, kinds: Set<string>, session: number, i: number) =>
  kinds.has(ev.labels[i]) && (session < 0 || !d.sessionId || d.sessionId[ev.rows[i]] === session);

/** The first event row strictly after (or before) `at` of the kinds and match shown; -1 for none. */
export function eventRowNear(d: Of, ev: EventRows, kinds: Set<string>, session: number, at: number, forward: boolean): number {
  if (!d.time) return -1;
  if (forward) {
    for (let i = 0; i < ev.rows.length; i++) if (d.time[ev.rows[i]] > at + 0.05 && shown(d, ev, kinds, session, i)) return ev.rows[i];
  } else {
    for (let i = ev.rows.length - 1; i >= 0; i--) if (d.time[ev.rows[i]] < at - 0.05 && shown(d, ev, kinds, session, i)) return ev.rows[i];
  }
  return -1;
}

const kindsShown = (ev: EventRows) => new Set(useReplayStore.getState().eventKinds ?? defaultEventKinds(ev.labels));

/** The times of the events shown, in the match played, ascending. */
export function shownEventTimes(): number[] {
  const s = useStore.getState();
  const d = s.dataset;
  const ev = d?.time ? eventRows(d) : null;
  if (!d?.time || !ev) return [];
  const kinds = kindsShown(ev);
  const out: number[] = [];
  for (let i = 0; i < ev.rows.length; i++) if (shown(d, ev, kinds, s.team.session, i)) out.push(d.time[ev.rows[i]]);
  return out;
}

/**
 * Jumps to the next (or previous) event; false, having said so, when there is
 * none. The first time on some data the events are looked up between the
 * frames (`data/slices.ts`), so a press never holds one.
 */
export async function stepEvent(engine: Engine | null, forward: boolean): Promise<boolean> {
  // The race tab's go through its corners or mistakes.
  if (useRaceStore.getState().tab === 'race') return raceJump(engine, forward);
  const d = useStore.getState().dataset;
  if (!d) return false;
  // The docks' arrows go by the kind picked between them (ui/docks/jump.ts).
  if (useShell.getState().layout === 'docks') return jump(engine, forward);
  const found = d.time ? soon(eventRowsSteps, d) : { value: null };
  const ev = found instanceof Promise ? await found.then(() => eventRows(d)) : found.value;
  const s = useStore.getState();
  if (s.dataset !== d) return false;
  const row = ev ? eventRowNear(d, ev, kindsShown(ev), s.team.session, engine?.live.playhead ?? s.timeline.playhead, forward) : -1;
  if (row < 0 || !d.time) {
    toast(t('replay.events.noMore'), 'info', 1600, 'value');
    return false;
  }
  s.seek(d.time[row]);
  if (engine && s.mode === 'team' && useReplayStore.getState().follow === null) flyTo(engine, d, { x: d.px[row], y: d.py[row], z: d.pz[row] }, 220);
  return true;
}

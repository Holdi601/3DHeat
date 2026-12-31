/**
 * The team debrief (`src/teamwork`) in the shared view: that it is there, the finding or room picked in it, and the
 * paint on the floor. Each member measures its own copy of the match - the same match on the same level gives the same
 * findings -, so no finding travels, only which one is picked. The moment and the camera go with the clock and the
 * camera, as everywhere.
 */

import type { Engine } from '../render/engine';
import type { TeamDone } from '../teamwork/client';
import type { Finding } from '../teamwork/types';
import { useStore } from '../state/store';
import { clearTeamwork, runTeamwork, useTeamwork } from '../teamwork/client';
import { floorPicked, useTeamFloor } from '../teamwork/floorNow';
import { useTeamLines } from '../teamwork/lines';
import { teamDataThere } from '../teamwork/read';
import { findingOf, framing, showMarks } from '../ui/teamwork/shown';
import { useSessionStore } from './store';
import type { ViewSlice } from './viewSync';

interface Shown {
  there: boolean;
  picked: string | null;
  /** When it was, s: without the level, or on another one, another finding may be called so. */
  at: number | null;
  /** Looked at from above, the level cut open over it. */
  above: boolean;
  floor: boolean;
  side: number;
}

/** What the others look at, while this viewer has not measured it (yet). */
let waiting: Shown | null = null;
/** The last word put in, and what this viewer made of it: another level, or none, shows less - which is no change of its own. */
let said: { word: Shown; here: string } | null = null;
let engineOf: () => Engine | null = () => null;

/** The same finding, or none. */
function named(done: TeamDone | null, id: string | null, at: number | null): Finding | null {
  const f = done && id !== null ? findingOf(done, id) : null;
  return f && (at === null || Math.abs(f.t - at) < 0.5) ? f : null;
}

function now(): Shown {
  const { state, done, picked } = useTeamwork.getState();
  const f = named(done, picked, null);
  return { there: state === 'done', picked: f?.id ?? null, at: f ? Math.round(f.t * 100) / 100 : null, above: !!engineOf()?.subjectCut, floor: useTeamFloor.getState().on, side: useTeamFloor.getState().side };
}

/** Put in on the debrief measured here. */
function show(s: Shown): void {
  put(s);
  said = { word: s, here: JSON.stringify(now()) };
}

function put(s: Shown): void {
  const { done, picked } = useTeamwork.getState();
  if (!done) return;
  const f = named(done, s.picked, s.at);
  if (picked !== (f?.id ?? null)) {
    useTeamwork.setState({ picked: f?.id ?? null });
    if (f) showMarks(done, f);
    else {
      useTeamLines.getState().set(null);
      floorPicked(null);
    }
  }
  const engine = engineOf();
  if (engine) engine.subjectCut = f && s.above && done.report.basis.level ? framing(f).cut * done.upm : null;
  if (useTeamFloor.getState().on !== s.floor) useTeamFloor.setState({ on: s.floor });
  if (useTeamFloor.getState().side !== s.side && done.report.watch.some((w) => w.sides.includes(s.side))) useTeamFloor.setState({ side: s.side });
  engine?.invalidate(2);
}

let timer: ReturnType<typeof setTimeout> | undefined;
/** Measures here what the others look at; a moment later, once the match just loaded has settled. */
function measure(): void {
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (waiting && useTeamwork.getState().state === 'idle' && teamDataThere(useStore.getState().dataset)) void runTeamwork();
  }, 400);
}

useTeamwork.subscribe((s, p) => {
  if (s.state !== 'done' || p.state === 'done' || !waiting) return;
  const w = waiting;
  waiting = null;
  // Measured for oneself after the session: nobody else's word on it any more.
  if (useSessionStore.getState().state === 'joined') show(w);
});
useStore.subscribe((s, p) => {
  if (waiting && s.dataset !== p.dataset) measure();
});

const OF_ITS_OWN = /^[\w:.-]{1,80}$/;

export function teamworkSlice(engine: () => Engine | null): ViewSlice {
  engineOf = engine;
  return {
    key: 'teamwork',
    deps: () => [useTeamwork.getState().state === 'done', useTeamwork.getState().picked, !!engineOf()?.subjectCut, useTeamFloor.getState().on, useTeamFloor.getState().side, waiting],
    capture: () => {
      if (waiting) return waiting;
      const mine = now();
      return said?.here === JSON.stringify(mine) ? said.word : mine;
    },
    apply: (v) => {
      const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
      if (typeof o.there !== 'boolean') return;
      const s: Shown = {
        there: o.there,
        picked: typeof o.picked === 'string' && OF_ITS_OWN.test(o.picked) ? o.picked : null,
        at: typeof o.at === 'number' && Number.isFinite(o.at) ? o.at : null,
        above: o.above === true,
        floor: o.floor !== false,
        side: Number.isInteger(o.side) ? (o.side as number) : 0,
      };
      if (!s.there) {
        waiting = null;
        if (useTeamwork.getState().state !== 'idle') {
          put({ ...s, picked: null });
          clearTeamwork();
        }
        said = { word: s, here: JSON.stringify(now()) };
        return;
      }
      if (useTeamwork.getState().state === 'done') return show(s);
      waiting = s;
      measure();
    },
  };
}

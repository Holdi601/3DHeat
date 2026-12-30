/** Into the replay at a finding of the team debrief: its round, a little before the moment, its marks, and the camera. */

import type { Engine } from '../../render/engine';
import { useRaceStore } from '../../state/raceStore';
import { useReplayStore } from '../../state/replayStore';
import { useStore } from '../../state/store';
import type { TeamDone } from '../../teamwork/client';
import { useTeamwork } from '../../teamwork/client';
import { floorPicked } from '../../teamwork/floorNow';
import { teamLines, useTeamLines } from '../../teamwork/lines';
import { coloursOf } from '../../teamwork/paint';
import type { Finding, V3 } from '../../teamwork/types';
import { selectAndFollow } from '../replay/ReplayOverlay';
import { glideTo } from '../replay/replayView';
import { unitsOf } from '../replay/units';
import { labelsOf } from './say';

/** Seconds shown before the moment. */
const LEAD = 2;

export type TeamView = 'above' | 'eyes';

/** Where to look at a finding from above: the middle of what is drawn, how far off, and the height the level is cut at, m. */
export function framing(f: Finding): { at: V3; dist: number; cut: number; heading: [number, number] } {
  const pts: V3[] = f.marks.flatMap((m): V3[] => (m.kind === 'line' || m.kind === 'door' ? [m.a, m.b] : m.kind === 'path' ? m.points : m.kind === 'angle' ? [m.from, ...m.rim] : m.kind === 'number' ? [m.at] : m.kind === 'floor' ? m.box : []));
  if (!pts.length) pts.push(f.at);
  const lo = [0, 1, 2].map((k) => Math.min(...pts.map((p) => p[k])));
  const hi = [0, 1, 2].map((k) => Math.max(...pts.map((p) => p[k])));
  const at: V3 = [(lo[0] + hi[0]) / 2, lo[1], (lo[2] + hi[2]) / 2];
  const span = Math.hypot(hi[0] - lo[0], hi[2] - lo[2]);
  // Along the way they went or the line drawn, so the first in is the nearest.
  const x = at[0] - f.at[0];
  const z = at[2] - f.at[2];
  const d = Math.hypot(x, z);
  return { at, dist: Math.min(60, Math.max(8, span * 1.15)), cut: Math.max(f.at[1] + 2.2, hi[1] + 0.3), heading: d > 0.3 ? [x / d, z / d] : [0, -1] };
}

/** The level whole again, the marks gone. */
export function clearMarks(engine: Engine | null): void {
  useTeamLines.getState().set(null);
  floorPicked(null);
  useTeamwork.setState({ picked: null });
  if (engine) {
    engine.subjectCut = null;
    engine.invalidate(2);
  }
}

let timer = 0;

export function goTo(engine: Engine | null, done: TeamDone, f: Finding, view: TeamView): void {
  clearTimeout(timer);
  useTeamwork.setState({ picked: f.id });
  const go = () => {
    const s = useStore.getState();
    const d = s.dataset;
    if (!d?.time) return;
    const session = done.sessions[f.round] ?? -1;
    if (session >= 0 && s.team.session !== session) s.patchTeam({ session });
    s.patchTimeline({ mode: 'play' });
    s.setPlaying(false);
    s.seek(Math.max(d.timeRange[0], f.t0 - LEAD));
    useTeamLines.getState().set(teamLines(f, done.upm, coloursOf(done.report), labelsOf(done, f)));
    floorPicked(f);
    const replay = useReplayStore.getState();
    const person = done.source[f.people[0]] ?? -1;
    const index = unitsOf(d);
    const unit = person >= 0 ? index.units[index.personUnit[person]] : undefined;
    if (view === 'eyes' && unit) {
      if (engine) {
        engine.subjectCut = null;
        // Measured already: right from the first picture, before the page's own index of the level is there.
        if (done.report.basis.level) engine.floorHint = { d, m: done.report.basis.feet };
      }
      if (replay.followMode !== 'cockpit') replay.patchSaved({ followMode: 'cockpit' });
      selectAndFollow(unit, person);
    } else if (engine) {
      replay.stopFollow();
      const k = done.upm;
      const { at, dist, cut, heading } = framing(f);
      engine.subjectCut = done.report.basis.level ? cut * k : null;
      const down = (62 * Math.PI) / 180;
      const to = { x: heading[0] * Math.cos(down), y: -Math.sin(down), z: heading[1] * Math.cos(down) };
      glideTo(engine, { x: (at[0] - to.x * dist) * k, y: (at[1] - to.y * dist) * k, z: (at[2] - to.z * dist) * k }, to);
    }
    engine?.invalidate(2);
  };
  // Heat and race show no single moment of a match: the Match tab first, then there.
  const race = useRaceStore.getState();
  if (race.tab !== 'match' || useStore.getState().mode !== 'team') {
    if (race.tab !== 'match') race.setTab('match');
    else useStore.getState().setMode('team');
    timer = window.setTimeout(go, 150);
  } else go();
}

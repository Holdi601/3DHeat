import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../state/store';
import { useReplayStore } from '../../state/replayStore';
import { useEngine } from '../EngineContext';
import { autoBookmarksSteps, useBookmarkStore } from './bookmarks';
import { useSoon } from '../useSoon';
import { useRowsDataset } from './hooks';
import { goToBookmark } from './BookmarkPanel';
import { unitsOf } from './units';
import { useRounds } from '../match/Rounds';
import { useRoundStore } from '../../state/roundStore';
import { t } from '../../i18n';
import { abilityUsesSteps } from '../../match/abilityUses';
import { useTimes } from '../../match/abilityShown';
import { useInfluences } from '../influence/ShotInfluences';
import { influenceMarks } from '../../influence/store';
import './replay.css';

/** Half the scrubber's thumb: where the track's ends are inside the slider. */
const THUMB = 7;
/** What a round's events are drawn in: planted, defused, gone off. */
const TOLD = { plant: '#ffc53d', defuse: '#5fd38a', bomb: '#ff8a3c' } as const;
/** The followed or selected hero's abilities. */
const ABILITY = '#b58cff';
/** What helped (blue), hindered (vermillion) or both or unsaid (grey) the followed or selected unit: as the influence signs. */
const INFLUENCE = { up: '#56b4e9', down: '#d55e00', both: '#999' } as const;
/** How far from a mark (pixels) a click still finds it. */
const REACH = 5;

/**
 * Marks per pixel column: how many in each, as a density bar. `x(time)` the
 * column of a time; marks outside [0, w) are dropped.
 */
export function markColumns(
  times: ArrayLike<number>,
  w: number,
  x: (t: number) => number,
): Uint32Array {
  const out = new Uint32Array(Math.max(0, w));
  for (let i = 0; i < times.length; i++) {
    const c = Math.floor(x(times[i]));
    if (c >= 0 && c < w) out[c]++;
  }
  return out;
}

/** The marks the docks give: the stops of the kind the event arrows go through, and whether the round's own (the bomb) belong to it. */
export interface MarkStops {
  times: ArrayLike<number>;
  told: boolean;
}

/**
 * Marks on the timeline, as Tacview's: kills and deaths as a grey density
 * bar, the selected or followed unit's in blue, bookmarks (the recording's
 * and the viewer's) in red, that unit's abilities in violet along the lower edge. Data with rounds adds the bomb's plants (yellow),
 * defuses (green) and explosions (orange), and where each round starts when the
 * bar spans the whole match. One canvas, drawn again only when what it shows
 * changes - never for the playhead - so a hundred overlaid matches' marks
 * cost one draw. A click goes to the nearest mark. With `stops` (the docks)
 * the grey ones are those, in every view with a time.
 */
export function ReplayMarks({ range, stops }: { range: readonly number[]; stops?: MarkStops | null }) {
  const engine = useEngine();
  // Its rows only: the ground fit's new heights change no mark.
  const dataset = useRowsDataset();
  const mode = useStore((s) => s.mode);
  const session = useStore((s) => s.team.session);
  const list = useBookmarkStore((s) => s.list);
  const followUnit = useReplayStore((s) => s.followUnit);
  const selected = useReplayStore((s) => s.selected);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    useBookmarkStore.getState().open(dataset);
  }, [dataset]);
  const on = !!dataset?.time && (stops !== undefined || mode === 'team');
  const rounds = useRounds();
  const plan = rounds?.plan ?? null;
  const match = rounds?.match ?? null;
  const whole = useRoundStore((s) => s.whole) && !!rounds?.round;

  // What is drawn: every mark's time, the own unit's and the bookmarks apart.
  // Worked out between frames (`useSoon`): the bar shows once they are.
  const all = useSoon(autoBookmarksSteps, on && stops === undefined ? dataset : null);
  const uses = useSoon(abilityUsesSteps, on ? dataset : null);
  const influences = useInfluences(on ? dataset : null);
  const marks = useMemo(() => {
    if (!dataset || !on || (stops === undefined ? !all : !stops)) return null;
    const index = unitsOf(dataset);
    const mine = followUnit ?? selected;
    const other: number[] = [];
    const own: number[] = [];
    const recorded: number[] = [];
    const told: [number, string][] = [];
    const starts: number[] = [];
    // The whole match: every round's session of it; else the session played.
    const sessions = whole && plan && match ? new Set(match.rounds.map((id) => plan.rounds[id].session)) : null;
    if (plan && match)
      for (const id of match.rounds) {
        const r = plan.rounds[id];
        starts.push(r.start);
        if (stops && !stops.told) continue;
        if (whole || !plan.ownSessions || r.session === session) for (const m of r.marks) if (m.kind !== 'kill') told.push([m.time, TOLD[m.kind]]);
      }
    const abilitiesOf = () =>
      mine && uses
        ? useTimes(uses, (p) => index.units[index.personUnit[p]]?.key === mine)
            .filter(({ row }) => !dataset.sessionId || (sessions ? sessions.has(dataset.sessionId[row]) : session < 0 || dataset.sessionId[row] === session))
            .map((u) => u.time)
        : [];
    // What helped or hindered the followed or selected unit: where each that comes and goes began.
    const unit = mine ? index.units.find((u) => u.key === mine) : undefined;
    const helped = unit ? influenceMarks(influences, unit.persons, whole ? -1 : session) : [];
    if (stops) return { other: stops.times, own, recorded, told, abilities: abilitiesOf(), helped, starts: whole ? starts : [] };
    for (const m of all!) {
      if (m.kind === 'message') continue;
      if (dataset.sessionId && (sessions ? !sessions.has(dataset.sessionId[m.row]) : session >= 0 && dataset.sessionId[m.row] !== session)) continue;
      if (m.kind === 'bookmark') {
        recorded.push(m.time);
        continue;
      }
      const p = dataset.personId ? dataset.personId[m.row] : -1;
      if (mine && p >= 0 && index.units[index.personUnit[p]]?.key === mine) own.push(m.time);
      else other.push(m.time);
    }
    return { other, own, recorded, told, abilities: abilitiesOf(), helped, starts: whole ? starts : [] };
  }, [dataset, on, all, uses, stops, session, followUnit, selected, plan, match, whole, influences]);

  useEffect(() => {
    const c = canvas.current;
    if (!c || !on) return;
    return watchWidth(c, setWidth);
  }, [on]);

  const span = Math.max(1e-9, range[1] - range[0]);
  const x = (t: number) => THUMB + ((t - range[0]) / span) * (width - 2 * THUMB);

  useEffect(() => {
    const c = canvas.current;
    if (!c || !marks || !width) return;
    const dpr = window.devicePixelRatio || 1;
    const h = c.clientHeight;
    c.width = Math.round(width * dpr);
    c.height = Math.round(h * dpr);
    const g = c.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, h);
    // Everyone's kills and deaths: darker where there are more.
    const cols = markColumns(marks.other, width, x);
    let most = 1;
    for (const n of cols) if (n > most) most = n;
    // One colour, the alpha as a number: a colour text a column was read anew two thousand times in one frame.
    g.fillStyle = 'rgb(200, 205, 212)';
    for (let i = 0; i < cols.length; i++) {
      if (!cols[i]) continue;
      g.globalAlpha = 0.35 + 0.6 * Math.sqrt(cols[i] / most);
      g.fillRect(i, 0, 1, h - 3);
    }
    g.globalAlpha = 1;
    // A campaign series: the cut gaps between its sessions as dark bands, each session's start a light tick.
    if (dataset?.series)
      for (const [k, ss] of dataset.series.sessions.entries()) {
        if (k > 0) {
          const a = x(dataset.series.sessions[k - 1].end);
          g.fillStyle = 'rgba(10, 12, 16, 0.75)';
          g.fillRect(Math.round(a), 0, Math.max(1, Math.round(x(ss.start) - a)), h);
        }
        g.fillStyle = '#e8c35a';
        g.fillRect(Math.round(x(ss.start)), 0, 1, h);
      }
    // The rounds of a whole match: a light tick where each starts.
    g.fillStyle = 'rgba(232, 236, 242, 0.55)';
    for (const at of marks.starts) g.fillRect(Math.round(x(at)), 0, 1, h);
    g.fillStyle = '#6fb6ff';
    for (const t of marks.own) g.fillRect(Math.round(x(t)) - 1, 0, 2, h - 1);
    g.fillStyle = ABILITY;
    for (const t of marks.abilities) g.fillRect(Math.round(x(t)) - 1, h - 4, 2, 4);
    // Along the upper edge, as the abilities along the lower one.
    for (const m of marks.helped) {
      g.fillStyle = m.effect > 0 ? INFLUENCE.up : m.effect < 0 ? INFLUENCE.down : INFLUENCE.both;
      g.fillRect(Math.round(x(m.time)) - 1, 0, 2, 4);
    }
    for (const [at, color] of marks.told) {
      g.fillStyle = color;
      g.fillRect(Math.round(x(at)) - 2, 0, 4, h);
    }
    g.fillStyle = '#ff5a5a';
    for (const t of [...marks.recorded, ...list.map((b) => b.time)])
      g.fillRect(Math.round(x(t)) - 1, 0, 3, h);
    // `x` by the range and width it reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marks, list, width, range[0], range[1], dataset]);

  if (!on || !dataset) return null;
  return (
    <div className="replay-marks">
      <canvas
        ref={canvas}
        title={plan ? t('match.rounds.marks') : undefined}
        onClick={(e) => {
          if (!marks) return;
          const r = e.currentTarget.getBoundingClientRect();
          const px = e.clientX - r.left;
          // The viewer's bookmarks first: they bring their camera back.
          let best: { d: number; time: number; bookmark?: (typeof list)[number] } | null = null;
          for (const b of list) {
            const d = Math.abs(x(b.time) - px);
            if (d <= REACH && (!best || d < best.d)) best = { d, time: b.time, bookmark: b };
          }
          if (!best)
            for (const arr of [marks.recorded, marks.told.map((m) => m[0]), marks.own, marks.abilities, marks.other])
              for (let i = 0; i < arr.length; i++) {
                const time = arr[i];
                const d = Math.abs(x(time) - px);
                if (d <= REACH && (!best || d < best.d)) best = { d, time };
              }
          if (!best) return;
          if (best.bookmark && engine) goToBookmark(engine, dataset, best.bookmark);
          else useStore.getState().seek(best.time);
        }}
      />
    </div>
  );
}

/** Its first call comes with the first layout: read in the effect, the width laid the whole new panel out at once. */
function watchWidth(c: HTMLElement, say: (w: number) => void): () => void {
  const ro = new ResizeObserver(() => say(c.clientWidth));
  ro.observe(c);
  return () => ro.disconnect();
}

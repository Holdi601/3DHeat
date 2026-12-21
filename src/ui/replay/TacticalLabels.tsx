import { useEffect, useRef } from 'react';
import { useStore } from '../../state/store';
import { useReplayStore, type Scope } from '../../state/replayStore';
import { useAnimationFrame, useEngine } from '../EngineContext';
import { labelsFrom, labelsWanted, type WorldLabel } from '../../session/videoLabels';
import { axesOfTrack, bodyDirection, locksAt } from '../../render/tactical';
import { unitsOf } from './units';
import { unitCategory } from './objectType';
import { unitsPerMetre } from './replayData';
import { formatValue } from './fields';
import { t } from '../../i18n';
import type { Dataset } from '../../state/types';
import './replay.css';
import { unitPrefs } from '../../state/unitsStore';
import { runSliced } from '../../render/inspector';
import { activeExchanges, engagedTracks, engagementsOf, exchangeSpan } from './engagements';
import { nativeLabels } from '../../render/native/labels/layer';

/** Most engagement lines drawn at once: the nearest pairs first. */
const MAX_LINES = 60;

const fixedCache = new WeakMap<Dataset, Set<number>>();

/** Tracks that are no one to engage: the recording's own events, navaids, bullseyes, waypoints and other static markers. */
function markers(d: Dataset): Set<number> {
  let out = fixedCache.get(d);
  if (out) return out;
  out = new Set<number>();
  d.personLabels.forEach((l, p) => {
    if (l === '(recording)') out!.add(p);
  });
  const type = d.attrs.find((a) => a.kind === 'category' && /^type$/i.test(a.name.trim()));
  if (type?.categories && d.personId) {
    const fixed = type.categories.map((c) => /navaid|bullseye|waypoint|static/i.test(c));
    const ids = type.data as Uint32Array;
    for (let r = 0; r < d.count; r++) if (fixed[ids[r]]) out.add(d.personId[r]);
  }
  fixedCache.set(d, out);
  return out;
}

/**
 * Words over the tactical display's lines: each lock line's target and range
 * (Tacview's lock labels), and the multiple-engagement lines - from each unit
 * in scope to every opponent within the set range, with the range on each.
 */
export function TacticalLabels() {
  const engine = useEngine();
  const dataset = useStore((s) => s.dataset);
  const aids = useReplayStore((s) => s.aids);
  const root = useRef<HTMLDivElement>(null);
  const lines = useRef<SVGPathElement>(null);
  const soft = useRef<SVGPathElement>(null);
  const pool = useRef<HTMLDivElement[]>([]);
  const on = !!engine && !!dataset && ((aids.lockLabels && aids.locks !== 'off') || aids.engagements !== 'off');
  // Off or gone: the engine need not place the engaged tracks any more.
  useEffect(() => {
    if (!on) engagedTracks.clear();
    return clearEngaged;
  }, [on]);

  useAnimationFrame(() => {
    const host = root.current;
    if (!engine || !dataset || !host) return;
    const r = useReplayStore.getState();
    const k = unitsPerMetre(dataset);
    const index = unitsOf(dataset);
    const W = engine.viewSize()[0];
    const H = engine.viewSize()[1];
    const tracks = engine.liveTracks;
    const pos = new Map<number, (typeof tracks)[number]>();
    for (const tr of tracks) pos.set(tr.person, tr);
    const selected = new Set<number>();
    if (r.follow !== null) selected.add(r.follow);
    if (r.targetPerson !== null) selected.add(r.targetPerson);
    if (r.pair) for (const p of r.pair) selected.add(p);
    const unitOf = (person: number) => index.units[index.personUnit[person]];
    const inScope = (s: Scope, person: number) => {
      if (s === 'off') return false;
      if (s === 'all') return true;
      const u = unitOf(person);
      if (s === 'selected') return selected.has(person) || (!!u && u.key === r.selected);
      return !!u && unitCategory(dataset, u) === s;
    };
    const texts: { x: number; y: number; s: string; cls: string; w: [number, number, number] }[] = [];
    // The lines' ends in the world, for the native viewport (`labels/layer.ts`).
    const hard: number[] = [];
    const softPts: number[] = [];
    // The lines for members watching as video, anchored in the world (`videoLabels.ts`).
    const said: WorldLabel[] = [];
    const wanted = labelsWanted();
    const lineOf = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }, soft: boolean) => {
      if (wanted) said.push({ p: [a.x, a.y, a.z], q: [b.x, b.y, b.z], t: '', g: '', k: '', st: soft ? { stroke: '#ffb347', width: '1', dash: '2 4' } : { stroke: '#ffb347', width: '1.5' } });
    };
    const mid = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): [number, number, number] => [(a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2];
    const project = (p: { x: number; y: number; z: number }) => engine.project(p.x, p.y, p.z);
    const visible = (p: { x: number; y: number } | null): p is { x: number; y: number } => !!p && p.x > -20 && p.y > -20 && p.x < W + 20 && p.y < H + 20;
    const range = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) / k;

    // ---- lock labels: the target's name and range, along the line toward it
    if (aids.lockLabels && aids.locks !== 'off') {
      for (const tr of tracks) {
        if (!inScope(aids.locks, tr.person) || tr.row < 0) continue;
        const lock = locksAt(dataset, tr.row);
        if (!lock) continue;
        if (lock.persons.length) {
          for (const p of lock.persons) {
            const q = pos.get(p);
            if (!q) continue;
            const w = { x: tr.x + (q.x - tr.x) * 0.62, y: tr.y + (q.y - tr.y) * 0.62, z: tr.z + (q.z - tr.z) * 0.62 };
            const at = project(w);
            const s = t('replay.aids.lockLabel', { name: unitOf(p)?.name ?? '?', range: formatValue('distance', range(tr, q), unitPrefs()) });
            if (wanted) said.push({ p: [w.x, w.y, w.z], t: s, g: 'replay-tactical', k: 'replay-lock', tf: 'translate(-50%, -50%)' });
            if (!visible(at)) continue;
            texts.push({ x: at.x, y: at.y, s, cls: 'replay-lock', w: [w.x, w.y, w.z] });
          }
        } else if (lock.range > 0) {
          // Locked along angles only: the range at the line's end.
          const dir = bodyDirection(axesOfTrack(tr), lock.az, lock.el);
          const L = lock.range * k;
          const w = { x: tr.x + dir[0] * L, y: tr.y + dir[1] * L, z: tr.z + dir[2] * L };
          const at = project(w);
          const s = t('replay.aids.lockLabel', { name: '—', range: formatValue('distance', lock.range, unitPrefs()) });
          if (wanted) said.push({ p: [w.x, w.y, w.z], t: s, g: 'replay-tactical', k: 'replay-lock', tf: 'translate(-50%, -50%)' });
          if (visible(at)) texts.push({ x: at.x, y: at.y, s, cls: 'replay-lock', w: [w.x, w.y, w.z] });
        }
      }
    }

    // ---- engagement lines by exchange: a pair that fought, from before its first contact to after its last
    let d = '';
    let dSoft = '';
    if (aids.engagements !== 'off' && aids.engageBy === 'exchange') {
      const e = engagementsOf(dataset, (g) => runSliced(g, () => false, undefined, 6));
      const now = engine.live.playhead;
      const on = e ? activeExchanges(e, now, aids.engageBefore, aids.engageAfter) : [];
      engagedTracks.clear();
      for (const { x } of on.slice(0, MAX_LINES * 2)) {
        engagedTracks.add(x.a);
        engagedTracks.add(x.b);
      }
      let drawn = 0;
      for (const { x, phase } of on) {
        if (drawn >= MAX_LINES) break;
        if (!inScope(aids.engagements, x.a) && !inScope(aids.engagements, x.b)) continue;
        const a = pos.get(x.a);
        const b = pos.get(x.b);
        if (!a || !b) continue;
        const [, end0] = exchangeSpan(x, aids.engageBefore, aids.engageAfter);
        const cut0 = phase === 'tail' && x.reason !== 'contact' && x.hardEnd <= x.t1 + aids.engageAfter && end0 - now < 3;
        if (wanted) {
          lineOf(a, b, phase !== 'fight');
          said.push({ p: mid(a, b), t: cut0 ? t(`analysis.engage.end.${x.reason}`, { name: unitOf(x.by)?.name ?? '?' }) : formatValue('distance', range(a, b), unitPrefs()), g: 'replay-tactical', k: cut0 ? 'replay-engage end' : 'replay-engage', tf: 'translate(-50%, -50%)' });
        }
        const pa = project(a);
        const pb = project(b);
        if (!pa || !pb) continue;
        drawn++;
        const seg = `M${pa.x.toFixed(1)},${pa.y.toFixed(1)}L${pb.x.toFixed(1)},${pb.y.toFixed(1)}`;
        if (phase === 'fight') {
          d += seg;
          hard.push(a.x, a.y, a.z, b.x, b.y, b.z);
        } else {
          dSoft += seg;
          softPts.push(a.x, a.y, a.z, b.x, b.y, b.z);
        }
        const m2 = { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 };
        if (!visible(m2)) continue;
        const [, end] = exchangeSpan(x, aids.engageBefore, aids.engageAfter);
        // Past the last contact and cut short by one side leaving: say why.
        const cut = phase === 'tail' && x.reason !== 'contact' && x.hardEnd <= x.t1 + aids.engageAfter && end - now < 3;
        texts.push({
          x: m2.x,
          y: m2.y,
          s: cut ? t(`analysis.engage.end.${x.reason}`, { name: unitOf(x.by)?.name ?? '?' }) : formatValue('distance', range(a, b), unitPrefs()),
          cls: cut ? 'replay-engage end' : 'replay-engage',
          w: mid(a, b),
        });
      }
    }
    else if (engagedTracks.size) engagedTracks.clear();
    // ---- multiple engagements: each unit in scope to every opponent in range
    if (aids.engagements !== 'off' && aids.engageBy === 'range') {
      const pairs: { a: (typeof tracks)[number]; b: (typeof tracks)[number]; dist: number }[] = [];
      const seen = new Set<string>();
      const fixed = markers(dataset);
      for (const a of tracks) {
        if (fixed.has(a.person)) continue;
        const ua = unitOf(a.person);
        if (!ua || ua.team < 0 || ua.kind === 'weapon' || !inScope(aids.engagements, a.person)) continue;
        for (const b of tracks) {
          const ub = unitOf(b.person);
          if (!ub || ub.team < 0 || ub.team === ua.team || ub.kind === 'weapon' || fixed.has(b.person)) continue;
          const key = a.person < b.person ? `${a.person}:${b.person}` : `${b.person}:${a.person}`;
          if (seen.has(key)) continue;
          const dist = range(a, b);
          if (dist > aids.engagementRange) continue;
          seen.add(key);
          pairs.push({ a, b, dist });
        }
      }
      pairs.sort((x, y) => x.dist - y.dist);
      for (const { a, b, dist } of pairs.slice(0, MAX_LINES)) {
        if (wanted) {
          lineOf(a, b, true);
          said.push({ p: mid(a, b), t: formatValue('distance', dist, unitPrefs()), g: 'replay-tactical', k: 'replay-engage', tf: 'translate(-50%, -50%)' });
        }
        const pa = project(a);
        const pb = project(b);
        if (!pa || !pb) continue;
        dSoft += `M${pa.x.toFixed(1)},${pa.y.toFixed(1)}L${pb.x.toFixed(1)},${pb.y.toFixed(1)}`;
        softPts.push(a.x, a.y, a.z, b.x, b.y, b.z);
        const m2 = { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 };
        if (visible(m2)) texts.push({ x: m2.x, y: m2.y, s: formatValue('distance', dist, unitPrefs()), cls: 'replay-engage', w: mid(a, b) });
      }
    }
    lines.current?.setAttribute('d', d);
    soft.current?.setAttribute('d', dSoft);
    if (lines.current) nativeLabels.segments(lines.current, hard);
    if (soft.current) nativeLabels.segments(soft.current, softPts);
    if (wanted) labelsFrom('tactical', said);

    // ---- the words, from a pool
    if (pool.current[0] && pool.current[0].parentNode !== host) pool.current = [];
    const nodes = pool.current;
    while (nodes.length < texts.length) {
      const el = document.createElement('div');
      host.appendChild(el);
      nodes.push(el);
    }
    nodes.forEach((el, i) => {
      const tx = texts[i];
      if (!tx) {
        if (el.style.display !== 'none') el.style.display = 'none';
        return;
      }
      el.style.display = '';
      if (el.className !== tx.cls) el.className = tx.cls;
      if (el.textContent !== tx.s) el.textContent = tx.s;
      el.style.transform = `translate(${tx.x.toFixed(1)}px, ${tx.y.toFixed(1)}px) translate(-50%, -50%)`;
      nativeLabels.anchor(el, tx.w[0], tx.w[1], tx.w[2]);
    });
  }, on);

  if (!on) return null;
  return (
    <div className="replay-tactical" ref={root}>
      <svg className="replay-pair">
        <path ref={lines} className="replay-engage-line" />
        <path ref={soft} className="replay-engage-line soft" />
      </svg>
    </div>
  );
}

const clearEngaged = () => engagedTracks.clear();

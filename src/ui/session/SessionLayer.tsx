/**
 * The session over the view: the other members' cameras (a frustum, a dot
 * and a name where each one is, and their pointer), the marks, the "look
 * here" requests, following, and the panel. The drawing is SVG updated in
 * its own animation frame and only when the camera or a presence changed,
 * never through React and never touching the engine's frame.
 */

import { matchesOf } from '../../match/matches';
import { useEffect, useRef, useState } from 'react';
import { list, t, useLang } from '../../i18n';
import type { Engine } from '../../render/engine';
import { session } from '../../session/client';
import { startAppHosting } from '../../session/appHosting';
import { registerBuiltInDocs } from '../../session/docs';
import { browserKey, eraseAll, eraseMine, isMine, useMarks } from '../../session/marks';
import { MarksOverlay } from '../marks/MarksOverlay';
import { applyPose, cameraSig, followK, glideTo, presence, presenceClock, presenceMoving, sameSig, shownCursor, shownPose } from '../../session/presence';
import { autosave } from '../../session/sessionFile';
import { INFO_NOTICES, useSessionStore, type LookRequest } from '../../session/store';
import { raceClock, useRaceStore } from '../../state/raceStore';
import { useStore } from '../../state/store';
import { startSceneFrame } from '../../state/sceneFrame';
import { startLevelFit } from '../../state/levelFit';
import { filterGaps, SLICE_WORDS, type FilterGap } from '../../session/viewSlices';
import { useColumnStore } from '../../data/columnStore';
import { useMemberRoom, useRoom } from '../../session/room';
import { Icon } from '../shell/Icon';
import { usePlanStore } from '../../state/planStore';
import { useReplayStore } from '../../state/replayStore';
import { useInsightHighlight } from '../../insights/highlight';
import { applyLive, liveBoardActive } from '../../tactics/live';
import { posesAt } from '../../tactics/plan';
import { useCinema } from '../insights/cinemaStore';
import { useAnimationFrame, useEngine } from '../EngineContext';
import { toast } from '../shell/kit';
import { chooseSessionFile, openChosen, SessionPanel } from './SessionPanel';
import { readAutosave } from '../../session/sessionFile';
import { restoreSession } from '../../session/sessionOpen';
import { urlIntent } from './sessionUrl';
import { registerRoomDoc } from '../../session/room';
import { RoomPrompts } from './RoomPrompts';
import { VideoLabels } from './VideoLabels';
import { startLabelSender } from '../../session/videoLabels';
import { startVideoGate } from '../../session/videoGate';
import { useVideoAuto } from './VideoSection';
import './session.css';
import { nativeLabels } from '../../render/native/labels/layer';
import { cameraHandAt } from '../../render/camera';
import { formatLength } from '../../render/measure';
import { liveRulers, rulerMetres, useLiveRulers } from '../../session/measureLive';
import { freesCamera, handTookCamera } from '../../session/followFree';
import { typing } from '../viewKeys';
import { askAgain, outHeld, useGoesOut } from '../../session/goesOut';
import { globeOwnChange, globePointers, mirrorGlobe, releaseGlobe, useGlobeHeld } from '../../session/globeLive';
import { globeView } from '../../globe/viewShare';
import { leaderFollow, mirrorLeader, ownChange, useLiveFollows } from '../../session/followLive';
import { useDetailDistance } from '../../figures/detailDistance';

type V3 = { x: number; y: number; z: number };
const SVG = 'http://www.w3.org/2000/svg';

/** A member's colour, the same in every viewer. */
export function memberColor(id: number): string {
  return `hsl(${(id * 137.508) % 360} 85% 62%)`;
}

const add = (a: V3, b: V3, k = 1): V3 => ({ x: a.x + b.x * k, y: a.y + b.y * k, z: a.z + b.z * k });
const cross = (a: V3, b: V3): V3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const norm = (a: V3): V3 => {
  const l = Math.hypot(a.x, a.y, a.z) || 1;
  return { x: a.x / l, y: a.y / l, z: a.z / l };
};

interface PeerEls {
  g: SVGGElement;
  frustum: SVGPathElement;
  dot: SVGCircleElement;
  label: SVGTextElement;
  /** The pointer in the world: the ray from their camera, a ring on what it hit, a stalk and the name. */
  ray: SVGPathElement;
  ring: SVGPathElement;
  stalk: SVGPathElement;
  tip: SVGCircleElement;
  cursorLabel: SVGTextElement;
}

function makePeer(svg: SVGSVGElement, color: string): PeerEls {
  const g = document.createElementNS(SVG, 'g');
  g.setAttribute('class', 'peer');
  g.style.setProperty('--c', color);
  const el = <K extends 'path' | 'circle' | 'text'>(tag: K, cls: string) => {
    const e = document.createElementNS(SVG, tag);
    e.setAttribute('class', cls);
    return e;
  };
  const frustum = el('path', 'peer-frustum');
  const dot = el('circle', 'peer-dot');
  dot.setAttribute('r', '5');
  const label = el('text', 'peer-label');
  const ray = el('path', 'peer-ray');
  const ring = el('path', 'peer-ring');
  const stalk = el('path', 'peer-stalk');
  const tip = el('circle', 'peer-tip');
  tip.setAttribute('r', '3.5');
  const cursorLabel = el('text', 'peer-label small');
  const pointer = document.createElementNS(SVG, 'g');
  pointer.setAttribute('class', 'peer-pointer');
  pointer.append(ray, ring, stalk, tip, cursorLabel);
  g.append(frustum, dot, label, pointer);
  svg.appendChild(g);
  return { g, frustum, dot, label, ray, ring, stalk, tip, cursorLabel };
}

/** A board figure where this viewer draws it now (a drag elsewhere included): for the smoke test (tools/smoke-session-cross.mjs). */
function boardShown(id: string): { x: number; y: number; z: number } | null {
  const s = usePlanStore.getState();
  const poses = posesAt(s.plan, s.step, 0);
  applyLive(poses, s.step);
  const p = poses.get(id);
  return p ? { x: p.x, y: p.y, z: p.z } : null;
}

/** A pointer left still this long fades out, ms. */
const POINTER_STILL_MS = 5000;
/** Another member's camera this close to this viewer's is not drawn; it fades in over twice this, metres. */
const MARKER_NEAR_M = 5;

/** The other members' cameras and pointers over the view. */
function PresenceOverlay({ engine }: { engine: Engine }) {
  const svg = useRef<SVGSVGElement>(null);
  const els = useRef(new Map<number, PeerEls>());
  const last = useRef<{ sig: number[] | null; v: number; fade: number }>({ sig: null, v: -1, fade: 0 });
  const joined = useSessionStore((s) => s.state === 'joined');
  useLang();
  // Who shares this viewer's place, their cameras not drawn (see below).
  const [here, setHere] = useState('');
  const hereRef = useRef('');
  useAnimationFrame(() => {
    // A figure another member drags on the tactics board glides: the board is drawn every frame meanwhile.
    if (liveBoardActive()) engine.invalidate(1);
    const root = svg.current;
    if (!root) return;
    const sig = cameraSig(engine);
    // A still pointer fades: the overlay looks again every half second for it.
    const fade = Math.floor(performance.now() / 500);
    // A peer's camera eased on between its frames (shownPose) is drawn every frame until it rests.
    if (sameSig(last.current.sig, sig) && last.current.v === presenceClock.v && last.current.fade === fade && !presenceMoving()) return;
    last.current = { sig, v: presenceClock.v, fade };
    const st = useSessionStore.getState();
    const tab = useRaceStore.getState().tab;
    const me = engine.cameraPose().position;
    const now = performance.now();
    if (els.current.size && els.current.values().next().value?.g.parentNode !== root) els.current.clear();
    const seen = new Set<number>();
    const sharing: string[] = [];
    const xy = (q: { x: number; y: number }) => `${q.x.toFixed(1)} ${q.y.toFixed(1)}`;
    for (const [id, p] of presence) {
      // Only those in the same workspace: a board's camera means nothing over a heatmap.
      if (p.tab && p.tab !== tab) continue;
      seen.add(id);
      let e = els.current.get(id);
      if (!e) {
        e = makePeer(root, memberColor(id));
        els.current.set(id, e);
      }
      const name = st.members.find((m) => m.id === id)?.name ?? '';
      const sp = shownPose(id, now) ?? p.pose;
      const pos = sp.position;
      const f = norm(sp.forward);
      // A camera at this viewer's own place (sharing the view: following them or the same unit, looking where
      // they look) is not drawn: in front of the eye and behind it by turns it flickered through the view. It
      // fades out within a few metres, and its name goes to the "here with you" line instead.
      const near = Math.hypot(pos.x - me.x, pos.y - me.y, pos.z - me.z);
      const shown = st.followPeer === id ? 0 : Math.max(0, Math.min(1, (near - MARKER_NEAR_M) / (2 * MARKER_NEAR_M)));
      const op = shown >= 1 ? '' : shown.toFixed(2);
      if (e.frustum.style.opacity !== op) e.frustum.style.opacity = e.dot.style.opacity = e.label.style.opacity = op;
      if (shown < 0.5 && name) sharing.push(name);
      // A frustum of a size that reads from here: a tenth of the distance to it.
      const d = Math.max(0.5, Math.hypot(pos.x - me.x, pos.y - me.y, pos.z - me.z) * 0.1);
      let right = cross(f, { x: 0, y: 1, z: 0 });
      if (Math.hypot(right.x, right.y, right.z) < 1e-4) right = { x: 1, y: 0, z: 0 };
      right = norm(right);
      const up = norm(cross(right, f));
      const hh = Math.tan(((p.pose.fov || 60) * Math.PI) / 360) * d;
      const hw = hh * (p.pose.aspect || 1.6);
      const c = add(pos, f, d);
      const corners = [add(add(c, right, -hw), up, hh), add(add(c, right, hw), up, hh), add(add(c, right, hw), up, -hh), add(add(c, right, -hw), up, -hh)];
      const apex = engine.project(pos.x, pos.y, pos.z);
      const cs = corners.map((q) => engine.project(q.x, q.y, q.z));
      let path = '';
      if (apex && cs.every(Boolean)) {
        const pts = cs as { x: number; y: number }[];
        for (const q of pts) path += `M${xy(apex)}L${xy(q)}`;
        path += `M${pts.map(xy).join('L')}Z`;
      }
      e.frustum.setAttribute('d', path);
      // Drawn by the native viewport where it draws the world (`labels/layer.ts`).
      if (path) nativeLabels.segments(e.frustum, [...corners.flatMap((k) => [pos.x, pos.y, pos.z, k.x, k.y, k.z]), ...corners.flatMap((k, i) => { const n = corners[(i + 1) % 4]; return [k.x, k.y, k.z, n.x, n.y, n.z]; })]);
      else nativeLabels.segments(e.frustum, []);
      if (apex) {
        e.dot.setAttribute('cx', apex.x.toFixed(1));
        e.dot.setAttribute('cy', apex.y.toFixed(1));
        e.label.setAttribute('x', (apex.x + 8).toFixed(1));
        e.label.setAttribute('y', (apex.y - 8).toFixed(1));
        if (e.label.textContent !== name) e.label.textContent = name;
        e.dot.style.display = e.label.style.display = '';
        nativeLabels.anchor(e.dot, pos.x, pos.y, pos.z);
        nativeLabels.anchor(e.label, pos.x, pos.y, pos.z);
      } else {
        e.dot.style.display = e.label.style.display = 'none';
      }
      // The pointer as a point in the world: a ring lying on what the ray hit, sized
      // for this viewer's distance so it reads at any zoom, a stalk up from it with the
      // name on top, and the ray from their camera to it.
      const q = shownCursor(id, now);
      const tip = q ? engine.project(q.x, q.y, q.z) : null;
      const pointer = e.tip.parentNode as SVGGElement;
      if (q && tip) {
        const dist = Math.max(0.5, Math.hypot(q.x - me.x, q.y - me.y, q.z - me.z));
        const r = dist * 0.018;
        let ring = '';
        let pen = false;
        const ringPts: number[] = [];
        let prev: [number, number, number] | null = null;
        for (let i = 0; i <= 24; i++) {
          const a = (i / 24) * Math.PI * 2;
          const w: [number, number, number] = [q.x + Math.cos(a) * r, q.y, q.z + Math.sin(a) * r];
          const s = engine.project(w[0], w[1], w[2]);
          if (!s) {
            pen = false;
            continue;
          }
          ring += `${pen ? 'L' : 'M'}${xy(s)}`;
          if (pen && prev) ringPts.push(...prev, ...w);
          prev = w;
          pen = true;
        }
        e.ring.setAttribute('d', ring);
        nativeLabels.segments(e.ring, ringPts);
        const top = engine.project(q.x, q.y + r * 3, q.z);
        e.stalk.setAttribute('d', top ? `M${xy(tip)}L${xy(top)}` : '');
        nativeLabels.segments(e.stalk, top ? [q.x, q.y, q.z, q.x, q.y + r * 3, q.z] : []);
        nativeLabels.anchor(e.tip, q.x, q.y, q.z);
        if (top) nativeLabels.anchor(e.cursorLabel, q.x, q.y + r * 3, q.z);
        else nativeLabels.anchor(e.cursorLabel, q.x, q.y, q.z);
        e.tip.setAttribute('cx', tip.x.toFixed(1));
        e.tip.setAttribute('cy', tip.y.toFixed(1));
        const at = top ?? tip;
        e.cursorLabel.setAttribute('x', (at.x + 6).toFixed(1));
        e.cursorLabel.setAttribute('y', (at.y - 4).toFixed(1));
        if (e.cursorLabel.textContent !== name) e.cursorLabel.textContent = name;
        e.ray.setAttribute('d', apex ? `M${xy(apex)}L${xy(tip)}` : '');
        nativeLabels.segments(e.ray, apex ? [pos.x, pos.y, pos.z, q.x, q.y, q.z] : []);
        pointer.style.display = '';
        pointer.style.opacity = now - p.cursorMoved > POINTER_STILL_MS ? '0' : '1';
      } else {
        pointer.style.display = 'none';
      }
    }
    for (const [id, e] of els.current) {
      if (!seen.has(id)) {
        e.g.remove();
        els.current.delete(id);
      }
    }
    const here = sharing.sort().join(', ');
    if (here !== hereRef.current) {
      hereRef.current = here;
      setHere(here);
    }
  }, joined);
  if (!joined) return null;
  return (
    <>
      <svg ref={svg} className="session-presence" aria-hidden="true" />
      {here && (
        <div className="session-here" role="status" data-testid="session-here">
          {t('session.here', { names: here })}
        </div>
      )}
    </>
  );
}

function LookCard({ r, engine }: { r: LookRequest; engine: Engine }) {
  const drop = () => useSessionStore.setState((s) => ({ looks: s.looks.filter((x) => x.id !== r.id) }));
  useEffect(() => {
    const id = window.setTimeout(drop, 30_000);
    return () => window.clearTimeout(id);
  });
  return (
    <div className="session-look" role="alert">
      <div className="session-look-who" style={{ color: memberColor(r.from) }}>
        {r.follow ? t('session.look.asksFollow', { name: r.fromName }) : t('session.look.asks', { name: r.fromName })}
      </div>
      {r.note && <div className="session-look-note">{r.note}</div>}
      <div className="session-actions">
        <button
          type="button"
          className="primary small"
          onClick={() => {
            // Taken there in a glide, not a cut.
            glideTo(engine, r.pose);
            if (r.follow) session.followMember(r.from, 'peer');
            drop();
          }}
        >
          {r.follow ? t('session.look.acceptFollow') : t('session.look.accept')}
        </button>
        <button type="button" className="small" onClick={drop}>
          {r.follow ? t('session.look.decline') : t('session.look.dismiss')}
        </button>
      </div>
    </div>
  );
}

const nameOf = (id: number) => useSessionStore.getState().members.find((m) => m.id === id)?.name ?? '?';
const isHost = (id: number) => useSessionStore.getState().members.find((m) => m.id === id)?.role === 'host';

/** More parts than this are not listed: joining takes them all, and nobody reads such a line. */
const LIST_MOST = 5;
const wordsOf = (keys: string[]) => [...new Set(keys.map((k) => SLICE_WORDS[k] ?? 'other'))];

/** What changed, in words: "the heat settings and the filters". */
export function whatChanged(keys: string[]): string {
  const words = wordsOf(keys);
  if (words.length > LIST_MOST) return t('session.sync.what.many');
  return list(words.map((w) => t(`session.sync.what.${w}`)));
}

/** The session's "follow me" (from the host or an admin): followed only when this viewer says yes. */
function FollowAskCard() {
  const leader = useSessionStore((s) => s.followAsk);
  useSessionStore((s) => s.members);
  if (leader === null) return null;
  return (
    <div className="session-look" role="alert">
      <div className="session-look-who" style={{ color: memberColor(leader) }}>
        {t('session.look.asksFollow', { name: nameOf(leader) })}
      </div>
      <div className="session-hint">{t('session.followBar.hint')}</div>
      <div className="session-actions">
        <button type="button" className="primary small" onClick={() => session.answerFollow(true)}>
          {t('session.look.acceptFollow')}
        </button>
        <button type="button" className="small" onClick={() => session.answerFollow(false)}>
          {t('session.look.decline')}
        </button>
      </div>
    </div>
  );
}

/** Someone changed a part this viewer keeps to itself: take it too, not this time, or never ask again. */
function SyncPendingCard() {
  const p = useSessionStore((s) => s.syncPending);
  if (!p) return null;
  return (
    <div className="session-look session-sync-card" role="alert">
      <div className="session-look-who" style={{ color: memberColor(p.from) }}>
        {t(isHost(p.from) ? 'session.sync.hostChanged' : 'session.sync.changed', { name: nameOf(p.from), what: whatChanged(p.keys) })}
      </div>
      <div className="session-actions">
        <button type="button" className="primary small" onClick={() => session.answerSync('take')}>
          {t('session.sync.applyToo')}
        </button>
        <button type="button" className="small" onClick={() => session.answerSync('ignore')}>
          {t('session.sync.ignore')}
        </button>
        <button type="button" className="small" onClick={() => session.answerSync('never')}>
          {t('session.sync.ignoreAll')}
        </button>
      </div>
    </div>
  );
}

/** "Switch to my view" from someone. */
function SyncAskCards() {
  const asks = useSessionStore((s) => s.syncAsks);
  useEffect(() => {
    if (!asks.length) return;
    const id = window.setTimeout(() => {
      const cut = Date.now() - 60_000;
      const st = useSessionStore.getState();
      st.patch({ syncAsks: st.syncAsks.filter((a) => a.at > cut) });
    }, 61_000);
    return () => window.clearTimeout(id);
  }, [asks]);
  return (
    <>
      {asks.map((a) => (
        <div key={a.id} className="session-look session-sync-card" role="alert">
          <div className="session-look-who" style={{ color: memberColor(a.from) }}>
            {t('session.sync.asks', { name: a.fromName })}
          </div>
          <div className="session-actions">
            <button type="button" className="primary small" onClick={() => session.answerAsk(a.id, true)}>
              {t('session.sync.switch')}
            </button>
            <button type="button" className="small" onClick={() => session.answerAsk(a.id, false)}>
              {t('session.look.decline')}
            </button>
          </div>
        </div>
      ))}
    </>
  );
}

/** A change from someone went in: who, what, and a way back, for a few seconds. */
function SyncAppliedNote() {
  const a = useSessionStore((s) => s.syncApplied);
  const back = useSessionStore((s) => s.syncBack);
  const inSession = useSessionStore((s) => s.state === 'joined' || s.state === 'reconnecting');
  const [, tick] = useState(0);
  useEffect(() => {
    if (!a) return;
    const id = window.setTimeout(() => tick((n) => n + 1), 6100);
    return () => window.clearTimeout(id);
  }, [a]);
  // Over with the session: there is no view of theirs any more.
  if (!a || !inSession || Date.now() - a.at > 6000) return null;
  return (
    <div className="session-look session-sync-note" role="status">
      <div>{wordsOf(a.keys).length > LIST_MOST ? t('session.sync.changedAll', { name: nameOf(a.from) }) : t('session.sync.changed', { name: nameOf(a.from), what: whatChanged(a.keys) })}</div>
      {back && (
        <div className="session-actions">
          <button type="button" className="small" onClick={() => session.syncBack()}>
            {t('session.sync.back')}
          </button>
        </div>
      )}
    </div>
  );
}

/** What of the others' filters and colours does not work on this viewer's data, and the file they have it from. */
export function gapText(gaps: FilterGap[], file: string): string {
  const said = [...new Set(gaps.map((g) => ('column' in g ? t(`session.gap.${g.what}`, { column: g.column }) : t(`session.gap.${g.what}`))))];
  return said.length ? [...said, ...(file ? [t('session.gap.file', { file })] : [])].join(' ') : '';
}

/** Said as long as it is so: this viewer sees more, or other colours, than the others. */
function FilterGapNote() {
  const joined = useSessionStore((s) => s.state === 'joined' && s.sync.on);
  useStore((s) => s.dataset);
  useStore((s) => s.filters);
  useStore((s) => s.split);
  useColumnStore((s) => s.entries);
  const file = useRoom((s) => s.doc.needs.find((n) => n.kind === 'data'));
  const lacksFile = useMemberRoom((s) => !!file && s.status[file.id] !== undefined && s.status[file.id] !== 'have');
  const [read, setRead] = useState('');
  const text = joined ? gapText(filterGaps(), lacksFile && file ? file.name : '') : '';
  if (!text || text === read) return null;
  return (
    <div className="session-look" role="status" data-testid="filter-gap">
      <div>{text}</div>
      <div className="session-actions">
        <button type="button" className="small" onClick={() => setRead(text)}>
          {t('shell.confirm.ok')}
        </button>
      </div>
    </div>
  );
}

/** Looking through a member's eyes: whose, their data, and the way back. */
function PeekBar() {
  const peek = useSessionStore((s) => s.peek);
  const data = useSessionStore((s) => s.peekData);
  useSessionStore((s) => s.members);
  if (peek === null) return null;
  const mine = useStore.getState().dataset?.name ?? '';
  return (
    <div className="session-follow-bar session-peek-bar" role="status" style={{ borderColor: memberColor(peek) }}>
      <Icon name="eye" size={16} />
      <span>
        {t('session.peek.seeing', { name: nameOf(peek) })}
        {data && data !== mine ? ` ${t('session.peek.otherData', { data })}` : ''}
      </span>
      <button type="button" className="primary small" onClick={() => session.endPeek()}>
        {t('session.peek.back')}
      </button>
    </div>
  );
}

/** On the World map, to whoever's own recording or file is in sight: the others do not see where they look. */
export function HeldBar() {
  useLang();
  const mine = useGlobeHeld((s) => s.mine);
  const no = useGoesOut((s) => (mine === 'file' ? outHeld(s).find((o) => o.kind === 'place') : undefined));
  const here = useSessionStore((s) => s.state === 'joined' && s.followPeer === null && s.peek === null && s.members.some((m) => m.connected && m.id !== s.me));
  if (!mine || !here) return null;
  return (
    <div className="session-follow-bar" role="status" data-testid="globe-held-mine">
      <span className="session-hint">{t(mine === 'file' ? 'session.out.held.place' : 'session.globeHeld')}</span>
      {no && (
        <button type="button" className="link" onClick={() => askAgain(no.key)} data-testid="globe-held-ask">
          {t('session.out.yes')}
        </button>
      )}
    </div>
  );
}

/**
 * Follows the leader's camera while this viewer said yes to it: their place and look, smoothly (`shownPose`: carried
 * on between their frames). When the leader's camera follows a unit in the replay or a car in the race view, this
 * viewer follows the same one on its own engine (`followLive.ts`): that follow camera is worked out here every frame.
 *
 * Never a lock (S5): ANY camera input of this viewer's - a fly key, a drag, the wheel, a touch, the pad - frees the
 * camera at once (`followFree.ts`), as do "Free camera" and Esc; a unit picked to follow by hand does too.
 */
function FollowDriver({ engine }: { engine: Engine }) {
  useLang();
  const leader = useSessionStore((s) => (s.state === 'joined' ? s.followPeer : null));
  const peek = useSessionStore((s) => s.peek);
  useSessionStore((s) => s.members);
  const onMap = useRaceStore((s) => s.tab === 'globe');
  const held = useGlobeHeld((s) => leader !== null && s.of.includes(leader));
  const lastT = useRef(0);
  /** Whose camera the last frame followed, and since when (input before that is not taking it back). */
  const led = useRef<{ id: number | null; since: number }>({ id: null, since: 0 });
  // Not following: the next follow (of the same member too) starts afresh.
  if (leader === null) led.current = { id: null, since: 0 };
  // Esc frees the camera before anything else Esc does (the view's keys listen on the window, after this). Listening
  // all the time, not from the follow's first render on: an Esc pressed right after following began counts too.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Not while typing or with a window open over the view (its Esc closes it first).
      if (e.defaultPrevented || !freesCamera(e) || typing(e) || (e.target instanceof Element && e.target.closest('[role=dialog]'))) return;
      if (session.freeCamera()) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  useAnimationFrame(() => {
    const id = useSessionStore.getState().followPeer;
    const now = performance.now();
    const last = lastT.current;
    lastT.current = now;
    // A follow begun now (of the same member too): its first step one frame long (`followK`).
    const fresh = id !== led.current.id;
    if (fresh) led.current = { id, since: now };
    if (id === null) return;
    // On the World map: its own camera, and its own hands on it.
    if (useRaceStore.getState().tab === 'globe') {
      if (handTookCamera(led.current.since, globeView.handAt) || globeOwnChange()) {
        session.freeCamera();
        return;
      }
      if (mirrorGlobe(id, led.current.since)) return;
    } else releaseGlobe();
    // The person moved the camera themselves since the follow began, or picked a unit to follow by hand: theirs again.
    if (handTookCamera(led.current.since, cameraHandAt()) || ownChange()) {
      session.freeCamera();
      return;
    }
    // What the leader's camera follows, followed here (the engine places the camera about it, every frame).
    const tab = useRaceStore.getState().tab;
    const unitOrCar = mirrorLeader(leaderFollow(id));
    if (unitOrCar && ((useReplayStore.getState().follow !== null && useStore.getState().mode === 'team') || (tab === 'race' && useRaceStore.getState().follow !== null))) return;
    const p = presence.get(id);
    if (!p) return;
    // Smoothed by time, not by frames: a slow frame catches up as far as a fast one would have.
    applyPose(engine, shownPose(id, now) ?? p.pose, followK(last, now, fresh));
    // Before the engine's frame: the frame, and everything drawn over it after, from where this put the camera.
  }, leader !== null, 'before');
  // The follow ended: the World map's camera stays where it is, free.
  useEffect(() => (leader === null ? undefined : releaseGlobe), [leader]);
  // The others' pointers on the World map.
  useEffect(() => {
    globeView.pointers = (now) => (useSessionStore.getState().state === 'joined' ? globePointers(now, (id) => ({ name: nameOf(id), colour: memberColor(id) })) : []);
    return () => {
      globeView.pointers = null;
    };
  }, []);
  if (leader === null || peek !== null) return null;
  const free = () => session.freeCamera();
  return (
    <div className="session-follow-bar" role="status" data-testid="follow-bar">
      <span>{t('session.followBar.following', { name: nameOf(leader) })}</span>
      <span className="session-hint" data-testid={onMap && held ? 'globe-held' : undefined}>{onMap && held ? t('session.followBar.held') : t('session.followBar.howFree')}</span>
      <button type="button" className="primary small" data-testid="free-camera" onClick={free}>
        {t('session.followBar.free')}
      </button>
      <button type="button" className="ghost icon-btn" aria-label={t('session.followBar.free')} title={t('session.followBar.free')} onClick={free}>
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}


/**
 * The rulers the others hold up (`measureLive.ts`): each a line in its member's colour through its points, a dot at
 * each, and its length (in this viewer's units) with whose it is at its end. Redrawn only when the camera or a ruler
 * moved; nothing runs while nobody measures.
 */
function RulerOverlay({ engine }: { engine: Engine }) {
  useLang();
  const svg = useRef<SVGSVGElement>(null);
  const count = useLiveRulers((s) => s.rulers.size);
  const last = useRef<{ sig: number[] | null; n: number }>({ sig: null, n: -1 });
  const els = useRef(new Map<number, { g: SVGGElement; path: SVGPathElement; text: SVGTextElement; dots: SVGPathElement }>());
  useAnimationFrame(() => {
    const root = svg.current;
    if (!root) return;
    const rulers = liveRulers();
    const sig = cameraSig(engine);
    const n = useLiveRulers.getState().n;
    if (sameSig(last.current.sig, sig) && last.current.n === n) return;
    last.current = { sig, n };
    const pool = els.current;
    const seen = new Set<number>();
    for (const [from, r] of rulers) {
      seen.add(from);
      let e = pool.get(from);
      if (!e || e.g.parentNode !== root) {
        const g = document.createElementNS(SVG, 'g');
        g.setAttribute('class', 'peer-ruler');
        g.style.setProperty('--c', memberColor(from));
        const path = document.createElementNS(SVG, 'path');
        path.setAttribute('class', 'peer-ruler-line');
        const dots = document.createElementNS(SVG, 'path');
        dots.setAttribute('class', 'peer-ruler-dots');
        const text = document.createElementNS(SVG, 'text');
        text.setAttribute('class', 'peer-label');
        g.append(path, dots, text);
        root.appendChild(g);
        e = { g, path, text, dots };
        pool.set(from, e);
      }
      let d = '';
      let dots = '';
      let pen = false;
      let end: { x: number; y: number } | null = null;
      const world: number[] = [];
      for (let i = 0; i < r.points.length; i++) {
        const q = r.points[i];
        const s = engine.project(q.x, q.y, q.z);
        if (!s) {
          pen = false;
          continue;
        }
        d += `${pen ? 'L' : 'M'}${s.x.toFixed(1)} ${s.y.toFixed(1)}`;
        dots += `M${(s.x - 3).toFixed(1)} ${s.y.toFixed(1)}a3 3 0 1 0 6 0a3 3 0 1 0 -6 0`;
        if (i > 0) world.push(r.points[i - 1].x, r.points[i - 1].y, r.points[i - 1].z, q.x, q.y, q.z);
        pen = true;
        end = s;
      }
      e.path.setAttribute('d', d);
      e.dots.setAttribute('d', dots);
      nativeLabels.segments(e.path, world);
      // As text, never markup: a member's name is someone else's words.
      const label = `${nameOf(from)}: ${formatLength(rulerMetres(r))}`;
      if (e.text.textContent !== label) e.text.textContent = label;
      if (end) {
        e.text.setAttribute('x', (end.x + 8).toFixed(1));
        e.text.setAttribute('y', (end.y - 8).toFixed(1));
        e.text.style.display = '';
        const p = r.points[r.points.length - 1];
        nativeLabels.anchor(e.text, p.x, p.y, p.z);
      } else e.text.style.display = 'none';
    }
    for (const [id, e] of pool) {
      if (!seen.has(id)) {
        e.g.remove();
        pool.delete(id);
      }
    }
  }, count > 0);
  useEffect(() => {
    if (count > 0) return;
    for (const e of els.current.values()) e.g.remove();
    els.current.clear();
    last.current = { sig: null, n: -1 };
  }, [count]);
  return count > 0 ? <svg ref={svg} className="session-marks session-rulers" aria-hidden="true" /> : null;
}

/** Notices that are news, not a refusal. */

/** Says what the session said: refusals, notices. */
function Notices() {
  const notice = useSessionStore((s) => s.notice);
  useEffect(() => {
    if (!notice) return;
    toast(t(`session.notice.${notice}`), INFO_NOTICES.has(notice) ? 'info' : 'warn', 3500);
    useSessionStore.getState().patch({ notice: null, noticeFor: null });
  }, [notice]);
  return null;
}

export function SessionLayer() {
  useLang();
  const engine = useEngine();
  const looks = useSessionStore((s) => s.looks);
  const onMap = useRaceStore((s) => s.tab === 'globe');
  const state = useSessionStore((s) => s.state);
  const role = useSessionStore((s) => s.role);
  // The app's own window with the native viewport: its labels go to the members watching as video.
  useEffect(() => (engine?.live.backend === 'native' ? startLabelSender() : undefined), [engine]);
  // Whether that view may be shown to them.
  useEffect(() => (state === 'joined' && role === 'host' ? startVideoGate() : undefined), [state, role]);
  // Video mode by itself when this device cannot draw the session's data (Stage 8).
  useVideoAuto(engine);

  useEffect(() => {
    // The host's room (its map, catalogue, packs, data): members follow it. The first out: what it says of the game
    // decides whom the server gives the marks and boards after it (`session/frameHold.ts`).
    registerRoomDoc();
    registerBuiltInDocs();
    // Marks and notes kept while a game's world was in mirror image find their data again (`data/frames.ts`).
    startSceneFrame();
    startLevelFit();
    // For the multi-client smoke test (tools/smoke-session.mjs) and the console.
    const hook = (window as unknown as { __heat3dSession?: Record<string, unknown> }).__heat3dSession;
    if (hook)
      Object.assign(hook, {
        marks: useMarks,
        plan: usePlanStore,
        viewer: useStore,
        replay: useReplayStore,
        highlight: useInsightHighlight,
        cinema: useCinema,
        shownPose,
        shownCursor,
        boardShown,
        eraseMine,
        eraseAll,
        isMine,
        browserKey,
        race: useRaceStore,
        raceClock,
        // Each viewer's own figure detail distance, and what the others' cameras follow (the camera smoke).
        detailDistance: useDetailDistance,
        followLive: useLiveFollows,
        // The match list as the Match tab reads it (the probes compare members' with the host's).
        matchesOf,
        // The race tab's demo laps (made up, in the app): the same laps on every viewer, for the smoke's race playback.
        raceDemo: (stamp?: number) => import('../race/actions').then((m) => m.loadDemoLaps(stamp)),
      });
    const i = urlIntent();
    if (i.host) {
      let name = 'Host';
      try {
        name = localStorage.getItem('heat3d.session.name') || 'Host';
      } catch {
        /* the default */
      }
      session.join({ url: i.server || undefined, name, hostToken: i.host });
    } else if (!i.invite) session.rejoinAfterReload();
    if (i.join || i.invite) useSessionStore.getState().setPanel(true);
    // The desktop app hosts a session by itself: its main window joins as the host, quietly.
    if (!i.host && !i.invite && !i.join) startAppHosting();
  }, []);

  useEffect(() => {
    session.setEngine(engine);
    if (!engine) return;
    const canvas = engine.canvas;
    const move = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      session.setPointer({ x: e.clientX - r.left, y: e.clientY - r.top });
    };
    const leave = () => session.setPointer(null);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerleave', leave);
    return () => {
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerleave', leave);
    };
  }, [engine]);

  // Opening a session file and taking up the autosave, from anywhere (the start screen, the data panel, the palette):
  // the report shows in the data panel and in this panel, the server part is not needed for it.
  useEffect(() => {
    const onOpen = (e: Event) => {
      const file = (e as CustomEvent<File | undefined>).detail;
      if (file) void openChosen(engine, file);
      else chooseSessionFile(engine);
    };
    const onRestore = () => {
      const st = useSessionStore.getState();
      const auto = st.state !== 'joined' ? readAutosave() : null;
      if (auto) void restoreSession(engine, auto, []);
    };
    window.addEventListener('heat3d:open-session', onOpen);
    window.addEventListener('heat3d:restore-session', onRestore);
    return () => {
      window.removeEventListener('heat3d:open-session', onOpen);
      window.removeEventListener('heat3d:restore-session', onRestore);
    };
  }, [engine]);

  // The host keeps a copy in this browser every two minutes.
  useEffect(() => {
    if (state !== 'joined' || role !== 'host') return;
    // Only once someone else came: a host working alone (the app's own session) keeps nothing, as before.
    const id = window.setInterval(() => useSessionStore.getState().members.length > 1 && autosave(engine), 120_000);
    return () => window.clearInterval(id);
  }, [state, role, engine]);

  if (!engine) return null;
  return (
    <>
      {/* On the World map the others' pointers are on the earth (`globeLive.ts`); these are places on the level. */}
      {!onMap && (
        <>
          <MarksOverlay engine={engine} />
          <RulerOverlay engine={engine} />
          <PresenceOverlay engine={engine} />
        </>
      )}
      <FollowDriver engine={engine} />
      {onMap && <HeldBar />}
      <PeekBar />
      <div className="session-looks">
        <FollowAskCard />
        <SyncPendingCard />
        <SyncAskCards />
        <SyncAppliedNote />
        <FilterGapNote />
        {looks.map((r) => (
          <LookCard key={r.id} r={r} engine={engine} />
        ))}
      </div>
      <SessionPanel />
      <VideoLabels />
      <RoomPrompts />
      <Notices />
    </>
  );
}

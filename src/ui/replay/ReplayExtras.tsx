import { useEffect, useRef, useState } from 'react';
import { useStore } from '../../state/store';
import { FOLLOW_MODES, useReplayStore } from '../../state/replayStore';
import { useAnimationFrame, useEngine } from '../EngineContext';
import { t } from '../../i18n';
import { TacticalMap } from './TacticalMap';
import { ChartDock } from './ChartDock';
import { CockpitHud } from './CockpitHud';
import { TacticalHud } from './TacticalHud';
import { StatsTable } from './StatsPanel';
import { addBookmark } from './BookmarkPanel';
import { defaultEventKinds, eventRows } from './replayData';
import { flyTo } from './replayView';
import { GeoOverlay } from './GeoOverlay';
import { TacticalLabels } from './TacticalLabels';
import { Subtitles } from './Subtitles';
import { MediaPlayer } from './Media';
import './replay.css';
import { viewKey } from '../viewKeys';
import { bindActions, hitIndex } from '../shell/shortcuts';
import { stepPlayedRound } from '../match/RoundPicker';

/** The event times of the kinds the event list shows, in the session played, ascending. */
function shownEventTimes(): number[] {
  const s = useStore.getState();
  const d = s.dataset;
  if (!d?.time) return [];
  const ev = eventRows(d);
  if (!ev) return [];
  const r = useReplayStore.getState();
  const kinds = new Set(r.eventKinds ?? defaultEventKinds(ev.labels));
  const out: number[] = [];
  for (let i = 0; i < ev.rows.length; i++) {
    const row = ev.rows[i];
    if (!kinds.has(ev.labels[i])) continue;
    if (s.team.session >= 0 && d.sessionId && d.sessionId[row] !== s.team.session) continue;
    out.push(d.time[row]);
  }
  return out;
}

/** The first event row strictly after (or before) `t` of the shown kinds; -1 for none. */
function eventRowNear(t: number, forward: boolean): number {
  const s = useStore.getState();
  const d = s.dataset;
  if (!d?.time) return -1;
  const ev = eventRows(d);
  if (!ev) return -1;
  const r = useReplayStore.getState();
  const kinds = new Set(r.eventKinds ?? defaultEventKinds(ev.labels));
  const ok = (i: number) =>
    kinds.has(ev.labels[i]) &&
    (s.team.session < 0 || !d.sessionId || d.sessionId[ev.rows[i]] === s.team.session);
  if (forward) {
    for (let i = 0; i < ev.rows.length; i++)
      if (d.time[ev.rows[i]] > t + 0.05 && ok(i)) return ev.rows[i];
  } else {
    for (let i = ev.rows.length - 1; i >= 0; i--)
      if (d.time[ev.rows[i]] < t - 0.05 && ok(i)) return ev.rows[i];
  }
  return -1;
}

/**
 * The replay's things over the view besides the labels: the 2D map, the
 * chart window, the cockpit's head-up display and the statistics table; and
 * its keys - Shift+M a bookmark, M the map, V the next view (Shift: back), H the
 * head-up display, Page Up / Page Down the previous and next event (Shift: round), comma and
 * full stop a second back and on (Shift: ten).
 */
export function ReplayExtras() {
  const engine = useEngine();
  const dataset = useStore((s) => s.dataset);
  const mode = useStore((s) => s.mode);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef(0);
  const lastHead = useRef<number | null>(null);
  const eventTimes = useRef<{
    d: unknown;
    kinds: unknown;
    session: number;
    times: number[];
  } | null>(null);
  const on = !!engine && !!dataset && mode === 'team';

  const say = (text: string) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 1600);
  };

  useEffect(() => {
    if (!on || !engine) return;
    // The figure replay's keys (ui/shell/shortcuts.ts, scope `replay`); time and framing are the view's (ui/viewShortcuts.ts).
    const acts: Record<string, (back: boolean) => void> = {
      bookmark: () => {
        const d = useStore.getState().dataset;
        if (!d) return;
        addBookmark(engine, d);
        say(t('replay.bookmarks.added'));
      },
      map: () => {
        const r = useReplayStore.getState();
        r.patchSaved({ map: r.map === 'off' ? 'pip' : r.map === 'pip' ? 'full' : 'off' });
      },
      followView: (back) => {
        const r = useReplayStore.getState();
        if (r.follow === null) return say(t('replay.follow.needUnit'));
        const i = FOLLOW_MODES.indexOf(r.followMode);
        const next = FOLLOW_MODES[(i + (back ? FOLLOW_MODES.length - 1 : 1)) % FOLLOW_MODES.length];
        r.patchSaved({ followMode: next });
        if (next === 'satellite' && r.followDistance < 1500) r.setFollowDistance(3000);
        say(t(`replay.follow.${next}`));
      },
      hud: () => {
        const r = useReplayStore.getState();
        r.patchSaved({ hud: !r.hud });
      },
      nextEvent: () => jumpEvent(true),
      prevEvent: () => jumpEvent(false),
      nextRound: () => {
        if (!stepPlayedRound(1)) say(t('match.rounds.noMore'));
      },
      prevRound: () => {
        if (!stepPlayedRound(-1)) say(t('match.rounds.noMore'));
      },
    };
    const jumpEvent = (forward: boolean) => {
      const d = useStore.getState().dataset;
      if (!d) return;
      const row = eventRowNear(engine.live.playhead, forward);
      if (row < 0 || !d.time) return say(t('replay.events.noMore'));
      useStore.getState().seek(d.time[row]);
      if (useReplayStore.getState().follow === null) flyTo(engine, d, { x: d.px[row], y: d.py[row], z: d.pz[row] }, 220);
    };
    const onKey = (ev: KeyboardEvent) => {
      // Not while typing; the letters only with the view focused (ui/viewKeys.ts).
      if (!viewKey(ev)) return;
      if (!useStore.getState().dataset || useStore.getState().mode !== 'team') return;
      for (const id of Object.keys(acts)) {
        const i = hitIndex(id, ev);
        if (i < 0) continue;
        ev.preventDefault();
        acts[id](i === 1);
        return;
      }
    };
    const clicks: Record<string, () => void> = {};
    for (const [id, fn] of Object.entries(acts)) clicks[id] = () => fn(false);
    const unbind = bindActions(clicks);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      unbind();
    };
  }, [on, engine]);

  // Pause on event: stop when the playhead passes one of the shown kinds.
  useAnimationFrame(() => {
    if (!engine) return;
    const r = useReplayStore.getState();
    const s = useStore.getState();
    const now = engine.live.playhead;
    const was = lastHead.current;
    lastHead.current = now;
    if (!r.pauseOnEvent || !s.timeline.playing || was === null || now <= was || now - was > 2)
      return;
    const cache = eventTimes.current;
    if (
      !cache ||
      cache.d !== s.dataset ||
      cache.kinds !== r.eventKinds ||
      cache.session !== s.team.session
    ) {
      eventTimes.current = {
        d: s.dataset,
        kinds: r.eventKinds,
        session: s.team.session,
        times: shownEventTimes(),
      };
    }
    const times = eventTimes.current!.times;
    // The first event after where the playhead was.
    let lo = 0;
    let hi = times.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (times[mid] <= was) lo = mid + 1;
      else hi = mid;
    }
    if (lo < times.length && times[lo] <= now) {
      s.setPlaying(false);
      s.seek(times[lo]);
      say(t('replay.events.paused'));
    }
  }, on);

  if (!on) return null;
  return (
    <>
      <GeoOverlay />
      <TacticalLabels />
      <CockpitHud />
      <TacticalHud />
      <TacticalMap />
      <ChartDock />
      <StatsTable />
      <Subtitles />
      <MediaPlayer />
      {toast && <div className="replay-toast">{toast}</div>}
    </>
  );
}

import { useEffect, useRef, useState } from 'react';
import { useStore } from '../../state/store';
import { useSettled } from '../../state/settle';
import { FOLLOW_MODES, useReplayStore, type Scope } from '../../state/replayStore';
import { useAnimationFrame, useEngine } from '../EngineContext';
import { t } from '../../i18n';
import { TacticalMap } from './TacticalMap';
import { ChartDock } from './ChartDock';
import { CockpitHud } from './CockpitHud';
import { TacticalHud } from './TacticalHud';
import { StatsTable } from './StatsPanel';
import { addBookmark } from './BookmarkPanel';
import { toggleBookmark } from '../docks/TimeParts';
import { followSomeone } from '../docks/follow';
import { useShell } from '../shell/shellStore';
import { shownEventTimes } from './eventStep';
import { GeoOverlay } from './GeoOverlay';
import { TacticalLabels } from './TacticalLabels';
import { AbilityOverlay } from './AbilityOverlay';
import { EffectOverlay } from './EffectOverlay';
import { Subtitles } from './Subtitles';
import { SalvoLabels } from '../salvo/SalvoLabels';
import { MediaPlayer } from './Media';
import './replay.css';
import { viewKey } from '../viewKeys';
import { bindActions, hitIndex } from '../shell/shortcuts';
import { readPlayhead, replayRound, stepPlayedRound } from '../../match/roundPlay';

/**
 * The replay's things over the view besides the labels: the 2D map, the
 * chart window, the cockpit's head-up display and the statistics table; and
 * its keys - Shift+M a bookmark, M the map, V the next view (Shift: back), H the
 * head-up display, Shift+H aim and shells, 9 / 0 (or Shift+Page Up / Page Down) the previous and next
 * round, Shift+Home this round once more.
 */
export function ReplayExtras() {
  const engine = useEngine();
  const dataset = useStore((s) => s.dataset);
  const mode = useStore((s) => s.mode);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef(0);
  const lastHead = useRef<number | null>(null);
  const lastAim = useRef<Scope>('selected');
  const eventTimes = useRef<{
    d: unknown;
    kinds: unknown;
    session: number;
    times: number[];
  } | null>(null);
  const on = !!engine && !!dataset && mode === 'team';
  const settled = useSettled();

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
        // The docks' bookmark goes on and off at one place.
        if (useShell.getState().layout === 'docks') return toggleBookmark(engine, d, d.timeRange[1] - d.timeRange[0]);
        addBookmark(engine, d);
        say(t('replay.bookmarks.added'));
      },
      map: () => {
        const r = useReplayStore.getState();
        r.patchSaved({ map: r.map === 'off' ? 'pip' : r.map === 'pip' ? 'full' : 'off' });
      },
      followView: (back) => {
        const r = useReplayStore.getState();
        if (useShell.getState().layout === 'docks') {
          if (!back) return void (followSomeone(engine) || say(t('docks.rail.noOne')));
          // Shift+V goes on to the next camera there.
          back = false;
        }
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
      aimShells: () => {
        const r = useReplayStore.getState();
        const was = r.aids.salvos;
        // Back to what it showed before it went off; the selected unit the first time.
        const next = was === 'off' ? lastAim.current : 'off';
        if (was !== 'off') lastAim.current = was;
        r.setAids({ salvos: next });
        say(t(next === 'off' ? 'salvo.keyOff' : 'salvo.keyOn'));
      },
      nextRound: () => {
        if (!stepPlayedRound(1)) say(t('match.rounds.noMore'));
      },
      prevRound: () => {
        if (!stepPlayedRound(-1)) say(t('match.rounds.noMore'));
      },
      replayRound: () => void replayRound(),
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
  }, [on, engine, settled]);

  // Where the time stands, for the rounds (match/roundPlay.ts).
  useEffect(() => {
    if (engine) readPlayhead(playheadOf(engine));
  }, [engine]);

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
      <SalvoLabels />
      <AbilityOverlay />
      <EffectOverlay />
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

const playheadOf = (engine: { live: { playhead: number } }) => () => engine.live.playhead;

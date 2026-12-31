/** The transport's parts of its own: the event jump and its kind, the bookmark, the speed as a stepper. */

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject, type WheelEvent } from 'react';
import { int, num, t } from '../../i18n';
import { mayHaveRounds } from '../../match/roundInfo';
import type { Engine } from '../../render/engine';
import { speedDigits, saveSpeed } from '../../state/playbackSpeed';
import { useReplayStore } from '../../state/replayStore';
import { useStore } from '../../state/store';
import type { Dataset } from '../../state/types';
import { addBookmark } from '../replay/BookmarkPanel';
import { useBookmarkStore } from '../replay/bookmarks';
import { clock, useRowsDataset } from '../replay/hooks';
import type { MarkStops } from '../replay/ReplayMarks';
import { Icon } from '../shell/Icon';
import { toast } from '../shell/kit';
import { keyText, runShortcut } from '../shell/shortcuts';
import { CloseX, useWayBack } from '../shell/wayBack';
import { useTeamMoments } from '../../teamwork/moments';
import { useSoonWith } from '../useSoon';
import { jumpList, jumpSteps, jumpTab, kindInForce, kindsThere, LEADS, useJump, withTeam, type JumpChoice, type JumpKind, type RaceJump } from './jump';

/** A small card over the bar: closed by a press beside it and by `Esc` in its turn (`way`: its name in the row, null where its X has one). */
export function usePopover(way: string | null, open: boolean, close: () => void): RefObject<HTMLDivElement | null> {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && close();
    window.addEventListener('pointerdown', away);
    return () => window.removeEventListener('pointerdown', away);
  }, [open, close]);
  useWayBack(way ?? '', close, open && way !== null);
  return box;
}

/**
 * Shuts what `set` opens, the same function every time. Made here, not in the component: one made there keeps all the
 * component saw when it was first drawn, and the first match stayed in memory with it after it was unloaded.
 */
export function useShut(set: (open: boolean) => void): () => void {
  return useCallback(() => set(false), [set]);
}

/** Puts a card right under the button that opened it (its `data-testid`); the bar itself cuts off what stands over its edge. */
export function useUnder(button: string): (el: HTMLDivElement | null) => void {
  return useCallback(
    (el) => {
      const by = el?.parentElement?.querySelector(`[data-testid="${button}"]`)?.getBoundingClientRect();
      if (!el || !by) return;
      const left = Math.max(8, Math.min(by.left, window.innerWidth - el.offsetWidth - 8));
      el.style.setProperty('--pop-left', `${left}px`);
      el.style.setProperty('--pop-top', `${by.bottom + 8}px`);
    },
    [button],
  );
}

export interface JumpShown {
  kind: JumpKind;
  choice: JumpChoice;
  /** The kinds there are, with how many stops each. */
  there: { kind: JumpKind; count: number }[];
  /** For the time bar. */
  marks: MarkStops;
  /** Whose events "one's own" are, '' for nobody picked. */
  who: string;
}

/** The event jump as it stands; null while its lists are worked out (between frames), and without a time. */
export function useJumpShown(on: boolean): JumpShown | null {
  const d = useRowsDataset();
  const mode = useStore((s) => s.mode);
  const session = useStore((s) => s.team.session);
  const mine = useReplayStore((s) => s.followUnit ?? s.selected);
  const shown = useReplayStore((s) => s.eventKinds);
  const choice = useJump((s) => s[jumpTab(mode)]);
  const own = useBookmarkStore((s) => s.list);
  useEffect(() => {
    useBookmarkStore.getState().open(d);
  }, [d]);
  const found = useSoonWith(() => (on && d?.time ? jumpSteps(d, session, mine, shown) : null), [on, d, session, mine, shown]);
  const team = useTeamMoments((s) => s.moments);
  const lists = useMemo(() => (found && d ? withTeam(found, team, d, session) : null), [found, team, d, session]);
  return useMemo(() => {
    if (!lists || !d) return null;
    const there = kindsThere(lists, own, mayHaveRounds(d)).map((kind) => ({ kind, count: jumpList(lists, kind, own).times.length }));
    const kind = kindInForce(choice.kind, there.map((x) => x.kind));
    // The bookmarks are flags of their own on the bar.
    const times = kind === 'bookmarks' ? lists.recorded.times : jumpList(lists, kind, own).times;
    return { kind, choice, there, marks: { times, told: kind === 'objectives' || kind === 'all' }, who: mine ?? '' };
  }, [lists, d, own, choice, mine]);
}

export function EventJump({ jump, mode }: { jump: JumpShown; mode: string }) {
  const following = useReplayStore((s) => s.follow !== null);
  return <Jump {...jump} following={following} patch={(p) => useJump.getState().patch(jumpTab(mode), p)} />;
}

interface JumpProps<K extends string> {
  kind: K;
  choice: Pick<JumpChoice, 'lead' | 'camera'>;
  there: { kind: K; count: number }[];
  following: boolean;
  patch: (p: Partial<JumpChoice<K>>) => void;
}

/** ‹ what the arrows go to ›, with its card: the kinds there are, how long before, and whether the camera goes along. */
export function Jump<K extends JumpKind | RaceJump>({ kind, choice, there, following, patch }: JumpProps<K>) {
  const [open, setOpen] = useState(false);
  const close = useShut(setOpen);
  const box = usePopover(null, open, close);
  return (
    <div className="dock-step dock-jump" role="group" aria-label={t('docks.jump.label')} ref={box}>
      <button type="button" className="ghost icon-btn" aria-label={t('docks.time.prevEvent')} title={`${t('docks.time.prevEvent')}: ${t(`docks.jump.${kind}`)} (${keyText('prevEvent')})`} data-usage="cmd:prevEvent" onClick={() => runShortcut('prevEvent')}>
        <Icon name="left" size={14} />
      </button>
      <button type="button" className="ghost dock-jump-kind" aria-expanded={open} aria-haspopup="dialog" title={t('docks.jump.title')} data-usage="panel:jumpKind" data-testid="jump-kind" onClick={() => setOpen(!open)}>
        <span>{t(`docks.jump.${kind}`)}</span> <Icon name="chevron" size={11} />
      </button>
      <button type="button" className="ghost icon-btn" aria-label={t('docks.time.nextEvent')} title={`${t('docks.time.nextEvent')}: ${t(`docks.jump.${kind}`)} (${keyText('nextEvent')})`} data-usage="cmd:nextEvent" onClick={() => runShortcut('nextEvent')}>
        <Icon name="right" size={14} />
      </button>
      {open && (
        <div className="dock-pop dock-jump-pop" role="dialog" aria-label={t('docks.jump.label')}>
          <div className="dock-pop-head">
            {t('docks.jump.label')}
            <CloseX way="jump" onClose={close} />
          </div>
          <span className="dock-label">{t('docks.jump.to')}</span>
          <div className="dock-kinds" role="radiogroup" aria-label={t('docks.jump.to')}>
            {there.map((k) => (
              <button key={k.kind} type="button" role="radio" aria-checked={k.kind === kind} className={k.kind === kind ? 'on' : ''} data-usage={`jump:${k.kind}`} data-testid={`jump-${k.kind}`} onClick={() => (patch({ kind: k.kind }), close())}>
                <span>{t(`docks.jump.${k.kind}`)}</span>
                <span className="n">{int(k.count)}</span>
              </button>
            ))}
          </div>
          <span className="dock-label">{t('docks.jump.lead')}</span>
          <div className="seg">
            {LEADS.map((s) => (
              <button key={s} type="button" className={choice.lead === s ? 'on' : ''} aria-pressed={choice.lead === s} data-usage="jump:lead" onClick={() => patch({ lead: s })}>
                {t('docks.jump.seconds', { s: int(s) })}
              </button>
            ))}
          </div>
          <label className="dock-check">
            <input type="checkbox" checked={choice.camera} data-usage="jump:camera" data-testid="jump-camera" onChange={(e) => patch({ camera: e.target.checked })} />
            {t('docks.jump.camera')}
          </label>
          <span className="note">{t(following ? 'docks.jump.cameraFollows' : choice.camera ? 'docks.jump.cameraGoes' : 'docks.jump.cameraStays')}</span>
        </div>
      )}
    </div>
  );
}

/** How near a bookmark counts as at the same place: this share of the length of the bar. */
export const SAME_PLACE = 0.008;

/** The viewer's bookmark at `time`, the nearest of several. */
export function bookmarkAt<B extends { time: number }>(list: readonly B[], time: number, span: number): B | null {
  let best: B | null = null;
  for (const b of list) if (Math.abs(b.time - time) <= SAME_PLACE * span && (!best || Math.abs(b.time - time) < Math.abs(best.time - time))) best = b;
  return best;
}

/** Sets a bookmark where the time stands, or takes away the one there. */
export function toggleBookmark(engine: Engine, d: Dataset, span: number): void {
  const at = engine.live.playhead;
  const s = useBookmarkStore.getState();
  s.open(d);
  const there = bookmarkAt(useBookmarkStore.getState().list, at, span);
  const time = clock((there?.time ?? at) - d.timeRange[0]);
  if (there) s.remove(there.id);
  else addBookmark(engine, d);
  toast(t(there ? 'docks.time.bookmarkGone' : 'docks.time.bookmarkSet', { time }), 'info', 1800, 'value');
}

export function BookmarkButton({ engine, dataset, span, keys }: { engine: Engine | null; dataset: Dataset; span: number; keys: boolean }) {
  return (
    <button type="button" className="ghost icon-btn" disabled={!engine} aria-label={t('docks.time.bookmark')} title={`${t('docks.time.bookmarkTitle')}${keys ? ` (${keyText('bookmark')})` : ''}`} data-usage="cmd:bookmark" data-testid="dock-bookmark" onClick={() => engine && toggleBookmark(engine, dataset, span)}>
      <Icon name="flag" size={15} />
    </button>
  );
}

/** What the buttons and the wheel go through; any other speed is typed behind "more about time". */
export const STEP_SPEEDS = [0.25, 0.5, 1, 2, 4, 8, 16];
const FRACTION: Record<number, string> = { 0.25: '¼', 0.5: '½' };

/** The next speed up or down from the one now, which may be one typed by hand; held within the steps. */
export function speedStep(now: number, up: boolean, steps: readonly number[] = STEP_SPEEDS): number {
  const next = up ? steps.find((x) => x > now * 1.0001) : [...steps].reverse().find((x) => x < now * 0.9999);
  return next ?? now;
}

export function setSpeed(v: number): void {
  useStore.getState().patchTimeline({ speed: v });
  saveSpeed(v);
}

/** − 1× +: a click on the number is back to 1×, the wheel over it a step a notch. */
export function SpeedStepper({ speed, onSpeed = setSpeed, steps = STEP_SPEEDS, keys = true }: { speed: number; onSpeed?: (v: number) => void; steps?: readonly number[]; keys?: boolean }) {
  const turned = useRef(0);
  // Of the speed on the button: several notches between two frames are one step.
  const step = (up: boolean) => onSpeed(speedStep(speed, up, steps));
  const key = (id: string) => (keys ? ` (${keyText(id)})` : '');
  const wheel = (e: WheelEvent) => {
    turned.current += e.deltaY;
    if (Math.abs(turned.current) < 60) return;
    step(turned.current < 0);
    turned.current = 0;
  };
  const text = FRACTION[speed] ?? num(speed, speedDigits(speed));
  return (
    <div className={`dock-step dock-speed${speed !== 1 ? ' on' : ''}`} role="group" aria-label={t('heat.timeline.speed')} onWheel={wheel}>
      <button type="button" className="ghost icon-btn" aria-label={t('docks.time.slower')} title={`${t('docks.time.slower')}${key('slower')}`} data-usage="cmd:slower" onClick={() => step(false)}>
        <span aria-hidden="true">−</span>
      </button>
      <button type="button" className="ghost dock-speed-now" title={t('docks.time.speedTitle')} data-usage="cmd:speedOne" data-testid="dock-speed" onClick={() => onSpeed(1)}>
        {t('heat.timeline.speedOption', { speed: text })}
      </button>
      <button type="button" className="ghost icon-btn" aria-label={t('docks.time.faster')} title={`${t('docks.time.faster')}${key('faster')}`} data-usage="cmd:faster" onClick={() => step(true)}>
        <span aria-hidden="true">+</span>
      </button>
    </div>
  );
}

/**
 * The circle that lets one see who the camera follows through walls: its size set in the view itself, by Shift and
 * the wheel. Every follow camera that looks at a unit from outside has it, on the Match and Race tabs, in perspective
 * and in the parallel views; the same setting as the slider "See through walls" (`SeeThroughSize.tsx`), of this computer
 * alone (`replayStore.seeThrough`).
 */

import { useReplayStore } from '../../state/replayStore';
import { SEE_THROUGH_MAX } from '../../render/followCut';
import { num, t } from '../../i18n';
import { toast } from '../shell/kit';
import { useCut } from '../docks/cut';

/** One notch of the wheel, a share of the picture's height. */
export const SEE_THROUGH_STEP = 0.04;

/** The size in words: "off", "automatic" or its share of the picture's height. */
export function seeThroughWord(share: number | null): string {
  if (share === null) return t('units.seeThrough.auto');
  return share > 0 ? t('units.seeThrough.share', { v: num(share * 100, 0) }) : t('units.seeThrough.off');
}

/** `by` wider (below 0: narrower) than it is `now`: whole hundredths, down to off. */
export function seeThroughBy(now: number, by: number): number {
  const share = Math.round((now + by) * 100) / 100;
  return share < 0.02 ? 0 : Math.min(SEE_THROUGH_MAX, share);
}

export interface SeeThroughView {
  /** The share the opening has now; null while no camera follows a unit from outside (`Engine.openingNow`). */
  openingNow(): number | null;
}

/** Listens on the window ahead of the view, whose wheel moves the camera. `canvas`: the view. */
export function installSeeThroughWheel(view: SeeThroughView, canvas: () => EventTarget | null): () => void {
  // A touch pad's many small steps add up to whole ones.
  let rest = 0;
  const onWheel = (e: WheelEvent) => {
    // The cut's key held: the wheel is the cut's.
    if (!e.shiftKey || e.ctrlKey || e.altKey || e.target !== canvas() || useCut.getState().held) return;
    const now = view.openingNow();
    if (now === null) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    // Shift turns a wheel sideways in Chromium on Windows.
    const delta = e.deltaY || e.deltaX;
    const notches = Math.max(-4, Math.min(4, delta / (e.deltaMode === 1 ? 3 : e.deltaMode === 2 ? 1 : 100)));
    const by = -notches * SEE_THROUGH_STEP;
    if (by * rest < 0) rest = 0;
    rest += by;
    if (Math.abs(rest) < 0.0099) return;
    const share = seeThroughBy(now, rest);
    rest = 0;
    useReplayStore.getState().patchSaved({ seeThrough: share });
    toast(t('units.seeThrough.now', { v: seeThroughWord(share) }), 'info', 1200, 'value');
  };
  window.addEventListener('wheel', onWheel, { capture: true, passive: false });
  return () => window.removeEventListener('wheel', onWheel, { capture: true });
}

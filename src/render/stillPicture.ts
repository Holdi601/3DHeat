/**
 * When a frame may leave the canvas alone: nothing changed, and the picture it would draw is the one already shown.
 * Every idle frame used to draw it again in a full-screen pass, sixty or more times a second for as long as the page
 * was open, because some drivers let a canvas nobody draws to fade away (`FrameParams.compositeOnly`). It is still
 * drawn again whenever that could show: when the window comes back or gets the focus, when its size or its display
 * changes, after a lost context, and every `EVERY_MS` whatever happens.
 */

/** Idle frames drawn all the same before the picture rests: what settles over a few frames is through by then. */
export const SETTLE_FRAMES = 30;
/** Longest a picture rests, ms. */
export const EVERY_MS = 2000;
/** Frames drawn each time it is drawn again: every buffer the browser swaps through gets it. */
export const AGAIN_FRAMES = 3;

export class StillPicture {
  private idle = 0;
  private drawnAt = -Infinity;
  private again = 0;
  private detach: (() => void) | null = null;

  /** Draws again at everything that can take a picture off the screen, until `dispose`. */
  watch(win: Window, canvas: HTMLCanvasElement): void {
    this.dispose();
    const wake = () => this.wake();
    const on: [EventTarget, string][] = [
      [win, 'focus'], [win, 'blur'], [win, 'resize'], [win, 'pageshow'], [win.document, 'visibilitychange'], [win.document, 'fullscreenchange'],
      [canvas, 'webglcontextlost'], [canvas, 'webglcontextrestored'],
    ];
    for (const [t, name] of on) t.addEventListener(name, wake);
    this.detach = () => {
      for (const [t, name] of on) t.removeEventListener(name, wake);
    };
  }

  dispose(): void {
    this.detach?.();
    this.detach = null;
  }

  wake(): void {
    this.idle = 0;
  }

  /** Whether this frame may leave the canvas as it is; `idle`: it would only draw the last picture again. */
  rests(now: number, idle: boolean): boolean {
    this.idle = idle ? this.idle + 1 : 0;
    if (this.idle <= SETTLE_FRAMES) this.again = 0;
    else if (this.again > 0) this.again--;
    else if (now - this.drawnAt < EVERY_MS) return true;
    else this.again = AGAIN_FRAMES - 1;
    this.drawnAt = now;
    return false;
  }
}

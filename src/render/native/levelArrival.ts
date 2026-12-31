/**
 * Whether a level sent to the native viewport is in its picture yet. The viewport puts a level's messages together and
 * makes their buffers on a thread of its own, after the page has sent them, and names the last message it is through
 * with in its snapshot (`levelDone`). A page that stands still draws no scene by itself: until 2026-12-31 a level that
 * was ready after the last scene showed only once the camera moved.
 */
export class LevelArrival {
  /** Messages being sent. */
  private open = 0;
  /** The last message the viewport has whole, and when. */
  private last: number | null = null;
  private sentAt = 0;

  sending(): void {
    this.open++;
  }

  /** A message sent whole (its id), or given up (null: another level's turn, or refused). */
  sent(id: number | null, now = performance.now()): void {
    this.open = Math.max(0, this.open - 1);
    if (id === null) return;
    this.last = id;
    this.sentAt = now;
  }

  pending(snap: { levelDone?: number | null; levelRevealing?: boolean }, now: number): boolean {
    if (this.open > 0 || snap.levelRevealing) return true;
    if (this.last === null) return false;
    // An app from before this names none; a level thread that died names it never.
    if (snap.levelDone === this.last || now - this.sentAt > ARRIVAL_WAIT_MS) this.last = null;
    return this.last !== null;
  }
}

/** How long the page waits to hear of a level sent (ms): the largest theatres take the level thread some seconds. */
export const ARRIVAL_WAIT_MS = 60_000;

/**
 * When a view that stands still has to draw its scene again because something arrived: once when the last upload is
 * through (rows, columns, or the app's level, `NativeRenderer.levelPending`), and in every frame while the app's
 * viewport shows a big level a slab per scene drawn.
 */
export class SceneAgain {
  private was = false;

  /** Another renderer: nothing of the last one's is on its way. */
  reset(): void {
    this.was = false;
  }

  /** The scenes to draw from this frame on: asked once a frame. */
  frames(renderer: object): number {
    const r = renderer as { uploadsPending?: boolean; levelPending?: boolean; levelRevealing?: boolean };
    // Both read in every frame: reading them is what asks the viewport how far it is.
    const uploads = r.uploadsPending ?? false;
    const level = r.levelPending ?? false;
    const through = this.was && !uploads && !level;
    this.was = uploads || level;
    return through || r.levelRevealing ? 1 : 0;
  }
}

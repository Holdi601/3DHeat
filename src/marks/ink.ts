/**
 * Pen and finger on the view (no. 40): a pen or one finger draws and clicks where a tool takes the press, as the
 * plain left mouse button does; two fingers always move the map.
 *
 * The camera (`render/camera.ts`) takes every touch and pen pointer, and stops the browser's mouse events for
 * them. This router hands the first pointer of a gesture to the tools' mouse handlers instead, as the pointer
 * event itself (a `PointerEvent` is a `MouseEvent`: its button, position and keys read the same). While a tool
 * takes the press (`owns`), the camera leaves one pointer's drag alone; a second finger ends the tool's gesture
 * (`cancel`) and the two fingers pan, zoom and turn the map. A pen comes first: fingers down while it is are the
 * hand resting beside it (`palms`), neither drawing nor moving the map.
 */

/** What the router drives: the tools' own handlers. */
export interface InkHands {
  /** Asked right after `down`: whether the press is a tool's (draws, marks, a volume's handle), not the camera's drag. */
  takes(e: MouseEvent): boolean;
  down(e: MouseEvent): void;
  move(e: MouseEvent): void;
  up(e: MouseEvent): void;
  /** The gesture ends without its release: a second finger came. Nothing half-drawn stays. */
  cancel(): void;
}

/** The pointers the router takes: a pen and a finger, never the mouse (its own events serve it). */
export const inks = (kind: string): boolean => kind === 'pen' || kind === 'touch';

export class InkPointers {
  /** The fingers down on the view (a pen's hand resting is not among them: `palms`). */
  private readonly touches = new Set<number>();
  /** The pen down, if one is: it has the gesture, and fingers then are a resting hand. */
  private pen: number | null = null;
  /** Fingers down while a pen is: a palm beside the pen, never the tools' and never a second finger. */
  private readonly palms = new Set<number>();
  /** The pointer whose gesture the tools have, from its press to its release. */
  private lead: number | null = null;
  /** The lead's press was a tool's: the camera leaves its drag alone. */
  private taken = false;

  constructor(private readonly hands: InkHands) {}

  /** A tool has the gesture: the camera must not move with its pointer. */
  get owns(): boolean {
    return this.lead !== null && this.taken;
  }

  down(e: PointerEvent): void {
    if (!inks(e.pointerType)) return;
    if (e.pointerType === 'pen') {
      if (this.pen !== null) return;
      // A hand put down before the pen (a palm, or a finger that began a stroke): its gesture goes, nothing stays.
      if (this.lead !== null) this.drop();
      for (const id of this.touches) this.palms.add(id);
      this.touches.clear();
      this.pen = e.pointerId;
      this.start(e);
      return;
    }
    if (this.pen !== null) {
      this.palms.add(e.pointerId);
      return;
    }
    this.touches.add(e.pointerId);
    if (this.touches.size === 1) return this.start(e);
    // A second finger: the map moves; the tool's gesture ends with nothing half-drawn.
    if (this.lead !== null) this.drop();
  }

  move(e: PointerEvent): void {
    if (e.pointerId === this.lead) this.hands.move(e);
  }

  up(e: PointerEvent): void {
    if (!this.release(e.pointerId)) return;
    if (e.pointerId !== this.lead) return;
    this.lead = null;
    this.taken = false;
    this.hands.up(e);
  }

  /** The pointer was taken away (the browser's own gesture, a lost capture): as a second finger, nothing stays. */
  lost(e: PointerEvent): void {
    if (!this.release(e.pointerId)) return;
    if (e.pointerId === this.lead) this.drop();
  }

  private start(e: PointerEvent): void {
    this.lead = e.pointerId;
    this.hands.down(e);
    this.taken = this.hands.takes(e);
  }

  private drop(): void {
    this.lead = null;
    this.taken = false;
    this.hands.cancel();
  }

  /** Forget a pointer let go; false for a palm or one never seen. */
  private release(id: number): boolean {
    if (this.palms.delete(id)) return false;
    if (id === this.pen) {
      this.pen = null;
      return true;
    }
    return this.touches.delete(id);
  }
}

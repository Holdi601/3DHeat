/**
 * The mouse, pen and fingers down on the World map, by their id. While a pen is down a touch is the hand resting
 * beside it: it is not taken, and touches already down when the pen comes are let go (as in the other tabs' views,
 * `marks/ink.ts`). Taken for a second finger, a palm zoomed the map.
 */
export class MapPointers extends Map<number, { x: number; y: number }> {
  private pen: number | null = null;

  /** Takes a pointer that comes down; false: it is a palm. */
  press(e: Pick<PointerEvent, 'pointerId' | 'pointerType' | 'clientX' | 'clientY'>): boolean {
    if (e.pointerType === 'touch' && this.pen !== null) return false;
    if (e.pointerType === 'pen') {
      this.clear();
      this.pen = e.pointerId;
    }
    this.set(e.pointerId, { x: e.clientX, y: e.clientY });
    return true;
  }

  /** A pointer left; false: it was none of these. */
  lift(id: number): boolean {
    if (this.pen === id) this.pen = null;
    return this.delete(id);
  }
}

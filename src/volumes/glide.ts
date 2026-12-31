/**
 * What someone else in a session moves - an area dragged or made bigger, a chart moved - comes a few times a second
 * and not evenly: put where it says each time, it would hop. The document has the new place at once (counts and
 * charts go by it); what is drawn goes there from where it is drawn now, over the time to the next one.
 */

/** A little more than the time between two edits of a drag, with the line's jitter. */
export const GLIDE_MS = 240;
const ANGLES = new Set(['yaw', 'pitch', 'roll']);
const TURN = Math.PI * 2;

/** `b` with its numbers `f` of the way from those of `a`; `b` itself where the two are not of one form. */
function between<T>(a: T, b: T, f: number, key = ''): T {
  if (typeof a === 'number' && typeof b === 'number') {
    let d = b - a;
    if (ANGLES.has(key)) d -= Math.round(d / TURN) * TURN;
    return (a + d * f) as T;
  }
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length ? (b.map((x, i) => between(a[i], x, f)) as T) : b;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const from = a as Record<string, unknown>;
    return Object.fromEntries(Object.entries(b).map(([k, x]) => [k, k in from ? between(from[k], x, f, k) : x])) as T;
  }
  return b;
}

export class Glides<T extends object> {
  private going = new Map<string, { from: T; at: number }>();

  constructor(private now: () => number = () => performance.now()) {}

  /** `id` was at `was` and is at `is` from now on, by someone else's hand. */
  note(id: string, was: T, is: T): void {
    if (was === is || JSON.stringify(was) === JSON.stringify(is)) return;
    this.going.set(id, { from: this.shown(id, was), at: this.now() });
  }

  /** Where `id`, at `is`, is drawn now. */
  shown(id: string, is: T): T {
    const g = this.going.get(id);
    if (!g) return is;
    const f = (this.now() - g.at) / GLIDE_MS;
    if (f >= 1) {
      this.going.delete(id);
      return is;
    }
    return between(g.from, is, Math.max(0, f));
  }

  /** Whether `id`, or anything, is on its way. */
  moving(id?: string): boolean {
    if (id !== undefined) return this.going.has(id);
    for (const [k, g] of this.going) if (this.now() - g.at >= GLIDE_MS) this.going.delete(k);
    return this.going.size > 0;
  }

  /** For the one who draws the frames: whether this one differs from the last - something on its way, or just there. */
  step(): boolean {
    const was = this.stepped;
    this.stepped = this.moving();
    return was || this.stepped;
  }
  private stepped = false;

  /** Moved here by hand: at once. */
  stop(id: string): void {
    this.going.delete(id);
  }
}

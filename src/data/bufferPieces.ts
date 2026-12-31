/**
 * A worker's big result handed to the page a piece a frame.
 *
 * A big level's arrays come to 1 GB and more. They are handed over, not copied, and still the message that brings them
 * all holds the page for 50 ms, and the browser's garbage collector, told of a gigabyte at once, for 30 ms more. So
 * every big buffer comes in a message of its own, the next one only after the page has drawn a frame, and the last
 * message brings everything else, with a note of where each buffer goes (`Hole`).
 */

/** Buffers smaller than this stay in the last message. */
export const PIECE_BYTES = 4 << 20;

const VIEWS = { Float32Array, Uint32Array, Uint16Array, Uint8Array, Int32Array, Int16Array, Int8Array, Uint8ClampedArray, Float64Array };
type View = InstanceType<(typeof VIEWS)[keyof typeof VIEWS]>;

/** Where a view goes that came ahead: `holder[key]` is a view of buffer `piece`; one `view` number is one array. */
export interface Hole {
  holder: Record<string | number, unknown>;
  key: string | number;
  piece: number;
  view: number;
  type: keyof typeof VIEWS;
  offset: number;
  length: number;
}

/**
 * `value` without the views of its big buffers (of `buffers`, those to be handed over): `rest` is a copy where
 * something was taken out and the value's own objects elsewhere; what is one object in `value` is one in `rest`.
 */
export function takeApart<T extends object>(value: T, buffers: Iterable<unknown>, least = PIECE_BYTES): { rest: T; holes: Hole[]; pieces: ArrayBuffer[] } {
  const number = new Map<ArrayBufferLike, number>();
  for (const b of buffers) if (b instanceof ArrayBuffer && b.byteLength >= least && !number.has(b)) number.set(b, number.size);
  const holes: Hole[] = [];
  const views = new Map<object, number>();
  const seen = new Map<object, object>();
  const walk = (v: object): object => {
    const known = seen.get(v);
    if (known) return known;
    if (!Array.isArray(v) && Object.getPrototypeOf(v) !== Object.prototype) return v;
    seen.set(v, v);
    let out: Record<string | number, unknown> | null = null;
    const mine: Omit<Hole, 'holder'>[] = [];
    for (const key of Array.isArray(v) ? v.keys() : Object.keys(v)) {
      const child = (v as Record<string | number, unknown>)[key];
      if (!child || typeof child !== 'object') continue;
      let next: unknown = child;
      if (ArrayBuffer.isView(child)) {
        const piece = number.get(child.buffer);
        const type = child.constructor.name as keyof typeof VIEWS;
        if (piece === undefined || !(type in VIEWS)) continue;
        if (!views.has(child)) views.set(child, views.size);
        mine.push({ key, piece, view: views.get(child)!, type, offset: child.byteOffset, length: (child as View).length });
        next = null;
      } else next = walk(child);
      if (next !== child) (out ??= (Array.isArray(v) ? [...v] : { ...v }) as Record<string | number, unknown>)[key] = next;
    }
    if (!out) return v;
    seen.set(v, out);
    for (const h of mine) holes.push({ holder: out, ...h });
    return out;
  };
  const rest = walk(value) as T;
  return { rest, holes, pieces: [...number.keys()] as ArrayBuffer[] };
}

/** Puts the views back where they were taken from; `pieces` are the buffers as they came. */
export function putTogether(holes: Hole[], pieces: ArrayBuffer[]): void {
  const views = new Map<number, View>();
  for (const h of holes) {
    let v = views.get(h.view);
    if (!v) views.set(h.view, (v = new VIEWS[h.type](pieces[h.piece], h.offset, h.length)));
    h.holder[h.key] = v;
  }
}

/** Runs `f` after the page has drawn once more; a hidden page draws nothing and does not wait for it. */
export function afterFrame(f: () => void): void {
  let done = false;
  const once = () => {
    if (done) return;
    done = true;
    f();
  };
  setTimeout(once, 100);
  // The timer behind the frame: past its drawing, not before it.
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(once, 0));
}

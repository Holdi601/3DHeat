/**
 * A big file read by place, not whole: a level file of gigabytes handed over a piece at a time, so the memory holds
 * the pieces in use and not the file beside everything made of it.
 *
 * The reader (`modelParse.ts`) is a generator that asks for bytes (`BytesWanted`) and gets them (`BytesGiven`):
 * `readWhole` answers it from a file already in memory, `readRanges` from ranges of one on disk or behind a URL.
 */

export interface BytesWanted {
  start: number;
  length: number;
  /** Others will ask for the same bytes next (attributes lying side by side): keep them. */
  again?: boolean;
}

export interface BytesGiven {
  bytes: Uint8Array<ArrayBuffer>;
  /** Nobody else has these bytes, and they are all of their buffer: the reader may keep the buffer itself. */
  own: boolean;
}

export type ByteSteps<T> = Generator<BytesWanted, T, BytesGiven>;

/** Asks for smaller pieces than this read the whole block round them, so neighbours cost no read of their own. */
export const BLOCK_BYTES = 4 * 1024 * 1024;
/** Blocks kept, together; the one used last always is. */
export const KEEP_BYTES = 128 * 1024 * 1024;

const outside = (w: BytesWanted, size: number): boolean => !(w.start >= 0 && w.length >= 0 && w.start + w.length <= size);

/** Runs a reader over bytes in memory. */
export function readWhole<T>(steps: ByteSteps<T>, bytes: Uint8Array<ArrayBuffer>): T {
  let step = steps.next();
  while (!step.done) {
    const w = step.value;
    step = outside(w, bytes.length)
      ? steps.throw(new RangeError('the file ends before what it says it holds'))
      : steps.next({ bytes: bytes.subarray(w.start, w.start + w.length), own: false });
  }
  return step.value;
}

/** A file's ranges, with the blocks read last kept. */
export class RangeBytes {
  private held: Array<{ start: number; bytes: Uint8Array<ArrayBuffer> }> = [];

  constructor(
    readonly size: number,
    private readonly range: (start: number, length: number) => Promise<ArrayBuffer>,
    /** The file's beginning, where it is there already. */
    head: ArrayBuffer | null = null,
  ) {
    if (head) this.held.push({ start: 0, bytes: new Uint8Array(head) });
  }

  /** Bytes kept, for a test. */
  get heldBytes(): number {
    return this.held.reduce((a, h) => a + h.bytes.length, 0);
  }

  /** The bytes, if they are there already. */
  have(w: BytesWanted): BytesGiven | null {
    for (let i = this.held.length - 1; i >= 0; i--) {
      const h = this.held[i];
      const at = w.start - h.start;
      if (at < 0 || at + w.length > h.bytes.length) continue;
      if (i !== this.held.length - 1) {
        this.held.splice(i, 1);
        this.held.push(h);
      }
      return { bytes: h.bytes.subarray(at, at + w.length), own: false };
    }
    return null;
  }

  async read(w: BytesWanted): Promise<BytesGiven> {
    if (outside(w, this.size)) throw new RangeError('the file ends before what it says it holds');
    const have = this.have(w);
    if (have) return have;
    if (w.length >= BLOCK_BYTES && !w.again) return { bytes: await this.fetch(w.start, w.length), own: true };
    const start = w.again && w.length >= BLOCK_BYTES ? w.start : Math.floor(w.start / BLOCK_BYTES) * BLOCK_BYTES;
    const end = w.again && w.length >= BLOCK_BYTES ? w.start + w.length : Math.min(this.size, Math.ceil((w.start + w.length) / BLOCK_BYTES) * BLOCK_BYTES);
    // Room for it first, so both are never there.
    let kept = this.heldBytes;
    while (this.held.length && kept + (end - start) > KEEP_BYTES) kept -= this.held.shift()!.bytes.length;
    this.held.push({ start, bytes: await this.fetch(start, end - start) });
    return this.have(w)!;
  }

  private async fetch(start: number, length: number): Promise<Uint8Array<ArrayBuffer>> {
    const b = await this.range(start, length);
    if (b.byteLength !== length) throw new Error('the file changed while it was read');
    return new Uint8Array(b);
  }
}

/** Runs a reader over the `length` bytes at `start` of a file read by ranges. */
export async function readRanges<T>(steps: ByteSteps<T>, file: RangeBytes, start: number, length: number): Promise<T> {
  let step = steps.next();
  while (!step.done) {
    const w = step.value;
    if (outside(w, length)) {
      step = steps.throw(new RangeError('the file ends before what it says it holds'));
      continue;
    }
    const at = { ...w, start: start + w.start };
    step = steps.next(file.have(at) ?? (await file.read(at)));
  }
  return step.value;
}

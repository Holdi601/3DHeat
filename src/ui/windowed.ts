/**
 * Which blocks of a long list are put on the page: those in sight and one on
 * either side. The rest is empty space of their height, so a list of any
 * length costs what its box shows.
 */
export class Windowed {
  /** Heights as laid out, by block; the rest takes the mean of them. */
  private heights = new Map<number, number>();
  private sum = 0;
  private measured = 0;

  constructor(
    readonly rows: number,
    /** Rows a block. */
    readonly block: number,
    /** A row's height until one is laid out, px. */
    private readonly guess: number,
  ) {}

  get blocks(): number {
    return Math.ceil(this.rows / this.block);
  }

  private rowsOf(i: number): number {
    return Math.min(this.block, this.rows - i * this.block);
  }

  height(i: number): number {
    return this.heights.get(i) ?? this.rowsOf(i) * (this.measured ? this.sum / this.measured : this.guess);
  }

  /** A block's height as laid out; true where it is news. */
  took(i: number, px: number): boolean {
    if (i < 0 || i >= this.blocks || !(px > 0)) return false;
    const was = this.heights.get(i);
    if (was !== undefined && Math.abs(was - px) < 0.5) return false;
    if (was === undefined) this.measured += this.rowsOf(i);
    this.sum += px - (was ?? 0);
    this.heights.set(i, px);
    return true;
  }

  /** The blocks `from` to `to` (the last left out) for a box `view` px high scrolled to `top`, and the space before and after them. */
  at(top: number, view: number): { from: number; to: number; before: number; after: number } {
    const n = this.blocks;
    let y = 0;
    let first = 0;
    while (first < n - 1 && y + this.height(first) <= top) y += this.height(first++);
    let last = first;
    let end = y + (n ? this.height(first) : 0);
    while (last < n - 1 && end < top + view) end += this.height(++last);
    const from = Math.max(0, first - 1);
    const to = Math.min(n, last + 2);
    let before = 0;
    let after = 0;
    for (let i = 0; i < from; i++) before += this.height(i);
    for (let i = to; i < n; i++) after += this.height(i);
    return { from, to, before, after };
  }
}

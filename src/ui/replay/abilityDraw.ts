/** Where the words over the view have room, apart from the page so it can be tested (`labelRoom.ts`). */

/** The grid cell `Placer` sorts written boxes by, CSS pixels. */
const READ_CELL = 64;
/** Chains `Placer` keeps the written boxes in, a power of two. */
const CHAINS = 1024;

/** Whether a box lies at least partly in the picture. */
export const inPicture = (i: Written, width: number, height: number) => i.x > -i.w && i.x < width + i.w && i.y > -i.h && i.y < height + i.h;

/**
 * Words written one after another where each can be read: one that would lie over a word written before is counted
 * at the first written it lies over (`more`). The written ones are kept by the cells of a grid they cover, so
 * thousands of words (a fight's events) are weighed against the few near each, not against all written before.
 */
export class Placer<T extends Written> {
  out: { item: T; more: number }[] = [];
  /** Whose each written one is, as `add` and `place` were told. */
  owners = new Int32Array(256);
  /**
   * Per cell a chain of the written ones over it: the last of it (`heads`), then per link the written one and the link
   * before. Cells share a chain where their numbers fold onto the same: the boxes are compared anyway. Arrays that stay,
   * a list a cell was an object a cell every frame.
   */
  private readonly heads = new Int32Array(CHAINS);
  private links = new Int32Array(2048);
  private linked = 0;
  private cols = 0;
  constructor(width: number) {
    this.begin(width);
  }
  /** A new pass: nothing written yet. The last one's `out` stays its reader's. */
  begin(width: number): void {
    this.cols = Math.ceil((width + 2 * READ_CELL) / READ_CELL) + 1;
    this.out = [];
    this.heads.fill(-1);
    this.linked = 0;
  }
  /** Written whatever lies under it (placed already by its owner). */
  add(item: T, owner = 0): void {
    const j = this.out.push({ item, more: 0 }) - 1;
    if (j >= this.owners.length) this.owners = longer(this.owners);
    this.owners[j] = owner;
    const x0 = Math.max(-1, Math.floor((item.x - item.w / 2) / READ_CELL));
    const x1 = Math.min(this.cols - 2, Math.floor((item.x + item.w / 2) / READ_CELL));
    const y1 = Math.floor((item.y + item.h / 2) / READ_CELL);
    for (let y = Math.floor((item.y - item.h / 2) / READ_CELL); y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const c = (y * this.cols + x + 1) & (CHAINS - 1);
        const l = this.linked++;
        if (l * 2 + 1 >= this.links.length) this.links = longer(this.links);
        this.links[l * 2] = j;
        this.links[l * 2 + 1] = this.heads[c];
        this.heads[c] = l;
      }
    }
  }
  /** Written if it lies over none written, else counted at the first written it lies over; whether written. */
  place(item: T, owner = 0): boolean {
    let hit = -1;
    const { out, heads, links } = this;
    const x0 = Math.max(-1, Math.floor((item.x - item.w / 2) / READ_CELL));
    const x1 = Math.min(this.cols - 2, Math.floor((item.x + item.w / 2) / READ_CELL));
    const y1 = Math.floor((item.y + item.h / 2) / READ_CELL);
    for (let y = Math.floor((item.y - item.h / 2) / READ_CELL); y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        for (let l = heads[(y * this.cols + x + 1) & (CHAINS - 1)]; l >= 0; l = links[l * 2 + 1]) {
          const j = links[l * 2];
          if (hit >= 0 && j >= hit) continue;
          const o = out[j].item;
          if (Math.abs(o.x - item.x) * 2 < o.w + item.w && Math.abs(o.y - item.y) * 2 < o.h + item.h) hit = j;
        }
      }
    }
    if (hit >= 0) {
      out[hit].more++;
      return false;
    }
    this.add(item, owner);
    return true;
  }
}

function longer(a: Int32Array): Int32Array<ArrayBuffer> {
  const b = new Int32Array(a.length * 2);
  b.set(a);
  return b;
}

/** Something written at a place on screen: its box's middle, its size, and how far it is from the eye. */
export interface Written {
  key: number;
  x: number;
  y: number;
  w: number;
  h: number;
  far: number;
}

/**
 * What of `items` is written so that everything can be read: the nearest first, whatever would lie over one that is
 * there already left out and counted at it (`more`: "+2"). No fixed number: as many as the picture has room for. What
 * lies outside the picture is left out uncounted. `was`: the keys written last time, which keep their place against
 * one only a little nearer, so two of a distance do not take turns; it is set to those written now.
 */
export function readable<T extends Written>(items: readonly T[], width: number, height: number, was: Set<number>): { item: T; more: number }[] {
  const rank = (i: T) => (was.has(i.key) ? i.far * 0.8 : i.far);
  const room = new Placer<T>(width);
  for (const item of items.filter((i) => inPicture(i, width, height)).sort((a, b) => rank(a) - rank(b))) room.place(item);
  const out = room.out;
  was.clear();
  for (const o of out) was.add(o.item.key);
  return out;
}

import type { GunClass, Shot } from './weapons';

const GUNS: readonly GunClass[] = ['', 'main', 'secondary', 'aa', 'torpedo'];
/** Of a shot: from, along, speed, range, arc, where it struck (NaN: not said). */
const FLOATS = 12;

/**
 * A replay's shots in the order they were fired, as numbers side by side: 65 bytes a shot. As objects they were 200
 * and more, and with a million of them every collection of the page's memory had them all to look at while the view
 * stood still.
 */
export class ShotRows {
  length = 0;
  private t = new Float64Array(0);
  private row = new Uint32Array(0);
  /** Who fired, where the round is flown from where they were; -1: from `o`. */
  private person = new Int32Array(0);
  private gun = new Uint8Array(0);
  private f = new Float32Array(0);
  /** The shots' places by time; null: they came in order. */
  private order: Uint32Array | null = null;

  add(s: Shot): void {
    const i = this.length++;
    if (i === this.t.length) this.grow(Math.max(256, i * 2));
    this.t[i] = s.t;
    this.row[i] = s.row;
    this.person[i] = s.person ?? -1;
    this.gun[i] = Math.max(0, GUNS.indexOf(s.gun ?? ''));
    const f = this.f;
    let k = i * FLOATS;
    f[k++] = s.o[0];
    f[k++] = s.o[1];
    f[k++] = s.o[2];
    f[k++] = s.dir[0];
    f[k++] = s.dir[1];
    f[k++] = s.dir[2];
    f[k++] = s.speed;
    f[k++] = s.range;
    f[k++] = s.arc ?? 0;
    f[k++] = s.end ? s.end[0] : NaN;
    f[k++] = s.end ? s.end[1] : NaN;
    f[k] = s.end ? s.end[2] : NaN;
  }

  /** Every shot is in: put in the order of time, the room not needed let go. */
  done(): void {
    this.grow(this.length);
    const t = this.t;
    let i = 1;
    while (i < t.length && t[i] >= t[i - 1]) i++;
    if (i < t.length) this.order = Uint32Array.from(t, (_, k) => k).sort((a, b) => t[a] - t[b] || a - b);
  }

  /** When shot `i` was fired. */
  at(i: number): number {
    return this.t[this.order ? this.order[i] : i];
  }

  rowOf(i: number): number {
    return this.row[this.order ? this.order[i] : i];
  }

  /** The first shot fired at `t` or later. */
  from(t: number): number {
    let lo = 0;
    let hi = this.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.at(mid) < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  get(i: number): Shot {
    const j = this.order ? this.order[i] : i;
    const f = this.f;
    const k = j * FLOATS;
    const s: Shot = { t: this.t[j], row: this.row[j], o: [f[k], f[k + 1], f[k + 2]], dir: [f[k + 3], f[k + 4], f[k + 5]], speed: f[k + 6], range: f[k + 7], arc: f[k + 8], gun: GUNS[this.gun[j]] };
    if (!Number.isNaN(f[k + 9])) s.end = [f[k + 9], f[k + 10], f[k + 11]];
    if (this.person[j] >= 0) s.person = this.person[j];
    return s;
  }

  private grow(n: number): void {
    const to = <T extends Float64Array | Float32Array | Uint32Array | Int32Array | Uint8Array>(a: T, of: number): T => {
      const b = new (a.constructor as new (n: number) => T)(n * of);
      b.set(a.length > b.length ? a.subarray(0, b.length) : a);
      return b;
    };
    this.t = to(this.t, 1);
    this.row = to(this.row, 1);
    this.person = to(this.person, 1);
    this.gun = to(this.gun, 1);
    this.f = to(this.f, FLOATS);
  }
}

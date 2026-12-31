/**
 * The few rows the search judges from (`../core/few.ts`) where many recordings lie end to end in the app's core: by
 * their time, as one load of them has them, and in the search's own thread, for they may be millions. The columns are
 * asked for some megabytes at a time and held packed.
 */

import { ColumnPacker, PACK_MIN_ROWS, putKept, rowReader, type RowRead, type Values } from '../../data/packed';
import { TEAM_RAW, type TeamMapSpec } from '../../data/teamSides';
import type { AttributeColumn, Dataset, WholeRows } from '../../state/types';
import { comingColumn } from '../away/parcel';
import { BagReader } from '../core/bag';
import { linedUp, ROLES, type CoreSearch } from '../core/few';
import type { DuelPlan, KeepPlan } from '../core/plan';

/** More rows than this are not few: with every column about 1.5 GB in the search's thread. */
export const MOST_KEPT_MANY = 8_000_000;
/** Bytes asked of the core at once: an answer is there twice until it is taken apart. */
const ASK = 64 << 20;

export interface ManyRows {
  plan: KeepPlan;
  /** Rows of all recordings. */
  rows: number;
  /** How the teams are lined up, where they are. */
  teams?: TeamMapSpec;
  /** The columns read at once; any other when it is asked for. */
  names: string[];
}

type Of = 'all' | 'near';

export class FewOfMany {
  private rows = new Uint32Array(0);
  private added = new Uint32Array(0);
  /** Per row of `near`: its place in `all`, or behind those its place among the added. */
  private from = new Uint32Array(0);
  /** Each of all's rows' place as the core gave them, and of the added ones likewise. */
  private order: Uint32Array | null = null;
  private addedOrder: Uint32Array | null = null;
  private whole!: WholeRows;
  readonly made: Partial<Record<Of, Dataset>> = {};
  private readonly there: Record<Of, Set<string>> = { all: new Set(), near: new Set() };
  private readonly packer = new ColumnPacker();

  /** `of`: the shared lists (`shelf.ts`); its rows are not read. */
  constructor(
    private readonly of: Dataset,
    private readonly core: CoreSearch,
    private readonly about: ManyRows,
  ) {}

  async pick(onProgress?: (fraction: number) => void): Promise<Dataset> {
    const { plan, rows } = this.about;
    const kept = new BagReader(await this.core.keep(plan, onProgress));
    this.rows = kept.get('rows', 'u32').slice();
    if (this.rows.length > MOST_KEPT_MANY) throw new Error(`${this.rows.length} rows are not few`);
    const filled = kept.get('filled', 'f64');
    const time = (await this.ask(['@time'], false)).get('@time')!;
    this.order = byTime(time);
    this.whole = {
      rows,
      weight: put(kept.get('weight', 'u32'), this.order),
      dwellCap: kept.num('cap'),
      filled: Object.fromEntries(plan.filled.map((f, i) => [f.col, filled[i]])),
      pace: kept.has('pace') ? kept.get('pace', 'u8').slice() : null,
    };
    return this.make('all', this.about.names);
  }

  /** `all` with the rows that say how each fight's two sides stood. */
  async around(plan: DuelPlan): Promise<Dataset> {
    this.added = new BagReader(await this.core.duels(plan)).get('rows', 'u32').slice();
    const { rows, added, order, made } = this;
    const time = (await this.ask(['@time'], true)).get('@time')!;
    this.addedOrder = byTime(time);
    const late = put(time, this.addedOrder);
    const first = made.all!.time!;
    const lateRow = put(added, this.addedOrder);
    this.from = new Uint32Array(rows.length + added.length);
    for (let i = 0, j = 0, o = 0; o < this.from.length; o++) {
      const old = j >= late.length || (i < first.length && (first[i] < late[j] || (first[i] === late[j] && rows[order ? order[i] : i] < lateRow[j])));
      this.from[o] = old ? i++ : rows.length + j++;
    }
    return this.make('near', [...this.there.all]);
  }

  /** Has these columns there. */
  async fill(which: Of, names: string[]): Promise<void> {
    const ds = this.made[which]!;
    const missing = [...new Set(names)].filter((n) => !this.there[which].has(n));
    // Those of `near` are put together from those of `all`.
    if (which === 'near') await this.fill('all', missing);
    const core = missing.filter((n) => n !== TEAM_RAW);
    const each = Math.max(1, Math.floor(ASK / 4 / Math.max(1, which === 'all' ? this.rows.length : this.added.length)));
    for (let k = 0; k < core.length; k += each) {
      const part = core.slice(k, k + each);
      const got = await this.ask(part, which === 'near');
      for (const n of part) {
        const a = this.column(which, n);
        const labels = a.categories ? Math.max(1, a.categories.length) : null;
        if (which === 'all') this.put(a, ds.count, put(got.get(n)!, this.order), labels);
        else this.put(a, ds.count, this.both(rowReader(this.column('all', n)), put(got.get(n)!, this.addedOrder), labels === null), labels);
      }
    }
    if (missing.includes(TEAM_RAW)) {
      const raw = which === 'all' ? put((await this.ask(['@team'], false)).get('@team')!, this.order) : this.both(rowReader(this.column('all', TEAM_RAW)), put((await this.ask(['@team'], true)).get('@team')!, this.addedOrder), false);
      const a = this.column(which, TEAM_RAW);
      this.put(a, ds.count, raw, Math.max(1, a.categories?.length ?? 65536));
    }
    for (const n of missing) this.there[which].add(n);
  }

  private column(which: Of, name: string): AttributeColumn {
    const a = this.made[which]!.attrs.find((x) => x.name === name);
    if (!a) throw new Error(`no column ${name}`);
    return a;
  }

  private put(a: AttributeColumn, n: number, v: Values, labels: number | null): void {
    // A label no list has (nobody's) goes as it is.
    const packs = n >= PACK_MIN_ROWS && (labels === null || v.every((x) => x < labels));
    putKept(a, n, packs ? this.packer.pack(v, n, labels) : { kind: 'dense', data: v });
  }

  /** The kept rows' values and the added ones' in the order of `near`. */
  private both(kept: RowRead, added: Values, numbers: boolean): Float32Array | Uint32Array {
    const n = this.rows.length;
    const out = numbers ? new Float32Array(this.from.length) : new Uint32Array(this.from.length);
    for (let o = 0; o < out.length; o++) {
      const f = this.from[o];
      out[o] = f < n ? kept(f) : added[f - n];
    }
    return out;
  }

  private async make(which: Of, names: string[]): Promise<Dataset> {
    const { of, about, made } = this;
    const roles = ROLES.filter(([k]) => of[k]);
    const count = which === 'all' ? this.rows.length : this.from.length;
    const role: Record<string, Values> = {};
    const order = which === 'all' ? this.order : this.addedOrder;
    for (const [k, n] of roles) {
      let v = put((await this.ask([n], which === 'near')).get(n)!, order);
      if (k === 'teamId') {
        const spec = about.teams;
        const session = of.sessionId ? put((await this.ask(['@session'], which === 'near')).get('@session')!, order) : null;
        const round = spec?.roundColumn ? put((await this.ask([spec.roundColumn], which === 'near')).get(spec.roundColumn)!, order) : null;
        v = linedUp(v, spec, session, round);
      }
      if (which === 'near') {
        const had = made.all![k] as Values;
        v = this.both((r) => had[r], v, v instanceof Float32Array);
        if (k === 'teamId') v = Uint16Array.from(v);
      }
      role[k] = v;
    }
    const ds: Dataset = {
      ...of,
      ...(role as Partial<Dataset>),
      count,
      pitch: null,
      pyTrue: undefined,
      sessionRows: null,
      attrs: of.attrs.map(({ name, kind, min, max, categories }) => comingColumn({ name, kind, min, max, ...(categories ? { categories } : {}) }, which)),
      whole: { ...this.whole, weight: which === 'all' ? this.whole.weight : Uint32Array.from(this.from, (f) => (f < this.rows.length ? this.whole.weight[f] : 0)) },
    };
    made[which] = ds;
    await this.fill(which, names);
    return ds;
  }

  private async ask(names: string[], added: boolean): Promise<Map<string, Values>> {
    const b = new BagReader(await this.core.gather(names, added));
    return new Map(names.map((n) => [n, b.any(n) as Values]));
  }
}

/** `v` in this order, in an array of its own. */
function put<T extends Values>(v: T, order: Uint32Array | null): T {
  const out = new (v.constructor as new (n: number) => T)(v.length);
  if (order) for (let i = 0; i < order.length; i++) out[i] = v[order[i]];
  else out.set(v);
  return out;
}

/**
 * The places of `time`'s values from the earliest to the latest, the first of equal ones first; null where they lie so.
 * Each recording's rows are in order already, so the runs are only merged.
 */
export function byTime(time: ArrayLike<number>): Uint32Array | null {
  const n = time.length;
  let runs = [0];
  for (let i = 1; i < n; i++) if (time[i] < time[i - 1]) runs.push(i);
  if (runs.length === 1) return null;
  let from = Uint32Array.from({ length: n }, (_, i) => i);
  let to = new Uint32Array(n);
  while (runs.length > 1) {
    const next: number[] = [];
    for (let k = 0; k < runs.length; k += 2) {
      let i = runs[k];
      next.push(i);
      const mid = runs[k + 1] ?? n;
      const end = runs[k + 2] ?? n;
      let j = mid;
      for (let o = i; o < end; o++) to[o] = j >= end || (i < mid && !(time[from[j]] < time[from[i]])) ? from[i++] : from[j++];
    }
    runs = next;
    [from, to] = [to, from];
  }
  return from;
}

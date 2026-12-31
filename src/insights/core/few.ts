/**
 * The few rows the search judges from, where the app's core holds the load: picked by the core out of every row
 * (`keep.rs`), put together here as a dataset like the loaded one. Its columns come when they are asked for.
 */

import { putKept, type Values } from '../../data/packed';
import { TEAM_RAW, teamMapOf, type TeamMapSpec } from '../../data/teamSides';
import type { AttributeColumn, Dataset, WholeRows } from '../../state/types';
import { BagReader, type Bag } from './bag';
import { countable, keepPlan, type CountPlan, type DuelPlan, type KeepPlan } from './plan';

/** The core's side of a search (`transport.ts`): one search each. Every promise rejects once it is closed. */
export interface CoreSearch {
  keep(plan: KeepPlan, onProgress?: (fraction: number) => void): Promise<Bag>;
  /** The values of columns at the kept rows, or at those `duels` added. */
  gather(names: string[], added: boolean): Promise<Bag>;
  count(plan: CountPlan, onProgress?: (fraction: number) => void): Promise<Bag>;
  duels(plan: DuelPlan): Promise<Bag>;
  close(): void;
}

/** More rows than this are not few: the page searches its own copy then. */
export const MOST_KEPT = 60_000_000;
/** Of many recordings put aside, whose search has a limit of its own whatever their number (`insights/many`). */
export const MOST_KEPT_MANY = 4_000_000;

/** Whether the core's rows are the ones on the screen, so that it can count them for the page. */
export function coreCounts(ds: Dataset): boolean {
  const n = ds.native;
  if (!n || ds.fromRow || !countable(ds)) return false;
  // Rows taken out of the load on the page, or teams grouped in a way the core is not told.
  if (ds.count !== (n.coreRow?.length ?? Math.ceil(n.rows / n.pageStep))) return false;
  return !ds.attrs.some((a) => a.name === TEAM_RAW) || !!teamMapOf(ds);
}

/** Whether the page has every row the core has, and every column in its memory: none left in the files. */
export function pageHoldsAll(ds: Dataset): boolean {
  const n = ds.native;
  return !n || (n.pageStep <= 1 && !n.coreRow && n.onDemand.length === 0);
}

const NONE = new Uint8Array(0);
const ROLES = [
  ['px', '@px'],
  ['py', '@py'],
  ['pz', '@pz'],
  ['time', '@time'],
  ['lifetime', '@lifetime'],
  ['yaw', '@yaw'],
  ['personId', '@person'],
  ['teamId', '@team'],
  ['sessionId', '@session'],
] as const;

/** The two datasets of few rows: `all` as kept, `near` with the rows around the fights. */
export class Few {
  readonly rows: Uint32Array;
  private readonly made: Partial<Record<'all' | 'near', { ds: Dataset; there: Set<string> }>> = {};
  /** Where the added rows go among the kept ones. */
  private added = new Uint32Array(0);
  /** Columns read already, before and after the rows were added. */
  private readonly read = new Map<string, Values>();
  /** Of recordings end to end: the rows by their time, as the search reads a load. */
  private readonly order: Partial<Record<'all' | 'near', Uint32Array>> = {};

  private constructor(
    private readonly of: Dataset,
    private readonly core: CoreSearch,
    kept: BagReader,
    plan: KeepPlan,
  ) {
    this.rows = kept.get('rows', 'u32');
    const filled = kept.get('filled', 'f64');
    this.whole = {
      rows: of.native?.rows ?? of.count,
      weight: kept.get('weight', 'u32'),
      dwellCap: kept.num('cap'),
      filled: Object.fromEntries(plan.filled.map((f, i) => [f.col, filled[i]])),
      pace: kept.has('pace') ? kept.get('pace', 'u8') : null,
    };
  }
  private readonly whole: WholeRows;

  /** Has the core pick them; `wanted`: the columns read at once. */
  static async pick(of: Dataset, core: CoreSearch, wanted: (name: string) => boolean, onProgress?: (fraction: number) => void): Promise<Few> {
    const plan = keepPlan(of);
    const few = new Few(of, core, new BagReader(await core.keep(plan, onProgress)), plan);
    if (few.rows.length > (of.native?.endToEnd ? MOST_KEPT_MANY : MOST_KEPT)) throw new Error(`${few.rows.length} rows are not few`);
    await few.make('all', of.attrs.filter((a) => wanted(a.name)).map((a) => a.name));
    return few;
  }

  get all(): Dataset {
    return this.made.all!.ds;
  }
  get near(): Dataset {
    return this.made.near!.ds;
  }
  /** Whether a column's values are here already. */
  has(which: 'all' | 'near', name: string): boolean {
    return this.made[which]!.there.has(name);
  }

  /** The rows that say how each fight's two sides stood, among the kept ones. */
  async around(plan: DuelPlan): Promise<void> {
    this.added = new BagReader(await this.core.duels(plan)).get('rows', 'u32');
    await this.make('near', [...this.made.all!.there]);
  }

  /** Has these columns there; what the core does not have is an error (the page then searches itself). */
  async fill(which: 'all' | 'near', names: string[]): Promise<void> {
    const { ds, there } = this.made[which]!;
    const missing = names.filter((n) => !there.has(n));
    const got = await this.values(which, missing.map((n) => (n === TEAM_RAW ? '@team' : n)));
    for (const n of missing) {
      const a = ds.attrs.find((x) => x.name === n);
      if (!a) throw new Error(`no column ${n}`);
      putKept(a, ds.count, { kind: 'dense', data: got.get(n === TEAM_RAW ? '@team' : n)! });
      there.add(n);
    }
  }

  private async make(which: 'all' | 'near', names: string[]): Promise<void> {
    const { of } = this;
    if (of.native?.endToEnd) {
      const time = (await this.values(which, ['@time'])).get('@time')!;
      this.order[which] = Uint32Array.from(time, (_, i) => i).sort((a, b) => time[a] - time[b] || a - b);
    }
    const roles = ROLES.filter(([k]) => of[k]);
    // All in one question.
    const got = await this.values(which, [...roles.map(([, n]) => n), ...names.filter((n) => n !== TEAM_RAW)]);
    const count = this.rows.length + (which === 'near' ? this.added.length : 0);
    const spec = teamMapOf(of);
    const role = Object.fromEntries(roles.map(([k, n]) => [k, got.get(n)!])) as Partial<Dataset>;
    if (role.teamId) {
      const round = spec?.roundColumn ? (await this.values(which, [spec.roundColumn])).get(spec.roundColumn)! : null;
      role.teamId = linedUp(role.teamId, spec, role.sessionId ?? null, round);
    }
    // The heights as the core has them stay: the rows added later are moved by them too.
    role.py = role.py!.slice();
    // (Where many recordings were put aside the page moved none.)
    const lifted = of.native?.endToEnd ? null : lift(of, which === 'all' ? this.rows : this.merged(this.rows, this.added), role.py, role.personId!);
    const weight = this.sorted(which, which === 'all' ? this.whole.weight : this.merged(this.whole.weight, new Uint32Array(this.added.length)));
    const ds: Dataset = {
      ...of,
      ...role,
      count,
      pitch: null,
      pyTrue: undefined,
      sessionRows: null,
      attrs: of.attrs.map(({ name, kind, min, max, categories }): AttributeColumn => ({ name, kind, min, max, ...(categories ? { categories } : {}), data: NONE })),
      whole: { ...this.whole, weight, ...(lifted ? { lifted } : {}) },
    };
    this.made[which] = { ds, there: new Set() };
    await this.fill(which, names);
  }

  /** Values at the rows of one of the two; those read before are not read again. */
  private async values(which: 'all' | 'near', names: string[]): Promise<Map<string, Values>> {
    const ask = async (list: string[], added: boolean) => {
      const key = (n: string) => `${added ? '+' : ''}${n}`;
      const fresh = [...new Set(list)].filter((n) => !this.read.has(key(n)));
      if (fresh.length) {
        const b = new BagReader(await this.core.gather(fresh, added));
        for (const n of fresh) this.read.set(key(n), b.any(n) as Values);
      }
      return new Map(list.map((n) => [n, this.read.get(key(n))!]));
    };
    const kept = await ask(names, false);
    if (which === 'all') return new Map(names.map((n) => [n, this.sorted(which, kept.get(n)!)]));
    const more = await ask(names, true);
    return new Map(names.map((n) => [n, this.sorted(which, this.merged(kept.get(n)!, more.get(n)!))]));
  }

  private sorted<T extends Values>(which: 'all' | 'near', v: T): T {
    const order = this.order[which];
    if (!order) return v;
    const out = new (v.constructor as new (n: number) => T)(v.length);
    for (let i = 0; i < order.length; i++) out[i] = v[order[i]];
    return out;
  }

  /** Values at the kept rows and at the added ones, in the rows' order. */
  private merged<T extends Values>(a: T, b: T): T {
    const { rows, added } = this;
    const out = new (a.constructor as new (n: number) => T)(a.length + b.length);
    for (let i = 0, j = 0, o = 0; o < out.length; o++) out[o] = j >= added.length || (i < rows.length && rows[i] < added[j]) ? a[i++] : b[j++];
    return out;
  }
}

/**
 * The heights the page shows, where it moved them, written over `py`; and by how much each row was moved, or null for
 * not at all. A row the page's copy left out is moved as the one of its unit before it.
 */
export function lift(of: Dataset, rows: Uint32Array, py: Float32Array, person: ArrayLike<number>): Float32Array | null {
  const { coreRow, pageStep = 1 } = of.native ?? {};
  const by = new Float32Array(rows.length);
  const last = new Float32Array(of.personLabels.length);
  let any = false;
  for (let i = 0, k = 0; i < rows.length; i++) {
    let at = -1;
    if (coreRow) {
      while (k < coreRow.length && coreRow[k] < rows[i]) k++;
      if (coreRow[k] === rows[i]) at = k;
    } else if (rows[i] % pageStep === 0) at = rows[i] / pageStep;
    if (at >= 0) {
      by[i] = last[person[i]] = of.py[at] === of.py[at] && py[i] === py[i] ? of.py[at] - py[i] : 0;
      py[i] = of.py[at];
    } else py[i] += by[i] = last[person[i]];
    any ||= by[i] !== 0;
  }
  return any ? by : null;
}

/** The teams as the page numbers them (`data/teamSides.ts` `withTeamSides`). */
function linedUp(raw: ArrayLike<number>, spec: TeamMapSpec | undefined, session: ArrayLike<number> | null, round: ArrayLike<number> | null): Uint16Array {
  const out = Uint16Array.from(raw);
  if (!spec) return out;
  const parts = new Map(spec.parts.map((p) => [p.session * 65536 + p.round, p.teams]));
  for (let r = 0; r < out.length; r++) {
    const q = round && Number.isFinite(round[r]) ? Math.round(round[r]) + 1 : 0;
    const m = parts.get((session ? session[r] : 0) * 65536 + q) ?? spec.fallback;
    out[r] = m[out[r]] ?? out[r];
  }
  return out;
}


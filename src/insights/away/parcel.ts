/**
 * The loaded data handed to the search's own thread: copied a few megabytes a step between two frames, in the form
 * each column is kept in (`data/packed.ts`), and put together there as the same dataset.
 *
 * The dataset's columns are many and a search reads a few of them. So a column goes over when it is known to be read
 * (`wanted`); the others are there by name and say `Missing` when read, and whoever reads (`run.ts`) asks for the
 * column and starts that step again. Nothing is left out: only what is never read never goes over.
 */

import { catalogItem, installUnitCatalogs, type CatalogUnit } from '../../figures/unitcatalog';
import { copyRows, formOf, putKept, rowsIn, type Form, type Values } from '../../data/packed';
import { isOverlay, markOverlay } from '../../match/overlay';
import type { AttributeColumn, Dataset } from '../../state/types';

/** Bytes copied a step: well under a millisecond. */
const PART = 1 << 21;
/** Names a step. */
const WORDS = 4096;

type TypedKind = 'Float32Array' | 'Uint32Array' | 'Int32Array' | 'Uint16Array' | 'Int8Array' | 'Uint8Array' | 'Float64Array';
const KINDS: Record<TypedKind, new (n: number) => Any> = { Float32Array, Uint32Array, Int32Array, Uint16Array, Int8Array, Uint8Array, Float64Array };
type Any = Float32Array | Uint32Array | Int32Array | Uint16Array | Int8Array | Uint8Array | Float64Array;

/** A column's form with its arrays named by number. */
type FormRef = { kind: 'dense'; data: number } | { kind: 'same'; value: number } | { kind: 'sparse'; rest: number; bits: number; before: number; values: number };

interface Shell {
  /** What is small enough to go in one piece. */
  plain: Record<string, unknown>;
  /** Fields that are arrays, by number. */
  arrays: Record<string, number>;
  lists: Record<string, number>;
  attrs: { base: Omit<AttributeColumn, 'data' | 'categories'>; categories?: number }[];
  overlay: boolean;
  catalog: CatalogUnit[];
}

/** All rows, or those the story is told from (`quick.ts`); `near`: where `all` are a few of many, with those around the fights (`core/run.ts`). */
export type Which = 'all' | 'few' | 'near';

export type ParcelPart =
  | { type: 'array'; id: number; of: TypedKind; length: number }
  | { type: 'part'; id: number; at: number; data: Any }
  | { type: 'words'; id: number; words: string[] }
  | { type: 'column'; of: Which; index: number; form: FormRef }
  | { type: 'dataset'; of: Which; shell: Shell };

export type Post = (m: ParcelPart, transfer: ArrayBuffer[]) => void;

/** Row arrays no question of the search reads: gone from the copy. */
const LEFT = new Set(['pitch', 'pyTrue', 'fromRow']);
/** Not data: how the page reads and draws it. */
const NOT_SENT = new Set(['attrs', 'columnSource', 'native', 'said', 'warnings']);

/** Read of a column that is not here yet. */
export class Missing extends Error {
  constructor(
    readonly of: Which,
    readonly column: string,
  ) {
    super(`column ${column} is not here yet`);
    this.name = 'Missing';
  }
}

/** A column that says `Missing` when read, until it is given its rows (`putKept`). */
export function comingColumn(base: Omit<AttributeColumn, 'data'>, of: Which): AttributeColumn {
  return Object.defineProperty({ ...base }, 'data', {
    enumerable: true,
    configurable: true,
    get(): never {
      throw new Missing(of, base.name);
    },
  }) as AttributeColumn;
}

/** Sends datasets' parts over `post`, once each. */
export class Sender {
  private next = 0;
  private readonly sets = new Map<Which, Dataset>();
  /** What went over already, by its buffer and place in it: columns of the same contents share one. */
  private readonly sent = new Map<ArrayBufferLike, Map<string, number>>();
  private readonly said = new Map<readonly string[], number>();
  private readonly gone = new Set<string>();
  constructor(private readonly post: Post) {}

  /** The dataset, with the columns `wanted` names in it. */
  *dataset(of: Which, ds: Dataset, wanted: (name: string) => boolean): Generator<void, void, void> {
    this.sets.set(of, ds);
    const shell: Shell = { plain: {}, arrays: {}, lists: {}, attrs: [], overlay: isOverlay(ds), catalog: [] };
    for (const [k, v] of Object.entries(ds)) {
      if (NOT_SENT.has(k) || typeof v === 'function') continue;
      if (LEFT.has(k)) shell.plain[k] = v === undefined ? undefined : null;
      else if (ArrayBuffer.isView(v)) shell.arrays[k] = yield* this.array(v as Any);
      else if (Array.isArray(v) && v.length > WORDS) shell.lists[k] = yield* this.words(v as string[]);
      else shell.plain[k] = v;
    }
    const listed = new Map<string, CatalogUnit>();
    for (const a of ds.attrs) {
      const base = { name: a.name, kind: a.kind, min: a.min, max: a.max };
      if (!a.categories) {
        shell.attrs.push({ base });
        continue;
      }
      // What the games' catalogues say of the names in the data goes with them.
      for (let i = 0; i < a.categories.length; i++) {
        const unit = catalogItem(a.categories[i]);
        if (unit) listed.set(unit.id, unit);
        if ((i & (WORDS - 1)) === WORDS - 1) yield;
      }
      shell.attrs.push({ base, categories: yield* this.words(a.categories) });
    }
    shell.catalog = [...listed.values()];
    this.post({ type: 'dataset', of, shell }, []);
    for (const [i, a] of ds.attrs.entries()) {
      const form = formOf(a);
      // One value for all rows costs nothing.
      if (form?.kind === 'same' || wanted(a.name)) yield* this.column(of, a.name, i);
    }
  }

  /** One column; nothing where it went over before. */
  *column(of: Which, name: string, index = this.sets.get(of)!.attrs.findIndex((a) => a.name === name)): Generator<void, void, void> {
    if (this.gone.has(`${of}${index}`)) return;
    this.gone.add(`${of}${index}`);
    const a = this.sets.get(of)!.attrs[index];
    const form = formOf(a);
    let ref: FormRef;
    if (!form) {
      // Rows of another column's (the figure overlay): written out.
      const n = rowsIn(a);
      const id = this.next++;
      const numeric = a.kind === 'number';
      this.post({ type: 'array', id, of: numeric ? 'Float32Array' : 'Uint32Array', length: n }, []);
      for (let at = 0; at < n; at += PART >> 2) {
        const data = copyRows(a, at, Math.min(n, at + (PART >> 2)));
        this.post({ type: 'part', id, at, data }, [data.buffer as ArrayBuffer]);
        yield;
      }
      ref = { kind: 'dense', data: id };
    } else if (form.kind === 'dense') ref = { kind: 'dense', data: yield* this.array(form.data) };
    else if (form.kind === 'same') ref = form;
    else ref = { kind: 'sparse', rest: form.rest, bits: yield* this.array(form.at.bits), before: yield* this.array(form.at.before), values: yield* this.array(form.values) };
    this.post({ type: 'column', of, index, form: ref }, []);
  }

  *array(a: Any): Generator<void, number, void> {
    const key = `${a.byteOffset}/${a.length}/${a.constructor.name}`;
    const by = this.sent.get(a.buffer) ?? this.sent.set(a.buffer, new Map()).get(a.buffer)!;
    const had = by.get(key);
    if (had !== undefined) return had;
    const id = this.next++;
    by.set(key, id);
    this.post({ type: 'array', id, of: a.constructor.name as TypedKind, length: a.length }, []);
    const step = PART / a.BYTES_PER_ELEMENT;
    for (let at = 0; at < a.length; at += step) {
      const data = a.slice(at, at + step) as Any;
      this.post({ type: 'part', id, at, data }, [data.buffer as ArrayBuffer]);
      yield;
    }
    return id;
  }

  private *words(list: readonly string[]): Generator<void, number, void> {
    const had = this.said.get(list);
    if (had !== undefined) return had;
    const id = this.next++;
    this.said.set(list, id);
    for (let at = 0; at === 0 || at < list.length; at += WORDS) {
      this.post({ type: 'words', id, words: list.slice(at, at + WORDS) }, []);
      yield;
    }
    return id;
  }
}

/** Puts the parts together on the other side. */
export class Receiver {
  private readonly arrays = new Map<number, Any>();
  private readonly lists = new Map<number, string[]>();
  /** Set by the `dataset` parts. */
  readonly sets: Partial<Record<Which, Dataset>> = {};

  take(m: ParcelPart): void {
    if (m.type === 'array') this.arrays.set(m.id, new KINDS[m.of](m.length));
    else if (m.type === 'part') this.arrays.get(m.id)!.set(m.data as never, m.at);
    else if (m.type === 'words') {
      const had = this.lists.get(m.id);
      if (had) for (const w of m.words) had.push(w);
      else this.lists.set(m.id, m.words);
    } else if (m.type === 'dataset') this.sets[m.of] = this.build(m.of, m.shell);
    else {
      const ds = this.sets[m.of]!;
      const a = ds.attrs[m.index];
      const f = m.form;
      const form: Form =
        f.kind === 'same' ? f : f.kind === 'dense' ? { kind: 'dense', data: this.values(f.data) } : { kind: 'sparse', rest: f.rest, at: { bits: this.values(f.bits) as Uint32Array, before: this.values(f.before) as Uint32Array }, values: this.values(f.values) };
      putKept(a, ds.count, form);
    }
  }

  array(id: number): Any {
    return this.arrays.get(id)!;
  }

  private values(id: number): Values {
    return this.arrays.get(id) as Values;
  }

  private build(of: Which, s: Shell): Dataset {
    const out: Record<string, unknown> = { ...s.plain, warnings: [] };
    for (const [k, id] of Object.entries(s.arrays)) out[k] = this.arrays.get(id);
    for (const [k, id] of Object.entries(s.lists)) out[k] = this.lists.get(id);
    out.attrs = s.attrs.map(({ base, categories }) => comingColumn({ ...base, ...(categories === undefined ? {} : { categories: this.lists.get(categories) }) }, of));
    const ds = out as unknown as Dataset;
    if (s.overlay) markOverlay(ds);
    if (s.catalog.length) installUnitCatalogs({ version: 1, games: [{ game: '', items: s.catalog }] });
    return ds;
  }
}

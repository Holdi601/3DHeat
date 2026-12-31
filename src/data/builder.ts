import { TrackTable } from './trackTable';
import { Dictionary, GrowableF32, GrowableU32, SegmentedF64 } from './growable';
import { ColumnPacker, ColumnParts, dropWhole, keptColumn, PACK_MIN_ROWS, partsColumn, rowReader, type Values } from './packed';
import { msg, MsgError, sayDataset, type Msg } from './msg';
import { radixSortIndices } from './sort';
import { CANON, canonicalColumns, type CategoryInput } from './canonical';
import { valueColumns } from './cost';
import { MAX_GROUPS } from '../render/types';
import { givenUpPast, MAX_VALUES, valuesKept } from './values';
import type { AttributeColumn, ColumnMapping, Dataset, GeoReference } from '../state/types';
import { mergeOf, onDemandEligible, type BlockRows } from './columnSource';
import { emptyBounds } from '../state/types';
import { extentOf } from './extent';

/**
 * Most sessions worth *listing*.
 *
 * The session column exists for two things: a picker to choose a match from, and
 * a boundary, so that nothing joins a player's last sample of one match to their
 * first of the next. Only the picker has a size limit. It needs *labels*, and
 * labels are strings, which `postMessage` clones rather than transfers; the
 * boundary needs only the ids, which transfer for free and are kept however many
 * there are.
 *
 * 100,000 is far past any list a person will scroll and still only a few
 * megabytes to clone. Beyond it the column has stopped being something to choose
 * from — the folder that prompted this had millions of sessions at only a
 * handful of rows apiece — and listing it costs a tab.
 */
const MAX_SESSIONS = 100_000;

/**
 * Most different values one category column interns, whatever the rows; a column of ids is given up well before
 * (`givenUpPast`): dropped at once - dictionary, labels and rows - and skipped by later files, while the rest of
 * every file loads. A War Thunder match holds about 135,000 different turret strings, and before this (FB12-R4) a
 * JS `Map` was full after about 120 matches and every further file was lost.
 */
export const MAX_INTERNED = MAX_VALUES;

/** For `DatasetBuilder.byHand`: rows of a load built anew keep every column the load has. */
export const EVERY_COLUMN: Pick<ReadonlySet<string>, 'has'> = { has: () => true };

/**
 * One parsed file, before it is merged with its siblings.
 *
 * Time is deliberately absolute float64 seconds rather than the float32 relative
 * seconds the renderer wants. Rebasing has to happen against the origin of the
 * *whole set*, not per file: rebasing each file against its own first timestamp
 * would stack four different afternoons on top of each other. Float64 is needed
 * to hold an absolute epoch without losing sub-second resolution — a float32 can
 * only resolve about two minutes at 1.7e9.
 */
export interface SourceBlock {
  rows: number;
  px: Float32Array;
  py: Float32Array;
  pz: Float32Array;
  time: Float64Array | null;
  /** True when `time` is an epoch rather than an offset from the file's start. */
  timeIsAbsolute: boolean;
  yaw: Float32Array | null;
  pitch: Float32Array | null;
  personIds: Uint32Array | null;
  personLabels: string[];
  teamIds: Uint32Array | null;
  teamLabels: string[];
  sessionIds: Uint32Array | null;
  sessionLabels: string[];
  attrs: BlockAttr[];
  /**
   * Rows made from another dataset's (the figure overlay): each row's place there. Its columns are read from there
   * (`packed.ts` `Gather`), so the block carries none but its own, and none are worked out again. All blocks or none.
   */
  from?: {
    rows: Uint32Array;
    /** What kind of record each row is: equal where every text column is, bit 0 set on a movement sample. */
    kind: Uint32Array;
    /** Whether the data says which rows are movement samples. */
    moves: boolean;
  };
  /** Rows the parser refused, for reporting. */
  rejected: number;
  /** What the row filter did to this file, when one was set (`rowFilter.ts`). */
  filtered?: { rows: number; kept: number; rowsSkipped: number; groups: number; groupsSkipped: number };
  /**
   * Which file this block came from.
   *
   * Retained as an attribute when more than one file is loaded, which is what
   * makes "compare this test run against that one" a filter and a difference split
   * rather than a separate code path.
   */
  sourceName?: string;
  /**
   * Where the block's positions are on the earth, before the axis mapping:
   * only a source that says so (an ACMI recording) sets it. See `GeoReference`.
   */
  geo?: GeoReference;
  /** What the block's time counts from, as its file says (`MappingHints` `timeLabel`). */
  timeLabel?: string;
  /** Which file rows the block kept, from a parser that can say (Parquet), for the columns read later (`columnSource.ts`). */
  rowsOf?: Omit<BlockRows, 'file'>;
  /** Of the columns left to be read later, those this block's file has. */
  onDemandHere?: string[];
  /** The block's file, as an index into the load's files. */
  fileIndex?: number;
  /**
   * In the app, a block the core read and holds itself (`native/blocks.ts`, a CSV
   * file it scanned): only its counts are here, its rows are the core's, under
   * this index of the load's files.
   */
  coreBlock?: number;
}

/** Attribute name for the synthesised per-row file origin. */
export const SOURCE_COLUMN = 'Source file';

/** What the columns a load adds are worked out from, before the sort (`native/deriveVectors.test.ts` listens). */
export interface DeriveProbe {
  n: number;
  cats: CategoryInput[];
  nums: string[];
  time: Float32Array | null;
  person: Uint32Array | null;
  session: Uint32Array | null;
  personLabels: readonly string[];
  /** The time order the rows are put in after this, or null where they are in it. */
  order: Uint32Array | null;
}
export const deriveProbe: { on: ((inp: DeriveProbe) => void) | null } = { on: null };

/** The columns that make files the sessions of one campaign round (the DCS converter's): which round, and each session's real start. */
export const SERIES_CAMPAIGN = 'campaign';
export const SERIES_START = 'sessionStart';
/** Seconds of the break between two sessions of a series: the real gap, hours or days, cut to this. */
export const SERIES_BREAK_S = 60;

export type BlockAttr =
  | { name: string; kind: 'number'; data: Float32Array }
  | { name: string; kind: 'category'; data: Uint32Array; categories: string[] };

/**
 * Accumulates several files into one Dataset.
 *
 * Merging as we go rather than concatenating at the end matters for peak memory:
 * this holds one file's arrays plus the growing result, instead of every file's
 * arrays plus a full-size copy of all of them.
 *
 * Dictionaries are shared across files, so the same player name in two test runs
 * is one person with one colour and one interpolated track, rather than two that
 * happen to overlap.
 */
export class DatasetBuilder {
  /**
   * Expected total rows, when known.
   *
   * Parquet keeps the row count in its footer, so for the common case the exact
   * total is known before a single row is read. Pre-sizing on it removes both the
   * reallocation copies and the up-to-60% growth slack — and makes `finish()`
   * hand back the buffer itself instead of a trimmed copy.
   */
  private readonly expected: number;
  private readonly px: GrowableF32;
  private readonly py: GrowableF32;
  private readonly pz: GrowableF32;
  /** In segments: one array of 2 GiB or more is refused (`SegmentedF64`). */
  private time: SegmentedF64 | null = null;
  private timeLen = 0;
  private timeAbsolute = false;
  private yaw: GrowableF32 | null = null;
  private pitch: GrowableF32 | null = null;
  private person: GrowableU32 | null = null;
  private team: GrowableU32 | null = null;
  private session: GrowableU32 | null = null;
  /** Each row's place in the dataset it was made from, and its kind of record (`SourceBlock.from`). */
  private fromRow: GrowableU32 | null = null;
  private fromKind: GrowableU32 | null = null;
  private fromMoves = false;
  private readonly personDict = new Dictionary();
  private readonly teamDict = new Dictionary();
  private readonly sessionDict = new Dictionary();

  /** Packed file by file (`data/packed.ts`): 154 columns of a War Thunder load at 4 bytes a row were most of its peak. */
  private readonly numberAttrs = new Map<string, ColumnParts>();
  private readonly categoryAttrs = new Map<string, { out: ColumnParts; dict: Dictionary }>();
  /** A block's ids in the load's numbering, before they are packed. */
  private scratchIds = new Uint32Array(0);
  /** Order columns were first seen, so the UI list is stable. */
  private readonly attrOrder: string[] = [];
  /** Category columns given up for holding more than `maxInterned` values, with that ceiling. */
  private readonly overflowed = new Map<string, number>();

  private rows = 0;
  private rejected = 0;
  /** Rows read and left out: no position, or skipped by a stride. */
  get rejectedRows(): number {
    return this.rejected;
  }
  private sources = 0;
  /** Each block's first row and its one session (-1: none, or several), for `alignRecordings`. */
  private readonly blockStarts: number[] = [];
  private readonly blockSession: number[] = [];
  /** Each block's campaign round and its session's real start, where it says (a DCS server's recordings, `seriesOf`). */
  private readonly blockCampaign: string[] = [];
  private readonly blockRealStart: number[] = [];
  /**
   * The blocks' shared geographic reference: undefined before the first block,
   * null once two blocks disagree or one has none, since positions projected
   * about two different points cannot share one backdrop.
   */
  private geo: GeoReference | null | undefined = undefined;
  /** The blocks' shared `timeLabel`: undefined before the first block, null when none or they differ. */
  private timeLabel: string | null | undefined = undefined;
  /** The campaign series the blocks were arranged into (`alignRecordings`), or null. */
  private series: Dataset['series'] | null = null;
  /** Per block (parallel to `blockStarts`): which file rows it kept, where its parser said. */
  private readonly blockRows: Array<BlockRows | null> = [];
  /** The columns left to be read later that some file has. */
  private readonly onDemandSeen = new Set<string>();
  /** What a row map for the columns read later is built from (`keepColumnSource`), or null for none. */
  private keep: { files: File[]; mapping: ColumnMapping; deferred: string[] } | null = null;

  /**
   * Leave a row map on the finished dataset for reading `deferred` from
   * `files` later (`columnSource.ts`). Only if every block says which file rows
   * it kept.
   */
  keepColumnSource(files: File[], mapping: ColumnMapping, deferred: string[]): void {
    this.keep = { files, mapping, deferred };
  }

  /** Columns the person ticked: kept whatever they hold. */
  byHand: Pick<ReadonlySet<string>, 'has'> = new Set();

  constructor(
    expectedRows = 0,
    private readonly maxInterned = MAX_INTERNED,
  ) {
    this.expected = Math.max(0, Math.floor(expectedRows));
    this.px = new GrowableF32(this.expected || undefined);
    this.py = new GrowableF32(this.expected || undefined);
    this.pz = new GrowableF32(this.expected || undefined);
  }

  get rowCount(): number {
    return this.rows;
  }

  /** Capacity for an optional column that appears part-way through a load. */
  private capacity(): number | undefined {
    return this.expected || undefined;
  }

  append(block: SourceBlock): void {
    const n = block.rows;
    this.sources++;
    this.rejected += block.rejected;
    if (n === 0) return;
    this.geo = mergeGeo(this.geo, block.geo ?? null);
    // One label for the load, or none when the files differ.
    this.timeLabel = this.timeLabel === undefined ? (block.timeLabel ?? null) : this.timeLabel === (block.timeLabel ?? null) ? this.timeLabel : null;
    const base = this.rows;

    appendF32(this.px, block.px, n);
    appendF32(this.py, block.py, n);
    appendF32(this.pz, block.pz, n);

    if (block.from) {
      (this.fromRow ??= new GrowableU32(this.expected || undefined)).pushAll(block.from.rows, n);
      (this.fromKind ??= new GrowableU32(this.expected || undefined)).pushAll(block.from.kind, n);
      this.fromMoves ||= block.from.moves;
    }

    if (block.time) {
      this.time ??= new SegmentedF64();
      this.time.write(block.time, n, base);
      this.timeLen = base + n;
      this.timeAbsolute = this.timeAbsolute || block.timeIsAbsolute;
    } else if (this.time) {
      // A file with no time column among files that have one: pad so the arrays
      // stay aligned rather than silently shifting every later row.
      this.time.extend(base + n);
      this.timeLen = base + n;
    }

    // Optional columns can appear in a later file than the first. Back-fill the
    // rows already accumulated so every column stays row-aligned.
    if (block.yaw) {
      this.yaw ??= zeroFilled(base, this.capacity());
      appendF32(this.yaw, block.yaw, n);
    } else if (this.yaw) {
      padF32(this.yaw, n);
    }
    if (block.pitch) {
      this.pitch ??= zeroFilled(base, this.capacity());
      appendF32(this.pitch, block.pitch, n);
    } else if (this.pitch) {
      padF32(this.pitch, n);
    }

    if (block.personIds) {
      this.person ??= zeroFilledU32(base, this.capacity());
      const remap = remapDictionary(block.personLabels, this.personDict);
      for (let i = 0; i < n; i++) this.person.push(remap[block.personIds[i]]);
    } else if (this.person) {
      padU32(this.person, n);
    }

    this.blockStarts.push(base);
    this.blockRows.push(block.rowsOf && block.fileIndex !== undefined ? { ...block.rowsOf, file: block.fileIndex } : null);
    for (const c of block.onDemandHere ?? []) this.onDemandSeen.add(c);
    if (block.sessionIds) {
      this.session ??= zeroFilledU32(base, this.capacity());
      const remap = remapDictionary(block.sessionLabels, this.sessionDict);
      let one = -2;
      for (let i = 0; i < n; i++) {
        const v = remap[block.sessionIds[i]];
        this.session.push(v);
        one = one === -2 || one === v ? v : -1;
      }
      this.blockSession.push(one < 0 ? -1 : one);
    } else if (this.session) {
      padU32(this.session, n);
    }
    if (this.blockSession.length < this.blockStarts.length) this.blockSession.push(-1);
    // A session of a campaign round: which round, and when the session really began (`series`).
    const camp = block.attrs.find((a) => a.name === SERIES_CAMPAIGN && a.kind === 'category');
    const real = block.attrs.find((a) => a.name === SERIES_START && a.kind === 'number');
    let campaign = '';
    if (camp && camp.kind === 'category') {
      const ids = new Set<number>();
      for (let i = 0; i < n && ids.size < 2; i++) ids.add(camp.data[i]);
      campaign = ids.size === 1 ? (camp.categories[[...ids][0]] ?? '') : '';
    }
    let realStart = NaN;
    if (real && real.kind === 'number') for (let i = 0; i < n && !Number.isFinite(realStart); i++) realStart = real.data[i];
    // A float32 column keeps a Unix time to two minutes; a recording's session label ends in its start to the minute.
    const stamp = block.sessionLabels.length === 1 ? /(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})$/.exec(block.sessionLabels[0]) : null;
    const exact = stamp ? Date.parse(`${stamp[1]}T${stamp[2]}:00Z`) / 1000 : NaN;
    if (Number.isFinite(exact) && (!Number.isFinite(realStart) || Math.abs(exact - realStart) < 300)) realStart = exact;
    this.blockCampaign.push(campaign);
    this.blockRealStart.push(realStart);

    if (block.teamIds) {
      this.team ??= zeroFilledU32(base, this.capacity());
      const remap = remapDictionary(block.teamLabels, this.teamDict);
      for (let i = 0; i < n; i++) this.team.push(remap[block.teamIds[i]]);
    } else if (this.team) {
      padU32(this.team, n);
    }

    // Synthesise the file-origin column. Cheap to carry (4 bytes/row, one
    // category per file) and it turns "compare these two test runs" into the same
    // filter and difference-split machinery every other column uses.
    const blockAttrs =
      block.sourceName === undefined
        ? block.attrs
        : [
            ...block.attrs,
            {
              name: SOURCE_COLUMN,
              kind: 'category' as const,
              data: new Uint32Array(n), // every row is category 0 within this block
              categories: [block.sourceName],
            },
          ];

    const seen = new Set<string>();
    for (const attr of blockAttrs) {
      if (this.overflowed.has(attr.name)) continue;
      seen.add(attr.name);
      if (!this.numberAttrs.has(attr.name) && !this.categoryAttrs.has(attr.name)) {
        this.attrOrder.push(attr.name);
      }
      if (attr.kind === 'number') {
        let g = this.numberAttrs.get(attr.name);
        if (!g) {
          g = new ColumnParts(false);
          g.pad(base, absentValue(attr.name));
          this.numberAttrs.set(attr.name, g);
        }
        g.add(attr.data, n);
      } else {
        let c = this.categoryAttrs.get(attr.name);
        if (!c) {
          c = { out: new ColumnParts(true), dict: new Dictionary() };
          c.out.pad(base);
          // Index 0 is reserved as the empty label so back-filled rows read as
          // missing rather than as whichever category happened to be first.
          c.dict.intern('');
          this.categoryAttrs.set(attr.name, c);
        }
        const past = this.byHand.has(attr.name) ? this.maxInterned : givenUpPast(this.maxInterned, base + n);
        const remap = remapWithin(attr.categories, c.dict, past);
        if (!remap) {
          // Too many values to be anything but an id (`MAX_INTERNED`): free it all now, not at the end of the load.
          this.overflowed.set(attr.name, past);
          this.categoryAttrs.delete(attr.name);
          continue;
        }
        const ids = this.scratchIds.length >= n ? this.scratchIds : (this.scratchIds = new Uint32Array(n));
        for (let i = 0; i < n; i++) ids[i] = remap[attr.data[i]];
        c.out.add(ids, n, c.dict.size);
      }
    }
    // Columns this file lacks still need their rows.
    for (const [name, g] of this.numberAttrs) if (!seen.has(name)) g.pad(n, absentValue(name));
    for (const [name, c] of this.categoryAttrs) if (!seen.has(name)) c.out.pad(n);

    this.rows = base + n;
  }

  /**
   * Recordings far apart in time, each its own match, started together.
   *
   * A folder of separate recordings - one Tacview file or one replay a match,
   * flown on different days or (DCS) on mission dates decades apart - put on
   * one absolute clock spans years: a float32 second then resolves minutes,
   * so every track is torn, and the playhead is in one match at a time while
   * the rest wait their turn years away. When every file holds exactly one
   * session of its own and the files' spans are mostly gaps (together they
   * cover under a quarter of the time from the first to the last), each file
   * is moved to start at zero, as the match overlay does. Files of one
   * evening, one recording in pieces, or telemetry files of many matches each
   * keep their clock. Returns how many were moved (0: none).
   */
  private alignRecordings(n: number): number {
    const B = this.blockStarts.length;
    if (B < 2 || !this.time || !this.session) return 0;
    const seen = new Set<number>();
    for (const s of this.blockSession) {
      if (s < 0 || seen.has(s)) return 0;
      seen.add(s);
    }
    const lo = new Float64Array(B).fill(Infinity);
    const hi = new Float64Array(B).fill(-Infinity);
    for (let b = 0; b < B; b++) {
      const end = b + 1 < B ? this.blockStarts[b + 1] : n;
      [lo[b], hi[b]] = this.time.minMax(this.blockStarts[b], end);
    }
    // Sessions of one campaign round: one after another in real order, the time between cut to a short break.
    const camp = this.blockCampaign[0];
    if (camp && this.blockCampaign.every((c) => c === camp) && this.blockRealStart.every((t) => Number.isFinite(t))) {
      const order = [...Array(B).keys()].filter((b) => hi[b] >= lo[b]).sort((a, b) => this.blockRealStart[a] - this.blockRealStart[b] || a - b);
      let at = 0;
      const sessions: NonNullable<Dataset['series']>['sessions'] = [];
      for (const b of order) {
        const shift = at - lo[b];
        const end = b + 1 < B ? this.blockStarts[b + 1] : n;
        this.time.addRange(this.blockStarts[b], end, shift);
        sessions.push({ session: this.blockSession[b], start: at, end: at + (hi[b] - lo[b]), realStart: this.blockRealStart[b] });
        at += hi[b] - lo[b] + SERIES_BREAK_S;
      }
      this.series = { campaign: camp, breakSeconds: SERIES_BREAK_S, sessions };
      return order.length;
    }
    let first = Infinity;
    let last = -Infinity;
    let covered = 0;
    for (let b = 0; b < B; b++) {
      if (!(hi[b] >= lo[b])) continue;
      first = Math.min(first, lo[b]);
      last = Math.max(last, hi[b]);
      covered += hi[b] - lo[b];
    }
    if (!(last - first > 4 * Math.max(covered, 1))) return 0;
    for (let b = 0; b < B; b++) {
      if (!(hi[b] >= lo[b])) continue;
      const end = b + 1 < B ? this.blockStarts[b + 1] : n;
      this.time.addRange(this.blockStarts[b], end, -lo[b]);
    }
    return B;
  }

  /**
   * @param onPhase Called as each step of the build begins.
   *
   * The build is not one step, and pretending it is caused a bug report. The
   * caller emitted a single "Sorting by time" line and then handed control to
   * this method, which sorts, permutes nine or ten columns, scans for bounds,
   * builds the roster, summarises sessions and computes a lifetime per row. On
   * forty million rows that is a long silence under a label naming only the first
   * of those, and a long silence is indistinguishable from a hang.
   */
  finish(
    name: string,
    onPhase?: (label: Msg) => void,
    /**
     * Ceiling on how many sessions keep their labels. Defaults to `MAX_SESSIONS`.
     *
     * Injectable only so the behaviour can be tested without building a hundred
     * thousand sessions to trip it: a test that has to construct the pathological
     * input at full size is a test nobody runs.
     */
    maxSessions: number = MAX_SESSIONS,
  ): Dataset {
    const n = this.rows;
    if (n === 0) throw new MsgError(msg('data.builder.noRows'));
    const phase = (key: string, values?: Msg['values']) => onPhase?.(msg(key, values));

    const px = this.px.finish();
    const py = this.py.finish();
    const pz = this.pz.finish();

    // Rebase absolute time onto its own minimum, in float32 seconds. This is the
    // step that has to see all files at once.
    let time: Float32Array | null = null;
    let epochMs: number | null = null;
    let timeOrigin = 0;
    const aligned = this.time && this.timeLen === n ? this.alignRecordings(n) : 0;
    if (this.time && this.timeLen === n) {
      const min = this.time.finiteMin(n);
      if (Number.isFinite(min)) {
        time = this.time.relativeF32(n, min);
        if (this.timeAbsolute && !aligned) epochMs = min * 1000;
        else timeOrigin = min;
      }
    }

    const warnings: Msg[] = [];
    const attrsRaw: AttributeColumn[] = [];
    /** The file columns' rows, packed file by file, until each is sorted and packed as a whole below. */
    const partsOf = new Map<string, ColumnParts>();
    const allCats: CategoryInput[] = [];
    const given: AttributeColumn[] = [];
    for (const attrName of this.attrOrder) {
      const num = this.numberAttrs.get(attrName);
      if (num) {
        attrsRaw.push(partsColumn({ name: attrName, kind: 'number', min: 0, max: 0 }, num));
        partsOf.set(attrName, num);
        continue;
      }
      const over = this.overflowed.get(attrName);
      if (over !== undefined) {
        warnings.push(msg('data.builder.columnOverflowed', { column: attrName, shown: { int: over } }));
        continue;
      }
      const cat = this.categoryAttrs.get(attrName);
      if (cat) {
        // A column with a value every few rows (a key, a GUID) is an id, nothing to tick in a list: not kept
        // (`values.ts`). The rows themselves are untouched.
        const col = partsColumn({ name: attrName, kind: 'category', min: 0, max: Math.max(0, cat.dict.size - 1), categories: cat.dict.labels }, cat.out);
        // Every category column, kept or not, for the columns the load adds (`canonical.ts`): its rows made when one reads them.
        allCats.push({
          name: attrName,
          labels: cat.dict.labels,
          get data() {
            return col.data as Uint32Array;
          },
        });
        given.push(col);
        if (!valuesKept(cat.dict.size, n, this.byHand.has(attrName))) {
          warnings.push(
            msg('data.builder.columnDropped', {
              column: attrName,
              count: cat.dict.size,
              shown: { int: cat.dict.size },
              max: { int: MAX_VALUES },
            }),
          );
          continue;
        }
        attrsRaw.push(col);
        partsOf.set(attrName, cat.out);
      }
    }

    // Release the float64 time accumulator now that the f32 relative column
    // exists: it is 8 bytes per row and nothing below needs it.
    this.time = null;


    // Concatenated files are essentially never globally time-ordered, so this
    // sort is the normal path rather than an exception.
    phase('data.builder.phase.sort');
    const order = time && !isAscending(time) ? radixSortIndices(time) : null;
    // Where the sort put each file's rows, for reading a column later (`columnSource.ts`):
    // taken now, while `time` is still in the order the files were read.
    const keep = this.keep && this.blockRows.length > 0 && this.blockRows.every((b) => b !== null) ? this.keep : null;
    const merge = keep ? mergeOf(order, this.blockStarts, time, n) : null;

    const yaw = this.yaw ? this.yaw.finish() : null;
    const pitch = this.pitch ? this.pitch.finish() : null;
    const personRaw = this.person ? this.person.finish() : null;
    const sessionRaw = this.session ? this.session.finish() : null;
    let teamRaw = this.team ? this.team.finish() : null;
    const attrs: AttributeColumn[] = attrsRaw;
    const fromRow = this.fromRow && this.fromRow.length === n ? this.fromRow.finish() : null;
    const fromKind = fromRow ? this.fromKind!.finish() : null;
    if (!fromRow) deriveProbe.on?.({ n, cats: allCats.map((c) => ({ name: c.name, labels: c.labels, data: c.data })), nums: attrsRaw.filter((c) => c.kind === 'number').map((c) => c.name), time, person: personRaw, session: sessionRaw, personLabels: this.personDict.labels, order });
    // The same questions asked of every source: event type, player or AI, vehicle class (`canonical.ts`).
    if (!fromRow) attrsRaw.push(
      ...canonicalColumns({
        n,
        cats: allCats,
        person: personRaw,
        session: sessionRaw,
        time,
        px,
        py,
        pz,
        // Tacview is the source that needs it, in metres.
        units: 1,
        alive: (attrsRaw.find((c) => c.kind === 'number' && /^(alive|is_?alive)$/i.test(c.name.trim()))?.data as Float32Array | undefined) ?? null,
      }),
    );
    // What each row cost or earned, for heat weighed by value and the totals (`cost.ts`).
    if (!fromRow) {
      const canon = (name: string) => {
        const a = attrsRaw.find((c) => c.name === name && c.kind === 'category');
        return a ? { name, data: a.data as Uint32Array, labels: a.categories ?? [] } : null;
      };
      attrsRaw.push(
        ...valueColumns({
          n,
          cats: allCats,
          nums: attrsRaw.flatMap((c) =>
            c.kind === 'number'
              ? [{
                  name: c.name,
                  get data() {
                    return c.data as Float32Array;
                  },
                }]
              : [],
          ),
          event: canon(CANON.event),
          vehicleClass: canon(CANON.vehicleClass),
          targetClass: canon(CANON.targetClass),
          person: personRaw,
          personLabels: this.personDict.labels,
          session: sessionRaw,
          time,
          order,
        }),
      );
    }

    // A column with more distinct values than can be grouped by is not a group,
    // it is an id — one value per player, per match, per row. The rows are
    // otherwise perfectly good, so drop the *grouping* and keep the load. This
    // used to throw, which meant a read of several hundred MB and millions of
    // rows was discarded at the last step because of one auto-mapping guess.
    //
    // Checked before the sort below so the column is not permuted on the way out.
    if (teamRaw && this.teamDict.size > MAX_GROUPS) {
      warnings.push(
        msg('data.builder.groupsDropped', {
          count: this.teamDict.size,
          shown: { int: this.teamDict.size },
          max: { int: MAX_GROUPS },
        }),
      );
      teamRaw = null;
      this.team = null;
    }
    const teamLabels = teamRaw ? this.teamDict.labels : [];
    const teamCount = teamRaw ? this.teamDict.size : 0;

    // The arrays made for the columns the load adds are done with.
    for (const c of [...given, ...attrsRaw]) dropWhole(c);
    const cols = [px, py, pz, time, yaw, pitch, personRaw, sessionRaw, teamRaw, fromRow, fromKind].filter(Boolean);
    // A small load's columns stay whole arrays.
    const packs = n >= PACK_MIN_ROWS;
    {
      // One scratch buffer shared by every column: 4 bytes per row total,
      // rather than a duplicate of each column.
      const permuter = order ? new Permuter(n) : null;
      const totalCols = cols.length + attrs.length;
      let done = 0;
      // Per column rather than once for the lot: this is the longest step in the
      // build on a large load — a full gather over every row, repeated ten or so
      // times — and it is the one that most needs to be seen moving.
      const step = () => order && phase('data.builder.phase.reorder', { done: { int: ++done }, total: { int: totalCols } });
      for (const col of cols) {
        if (!order) break;
        step();
        permuter!.apply(col as Float32Array | Uint32Array, order);
      }
      // Each column in turn: its files' rows put together in one array used by all, sorted, and kept packed.
      const packer = new ColumnPacker();
      const room = packs ? new ArrayBuffer(n * 4) : null;
      for (let k = 0; k < attrs.length; k++) {
        const c = attrs[k];
        step();
        const parts = partsOf.get(c.name);
        let data: Values;
        if (parts && room) {
          data = c.kind === 'number' ? new Float32Array(room) : new Uint32Array(room);
          parts.into(data);
        } else data = parts ? parts.whole() : c.data;
        parts?.clear();
        if (order) permuter!.apply(data as Float32Array | Uint32Array, order);
        // Named one by one: a spread would read `data` and make the array.
        const range = parts && c.kind === 'number' ? minMax(data as Float32Array) : c;
        const base = { name: c.name, kind: c.kind, min: range.min, max: range.max, ...(c.categories ? { categories: c.categories } : {}) };
        attrs[k] = packs ? keptColumn(base, n, packer.pack(data, n, c.kind === 'category' ? Math.max(1, c.categories?.length ?? 1) : null)) : { ...base, data };
      }
    }

    // Narrow to 16 bits only now, after sorting, so the wide array is short-lived.
    let teamId: Uint16Array | null = null;
    if (teamRaw) {
      teamId = new Uint16Array(n);
      for (let i = 0; i < n; i++) teamId[i] = teamRaw[i];
    }

    const dataset: Dataset = {
      id: `ds-${Date.now()}-${n}`,
      name,
      count: n,
      px,
      py,
      pz,
      time,
      epochMs,
      timeOrigin,
      yaw,
      pitch,
      personId: personRaw,
      teamId,
      personLabels: this.personDict.labels,
      teamLabels,
      sessionId: sessionRaw,
      sessionLabels: sessionRaw ? this.sessionDict.labels : [],
      sessionRows: null,
      sessionStart: null,
      sessionEnd: null,
      personTeam: null,
      personSlot: null,
      teamSizes: null,
      lifetime: null,
      maxLifetimeGap: 0,
      personShared: null,
      attrs,
      warnings: [],
      bounds: emptyBounds(),
      timeRange: time ? [time[0], time[n - 1]] : [0, 0],
      timeSorted: true,
      ...(this.geo ? { geo: { ...this.geo } } : {}),
      ...(aligned ? { recordingsAligned: aligned } : {}),
      // The file's own clock holds only while nothing was moved and time is not wall-clock.
      ...(this.timeLabel && !aligned && epochMs === null ? { timeLabel: this.timeLabel } : {}),
      ...(this.series ? { series: this.series } : {}),
    };

    if (keep && merge) {
      const kindOf = (name: string) => ((keep.mapping.extraNumeric[name] ?? true) ? 'number' : 'category') as 'number' | 'category';
      dataset.columnSource = {
        files: keep.files,
        mapping: keep.mapping,
        blocks: this.blockRows as BlockRows[],
        merge,
        rows: n,
        deferred: keep.deferred.filter((c) => this.onDemandSeen.has(c)).map((name) => ({ name, kind: kindOf(name) })),
        refetchable: attrs
          .filter((a) => keep.mapping.extra.includes(a.name) && onDemandEligible(a.name))
          .map((a) => ({ name: a.name, kind: a.kind })),
      };
    }

    phase('data.builder.phase.extent');
    extentOf(dataset.px, dataset.py, dataset.pz, n, dataset.bounds);

    phase('data.builder.phase.roster');
    const roster = buildRoster(dataset.personId, dataset.teamId, this.personDict.size, teamCount, n);
    dataset.personTeam = roster.personTeam;
    dataset.personSlot = roster.personSlot;
    dataset.teamSizes = roster.teamSizes;

    if (sessionRaw && this.sessionDict.size <= maxSessions) {
      phase('data.builder.phase.sessions');
      const stats = summariseSessions(sessionRaw, dataset.time, this.sessionDict.size, n);
      dataset.sessionRows = stats.rows;
      dataset.sessionStart = stats.start;
      dataset.sessionEnd = stats.end;
    }

    if (dataset.time && dataset.personId) {
      phase('data.builder.phase.lifetimes');
      const life = computeLifetimes(
        dataset.time,
        dataset.personId,
        this.personDict.size,
        n,
        dataset.sessionId,
        dataset.px,
        dataset.py,
        dataset.pz,
        fromKind ? [(r) => fromKind[r]] : attrs.filter((a) => a.kind === 'category').map(rowReader),
        // A hundredth of the diagonal of the loaded extent. On the test level
        // that is tens of metres: far beyond the couple of metres between a
        // shotgun's pellet spawns, far below the hundreds of metres typically
        // between two bots sharing a name. Squared, to keep a square root out of
        // the loop.
        (() => {
          const d = dataset.bounds;
          const dx = d.maxX - d.minX;
          const dy = d.maxY - d.minY;
          const dz = d.maxZ - d.minZ;
          const diag = Math.sqrt(dx * dx + dy * dy + dz * dz);
          const sep = diag * 0.01;
          return sep * sep;
        })(),
        // Where the data says which rows are movement samples, only those can
        // show a name worn twice: a grenade, a shell or a hit logged under the
        // thrower's name is somewhere else at the same instant by nature.
        (() => {
          if (fromKind) return this.fromMoves ? { at: (r: number) => fromKind[r] & 1, id: 1 } : null;
          const ev = attrs.find((a) => a.name === CANON.event);
          const id = ev?.categories?.indexOf('position') ?? -1;
          return ev && id >= 0 ? { at: rowReader(ev), id } : null;
        })(),
      );
      dataset.lifetime = life.lifetime;
      dataset.maxLifetimeGap = life.maxGap;
      dataset.personShared = life.shared;
      if (life.sharedCount > 0) {
        const examples: Array<string | Msg> = [];
        for (let p = 0; p < life.shared.length && examples.length < 3; p++) {
          if (life.shared[p]) examples.push(this.personDict.labels[p] || msg('data.builder.blankName'));
        }
        warnings.push(
          msg('data.builder.sharedNames', {
            shared: { int: life.sharedCount },
            total: this.personDict.size,
            examples: { each: examples, between: ', ' },
            more: life.sharedCount > examples.length ? 'yes' : 'no',
          }),
        );
      }
    }

    /**
     * Stop *listing* a session column that is really an id.
     *
     * This is the bug that killed tabs. `sessionLabels` is a plain string array,
     * and strings cannot be transferred across `postMessage`: the structured
     * clone copies every one of them into the receiving thread as its own heap
     * object. On one folder of the test export the Session column held
     * **millions** of distinct timestamps, so finishing the ingest meant cloning
     * millions of strings — and the tab died with `Out of Memory` at what looked like
     * the last phase the worker had announced, "Computing lifetimes", because
     * nothing after that point reports anything.
     *
     * The same ingest completes in Node, where there is no `postMessage`, within
     * a few percent of its memory estimate — which is what pinned the cost to the
     * hand-off rather than to the load.
     *
     * Only the *labels* go. The ids are a Uint32Array of four bytes a row that
     * `postMessage` hands over without copying, and they are what tells the team
     * viewer that two samples belong to two different matches. Dropping them as
     * well — which this did at first, on the grounds that a column too big to
     * list is a column nobody wants — turned every boundary check downstream
     * into a no-op, because each is written as "compare the sessions if we have
     * them". Interpolation and trails then joined a player's last sample of one
     * match to their first of the next, and the viewer filled with straight lines
     * hundreds of metres long. Saving four bytes a row is not worth that; the
     * millions of strings were the whole cost.
     */
    if (sessionRaw && this.sessionDict.size > maxSessions) {
      warnings.push(
        msg('data.builder.sessionsDropped', {
          count: this.sessionDict.size,
          shown: { int: this.sessionDict.size },
          max: { int: maxSessions },
        }),
      );
      dataset.sessionLabels = [];
      dataset.sessionRows = null;
      dataset.sessionStart = null;
      dataset.sessionEnd = null;
    }

    if (fromRow) dataset.fromRow = fromRow;
    const notes: Msg[] = [msg('data.builder.rows', { count: n })];
    if (this.sources > 1) notes.push(msg('data.builder.files', { count: this.sources }));
    if (this.rejected > 0) notes.push(msg('data.builder.rejected', { count: this.rejected }));
    if (this.series) notes.push(msg('data.builder.seriesArranged', { count: aligned, campaign: this.series.campaign, seconds: this.series.breakSeconds }));
    else if (aligned) notes.push(msg('data.builder.recordingsAligned', { count: aligned }));
    // Said here and again on the main thread, in the viewer's language (see data/msg).
    dataset.said = { name, notes, warnings };
    sayDataset(dataset);
    return dataset;
  }
}

// ------------------------------------------------------------------ internals

/**
 * The reference a load keeps after one more block: the first block's, as long
 * as every block carries the same one. Exact equality, because the blocks of
 * one recording share the very numbers its header gave.
 */
export function mergeGeo(kept: GeoReference | null | undefined, next: GeoReference | null): GeoReference | null {
  if (kept === undefined) return next;
  if (!kept || !next) return null;
  return kept.lat0 === next.lat0 && kept.lon0 === next.lon0 && kept.projection === next.projection && (kept.north ?? 'y') === (next.north ?? 'y') && kept.theatre === next.theatre
    ? kept
    : null;
}

/**
 * How long each row stays current: the gap to the same person's next sample.
 *
 * This is what lets timeline playback show one live position per person instead
 * of an ever-growing pile of stale ones. A row with no successor gets -1 rather
 * than a guessed duration, because what that means — left, died, or simply
 * stopped being logged — is a viewing decision made at render time.
 *
 * Requires `time` ascending, which the sort above guarantees, so a single
 * forward pass with one cursor per person is enough.
 */
function computeLifetimes(
  time: Float32Array,
  personId: Uint32Array,
  personCount: number,
  rows: number,
  sessionId: Uint32Array | null,
  px: Float32Array,
  py: Float32Array,
  pz: Float32Array,
  /**
   * Every retained *categorical* column, for deciding whether two rows are the
   * same kind of record. Numbers are left out deliberately: a duration or a
   * score differing between two rows says nothing about what they are.
   */
  categories: ((row: number) => number)[],
  /**
   * How far apart two simultaneous records must be before they are taken as
   * evidence of two entities, squared, in world units.
   *
   * Needed because plenty of event types legitimately write several rows at one
   * instant a short way apart: a shotgun blast logs a shot event per pellet,
   * each from its own muzzle position,
   * which is why requiring the same kind of record was not enough on its own —
   * it left many times more names marked than both qualifiers together. Derived
   * from the extent of the data rather than fixed, because the world units
   * depend on the axis mapping.
   */
  minSeparationSq: number,
  /** The movement samples (`Event type` position), or null to take every row as one. */
  position: { at: (row: number) => number; id: number } | null = null,
): { lifetime: Float32Array; maxGap: number; shared: Uint8Array; sharedCount: number } {
  const lifetime = new Float32Array(rows).fill(-1);
  const tracks = new TrackTable(personCount);
  // Each track's last movement sample, when only those are compared.
  const moves = position ? new TrackTable(personCount) : null;
  const shared = new Uint8Array(Math.max(1, personCount));
  const cats = categories.length;
  let maxGap = 0;
  let sharedCount = 0;
  for (let i = 0; i < rows; i++) {
    const p = personId[i];
    // A person's last row of one match has no successor, however soon they
    // appear in the next one. Without this the gap between the two is recorded
    // as a lifetime — on a dataset of concatenated matches that is the *largest*
    // gap in the file, and `maxLifetimeGap` is what the fade defaults are
    // derived from, so one player rejoining set the fade for everybody.
    //
    // Per match and not per person, because matches interleave: see `TrackTable`.
    const track = tracks.track(p, sessionId ? sessionId[i] : 0);
    const prev = tracks.last[track];
    // The row a name collision is looked for against: the last row, or the last movement sample.
    let other = prev;
    let mtrack = -1;
    if (moves) {
      if (position!.at(i) === position!.id) {
        mtrack = moves.track(p, sessionId ? sessionId[i] : 0);
        other = moves.last[mtrack];
      } else other = -1;
    }
    if (other >= 0 && shared[p] === 0 && time[i] === time[other]) {
      // Two places at one instant, the same kind of record, far enough apart:
      // the name itself is worn by more than one thing. Both qualifiers are
      // what make the conclusion safe: over two files, the bare test marked
      // most names, each qualifier alone still left far too many, and together
      // they leave a handful. See `Dataset.personShared` for the table and for
      // what that handful is. A name whose lives do not overlap (a rejoin, a
      // side switch) is never at two places at one instant, so it stays one.
      const dx = px[i] - px[other];
      const dy = py[i] - py[other];
      const dz = pz[i] - pz[other];
      if (dx * dx + dy * dy + dz * dz > minSeparationSq) {
        let sameKind = true;
        for (let c = 0; c < cats; c++) {
          if (categories[c](i) !== categories[c](other)) {
            sameKind = false;
            break;
          }
        }
        if (sameKind) {
          shared[p] = 1;
          sharedCount++;
        }
      }
    }
    if (mtrack >= 0) moves!.last[mtrack] = i;
    if (prev >= 0) {
      const gap = time[i] - time[prev];
      if (gap === 0 && (px[i] !== px[prev] || py[i] !== py[prev] || pz[i] !== pz[prev])) {
        // Two places at one instant. Whatever these two rows are, they are not
        // one position followed by the next, so no lifetime is written and the
        // pair can never be joined. Position rather than a distance threshold,
        // because the world units depend on the axis mapping.
        //
        // Most of these are one event logged from both sides: this export
        // writes an ability event once per party, under the same name at the
        // same instant, one carrying each party's
        // position — hundreds of thousands of such pairs in two files. They are
        // records of different kinds, and two different kinds of record say
        // nothing about identity, so they mark nobody.
        //
        // Whether the name is worn by more than one thing is asked above.
      } else {
        lifetime[prev] = gap;
        if (gap > maxGap) maxGap = gap;
      }
    }
    tracks.last[track] = i;
  }
  return { lifetime, maxGap, shared, sharedCount };
}

/**
 * Rows and time span per session, for the session picker.
 *
 * Computed here because it is one pass over a column that is already in cache,
 * and because the picker needs to say something useful about each session: a
 * list of forty ISO timestamps is unusable, and the same list with "1,842 rows,
 * 12 minutes" beside each is a list you can choose from.
 */
function summariseSessions(
  sessionId: Uint32Array,
  time: Float32Array | null,
  sessionCount: number,
  rows: number,
): { rows: Uint32Array; start: Float32Array; end: Float32Array } {
  const size = Math.max(1, sessionCount);
  const counts = new Uint32Array(size);
  const start = new Float32Array(size).fill(Number.POSITIVE_INFINITY);
  const end = new Float32Array(size).fill(Number.NEGATIVE_INFINITY);
  for (let i = 0; i < rows; i++) {
    const s = sessionId[i];
    counts[s]++;
    if (time) {
      const t = time[i];
      if (t < start[s]) start[s] = t;
      if (t > end[s]) end[s] = t;
    }
  }
  for (let s = 0; s < size; s++) {
    if (!Number.isFinite(start[s])) start[s] = 0;
    if (!Number.isFinite(end[s])) end[s] = 0;
  }
  return { rows: counts, start, end };
}

/** Map one file's local dictionary ids onto the shared dictionary's ids. */
function remapDictionary(labels: string[], target: Dictionary): Uint32Array {
  return remapWithin(labels, target, Infinity)!;
}

/** `remapDictionary`, or null once the shared dictionary holds more than `max` values (`MAX_INTERNED`). */
function remapWithin(labels: string[], target: Dictionary, max: number): Uint32Array | null {
  const remap = new Uint32Array(Math.max(1, labels.length));
  for (let i = 0; i < labels.length; i++) {
    remap[i] = target.intern(labels[i]);
    if (target.size > max) return null;
  }
  return remap;
}

/**
 * What the rows of a file without this column read, among files that have it: 0, but for the flags whose 0 takes a
 * unit away. A recording that never says who is visible or alive has everyone so.
 */
function absentValue(column: string): number {
  return /^(visible|alive)$/i.test(column) ? 1 : 0;
}

function appendF32(g: GrowableF32, src: Float32Array, n: number): void {
  g.pushAll(src, n);
}

function padF32(g: GrowableF32, n: number): void {
  g.pad(n);
}

function padU32(g: GrowableU32, n: number): void {
  g.pad(n);
}

function zeroFilled(backfill: number, capacity?: number): GrowableF32 {
  const g = new GrowableF32(Math.max(capacity ?? 0, backfill, 1));
  g.pad(backfill);
  return g;
}

function zeroFilledU32(backfill: number, capacity?: number): GrowableU32 {
  const g = new GrowableU32(Math.max(capacity ?? 0, backfill, 1));
  g.pad(backfill);
  return g;
}

export function isAscending(a: Float32Array): boolean {
  for (let i = 1; i < a.length; i++) if (a[i] < a[i - 1]) return false;
  return true;
}

/**
 * Applies one sort permutation to many columns, in place, via a single reusable
 * scratch buffer.
 *
 * Getting this right took two attempts and both failure modes are worth naming.
 * Permuting each column into a *fresh* array is fast but doubles peak memory
 * during the sort, which on a hundred-million-row dataset is the difference
 * between loading and an out-of-memory tab. Doing it truly in place by
 * cycle-following needs only a visited bit per row — but it chases pointers
 * through memory with no locality whatsoever, and measured on a multi-million-row
 * load it made the sort stage 27x slower (0.6s to 17.6s).
 *
 * So: gather into one 4-bytes-per-row scratch buffer shared by every column, then
 * copy back. The gather is the same random-read pass the fast version did, the
 * copy-back is purely sequential and nearly free, and the extra memory is 4 bytes
 * per row total rather than a duplicate of every column.
 */
export class Permuter {
  private readonly f32: Float32Array;
  private readonly u32: Uint32Array;

  constructor(rows: number) {
    // One allocation, two views: both column types are 4 bytes wide.
    const buf = new ArrayBuffer(Math.max(1, rows) * 4);
    this.f32 = new Float32Array(buf);
    this.u32 = new Uint32Array(buf);
  }

  apply(column: Float32Array | Uint32Array, order: Uint32Array): void {
    const n = order.length;
    if (column instanceof Float32Array) {
      const s = this.f32;
      for (let i = 0; i < n; i++) s[i] = column[order[i]];
      column.set(s.subarray(0, n));
    } else {
      const s = this.u32;
      for (let i = 0; i < n; i++) s[i] = column[order[i]];
      column.set(s.subarray(0, n));
    }
  }
}

export function permuteF32(src: Float32Array, order: Uint32Array): Float32Array {
  const out = new Float32Array(order.length);
  for (let i = 0; i < order.length; i++) out[i] = src[order[i]];
  return out;
}

export function permuteU32(src: Uint32Array, order: Uint32Array): Uint32Array {
  const out = new Uint32Array(order.length);
  for (let i = 0; i < order.length; i++) out[i] = src[order[i]];
  return out;
}

function minMax(a: Float32Array): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < a.length; i++) {
    const v = a[i];
    if (Number.isFinite(v)) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  return { min: Number.isFinite(min) ? min : 0, max: Number.isFinite(max) ? max : 0 };
}

/**
 * person -> team, and person -> index within that team. First observation wins,
 * which keeps a colour stable for someone who appears on two sides across files.
 */
function buildRoster(
  personId: Uint32Array | null,
  teamId: Uint16Array | null,
  personCount: number,
  teamCount: number,
  rows: number,
): {
  personTeam: Uint16Array | null;
  personSlot: Uint16Array | null;
  teamSizes: Uint32Array | null;
} {
  if (!personId || personCount === 0) {
    return { personTeam: null, personSlot: null, teamSizes: null };
  }
  const personTeam = new Uint16Array(personCount);
  const seen = new Uint8Array(personCount);
  if (teamId) {
    for (let i = 0; i < rows; i++) {
      const p = personId[i];
      if (!seen[p]) {
        seen[p] = 1;
        personTeam[p] = teamId[i];
      }
    }
  }
  const teams = Math.max(1, teamCount);
  const teamSizes = new Uint32Array(teams);
  const personSlot = new Uint16Array(personCount);
  for (let p = 0; p < personCount; p++) {
    const t = personTeam[p];
    personSlot[p] = Math.min(65535, teamSizes[t]);
    teamSizes[t]++;
  }
  return { personTeam, personSlot, teamSizes };
}

import { int, lang, num, t } from '../i18n';
import type { ColumnMapping } from '../state/types';
import { knownHostMemory, type HostMemory } from './hostMemory';
import { effectiveGpuBudget } from '../render/budget';
import { MAX_SORTABLE_ROWS } from './sort';
import { COST_ROLES } from './costs/columns';

/**
 * Memory budgeting for ingest.
 *
 * A viewer for datasets this size has to answer "will this fit" *before* it
 * spends four minutes finding out, because the failure mode of getting it wrong
 * is not a caught exception — it is an out-of-memory tab crash that loses
 * everything. So the cost per row is modelled explicitly from the mapping, the
 * row count is taken from Parquet footers where it is exact, and the verdict is
 * shown next to the Load button with a way to shrink the job if it doesn't fit.
 */

/** Steady-state bytes per row, by column. */
const B_POSITION = 12; // three f32, always present (a flat axis is still an array)
const B_TIME = 4;
const B_LIFETIME = 4;
const B_PERSON = 4;
const B_TEAM = 2;
const B_ATTR = 4;
/**
 * The session column, which the model used to omit entirely.
 *
 * Found by listing what a loaded dataset actually retains and comparing it with
 * this sum: 58 bytes a row held against 50 predicted, and the gap was exactly
 * this column plus the source-file one below. A `Uint32Array` the length of the
 * dataset does not become invisible for being forgotten here — it becomes an
 * under-estimate, which is the direction that ends in a dead tab.
 */
const B_SESSION = 4;
/**
 * The `Source file` column, added during ingest whenever more than one file is
 * merged, so it never appears in `mapping.extra`.
 *
 * See `ingestFiles`: the tag exists so a merged dataset can be filtered back down
 * to one test run. It costs the same as any other category column.
 */
const B_SOURCE = 4;
const B_ROW_MAP = 2;

/**
 * The columns the load adds from the kept ones (`canonical.ts`, `cost.ts`),
 * which no mapping names. Measured on 20 War Thunder matches: 64 kept columns
 * became 77, so the dataset held 331 bytes a row against the 292 modelled - the
 * direction that ends in a dead tab. The patterns are `canonical.ts`'s and
 * `costs/columns.ts`'s (that module pulls in the figure catalogue, so they are
 * repeated here; `memory.test.ts` checks they agree).
 */
export const DERIVED_FROM = {
  event: /^(events?|event.?type|event.?name)$/i,
  actor: /^(ai|is.?ai|bot|is.?bot|actor|is.?player|human|user.?id|steam.?id)$/i,
  vehicle: /^(name|hero|vehicle|vehicle.?name|unit|unit.?type|model|aircraft|plane|tank|ship|craft|loadout|kit|figure|type|class|kind|category|icon|role|domain|vehicle.?type|vehicle.?class)$/i,
  target: /^(other.?vehicle|target.?vehicle|victim.?vehicle|other.?name|other.?type|target.?type|victim.?type|other.?kind|(other|target|victim).?vehicle.?(class|type))$/i,
} as const;
/**
 * Value columns a priced load adds: cost of fuel, of what was fired, of damage
 * and of what was lost, their total and the net in each of two currencies, and
 * where the price came from (War Thunder: 9).
 */
const VALUE_COLUMNS = 9;

/** How many columns the load adds to `m`'s kept ones (an upper bound: a column is counted when it could be added). */
export function derivedColumns(m: ColumnMapping): number {
  const kept = m.extra.map((c) => c.trim());
  if (kept.some((c) => /^(event type|player or ai|vehicle class|target class)$/i.test(c))) return 0;
  const any = (re: RegExp) => kept.some((c) => re.test(c));
  let n = (any(DERIVED_FROM.event) ? 1 : 0) + (any(DERIVED_FROM.actor) ? 1 : 0) + (any(DERIVED_FROM.vehicle) ? 1 : 0) + (any(DERIVED_FROM.target) ? 1 : 0);
  if (any(COST_ROLES.own) || any(COST_ROLES.weapon) || any(/^(cost|earn|net)_/i)) n += VALUE_COLUMNS;
  return n;
}

/**
 * What the itemised sum misses, as a multiplier on the peak.
 *
 * The per-column arithmetic below is exact about the arrays it names and blind to
 * everything an allocator does around them: the Parquet decoder's working set,
 * the copy `finish()` makes to trim a column to its final length, and buffers
 * released but not yet returned.
 *
 * It was 2.0, from a measurement (1.9x the itemised arrays) taken while every
 * growable kept its oversized buffer until the whole load had finished
 * (`growable.ts`): a load that dropped rows held every column twice at its end.
 * With that fixed, real loads measured in Node (`ingestFiles`, typed-array bytes
 * at every progress step and every 50 ms, 2026-12-12) peaked at:
 *
 *   War Thunder, 60 matches, 18.9M rows, row counts from the footers: 334 B/row
 *   War Thunder, 20 matches, no row count (every column grown):      424 B/row
 *   CS2, 30 matches, 6.7M rows:                                       158 B/row
 *
 * against an itemised steady + transient of 372 and 172 bytes a row: 0.9x to
 * 1.14x. 2.0 refused loads that needed half the memory it claimed - the
 * "only about 50 matches" of FB12-D2. In a tab (`tools/probe-folder-load.mjs
 * --mem`, Edge) 36 War Thunder matches, 11.9M rows estimated at 6.71 GB with
 * 1.4, peaked at 6.7 GB in the renderer and 7.3 GB over the browser's
 * processes; 1.6 keeps that share (the JavaScript heaps, the renderer's own).
 */
const PEAK_OVERHEAD = 1.6;

/** GPU bytes per row: RGBA16UI position/team, plus RG16UI time/lifetime. */
const B_GPU_POSITION = 8;
const B_GPU_TIME = 4;

export interface Footprint {
  /** Bytes retained once loaded. */
  steadyBytes: number;
  /**
   * Bytes needed at the worst moment during ingest.
   *
   * Higher than steady because merging accumulates absolute time as float64 and
   * the time sort applies a permutation, which means a second copy of every
   * column existing briefly alongside the first.
   */
  peakBytes: number;
  /** Bytes of GPU texture the renderer will allocate. */
  gpuBytes: number;
  steadyPerRow: number;
  /** As `steadyPerRow` with a value a row in every column: what the core builds of them (`packed.ts`). */
  wholePerRow: number;
  peakPerRow: number;
  gpuPerRow: number;
  rows: number;
  /**
   * Whether the load will have to sort, which carries a hard row ceiling.
   *
   * The renderer requires rows ascending in time, so a mapped time column means a
   * permutation over every row, and `MAX_SORTABLE_ROWS` is where that stops being
   * something a browser tab should attempt. It matters *here*, in the estimate,
   * because the check used to live only inside the sort itself: a selection of
   * hundreds of millions of rows was read in full — gigabytes and several
   * minutes — and only then refused, with the progress line still reading
   * "Sorting by time". Knowing it beforehand turns that into a verdict next to
   * the Load button.
   */
  sorts: boolean;
}

export function bytesPerRow(
  m: ColumnMapping,
  /** How many files are being merged; decides whether a source tag is added. */
  fileCount = 1,
  /** Bytes a row of the kept columns as they are held, where known (`keptColumnBytes`); a whole array each otherwise. */
  columns: number | null = null,
): {
  steady: number;
  peak: number;
  gpu: number;
} {
  const hasTime = !!m.time;
  const hasPerson = !!m.personId;
  const hasTeam = !!m.teamId;
  const attrCount = m.extra.length;

  const steady =
    B_POSITION +
    (hasTime ? B_TIME : 0) +
    (hasTime && hasPerson ? B_LIFETIME : 0) +
    (hasPerson ? B_PERSON : 0) +
    (hasTeam ? B_TEAM : 0) +
    (m.sessionId ? B_SESSION : 0) +
    (fileCount > 1 ? B_SOURCE : 0) +
    (columns ?? attrCount * B_ATTR) +
    derivedColumns(m) * B_ATTR +
    // The row map the columns left in the files are read again with
    // (`columnSource.ts`): one byte a row when each file is in time order, four
    // when one is not; two is the estimate.
    ((m.onDemand?.length ?? 0) > 0 ? B_ROW_MAP : 0);

  // Transient cost during ingest, itemised because it used to be dominated by a
  // full duplicate of every column and no longer is:
  //   - float64 absolute time while merging, until the global origin is known
  //   - radix sort scratch: 4-byte keys plus two index arrays
  //   - one 4-byte-per-row buffer that the permutation reuses for every column
  //   - the group column is u32 until it is narrowed to u16 after sorting
  //
  // Pre-sizing from the Parquet row count removes the *reallocation* copies, but
  // it does not make the peak equal to this sum: `finish()` still copies each
  // column down to its exact length, and the decoder has a working set of its
  // own. Both live in `PEAK_OVERHEAD` rather than here, because neither is a
  // per-column constant — the earlier claim that there was "no growth slack and
  // no reallocation copy to account for" was true of the itemised terms and
  // wrong about the total, which is how a load came to be labelled "fits" and
  // then died.
  const transient =
    (hasTime ? 8 + 12 + 4 : 0) + (hasTeam ? 4 : 0);

  const gpu = B_GPU_POSITION + (hasTime && hasPerson ? B_GPU_TIME : 0);
  return { steady, peak: Math.ceil((steady + transient) * PEAK_OVERHEAD), gpu };
}

export function estimateFootprint(
  m: ColumnMapping,
  rows: number,
  fileCount = 1,
  /**
   * Bytes of category label tables the kept text columns add (`labelBytes` in
   * `columnProfile.ts`): per row they are zero, in total they can be the most.
   */
  labels = 0,
  /** As `bytesPerRow`. */
  columns: number | null = null,
): Footprint {
  const per = bytesPerRow(m, fileCount, columns);
  const perLabel = rows > 0 ? labels / rows : 0;
  return {
    rows,
    steadyPerRow: per.steady + perLabel,
    wholePerRow: (columns === null ? per : bytesPerRow(m, fileCount)).steady + perLabel,
    peakPerRow: per.peak + perLabel,
    gpuPerRow: per.gpu,
    steadyBytes: rows * per.steady + labels,
    peakBytes: rows * per.peak + labels,
    gpuBytes: rows * per.gpu,
    // A mapped time column is what forces the permutation. Without one the rows
    // keep their file order and no sort happens, so no ceiling applies.
    sorts: !!m.time,
  };
}

/**
 * What parsing several files at once may spend.
 *
 * The whole-load estimate above is about the worst moment of a load, which is
 * the sort in `finish()`, after every file has been parsed and released. Before
 * that, the load holds the builder's arrays — allocated once for the whole
 * selection when the row count is known — plus whatever the files being parsed
 * hold outside it. One file at a time, that second term was a single file and
 * vanished into `PEAK_OVERHEAD`. Several at a time, it is several files, so the
 * parser threads are granted only what the budget leaves once the builder is
 * counted, and each file reserves its estimated cost from that before it starts.
 */

/** Bytes a row holds in the columns a parse produces and the builder merges into. */
function parseBytesPerRow(m: ColumnMapping): number {
  return (
    B_POSITION +
    // Absolute time stays float64 until the global origin is known.
    (m.time ? 8 : 0) +
    (m.lookMode !== 'none' ? 8 : 0) +
    (m.personId ? 4 : 0) +
    // The group column is u32 until it is narrowed after sorting.
    (m.teamId ? 4 : 0) +
    (m.sessionId ? 4 : 0) +
    m.extra.length * B_ATTR
  );
}

/**
 * A file's parse against its block alone.
 *
 * Eight times the block: the block itself, the copy beside it while rows without
 * a position are compacted out (or, for CSV, while a growable buffer moves to a
 * larger one), and the decoder's working set, which for text columns dwarfs their
 * ids. Measured: at 3 or 5, thirty parser threads took a tab over its limit on 86M
 * rows with names; at 8 they did not. Too high costs some parallelism, too low
 * costs the tab.
 */
const PARSE_OVERHEAD = 8;

/**
 * Growable buffers at the moment they grow: the old one and the new one at 1.6x
 * its size. Only when the row count was an estimate, because an exact count
 * pre-sizes every column and nothing grows.
 */
const GROWTH_PEAK = 2.6;

/** Estimated bytes one file holds while it is parsed, until it is merged. */
export function fileParseBytes(m: ColumnMapping, rows: number): number {
  // Rows rather than rows / stride: the parsers read every row of a file and
  // decimate afterwards, so a stride does not shrink this.
  return Math.ceil(Math.max(0, rows) * parseBytesPerRow(m) * PARSE_OVERHEAD);
}

/**
 * Bytes left for files in flight, once the builder's own arrays are counted.
 *
 * Zero or less means there is no room for a second file beside the first, and
 * the load runs one file at a time as it always did — a single file is never
 * refused here, because the whole-load check has already admitted it.
 */
export function parseHeadroom(
  m: ColumnMapping,
  ramBudget: number,
  /** Rows the builder will hold: the expected total after the stride. */
  loadRows: number,
  fileCount: number,
  /** Whether `loadRows` is exact (every file Parquet), so nothing grows. */
  exact: boolean,
): number {
  const perRow = parseBytesPerRow(m) + (fileCount > 1 ? B_SOURCE : 0);
  const builder = Math.max(0, loadRows) * perRow * (exact ? 1 : GROWTH_PEAK);
  return Math.max(0, ramBudget - builder);
}

export interface Budgets {
  /** Bytes of system memory to use for row data. Never above `ramMax`. */
  ram: number;
  /** Bytes of GPU memory to use for row textures. Never above `gpuMax`. */
  gpu: number;
  /**
   * Ceilings from detection: the defaults, and normally the maxima.
   *
   * The reason for a ceiling at all is that the failure mode of guessing high is
   * an out-of-memory tab crash that loses a multi-minute load, and no amount of
   * willingness makes memory appear.
   */
  ramMax: number;
  gpuMax: number;
  /**
   * Whether `ramMax` came from a figure the browser truncated.
   *
   * Chrome and Edge clamp `navigator.deviceMemory` to 8GiB to limit
   * fingerprinting — so a machine with 16GB and one with 256GB report the same
   * number, and the 60% share of it comes to 4.8GB either way. When that clamp is
   * what is binding, the ceiling is not a measurement of anything and refusing to
   * go past it is refusing on the strength of a number known to be wrong.
   *
   * False whenever the host reported real memory, which is the normal case in
   * development — see `HOST_MEMORY_ROUTE`.
   */
  ramCapped: boolean;
  /**
   * The highest the RAM budget may be set to.
   *
   * Above `ramMax` in the two cases where `ramMax` is not a statement about this
   * machine's hardware:
   *
   *   - the browser clamped the figure (see `ramCapped`), so we do not know the
   *     machine's memory and the person using it does;
   *   - the default was held down by how much is *free right now*, which is a
   *     snapshot and not a limit. Someone with 64GB installed and 24GB free gets
   *     a 19GB default, and pinning the ceiling there refuses a number their
   *     hardware can plainly support once they close something.
   *
   * Past `ramMax` the figure stops being our measurement and becomes the user's
   * judgement, which the panel says plainly.
   */
  ramCeiling: number;
  /**
   * Bytes of system memory a load the native core builds may use: the same
   * reading as `ramMax`, without the tab's wall (`MAX_TAB_ARRAY_BYTES`). The
   * core holds such a load's rows in its own process and hands them to the GPU
   * in chunks, so only the page's thinned copy lives in the tab. Null without a
   * host reading (a browser): then a core load is judged like any other.
   */
  ramCore?: number | null;
  /** Installed and currently-free bytes, when the host could report them. */
  ramTotalBytes: number | null;
  ramFreeBytes: number | null;
  /**
   * The highest the GPU budget may be set to.
   *
   * Separate from `gpuMax` for the same reason `ramCeiling` is: with no VRAM API
   * in the browser, `gpuMax` is either a share of what the host measured or an
   * inference from the largest texture a context admits to. In the second case it
   * is not a fact about the card, and a hard stop there refused a 2.32GB load on
   * a 16GB one.
   */
  gpuCeiling: number;
  /** The card memory the host reported, when it could read it. */
  vramBytes: number | null;
  /**
   * The GPU budget for rows the system allows right now, which caps any choice
   * (`effectiveGpuBudget`); null where nothing live was read (a browser).
   */
  gpuLive?: number | null;
  /** How the GPU and RAM budgets were made from the host's reading, for the Memory panel. */
  gpuReading?: GpuReading | null;
  ramReading?: RamReading | null;
  /**
   * Logical cores available, and the number this machine should actually use.
   *
   * `cpu` is the parser threads: how many files a load parses at once, each in
   * a worker of its own, within the RAM budget (see `parseHeadroom`).
   */
  cpuMax: number;
  cpu: number;
  /** Where each figure came from, for display. */
  ramSource: string;
  gpuSource: string;
  cpuSource: string;
  /** Renderer string when the driver will tell us, for the user to judge VRAM. */
  gpuName: string | null;
}

/** Floors used when detection reports nothing at all. */
const FALLBACK_RAM_MAX = 4 * 1024 ** 3;
const FALLBACK_GPU_BUDGET = 2 * 1024 ** 3;

/**
 * Parser threads a page runs at once, however many cores it has.
 *
 * Every worker of a tab keeps its JavaScript in the one heap the tab's process
 * has (Chromium puts all of a renderer's V8 heaps in one 4 GB cage), and a
 * parser holds a few hundred megabytes of a big match while it decodes it.
 * Thirty of them, the default of a 32-core machine, took a tab of 45 War
 * Thunder matches past that heap at the eighth file: the tab died with "young
 * object promotion failed" and the load never ended (a host that never got to
 * share). Six keep well inside it and read the whole folder in about 20 s.
 */
export const MAX_PARSER_THREADS = 6;

/**
 * The value of `navigator.deviceMemory` that usually means "this or more".
 *
 * Chrome and Edge clamp the reported figure to 8 to limit fingerprinting, so on
 * those a 16GB laptop and a 256GB workstation both say 8 and the figure has
 * stopped being a measurement. Not universal, though: Playwright's bundled
 * Chromium reports 32 on a 64GB machine, so a value *above* 8 is a browser that
 * is not clamping and should be believed.
 *
 * Hence the test for equality rather than `>=`. A machine with exactly 8GiB
 * installed is indistinguishable from a clamped larger one and gets treated as
 * clamped — which costs nothing, because the only consequence is headroom above
 * the default that such a machine has no reason to use.
 */
const DEVICE_MEMORY_CAP_GIB = 8;

/** Share of detected RAM spent on row data, leaving room for everything else. */
const RAM_SHARE = 0.6;

/**
 * What is left free on the card for the rest of the machine: 1 GiB, or 5 % of
 * the card where that is more.
 *
 * Not a share of the card any more (it was 70 %): the budget is the system's
 * own, read live, so what stays back only has to cover what the reading does
 * not see coming - another program starting, the window growing its render
 * targets (four-channel float at 4K is hundreds of megabytes), a level loading.
 */
export const VRAM_HEADROOM_MIN = 1024 ** 3;
const VRAM_HEADROOM_SHARE = 0.05;

/**
 * What is left free in system memory: 5 % of it, at least 2 GiB and at most
 * 4 GiB. The budget is what is free now minus this, not a share of what is
 * installed: on a 64 GB machine with 40 GB free that is 37 GB, not 38 GB of 60 %.
 */
export const RAM_MARGIN_MIN = 2 * 1024 ** 3;
export const RAM_MARGIN_MAX = 4 * 1024 ** 3;
const RAM_MARGIN_SHARE = 0.05;

export function vramHeadroom(card: number): number {
  return Math.max(VRAM_HEADROOM_MIN, card * VRAM_HEADROOM_SHARE);
}

export function ramMargin(total: number): number {
  return Math.min(RAM_MARGIN_MAX, Math.max(RAM_MARGIN_MIN, total * RAM_MARGIN_SHARE));
}

/**
 * What this viewer holds now: its rows' and its other GPU bytes (the level, the
 * world tiles) and its rows' system memory. Added back to a live reading, which
 * counts them as taken: without that, every chunk uploaded would lower the
 * budget, and the next reading would take it back by evicting it.
 */
export interface Held {
  gpuRows: number;
  gpuOther: number;
  ram: number;
}

const NOTHING_HELD: Held = { gpuRows: 0, gpuOther: 0, ram: 0 };
let heldNow: () => Held = () => NOTHING_HELD;

/** Where `detectBudgets` learns what is held: the app registers the engine's counters. */
export function setHeldProvider(fn: (() => Held) | null): void {
  heldNow = fn ?? (() => NOTHING_HELD);
}

export function currentHeld(): Held {
  try {
    return heldNow();
  } catch {
    return NOTHING_HELD;
  }
}

/**
 * The room on the card for one part of this viewer that holds `mine` bytes there now (the figures' atlases, their
 * shapes): what the system gives this program, less the headroom and less everything else of ours there - as the
 * system counts it, else as `held` says (the rows, the level and every such part, `mine` among them). The one account
 * every part grows by: what one takes, the next reading takes from the others' room. Null: the card was not read
 * (a browser), each part keeps its cap. Never under 0.
 */
export function cardRoomBeside(host: HostMemory | null, held: Held, mine: number): number | null {
  const g = host && gpuReading(host, held);
  if (!g) return null;
  const rest = Math.max(0, Math.max(g.own ?? 0, held.gpuRows + held.gpuOther) - mine);
  return Math.max(0, g.forUs - g.headroom - rest);
}

/** How the GPU budget was made from a reading of the card, for the Memory panel. */
export interface GpuReading {
  /** The card's own memory. */
  card: number;
  /** The OS's budget for one process, when it says. */
  osBudget: number | null;
  /** Held by other programs, when the system counts it. */
  others: number | null;
  /** Held by this app's processes, when the system counts it. */
  own: number | null;
  headroom: number;
  /** What this app may hold in all: rows, level, targets. */
  forUs: number;
  /** What its rows may: the budget. */
  rows: number;
  /** The most the slider allows. */
  ceiling: number;
  /** Whether the reading moves with the machine (a budget or usage was read), so it caps any choice. */
  live: boolean;
}

/**
 * The GPU budget for rows from a reading of the card.
 *
 * - With what every program and this app hold (Windows' counters): the card,
 *   or the OS's budget where lower, less what the others hold.
 * - With a budget that already leaves out what other processes hold (Vulkan's,
 *   on Linux), which counts the window's own GPU process among them: that, plus
 *   what this viewer holds.
 * - With the OS's budget alone, or only the card's size: that.
 *
 * Then less the headroom and less what this app holds besides its rows (the
 * level and the world tiles).
 */
export function gpuReading(host: HostMemory, held: Held = NOTHING_HELD): GpuReading | null {
  const card = host.vramBytes;
  if (!card) return null;
  const osBudget = host.vramBudgetBytes ?? null;
  const used = host.vramUsedBytes ?? null;
  const own = host.vramOwnBytes ?? null;
  const headroom = vramHeadroom(card);
  const limit = Math.min(card, osBudget ?? card);
  const others = used !== null && own !== null ? Math.max(0, used - own) : null;
  let forUs = limit;
  // What this app holds is not taken from the counters' figure for it: memory a
  // chunk gave back may stay with the window's GPU process a while (or in its
  // allocator's pool), and counting that would lower the budget, give back
  // another chunk, and so on. Its targets and compositing are what the headroom is for.
  const besides = held.gpuOther;
  if (others !== null) {
    forUs = Math.min(limit, card - others);
  } else if (osBudget !== null && host.vramBudgetNet) {
    forUs = Math.min(card, osBudget + held.gpuRows + held.gpuOther);
  }
  const rows = Math.max(0, forUs - headroom - besides);
  return {
    card,
    osBudget,
    others,
    own,
    headroom,
    forUs,
    rows,
    ceiling: Math.max(rows, limit - headroom - held.gpuOther),
    live: osBudget !== null || others !== null,
  };
}

/** How the RAM budget was made from a reading of the machine, for the Memory panel. */
export interface RamReading {
  total: number;
  free: number;
  margin: number;
  /** This viewer's rows, counted as free again. */
  held: number;
}

/**
 * Rows the page keeps of a load the core builds, from what is free: the core
 * needs about 40 bytes a row at its peak. A page that takes every row shares the
 * core's columns (free); past `cap` or the tab's wall it keeps a copy of every
 * k-th row, about 30 bytes a row of free memory. At most `cap`, at least 10 million.
 */
export const CORE_BYTES_PER_ROW = 40;
export const PAGE_BYTES_PER_ROW = 30;
const MIN_PAGE_ROWS = 10_000_000;

/**
 * The most rows the page keeps of a load the core built (`data/native/build.ts`): a column of 4 bytes a row
 * in one array under 2 GiB, the most one array (and one WebView2 shared buffer) holds. Not a memory figure
 * (it was 200 million until FB12-D1, the app bound by its hardware only): what the page keeps is set by the
 * tab's arrays and free memory (`nativePageRowsFor`). Past it the page's copy is every k-th row - for
 * tracks, replay, picking and the analyses - while the core and the GPU chunks hold every row.
 */
export const NATIVE_PAGE_ROWS = Math.floor((2 ** 31 - 1) / 4);

/** Rows the core's sort takes: its row ids are 32-bit (`native/crates/core/src/sort.rs`). */
export const CORE_SORTABLE_ROWS = 2 ** 32 - 1;

/**
 * `tabBytes` bounds the page's copy by what one tab can hold (`MAX_TAB_ARRAY_BYTES`,
 * or the user's lower RAM budget), at `pagePerRow` bytes a row: the page's copy
 * is the one part of a core-built load that lives in the tab.
 */
export function nativePageRowsFor(
  host: HostMemory | null,
  expectedRows: number,
  cap: number,
  held: Held = currentHeld(),
  pagePerRow = PAGE_BYTES_PER_ROW,
  tabBytes = MAX_TAB_ARRAY_BYTES,
  corePerRow = CORE_BYTES_PER_ROW,
): number {
  const perRow = Math.max(PAGE_BYTES_PER_ROW, pagePerRow);
  const inTab = Math.max(MIN_PAGE_ROWS, Math.floor(tabBytes / perRow));
  if (!host || host.freeBytes === null) return Math.min(cap, inTab);
  // Every row in the page is the core's own memory, shared, not a copy: it costs nothing beside the core's rows, so
  // free memory never thins it. Thinned, the core keeps columns of its own and the page a copy of every k-th row on
  // top - more RAM, not less (capacity benchmark 2026-12-14: 300M rows took 45 B a row thinned, 28 shared).
  if (expectedRows <= Math.min(cap, inTab)) return Math.min(cap, inTab);
  const spare = host.freeBytes + held.ram - ramMargin(host.totalBytes) - Math.max(CORE_BYTES_PER_ROW, corePerRow) * Math.max(0, expectedRows);
  return Math.max(MIN_PAGE_ROWS, Math.min(cap, inTab, Math.floor(spare / perRow)));
}

/**
 * The page's row ceiling for a load the core builds: what free memory leaves
 * beside the core's rows, at this mapping's bytes a row, and within `tabBytes`
 * (the RAM budget, which is the tab's wall at most).
 */
export function corePageRows(
  m: ColumnMapping,
  rows: number,
  fileCount: number,
  tabBytes: number,
  host: HostMemory | null = knownHostMemory(),
  held: Held = currentHeld(),
): number {
  const steady = bytesPerRow(m, fileCount).steady;
  return nativePageRowsFor(host, rows, NATIVE_PAGE_ROWS, held, coreColumnsPerRow(m, fileCount), Math.min(tabBytes, MAX_TAB_ARRAY_BYTES), corePeakPerRow(steady));
}

/** Bytes a row of the columns the core maps into the page: as the page's own, but text columns are 16-bit ids. */
export function coreColumnsPerRow(m: ColumnMapping, fileCount = 1): number {
  const text = m.extra.filter((c) => m.extraNumeric[c] === false).length;
  return bytesPerRow(m, fileCount).steady - text * (B_ATTR - 2);
}

/** The core's bytes a row at its peak, from the page's steady bytes a row (`CORE_PEAK_FACTOR`). */
function corePeakPerRow(steadyPerRow: number): number {
  return Math.max(CORE_BYTES_PER_ROW, steadyPerRow * CORE_PEAK_FACTOR);
}

/**
 * How far past an *inferred* GPU ceiling the slider may go.
 *
 * Only when the host could not measure the card. The inference has no upper
 * relationship to reality — the largest texture a context admits to is the same
 * number on a 2GB part and a 24GB one — so a hard stop at it is a stop at
 * nothing. Eight times the 2GB fallback reaches 16GB, which is an ordinary
 * desktop card today.
 */
const INFERRED_VRAM_HEADROOM = 8;

/**
 * How far past the detected ceiling the user may go when that ceiling is the
 * browser clamp rather than a measurement.
 *
 * Four times 4.8GB reaches 19.2GB, which covers a 32GiB machine at the same 60%
 * share. Not derived from anything measurable, because there is nothing to derive
 * it from — it is a bound on how far a single slider drag can overcommit, chosen
 * so that a plausible workstation is reachable and a 256GB request is not.
 */
const CAPPED_HEADROOM = 4;

/**
 * The most typed-array memory one tab can hold, whatever the machine has.
 *
 * Not a share of anything — a wall. Chrome allocates `ArrayBuffer` backing stores
 * inside V8's sandbox, which is a fixed reservation per renderer, so the limit is
 * a property of the browser and identical on a 16GB laptop and a 256GB
 * workstation. Measured with `probe-alloc-ceiling.mjs`: a page reached 15.75GB in
 * 128MB blocks and then failed with `RangeError: Array buffer allocation failed`.
 *
 * 12GB rather than 15.75, because that measurement was taken in an otherwise
 * idle tab. A load has to fit the dataset *and* the renderer's own buffers, the
 * decoder's working set and the GPU staging copies inside the same wall, and a
 * budget that leaves no room for them is a budget that cannot be spent.
 *
 * This is why free system memory alone was not enough to make the budget honest:
 * the host reported 24GB free and 80% of it came to 19GB, which is above anything
 * a tab can allocate at all.
 */
export const MAX_TAB_ARRAY_BYTES = 12 * 1024 ** 3;

/** Smallest budget worth offering; below this nothing useful loads. */
export const MIN_RAM_BUDGET = 256 * 1024 ** 2;
export const MIN_GPU_BUDGET = 128 * 1024 ** 2;

/**
 * Work out how much we can safely use.
 *
 * There are two very different situations here and the difference is worth being
 * blunt about, because the numbers look equally authoritative either way.
 *
 * **With a `host` reading** — the normal case in development, from the dev
 * server's own `os.totalmem()`/`os.freemem()` — the figures are exact. A share of
 * installed keeps the budget proportionate to the hardware, and a larger share of
 * *free* keeps it from claiming memory already spoken for; the smaller wins.
 *
 * **Without one** — any static deployment — nothing in the browser will say. No
 * API reports free memory, none reports VRAM, and `navigator.deviceMemory` is
 * clamped to 8GiB by Chrome and Edge, so the best available signals are that
 * clamped figure, this tab's own JS heap ceiling, and the core count. The result
 * is deliberately conservative and is flagged as such through `ramCapped`, so the
 * panel can offer a way past a ceiling that is not really this machine's.
 *
 * A share rather than all of it in both cases, because the browser, the Parquet
 * decoder and the rest of the page need room too, and a budget that is right on
 * average but wrong on a machine with a browser full of other tabs costs the user
 * their whole load.
 */
/**
 * What the renderer can tell us about the GPU.
 *
 * Passed in rather than probed here, because probing means creating a second GL
 * context, and on a low-end machine that can evict the one the app is drawing
 * with — a diagnostic that breaks the thing it is diagnosing.
 */
export interface GpuHint {
  gpuName?: string | null;
  maxTextureSize?: number;
  maxBufferBytes?: number | null;
}

export function detectBudgets(hint?: GpuHint | null, host?: HostMemory | null): Budgets {
  const nav = navigator as Navigator & {
    deviceMemory?: number;
    hardwareConcurrency?: number;
  };
  const perf = performance as Performance & {
    memory?: { jsHeapSizeLimit?: number; usedJSHeapSize?: number };
  };

  // ---- RAM
  const notes: string[] = [];
  let ramMax = FALLBACK_RAM_MAX;
  let detected = false;
  let ramCapped = false;
  /** Hardware bound from the host, when it reported one. See `ramCeiling`. */
  let hostCeiling = 0;

  /**
   * The host's own reading, when the page was served by something that can take
   * one. Preferred over everything below, because it is the only figure here that
   * is a measurement of this machine rather than an inference about it.
   *
   * Both numbers are used, and the smaller wins. A share of *total* keeps the
   * budget proportionate to the hardware; a larger share of *free* keeps it from
   * claiming memory that is currently spoken for — on a machine with 64GB
   * installed and 3GB free, 60% of total is a promise the OS cannot keep, and
   * finding that out means an out-of-memory crash partway through a long load.
   */
  const held = currentHeld();
  let ramReading: RamReading | null = null;
  if (host && host.totalBytes > 0) {
    const margin = ramMargin(host.totalBytes);
    if (host.freeBytes !== null) {
      // Free above installed is not a reading: no more than installed, then.
      const free = Math.min(host.freeBytes, host.totalBytes);
      // What is free now, this viewer's own rows counted as free again, less the margin.
      ramMax = Math.max(0, Math.min(host.totalBytes, free + held.ram) - margin);
      // The slider may go to all but the margin of what is installed: free memory
      // decides the *default* because it is what is safe this second; closing an
      // editor changes it, and no measurement of a moment should stand in the way.
      hostCeiling = Math.max(ramMax, host.totalBytes - margin);
      ramReading = { total: host.totalBytes, free, margin, held: held.ram };
      notes.push(t('data.memory.ram.live', { total: formatBytes(host.totalBytes), free: formatBytes(free), margin: formatBytes(margin) }));
    } else {
      ramMax = host.totalBytes * RAM_SHARE;
      hostCeiling = ramMax;
      notes.push(t('data.memory.ram.hostTotal', { total: formatBytes(host.totalBytes), percent: int(RAM_SHARE * 100) }));
    }
    detected = true;
  } else if (typeof nav.deviceMemory === 'number' && nav.deviceMemory > 0) {
    // Reported in GiB, rounded down to a power of two and capped at 8. Spend at
    // most 60% on row data.
    ramMax = nav.deviceMemory * 1024 ** 3 * RAM_SHARE;
    detected = true;
    // At the cap the figure has stopped being a measurement, and the ceiling
    // derived from it stops being one too. Recorded so the panel can offer a way
    // past it instead of presenting 4.8GB as this machine's limit.
    ramCapped = nav.deviceMemory === DEVICE_MEMORY_CAP_GIB;
    notes.push(
      t(ramCapped ? 'data.memory.ram.deviceCapped' : 'data.memory.ram.device', {
        // A power of two: 0.25, 0.5, 1, 2 ... 8.
        gib: num(nav.deviceMemory, nav.deviceMemory >= 1 ? 0 : nav.deviceMemory >= 0.5 ? 1 : 2),
        percent: int(RAM_SHARE * 100),
      }),
    );
  }

  /**
   * The tab's own heap ceiling, as a cap on the figure above.
   *
   * Only when there is no host reading. Typed-array backing stores are allocated
   * outside the V8 heap and are not counted against `jsHeapSizeLimit`, so this
   * number says very little about how much row data a tab can hold — the `* 4`
   * below is a fudge factor standing in for the thing we cannot see. Where the
   * host has told us the real memory, that guess is not a safety net, it is a
   * worse measurement overruling a better one: Chrome's ~4GB heap limit would
   * clamp a 64GB machine to about 17GB for no reason connected to its hardware.
   */
  const heapLimit = host ? undefined : perf.memory?.jsHeapSizeLimit;
  if (typeof heapLimit === 'number' && heapLimit > 0) {
    const used = perf.memory?.usedJSHeapSize ?? 0;
    const headroom = Math.max(0, heapLimit - used);
    // Typed-array data is external to the heap, so this wall is softer than it
    // looks; allow a multiple of it rather than treating it as the whole budget.
    const fromHeap = headroom * 4;
    if (!detected || fromHeap < ramMax) {
      notes.push(t('data.memory.ram.heap', { limit: formatBytes(heapLimit), free: formatBytes(headroom) }));
      if (!detected) ramMax = fromHeap;
      else ramMax = Math.min(ramMax, fromHeap);
      detected = true;
      // The heap wall is a real property of this tab, so once it is the binding
      // constraint the ceiling is a measurement again and the override no longer
      // applies — raising the budget past it would not help.
      ramCapped = false;
    }
  }
  if (!detected) notes.push(t('data.memory.ram.nothing'));
  ramMax = Math.max(MIN_RAM_BUDGET, ramMax);
  let ramCeiling = Math.max(
    ramMax,
    // A browser clamp is not a measurement, so allow headroom over it...
    ramCapped ? ramMax * CAPPED_HEADROOM : 0,
    // ...and neither is a free-memory snapshot, so allow up to the hardware share.
    hostCeiling,
  );
  /**
   * And then the tab's own wall, over everything above.
   *
   * The machine's memory sets what it would be *sensible* to spend; this sets what
   * the tab can spend at all. Applied last and to both figures, because a default
   * above it is a promise the allocator refuses and a ceiling above it is a slider
   * position that cannot work — the budget said 19GB while a page tops out near
   * 15.75GB of typed arrays, so the numbers on screen had left the realm of the
   * possible before anyone pressed Load.
   */
  // The machine's figure, before the tab's wall: what the native core may hold.
  const ramCore = host && host.totalBytes > 0 ? Math.max(MIN_RAM_BUDGET, ramMax) : null;
  if (ramMax > MAX_TAB_ARRAY_BYTES) {
    notes.push(t('data.memory.ram.tabCap', { max: formatBytes(MAX_TAB_ARRAY_BYTES) }));
  }
  ramMax = Math.max(MIN_RAM_BUDGET, Math.min(ramMax, MAX_TAB_ARRAY_BYTES));
  ramCeiling = Math.max(ramMax, Math.min(ramCeiling, MAX_TAB_ARRAY_BYTES));

  // ---- GPU
  // No API reports VRAM. The largest texture a context will admit to correlates
  // loosely with card class — enough to tell an integrated part from a discrete
  // one, not enough to size a budget precisely — so it only shifts the default
  // between conservative values.
  const gpuName = hint?.gpuName ?? null;
  const maxTex = hint?.maxTextureSize ?? 0;
  let gpuMax = FALLBACK_GPU_BUDGET;
  let gpuSource = t('data.memory.gpu.default');
  if (maxTex >= 16384) {
    gpuMax = 4 * 1024 ** 3;
    gpuSource = t('data.memory.gpu.discrete', { px: int(maxTex) });
  } else if (maxTex > 0) {
    gpuMax = 1 * 1024 ** 3;
    gpuSource = t('data.memory.gpu.modest', { px: int(maxTex) });
  }
  // A discrete card with a raised buffer limit is the one case where something
  // closer to a real capacity signal exists, since drivers scale it with VRAM.
  const maxBuf = hint?.maxBufferBytes ?? null;
  if (maxBuf && maxBuf > 0) {
    // Row data is spread over many buffers, so the single-buffer limit is a floor
    // on total capacity rather than a ceiling; 8 of them is a cautious read.
    const fromBuf = maxBuf * 8;
    if (fromBuf > gpuMax) {
      gpuMax = fromBuf;
      gpuSource = t('data.memory.gpu.buffer', { buffer: formatBytes(maxBuf), total: formatBytes(fromBuf) });
    }
  }
  /**
   * The host's reading of the card, which replaces every inference above.
   *
   * All of that is guesswork standing in for a number nobody exposes to a page;
   * where the serving process could read it properly, the guess is not a safety
   * net but a worse measurement overruling a better one. It had a real cost: a
   * 2GB inferred ceiling refused a 2.32GB load on a 16GB card.
   */
  let gpuCeiling = 0;
  const reading = host ? gpuReading(host, held) : null;
  if (reading && host) {
    gpuMax = reading.rows;
    gpuCeiling = reading.ceiling;
    const values = {
      vram: formatBytes(reading.card),
      source: host.vramSource ?? t('data.memory.gpu.host'),
      headroom: formatBytes(reading.headroom),
      rows: formatBytes(reading.rows),
    };
    gpuSource =
      reading.others !== null
        ? t('data.memory.gpu.live', { ...values, others: formatBytes(reading.others) })
        : reading.osBudget !== null
          ? t('data.memory.gpu.liveBudget', { ...values, budget: formatBytes(reading.osBudget) })
          : t('data.memory.gpu.total', values);
  }
  gpuMax = Math.max(MIN_GPU_BUDGET, gpuMax);
  // With no measurement, the ceiling has to be well above the inference, because
  // the inference is not a fact about the card: the texture-size heuristic
  // separates integrated from discrete and stops there, so 2GB and 24GB read
  // alike. Eight times the 2GB default reaches 16GB, which is an ordinary card.
  gpuCeiling = Math.max(gpuCeiling, reading ? gpuMax : gpuMax * INFERRED_VRAM_HEADROOM);

  // ---- CPU
  const cores = typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : 0;
  const cpuMax = Math.max(1, cores || 4);
  // Leave a couple of cores for the compositor and the render loop; an ingest
  // that saturates every core makes the page stop repainting, which reads as a
  // hang even though it is progressing.
  const cpu = Math.max(1, Math.min(cpuMax, MAX_PARSER_THREADS, cpuMax > 4 ? cpuMax - 2 : cpuMax - 1 || 1));
  const cpuSource = cores
    ? t('data.memory.cpu.cores', { count: cores })
    : t('data.memory.cpu.unknown', { assumed: int(4) });

  return {
    // The *detected* figure is still the default. The override raises what is
    // reachable, not what is assumed.
    ram: ramMax,
    gpu: gpuMax,
    ramMax,
    gpuMax,
    ramCapped,
    ramCeiling,
    ramTotalBytes: host?.totalBytes ?? null,
    ramFreeBytes: host?.freeBytes ?? null,
    gpuCeiling,
    ramCore,
    vramBytes: host?.vramBytes ?? null,
    gpuLive: reading?.live ? Math.max(MIN_GPU_BUDGET, reading.rows) : null,
    gpuReading: reading,
    ramReading,
    cpu,
    cpuMax,
    ramSource: notes.join('; '),
    gpuSource,
    cpuSource,
    gpuName,
  };
}

/** Clamp a user-chosen budget into the detected range. */
export function clampBudgets(b: Budgets): Budgets {
  return {
    ...b,
    // Against the ceiling, not the detected maximum, so a deliberate override
    // survives a re-clamp instead of springing back to 4.8GB. `ramCeiling` equals
    // `ramMax` whenever the detection was real, so this is the same clamp as
    // before on every machine where the old behaviour was right.
    ram: Math.max(MIN_RAM_BUDGET, Math.min(b.ramCeiling ?? b.ramMax, b.ram)),
    // Same reasoning as for RAM: with no VRAM API in the browser, `gpuMax` is
    // often an inference rather than a measurement, and the ceiling is where a
    // deliberate override is allowed to sit.
    gpu: Math.max(MIN_GPU_BUDGET, Math.min(b.gpuCeiling ?? b.gpuMax, b.gpu)),
    cpu: Math.max(1, Math.min(b.cpuMax, MAX_PARSER_THREADS, Math.round(b.cpu))),
  };
}

export type Verdict = 'fits' | 'tight' | 'too-big';

export interface FitCheck {
  verdict: Verdict;
  /** Rows that would fit within both budgets. */
  maxRows: number;
  /** Take every Nth row to fit. 1 means no decimation needed. */
  suggestedStride: number;
  /**
   * What the binding constraint is.
   *
   * `'sort'` is not a budget but a hard algorithmic ceiling: the renderer needs
   * rows ascending in time, and above `MAX_SORTABLE_ROWS` that permutation is not
   * something to attempt in a tab. It belongs here because it used to be enforced
   * only inside the sort — so a selection over the limit was read in full, ten
   * gigabytes and minutes of work, and refused at the very last step.
   */
  limitedBy: 'ram' | 'gpu' | 'sort' | null;
  messages: string[];
}

/**
 * Decide whether a load should proceed.
 *
 * Returns a stride rather than just refusing, because a decimated view of a
 * dataset that doesn't fit is far more useful than no view: heat is an
 * average, so every Nth row gives the same picture with more noise — exactly
 * the tradeoff the renderer already makes per frame.
 */
/**
 * Why the budget is what it is, when it is not a fact about the hardware.
 *
 * Appended to the fit messages rather than left to the resource panel, because
 * this is the moment it matters: "close to the budget" invites the reading "this
 * machine is nearly full", and in both cases below that reading is wrong — the
 * number is either a browser privacy clamp or a snapshot of a busy moment.
 * Someone told only the first half will reach for a stride they do not need.
 *
 * Empty when the budget genuinely is the hardware share, so the common case gains
 * no noise.
 */
function budgetNote(b: Budgets, limitedBy: 'ram' | 'gpu' | 'sort'): string {
  // The sort ceiling is not a budget and has its own explanation at the call
  // site; saying anything about memory here would be the same mistake this
  // function exists to avoid.
  if (limitedBy === 'sort') return '';
  if (limitedBy === 'gpu') {
    // The GPU note, and only when the GPU is what refused the load. Explaining
    // the RAM budget while the GPU is the blocker is worse than saying nothing:
    // it invites closing programs to free memory that was never short. That is
    // exactly what happened — a 2GB GPU ceiling refused a load and the message
    // underneath it talked about 63GB of RAM.
    // Measured: no guess to correct. Only other programs' share is worth saying.
    if (b.vramBytes) {
      const others = b.gpuReading?.others ?? 0;
      return others >= VRAM_HEADROOM_MIN ? t('data.memory.note.gpuBusy', { others: formatBytes(others) }) : '';
    }
    return t('data.memory.note.gpu', { source: b.gpuSource, max: formatBytes(b.gpuMax) });
  }
  if (b.ramCapped) {
    return t('data.memory.note.capped');
  }
  if (b.ramCeiling > b.ramMax * 1.001) {
    return b.ramTotalBytes !== null && b.ramFreeBytes !== null
      ? t('data.memory.note.busyHeld', {
          total: formatBytes(b.ramTotalBytes),
          used: formatBytes(b.ramTotalBytes - b.ramFreeBytes),
          ceiling: formatBytes(b.ramCeiling),
        })
      : t('data.memory.note.busy', { ceiling: formatBytes(b.ramCeiling) });
  }
  return '';
}

/** Two sentences, the second when there is one. */
function andNote(sentence: string, note: string): string {
  return note ? `${sentence} ${note}` : sentence;
}

/** "Loading every 6th row fits (~1,234 rows) ...", the ordinal the language's own. */
function strideMessage(stride: number, rows: number): string {
  return t('data.memory.fit.stride', {
    stride: int(stride),
    ord: new Intl.PluralRules(lang(), { type: 'ordinal' }).select(stride),
    rows: Math.floor(rows / stride),
  });
}

/**
 * A load the native core builds (`NativeDataSource`): its rows live in the
 * core's process, not in the tab, and the page keeps a copy of at most
 * `pageRows` of them (`nativePageRowsFor`, already bounded by the tab).
 */
export interface CoreFit {
  pageRows: number;
}

/** What a core-built load holds: the core's rows in system memory, the page's copy in the tab. */
export interface CoreFootprint {
  coreBytes: number;
  pageBytes: number;
  pageRows: number;
  /** System memory the load may take in all, the page's copy included. */
  budget: number;
}

/**
 * The core's bytes a row at its peak: its columns, the time sort's keys and
 * permutation, the packed chunk being handed out; 1.5x the page's steady
 * columns, at least `CORE_BYTES_PER_ROW`. Measured in the app (2026-11-28,
 * 200M rows at 24 bytes a row): the app's and its WebView2's private bytes
 * rose 7.85 GB at the peak, 39 bytes a row with the page's copy, which the core
 * shares with the window. The model says 14 GB, as it counts that copy again:
 * high, which costs rows a stride would not have needed; low would cost the app.
 */
const CORE_PEAK_FACTOR = 1.5;

export function coreFootprint(fp: Footprint, budgets: Budgets, core: CoreFit): CoreFootprint {
  const pageRows = Math.max(0, Math.min(fp.rows, core.pageRows));
  const coreBytes = fp.rows * corePeakPerRow(fp.wholePerRow);
  // A page that takes every row shares the core's columns (no copy): nothing beside the core's bytes.
  const pageBytes = pageRows >= fp.rows ? 0 : pageRows * Math.max(PAGE_BYTES_PER_ROW, fp.steadyPerRow);
  // A user's RAM budget below what was detected is a choice, and it stands; else the machine's.
  const chosenLower = budgets.ram < budgets.ramMax * 0.999;
  const budget = budgets.ramCore && !chosenLower ? Math.max(budgets.ram, budgets.ramCore) : budgets.ram;
  return { coreBytes, pageBytes, pageRows, budget };
}

export function checkFit(fp: Footprint, budgets: Budgets, core?: CoreFit | null): FitCheck {
  // A core-built load, with a reading of the machine: judged against the machine.
  if (core && budgets.ramCore) return checkCoreFit(fp, budgets, core);
  const messages: string[] = [];
  const ramRows = Math.floor(budgets.ram / Math.max(1, fp.peakPerRow));
  // The figure the renderer will be handed, decided the same way, so a load this
  // approves is a load that ends up resident.
  const gpuBudget = effectiveGpuBudget(budgets.gpu, budgets.gpuCeiling ?? budgets.gpuMax, budgets.gpuLive);
  const gpuRows = Math.floor(gpuBudget / Math.max(1, fp.gpuPerRow));
  // The sort's ceiling counts as a third constraint, and it is a hard one: past
  // it the load cannot succeed at any budget, so it has to bound `maxRows` and be
  // allowed to name itself as the reason.
  const sortRows = fp.sorts ? MAX_SORTABLE_ROWS : Number.POSITIVE_INFINITY;
  const maxRows = Math.max(1, Math.min(ramRows, gpuRows, sortRows));
  const limitedBy: 'ram' | 'gpu' | 'sort' =
    sortRows <= ramRows && sortRows <= gpuRows
      ? 'sort'
      : ramRows < gpuRows
        ? 'ram'
        : 'gpu';

  const ramUse = fp.peakBytes / budgets.ram;
  const gpuUse = fp.gpuBytes / gpuBudget;
  // Expressed as a fraction like the other two, so one comparison decides the
  // verdict. Over 1 means over the ceiling.
  const sortUse = fp.sorts ? fp.rows / MAX_SORTABLE_ROWS : 0;
  const worst = Math.max(ramUse, gpuUse, sortUse);

  let verdict: Verdict;
  if (worst <= 0.7) verdict = 'fits';
  else if (worst <= 1) verdict = 'tight';
  else verdict = 'too-big';

  const stride = verdict === 'too-big' ? Math.ceil(fp.rows / maxRows) : 1;

  if (verdict === 'too-big' && limitedBy === 'sort') {
    messages.push(
      t('data.memory.fit.pastSort', {
        rows: fp.rows,
        max: int(MAX_SORTABLE_ROWS),
        needs: formatBytes(fp.peakBytes),
        budget: formatBytes(budgets.ram),
      }),
    );
    messages.push(strideMessage(stride, fp.rows));
    messages.push(t('data.memory.fit.unmapTime'));
  } else if (verdict === 'too-big') {
    messages.push(
      t('data.memory.fit.tooBig', {
        peak: formatBytes(fp.peakBytes),
        gpu: formatBytes(fp.gpuBytes),
        rows: fp.rows,
        limit: limitedBy,
        budget: formatBytes(limitedBy === 'ram' ? budgets.ram : gpuBudget),
      }),
    );
    messages.push(strideMessage(stride, fp.rows));
    messages.push(andNote(t('data.memory.fit.alternatives'), budgetNote(budgets, limitedBy)));
  } else if (verdict === 'tight' && limitedBy === 'sort') {
    messages.push(t('data.memory.fit.nearSort', { rows: fp.rows, max: int(MAX_SORTABLE_ROWS) }));
  } else if (verdict === 'tight') {
    messages.push(
      andNote(
        t('data.memory.fit.tight', { peak: formatBytes(fp.peakBytes), budget: formatBytes(budgets.ram) }),
        budgetNote(budgets, limitedBy),
      ),
    );
  }

  return { verdict, maxRows, suggestedStride: stride, limitedBy: verdict === 'too-big' ? limitedBy : null, messages };
}

/**
 * `checkFit` for a load the native core builds. The tab's wall bounds only the
 * page's copy, and that copy is already sized to fit it (`CoreFit.pageRows`), so
 * what decides a stride is the machine: system memory for the core's rows and
 * the page's copy together, and the GPU budget for the chunks (past which the
 * renderer drops chunks rather than fail). The core's sort has its own ceiling.
 */
function checkCoreFit(fp: Footprint, budgets: Budgets, core: CoreFit): FitCheck {
  const messages: string[] = [];
  const c = coreFootprint(fp, budgets, core);
  const peak = c.coreBytes + c.pageBytes;
  const corePerRow = fp.rows > 0 ? c.coreBytes / fp.rows : CORE_BYTES_PER_ROW;
  // Past the page's ceiling a row more costs the core alone.
  const ramRows =
    c.budget >= peak
      ? Math.floor(fp.rows + (c.budget - peak) / Math.max(1, corePerRow))
      : Math.floor(Math.max(0, c.budget - c.pageBytes) / Math.max(1, corePerRow));
  const gpuBudget = effectiveGpuBudget(budgets.gpu, budgets.gpuCeiling ?? budgets.gpuMax, budgets.gpuLive);
  const gpuRows = Math.floor(gpuBudget / Math.max(1, fp.gpuPerRow));
  const sortRows = fp.sorts ? CORE_SORTABLE_ROWS : Number.POSITIVE_INFINITY;
  const maxRows = Math.max(1, Math.min(ramRows, gpuRows, sortRows));
  const limitedBy: 'ram' | 'gpu' | 'sort' = sortRows <= ramRows && sortRows <= gpuRows ? 'sort' : ramRows < gpuRows ? 'ram' : 'gpu';
  const worst = Math.max(peak / c.budget, fp.gpuBytes / gpuBudget, fp.sorts ? fp.rows / CORE_SORTABLE_ROWS : 0);
  const verdict: Verdict = worst <= 0.7 ? 'fits' : worst <= 1 ? 'tight' : 'too-big';
  const stride = verdict === 'too-big' ? Math.ceil(fp.rows / maxRows) : 1;
  // Free memory now against what is installed: closing programs is what raises it.
  const total = budgets.ramTotalBytes;
  const free = budgets.ramFreeBytes;
  const ceiling = total !== null ? total - ramMargin(total) : 0;
  const ramNote = limitedBy === 'ram' && total !== null && free !== null && ceiling > c.budget * 1.001 ? t('data.memory.note.busyHeld', { total: formatBytes(total), used: formatBytes(total - free), ceiling: formatBytes(ceiling) }) : '';
  const note = limitedBy === 'gpu' ? budgetNote(budgets, 'gpu') : ramNote;
  if (verdict === 'too-big') {
    messages.push(
      t('data.memory.fit.tooBig', {
        peak: formatBytes(peak),
        gpu: formatBytes(fp.gpuBytes),
        rows: fp.rows,
        limit: limitedBy === 'gpu' ? 'gpu' : 'ram',
        budget: formatBytes(limitedBy === 'gpu' ? gpuBudget : c.budget),
      }),
    );
    messages.push(strideMessage(stride, fp.rows));
    messages.push(andNote(t('data.memory.fit.alternatives'), note));
  } else if (verdict === 'tight') {
    messages.push(andNote(t('data.memory.fit.tight', { peak: formatBytes(peak), budget: formatBytes(c.budget) }), note));
  }
  return { verdict, maxRows, suggestedStride: stride, limitedBy: verdict === 'too-big' ? limitedBy : null, messages };
}

export function formatBytes(n: number): string {
  if (n >= 1024 ** 3) return t('data.memory.bytes.gb', { n: num(n / 1024 ** 3, 2) });
  if (n >= 1024 ** 2) return t('data.memory.bytes.mb', { n: num(n / 1024 ** 2, 0) });
  if (n >= 1024) return t('data.memory.bytes.kb', { n: num(n / 1024, 0) });
  return t('data.memory.bytes.b', { n: int(n) });
}

/**
 * Projected wall-clock load time.
 *
 * By cells, not rows: what a parse costs is a column's decode per row, so a
 * table of a hundred kept columns takes twenty times one of five. Measured on
 * real Parquet exports at about 7M cells a second a thread (1.2M rows/s of a
 * six-column export; 66k rows/s of a converted War Thunder match keeping 110).
 * Counting rows alone promised 11 s for 45 such matches that took well over a
 * minute. Several files parse at once, but memory, not the thread count, sets
 * how many (`parseHeadroom`), and a few is what a large load gets.
 *
 * Reported so a very large selection can be recognised as a multi-minute job
 * before it is started rather than after.
 */
export function estimateLoadSeconds(rows: number, columns = 6, parallel = 1): number {
  const cells = rows * Math.max(1, columns);
  return cells / CELLS_PER_SECOND / Math.max(1, Math.min(parallel, PARALLEL_GAIN));
}

/** Cells a parser thread decodes a second (see `estimateLoadSeconds`). */
const CELLS_PER_SECOND = 7_200_000;

/** The most several parser threads have been seen to speed a large load up by. */
const PARALLEL_GAIN = 3;

export function formatDuration(seconds: number): string {
  if (seconds < 1) return t('data.memory.duration.underSecond');
  if (seconds < 90) return t('data.memory.duration.seconds', { s: int(seconds) });
  const m = Math.floor(Math.round(seconds) / 60);
  const s = Math.round(seconds) % 60;
  return m < 60
    ? t('data.memory.duration.minutes', { m: int(m), s: int(s) })
    : t('data.memory.duration.hours', { h: int(Math.floor(m / 60)), m: int(m % 60) });
}

import type { BlockAttr, SourceBlock } from './builder';
import { CsvScanner, splitCsvLine, type FieldSink } from './csv';
import { plainCsv } from './csvPlain';
import { Dictionary, GrowableF32, GrowableF64, GrowableU32 } from './growable';
import { msg, MsgError, say, type Msg } from './msg';
import type { ColumnMapping, TimeUnit } from '../state/types';
import { activeClauses, compileClause, emptySourceBlock, type RowFilterClause, type ValueTest } from './rowFilter';
import type { CoreCsvFn, CsvRoles } from './native/blocks';

export interface IngestProgress {
  /** What is being done, in English: `msg` is what the main thread says. */
  label: string;
  msg: Msg;
  /** 0..1 where known. */
  fraction: number | null;
  rows: number;
}

export type ProgressFn = (p: IngestProgress) => void;

/** Progress with its message, and the English of it. */
export function progress(m: Msg, fraction: number | null, rows: number): IngestProgress {
  return { label: say(m), msg: m, fraction, rows };
}

/** Seconds per unit, for the units that are a plain scalar. */
const TIME_SCALE: Partial<Record<TimeUnit, number>> = {
  seconds: 1,
  milliseconds: 1e-3,
  microseconds: 1e-6,
  nanoseconds: 1e-9,
  unix_seconds: 1,
  unix_milliseconds: 1e-3,
};

export function isAbsoluteUnit(unit: TimeUnit): boolean {
  return unit === 'unix_seconds' || unit === 'unix_milliseconds' || unit === 'iso8601';
}

/**
 * Two position axes is the floor, not three.
 *
 * With two, the data is drawn as a plane inside the 3D scene, which is exactly
 * what a top-down map heatmap wants — height is often absent or meaningless. The
 * unmapped axis becomes a constant zero.
 */
export function assertAxes(mapping: ColumnMapping): void {
  const mapped = [mapping.x, mapping.y, mapping.z].filter(Boolean).length;
  if (mapped < 2) {
    throw new MsgError(msg('data.ingest.twoAxes'));
  }
}

interface Slots {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  dirX: number;
  dirY: number;
  dirZ: number;
  time: number;
  person: number;
  team: number;
  session: number;
  extra: number[];
}

/**
 * What `ingestCsv` reads a file by: which file column feeds which slot, the
 * filter's tests on slots, the stride. Handed to a scanner elsewhere (the native
 * app's core, `data/native`) instead of scanning here.
 */
export interface CsvScanPlan {
  delimiter: number;
  /** Per number slot, its column in the file. */
  numberColumns: number[];
  /** The number slot read at double width (the time), or -1. */
  wideSlot: number;
  /** Per text slot, its column in the file. */
  textColumns: number[];
  /** Number slots of x, y and z, -1 when unmapped. */
  axisSlots: [number, number, number];
  numberTests: Array<{ slot: number; clause: RowFilterClause }>;
  textTests: Array<{ slot: number; clause: RowFilterClause }>;
  stride: number;
}

/** What a scan by a plan collected, slot for slot. */
export interface CsvScanResult {
  rows: number;
  rejected: number;
  filtered: NonNullable<SourceBlock['filtered']> | null;
  /** Per number slot (the wide slot as float64). */
  numbers: Array<Float32Array | Float64Array>;
  /** Per text slot: its labels in order of first appearance, and its ids. */
  texts: Array<{ labels: string[]; ids: Uint32Array }>;
}

/**
 * The columns of this very file: `columns` are the first file's. Found by name, so files with their columns in another
 * order are read right. One without a mapped position column is no table of the load (a text picked with it) and is
 * refused, as a Parquet file is. Files without a header row are read by place, as long as they have numbers there.
 */
async function ownColumns(file: File, mapping: ColumnMapping, columns: string[]): Promise<string[]> {
  const axes = [['x', mapping.x], ['y', mapping.y], ['z', mapping.z]].flatMap(([role, column]) => (column ? [{ role: role!, column }] : []));
  let line: string | undefined;
  for (const most of [1 << 16, 1 << 22]) {
    const lines = (await file.slice(0, most).text()).split(/\r?\n|\r/);
    line = lines.find((l) => l.trim());
    if (line !== undefined && (lines.length > 1 || file.size <= most)) break;
  }
  const known = new Map(columns.map((c) => [c.toLowerCase(), c]));
  const own = splitCsvLine(line ?? '', mapping.delimiter || ',').map((c, i) => (columns.includes(c) ? c : (known.get(c.toLowerCase()) ?? (c || `column_${i}`))));
  if (own.length === columns.length && own.every((c, i) => c === columns[i])) return columns;
  const number = (s: string | undefined) => !!s && Number.isFinite(Number(s));
  const bare = axes.every((a) => number(a.column));
  const lacks = axes.find((a) => (bare ? !number(own[columns.indexOf(a.column)]) : !own.includes(a.column)));
  if (lacks) throw new MsgError(msg('data.ingestParquet.noColumn', { file: file.name, ...lacks }));
  return bare ? columns : own;
}

export type CsvScanFn = (plan: CsvScanPlan, onProgress: ProgressFn) => Promise<CsvScanResult>;

/**
 * Parse a mapped delimited file into a SourceBlock.
 *
 * Only mapped columns are materialised, straight into typed arrays. A general
 * CSV library would allocate a JavaScript string for every field of every row;
 * at these sizes that allocation is the whole cost of ingest, and it is the
 * reason this parser exists.
 */
export async function ingestCsv(
  file: File,
  mapping: ColumnMapping,
  columns: string[],
  onProgress: ProgressFn,
  /** Keep one row in `stride`, for datasets that exceed the memory budget. */
  stride = 1,
  /** Where the file is scanned, when not here (`CsvScanPlan`). */
  scan?: CsvScanFn,
  /**
   * In the app, a load the core builds: the core scans the file into the block
   * this makes and holds it (`native/blocks.ts`); the block here carries only its
   * counts (`SourceBlock.coreBlock`).
   */
  toCore?: CoreCsvFn,
): Promise<SourceBlock> {
  assertAxes(mapping);
  // Read here as a spreadsheet wrote it; the app's core gets plain files only (`native/readers.ts`).
  if (!scan && !toCore) file = await plainCsv(file);
  columns = await ownColumns(file, mapping, columns);
  const delimiterByte = (mapping.delimiter || ',').charCodeAt(0);
  if (!Number.isFinite(delimiterByte)) throw new MsgError(msg('data.ingest.separator'));

  const indexOf = (name: string | null): number => (name ? columns.indexOf(name) : -1);
  const numberSlots: GrowableF32[] = [];
  /**
   * The one column collected at double width, and which slot it stands in.
   *
   * Kept beside `numberSlots` rather than widening it, so that positions and
   * measures keep their narrow type all the way through. The slot it occupies
   * holds an empty placeholder that nothing reads: every role gets its own slot
   * even when two roles name the same source column, so no other reader can
   * land on it.
   */
  let wide: { slot: number; data: GrowableF64 } | null = null;
  const textSlots: Array<{ dict: Dictionary; out: GrowableU32 }> = [];
  const sinkOf: Array<FieldSink[] | null> = columns.map(() => null);
  // The same, the other way round, for a scanner elsewhere: each slot's column.
  const numberColumns: number[] = [];
  const textColumns: number[] = [];

  const attach = (colIndex: number, sink: FieldSink): void => {
    const list = sinkOf[colIndex];
    if (list) list.push(sink);
    else sinkOf[colIndex] = [sink];
  };
  const addNumber = (colIndex: number): number => {
    if (colIndex < 0) return -1;
    const slot = numberSlots.length;
    numberSlots.push(new GrowableF32());
    numberColumns.push(colIndex);
    attach(colIndex, { kind: 'number', index: slot });
    return slot;
  };
  /**
   * A number column that has to keep its absolute magnitude: the time column.
   *
   * `1765530927104` — epoch milliseconds for a date in 2025 — rounds to the
   * nearest 131.072s in a float32, so a whole column of timestamps collapses
   * onto a few hundred instants. It cost one Parquet export 615,367 rows'
   * worth of resolution before it was noticed, and the arithmetic is identical
   * here for a CSV whose time column is given as unix milliseconds.
   */
  const addWideNumber = (colIndex: number): number => {
    if (colIndex < 0) return -1;
    const slot = numberSlots.length;
    numberSlots.push(new GrowableF32(1));
    numberColumns.push(colIndex);
    wide = { slot, data: new GrowableF64() };
    attach(colIndex, { kind: 'number', index: slot });
    return slot;
  };
  const addText = (colIndex: number): number => {
    if (colIndex < 0) return -1;
    const slot = textSlots.length;
    textSlots.push({ dict: new Dictionary(), out: new GrowableU32() });
    textColumns.push(colIndex);
    attach(colIndex, { kind: 'dict', index: slot });
    return slot;
  };

  // ISO timestamps need Date parsing, so they go through a text slot; the
  // dictionary means each distinct timestamp string is parsed exactly once.
  const timeIsText = mapping.timeUnit === 'iso8601';

  const slots: Slots = {
    x: addNumber(indexOf(mapping.x)),
    y: addNumber(indexOf(mapping.y)),
    z: addNumber(indexOf(mapping.z)),
    yaw: mapping.lookMode === 'yawPitch' ? addNumber(indexOf(mapping.yaw)) : -1,
    pitch: mapping.lookMode === 'yawPitch' ? addNumber(indexOf(mapping.pitch)) : -1,
    dirX: mapping.lookMode === 'vector' ? addNumber(indexOf(mapping.dirX)) : -1,
    dirY: mapping.lookMode === 'vector' ? addNumber(indexOf(mapping.dirY)) : -1,
    dirZ: mapping.lookMode === 'vector' ? addNumber(indexOf(mapping.dirZ)) : -1,
    time: timeIsText ? addText(indexOf(mapping.time)) : addWideNumber(indexOf(mapping.time)),
    person: addText(indexOf(mapping.personId)),
    team: addText(indexOf(mapping.teamId)),
    session: addText(indexOf(mapping.sessionId)),
    extra: [],
  };
  const extraKinds: Array<'number' | 'category'> = [];
  const extraNames: string[] = [];
  for (const name of mapping.extra) {
    const ci = indexOf(name);
    if (ci < 0) continue;
    const asNumber = mapping.extraNumeric[name] ?? true;
    slots.extra.push(asNumber ? addNumber(ci) : addText(ci));
    extraKinds.push(asNumber ? 'number' : 'category');
    extraNames.push(name);
  }

  // The row filter's columns, read only to decide (`rowFilter.ts`): their slots
  // are flagged so a passing row never pushes them into a column of its own.
  const clauses = activeClauses(mapping.rowFilter);
  const numberTests: Array<{ slot: number; test: ValueTest; clause: RowFilterClause }> = [];
  const textTests: Array<{ slot: number; test: ValueTest; seen: Int8Array[]; clause: RowFilterClause }> = [];
  let nonePass = false;
  for (const c of clauses) {
    const ci = indexOf(c.column);
    const test = compileClause(c);
    if (ci < 0) {
      if (!test(null)) nonePass = true;
      continue;
    }
    if (c.kind === 'range') numberTests.push({ slot: addNumber(ci), test, clause: c });
    else textTests.push({ slot: addText(ci), test, seen: [new Int8Array(256)], clause: c });
  }
  if (nonePass) return emptySourceBlock({ rows: 0, kept: 0, rowsSkipped: 0, groups: 0, groupsSkipped: 0 });
  const numberOnly = new Uint8Array(numberSlots.length);
  for (const t of numberTests) numberOnly[t.slot] = 1;
  const textOnly = new Uint8Array(textSlots.length);
  for (const t of textTests) textOnly[t.slot] = 1;
  const filtering = numberTests.length + textTests.length > 0;
  /** One answer per dictionary id, so each distinct text is tested once: 0 untested, 1 pass, 2 fail. */
  const passesText = (t: (typeof textTests)[number], id: number): boolean => {
    const page = id >> 8;
    while (t.seen.length <= page) t.seen.push(new Int8Array(256));
    const cell = t.seen[page];
    let v = cell[id & 255];
    if (v === 0) {
      v = t.test(textSlots[t.slot].dict.labels[id]) ? 1 : 2;
      cell[id & 255] = v;
    }
    return v === 1;
  };
  let filteredRows = 0;
  let filteredOut = 0;

  let rows = 0;
  let rejected = 0;
  let seen = 0;
  const step = Math.max(1, Math.floor(stride));
  const rowNumbers = new Float64Array(Math.max(1, numberSlots.length));
  const rowTexts = new Int32Array(Math.max(1, textSlots.length));

  let scannedFiltered: NonNullable<SourceBlock['filtered']> | null = null;
  if (toCore) {
    const plan: CsvScanPlan = {
      delimiter: delimiterByte,
      numberColumns,
      wideSlot: wide ? (wide as { slot: number }).slot : -1,
      textColumns,
      axisSlots: [slots.x, slots.y, slots.z],
      numberTests: numberTests.map((t) => ({ slot: t.slot, clause: t.clause })),
      textTests: textTests.map((t) => ({ slot: t.slot, clause: t.clause })),
      stride: step,
    };
    const roles: CsvRoles = {
      x: slots.x,
      y: slots.y,
      z: slots.z,
      yaw: slots.yaw,
      pitch: slots.pitch,
      dirX: slots.dirX,
      dirY: slots.dirY,
      dirZ: slots.dirZ,
      time: slots.time,
      isoTime: timeIsText,
      person: slots.person,
      team: slots.team,
      session: slots.session,
      extra: extraNames.map((name, i) => ({ name, numeric: extraKinds[i] === 'number', slot: slots.extra[i] })),
    };
    onProgress(progress(msg('data.ingest.parsing', { file: file.name }), null, 0));
    const r = await toCore(plan, roles, mapping);
    const filtered = r.filtered ?? undefined;
    if (r.rows === 0 && filtered && filtered.kept === 0) return emptySourceBlock(filtered);
    if (r.rows === 0) {
      throw new MsgError(
        r.rejected > 0 ? msg('data.ingest.allRejected', { count: r.rejected, file: file.name }) : msg('data.ingest.noDataRows', { file: file.name }),
      );
    }
    // ISO-8601 times are read here, as `timeFromIsoLabels` reads them: each label once.
    if (r.timeLabels) await r.readTimes(isoSeconds(r.timeLabels));
    const none = new Float32Array(0);
    return {
      rows: r.rows,
      px: none,
      py: none,
      pz: none,
      time: null,
      timeIsAbsolute: isAbsoluteUnit(mapping.timeUnit),
      yaw: null,
      pitch: null,
      personIds: null,
      personLabels: [],
      teamIds: null,
      teamLabels: [],
      sessionIds: null,
      sessionLabels: [],
      attrs: [],
      rejected: r.rejected,
      ...(filtered ? { filtered } : {}),
      coreBlock: r.index,
    };
  }
  if (scan) {
    const r = await scan(
      {
        delimiter: delimiterByte,
        numberColumns,
        wideSlot: wide ? (wide as { slot: number }).slot : -1,
        textColumns,
        axisSlots: [slots.x, slots.y, slots.z],
        numberTests: numberTests.map((t) => ({ slot: t.slot, clause: t.clause })),
        textTests: textTests.map((t) => ({ slot: t.slot, clause: t.clause })),
        stride: step,
      },
      onProgress,
    );
    rows = r.rows;
    rejected = r.rejected;
    scannedFiltered = r.filtered;
    const wideSlot = wide ? (wide as { slot: number; data: GrowableF64 }).slot : -1;
    r.numbers.forEach((v, i) => {
      if (numberOnly[i]) return;
      if (i === wideSlot) {
        const g = new GrowableF64(Math.max(1, v.length));
        g.pushAll(v, v.length);
        wide!.data = g;
      } else {
        const g = new GrowableF32(Math.max(1, v.length));
        g.pushAll(v, v.length);
        numberSlots[i] = g;
      }
    });
    r.texts.forEach((t, i) => {
      const d = new Dictionary();
      for (const l of t.labels) d.intern(l);
      const g = new GrowableU32(Math.max(1, t.ids.length));
      if (!textOnly[i]) g.pushAll(t.ids, t.ids.length);
      textSlots[i] = { dict: d, out: g };
    });
  } else {
    const scanner = new CsvScanner(
      delimiterByte,
      sinkOf,
      {
        number: (i, v) => {
          rowNumbers[i] = v;
        },
        text: (i, v) => {
          rowTexts[i] = textSlots[i].dict.intern(v);
        },
        endRow: () => {
          if (filtering) {
            filteredRows++;
            for (let i = 0; i < numberTests.length; i++) {
              if (!numberTests[i].test(rowNumbers[numberTests[i].slot])) {
                filteredOut++;
                return;
              }
            }
            for (let i = 0; i < textTests.length; i++) {
              if (!passesText(textTests[i], rowTexts[textTests[i].slot])) {
                filteredOut++;
                return;
              }
            }
          }
          // Decimation happens here so skipped rows cost only the scan, never an
          // array push or a dictionary insert.
          if (step > 1 && seen++ % step !== 0) return;
          // Reject rows whose position didn't parse instead of writing them as
          // zero: a NaN-turned-zero position paints a bright false hotspot at the
          // world origin, which looks like real data. Only the mapped axes are
          // checked — an unmapped one is legitimately absent, not broken.
          if (
            (slots.x >= 0 && !Number.isFinite(rowNumbers[slots.x])) ||
            (slots.y >= 0 && !Number.isFinite(rowNumbers[slots.y])) ||
            (slots.z >= 0 && !Number.isFinite(rowNumbers[slots.z]))
          ) {
            rejected++;
            return;
          }
          const wideSlot = wide ? wide.slot : -1;
          for (let i = 0; i < numberSlots.length; i++) {
            if (numberOnly[i]) continue;
            if (i === wideSlot) wide!.data.push(rowNumbers[i]);
            else numberSlots[i].push(rowNumbers[i]);
          }
          for (let i = 0; i < textSlots.length; i++) if (!textOnly[i]) textSlots[i].out.push(rowTexts[i]);
          rows++;
        },
      },
      true,
    );

    const reader = file.stream().getReader();
    let bytesRead = 0;
    let lastReport = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      scanner.push(value);
      bytesRead += value.byteLength;
      if (bytesRead - lastReport > 8 << 20) {
        lastReport = bytesRead;
        onProgress(progress(msg('data.ingest.parsing', { file: file.name }), bytesRead / file.size, rows));
      }
    }
    scanner.end();
  }

  const filtered = scan
    ? (scannedFiltered ?? undefined)
    : filtering
      ? { rows: filteredRows, kept: filteredRows - filteredOut, rowsSkipped: 0, groups: 0, groupsSkipped: 0 }
      : undefined;
  if (rows === 0 && filtered && filtered.kept === 0) return emptySourceBlock(filtered);
  if (rows === 0) {
    throw new MsgError(
      rejected > 0
        ? msg('data.ingest.allRejected', { count: rejected, file: file.name })
        : msg('data.ingest.noDataRows', { file: file.name }),
    );
  }

  // An unmapped axis becomes a constant-zero array, drawing the data as a plane
  // in the 3D scene — the normal case for a top-down map heatmap.
  const axis = (slot: number): Float32Array =>
    slot >= 0 ? numberSlots[slot].finish() : new Float32Array(rows);
  const { px, py, pz } = remapAxesInPlace(
    { x: axis(slots.x), y: axis(slots.y), z: axis(slots.z) },
    mapping,
    rows,
  );

  let time: Float64Array | null = null;
  if (slots.time >= 0) {
    time = timeIsText
      ? timeFromIsoStrings(textSlots[slots.time], rows)
      : timeFromNumbers(wide!.data.finish(), mapping.timeUnit, rows);
  }

  const pick = (slot: number): Float32Array | null =>
    slot >= 0 ? numberSlots[slot].finish() : null;
  const { yaw, pitch } = buildLookFrom(mapping, rows, {
    yawRaw: pick(slots.yaw),
    pitchRaw: pick(slots.pitch),
    dirX: pick(slots.dirX),
    dirY: pick(slots.dirY),
    dirZ: pick(slots.dirZ),
  });

  const attrs: BlockAttr[] = extraNames.map((name, i) => {
    const slot = slots.extra[i];
    if (extraKinds[i] === 'number') {
      return { name, kind: 'number', data: numberSlots[slot].finish() };
    }
    const s = textSlots[slot];
    return { name, kind: 'category', data: s.out.finish(), categories: s.dict.labels };
  });

  return {
    rows,
    px,
    py,
    pz,
    time,
    timeIsAbsolute: isAbsoluteUnit(mapping.timeUnit),
    yaw,
    pitch,
    personIds: slots.person >= 0 ? textSlots[slots.person].out.finish() : null,
    personLabels: slots.person >= 0 ? textSlots[slots.person].dict.labels : [],
    teamIds: slots.team >= 0 ? textSlots[slots.team].out.finish() : null,
    teamLabels: slots.team >= 0 ? textSlots[slots.team].dict.labels : [],
    sessionIds: slots.session >= 0 ? textSlots[slots.session].out.finish() : null,
    sessionLabels: slots.session >= 0 ? textSlots[slots.session].dict.labels : [],
    attrs,
    rejected,
    ...(filtered ? { filtered } : {}),
  };
}

// -------------------------------------------------------------------- shared

/**
 * Apply scale, per-axis flips and the up-axis convention, in place.
 *
 * World space is Y-up. Most game engines are Z-up, so the common case relabels
 * which array is which rather than copying — at these sizes a copy per axis is
 * hundreds of megabytes of pointless traffic.
 */
export function remapAxesInPlace(
  raw: { x: Float32Array; y: Float32Array; z: Float32Array },
  mapping: ColumnMapping,
  rows: number,
): { px: Float32Array; py: Float32Array; pz: Float32Array } {
  const { axes } = mapping;
  const s = axes.scale || 1;
  const sx = (axes.flipX ? -1 : 1) * s;
  const sy = (axes.flipY ? -1 : 1) * s;
  const sz = (axes.flipZ ? -1 : 1) * s;

  if (axes.up === 'z') {
    // ds(x, y, z) -> world(x, z, y)
    const px = raw.x;
    const py = raw.z;
    const pz = raw.y;
    for (let i = 0; i < rows; i++) {
      px[i] *= sx;
      py[i] *= sz;
      pz[i] *= sy;
    }
    return { px, py, pz };
  }
  for (let i = 0; i < rows; i++) {
    raw.x[i] *= sx;
    raw.y[i] *= sy;
    raw.z[i] *= sz;
  }
  return { px: raw.x, py: raw.y, pz: raw.z };
}

/** Raw numeric time column -> float64 seconds, preserving absolute epochs. */
export function timeFromNumbers(
  src: Float32Array | Float64Array,
  unit: TimeUnit,
  rows: number,
): Float64Array {
  const scale = TIME_SCALE[unit] ?? 1;
  const out = new Float64Array(rows);
  for (let i = 0; i < rows; i++) {
    const v = src[i];
    out[i] = Number.isFinite(v) ? v * scale : NaN;
  }
  return out;
}

function timeFromIsoStrings(
  slot: { dict: Dictionary; out: GrowableU32 },
  rows: number,
): Float64Array {
  return timeFromIsoLabels(slot.dict.labels, slot.out.finish(), rows);
}

/**
 * Seconds since the epoch for rows whose time is an ISO-8601 string, given as
 * dictionary ids into `labels`. Shared by the CSV and Parquet readers, so a
 * string time column means the same thing in either format.
 */
export function timeFromIsoLabels(labels: string[], ids: Uint32Array, rows: number): Float64Array {
  // One Date.parse per distinct string rather than per row.
  const parsed = isoSeconds(labels);
  const out = new Float64Array(rows);
  for (let i = 0; i < rows; i++) out[i] = parsed[ids[i]];
  return out;
}

/** Seconds of each ISO-8601 label (`Date.parse`), NaN where none; throws when not one reads. */
export function isoSeconds(labels: string[]): Float64Array {
  const parsed = new Float64Array(Math.max(1, labels.length));
  let anyValid = false;
  for (let i = 0; i < labels.length; i++) {
    const t = Date.parse(labels[i]);
    parsed[i] = Number.isNaN(t) ? NaN : t / 1000;
    if (!Number.isNaN(t)) anyValid = true;
  }
  if (!anyValid) throw new MsgError(msg('data.ingest.noIsoTimes'));
  return parsed.subarray(0, labels.length);
}

export interface LookSources {
  yawRaw: Float32Array | null;
  pitchRaw: Float32Array | null;
  dirX: Float32Array | null;
  dirY: Float32Array | null;
  dirZ: Float32Array | null;
}

/**
 * Reduce whichever look representation the source uses to yaw/pitch radians in
 * the renderer's Y-up world. Two angles rather than a vector halves the memory
 * and is what both the cube orientation and the look ray want anyway.
 */
export function buildLookFrom(
  mapping: ColumnMapping,
  rows: number,
  src: LookSources,
): { yaw: Float32Array | null; pitch: Float32Array | null } {
  if (mapping.lookMode === 'yawPitch' && src.yawRaw) {
    const k = mapping.angleUnit === 'degrees' ? Math.PI / 180 : 1;
    const yaw = new Float32Array(rows);
    for (let i = 0; i < rows; i++) yaw[i] = (src.yawRaw[i] || 0) * k;
    let pitch: Float32Array | null = null;
    if (src.pitchRaw) {
      pitch = new Float32Array(rows);
      for (let i = 0; i < rows; i++) pitch[i] = (src.pitchRaw[i] || 0) * k;
    }
    return { yaw, pitch };
  }

  if (mapping.lookMode === 'vector' && src.dirX && src.dirY && src.dirZ) {
    const yaw = new Float32Array(rows);
    const pitch = new Float32Array(rows);
    const { up, flipX, flipY, flipZ } = mapping.axes;
    const zUp = up === 'z';
    const fx = flipX ? -1 : 1;
    const fy = flipY ? -1 : 1;
    const fz = flipZ ? -1 : 1;
    for (let i = 0; i < rows; i++) {
      // Same relabelling and flips the positions went through, so the ray
      // points where the cube does - in a mirrored-source world as well.
      const wx = (src.dirX[i] || 0) * fx;
      const wy = zUp ? (src.dirZ[i] || 0) * fz : (src.dirY[i] || 0) * fy;
      const wz = zUp ? (src.dirY[i] || 0) * fy : (src.dirZ[i] || 0) * fz;
      yaw[i] = Math.atan2(wx, -wz);
      pitch[i] = Math.atan2(wy, Math.hypot(wx, wz));
    }
    return { yaw, pitch };
  }

  return { yaw: null, pitch: null };
}

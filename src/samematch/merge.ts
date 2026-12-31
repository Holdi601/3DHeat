/**
 * Several recordings of one match made into one (docs/same-match.md): a `.3dheat` container like any converter's, so
 * everything that opens a match opens it - the heat map, the replay, the match tab, a session, the desktop app. The
 * recordings themselves are only read. The same recordings make the same file on every computer.
 */

import { parquetMetadataAsync, parquetRead, type SchemaElement } from 'hyparquet';
import { ByteWriter, ParquetWriter } from 'hyparquet-writer';
import { asyncBufferFromFile, toNumber, displayValue } from '../data/parquet';
import { COMPRESSORS } from '../data/parquetCodecs';
import { containerOf, isContainer, openContainer } from '../data/container';
import { isSampleEvent, type Alignment } from './align';
import { columnsOf, openRecording, type RecordingFiles, type TableFacts } from './facts';
import { onClock, type Laid } from './lay';
import { isPlaceholder, normName } from './names';
import { planMerge, type MergePlan } from './plan';
import type { TimeMap } from './rounds';
import { writeContainer, type MemberIn } from './writeContainer';

/** Which recording a row comes from: the recorder's name, or several joined where several hold it. */
export const RECORDED_BY = 'recordedBy';
/** What another recording says otherwise of the same event. */
export const DIFFERS = 'recordingsDiffer';

export interface MergePart extends Laid {
  files: RecordingFiles;
}

/** What the merge did, for the page to say and the file to keep. */
export interface MergeReport {
  recordings: {
    title: string;
    file: string;
    key: string;
    recorder: string | null;
    offset: number;
    rate: number;
    sure: number;
    by: Alignment['by'] | 'first';
    /** Rows of the result out of it, of the rows it has. */
    rows: number;
    of: number;
    /** People only it saw. */
    alone: number;
  }[];
  rows: number;
  people: number;
  events: number;
  /** Events more than one recording holds, counted once. */
  twice: number;
  /** Events the recordings tell differently (`recordingsDiffer`). */
  differ: number;
  renamed: { from: string; to: string }[];
  /** Rounds only a later recording has, shown after the last (`rounds.ts`). */
  moved: number;
}

/** What each recording is called: its recorder, else its file; told apart by a number where two are alike. */
export function titlesOf(parts: readonly { rec: { recorder: string | null; name: string } }[]): string[] {
  const seen = new Map<string, number>();
  return parts.map((p) => {
    const t = p.rec.recorder?.trim() || p.rec.name;
    const n = (seen.get(t) ?? 0) + 1;
    seen.set(t, n);
    return n > 1 ? `${t} (${n})` : t;
  });
}

const NAME_COLUMN = /^(player|other|killer|victim|target|shooter|actor|attacker|byplayer|subject|pilot|launcher|assister|user|name|occupiedby)$/i;
const MATCH_COLUMN = /^match(_?id)?$/i;
/** What a person is, in every row: a recording that knows only its number takes the name another has. */
const WHAT_THEY_ARE = /^(vehicle|vehicle.?name|type|kind|class|operator|figure|ship|tank)$/i;

type Raw = ArrayLike<unknown>;

type Numbers = Float64Array | Float32Array | Int32Array | BigInt64Array;
const isNumbers = (a: Raw | undefined): a is Numbers => a instanceof Float64Array || a instanceof Float32Array || a instanceof Int32Array || a instanceof BigInt64Array;
const numbersLike = (a: Numbers, n: number): Numbers => new (a.constructor as new (n: number) => Numbers)(n);

/** Columns' raw values over some rows of a table; one without an empty cell stays the packed numbers it was read as. */
async function readRaw(table: File, names: string[], from: number, to: number, metadata: Awaited<ReturnType<typeof parquetMetadataAsync>>): Promise<Map<string, Raw>> {
  const n = to - from;
  const out = new Map<string, Raw>();
  const got = new Map<string, number>();
  if (n <= 0) return new Map(names.map((c) => [c, []]));
  await parquetRead({
    file: asyncBufferFromFile(table),
    metadata,
    columns: names,
    rowStart: from,
    rowEnd: to,
    compressors: COMPRESSORS,
    onChunk: (c) => {
      const d = c.columnData as Raw;
      const lo = Math.max(0, from - c.rowStart);
      const hi = Math.min(d.length, to - c.rowStart);
      if (hi <= lo) return;
      // One block that holds them all is taken as it is.
      if (hi - lo === n && !out.has(c.columnName)) {
        out.set(c.columnName, isNumbers(d) ? d.subarray(lo, hi) : lo === 0 && d.length === n ? d : Array.from({ length: n }, (_, i) => d[lo + i]));
        got.set(c.columnName, n);
        return;
      }
      let a = out.get(c.columnName) as unknown[] | Numbers | undefined;
      if (a && isNumbers(a) && a.constructor !== (d as object).constructor) a = Array.from(a as ArrayLike<unknown>);
      a ??= isNumbers(d) ? numbersLike(d, n) : new Array<unknown>(n).fill(null);
      out.set(c.columnName, a);
      got.set(c.columnName, (got.get(c.columnName) ?? 0) + hi - lo);
      if (isNumbers(a)) (a as Float64Array).set((d as Float64Array).subarray(lo, hi), c.rowStart + lo - from);
      else for (let i = lo; i < hi; i++) a[c.rowStart + i - from] = d[i];
    },
  });
  // Rows nothing was read for are empty, not 0.
  for (const c of names) if ((got.get(c) ?? 0) < n && (!out.has(c) || isNumbers(out.get(c)))) throw new Error(`column ${c} could not be read whole`);
  return out;
}

const empty = (v: unknown) => v === null || v === undefined || v === '' || (typeof v === 'number' && Number.isNaN(v));

/** Session names of a later recording in the first's words: the round both recorded at that time, else its own. */
function sessionMap(a: TableFacts, b: TableFacts, rename: boolean): Map<string, string> {
  const out = new Map<string, string>();
  if (!a.session || !b.session) return out;
  const spans = (f: TableFacts) => {
    const m = new Map<number, { lo: number; hi: number; people: Set<number> }>();
    for (let r = 0; r < f.rows; r++) {
      const s = f.session!.ids[r];
      if (!s) continue;
      let x = m.get(s);
      if (!x) m.set(s, (x = { lo: Infinity, hi: -Infinity, people: new Set() }));
      const t = f.time[r];
      if (t < x.lo) x.lo = t;
      if (t > x.hi) x.hi = t;
      if (x.people.size < 2 && f.person?.ids[r]) x.people.add(f.person.ids[r]);
    }
    return m;
  };
  const sa = spans(a);
  const sb = spans(b);
  if (!sa.size || !sb.size) return out;
  // A session a life of the one player recorded: everybody's own.
  const lives = (m: typeof sa) => m.size > 1 && [...m.values()].every((x) => x.people.size <= 1);
  if (lives(sa) || lives(sb)) return out;
  const la = a.session.labels;
  const lb = b.session.labels;
  if (sa.size === 1 && sb.size === 1) {
    out.set(lb[[...sb.keys()][0]], la[[...sa.keys()][0]]);
    return out;
  }
  for (const [q, y] of sb) {
    let best = 0;
    let to = -1;
    for (const [p, x] of sa) {
      const o = Math.min(x.hi, y.hi) - Math.max(x.lo, y.lo);
      if (o > best) {
        best = o;
        to = p;
      }
    }
    if (to >= 0 && best >= 0.5 * Math.min(y.hi - y.lo, sa.get(to)!.hi - sa.get(to)!.lo)) out.set(lb[q], la[to]);
    else if (rename) {
      // A round only this one has: under the first's match name, so it is a round of the same match.
      const pa = /^(.*?)(\s*#\d+)$/.exec(la[[...sa.keys()][0]])?.[1];
      const pb = /^(.*?)(\s*#\d+)$/.exec(lb[q]);
      if (pa && pb) {
        let name = pa + pb[2];
        for (let n = 1; [...out.values()].includes(name) || [...sa.keys()].some((p) => la[p] === name); n++) name = `${pa} #${String(sa.size + n).padStart(pb[2].replace(/\D/g, '').length, '0')}`;
        out.set(lb[q], name);
      }
    }
  }
  return out;
}

export interface Merged {
  file: File;
  report: MergeReport;
}

export async function mergeRecordings(parts: MergePart[], onProgress: (fraction: number) => void = () => {}): Promise<Merged> {
  if (parts.length < 2) throw new Error('one recording is no merge');
  const titles = titlesOf(parts);
  const first = parts[0].rec;
  const renamed: MergeReport['renamed'] = [];

  // ---- who is who: every recording's labels in the words of the result
  const taken = new Set<string>();
  const labelMaps: Map<string, string>[] = [];
  const nameMaps: Map<string, string>[] = [];
  const manyMe = parts.filter((p) => p.rec.facts.person?.labels.some((l) => isPlaceholder(l) && normName(p.rec.recorder ?? '') !== normName(l))).length > 1;
  parts.forEach((p, i) => {
    const labels = p.rec.facts.person?.labels ?? [];
    const m = new Map<string, string>();
    const names = new Map<string, string>();
    const own = (l: string) => isPlaceholder(l) && normName(p.rec.recorder ?? '') !== normName(l);
    const mine = new Set<string>();
    if (i === 0) for (const l of labels) if (l && manyMe && own(l)) m.set(l, titles[0]);
    // As the first recording that has them calls them; somebody only the second and third saw is one person too.
    p.pairs.forEach((q, j) => {
      for (const [from, to] of q.same) {
        const at = labelMaps[j].get(to) ?? to;
        if (m.has(from) || mine.has(at)) continue;
        m.set(from, at);
        mine.add(at);
      }
    });
    for (const l of labels) {
      if (!l || m.has(l)) continue;
      let to = l;
      if (i > 0 && own(l)) to = titles[i];
      // Somebody else of the same name: told apart by whose recording they are in.
      if (taken.has(to) || mine.has(to)) to = `${l} (${titles[i]})`;
      m.set(l, to);
      mine.add(to);
    }
    for (const [from, to] of m) {
      if (from === to) continue;
      if (i > 0 || manyMe) renamed.push({ from, to });
      names.set(from, to);
      const bare = (s: string) => s.replace(/\s+#[0-9a-f]+$/i, '').trim();
      if (bare(from) !== bare(to)) names.set(bare(from), bare(to));
    }
    for (const to of m.values()) taken.add(to);
    labelMaps.push(m);
    nameMaps.push(names);
  });

  // ---- when: every recording's times on the first one's clock
  const times: TimeMap[] = parts.map((p) => p.times);
  const clocks = parts.map((p) => onClock(p.rec.facts, p.times));
  // A round goes by the name it has in the first recording that has it, a side too.
  const sessions: Map<string, string>[] = [];
  const teams: Map<string, string>[] = [];
  const through = (maps: Map<string, string>[], own: (j: number) => Map<string, string>, i: number) => {
    const m = new Map<string, string>();
    for (let j = 0; j < i; j++) for (const [from, to] of own(j)) if (!m.has(from)) m.set(from, maps[j].get(to) ?? to);
    return m;
  };
  parts.forEach((p, i) => {
    sessions.push(through(sessions, (j) => sessionMap(clocks[j], clocks[i], j === 0), i));
    teams.push(through(teams, (j) => p.pairs[j].teams, i));
  });
  const plan: MergePlan = planMerge(
    parts.map((p, i) => ({
      facts: p.rec.facts,
      time: times[i].of,
      sure: p.align?.sure ?? 0,
      person: (l) => labelMaps[i].get(l) ?? l,
      name: (n) => nameMaps[i].get(n) ?? n,
      recorder: p.rec.recorder ? (labelMaps[i].get(p.rec.recorder) ?? p.rec.recorder) : ([...labelMaps[i]].find(([l]) => isPlaceholder(l))?.[1] ?? null),
      title: titles[i],
    })),
  );
  onProgress(0.1);

  // ---- the tables
  const opened = await Promise.all(parts.map((p) => openRecording(p.files)));
  const tables = opened.map((o) => o.table!);
  const metas = await Promise.all(tables.map((t) => parquetMetadataAsync(asyncBufferFromFile(t))));
  const elements = metas.map((md) => new Map(md.schema.slice(1).filter((e) => !e.num_children).map((e) => [e.name, e])));
  const columns: string[] = [];
  for (const md of metas) for (const c of columnsOf(md)) if (!columns.includes(c) && c !== RECORDED_BY && c !== DIFFERS) columns.push(c);
  const TEXT: SchemaElement = { name: '', type: 'BYTE_ARRAY', converted_type: 'UTF8', logical_type: { type: 'STRING' }, repetition_type: 'OPTIONAL' };
  const isText = (e: SchemaElement) => e.type === 'BYTE_ARRAY' && (e.converted_type === 'UTF8' || e.logical_type?.type === 'STRING');
  const sameType = (a: SchemaElement, b: SchemaElement) => a.type === b.type && a.converted_type === b.converted_type && JSON.stringify(a.logical_type ?? null) === JSON.stringify(b.logical_type ?? null);
  const roles = parts.map((p) => p.rec.facts.roles);
  const timeName = roles[0].time!;
  const schema = new Map<string, SchemaElement>();
  /** Columns written as the files have them. */
  const asIs = new Set<string>();
  for (const c of columns) {
    const all = elements.map((e) => e.get(c)).filter((e): e is SchemaElement => !!e);
    const base = all[0];
    const same = all.every((e) => sameType(e, base));
    if (same && c !== timeName) asIs.add(c);
    const numeric = all.every((e) => e.type !== 'BYTE_ARRAY' && e.type !== 'FIXED_LEN_BYTE_ARRAY' && e.type !== 'BOOLEAN');
    schema.set(
      c,
      c === timeName || (!same && numeric)
        ? { name: c, type: 'DOUBLE', repetition_type: 'OPTIONAL' }
        : same
          ? { ...base, repetition_type: 'OPTIONAL' }
          : { ...TEXT, name: c },
    );
  }
  const cast = (c: string, v: unknown): unknown => {
    if (v === null || v === undefined) return null;
    const e = schema.get(c)!;
    if (e.type === 'DOUBLE') return toNumber(v);
    return isText(e) && typeof v !== 'string' ? displayValue(v) : v;
  };

  // ---- cells: what another recording knows of the same event, and what a person is by name
  const fillAt = parts.map(() => new Map<number, number[]>());
  plan.fills.forEach((f, i) => {
    const m = fillAt[f.file];
    const l = m.get(f.row);
    if (l) l.push(i);
    else m.set(f.row, [i]);
  });
  const said = new Map<string, unknown[]>();
  const fillCols = columns.filter((c) => c !== timeName);
  const describe = columns.filter((c) => WHAT_THEY_ARE.test(c) && isText(schema.get(c)!));
  /** By column: a person's one word for what they are, by recording. */
  const words = new Map<string, Map<string, (string | null)[]>>(describe.map((c) => [c, new Map()]));
  for (let f = 0; f < parts.length; f++) {
    const from = plan.fills.map((x, i) => ({ i, r: x.fromRow, f: x.from })).filter((x) => x.f === f);
    const facts = parts[f].rec.facts;
    const has = new Set(columnsOf(metas[f]));
    const cols = fillCols.filter((c) => has.has(c) && (from.length > 0 || describe.includes(c)));
    for (const c of cols) {
      const v = (await readRaw(tables[f], [c], 0, facts.rows, metas[f])).get(c)!;
      if (from.length) {
        let a = said.get(c);
        if (!a) said.set(c, (a = new Array<unknown>(plan.fills.length).fill(null)));
        for (const x of from) a[x.i] = v[x.r];
      }
      const w = words.get(c);
      if (w && facts.person) {
        for (let r = 0; r < facts.rows; r++) {
          const p = facts.person.ids[r];
          if (!p || empty(v[r]) || (facts.event && !isSampleEvent(facts.event.labels[facts.event.ids[r]]))) continue;
          const who = labelMaps[f].get(facts.person.labels[p])!;
          let l = w.get(who);
          if (!l) w.set(who, (l = new Array<string | null>(parts.length).fill(null)));
          const word = displayValue(v[r]);
          // Several in one match (another tank after the first was lost): nothing to settle.
          if (l[f] === null) l[f] = word;
          else if (l[f] !== word) l[f] = '\u0000';
        }
      }
    }
    onProgress(0.1 + (0.3 * (f + 1)) / parts.length);
  }
  const number = (w: string) => /^\d{5,}$/.test(w);
  /** By column: the words that are another recording's number for a name, and people who are called one thing. */
  const better = new Map<string, Map<string, string>>();
  const oneWord = new Map<string, Map<string, string>>();
  for (const [c, w] of words) {
    const b = new Map<string, string>();
    const o = new Map<string, string>();
    for (const [who, l] of w) {
      if (l.includes('\u0000')) continue;
      const set = [...new Set(l.filter((x): x is string => x !== null))];
      if (set.length < 2) continue;
      const named = set.filter((x) => !number(x));
      // Their own recording knows them best.
      const own = parts.findIndex((p, f) => l[f] !== null && !number(l[f]!) && !!p.rec.recorder && normName(labelMaps[f].get(p.rec.recorder) ?? p.rec.recorder) === normName(who));
      const best = own >= 0 ? l[own]! : named[0];
      if (!best) continue;
      for (const x of set) if (number(x) && x !== best) b.set(x, best);
      o.set(who, best);
    }
    better.set(c, b);
    better.set(`other${c.toLowerCase()}`, b);
    oneWord.set(c, o);
  }

  // ---- writing
  const kv = [...(metas[0].key_value_metadata ?? [])].filter((k) => k.key !== 'ARROW:schema');
  const hints = kv.findIndex((k) => k.key === 'heat3d');
  if (hints >= 0) {
    const h = JSON.parse(kv[hints].value!) as { columns?: { extra?: unknown } & Record<string, unknown> };
    const extra = Array.isArray(h.columns?.extra) ? (h.columns.extra as string[]) : [];
    const lists = metas.map((md) => {
      try {
        return (JSON.parse(md.key_value_metadata?.find((k) => k.key === 'heat3d')?.value ?? '{}') as typeof h).columns?.extra;
      } catch {
        return null;
      }
    });
    const all = [...new Set([...extra, ...lists.flatMap((l) => (Array.isArray(l) ? (l as string[]) : [])), RECORDED_BY, ...(plan.counts.differ ? [DIFFERS] : [])])];
    h.columns = { ...h.columns, extra: all };
    kv[hints] = { key: 'heat3d', value: JSON.stringify(h) };
  }
  const outColumns = [...columns, RECORDED_BY, ...(plan.counts.differ ? [DIFFERS] : [])];
  const writer = new ByteWriter();
  const pq = new ParquetWriter({
    writer,
    schema: [
      { name: 'schema', num_children: outColumns.length },
      ...columns.map((c) => schema.get(c)!),
      { ...TEXT, name: RECORDED_BY },
      ...(plan.counts.differ ? [{ ...TEXT, name: DIFFERS }] : []),
    ],
    kvMetadata: kv,
    createdBy: '3dheat same match',
  });
  const whose = new Map<number, string>();
  const whoSaw = (bits: number) => {
    let s = whose.get(bits);
    if (s === undefined) whose.set(bits, (s = titles.filter((_, i) => bits & (1 << i)).join(' + ')));
    return s;
  };
  const people = new Set<string>();
  const seenBy = new Map<string, number>();
  const matchName = first.facts.session && MATCH_COLUMN.test(roles[0].session ?? '') ? '' : null;
  let total = 0;
  const WINDOW = 1 << 18;
  for (let f = 0; f < parts.length; f++) {
    const facts = parts[f].rec.facts;
    const has = new Set(columnsOf(metas[f]));
    const mine = columns.filter((c) => has.has(c));
    const { keep, seen, differs } = plan.files[f];
    // As the file has them: a group of rows is read once.
    const windows: [number, number][] = [];
    let at = 0;
    for (const g of metas[f].row_groups) {
      const n = Number(g.num_rows);
      for (let a = 0; a < n; a += 4 * WINDOW) windows.push([at + a, at + Math.min(n, a + 4 * WINDOW)]);
      at += n;
    }
    for (const [from, to] of windows) {
      const rows: number[] = [];
      for (let r = from; r < to; r++) if (keep[r]) rows.push(r);
      if (!rows.length) continue;
      const raw = await readRaw(tables[f], mine, from, to, metas[f]);
      for (let k = 0; k < rows.length; k += WINDOW) {
        const part = rows.slice(k, k + WINDOW);
        const columnData = columns.map((c) => {
          const src = raw.get(c);
          const role = roles[f];
          const map =
            c === role.person || (i0(roles, c) && f > 0)
              ? labelMaps[f]
              : NAME_COLUMN.test(c)
                ? nameMaps[f]
                : c === role.team && f > 0
                  ? teams[f]
                  : c === role.session && f > 0
                    ? sessions[f]
                    : null;
          const isMatch = f > 0 && MATCH_COLUMN.test(c) && c !== role.session;
          const swap = better.get(c) ?? better.get(c.toLowerCase());
          const one = oneWord.get(c);
          const known = said.get(c);
          const round = f > 0 && c === role.round && times[f].rounds.size ? times[f].rounds : null;
          const cell = (r: number): unknown => {
            let v = src ? src[r - from] : null;
            if (c === timeName) return f === 0 ? cast(c, v) : times[f].of(facts.time[r]) / first.facts.second;
            let who = f;
            if (known && empty(v)) for (const i of fillAt[f].get(r) ?? []) if (!empty(known[i])) {
              v = known[i];
              who = plan.fills[i].from;
              break;
            }
            if (typeof v === 'string' && v) {
              if (map) v = (who === f ? map : c === role.person ? labelMaps[who] : NAME_COLUMN.test(c) ? nameMaps[who] : map).get(v) ?? v;
              else if (isMatch) v = matchLabel(first.facts, matchName) ?? v;
              if (swap?.size) v = swap.get(v as string) ?? v;
            }
            if (one?.size && facts.person?.ids[r] && !empty(v)) v = one.get(labelMaps[f].get(facts.person.labels[facts.person.ids[r]])!) ?? v;
            if (round && typeof v === 'number') v = round.get(v) ?? v;
            return cast(c, v);
          };
          // Most columns are copied: only what another recording fills in is worked out.
          if (asIs.has(c) && !map && !isMatch && !swap?.size && !one?.size && !round) {
            const out = isNumbers(src) ? numbersLike(src, part.length) : new Array<unknown>(part.length);
            if (src) for (let j = 0; j < part.length; j++) (out as unknown[])[j] = src[part[j] - from] ?? null;
            else (out as unknown[]).fill(null);
            if (known) for (const [j, r] of part.entries()) if (fillAt[f].has(r) && empty(out[j])) (out as unknown[])[j] = cell(r);
            return { name: c, data: out };
          }
          return { name: c, data: part.map(cell) };
        });
        columnData.push({ name: RECORDED_BY, data: part.map((r) => whoSaw(seen[r])) });
        if (plan.counts.differ) columnData.push({ name: DIFFERS, data: part.map((r) => differs.get(r) ?? '') });
        void pq.write({ columnData: columnData as never, rowGroupSize: WINDOW });
        total += part.length;
        await Promise.resolve();
      }
      onProgress(0.4 + (0.55 * (f + (to / Math.max(1, facts.rows)))) / parts.length);
    }
    for (let r = 0; r < facts.rows; r++) {
      const p = facts.person?.ids[r];
      if (!p) continue;
      const l = labelMaps[f].get(facts.person!.labels[p])!;
      seenBy.set(l, (seenBy.get(l) ?? 0) | (1 << f));
      if (keep[r]) people.add(l);
    }
  }
  pq.finish();
  const table = new Blob([writer.getBuffer()]);

  const report: MergeReport = {
    recordings: parts.map((p, i) => ({
      title: titles[i],
      file: p.files.file.name,
      key: p.rec.key,
      recorder: p.rec.recorder,
      offset: p.align?.offset ?? 0,
      rate: p.align?.rate ?? 1,
      sure: p.align?.sure ?? 0,
      by: p.align?.by ?? 'first',
      rows: plan.counts.kept[i],
      of: plan.counts.rows[i],
      alone: [...seenBy.values()].filter((b) => b === 1 << i).length,
    })),
    rows: total,
    people: people.size,
    events: plan.counts.events,
    twice: plan.counts.twice,
    differ: plan.counts.differ,
    renamed,
    moved: times.reduce((n, t) => n + t.moved, 0),
  };

  // ---- the match document and what lies beside the table, of the recording the rest is laid on
  const stem = parts[0].files.file.name.replace(/\.(3dheat|parquet|pq)$/i, '');
  const members: MemberIn[] = [{ name: `${stem}.parquet`, role: 'table', data: table, rows: total, more: { schema: { id: 'heat3d-table', version: '1' } } }];
  const doc = mergeDocs(opened.map((o) => o.doc), nameMaps, times, report);
  if (doc) members.push({ name: `${stem}.match.json`, role: 'match', data: new Blob([JSON.stringify(doc)]) });
  const base = isContainer(parts[0].files.file.name) ? (containerOf(tables[0]) ?? (await openContainer(parts[0].files.file))) : null;
  for (const m of base?.manifest.members ?? []) {
    // Its summary counted the one recording's rows; the merged table's is worked out anew where it is shown.
    if (m.role === 'table' || m.role === 'match' || m.role === 'summary') continue;
    const data = await base!.open(m.name);
    if (data) members.push({ name: m.name, role: m.role, data, crc: base!.entries.get(m.name)!.crc, sha256: m.sha256, ...(m.rows !== undefined ? { rows: m.rows } : {}), more: m.schema ? { schema: m.schema } : {} });
  }
  const man = opened[0].manifest;
  const file = await writeContainer(
    `${stem}.3dheat`,
    {
      game: man?.game ?? first.game,
      source: man?.source ?? null,
      converter: man?.converter ?? null,
      match: man?.match ?? (typeof opened[0].doc?.match === 'string' ? opened[0].doc.match : stem),
      map: man?.map ?? first.map,
      mode: man?.mode ?? first.mode,
      started: man?.started ?? (first.started !== null ? new Date(first.started * 1000).toISOString() : null),
      extensions: { ...man?.extensions, '3dheat/same-match': report },
    },
    members,
  );
  onProgress(1);
  return { file, report };
}

/** Whether `c` is the first recording's person column: the others' is written into it. */
const i0 = (roles: TableFacts['roles'][], c: string) => roles[0].person === c;

let labelCache: { f: TableFacts; label: string | null } | null = null;
/** The one match name of the first recording, for a match column that is not its session. */
function matchLabel(f: TableFacts, known: string | null): string | null {
  if (known === null) return null;
  if (labelCache?.f !== f) {
    const l = f.session?.labels.filter(Boolean) ?? [];
    labelCache = { f, label: l.length === 1 ? l[0] : null };
  }
  return labelCache.label;
}

/** The first recording's match document, with the kills only others saw and who recorded what. */
function mergeDocs(docs: (Record<string, unknown> | null)[], names: Map<string, string>[], times: TimeMap[], report: MergeReport): Record<string, unknown> | null {
  if (!docs[0]) return null;
  const out: Record<string, unknown> = { ...docs[0], recordings: report.recordings };
  interface Kill {
    time: number;
    victim: string;
    [k: string]: unknown;
  }
  const isKill = (k: unknown): k is Kill => !!k && typeof k === 'object' && typeof (k as Kill).time === 'number' && typeof (k as Kill).victim === 'string';
  if (Array.isArray(out.kills)) {
    const kills = (out.kills as unknown[]).slice();
    docs.forEach((d, i) => {
      if (i === 0 || !Array.isArray(d?.kills)) return;
      for (const k of d.kills as unknown[]) {
        if (!isKill(k)) continue;
        const t = times[i].of(k.time);
        const victim = names[i].get(k.victim) ?? k.victim;
        if (kills.some((x) => isKill(x) && Math.abs(x.time - t) <= 2 && normName(x.victim) === normName(victim))) continue;
        kills.push({ ...k, time: Number(t.toFixed(3)), victim, ...(typeof k.killer === 'string' ? { killer: names[i].get(k.killer) ?? k.killer } : {}) });
      }
    });
    out.kills = kills.sort((x, y) => (isKill(x) && isKill(y) ? x.time - y.time : 0));
  }
  if (Array.isArray(out.players)) {
    const have = new Set((out.players as { name?: unknown }[]).map((p) => (typeof p?.name === 'string' ? normName(p.name) : '')));
    const more: unknown[] = [];
    docs.forEach((d, i) => {
      if (i === 0 || !Array.isArray(d?.players)) return;
      for (const p of d.players as { name?: unknown }[]) {
        if (typeof p?.name !== 'string' || !p.name.trim()) continue;
        const n = names[i].get(p.name) ?? p.name;
        if (have.has(normName(n))) continue;
        have.add(normName(n));
        more.push({ ...p, name: n, own: false });
      }
    });
    out.players = [...(out.players as unknown[]), ...more];
  }
  return out;
}

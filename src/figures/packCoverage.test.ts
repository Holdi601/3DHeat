/**
 * Model pack coverage over real recordings (kept local, never committed): for every game, which of the units in its
 * recordings are drawn as the game's own pack model, as another game's pack model, as a built-in figure, or with no
 * figure at all, weighted by the rows they fill, and why each gap is one. Units are resolved by the page's own code
 * (`installModelPackIndex`, the unit catalogues, `FigureReplay.kindOf`) over the packs and catalogues the servers
 * would hand out (`packIndexFiles.ts`), one table a recording, as the page sees it.
 *
 * `PACK_COVERAGE=<config.json>`; skipped without it. The config:
 *
 *   { "levels": "<levels folder>", "out": "<report.json>",
 *     "sources": [ { "game": "<pack game>", "index": ["<3dheat-index.jsonl.gz>", ...] },
 *                  { "game": "...", "parquet": { "dir": "...", "match": "<file regex>", "limit": N } },
 *                  { "game": "...", "ocap": { "dir": "...", "match": "<file regex>", "limit": N } } ] }
 *
 * `index`: the mass analysis' index (`tools/3dheat-summarize.mjs`), a unit by its first name, its rows estimated
 * from its presence in the match. `parquet`, `ocap`: the tables themselves, every row with a name or type.
 *
 * A gap's reason is read from the unit's names (its type words name no particular model): `pack-unit-unused` (the pack has the unit, the resolver does not draw it), `alias-mismatch` (a pack
 * unit has the name under another spelling), `file-missing` (indexed, its file not written: a failed extraction),
 * `not-exported` (the game's catalogue knows the unit, its pack has no model), `unknown` (neither knows it).
 *
 *   PACK_COVERAGE=config.json npx vitest run src/figures/packCoverage.test.ts
 */
import { describe, expect, it } from 'vitest';
import { appendFileSync, existsSync, openAsBlob, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parquetMetadataAsync, parquetRead, type AsyncBuffer } from 'hyparquet';
import { COMPRESSORS } from '../data/parquetCodecs';
import { parseOcap } from '../data/ocap';
import type { Dataset } from '../state/types';
import { ALIASES, CATALOG, FIGURES } from './catalog';
import { installModelPackIndex, packGameOf } from './figurepack';
import { modelGameOf } from './modelChoice';
import type { ModelPackIndex, ModelPackUnit } from './modelpack';
import { catalogIndexItem, packEntryServable, packGameName, packIndexUnit, type PackFileEntry } from './packIndexFiles';
import { FigureReplay, NAME_COLUMN, TYPE_COLUMN } from './replay';
import { HERO_COLUMN } from './match';
import { installUnitCatalogs, lendCatalogModels, type UnitCatalogIndex } from './unitcatalog';

const CONFIG = process.env.PACK_COVERAGE ?? '';
/** Progress lines, also to `<out>.log` as they come (vitest shows a test's output only at its end). */
let logFile = '';
const say = (line: string) => {
  console.log(line);
  if (logFile) appendFileSync(logFile, `${line}\n`);
};

interface Source {
  game: string;
  index?: string[];
  parquet?: { dir: string; match?: string; limit?: number };
  ocap?: { dir: string; match?: string; limit?: number };
}
interface Config {
  levels: string;
  out?: string;
  sources: Source[];
}

/** One recording's units: the columns, and per distinct value tuple its rows and units. */
interface Table {
  cols: string[];
  tuples: Map<string, { values: string[]; rows: number; units: number }>;
}

export type Drawn = 'own' | 'cross' | 'builtin' | 'none';

export interface GameCoverage {
  game: string;
  files: number;
  rows: Record<Drawn, number>;
  units: Record<Drawn, number>;
  /** Distinct unit keys per outcome. */
  keys: Record<Drawn, number>;
  gaps: { key: string; rows: number; units: number; drawnAs: string; outcome: Drawn; reason: string }[];
}

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '');
const zero = (): Record<Drawn, number> => ({ own: 0, cross: 0, builtin: 0, none: 0 });

/** A table of category columns, a row per tuple, as `FigureReplay` reads a recording. */
function datasetOf(t: Table): { d: Dataset; rows: { values: string[]; rows: number; units: number }[] } {
  const rows = [...t.tuples.values()];
  const attrs = t.cols.map((name, ci) => {
    const cats: string[] = [];
    const ix = new Map<string, number>();
    const data = new Uint32Array(rows.length);
    rows.forEach((r, i) => {
      const v = r.values[ci] ?? '';
      let k = ix.get(v);
      if (k === undefined) ix.set(v, (k = cats.push(v) - 1));
      data[i] = k;
    });
    return { name, kind: 'category', data, min: 0, max: Math.max(0, cats.length - 1), categories: cats };
  });
  return { d: { attrs, count: rows.length, teamLabels: [] } as unknown as Dataset, rows };
}

function addTuple(t: Table, values: string[], rows: number, units: number): void {
  const key = values.join('\u0001');
  const had = t.tuples.get(key);
  if (had) {
    had.rows += rows;
    had.units += units;
  } else t.tuples.set(key, { values, rows, units });
}

const wanted = (c: string) => NAME_COLUMN.test(c.trim()) || TYPE_COLUMN.test(c.trim()) || HERO_COLUMN.test(c.trim());
const ID_COLUMN = /^(entity|unit|player|id|steamid)$/i;

/** The mass index's matches: a table each, a unit by its first name (or its types, where it has no name). */
function* indexTables(path: string, seen: Set<string>): Generator<Table> {
  const text = gunzipSync(readFileSync(path)).toString('utf8');
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const head = (JSON.parse(line) as { head?: { id?: string; rows?: number; vehicles?: { key: string; label?: string; units?: number; presence?: number }[] } }).head;
    // A match in two indexes (a local copy and the share's) counts once.
    if (head?.id) {
      if (seen.has(head.id)) continue;
      seen.add(head.id);
    }
    const vs = head?.vehicles ?? [];
    if (!vs.length) continue;
    const weight = vs.reduce((s, v) => s + (v.presence ?? 0) + (v.units ?? 1), 0) || 1;
    const t: Table = { cols: ['name', 'type'], tuples: new Map() };
    for (const v of vs) {
      if (!v.key) continue;
      const rows = ((head?.rows ?? 0) * ((v.presence ?? 0) + (v.units ?? 1))) / weight;
      // A unit without a name is keyed by its types joined ("Air+FixedWing").
      const typesOnly = v.key.includes('+') && (v.label ?? v.key) === v.key;
      addTuple(t, typesOnly ? ['', v.key] : [v.key, ''], rows, v.units ?? 1);
    }
    yield t;
  }
}

function listFiles(dir: string, match: string | undefined, limit: number | undefined): string[] {
  const re = new RegExp(match ?? '.');
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (limit && out.length >= limit) return;
      if (e.isDirectory()) walk(`${d}/${e.name}`);
      else if (re.test(e.name)) out.push(`${d}/${e.name}`);
    }
  };
  walk(dir);
  return out;
}

async function parquetTable(path: string): Promise<Table | null> {
  const blob = await openAsBlob(path);
  const file: AsyncBuffer = { byteLength: blob.size, slice: (s, e) => blob.slice(s, e ?? blob.size).arrayBuffer() };
  const metadata = await parquetMetadataAsync(file);
  const top = metadata.schema.slice(1).filter((s) => !s.num_children).map((s) => s.name);
  const cols = top.filter(wanted);
  if (!cols.length) return null;
  const id = top.find((c) => ID_COLUMN.test(c));
  const data = new Map<string, ArrayLike<unknown>[]>();
  await parquetRead({
    file,
    metadata,
    columns: id ? [...cols, id] : cols,
    compressors: COMPRESSORS,
    onChunk: (chunk) => {
      let l = data.get(chunk.columnName);
      if (!l) data.set(chunk.columnName, (l = []));
      l[chunk.rowStart] = chunk.columnData as ArrayLike<unknown>;
    },
  });
  const flat = (c: string): unknown[] => {
    const out: unknown[] = [];
    for (const part of data.get(c) ?? []) if (part) for (let i = 0; i < part.length; i++) out.push(part[i]);
    return out;
  };
  const columns = cols.map(flat);
  const ids = id ? flat(id) : null;
  const n = Number(metadata.num_rows);
  const t: Table = { cols, tuples: new Map() };
  const unitsOf = new Map<string, Set<string>>();
  const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));
  for (let r = 0; r < n; r++) {
    const values = columns.map((c) => str(c[r]));
    if (!values.some(Boolean)) continue;
    addTuple(t, values, 1, 0);
    if (ids) {
      const k = values.join('\u0001');
      let s = unitsOf.get(k);
      if (!s) unitsOf.set(k, (s = new Set()));
      s.add(str(ids[r]));
    }
  }
  for (const [k, s] of unitsOf) t.tuples.get(k)!.units = s.size;
  return t;
}

async function ocapTable(path: string): Promise<Table | null> {
  const blob = await openAsBlob(path);
  const raw = Buffer.from(await blob.arrayBuffer());
  const text = (raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw).toString('utf8');
  const o = parseOcap(text, path);
  const pick = o.columns.map((c, i) => (!o.numeric[i] && wanted(c) ? i : -1)).filter((i) => i >= 0);
  if (!pick.length) return null;
  const idCol = o.columns.findIndex((c) => ID_COLUMN.test(c));
  const t: Table = { cols: pick.map((i) => o.columns[i]), tuples: new Map() };
  const unitsOf = new Map<string, Set<string>>();
  for (let r = 0; r < o.rows; r++) {
    const values = pick.map((i) => String((o.data[i] as string[])[r] ?? ''));
    if (!values.some(Boolean)) continue;
    addTuple(t, values, 1, 0);
    if (idCol >= 0) {
      const k = values.join('\u0001');
      let s = unitsOf.get(k);
      if (!s) unitsOf.set(k, (s = new Set()));
      s.add(String((o.data[idCol] as ArrayLike<unknown>)[r]));
    }
  }
  for (const [k, s] of unitsOf) t.tuples.get(k)!.units = s.size;
  return t;
}

/** The packs and catalogues in a levels folder, as the servers hand them out. */
function readPacks(levels: string) {
  const dir = `${levels}/model-packs`;
  const index: ModelPackIndex = { version: 1, packs: [] };
  const raw = new Map<string, { dir: string; units: Record<string, PackFileEntry> }>();
  for (const g of readdirSync(dir).sort()) {
    const p = `${dir}/${g}/model-pack.json`;
    if (!existsSync(p)) continue;
    const pack = JSON.parse(readFileSync(p, 'utf8')) as { format?: string; version?: number; game?: string; units?: Record<string, PackFileEntry> };
    if (pack?.format !== '3dheat-model-pack' || pack.version !== 1 || typeof pack.units !== 'object') continue;
    const game = packGameName(pack.game);
    const units: Record<string, ModelPackUnit> = {};
    for (const [id, e] of Object.entries(pack.units)) if (packEntryServable(e)) units[id.toLowerCase()] = { tag: id, ...packIndexUnit(e) };
    index.packs.push({ game, units });
    raw.set(game, { dir: `${dir}/${g}`, units: pack.units });
  }
  const catalogs: UnitCatalogIndex = { version: 1, games: [] };
  const catalogItems = new Map<string, Record<string, unknown>[]>();
  for (const g of readdirSync(levels).sort()) {
    const p = `${levels}/${g}/catalog.json`;
    if (!existsSync(p)) continue;
    try {
      const doc = JSON.parse(readFileSync(p, 'utf8')) as { format?: string; version?: number; game?: string; items?: Record<string, unknown>[] };
      if (doc?.format !== '3dheat-catalog' || doc.version !== 1 || !Array.isArray(doc.items)) continue;
      const game = String(doc.game ?? g);
      catalogs.games.push({ game, items: doc.items.map((it) => catalogIndexItem(it)).filter((it): it is NonNullable<typeof it> => it !== null) });
      catalogItems.set(game, doc.items);
    } catch {
      // A catalogue that does not read is left out, as the server does.
    }
  }
  return { index, raw, catalogs, catalogItems };
}

/** Why a unit of `game`'s recordings is not drawn as its own pack's model. */
function reasoner(game: string, raw: Map<string, { dir: string; units: Record<string, PackFileEntry> }>, catalogItems: Map<string, Record<string, unknown>[]>) {
  const pack = raw.get(game);
  const ids = new Map<string, string>();
  const names = new Map<string, string>();
  const missing = new Set<string>();
  for (const [id, e] of Object.entries(pack?.units ?? {})) {
    const own = id.toLowerCase();
    for (const a of [id, ...(Array.isArray(e.aliases) ? e.aliases : [])]) if (typeof a === 'string') ids.set(a.toLowerCase(), own);
    const ex = e as Record<string, unknown>;
    for (const n of [id, e.name, e.key, ex.displayName, ...(Array.isArray(e.names) ? e.names : []), ...(Array.isArray(e.aliases) ? e.aliases : [])])
      if (typeof n === 'string' && norm(n) && !names.has(norm(n))) names.set(norm(n), own);
    if (pack && (typeof e.file !== 'string' || !existsSync(`${pack.dir}/${e.file}`))) missing.add(own);
  }
  const cat = new Set<string>();
  for (const it of catalogItems.get(game) ?? [])
    for (const n of [it.id, it.name, it.key, it.short, ...(Array.isArray(it.names) ? it.names : [])]) if (typeof n === 'string' && norm(n)) cat.add(norm(n));
  return (values: string[]): string => {
    if (!pack) return 'no-pack';
    for (const v of values) {
      const id = ids.get(v.trim().toLowerCase());
      if (id) return missing.has(id) ? `file-missing:${id}` : `pack-unit-unused:${id}`;
    }
    for (const v of values) {
      const id = names.get(norm(v));
      if (id) return missing.has(id) ? `file-missing:${id}` : `alias-mismatch:${id}`;
    }
    for (const v of values) if (norm(v) && cat.has(norm(v))) return 'not-exported';
    return 'unknown';
  };
}

/** The coverage of one game's tables. */
export function coverageOf(game: string, tables: Iterable<Table>, why: (values: string[]) => string, progress?: (files: number) => void): GameCoverage {
  const out: GameCoverage = { game, files: 0, rows: zero(), units: zero(), keys: zero(), gaps: [] };
  const gaps = new Map<string, GameCoverage['gaps'][number]>();
  const keys: Record<Drawn, Set<string>> = { own: new Set(), cross: new Set(), builtin: new Set(), none: new Set() };
  // A unit's figure hangs only on its names and types and the game the recording is of (`kindOf`): worked out once.
  const memo = new Map<string, string | null>();
  for (const t of tables) {
    if (++out.files % 1000 === 0) progress?.(out.files);
    const { d, rows } = datasetOf(t);
    const nameCols = t.cols.map((c, i) => (NAME_COLUMN.test(c.trim()) || HERO_COLUMN.test(c.trim()) ? i : -1)).filter((i) => i >= 0);
    const of = packGameOf(new Set(rows.flatMap((r) => nameCols.map((i) => r.values[i]).filter(Boolean)))) ?? '';
    let fr: FigureReplay | null = null;
    rows.forEach((r, i) => {
      const mk = `${of}\u0002${t.cols.join('\u0001')}\u0002${r.values.join('\u0001')}`;
      let kind = memo.get(mk);
      if (kind === undefined) {
        fr ??= new FigureReplay();
        memo.set(mk, (kind = fr.kindOf(d, i)));
      }
      const g = kind ? modelGameOf(kind) : null;
      const outcome: Drawn = !kind ? 'none' : !g ? 'builtin' : g === game ? 'own' : 'cross';
      out.rows[outcome] += r.rows;
      out.units[outcome] += r.units;
      // One entity's own number ("npc_dota_creep #939") is no other unit: grouped by the name without it.
      const key = r.values.filter(Boolean).map((v) => v.replace(/\s*#\d+$/, '')).join(' | ');
      keys[outcome].add(key);
      if (outcome === 'own') return;
      const gk = `${key}\u0002${outcome}`;
      const had = gaps.get(gk);
      if (had) {
        had.rows += r.rows;
        had.units += r.units;
      } else gaps.set(gk, { key, rows: r.rows, units: r.units, drawnAs: kind ?? '', outcome, reason: why(nameCols.length ? nameCols.map((i) => r.values[i]) : r.values) });
    });
  }
  for (const k of Object.keys(keys) as Drawn[]) out.keys[k] = keys[k].size;
  out.gaps = [...gaps.values()].sort((a, b) => b.rows - a.rows);
  return out;
}

describe.skipIf(!CONFIG)('model pack coverage over real recordings', () => {
  it('reports per game what is drawn as a pack model', async () => {
    const cfg = JSON.parse(readFileSync(CONFIG, 'utf8')) as Config;
    logFile = cfg.out ? `${cfg.out}.log` : '';
    const t0 = performance.now();
    const at = () => `${((performance.now() - t0) / 1000).toFixed(0)} s`;
    const { index, raw, catalogs, catalogItems } = readPacks(cfg.levels);
    installModelPackIndex(CATALOG, index, FIGURES, ALIASES);
    installUnitCatalogs(catalogs);
    lendCatalogModels(catalogs, index, ALIASES);
    say(`packs and catalogues installed (${index.packs.length} packs), ${at()}`);
    const report: GameCoverage[] = [];
    for (const s of cfg.sources) {
      const tables: Table[] = [];
      const seen = new Set<string>();
      for (const p of s.index ?? []) if (existsSync(p)) for (const t of indexTables(p, seen)) tables.push(t);
      for (const [spec, read] of [
        [s.parquet, parquetTable],
        [s.ocap, ocapTable],
      ] as const) {
        if (!spec) continue;
        const files = listFiles(spec.dir, spec.match, spec.limit);
        for (const [i, f] of files.entries()) {
          try {
            const t = await read(f);
            if (t) tables.push(t);
          } catch (e) {
            say(`  skipped ${f}: ${e instanceof Error ? e.message : e}`);
          }
          if (i % 20 === 19) say(`  ${s.game}: ${i + 1}/${files.length} files read, ${at()}`);
        }
      }
      say(`${s.game}: ${tables.length} tables read, ${at()}`);
      const c = coverageOf(s.game, tables, reasoner(s.game, raw, catalogItems), (n) => say(`  ${s.game}: ${n} tables resolved, ${at()}`));
      report.push(c);
      const all = c.rows.own + c.rows.cross + c.rows.builtin + c.rows.none || 1;
      const pc = (n: number) => `${((100 * n) / all).toFixed(1)}%`;
      say(`${s.game}: ${c.files} files, rows own ${pc(c.rows.own)} cross ${pc(c.rows.cross)} built-in ${pc(c.rows.builtin)} none ${pc(c.rows.none)}; keys own ${c.keys.own} cross ${c.keys.cross} built-in ${c.keys.builtin} none ${c.keys.none}`);
      for (const g of c.gaps.slice(0, 15)) say(`   ${pc(g.rows).padStart(6)} ${g.outcome.padEnd(7)} ${g.key.slice(0, 50).padEnd(50)} ${g.reason}  -> ${g.drawnAs}`);
      // Written after each game, so a long run keeps what it has.
      if (cfg.out) writeFileSync(cfg.out, JSON.stringify({ at: new Date().toISOString(), games: report }, null, 1));
    }
    expect(report.length).toBe(cfg.sources.length);
  }, 3_600_000);
});

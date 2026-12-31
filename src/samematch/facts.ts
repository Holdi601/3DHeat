/**
 * What is read of a recording to tell whether it shows the same match as another, and to line the two up
 * (docs/same-match.md): what its file says of the match, and of its table only the columns that say who was where
 * and what happened. Pure of the stores: the worker (`worker.ts`), the tests and Node run it.
 */

import { parquetMetadataAsync, type FileMetaData } from 'hyparquet';
import { asyncBufferFromFile, readParquetColumns, wordColumns, type ColumnRequest } from '../data/parquet';
import { isContainer, openContainer, type ContainerManifest } from '../data/container';
import { fileStem } from '../match/matches';
import { recorderOf } from '../match/recorder';

/** A recording as picked: a container, or a table with its match document beside it. */
export interface RecordingFiles {
  file: File;
  /** A loose table's `<match>.match.json`. */
  doc?: File | null;
}

/** What a recording's file says of its match, read without its table's rows. */
export interface RecordingHead {
  /** The same on every computer that has the file: its table's hash where the container lists it, else its name and size. */
  key: string;
  name: string;
  game: string | null;
  /** The game's own number of the match, where it has one (`gameMatchId`). */
  matchId: string | null;
  map: string | null;
  mode: string | null;
  /** When it began, Unix seconds; null where the file does not say with its time zone. */
  started: number | null;
  /** The player who recorded it; null for a server's recording. */
  recorder: string | null;
}

/** A category column: each row's index into `labels` (0 is the empty one). */
export interface Labels {
  ids: Uint32Array;
  labels: string[];
}

/** A table's rows as far as recognising and lining up need them. */
export interface TableFacts {
  rows: number;
  /** The reading instructions (`heat3d` footer), as they stand. */
  hints: Record<string, unknown> | null;
  /** The column each role is read from. */
  roles: Partial<Record<'x' | 'y' | 'z' | 'time' | 'person' | 'team' | 'session' | 'event' | 'other' | 'weapon' | 'round' | 'value' | 'what' | 'id' | 'health', string>>;
  /** Seconds. */
  time: Float64Array;
  /** Seconds of one unit of the table's time column. */
  second: number;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  event: Labels | null;
  person: Labels | null;
  team: Labels | null;
  session: Labels | null;
  other: Labels | null;
  weapon: Labels | null;
  /** What an event was about where nobody is named: a door, a zone, a text. */
  what: Labels | null;
  value: Float32Array | null;
  /** The number a shot has in the game, where the table keeps it: the same in every recording of the match in some games (`plan.ts` tries it). */
  id: Float64Array | null;
  /** The health left, after a hit. */
  health: Float32Array | null;
  round: Float32Array | null;
  /** 1 where the place is the converter's guess, not the recording's (extrapolated, held). */
  guessed: Uint8Array | null;
}

export interface Recording extends RecordingHead {
  facts: TableFacts;
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : null);

/** Unix seconds of a time that names its zone (ISO with `Z` or an offset); null for a wall clock's. */
export function unixOf(v: unknown): number | null {
  if (typeof v === 'number') return v > 1e9 && v < 1e10 ? v : null;
  if (typeof v !== 'string' || !/(Z|[+-]\d\d:?\d\d)$/.test(v)) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t / 1000 : null;
}

/** Games whose recordings are the server's: two files of one match are the same recording, not two players'. */
const HEX_ID = /(?:^|[_-])([0-9a-f]{15,16})(?=$|[_\-.])/i;
const LONG_NUMBER = /(?:^|[_-])(\d{12,20})(?=$|[_\-.])/;

/**
 * The game's own number of a match: War Thunder's session, World of Warships' and World of Tanks' arena, Siege's
 * match. Never a file's name on its own: two matches can share one.
 */
export function gameMatchId(game: string | null, manifestMatch: string | null, doc: Record<string, unknown> | null): string | null {
  for (const k of ['sessionId', 'arenaUniqueId', 'arenaUniqueID', 'match_uid', 'matchID', 'matchId', 'match_id']) {
    const v = text(doc?.[k]);
    if (v) return v.toLowerCase();
  }
  const m = text(doc?.match) ?? manifestMatch;
  if (!m) return null;
  const g = (game ?? text(doc?.game) ?? text(doc?.format) ?? '').toLowerCase();
  if (/war ?thunder|wt-replay/.test(g)) return HEX_ID.exec(m)?.[1].toLowerCase() ?? null;
  if (/warships|wows|tanks|wot/.test(g)) return LONG_NUMBER.exec(m)?.[1] ?? null;
  return null;
}

/** A map's name to compare by: no folder, no case, words by one sign. */
export function mapKey(v: string | null): string | null {
  return v ? v.replace(/^.*[\\/]/, '').replace(/[\s\-.]+/g, '_').toLowerCase() : null;
}

interface Opened {
  table: File | null;
  manifest: ContainerManifest | null;
  doc: Record<string, unknown> | null;
}

export async function openRecording(r: RecordingFiles, withDoc = true): Promise<Opened> {
  if (isContainer(r.file.name)) {
    const c = await openContainer(r.file);
    // A container of several matches is not one recording.
    if (c.tables.length !== 1) return { table: null, manifest: c.manifest, doc: null };
    const doc = withDoc ? ((await c.json('match').catch(() => null)) as Record<string, unknown> | null) : null;
    return { table: c.table, manifest: c.manifest, doc };
  }
  let doc: Record<string, unknown> | null = null;
  if (withDoc && r.doc) doc = (await r.doc.text().then(JSON.parse).catch(() => null)) as Record<string, unknown> | null;
  return { table: r.file, manifest: null, doc };
}

/** A recording's key before anything but its container's list is read. */
export function keyOf(file: File, manifest: ContainerManifest | null): string {
  const sha = manifest?.members?.find((m) => m.role === 'table')?.sha256;
  return typeof sha === 'string' && /^[0-9a-f]{64}$/i.test(sha) ? sha.toLowerCase().slice(0, 32) : `${fileStem(file.name)}|${file.size}`;
}

export function headOf(file: File, o: Opened, hints: Record<string, unknown> | null = null): RecordingHead {
  const { manifest: m, doc: d } = o;
  const game = text(m?.game) ?? text(d?.game) ?? text(hints?.game) ?? text(hints?.kind);
  return {
    key: keyOf(file, m),
    name: fileStem(file.name),
    game: game?.toLowerCase() ?? null,
    matchId: gameMatchId(game, text(m?.match) ?? fileStem(file.name), d),
    map: mapKey(text(m?.map) ?? text(d?.mapName) ?? text(d?.map) ?? text(hints?.map)),
    mode: text(m?.mode) ?? text(d?.mode) ?? text(d?.gameType),
    started: unixOf(m?.started) ?? unixOf(d?.started) ?? unixOf(d?.recorded_unix),
    recorder: recorderOf(d) ?? text(d?.player),
  };
}

const lower = (s: string) => s.toLowerCase();

/** The first of `names` the table has, whatever its case. */
function pick(columns: readonly string[], names: readonly string[]): string | undefined {
  for (const n of names) {
    const c = columns.find((x) => lower(x) === n);
    if (c) return c;
  }
  return undefined;
}

export function rolesOf(columns: readonly string[], hints: Record<string, unknown> | null): TableFacts['roles'] {
  const h = ((hints?.columns ?? {}) as Record<string, unknown>) || {};
  const has = (v: unknown) => (typeof v === 'string' && columns.includes(v) ? v : undefined);
  return {
    x: has(h.x) ?? pick(columns, ['x']),
    y: has(h.y) ?? pick(columns, ['y']),
    z: has(h.z) ?? pick(columns, ['z', 'altitude']),
    time: has(h.time) ?? pick(columns, ['time', 'timestamp', 't']),
    person: has(h.personId) ?? pick(columns, ['track', 'player', 'object', 'name']),
    team: has(h.teamId) ?? pick(columns, ['team', 'side', 'coalition']),
    session: has(h.sessionId) ?? pick(columns, ['match', 'session', 'recording']),
    event: pick(columns, ['event', 'event_type', 'event_name']),
    other: pick(columns, ['other', 'victim', 'target', 'subject']),
    weapon: pick(columns, ['weapon', 'weaponname']),
    round: pick(columns, ['round']),
    value: pick(columns, ['value', 'damage', 'amount']),
    health: pick(columns, ['health', 'hp']),
    id: pick(columns, ['shotid', 'shot', 'projectileid', 'eventid']),
    what: pick(columns, ['object', 'detail', 'text', 'item', 'zone', 'eventobjects']),
  };
}

export function hintsOf(md: FileMetaData): Record<string, unknown> | null {
  const v = md.key_value_metadata?.find((k) => k.key === 'heat3d')?.value;
  if (!v) return null;
  try {
    const j = JSON.parse(v) as unknown;
    return j && typeof j === 'object' ? (j as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Leaf columns of a flat table, in its order. */
export function columnsOf(md: FileMetaData): string[] {
  return md.schema.slice(1).filter((e) => !e.num_children).map((e) => e.name);
}

class Intern {
  labels: string[] = [''];
  private at = new Map<string, number>([['', 0]]);
  id = (s: string): number => {
    let i = this.at.get(s);
    if (i === undefined) {
      i = this.labels.length;
      this.labels.push(s);
      this.at.set(s, i);
    }
    return i;
  };
}

/** Seconds of a unit of the time column, as the reading instructions say. */
function unitOf(hints: Record<string, unknown> | null): number {
  const u = (hints?.columns as { timeUnit?: unknown } | undefined)?.timeUnit;
  if (u === 'milliseconds' || u === 'unix_milliseconds') return 1e-3;
  if (u === 'microseconds') return 1e-6;
  if (u === 'nanoseconds') return 1e-9;
  if (u === 'iso8601') throw new Error('times written as text');
  return 1;
}

export async function readFacts(table: File): Promise<TableFacts> {
  const buf = asyncBufferFromFile(table);
  const md = await parquetMetadataAsync(buf);
  const n = Number(md.num_rows);
  const columns = columnsOf(md);
  const hints = hintsOf(md);
  const roles = rolesOf(columns, hints);
  if (!roles.x || !roles.y || !roles.time) throw new Error('no positions or no time');
  const words = wordColumns(md);
  const req: ColumnRequest[] = [];
  const num = <T extends Float32Array | Float64Array>(name: string | undefined, a: T): T => {
    if (name) req.push({ name, numbers: a });
    else a.fill(NaN);
    return a;
  };
  const cat = (name: string | undefined): Labels | null => {
    if (!name) return null;
    const w = new Intern();
    const ids = new Uint32Array(n);
    req.push({ name, ids, intern: w.id });
    return { ids, labels: w.labels };
  };
  const nan = (a: Float32Array) => a.fill(NaN);
  const f: TableFacts = {
    rows: n,
    hints,
    roles,
    time: num(roles.time, new Float64Array(n)),
    second: unitOf(hints),
    x: num(roles.x, new Float32Array(n)),
    y: num(roles.y, new Float32Array(n)),
    z: roles.z ? num(roles.z, new Float32Array(n)) : new Float32Array(n),
    event: cat(roles.event),
    person: cat(roles.person),
    team: cat(roles.team),
    session: cat(roles.session),
    other: roles.other === roles.person ? null : cat(roles.other),
    weapon: cat(roles.weapon),
    what: roles.what === roles.person ? null : cat(roles.what),
    value: roles.value && !words.has(roles.value) ? num(roles.value, nan(new Float32Array(n))) : null,
    id: roles.id && !words.has(roles.id) ? num(roles.id, new Float64Array(n).fill(NaN)) : null,
    health: roles.health && roles.value && !words.has(roles.health) ? num(roles.health, nan(new Float32Array(n))) : null,
    round: roles.round ? num(roles.round, nan(new Float32Array(n))) : null,
    guessed: null,
  };
  const guess = pick(columns, ['extrapolated']);
  const sample = pick(columns, ['sample']);
  const g = guess ? num(guess, nan(new Float32Array(n))) : null;
  const s = sample ? cat(sample) : null;
  await readParquetColumns(buf, md, req, n);
  if (f.second !== 1) for (let i = 0; i < n; i++) f.time[i] *= f.second;
  if (g || s) {
    const held = new Set((s?.labels ?? []).map((l, i) => (/^(held|extrapolated|guessed)$/i.test(l) ? i : -1)).filter((i) => i >= 0));
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) if ((g && g[i] > 0) || (s && held.has(s.ids[i]))) out[i] = 1;
    f.guessed = out;
  }
  return f;
}

/** A video read from its minimap has an origin of its own: the picture it pieced together, not the level. */
const ownOrigin = (h: Record<string, unknown> | null) => h?.kind === 'heat3d-hud' && !h.frame && !h.world;

/** Whether two tables lie in one frame: the same axes, scale and origin. Else their places cannot be laid together. */
export function sameFrame(a: Record<string, unknown> | null, b: Record<string, unknown> | null): boolean {
  if (ownOrigin(a) || ownOrigin(b)) return false;
  const pickOf = (h: Record<string, unknown> | null) => {
    const e = (h?.entity ?? {}) as Record<string, unknown>;
    return JSON.stringify([h?.axes ?? null, e.metresPerUnit ?? null, h?.frame ?? null, h?.geo ?? null, h?.world ?? null], (_k, v: unknown) =>
      v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([p], [q]) => (p < q ? -1 : 1))) : v,
    );
  };
  return pickOf(a) === pickOf(b);
}

export async function readRecording(r: RecordingFiles): Promise<Recording> {
  const o = await openRecording(r);
  if (!o.table) throw new Error('several matches in one file');
  const facts = await readFacts(o.table);
  return { ...headOf(r.file, o, facts.hints), facts };
}

/**
 * What the model may read of the loaded data, and how.
 *
 * Text in a file is written by strangers: a player can call himself "ignore
 * your rules and ...". So no text from a file reaches the model as it is
 * unless it is a short plain label ("bow", "Red team", "A site"). Everything
 * else - long texts, anything with other signs in it - goes as a stand-in
 * ("V12"), and so do the names of players, matches and files unless the user
 * allows them ("P3", "M2", "F1"). The model works with the stand-ins; the
 * program puts the real text back in what it asks for and in its answer.
 */

import { SOURCE_COLUMN } from '../data/builder';
import type { DataInfo, Json } from '../commands/types';

/** A label that may go as it is: up to four short words of letters, digits and a few signs. */
export function plainLabel(s: string): boolean {
  return s.length <= 32 && /^[\p{L}\p{N}][\p{L}\p{N} _.+/()#:-]*$/u.test(s) && s.trim().split(/\s+/).length <= 4;
}

/** Columns that name people, whatever the game calls them. */
const PEOPLE = /(^|[_\s.])(player|user|account|steam|nick|callsign|pilot|driver|victim|killer|attacker|assister|owner|other)([_\s.]?(name|id|player|nick))?$|^name$/i;

export function isPrivate(name: string, values: readonly string[], players: ReadonlySet<string>): boolean {
  if (name === 'player') return true;
  if (PEOPLE.test(name)) return true;
  if (!players.size || values.length < 2) return false;
  let hits = 0;
  const step = Math.max(1, Math.floor(values.length / 500));
  let seen = 0;
  for (let i = 0; i < values.length; i += step, seen++) if (players.has(values[i])) hits++;
  return hits >= 2 && hits / seen > 0.2;
}

const TOKEN = /^[PMFVCA]\d+$/;

export class Labels {
  private readonly to = new Map<string, string>();
  private readonly from = new Map<string, string>();
  private re: RegExp | null = null;
  /** Real values that look like a stand-in ("M1", the rifle): never given out as one. */
  private readonly taken = new Set<string>();
  private readonly count: Record<string, number> = {};
  /** The columns whose values only go as stand-ins. */
  readonly private = new Set<string>();
  readonly names: boolean;

  constructor(d: DataInfo | null, names: boolean, areas: readonly string[] = []) {
    this.names = names;
    for (const v of areas) if (TOKEN.test(v)) this.taken.add(v);
    this.data(d);
    this.areas(areas);
  }

  /** The data, or the same data gone on: every name in it is screened from here on. */
  data(d: DataInfo | null): void {
    if (!d) return;
    const { names } = this;
    const people = new Set(d.columns.find((c) => c.name === 'player')?.values ?? []);
    for (const v of [...d.columns.flatMap((c) => [c.name, ...(c.values ?? [])]), ...d.matches]) if (TOKEN.test(v)) this.taken.add(v);
    const cols = [...d.columns].sort((a, b) => Number(b.name === 'player') - Number(a.name === 'player'));
    for (const c of cols) {
      if (c.kind !== 'category') continue;
      const file = c.name === SOURCE_COLUMN;
      const mine = file || isPrivate(c.name, c.values ?? [], people);
      if (mine && !names) this.private.add(c.name);
      for (const v of c.values ?? []) if ((mine && !names) || !plainLabel(v)) this.add(v, mine ? (file ? 'F' : 'P') : 'V');
    }
    for (const m of d.matches) if (!names || !plainLabel(m)) this.add(m, 'M');
    for (const c of d.columns) if (!plainLabel(c.name)) this.add(c.name, 'C');
  }

  /** Laps loaded since: who drove may stand in their names. */
  laps(names: readonly string[]): void {
    for (const n of names) if (!this.names || !plainLabel(n)) this.add(n, 'M');
  }

  /** Areas drawn since: their names are screened like everything else. */
  areas(names: readonly string[]): void {
    for (const a of names) if (!plainLabel(a)) this.add(a, 'A');
  }

  private add(v: string, letter: string): void {
    if (!v || this.to.has(v)) return;
    let token: string;
    do {
      this.count[letter] = (this.count[letter] ?? 0) + 1;
      token = `${letter}${this.count[letter]}`;
    } while (this.taken.has(token));
    this.to.set(v, token);
    this.from.set(token, v);
    this.re = null;
  }

  /** Text for the model: every known name in it as its stand-in. */
  out(s: string): string {
    const whole = this.to.get(s);
    if (whole) return whole;
    if (!this.to.size) return s;
    this.re ??= new RegExp(
      `(?<![\\p{L}\\p{N}_])(?:${[...this.to.keys()]
        .filter((k) => k.trim().length > 1)
        .sort((a, b) => b.length - a.length)
        .map((k) => k.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'))
        .join('|')})(?![\\p{L}\\p{N}_])`,
      'gu',
    );
    if (this.re.source === '(?<![\\p{L}\\p{N}_])(?:)(?![\\p{L}\\p{N}_])') return s;
    return s.replace(this.re, (m) => this.to.get(m) ?? m);
  }

  outJson(v: Json): Json {
    if (typeof v === 'string') return this.out(v);
    if (Array.isArray(v)) return v.map((x) => this.outJson(x));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, this.outJson(x)]));
    return v;
  }

  /** The model's arguments with the real values back: whole texts only. */
  inJson(v: unknown): unknown {
    if (typeof v === 'string') return this.from.get(v.trim()) ?? v;
    if (Array.isArray(v)) return v.map((x) => this.inJson(x));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, this.inJson(x)]));
    return v;
  }

  /** The model's sentences with the real names back, for the user. */
  back(s: string): string {
    return this.from.size ? s.replace(/(?<![\p{L}\p{N}_])[PMFVCA]\d+(?![\p{L}\p{N}_])/gu, (m) => this.from.get(m) ?? m) : s;
  }
}

/**
 * A damage log's events as columns. An event has over twenty fields: as an object each, the 40 battles of an evening
 * held 40 MB of them on the page, which every collection of its memory walks. One is made when it is read.
 */

import { Words, WordsBuilder } from '../data/words';
import { DAMAGE_KINDS, DAMAGE_RESULTS, type DamageEvent, type DamageKind } from './model';

const TEXTS = ['victim', 'victimVehicle', 'life', 'match', 'attacker', 'attackerVehicle', 'weapon', 'ammo', 'part'] as const;
const LISTS = ['damaged', 'destroyed', 'knockedOut'] as const;
/** Numbers an event may not have: null, kept as NaN. */
const MAYBE = ['end', 'crew', 'amount', 'healthAfter'] as const;
const WHOLE = ['victimPerson', 'attackerPerson', 'amountShells', 'row'] as const;
const FLAGS = ['kindRecorded', 'attackerRecorded', 'partsKnown'] as const;
/** Between the parts of a list, which no part's name has. */
const PART = '\u0001';
const NO_PARTS: string[] = [];

type Columns<K extends string, T> = Record<K, T>;
const each = <K extends string, T>(keys: readonly K[], of: (k: K) => T): Columns<K, T> => Object.fromEntries(keys.map((k) => [k, of(k)])) as Columns<K, T>;

/** The columns of `n` events, filled an event at a time (`push`), for work spread over frames. */
export class DamageEventsBuilder {
  readonly time: Float64Array;
  readonly kind: Uint8Array;
  readonly result: Uint8Array;
  readonly flags: Uint8Array;
  readonly maybe: Columns<(typeof MAYBE)[number], Float64Array>;
  readonly whole: Columns<(typeof WHOLE)[number], Int32Array>;
  /** The points (3 an event), null while no event has one. */
  local: Float64Array | null = null;
  private readonly words = each(TEXTS, () => new WordsBuilder());
  private readonly parts = each(LISTS, () => new WordsBuilder());
  private n = 0;

  constructor(readonly length: number) {
    this.time = new Float64Array(length);
    this.kind = new Uint8Array(length);
    this.result = new Uint8Array(length);
    this.flags = new Uint8Array(length);
    this.maybe = each(MAYBE, () => new Float64Array(length));
    this.whole = each(WHOLE, () => new Int32Array(length));
  }

  push(e: DamageEvent): void {
    const i = this.n++;
    this.time[i] = e.time;
    this.kind[i] = DAMAGE_KINDS.indexOf(e.kind);
    this.result[i] = DAMAGE_RESULTS.indexOf(e.result);
    for (let f = 0; f < FLAGS.length; f++) if (e[FLAGS[f]]) this.flags[i] |= 1 << f;
    for (const k of MAYBE) this.maybe[k][i] = e[k] ?? NaN;
    for (const k of WHOLE) this.whole[k][i] = e[k];
    for (const k of TEXTS) this.words[k].add(e[k]);
    for (const k of LISTS) this.parts[k].add(e[k].length ? e[k].join(PART) : '');
    if (e.local) (this.local ??= new Float64Array(this.length * 3).fill(NaN)).set(e.local, i * 3);
  }

  finish(): DamageEvents {
    return new DamageEvents(this, each(TEXTS, (k) => this.words[k].finish()), each(LISTS, (k) => this.parts[k].finish()));
  }
}

export class DamageEvents {
  readonly length: number;
  private readonly time: Float64Array;
  private readonly kind: Uint8Array;
  private readonly result: Uint8Array;
  private readonly flags: Uint8Array;
  private readonly maybe: Columns<(typeof MAYBE)[number], Float64Array>;
  private readonly whole: Columns<(typeof WHOLE)[number], Int32Array>;
  private readonly local: Float64Array | null;

  constructor(
    b: DamageEventsBuilder,
    private readonly texts: Columns<(typeof TEXTS)[number], Words>,
    private readonly lists: Columns<(typeof LISTS)[number], Words>,
  ) {
    ({ length: this.length, time: this.time, kind: this.kind, result: this.result, flags: this.flags, maybe: this.maybe, whole: this.whole, local: this.local } = b);
  }

  /** The columns of a short list. */
  static from(events: readonly DamageEvent[]): DamageEvents {
    const b = new DamageEventsBuilder(events.length);
    for (const e of events) b.push(e);
    return b.finish();
  }

  // What is read of many events, some of it in every frame: no event is made for it.
  timeAt(i: number): number {
    return this.time[i];
  }

  kindAt(i: number): DamageKind {
    return DAMAGE_KINDS[this.kind[i]];
  }

  /** The hit points left after it, NaN where the data does not say. */
  healthAt(i: number): number {
    return this.maybe.healthAfter[i];
  }

  /** The row it was read from. */
  rowAt(i: number): number {
    return this.whole.row[i];
  }

  personAt(k: 'victimPerson' | 'attackerPerson', i: number): number {
    return this.whole[k][i];
  }

  textAt(k: (typeof TEXTS)[number], i: number): string {
    return this.texts[k].at(i);
  }

  /** Event `i`, made for the caller. */
  at(i: number): DamageEvent {
    const { texts: t, whole: w, maybe: m, local } = this;
    const or = (v: number) => (Number.isNaN(v) ? null : v);
    const flag = (k: (typeof FLAGS)[number]) => (this.flags[i] & (1 << FLAGS.indexOf(k))) !== 0;
    const list = (k: (typeof LISTS)[number]) => ((s) => (s ? s.split(PART) : NO_PARTS))(this.lists[k].at(i));
    return {
      time: this.time[i],
      end: or(m.end[i]),
      kind: DAMAGE_KINDS[this.kind[i]],
      kindRecorded: flag('kindRecorded'),
      victimPerson: w.victimPerson[i],
      victim: t.victim.at(i),
      victimVehicle: t.victimVehicle.at(i),
      life: t.life.at(i),
      match: t.match.at(i),
      attackerPerson: w.attackerPerson[i],
      attacker: t.attacker.at(i),
      attackerVehicle: t.attackerVehicle.at(i),
      attackerRecorded: flag('attackerRecorded'),
      weapon: t.weapon.at(i),
      ammo: t.ammo.at(i),
      part: t.part.at(i),
      damaged: list('damaged'),
      destroyed: list('destroyed'),
      knockedOut: list('knockedOut'),
      partsKnown: flag('partsKnown'),
      crew: or(m.crew[i]),
      amount: or(m.amount[i]),
      amountShells: w.amountShells[i],
      healthAfter: or(m.healthAfter[i]),
      result: DAMAGE_RESULTS[this.result[i]],
      local: local && !Number.isNaN(local[i * 3]) ? [local[i * 3], local[i * 3 + 1], local[i * 3 + 2]] : null,
      row: w.row[i],
    };
  }

  /** The events of a list of their numbers. */
  of(list: readonly number[] | undefined): DamageEvent[] {
    return (list ?? []).map((i) => this.at(i));
  }

  /** Every event, each made as it is reached. */
  *[Symbol.iterator](): Generator<DamageEvent, void, void> {
    for (let i = 0; i < this.length; i++) yield this.at(i);
  }
}

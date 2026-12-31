/**
 * What box replay's extras read from a dataset: a track's name as people say
 * it, and the event rows - any category column named like Event, Events or
 * Event type, with a label - in time order. Worked out once per dataset.
 */

import { unitsPerMetreOf } from '../../data/worldUnits';
import { sortByKeySteps } from '../../data/sortSteps';
import type { Dataset } from '../../state/types';
import { idsFor, Words } from '../../data/words';
import { t } from '../../i18n';
import { rowsOf } from '../../state/lineage';
import { rowReader } from '../../data/packed';

const nameCache = new WeakMap<Dataset, (string | undefined)[]>();

/**
 * An OCAP map marker's name to read (`ocap.ts`: "marker <text or type> #M7"): the text its author wrote,
 * or its type in words ("mil_dot" -> "dot"). Null for any other label.
 */
export function markerWords(label: string): string | null {
  const m = /^marker (.+?)\s*#M\d+$/.exec(label);
  if (!m) return null;
  return /^[a-z]+(_\w+)+$/i.test(m[1]) ? m[1].replace(/^(hd|mil|loc|respawn)_/i, '').replace(/_+/g, ' ') : m[1];
}

/**
 * A track's name: its person label, with a Tacview id suffix (" #1a2") taken
 * off; a pilot and their aircraft read "Viper 1 (F-16C_50)".
 */
export function trackName(d: Dataset, person: number, row: number): string {
  // By track number, not by a key made for each call: an overlay of many matches has millions of tracks.
  let cache = nameCache.get(rowsOf(d));
  if (!cache) nameCache.set(rowsOf(d), (cache = []));
  const hit = cache[person];
  if (hit !== undefined) return hit;
  const label = d.personLabels[person] ?? String(person);
  // Without a pilot a Tacview object is "(T-90A) #1a2": the type alone.
  const bare = markerWords(label) ?? label.replace(/\s*#[0-9a-f]+$/i, '');
  const name = (/^\(([^()]*)\)$/.test(bare) ? bare.slice(1, -1) : bare) || label;
  cache[person] = name;
  void row;
  return name;
}

export interface EventRows {
  rows: Uint32Array;
  /** Each event's kind: the label, or its first word where the label is "Kind: text" (an ACMI event). */
  labels: Words;
  /** What the event says after its kind ("" for none): a message, a bookmark's note, a weapon's result. Same `ids` as `labels`. */
  texts: Words;
  /** The person each event is about. */
  persons: Int32Array;
}

/** Event `i` as its column says it: "Kind: text", or the kind alone. */
export function wholeEvent(ev: EventRows, i: number): string {
  const text = ev.texts.at(i);
  return text ? `${ev.labels.at(i)}: ${text}` : ev.labels.at(i);
}

const eventCache = new WeakMap<Dataset, EventRows | null>();

/** The events' kinds as numbers: `ids[i]` is event i's kind in `names`; `counts` how many events each has. */
export interface EventKinds {
  ids: Int32Array;
  names: string[];
  counts: Int32Array;
}

const kindsCache = new WeakMap<EventRows, EventKinds>();

/**
 * The kinds of the events by number, once a set of events: lists that filter by kind test a flag per event
 * rather than a set of strings (the events list of a battle went through hundreds of thousands).
 */
export function eventKinds(ev: EventRows): EventKinds {
  const g = eventKindsSteps(ev);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/** `eventKinds` in steps of `EVENT_STEP` events: 165 CS2 matches have millions of events, 45 ms whole (FB12-D1). */
export function* eventKindsSteps(ev: EventRows): Generator<void, EventKinds, void> {
  const hit = kindsCache.get(ev);
  if (hit) return hit;
  const at = new Map<string, number>();
  const ids = new Int32Array(ev.labels.length);
  const names: string[] = [];
  // Several words may be one kind ("Message: ..."): each word's kind looked up once, not once an event.
  const { ids: word, words } = ev.labels;
  const kindOf = new Int32Array(words.length).fill(-1);
  for (let i = 0; i < ids.length; i++) {
    if ((i & (EVENT_STEP - 1)) === EVENT_STEP - 1) yield;
    const w = word[i];
    let k = kindOf[w];
    if (k < 0) {
      const l = words[w];
      k = at.get(l) ?? -1;
      if (k < 0) {
        k = names.length;
        at.set(l, k);
        names.push(l);
      }
      kindOf[w] = k;
    }
    ids[i] = k;
  }
  const counts = new Int32Array(names.length);
  for (let i = 0; i < ids.length; i++) counts[ids[i]]++;
  const out = { ids, names, counts };
  kindsCache.set(ev, out);
  return out;
}

/**
 * Labels an event column uses for rows that are only samples (`unit`: a squadron's or torpedo's own sample, World of
 * Warships; `turret` and `aim`: where a gun points; `currency_3`: Deadlock's running count of a currency by its number, thousands a match;
 * `ability_object`: where something of an ability is).
 */
const NOT_EVENTS = /^(position|positions|pos|sample|move|movement|tick|frame|state|alive|unit|turret|vehicle|seated|projectile|aim|currency_\d+|ability_object|none|-)$/i;

/**
 * An event label as its kind and its text: ACMI events read "Kind: text"
 * (`acmi.ts`), a Timeout's text its named fields ("AmmoType:FOX2|Outcome:Kill").
 * A label without a one-word kind before ": " is all kind.
 */
export function splitEvent(label: string): { kind: string; text: string } {
  const m = /^([A-Za-z][\w-]*): ([\s\S]*)$/.exec(label);
  return m ? { kind: m[1], text: m[2].trim() } : { kind: label, text: '' };
}

/** An event's text to read: a Timeout's fields as "FOX2 · Kill", the ids left out (the units say who). */
export function eventText(text: string): string {
  if (!/^\w+\s*:/.test(text) || !text.includes('|')) return text;
  return text
    .split('|')
    .filter((f) => !/^\s*(SourceId|TargetId)\s*:/i.test(f))
    .map((f) => f.slice(f.indexOf(':') + 1).trim())
    .filter(Boolean)
    .join(' · ');
}

/** Tacview's event kinds (ACMI 2.2), and the parser's own (`acmi.ts`), by the message that names them. */
const ACMI_KINDS: Record<string, string> = {
  message: 'message',
  bookmark: 'bookmark',
  debug: 'debug',
  leftarea: 'leftArea',
  destroyed: 'destroyed',
  takenoff: 'takenOff',
  landed: 'landed',
  timeout: 'timeout',
  removed: 'removed',
  comment: 'comment',
  unplaced: 'unplaced',
};

/** An event kind as words - "hit_critical" -> "hit critical", Tacview's own in the viewer's language - and its text after. */
export function eventWords(label: string): string {
  // An OCAP marker's: "marker mil_dot: Ammo".
  const mark = /^marker (\S+?)(?:: ([\s\S]*))?$/.exec(label);
  if (mark) return `marker${mark[1] === 'gone' ? ' gone' : ''}: ${mark[2] || markerWords(`marker ${mark[1]} #M0`)}`.replace(/: gone$/, '');
  const { kind, text } = splitEvent(label);
  const key = ACMI_KINDS[kind.toLowerCase()] ?? GAME_KINDS[kind.toLowerCase()];
  // Other names as words: `doorOpen`, `door_open` -> "door open".
  const name = key ? t(`replay.events.kind.${key}`) : kind.replace(/([a-z])([A-Z])/g, (_m, a: string, b: string) => `${a} ${b.toLowerCase()}`).replace(/[_-]+/g, ' ');
  return text ? `${name}: ${eventText(gameWord(text))}` : name;
}

/** A hero game's own event names, which are the engine's (`modifier_end`): said in the viewer's words. */
const GAME_KINDS: Record<string, string> = { ability: 'ability', ability_used: 'ability', modifier: 'effect', modifier_start: 'effect', modifier_added: 'effect', modifier_end: 'effectEnd', modifier_removed: 'effectEnd' };

/** An engine's name for an effect (`modifier_gear_gust_stun`) as words: "gear gust stun". */
export const gameWord = (text: string): string => (/^modifier_[a-z0-9_]+$/i.test(text.trim()) ? text.trim().slice(9).replace(/_+/g, ' ') : text);

export function eventRows(d: Dataset): EventRows | null {
  const g = eventRowsSteps(d);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/** Whether `d`'s event rows are worked out (`eventRows` answers at once). */
export function eventRowsReady(d: Dataset): boolean {
  return eventCache.has(rowsOf(d));
}

/** The column that says what happened on a row (`event`, `event_type`...), or undefined. */
export function eventColumn(d: Pick<Dataset, 'attrs'>): Dataset['attrs'][number] | undefined {
  return d.attrs.find((a) => a.kind === 'category' && a.categories && /^events?( ?type| ?kind)?$/i.test(a.name.trim()));
}

/** Rows a step of `eventRowsSteps` goes through, about. */
const EVENT_STEP = 1 << 16;

/** `eventRows` in steps of about a millisecond, for work spread over frames (`data/slices.ts`). */
export function* eventRowsSteps(d: Dataset): Generator<void, EventRows | null, void> {
  if (eventCache.has(rowsOf(d))) return eventCache.get(rowsOf(d))!;
  const col = eventColumn(d);
  if (!col || !col.categories) {
    eventCache.set(rowsOf(d), null);
    return null;
  }
  const ids = rowReader(col);
  // A plain sample is not an event, whatever the column calls it: CS2 tables mark every position row "position".
  const isEvent = col.categories.map((c) => !!c && !NOT_EVENTS.test(c.trim()));
  // A Siege table marks a drone's or a gadget's every sample with its kind ("drone", "gadget"), the same word
  // its pawn column holds: those rows are the thing's track, not events - as events every sample of a thrown
  // gadget stood in the view with a label of its own, and the timeline had a tick per sample.
  const pawn = d.attrs.find((a) => a.kind === 'category' && a.categories && /^pawn$/i.test(a.name.trim()));
  const pawnIds = pawn ? rowReader(pawn) : null;
  const sampleOf = pawn ? col.categories.map((c) => (c ? pawn.categories!.findIndex((p) => !!p && p.trim().toLowerCase() === c.trim().toLowerCase()) : -1)) : null;
  const sample = (i: number): boolean => !!sampleOf && !!pawnIds && sampleOf[ids(i)] >= 0 && pawnIds(i) === sampleOf[ids(i)];
  const time = d.time;
  // Counted first, then written: no list of millions of numbers in the page's heap, no copy of it in one step.
  let count = 0;
  for (let i = 0; i < d.count; i++) {
    if ((i & (EVENT_STEP - 1)) === EVENT_STEP - 1) yield;
    if (isEvent[ids(i)] && !sample(i)) count++;
  }
  const sorted = new Uint32Array(count);
  let ordered = true;
  for (let i = 0, k = 0; i < d.count; i++) {
    if ((i & (EVENT_STEP - 1)) === EVENT_STEP - 1) yield;
    if (!isEvent[ids(i)] || sample(i)) continue;
    if (time && k && time[i] < time[sorted[k - 1]]) ordered = false;
    sorted[k++] = i;
  }
  // In time order; the rows of a load mostly are already. A slice at a time: 67 ms whole after 165 CS2 matches.
  if (time && !ordered) yield* sortByKeySteps(sorted, time);
  // "Message: Maverick has violated ATC directives" is a Message, its words apart: one kind, not one per text.
  const kinds = col.categories.map((c) => splitEvent(c));
  const n = sorted.length;
  // The column's own number per event, and each number's kind and text once: millions of events are bytes, no texts each.
  const word = idsFor(kinds.length, n);
  const persons = new Int32Array(n);
  const pid = d.personId;
  for (let k = 0; k < n; k++) {
    if ((k & (EVENT_STEP - 1)) === EVENT_STEP - 1) yield;
    const r = sorted[k];
    word[k] = ids(r);
    persons[k] = pid ? pid[r] : -1;
  }
  const labels = new Words(word, kinds.map((k) => k.kind));
  const texts = new Words(word, kinds.map((k) => k.text));
  const out: EventRows = { rows: sorted, labels, texts, persons };
  // The kinds with them: whoever has the events may ask for their kinds inside a frame.
  yield* eventKindsSteps(out);
  eventCache.set(rowsOf(d), out);
  return out;
}

/**
 * Data units in a metre: 1 unless the data says how big one tracked thing is
 * (the CS2 export: a player is 32 units across, about 0.8 m). What the labels,
 * the measured pair and the chart divide by, as the figures are scaled by it.
 */
export function unitsPerMetre(d: Dataset): number {
  return unitsPerMetreOf(d);
}

/**
 * Whether drop lines are drawn: as set, or, left to the viewer, for data that
 * flies - a recording placed on the earth, or one with an Altitude column -
 * and not for the players of a shooter, who would each get a line through the
 * floors under them.
 */
export function dropLinesOn(d: Dataset, setting: boolean | null): boolean {
  if (setting !== null) return setting;
  return !!d.geo || d.attrs.some((a) => /^altitude$/i.test(a.name.trim()));
}

/**
 * Event kinds too frequent to list or mark by default: each shell burst, gun
 * shot and flak puff is a row, thousands a match; a volley of a warship hundreds (its window lists them). Still a
 * chip away.
 */
// An ACMI recording's Removed (every shell, flare and chaff leaving), Unplaced and Debug (Tacview shows those only when asked) too.
const NOISY_EVENTS = /^(explosions?|flak|gun_?shots?|shots? ?fired|fire_?stop|reload(ed)?|bullet_?rearm|tracer|impact|smoke_?puff|removed|unplaced|debug|reward|after_?hit|unit_?(start|end)|salvo|near_?miss|cast_(start|stop)|channel_end|attack(_stop)?|ability_object_end|status(_end)?|modifier(_end)?|transform_end|order|xp|gold|heal(ed)?)$/i;

/**
 * Kinds left out of the floating labels in the view whatever the list shows:
 * the weapons layer draws shots, launches, hits and blasts as tracers,
 * flashes and fireballs, and a word over each would bury the units. A squadron's or
 * torpedo's `unit_start` / `unit_end` is seen by it appearing and going. A `salvo` (World of Warships, one a volley)
 * is drawn by the aim layer (render/salvoLines.ts): its aim, ellipse and landings. What a hero does (casts, swings,
 * states) is seen on the figure and said by the abilities' layer (`AbilityOverlay.tsx`); every click to walk, wound,
 * coin and purchase of a hero game lay as a word on the ground, a hundred at once round a fight; so did every creep
 * killed (`unit_kill`) and every helper of a kill (`assist`), who are in the kill's own line.
 */
const DRAWN_EVENTS = /^(salvo|shots?|gun_?shots?|gun_?fire|explosions?|flak|launch(es)?|hit(_\w+)?|fire_?(start|stop)|reload(ed)?|repair(ed)?|rearm(ed)?|bullet_?rearm|impact|unit_?(start|end)|cast_(start|stop)|channel_end|attack(_stop)?|ability(_(use|object_end))?|gadget_deploy|status(_end)?|modifier(_end)?|transform(_end)?|damaged?|hurt|heal(ed)?|order|xp|gold|souls|upgrade|item(_buy|_sell)?|purchase|unit_?kill|assist)$/i;

/** Whether an event kind gets a floating label in the view. */
export function markedInView(kind: string): boolean {
  return !DRAWN_EVENTS.test(kind.trim());
}

/** The kinds shown when the viewer has not chosen: all but the noisy ones. */
export function defaultEventKinds(labels: readonly string[]): string[] {
  return [...new Set(labels)].filter((k) => !NOISY_EVENTS.test(k.trim()));
}

/** `defaultEventKinds` of a set of events, by the kinds it has (`eventKinds`, worked out once). */
export function defaultKindsOf(ev: EventRows): string[] {
  let k = defaultsCache.get(ev);
  if (!k) defaultsCache.set(ev, (k = defaultEventKinds(eventKinds(ev).names)));
  return k;
}
const defaultsCache = new WeakMap<EventRows, string[]>();

/** The event list's lines: per line its first event (an index into `EventRows`), how many it stands for and the seconds from the first to the last. */
export interface EventBursts {
  first: Uint32Array;
  count: Uint32Array;
  span: Float32Array;
}

/**
 * The event list's lines: consecutive events of one kind by one unit against
 * one other (a burst of hits, a stick of bombs) within `gap` seconds of each
 * other are one line. `idx` are indices into `ev`, in time order; `keyOf` says
 * by whom against whom, as a number. In steps, and as columns: a tournament's
 * list has a line for each of millions of shots.
 */
export function* eventBurstsSteps(d: Dataset, ev: EventRows, idx: Uint32Array, keyOf: (i: number) => number, gap = 3): Generator<void, EventBursts, void> {
  const n = idx.length;
  const first = new Uint32Array(n);
  const count = new Uint32Array(n);
  const last = new Float64Array(n);
  let lines = 0;
  // The open line of each key, a map a word; two of the column's words may say the same.
  const same = new Map<string, Map<number, number>>();
  const open = ev.labels.words.map((w, k) => {
    const said = `${w}|${ev.texts.words[k]}`;
    let m = same.get(said);
    if (!m) same.set(said, (m = new Map()));
    return m;
  });
  const at = (i: number) => (d.time ? d.time[ev.rows[i]] : 0);
  for (let k = 0; k < n; k++) {
    if ((k & (BURST_STEP - 1)) === BURST_STEP - 1) yield;
    const i = idx[k];
    const t = at(i);
    const key = keyOf(i);
    const of = open[ev.labels.ids[i]];
    const l = of.get(key);
    if (l !== undefined && t - last[l] <= gap) {
      count[l]++;
      last[l] = t;
      continue;
    }
    first[lines] = i;
    count[lines] = 1;
    last[lines] = t;
    of.set(key, lines++);
  }
  const span = new Float32Array(lines);
  for (let l = 0; l < lines; l++) span[l] = last[l] - at(first[l]);
  return { first: first.slice(0, lines), count: count.slice(0, lines), span };
}
/** Events a step of `eventBurstsSteps` goes through: a millisecond or two. */
const BURST_STEP = 1 << 14;

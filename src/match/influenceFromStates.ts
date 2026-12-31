/**
 * What helped or hindered a hero's casts and shots, from the rows a match already holds (`influence/types.ts`):
 * `modifier` / `modifier_end` rows (every effect on a hero, `text` its id or the ability it is from, `other` whose it
 * was) with what the installed catalogue says each changes, and `status` / `status_end` rows (stunned, silenced ...).
 *
 * Nothing is guessed. An effect the catalogue does not list is no influence here, a size that differs by level is only
 * said where the row or the causer's last use names the level, and without an installed catalogue there are only states.
 */

import { byMatch, matchOfRow } from '../data/matchRows';
import { rowReader } from '../data/packed';
import { personRowsSteps } from '../data/flight';
import { sliced, type SliceJob } from '../data/slices';
import { catalogInfluence, catalogInstalls, catalogName, type CatalogChange } from '../figures/unitcatalog';
import { registerInfluenceSource, type InfluenceChange, type InfluenceEffect, type InfluenceSpan } from '../influence/types';
import { rowsOf } from '../state/lineage';
import type { Dataset } from '../state/types';
import { abilityUsesSteps, type Use } from './abilityUses';
import { abilityColumnsHere } from './abilityColumns';
import { targetPerson } from './targetPerson';

/** What a state of the game's keeps a hero from. Those about neither casts, attacks nor aim are not here. */
const STATES: Readonly<Record<string, readonly string[]>> = {
  stunned: ['noCast', 'noAttack', 'noItems'],
  asleep: ['noCast', 'noAttack', 'noItems'],
  hexed: ['noCast', 'noAttack', 'noItems'],
  feared: ['noCast', 'noAttack', 'noItems'],
  taunted: ['noCast', 'noItems'],
  silenced: ['noCast'],
  disarmed: ['noAttack'],
  muted: ['noItems'],
  blind: ['missChance'],
};
/** A state and the effect that brings it are told within this, seconds. */
const TOGETHER_S = 0.05;
/** An effect is of the use before it, however late it lands; a use told a little after it is still its own, seconds. */
const LATE_S = 0.1;
const STEP_ROWS = 1 << 15;

interface Held {
  /** Which installed catalogues it was made with. */
  installs: number;
}

const cache = new WeakMap<Held, InfluenceSpan[] | null>();
const jobs = new WeakMap<Held, SliceJob<InfluenceSpan[] | null>>();
const keys = new WeakMap<object, Held>();

/** Every hero's influences; null: the table has none of its rows; undefined: not worked out yet, ask again. */
export function influencesFromStates(d: Dataset): InfluenceSpan[] | null | undefined {
  const rows = rowsOf(d);
  let key = keys.get(rows);
  if (key?.installs !== catalogInstalls()) keys.set(rows, (key = { installs: catalogInstalls() }));
  return sliced(cache, jobs, key!, () => influenceSteps(d));
}

/** One change of the catalogue's, its size at `level` (0: not known); null: nothing at this level. */
function changeAt(c: CatalogChange, level: number): InfluenceChange | null {
  const at = (v: number | number[] | undefined) => (Array.isArray(v) ? (level > 0 ? v[Math.min(level, v.length) - 1] : undefined) : v);
  const [factor, add] = [at(c.factor), at(c.add)];
  if (factor === 1 || add === 0) return null;
  const out: InfluenceChange = { what: c.what };
  if (factor !== undefined) out.factor = factor;
  if (add !== undefined) out.add = add;
  if (add !== undefined && c.unit) out.unit = c.unit;
  return out;
}

export function* influenceSteps(d: Dataset): SliceJob<InfluenceSpan[] | null> {
  yield* abilityColumnsHere(d);
  const col = (name: string) => d.attrs.find((a) => a.name.trim().toLowerCase() === name);
  const event = col('event');
  const text = col('text');
  if (!event?.categories || !text?.categories || !d.time || !d.personId) return null;
  const kinds = event.categories.map((c) => ['modifier', 'modifier_end', 'status', 'status_end'].indexOf(c.trim()));
  if (!kinds.some((k) => k >= 0)) return null;
  const idx = yield* personRowsSteps(d);
  if (!idx) return null;
  const uses = yield* abilityUsesSteps(d);
  const other = col('other');
  const effect = col('effectid');
  const levels = col('effectlevel');
  const slot = col('slot');
  const ev = rowReader(event);
  const tx = rowReader(text);
  const by = other?.categories ? rowReader(other) : null;
  const ef = effect?.categories ? rowReader(effect) : null;
  const lv = levels?.kind === 'number' ? rowReader(levels) : null;
  const sl = slot ? rowReader(slot) : null;
  const words = text.categories.map((c) => c.trim());
  const ids = effect?.categories?.map((c) => c.trim()) ?? [];
  const listed = words.map((w) => catalogInfluence(w));
  const numbered = ids.map((c) => (c ? catalogInfluence(c) : undefined));
  const causers = new Map<string, number>();
  // Of the match the row is in: who plays the hero, their slot and their levels differ from one loaded match to the next.
  const causerOf = (name: string, row: number) => {
    const key = `${matchOfRow(d, row)}|${name}`;
    let p = causers.get(key);
    if (p === undefined) causers.set(key, (p = targetPerson(d, name, catalogName, row)));
    return p;
  };
  const slots = new Map<string, number>();
  const slotOf = (p: number, row: number) => {
    if (!slot || !sl || p < 0) return '';
    const match = matchOfRow(d, row);
    const key = `${match}|${p}`;
    let first = slots.get(key);
    if (first === undefined) {
      let k: number = idx.start[p];
      while (k < idx.start[p + 1] && matchOfRow(d, idx.rows[k]) !== match) k++;
      slots.set(key, (first = k < idx.start[p + 1] ? idx.rows[k] : -1));
    }
    if (first < 0) return '';
    const v = sl(first);
    return slot.categories ? (slot.categories[v] ?? '') : Number.isFinite(v) ? String(v) : '';
  };
  const called = (name: string) => catalogName(`npc_dota_${name}`) || name;
  // Every use of an ability with a level, by its user, in time order.
  const used = new Map<string, Use[]>();
  for (const u of uses) {
    if (!(u.level > 0)) continue;
    const key = `${matchOfRow(d, u.row)}|${u.person}|${u.ability}`;
    const list = used.get(key);
    if (list) list.push(u);
    else used.set(key, [u]);
  }
  const levelOf = (match: number, person: number, ability: string | undefined, t: number) => {
    let level = 0;
    for (const u of (ability && used.get(`${match}|${person}|${ability}`)) || []) {
      if (u.time > t + LATE_S) break;
      level = u.level;
    }
    return level;
  };

  const out: InfluenceSpan[] = [];
  let walked = 0;
  for (let p = 0; p + 1 < idx.start.length; p++) for (const mine of byMatch(d, idx.rows.subarray(idx.start[p], idx.start[p + 1]))) {
    const open = new Map<string, InfluenceSpan[]>();
    /** What somebody else put on them, for what brought a state: when, whose. */
    const put: { t: number; by: string }[] = [];
    const states: InfluenceSpan[] = [];
    for (let k = 0; k < mine.length; k++) {
      if (++walked % STEP_ROWS === 0) yield;
      const row = mine[k];
      const kind = kinds[ev(row)];
      if (kind < 0) continue;
      const word = tx(row);
      const name = by ? (other!.categories![by(row)] ?? '').trim() : '';
      const number = ef ? (ids[ef(row)] ?? '') : '';
      const time = d.time[row];
      const key = `${kind >> 1}|${word}|${number}|${name}`;
      if (kind & 1) {
        const s = open.get(key)?.shift();
        if (s) s.to = time;
        continue;
      }
      const person = name ? causerOf(name, row) : -1;
      const foreign = name !== '' && person !== p;
      if (kind === 0 && foreign) put.push({ t: time, by: name });
      const changes: InfluenceChange[] = [];
      let [good, bad, incoming] = [0, 0, 0];
      // Which effect it is, by its own number where the row has one; else by its name.
      const what = kind === 0 ? (number ? numbered[ef!(row)] : listed[word]) : undefined;
      if (kind === 0) {
        if (!what) continue;
        const said = lv ? lv(row) : NaN;
        const level = said > 0 ? said : levelOf(matchOfRow(d, row), person >= 0 ? person : p, what.of, time);
        for (const c of what.changes) {
          const made = changeAt(c, level);
          if (!made) continue;
          changes.push(made);
          if (c.effect > 0) good++;
          if (c.effect < 0) bad++;
          if (c.on === 'incoming') incoming++;
        }
      } else {
        for (const w of STATES[words[word]] ?? []) changes.push({ what: w });
        bad = 1;
      }
      if (!changes.length) continue;
      const span: InfluenceSpan = {
        row,
        session: d.sessionId ? d.sessionId[row] : 0,
        unit: d.personLabels?.[p] ?? '',
        person: p,
        id: words[word],
        name: what ? what.name || catalogName(what.of ?? '') : '',
        kind: 'status',
        effect: (good && bad ? 0 : good ? 1 : bad ? -1 : 0) as InfluenceEffect,
        from: time,
        to: null,
        by: foreign ? called(name) : '',
        bySlot: foreign ? slotOf(person, row) : '',
        on: incoming === changes.length ? 'incoming' : 'own',
        source: kind === 0 ? 'worked' : 'recorded',
        sizeSource: changes.some((c) => c.factor !== undefined || c.add !== undefined) ? 'game-files' : '',
        level: null,
        levelUnit: '',
        levelColumn: '',
        changes,
      };
      if (kind === 2) states.push(span);
      out.push(span);
      const list = open.get(key);
      if (list) list.push(span);
      else open.set(key, [span]);
    }
    // Whose a state is: theirs who alone put something on the hero at that moment.
    let i = 0;
    for (const s of states) {
      while (i < put.length && put[i].t < s.from - TOGETHER_S) i++;
      const whose = new Set<string>();
      for (let j = i; j < put.length && put[j].t <= s.from + TOGETHER_S; j++) whose.add(put[j].by);
      if (whose.size !== 1) continue;
      const [name] = whose;
      s.by = called(name);
      s.bySlot = slotOf(causerOf(name, s.row), s.row);
    }
  }
  // One that ended as it began changed nothing.
  return out.filter((s) => s.to !== s.from);
}

registerInfluenceSource('hero states', influencesFromStates);

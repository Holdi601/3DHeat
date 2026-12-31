/**
 * What a team did room by room, from who looked where (`watch.ts`): how long a room took until all of it had been
 * looked at and what never was, ways in that nobody watched, doorways held and left, somebody on their own, and those
 * who gave up until they were in handcuffs. Pure.
 */

import { couldSee } from './contact';
import type { Crossing } from './entries';
import { boxOf, CELL, centre, roomAt, type FloorPlan } from './floor';
import { eyeAt, flat, isDown, lift, posAt, wrap, yawTo, viewAt } from './kit';
import type { Sight } from './sight';
import { S_CUFFED, S_SURRENDERED, type Door, type Finding, type FindingKind, type Mark, type RoomLog, type Round, type TeamEvent, type TeamInput, type Tone, type Track, type V3, type Watch } from './types';
import { beganIn } from './paint';
import { holdsOf, middle, NEVER, pieces, watchesDoor } from './watch';

/** A way in unwatched for longer than this is told, s: turning round takes a moment. */
export const UNWATCHED = 4;
/** Floor nobody looked at, in one piece, from this size, m2. */
const UNSEEN = 1.5;
/** Less than this share of a room is only told, where nobody stood there. */
const LITTLE = 0.03;
/** A room counts as looked at from this share on. */
const CLEAR = 0.9;
/** Further than this from everybody and in another room is on one's own, m; told after this long, s. */
const APART = 10;
const APART_FOR = 10;
/** Somebody who gave up and is not in handcuffs, looked at by nobody for this long, s. */
const UNGUARDED = 3;
/** Never in handcuffs is said where there was this long to put them on before the round or the recording ended, s. */
const TIME_TO_CUFF = 10;

export interface RoomsIn {
  inp: TeamInput;
  round: Round;
  tracks: readonly Track[];
  events: readonly TeamEvent[];
  sight: Sight;
  plan: FloorPlan;
  doors: readonly Door[];
  crossings: readonly Crossing[];
  watch: Watch;
  feet: number;
  versus: boolean;
  add: (kind: FindingKind, tone: Tone, round: number, t: number, side: number, people: number[], at: V3, x?: Partial<Finding>) => Finding;
}

export const doorMark = (d: Door): Mark => ({ kind: 'door', a: [d.at[0] - (d.along[0] * d.width) / 2, d.at[1], d.at[2] - (d.along[1] * d.width) / 2], b: [d.at[0] + (d.along[0] * d.width) / 2, d.at[1], d.at[2] + (d.along[1] * d.width) / 2] });

/** The corners of the box round some points. */
const around = (pts: readonly V3[]): [V3, V3] => [Math.min, Math.max].map((f) => [0, 1, 2].map((k) => f(...pts.map((p) => p[k])))) as [V3, V3];

export function roomsOf(x: RoomsIn): RoomLog[] {
  const { inp, round, tracks, sight, plan, doors, crossings, watch: w, feet, versus, add } = x;
  const of = new Map(tracks.map((t) => [t.person, t]));
  const P = w.people.length;
  const logs: RoomLog[] = [];
  const team = (p: number) => inp.people[p].role === 'team';
  const at = (k: number) => w.t0 + k * w.tick;
  // Everybody's room at every tick, opponents too.
  const all = tracks.filter((tr) => team(tr.person));
  const where = all.map((tr) => {
    const r = new Int32Array(w.ticks).fill(-1);
    for (let k = 0; k < w.ticks; k++) {
      const p = posAt(tr, at(k));
      if (p && !isDown(tr, at(k))) r[k] = roomAt(plan, p[0], p[1] - feet, p[2]);
    }
    return r;
  });
  const nodes = plan.rooms.map((): number[] => []);
  for (let n = 0; n < plan.n; n++) if (plan.room[n] >= 0 && !plan.over[n]) nodes[plan.room[n]].push(n);

  w.sides.forEach((side, si) => {
    const mine = all.flatMap((tr, i) => (inp.people[tr.person].side === side ? [i] : []));
    const foes = all.flatMap((tr, i) => (inp.people[tr.person].side !== side ? [i] : []));
    const seat = new Map(w.people.map((p, q) => [p, q]));
    /** When the team was first in each room. */
    const first = new Float32Array(plan.rooms.length).fill(Infinity);
    const last = new Float32Array(plan.rooms.length).fill(-Infinity);
    const stay = new Float32Array(plan.rooms.length);
    for (let k = 0; k < w.ticks; k++)
      for (const i of mine) {
        const r = where[i][k];
        if (r < 0) continue;
        first[r] = Math.min(first[r], k);
        last[r] = k;
        stay[r] += w.tick;
      }

    // ------------------------------------------------------------ room after room
    const order = plan.rooms.filter((q) => !q.outside && !q.stairs && Number.isFinite(first[q.id]) && stay[q.id] >= 1).sort((a, b) => first[a.id] - first[b.id]);
    order.forEach((q, i) => {
      const r = q.id;
      const t = at(first[r]);
      const into = crossings.filter((c) => mine.some((m) => all[m].person === c.person) && plan.sides[c.door * 2 + (c.dir > 0 ? 1 : 0)] === r);
      // Through a door, or there without one that is known (from the start, or by a window).
      const came = new Map<number, number>();
      for (const m of mine) {
        const k = where[m].indexOf(r);
        if (k >= 0) came.set(all[m].person, at(k));
      }
      for (const c of [...into].reverse()) if (came.has(c.person)) came.set(c.person, Math.min(c.t, came.get(c.person)!));
      const people = [...came.keys()].sort((a, b) => came.get(a)! - came.get(b)!);
      const seen = w.seen[si];
      const when = nodes[r].map((n) => seen[n]).sort((a, b) => a - b);
      const need = when[Math.min(when.length - 1, Math.ceil(when.length * CLEAR) - 1)] ?? NEVER;
      const log: RoomLog = {
        round: round.id,
        side,
        room: r,
        nth: i + 1,
        t,
        t1: at(last[r]),
        door: into[0]?.door ?? -1,
        people,
        came: people.map((p) => came.get(p)!),
        clear: need === NEVER ? -1 : Math.max(0, w.t0 + need / 10 - t),
        seen: when.length ? when.filter((v) => v !== NEVER).length / when.length : 1,
        findings: [],
      };
      logs.push(log);
      // Somebody who only passed through a hall did not say it was clear, and where the team began is no room it cleared.
      if (stay[r] < 2 || beganIn(log, w)) return;
      const dark = pieces(plan, nodes[r].filter((n) => seen[n] === NEVER)).filter((g) => g.length * CELL * CELL >= UNSEEN);
      if (!dark.length) return;
      const spot = middle(plan, dark[0]);
      const there = new Set(dark.flat());
      const hid = foes.find((f) => {
        // Found after all, only not on those squares.
        for (let k = first[r]; k <= Math.min(w.ticks - 1, last[r] + 8); k += 2) if (where[f][k] >= 0 && mine.some((m) => couldSee(sight, all[m], all[f], at(k), round.id, feet))) return false;
        for (let k = first[r]; k <= last[r]; k++) {
          const p = where[f][k] === r ? posAt(all[f], at(k)) : null;
          if (p && [...there].some((n) => { const c = centre(plan, n); return Math.hypot(c[0] - p[0], c[2] - p[2]) < CELL && Math.abs(c[1] - p[1] + feet) < 1; })) return true;
        }
        return false;
      });
      // In a match nobody clears a room for its own sake: told where somebody was missed there.
      if (versus && hid === undefined) return;
      const area = dark.flat().length * CELL * CELL;
      const f = add('unseen', hid === undefined && 1 - log.seen < LITTLE ? 'fact' : 'look', round.id, log.t1, side, [people[0] ?? all[mine[0]].person, ...(hid === undefined ? [] : [all[hid].person])], spot, {
        t0: log.t1,
        facts: { room: r, area, share: 1 - log.seen, stay: log.t1 - t, inside: hid === undefined ? 0 : 1 },
        numbers: [['looked', log.seen * 100, 'n'], ['area', q.area, 'm2']],
        marks: [{ kind: 'floor', nodes: dark.flat(), box: boxOf(plan, dark.flat()), tone: 'look' }],
        weight: Math.min(4, area / 3) + (hid === undefined ? 0 : 5),
      });
      log.findings.push(f.id);
    });

    // ------------------------------------------- ways in that nobody watched
    type Run = { k0: number; k1: number; people: Set<number>; foe: number };
    const seats = mine.map((i) => seat.get(all[i].person)!);
    doors.forEach((d, i) => {
      for (const s of [0, 1]) {
        const r = plan.sides[i * 2 + s];
        const o = plan.sides[i * 2 + 1 - s];
        if (r < 0 || o === r || plan.rooms[r].outside || plan.rooms[r].stairs) continue;
        if (o < 0 || plan.rooms[o].outside) continue;
        let run: Run | null = null;
        let worst: Run | null = null;
        let most = -1;
        // An opponent who came through it meanwhile, or right after.
        const cameIn = (u: Run) => crossings.find((q) => q.door === i && q.dir === (s ? 1 : -1) && foes.some((f) => all[f].person === q.person) && q.t >= at(u.k0) && q.t <= at(u.k1) + 1);
        const close = () => {
          if (run && (run.k1 - run.k0) * w.tick >= UNWATCHED) {
            // The one that was used first, then one with an opponent near, then the longest.
            const n = cameIn(run) ? 2 : run.foe >= 0 ? 1 : 0;
            if (!worst || n > most || (n === most && run.k1 - run.k0 > worst.k1 - worst.k0)) [worst, most] = [run, n];
          }
          run = null;
        };
        for (let k = Number.isFinite(first[r]) ? first[r] : w.ticks; k < w.ticks; k++) {
          // Been in there: from then on it is a way back, not a way in.
          if (first[o] <= k) break;
          const inside = mine.filter((m) => where[m][k] === r);
          if (!inside.length || seats.some((q) => watchesDoor(sight, w, k, q, d))) {
            close();
            continue;
          }
          run ??= { k0: k, k1: k, people: new Set(), foe: -1 };
          run.k1 = k;
          for (const m of inside) run.people.add(all[m].person);
          for (const f of foes) {
            const p = posAt(all[f], at(k));
            if (!p || where[f][k] !== o || flat(p, d.at) > 6) continue;
            run.foe = all[f].person;
          }
        }
        close();
        const u = worst as Run | null;
        if (!u) continue;
        const c = cameIn(u);
        const foe = c ? c.person : u.foe;
        const many = u.people.size > 1;
        if (versus && foe < 0) continue;
        const t0 = at(u.k0);
        const people = [...u.people];
        const f = add('openDoor', foe >= 0 || (many && !versus) ? 'look' : 'fact', round.id, c ? c.t : t0, side, foe >= 0 ? [people[0], foe] : [people[0]], d.at, {
          t0,
          t1: at(u.k1),
          facts: { door: d.name, source: d.source, room: r, secs: at(u.k1) - t0, count: people.length, foe: foe >= 0 ? 1 : 0, came: c ? 1 : 0, shut: d.leaves.length && d.leaves.every((l) => sight.leaf(l, t0, round.id)?.turn === 0) ? 1 : 0 },
          // Those in the room are in the picture, not the doorway alone: it is their views that miss it.
          marks: [doorMark(d), { kind: 'floor', nodes: [], box: around([d.at, ...people.flatMap((p) => { const q = posAt(of.get(p)!, c ? c.t : t0); return q ? [lift(q, -feet)] : []; })]), tone: 'look' }],
          weight: Math.min(2, (at(u.k1) - t0) / 10) + (foe >= 0 ? 3 : 0) + (c ? 4 : 0),
        });
        logs.find((l) => l.round === round.id && l.side === side && l.room === r)?.findings.push(f.id);
      }
    });

    // ------------------------------------------------------------ on one's own
    if (!versus)
      for (const i of mine) {
        const me = all[i];
        if (inp.people[me.person].ai) continue;
        let k0 = -1;
        let best: [number, number] = [0, -1];
        for (let k = 0; k <= w.ticks; k++) {
          const p = k < w.ticks && !isDown(me, at(k)) ? posAt(me, at(k)) : null;
          const others = p ? mine.filter((m) => m !== i && !isDown(all[m], at(k))).map((m) => ({ m, p: posAt(all[m], at(k)) })).filter((q) => q.p) : [];
          const alone = !!p && where[i][k] >= 0 && !plan.rooms[where[i][k]].outside && others.length > 0 && others.every((q) => Math.hypot(q.p![0] - p[0], q.p![1] - p[1], q.p![2] - p[2]) > APART && where[q.m][k] !== where[i][k]);
          if (alone) {
            if (k0 < 0) k0 = k;
            continue;
          }
          if (k0 >= 0 && k - k0 > best[1] - best[0]) best = [k0, k];
          k0 = -1;
        }
        const secs = (best[1] - best[0]) * w.tick;
        if (secs < APART_FOR) continue;
        const p = posAt(me, at(best[0]))!;
        const near = mine.filter((m) => m !== i).map((m) => posAt(all[m], at(best[0]))).filter((q): q is V3 => !!q).map((q) => flat(q, p)).sort((a, b) => a - b)[0];
        add('apart', 'look', round.id, at(best[0]), side, [me.person], p, { t1: at(best[1]), facts: { secs, near: near ?? 0 }, weight: Math.min(3, secs / 10) });
      }

    // ------------------------------------------------- those who gave up
    if (inp.hasStates && !versus) {
      const cuffs = tracks.some((tr) => tr.state.some((v) => v & S_CUFFED));
      for (const him of tracks) {
        if (inp.people[him.person].side === side) continue;
        let gave = -1;
        let cuffed = -1;
        let died = -1;
        for (let q = 0; q < him.t.length; q++) {
          const v = him.state[q];
          if (gave < 0 && v & S_SURRENDERED) gave = him.t[q];
          if (v & S_CUFFED) {
            cuffed = him.t[q];
            break;
          }
          // Took the weapon up again: it counts from the next time.
          if (gave >= 0 && !(v & S_SURRENDERED)) gave = -1;
          if (isDown(him, him.t[q])) {
            died = him.t[q];
            break;
          }
        }
        if (gave < 0 || died >= 0) continue;
        const end = cuffed >= 0 ? cuffed : Math.min(round.t1, him.t[him.t.length - 1]);
        const spot = posAt(him, gave)!;
        const watching = (t: number) => mine.filter((m) => !isDown(all[m], t) && couldSee(sight, all[m], him, t, round.id, feet));
        // Who put them on: told outright, or the one with the cuffs out beside them (a recording may leave the name out).
        const done = x.events.filter((e) => e.kind === 'cuff' && e.t >= gave - 1 && e.t <= cuffed + 1 && mine.some((m) => all[m].person === e.by) && (e.to === him.person || (e.to < 0 && flat(posAt(of.get(e.by)!, e.t) ?? [Infinity, 0, 0], posAt(him, e.t) ?? spot) < 2.5)));
        const by = cuffed >= 0 ? (done.find((e) => e.to === him.person) ?? done[done.length - 1])?.by ?? -1 : -1;
        const near = mine.map((m) => ({ p: all[m].person, d: flat(posAt(all[m], end) ?? [Infinity, 0, 0], posAt(him, end) ?? spot) })).sort((a, b) => a.d - b.d)[0];
        const facts = { secs: end - gave, civilian: inp.people[him.person].role === 'civilian' ? 1 : 0 };
        // Nobody looked: the longest stretch between giving up and the handcuffs.
        let [from, best]: [number, [number, number]] = [NaN, [0, 0]];
        for (let t = gave; t <= end + 1e-6; t += w.tick) {
          const free = !watching(t).length && t + w.tick <= end;
          if (free && Number.isNaN(from)) from = t;
          if (free || Number.isNaN(from)) continue;
          if (t - from > best[1] - best[0]) best = [from, t];
          from = NaN;
        }
        const line = (p: number, t: number): Mark[] => {
          const eye = of.get(p) && eyeAt(sight, of.get(p)!, t, feet);
          return eye ? [{ kind: 'line', a: eye, b: lift(posAt(him, t) ?? spot, 1.2 - feet), tone: 'good' }] : [];
        };
        if (cuffed >= 0) add('cuffed', 'fact', round.id, cuffed, side, [by >= 0 ? by : near?.p ?? him.person, him.person], spot, { t0: gave, facts: { ...facts, sure: by >= 0 ? 1 : 0 }, marks: line(by >= 0 ? by : near?.p ?? -1, cuffed), weight: 1 });
        else if (cuffs && end - gave >= TIME_TO_CUFF) add('notCuffed', 'look', round.id, gave, side, [near?.p ?? him.person, him.person], spot, { t1: end, facts, weight: facts.civilian ? 2 : 4 });
        if (sight.index && best[1] - best[0] >= UNGUARDED && !(cuffed < 0 && !cuffs))
          add('unguarded', facts.civilian ? 'fact' : 'look', round.id, best[0], side, [near?.p ?? him.person, him.person], posAt(him, best[0]) ?? spot, { t1: best[1], facts: { ...facts, gone: best[1] - best[0], after: best[0] - gave }, weight: 2 + Math.min(3, (best[1] - best[0]) / 5) });
      }
    }
  });

  // ---------------------------------------------------------- doorways held
  if (P)
    for (const h of holdsOf(sight, w, doors)) {
      const d = doors[h.door];
      const side = inp.people[h.person].side;
      const me = of.get(h.person)!;
      const seenAt = (p: Track, t: number) => {
        const q = posAt(p, t);
        return !!q && !isDown(p, t) && flat(q, d.at) < 1.5 + d.width / 2 && Math.abs(q[1] - feet - d.at[1]) < 1.5;
      };
      let came: { foe: number; t: number } | null = null;
      // Came while it was held: one who stood there when it began was no surprise.
      for (let t = h.t0 + 1; t <= h.t1 + 2 && !came; t += w.tick)
        for (const f of all) if (inp.people[f.person].side !== side && seenAt(f, t) && !seenAt(f, t - w.tick)) came ??= { foe: f.person, t };
      const v = came && viewAt(me, came.t);
      const p = came && posAt(me, came.t);
      if (came && (!p || isDown(me, came.t))) continue;
      const looked = !!came && !!v && !!p && Math.abs(wrap(yawTo(p, d.at) - v[0])) < Math.PI / 4;
      const secs = h.t1 - h.t0;
      const line: Mark[] = [doorMark(d), { kind: 'line', a: h.at, b: lift(d.at, 1.3), tone: came && !looked ? 'look' : 'good' }];
      const facts = { door: d.name, source: d.source, secs, came: came ? 1 : 0 };
      if (came && !looked) add('heldLeft', 'look', round.id, came.t, side, [h.person, came.foe], d.at, { t0: h.t0, facts: { ...facts, late: came.t - h.t1 }, marks: line, weight: 4 });
      else if (came) add('held', 'good', round.id, came.t, side, [h.person, came.foe], d.at, { t0: h.t0, facts, marks: line, weight: 3 });
      else if (secs >= 8) add('held', 'fact', round.id, h.t0, side, [h.person], d.at, { t1: h.t1, facts, marks: line, weight: Math.min(2, secs / 20) });
    }
  return logs;
}

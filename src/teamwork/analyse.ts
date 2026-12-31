/** The team debrief of a recording: the measurements of every round put into findings (`types.ts`). Pure. */

import { contactsOf, couldSee, pastBody, sightSince, type Contact } from './contact';
import { coverOf, LOOKED, roofed, WATCH } from './cover';
import { levelDoors } from './doors';
import { entriesOf, TOGETHER, type Crossing, type Entry } from './entries';
import { floorOf, roomAt } from './floor';
import { CHEST, dirOf, EYE, eyeAt, feetBelow, flat, gaveUp, holdAt, isDown, lift, median, posAt, stateAt, viewAt, wrap, yawTo } from './kit';
import { doorMark, roomsOf } from './rooms';
import { leavesFrom, Sight, type DoorNote, type Leaves, type Shape } from './sight';
import { HOLD, S_CUFFED, S_SURRENDERED, type Door, type Finding, type FindingKind, type Mark, type RoomLog, type TeamInput, type TeamReport, type Tone, type Track, type V3, type Watch } from './types';
import { watchOf } from './watch';

/** A team mate dies: answered within this, s. */
export const TRADE = 5;
/** The second through a door later than this after the first: the first was alone in there, s. */
export const GAP = 2.5;
const BODY = 0.25;

const deg = (r: number) => (r * 180) / Math.PI;

export function analyseTeam(inp: TeamInput, shape: Shape | null, progress: (f: number) => void = () => {}): TeamReport {
  const sight = new Sight(shape);
  const level = levelDoors(shape?.leaves ?? []);
  const all = inp.tracks.flat();
  const feet = feetBelow(all, sight);
  const judged = new Set(inp.judged);
  const doors: Door[] = [...level];
  // Adds the openings without a door to the list.
  const plan = floorOf(sight, all, doors, feet);
  const logs: RoomLog[] = [];
  const watches: Watch[] = [];
  // Between two teams somebody alone in a doorway is everyday; of a squad clearing rooms together it is worth a look.
  const versus = inp.judged.length > 1;
  const findings: Finding[] = [];
  const contacts: Contact[] = [];
  const stat = new Map<number, { entries: number; first: number }>();
  let unrecorded = 0;
  /** Doors somebody walked through that nobody is said to have opened, by round: when they stood open is not known. */
  const guessed = new Set<string>();
  progress(0.1);

  // Which doors stood open when: recorded, else from the first person through.
  const opened = new Map<string, DoorNote[]>();
  const perRound: { entries: Entry[]; crossings: Crossing[] }[] = [];
  const note = (round: number, leaf: string, t: number, open: boolean, how: Partial<DoorNote> = {}) => {
    const k = `${round}|${leaf}`;
    const l = opened.get(k) ?? [];
    l.push({ t, open, ...how });
    opened.set(k, l);
  };
  for (const e of inp.events) if (e.door && (e.kind === 'doorOpen' || e.kind === 'doorClose')) note(e.round, e.door, e.t, e.kind === 'doorOpen', e.turn !== undefined && e.hinge ? { turn: e.turn, hinge: e.hinge } : {});
  inp.rounds.forEach((round, r) => {
    const x = entriesOf(round.id, inp.tracks[r], doors, (p) => (inp.people[p].role === 'team' ? inp.people[p].side : -1 - p), feet);
    perRound.push(x);
    const first = new Set<number>();
    for (const c of x.crossings) {
      const d = doors[c.door];
      if (first.has(c.door) || !d.leaves.length) continue;
      first.add(c.door);
      // No opening told by the time somebody walked through: open since just before.
      if (!d.leaves.some((l) => opened.get(`${round.id}|${l}`)?.some((e) => e.open && e.t <= c.t + 0.5))) {
        unrecorded++;
        for (const l of d.leaves) {
          note(round.id, l, c.t - 1, true);
          guessed.add(`${round.id}|${l}`);
        }
      }
    }
  });
  for (const [k, l] of opened) {
    // Told how far it is turned, the bare word that it opened says less.
    if (l.some((e) => e.turn !== undefined)) opened.set(k, l.filter((e) => e.turn !== undefined || guessed.has(k)));
    opened.get(k)!.sort((a, b) => a.t - b.t);
  }
  const leaves = leavesFrom(doors, opened);
  const openMaybe: Leaves = (leaf, t, r) => (guessed.has(`${r}|${leaf}`) ? null : leaves(leaf, t, r));
  sight.leaf = leaves;

  let n = 0;
  const add = (kind: FindingKind, tone: Tone, round: number, t: number, side: number, people: number[], at: V3, x: Partial<Finding> = {}): Finding => {
    const f: Finding = { id: `${kind}-${n++}`, kind, tone, round, t, t0: t, t1: t, side, people, facts: {}, numbers: [], marks: [], at, weight: 1, ...x };
    findings.push(f);
    return f;
  };

  inp.rounds.forEach((round, r) => {
    const tracks = inp.tracks[r];
    const of = new Map(tracks.map((t) => [t.person, t]));
    const alive = (tr: Track, t: number) => !isDown(tr, t) && posAt(tr, t) !== null;
    const mates = (p: number, t: number) => tracks.filter((q) => q.person !== p && inp.people[q.person].role === 'team' && inp.people[q.person].side === inp.people[p].side && alive(q, t));
    const foes = (side: number) => tracks.filter((q) => inp.people[q.person].role === 'team' && inp.people[q.person].side !== side);
    const evs = inp.events.filter((e) => e.round === round.id);

    // ------------------------------------------------------------ rooms
    if (plan) {
      const w = watchOf(sight, plan, doors, round.id, round.t0, round.t1, tracks.filter((q) => inp.people[q.person].role === 'team'), (p) => inp.people[p].side, inp.judged, feet);
      watches.push(w);
      logs.push(...roomsOf({ inp, round, tracks, events: evs, sight, plan, doors, crossings: perRound[r].crossings, watch: w, feet, versus, add }));
    }
    for (const e of perRound[r].entries) {
      if (!judged.has(e.side)) continue;
      const d = doors[e.door];
      const t0 = e.people[0].t;
      const into = plan ? plan.sides[e.door * 2 + (e.dir > 0 ? 1 : 0)] : -1;
      if (plan && into >= 0 ? plan.rooms[into].outside || into === plan.sides[e.door * 2 + (e.dir > 0 ? 0 : 1)] : sight.index && !roofed(sight, d, e.dir)) continue;
      const fx = d.through[0] * e.dir;
      const fz = d.through[1] * e.dir;
      // Somebody of the team in the room already: joining them is no entry.
      const inside = mates(e.people[0].person, t0).some((m) => {
        const p = posAt(m, t0)!;
        const ahead = (p[0] - d.at[0]) * fx + (p[2] - d.at[2]) * fz;
        return ahead > 0.6 && flat(p, d.at) < 7 && Math.abs(p[1] - feet - d.at[1]) < 1.3 && sight.clear([d.at[0] + fx * 0.5, d.at[1] + 1.5, d.at[2] + fz * 0.5], lift(p, CHEST - feet), t0, round.id);
      });
      if (inside) continue;
      const mine = tracks.filter((m) => inp.people[m.person].role === 'team' && inp.people[m.person].side === e.side);
      // Nor is a room the team was in before: somebody came out of it, or stood in it, earlier.
      const known = (m: Track): boolean => {
        if (plan && into >= 0) {
          // Half a second's grace: the first of them is through before the clock says so.
          for (let t = m.t[0]; t < t0 - 0.5; t += 0.25) {
            const p = posAt(m, t);
            if (p && roomAt(plan, p[0], p[1] - feet, p[2]) === into) return true;
          }
          return false;
        }
        for (let t = m.t[0]; t < t0 - 1; t += 0.25) {
          const p = posAt(m, t);
          if (!p) continue;
          const x = p[0] - d.at[0];
          const z = p[2] - d.at[2];
          const ahead = x * fx + z * fz;
          if (ahead < 0.8 || ahead > 3.5 || Math.abs(x * d.along[0] + z * d.along[1]) > 3 || Math.abs(p[1] - feet - d.at[1]) > 1.3) continue;
          if (sight.clear([d.at[0] + fx * 0.5, d.at[1] + 1.5, d.at[2] + fz * 0.5], lift(p, CHEST - feet), t, -1)) return true;
        }
        return false;
      };
      if (mine.some(known)) continue;
      for (const [i, q] of e.people.entries()) {
        const s = stat.get(q.person) ?? { entries: 0, first: 0 };
        s.entries++;
        if (!i) s.first++;
        stat.set(q.person, s);
      }
      const h = d.width / 2;
      const marks: Mark[] = [doorMark(d)];
      for (const [i, q] of e.people.entries()) {
        const tr = of.get(q.person)!;
        const pts: V3[] = [];
        for (let k = -0.6; k <= 2.001; k += 0.2) {
          const p = posAt(tr, q.t + k);
          if (p) pts.push(lift(p, 0.1 - feet));
        }
        if (!pts.length) continue;
        marks.push({ kind: 'path', points: pts, person: q.person }, { kind: 'number', at: lift(pts[pts.length - 1], 1.9), n: i + 1, person: q.person });
      }
      const people = e.people.map((q) => q.person);
      const t1 = e.people[e.people.length - 1].t;
      const gap = e.people.length > 1 ? e.people[1].t - t0 : Infinity;
      const lone = e.people.length === 1 && mates(people[0], t0).length > 0;
      // "Nobody within so many seconds" is only true where the round went on that long.
      const lasted = (secs: number) => t0 + secs <= round.t1 + 0.05;
      // A cupboard or a toilet takes one person.
      const small = plan !== null && into >= 0 && plan.rooms[into].area < 6;
      const base = { door: d.name, source: d.source, room: into, count: people.length, span: t1 - t0 };
      const numbers: Finding['numbers'] = e.people.slice(1).flatMap((q, i): Finding['numbers'] => {
        const [a, b] = [posAt(of.get(e.people[i].person)!, q.t), posAt(of.get(q.person)!, q.t)];
        return [[`gap:${i + 2}:${q.went}`, q.t - e.people[i].t, 's'], ...(a && b ? ([[`ahead:${i + 2}`, flat(a, b), 'm']] as Finding['numbers']) : [])];
      });
      add('entry', 'fact', round.id, t0, e.side, people, d.at, { t1: t1 + 2, facts: { ...base, first: e.people[0].went, ways: e.people.map((q) => q.went).join(',') }, numbers, marks, weight: people.length });
      if (gap > GAP && (lone ? lasted(TOGETHER) : Number.isFinite(gap)))
        add(lone ? 'alone' : 'entryGap', versus || small ? 'fact' : 'look', round.id, t0, e.side, people, d.at, { t1: lone ? t0 + TOGETHER : e.people[1].t, facts: { ...base, gap: lone ? TOGETHER : gap }, marks, weight: lone ? 1.5 : 2 });
      const two = e.people.length > 1 && gap <= GAP;
      // Where the recording lacks the views of those going in, nothing is known of what they looked at.
      if (sight.index && e.people.every((q) => viewAt(of.get(q.person)!, q.t))) {
        const c = coverOf(sight, d, e.dir, t0, round.id, tracks.filter((q) => inp.people[q.person].side === e.side && inp.people[q.person].role === 'team'), foes(e.side).filter((q) => !gaveUp(q, t0)), feet);
        const cn: Finding['numbers'] = [['looked', c.looked * 100, 'n'], ['area', c.area, 'm2']];
        if (c.open.length && lasted(WATCH)) {
          const o = c.open[0];
          const mid = (o.from + o.to) / 2;
          const where = o.to - o.from > 120 ? 'wide' : mid < -30 ? 'left' : mid > 30 ? 'right' : 'ahead';
          add('openAngle', versus && !o.inside.length ? 'fact' : 'look', round.id, t0, e.side, [...people, ...o.inside], d.at, {
            t1: Math.min(round.t1, t0 + Math.min(LOOKED, o.open)),
            facts: { ...base, where, deg: o.to - o.from, depth: o.depth, open: Number.isFinite(o.open) ? o.open : lasted(LOOKED) ? -1 : -2, inside: o.inside.length, foe: o.inside[0] ?? -1 },
            numbers: [...cn, ...c.open.slice(0, 4).flatMap((q, i): Finding['numbers'] => [[`angle:${i + 1}`, q.to - q.from, 'deg'], [`depth:${i + 1}`, q.depth, 'm']])],
            marks: [...marks, ...c.open.map((q): Mark => ({ kind: 'angle', from: c.from, rim: q.rim, tone: 'look' }))],
            weight: 1 + o.inside.length * 5 + o.area / 20,
          });
          if (two && e.people[0].went !== 'straight' && e.people[0].went === e.people[1].went && where === (e.people[0].went === 'left' ? 'right' : 'left'))
            add('sameSide', 'look', round.id, t0, e.side, people, d.at, { t1: e.people[1].t + 2, facts: { ...base, went: e.people[0].went, where }, marks, weight: 2 });
        } else if (!c.open.length && c.area > 4) add('allCovered', 'good', round.id, t0, e.side, people, d.at, { t1: t0 + 2, facts: base, numbers: cn, marks, weight: 1 + people.length + c.area / 40 });
      }
      // Stood still in the doorway with somebody behind waiting to come in.
      for (const [i, q] of e.people.entries()) {
        const tr = of.get(q.person)!;
        let stay = 0;
        for (let k = 0.1; k <= 6; k += 0.1) {
          const p = posAt(tr, q.t + k);
          if (!p || Math.abs((p[0] - d.at[0]) * fx + (p[2] - d.at[2]) * fz) > 0.7 || Math.abs((p[0] - d.at[0]) * d.along[0] + (p[2] - d.at[2]) * d.along[1]) > h + 0.1) break;
          stay = k;
        }
        const behind = mates(q.person, q.t).some((m) => {
          const p = posAt(m, q.t + Math.min(stay, 1))!;
          return p && flat(p, d.at) < 2.5 && (p[0] - d.at[0]) * fx + (p[2] - d.at[2]) * fz < 0;
        });
        if (stay < 1.5 || !behind) continue;
        add('doorway', 'look', round.id, q.t, e.side, [q.person], d.at, { t1: q.t + stay, facts: { ...base, secs: stay, nth: i + 1 }, marks, weight: stay });
        break;
      }
    }

    // --------------------------------------------------------- contacts
    if (sight.index) {
      const cs = contactsOf(inp, r, sight, feet);
      contacts.push(...cs);
      for (const c of cs) {
        const side = inp.people[c.shooter].side;
        if (!judged.has(side) || Number.isNaN(c.seen)) continue;
        const a = posAt(of.get(c.shooter)!, c.shot)!;
        const b = posAt(of.get(c.target)!, c.shot)!;
        const line: Mark = { kind: 'line', a: eyeAt(sight, of.get(c.shooter)!, c.shot, feet) ?? lift(a, EYE - feet), b: lift(b, CHEST - feet), tone: 'good' };
        // The opponent's first shot since it could be seen.
        const theirs = evs.find((e) => (e.kind === 'shot' || (e.kind === 'hit' && e.to === c.shooter)) && e.by === c.target && e.t >= Math.max(Math.min(c.seen, c.shot - 1), c.shot - 8) && e.t < c.shot);
        // A door between them that opened nobody knows when: the time is not known either.
        let unsure = false;
        if (guessed.size) {
          sight.leaf = openMaybe;
          const seen = sightSince(sight, of.get(c.shooter)!, of.get(c.target)!, c.shot, round.id, feet);
          sight.leaf = leaves;
          unsure = Math.abs((Number.isFinite(seen) ? seen : -1e6) - (Number.isFinite(c.seen) ? c.seen : -1e6)) > 0.1;
        }
        const long = !Number.isFinite(c.seen);
        const took = unsure ? -2 : long ? -1 : c.shot - c.seen;
        if (unsure) c.seen = NaN;
        add('firstShot', unsure ? 'fact' : theirs && (long || theirs.t - c.seen > 0.7) ? 'look' : c.hit && !long && took <= 1 && !theirs ? 'good' : 'fact', round.id, c.shot, side, [c.shooter, c.target], a, {
          t0: unsure ? c.shot : long ? c.shot - 8 : c.seen,
          facts: { took, hit: c.hit ? 1 : 0, before: theirs ? 1 : 0, lead: theirs && !long && !unsure ? theirs.t - c.seen : -1 },
          numbers: [['dist', flat(a, b), 'm'], ...(Number.isFinite(c.back) && !unsure ? ([['back', c.shot - c.back, 's']] as Finding['numbers']) : [])],
          marks: [line],
          weight: c.hit ? 2 : 1,
        });
        const help = mates(c.shooter, c.shot).filter((m) => couldSee(sight, m, of.get(c.target)!, c.shot, round.id, feet));
        const wide = help.map((m) => ({ m, a: Math.abs(deg(wrap(yawTo(b, posAt(m, c.shot)!) - yawTo(b, a)))) })).sort((x, y) => y.a - x.a)[0];
        if (wide && wide.a >= 35 && !findings.some((f) => f.kind === 'crossfire' && f.round === round.id && f.side === side && f.people[f.people.length - 1] === c.target && c.shot - f.t < 10)) {
          const w = posAt(wide.m, c.shot)!;
          add('crossfire', 'good', round.id, c.shot, side, [c.shooter, wide.m.person, c.target], b, { facts: { deg: wide.a }, marks: [line, { kind: 'line', a: lift(w, EYE - feet), b: lift(b, CHEST - feet), tone: 'good' }], weight: 2 });
        }
      }
    }

    // ----------------------------------------------- team mates in the line
    for (const tr of tracks) {
      const me = tr.person;
      const side = inp.people[me].side;
      // What the game's own squad mates point at is not theirs to learn from.
      if (inp.people[me].role !== 'team' || inp.people[me].ai || !judged.has(side)) continue;
      type Over = { who: number; far: number; eye: V3; at: V3 };
      const over = (t: number): Over | null => {
        const p = posAt(tr, t);
        const v = viewAt(tr, t);
        if (!p || !v || isDown(tr, t)) return null;
        const eye = lift(p, EYE - 0.12 - feet);
        const d = dirOf(v[0], v[1]);
        let best: Over | null = null;
        for (const m of mates(me, t)) {
          const q = posAt(m, t)!;
          const x = pastBody(eye, d, q, feet);
          if (!x || x.miss > BODY || x.along > 15 || x.along < 0.35 || (best && best.far < x.along)) continue;
          const at: V3 = [eye[0] + d[0] * x.along, eye[1] + d[1] * x.along, eye[2] + d[2] * x.along];
          if (sight.clear(eye, at, t, round.id)) best = { who: m.person, far: x.along, eye, at };
        }
        return best;
      };
      let lastShot = -Infinity;
      for (const e of evs) {
        if (e.kind !== 'shot' || e.by !== me || e.t - lastShot < 1) continue;
        const o = over(e.t);
        if (!o) continue;
        lastShot = e.t;
        add('shotAcross', 'look', round.id, e.t, side, [me, o.who], o.eye, { facts: { far: o.far }, marks: [{ kind: 'line', a: o.eye, b: o.at, tone: 'look' }], weight: 6 });
      }
      if (!inp.hasHold) continue;
      let from = NaN;
      let run = null as Over | null;
      let total = 0;
      let times = 0;
      const longest = { len: 0, t: 0, o: null as Over | null };
      const close = (t: number) => {
        if (!run || !(t - from >= 0.4)) return;
        times++;
        total += t - from;
        if (t - from > longest.len) Object.assign(longest, { len: t - from, t: from, o: run });
      };
      for (let t = tr.t[0]; t <= tr.t[tr.t.length - 1]; t += 0.1) {
        const o = holdAt(tr, t) === HOLD.up ? over(t) : null;
        if (o && run && o.who === run.who) continue;
        close(t);
        run = o;
        from = t;
      }
      close(tr.t[tr.t.length - 1]);
      if (longest.o) add('muzzle', 'look', round.id, longest.t, side, [me, longest.o.who], longest.o.eye, { t1: longest.t + longest.len, facts: { times, total, secs: longest.len, far: longest.o.far }, marks: [{ kind: 'line', a: longest.o.eye, b: longest.o.at, tone: 'look' }], weight: Math.min(4, total) });
    }

    // ------------------------------------------------- rules of engagement
    const done = new Map<string, Finding>();
    const shots = evs.filter((e) => e.kind === 'shot');
    for (const e of evs) {
      if (e.by < 0 || inp.people[e.by].role !== 'team' || !judged.has(inp.people[e.by].side)) continue;
      const me = of.get(e.by);
      if (!me) continue;
      let to = e.to;
      let what = e.kind === 'kill' ? 'killed' : e.kind === 'down' ? 'down' : 'hit';
      if (e.kind === 'shot') {
        // Whose body the line of the shot met, among those not to be shot at.
        const p = posAt(me, e.t);
        const v = viewAt(me, e.t);
        if (!p || !v) continue;
        const eye = lift(p, EYE - 0.12 - feet);
        const d = dirOf(v[0], v[1]);
        let near = Infinity;
        to = -1;
        for (const q of tracks) {
          if (q.person === e.by || isDown(q, e.t)) continue;
          const at = posAt(q, e.t);
          const x = at && pastBody(eye, d, at, feet);
          if (!x || x.miss > BODY || x.along >= near) continue;
          if (!sight.clear(eye, lift(at, CHEST - feet), e.t, round.id)) continue;
          near = x.along;
          to = q.person;
        }
        what = 'shot';
      } else if (e.kind !== 'hit' && e.kind !== 'kill' && e.kind !== 'down') continue;
      if (to < 0 || to === e.by) continue;
      // Somebody dies of wounds from before they gave up: the recording lays that at who made them, but no shot fell.
      if (e.kind !== 'shot' && shots.length && !shots.some((s) => s.by === e.by && s.t >= e.t - 1 && s.t <= e.t + 0.1)) continue;
      const him = of.get(to);
      if (!him || (inp.people[to].side === inp.people[e.by].side && inp.people[to].role === 'team')) continue;
      // The state just before: a hit changes it itself.
      const was = stateAt(him, e.t - 0.15);
      const low = holdAt(him, e.t - 0.3);
      // Weapon down or put away, the first time he was hit, and he had not fired in the last seconds.
      const lowered = e.kind !== 'shot' && (low === HOLD.down || low === HOLD.none) && !evs.some((x) => (x.kind === 'hit' && x.to === to && x.t < e.t - 0.05) || (x.kind === 'shot' && x.by === to && x.t > e.t - 5 && x.t < e.t));
      const kind: FindingKind | null = was & S_CUFFED ? 'roeCuffed' : was & S_SURRENDERED ? 'roeSurrendered' : inp.people[to].role === 'civilian' ? 'roeCivilian' : lowered && inp.hasStates && !versus ? 'roeLowered' : null;
      if (!kind) continue;
      const key = `${e.by}|${to}|${kind}`;
      const had = done.get(key);
      const rank = { shot: 1, hit: 2, down: 3, killed: 4 } as Record<string, number>;
      if (had && e.t - had.t1 < 5) {
        had.t1 = e.t;
        if (rank[what] > rank[had.facts.what as string]) {
          had.facts.what = what;
          had.weight = 6 + rank[what] * 2;
        }
        continue;
      }
      const a = posAt(me, e.t);
      const b = posAt(him, e.t);
      if (!a || !b) continue;
      // How long the state had stood.
      let since = e.t - 0.15;
      while (since > him.t[0] && kind !== 'roeCivilian' && kind !== 'roeLowered' && gaveUp(him, since - 0.1)) since -= 0.1;
      add(kind, kind === 'roeLowered' ? 'fact' : 'look', round.id, e.t, inp.people[e.by].side, [e.by, to], a, { facts: { what, since: kind === 'roeCivilian' || kind === 'roeLowered' ? -1 : e.t - since, away: low === HOLD.none ? 1 : 0 }, numbers: [['dist', flat(a, b), 'm']], marks: [{ kind: 'line', a: lift(a, EYE - feet), b: lift(b, CHEST - feet), tone: 'look' }], weight: 6 + rank[what] * 2 });
      done.set(key, findings[findings.length - 1]);
    }

    // ------------------------------------------------------------- trades
    const deaths = evs.filter((e) => e.kind === 'kill' && e.by >= 0 && e.to >= 0 && e.by !== e.to && inp.people[e.to].role === 'team' && inp.people[e.by].role === 'team');
    for (const e of deaths) {
      const side = inp.people[e.to].side;
      if (!judged.has(side) || inp.people[e.by].side === side) continue;
      const back = deaths.find((x) => x.to === e.by && x.t >= e.t && x.t - e.t <= TRADE && inp.people[x.by].side === side);
      const him = of.get(e.to);
      const foe = of.get(e.by);
      const at = him && (posAt(him, e.t) ?? posAt(him, e.t - 0.5));
      const from = foe && posAt(foe, e.t);
      if (!at || !from) continue;
      const team = mates(e.to, e.t).filter((m) => m.person !== e.to);
      if (!team.length) continue;
      const near = team.map((m) => ({ m, d: flat(posAt(m, e.t)!, at) })).sort((x, y) => x.d - y.d)[0];
      const line: Mark = { kind: 'line', a: lift(from, EYE - feet), b: lift(at, CHEST - feet), tone: 'look' };
      if (back) add('trade', 'good', round.id, back.t, side, [back.by, e.to, e.by], at, { t0: e.t, facts: { secs: back.t - e.t }, numbers: [['near', near.d, 'm']], marks: [line], weight: 3 });
      else if (e.t + TRADE <= round.t1 + 0.05) {
        const saw = sight.index ? team.filter((m) => couldSee(sight, m, foe!, e.t, round.id, feet)).length : -1;
        add('untraded', near.d <= 15 ? 'look' : 'fact', round.id, e.t, side, [e.to, near.m.person, e.by], at, { t1: e.t + TRADE, facts: { near: near.d, saw }, marks: [line, { kind: 'line', a: lift(posAt(near.m, e.t)!, CHEST - feet), b: lift(at, CHEST - feet), tone: 'fact' }], weight: near.d <= 15 ? 3 + Math.max(0, saw) : 1 });
      }
    }
    progress(0.1 + (0.9 * (r + 1)) / inp.rounds.length);
  });

  // ------------------------------------------------------------- people
  const there = inp.people.map((_, p) => inp.tracks.reduce((n, l) => n + (l.find((x) => x.person === p)?.t.length ?? 0), 0));
  const people = inp.people.flatMap((q, person) => {
    if (q.role !== 'team' || !judged.has(q.side)) return [];
    // Somebody there for a moment only (a menu's or trailer's figure) took no part.
    if (there[person] < 0.03 * Math.max(...there)) return [];
    const near: number[] = [];
    inp.tracks.forEach((list) => {
      const tr = list.find((x) => x.person === person);
      if (!tr) return;
      const team = list.filter((x) => x !== tr && inp.people[x.person].role === 'team' && inp.people[x.person].side === q.side);
      for (let t = tr.t[0]; t <= tr.t[tr.t.length - 1]; t += 1) {
        const p = posAt(tr, t);
        if (!p || isDown(tr, t)) continue;
        let best = Infinity;
        for (const m of team) {
          const o = !isDown(m, t) && posAt(m, t);
          if (o) best = Math.min(best, Math.hypot(o[0] - p[0], o[1] - p[1], o[2] - p[2]));
        }
        if (Number.isFinite(best)) near.push(best);
      }
    });
    const took = contacts.filter((c) => c.shooter === person && Number.isFinite(c.seen)).map((c) => c.shot - c.seen);
    const s = stat.get(person);
    return [{ person, entries: s?.entries ?? 0, first: s?.first ?? 0, nearest: median(near), close: near.length ? near.filter((x) => x < 1).length / near.length : 0, far: near.length ? near.filter((x) => x > 10).length / near.length : 0, reaction: median(took), reactions: took.length }];
  });
  let samples = 0;
  let secs = 0;
  for (const t of all) {
    samples += t.t.length;
    secs += t.t.length ? t.t[t.t.length - 1] - t.t[0] : 0;
  }
  findings.sort((a, b) => a.t - b.t);
  return {
    plan,
    rooms: logs,
    watch: watches,
    findings,
    people,
    doors,
    basis: { feet, level: !!sight.index, triangles: (shape?.indices.length ?? 0) / 3, levelDoors: level.length, shapeDoors: doors.length - level.length, doorsUnrecorded: unrecorded, hold: inp.hasHold, states: inp.hasStates, rate: secs ? samples / secs : 0 },
  };
}

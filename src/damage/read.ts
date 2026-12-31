/**
 * A recording's damage, read from its rows into the one model of `model.ts`:
 * every hit, blast, fire, flood, crash a unit took, who dealt it with what,
 * the part it struck and what it did. One pass over the rows (in steps, for
 * the frame budget), then the rows that tell one thing twice are joined.
 *
 * Per game, what the rows say (columns any converter may write are in
 * `docs/damage-panel.md`):
 *
 *   War Thunder    `shot` - the shooter's row naming the unit hit (`otherLife`,
 *                  `other`): part struck (`hitPartName`), outcome, modules
 *                  damaged / destroyed, crew hurt, round; `fire_on`/`fire_off`
 *                  on the burning unit with the part; `hit_critical`,
 *                  `hit_severe`; `death` with the killer's weapon; `bailout`.
 *                  From converter 0.13 the health left of each part
 *                  (`damagedHealth`), and `module` rows when a part was
 *                  knocked out or worked again (`partName`, `partHealth`).
 *                  `repair`: an aircraft made whole on an airfield; older
 *                  tables have one at every spawn too, which is no repair.
 *                  No hit points: War Thunder has none.
 *   DCS (Tacview)  `damage` - the damaged unit's row: `Shooter`, `Weapon`,
 *                  `WeaponType`, the point; `death`, `crash`, `eject`. No
 *                  parts, no amount: the recording has neither.
 *   World of Warships `hurt` - the ship's row: damage and health left;
 *                  `impact` - the shooter's row naming the ship hit, the
 *                  point; `damage` with `own` - the recording player's dealt
 *                  damage (its attacker for the `hurt` of that moment).
 *   Deadlock       `damaged` - the victim's row, the attacker's hero in
 *                  `other`; `damage` is the same hit on the dealer's row.
 *   CS2, Valorant, R6, Dota 2: `hurt` - the victim's row, attacker
 *                  `other`, weapon or ability, body part (`hitgroup`),
 *                  damage, health left.
 *   Arma (OCAP)    `hit` / `killed` with `Victim`, `Killer`, `Weapon`.
 *   Squad, IL-2, World of Tanks, any converter: a victim's `hit` / `damage`
 *                  / `struck` / `wounded` row.
 *
 * Fire, flooding and bleeding are spans (`fire_on` .. `fire_off`, or ticks
 * of damage with `damageKind` fire / flooding / bleed joined into one span).
 */

import type { AttributeColumn, Dataset } from '../state/types';
import { columnsPending, columnsRead } from '../data/columnWant';
import { sliceBudget, WAIT, type SliceJob } from '../data/slices';
import {
  isOverTime,
  kindOfAcmiType,
  kindOfWeapon,
  kindWord,
  worse,
  type Coverage,
  type DamageEvent,
  type DamageKind,
  type DamageLog,
  type DamageNote,
  type DamageResult,
  type ModuleRow,
  type ModuleState,
  type Vec3,
} from './model';
import { DamageEvents, DamageEventsBuilder } from './events';
import { sortByKeySteps } from '../data/sortSteps';
import { rowReader } from '../data/packed';
import { wargamingGameOf } from '../data/worldUnits';

type Text = (row: number) => string;
type Num = (row: number) => number;

function find(d: Dataset, names: string[]): AttributeColumn | null {
  for (const n of names) {
    const lower = n.toLowerCase();
    const a = d.attrs.find((c) => c.name.toLowerCase() === lower);
    if (a) return a;
  }
  return null;
}

function text(d: Dataset, ...names: string[]): Text {
  const a = find(d, names);
  if (!a) return () => '';
  if (a.kind === 'category' && a.categories) {
    const at = rowReader(a);
    const cats = a.categories;
    return (r) => cats[at(r)] ?? '';
  }
  const at = rowReader(a);
  return (r) => (Number.isFinite(at(r)) ? String(at(r)) : '');
}

/** The first of these columns that says something on the row. */
function firstText(d: Dataset, ...names: string[]): Text {
  const cols = names.filter((n) => find(d, [n])).map((n) => text(d, n));
  if (cols.length < 2) return cols[0] ?? (() => '');
  return (r) => {
    for (const c of cols) {
      const v = c(r);
      if (v) return v;
    }
    return '';
  };
}

const NONE: Num = () => NaN;
function num(d: Dataset, ...names: string[]): Num {
  const a = find(d, names);
  if (!a || a.kind === 'category') return NONE;
  return rowReader(a);
}

const fin = (v: number): number | null => (Number.isFinite(v) ? v : null);
const list = (s: string): string[] =>
  s
    ? s
        .split(/[,;|]/)
        .map((x) => x.trim())
        .filter(Boolean)
    : [];

/* The events, by what the row is. */
const VICTIM_DAMAGE = /^(hurt|player_hurt|damage|damaged|hit|wound|wounded|struck|hit_?part|impact_taken|damage_taken)$/i;
const SHOOTER_HIT = /^(shot|impact)$/i;
/** A fire starts; not a bare `fire` (a gun firing in most data, `data/fires.ts` FIRE_ON). */
const FIRE_ON = /^(fire_on|on_fire|burning|catch_fire|fire_started)$/i;
const FIRE_OFF = /^(fire_off|fire_out|extinguished)$/i;
const FLOOD_ON = /^(flood_on|flooding_on|flooding|leak_on)$/i;
const FLOOD_OFF = /^(flood_off|flooding_off|flood_out|leak_off)$/i;
const BLEED_ON = /^(bleed_on|bleeding|bleed_start)$/i;
const BLEED_OFF = /^(bleed_off|bleed_stop|bandaged)$/i;
const MODULE = /^module_destroyed$/i;
/** A crew member lost (Gunner, HEAT, PC!): `crewRole`. */
const CREW_LOST = /^crew_ko$/i;
/** The whole unit repaired: an aircraft on its airfield. */
const REPAIR = /^repair(ed)?$/i;
/**
 * A part's change of state on the unit's own row: `moduleState`, the part (`damagePart` in World of Warships, `partName`
 * in War Thunder) and its health (`partHealth`, else `value`), 0..1.
 */
const MODULE_STATE = /^module$/i;
const MODULE_STATES: readonly ModuleState[] = ['damaged', 'out', 'destroyed', 'repaired'];
const MARK = /^hit_(critical|severe)$/i;
const DEATH = /^(death|dead|destroyed|killed|player_death)$/i;
const OCAP_HIT = /^(hit|killed)\b(?!\s*→)/i;
const CRASH = /^crash(ed)?$/i;
const BAILOUT = /^(bailout|bail_out|bailed_out)$/i;
const EJECT = /^(eject|ejected)$/i;

/** War Thunder's `hitOutcome` (and Gunner, HEAT, PC!'s): the kind and what it did. */
const WT_OUTCOME: Record<string, [DamageKind, DamageResult]> = {
  kill: ['penetration', 'kill'],
  critical: ['penetration', 'critical'],
  penetration: ['penetration', 'damage'],
  nonpenetration: ['nopen', 'none'],
  ricochet: ['ricochet', 'none'],
};

/** Seconds round a critical / severe record in which the shooter's hit is the one it means. */
const MARK_WINDOW = 0.6;
/** Seconds before a death in which its killer's hit is the killing one. */
const KILL_WINDOW = 2.5;
/** Seconds within which a victim's damage row and a shooter's hit row on it are one hit. */
const JOIN_WINDOW = 0.35;
/** Seconds between ticks of damage over time that still make one span. */
const TICK_GAP = 1.6;
/** Seconds before a fire within which the hit on the unit lit it. */
const LIT_WINDOW = 1.5;

const STEP_ROWS = 4096;
/** Events a step puts into columns. */
const STEP_EVENTS = 1024;

export function damageLogOf(d: Dataset): DamageLog {
  const g = damageSteps(d);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

const cache = new WeakMap<Dataset, DamageLog>();

/** The number columns the log is read from: a load may leave them in the files until asked for (`columnWant.ts`). */
const DAMAGE_COLUMNS: readonly string[] = [
  'crewDamaged', 'damage', 'value', 'health', 'own', 'hitLocalX', 'hitLocalY', 'hitLocalZ', 'fireLocalX', 'fireLocalY',
  'fireLocalZ', 'floodLocalX', 'floodLocalY', 'floodLocalZ', 'gunId', 'partHealth', 'launchDistance',
];

/** The dataset's damage log if it has been worked out already, else null (nothing is started). */
export function damageLogReady(d: Dataset): DamageLog | null {
  return cache.get(d) ?? null;
}

/** The hits a unit took or dealt up to `time`; fires, floods and bleeding are not hits. */
export function hitsUpTo(log: DamageLog, person: number, time: number, side: 'taken' | 'dealt'): number {
  let n = 0;
  for (const i of (side === 'taken' ? log.byVictim : log.byAttacker).get(person) ?? []) {
    if (log.events.timeAt(i) > time) break;
    if (!isOverTime(log.events.kindAt(i))) n++;
  }
  return n;
}

/** The health a unit had left after what last hurt it in this life, for files that say it only then; NaN where none does. */
export function healthAfterLast(log: DamageLog, person: number, time: number): number {
  // The death of this very moment is part of the life; one longer ago ended it, and what killed them then says nothing of now.
  let died = -Infinity;
  for (const i of log.notesBy.get(person) ?? []) if (log.notes[i].what === 'death' && log.notes[i].time < time - 0.5) died = Math.max(died, log.notes[i].time);
  let v = NaN;
  for (const i of log.byVictim.get(person) ?? []) {
    const at = log.events.timeAt(i);
    if (at > time) break;
    const left = log.events.healthAt(i);
    if (!Number.isNaN(left) && at > died + 0.1) v = Math.max(0, left);
  }
  return v;
}

/** `damageSteps`, kept per dataset (for `useSoon`). */
export function* damageLogSteps(d: Dataset): SliceJob<DamageLog> {
  const had = cache.get(d);
  if (had) return had;
  // Read without them the log named no crew hurt and no place on the unit. Waited for only where frames go on meanwhile.
  if (sliceBudget.ms !== Infinity) while (columnsPending(DAMAGE_COLUMNS)) yield WAIT;
  const log = yield* damageSteps(d);
  cache.set(d, log);
  columnsRead(DAMAGE_COLUMNS);
  return log;
}

/** Where an event came from, while the rows are read: which side's row, to join the two later. */
interface Raw extends DamageEvent {
  side: 'victim' | 'shooter';
  /** Names to find the victim's / attacker's track by, after the pass. */
  victimLife: string;
  attackerLabel: string;
  dropped?: boolean;
  /** A tick of damage over time, to join into its span. */
  tick?: boolean;
  /** A victim's row was found to tell this hit again. */
  joined?: boolean;
  /** The span's end row says what it did in all: its ticks are that amount told again. */
  amountSaid?: boolean;
}

/**
 * World of Tanks tells a shell twice at its victim: `struck` with the point, `hurt` with the health left. One hit;
 * without this every hit counted twice, and a third time in what its shooter dealt.
 */
function joinTankHits(evs: Raw[]): void {
  for (const h of evs) {
    if (h.healthAfter === null || h.dropped) continue;
    const s = evs.find((x) => x !== h && !x.dropped && x.healthAfter === null && x.amount !== null && h.amount !== null && Math.abs(x.time - h.time) <= 0.15 && x.attacker === h.attacker && Math.abs(x.amount - h.amount) < 0.5);
    if (!s) continue;
    s.healthAfter = h.healthAfter;
    s.result = h.result;
    h.dropped = true;
  }
}

/** A value in the message Ready or Not's tables keep in `detail`: `Multicast_TakeDamage {"Damage": 160.0, ...}`; '' not there. */
function ronSaid(detail: string, key: string): string {
  return new RegExp(`"${key}": "?([^",}]+)`).exec(detail)?.[1] ?? '';
}

const EMPTY_LOG: DamageLog = {
  events: DamageEvents.from([]),
  notes: [],
  byVictim: new Map(),
  byAttacker: new Map(),
  notesBy: new Map(),
  byRow: new Map(),
  moduleRows: [],
  moduleRowsBy: new Map(),
  game: '',
  has: { amount: false, part: false, attacker: false, weapon: false, modules: false, overTime: false, health: false, point: false },
  followed: new Set(),
  partStates: false,
};


export function* damageSteps(d: Dataset): SliceJob<DamageLog> {
  if (!d.count || !find(d, ['event', 'events', 'Event'])) return EMPTY_LOG;
  const event = text(d, 'event', 'events');
  const player = text(d, 'player', 'name');
  const other = text(d, 'other');
  // Squad's vehicles stand under the name of the player who claimed them: each entity a life of its own, so the
  // helicopter somebody left burning is not the fire on the tank they sit in now.
  const entity = num(d, 'entity');
  const claimed = !!find(d, ['pawn']) && !!find(d, ['seat']) && !!find(d, ['entity']) && !find(d, ['life']);
  const said = text(d, 'life');
  const life: Text = claimed ? (r) => (Number.isFinite(entity(r)) ? String(entity(r)) : '') : said;
  const otherLife = text(d, 'otherLife');
  const vehicle = text(d, 'Vehicle', 'vehicle');
  const otherVehicle = text(d, 'otherVehicle');
  const weaponName = text(d, 'weaponName');
  const weaponCol = text(d, 'weapon');
  const ammoName = text(d, 'ammoName');
  const ammoType = text(d, 'ammoType');
  const outcome = text(d, 'hitOutcome');
  const partCol = firstText(d, 'damagePart', 'hitPartName', 'partName', 'hitgroup', 'hitBone', 'hitZone', 'plate');
  const modulePart = firstText(d, 'damagePart', 'partName', 'module');
  const crewRole = text(d, 'crewRole');
  const damagedCol = text(d, 'damagedParts');
  const destroyedCol = text(d, 'destroyedParts');
  const leftCol = text(d, 'damagedHealth');
  const damagedFrom = text(d, 'damagedFrom');
  const crewCol = num(d, 'crewDamaged');
  const amountCol = num(d, 'damage', 'value');
  const healthCol = num(d, 'health');
  const kindCol = text(d, 'damageKind');
  // World of Warships' tables have a fire's and a flood's columns both: a flood's are its own.
  const spanId = firstText(d, 'fireId', 'floodId', 'spanId');
  const firePart = firstText(d, 'firePart', 'floodPart');
  const fireNode = text(d, 'fireNode');
  const ownCol = num(d, 'own');
  const lx = num(d, 'hitLocalX'), ly = num(d, 'hitLocalY'), lz = num(d, 'hitLocalZ');
  const either = (a: string, b: string): Num => {
    const [x, y] = [num(d, a), num(d, b)];
    return (r) => (Number.isFinite(x(r)) ? x(r) : y(r));
  };
  const fx = either('fireLocalX', 'floodLocalX'), fy = either('fireLocalY', 'floodLocalY'), fz = either('fireLocalZ', 'floodLocalZ');
  const moduleState = text(d, 'moduleState');
  const partHealth = num(d, 'partHealth');
  const gunId = num(d, 'gunId');
  // Tacview's converter: the shooter, the unit hit, the weapon's type.
  const acmi = !!find(d, ['Shooter']) && !!find(d, ['Target']);
  const shooterCol = text(d, 'Shooter');
  const shooterVehicle = text(d, 'ShooterVehicle');
  const weaponType = text(d, 'WeaponType');
  // OCAP: the victim and killer by name.
  // Arma Reforger's converted tables have the two as entity numbers, and the killer's name in `other` like the rest.
  const ocap = find(d, ['Victim'])?.kind === 'category' && find(d, ['Killer'])?.kind === 'category';
  const victimCol = text(d, 'Victim');
  const killerCol = text(d, 'Killer');
  // Dota 2: the hero hurt and the ability.
  const heroCol = find(d, ['hero']) ? text(d, 'hero') : null;
  const abilityCol = find(d, ['inflictor', 'ability']) ? text(d, 'inflictor', 'ability') : null;
  // Dota 2's own table names the ability in `text`.
  const heroText = heroCol && !abilityCol ? text(d, 'text') : null;
  // Squad: the damage type in `detail`.
  const detailCol = text(d, 'detail');
  // Ready or Not: a `hit` row is the victim's, `target` who shot, the amount and the bone in the game's own message.
  const ron = !!find(d, ['deathReason']) && !!find(d, ['fakeSurrender']);
  const targetCol = text(d, 'target');
  const matchCol = find(d, ['match']) ? text(d, 'match') : null;
  const session = d.sessionId;
  const match: Text = matchCol ?? ((r) => (session ? (d.sessionLabels[session[r]] ?? '') : ''));
  const time = d.time;
  const pid = d.personId;
  const personOf = (r: number) => (pid ? pid[r] : -1);
  const tOf = (r: number) => (time ? time[r] : 0);
  const wt = !!find(d, ['hitOutcome', 'hitShell', 'hitPartName']);
  const wargaming = wargamingGameOf(d);
  const wows = wargaming === 'wows';
  const wot = wargaming === 'wot';
  const textCol = wot ? text(d, 'text') : null;
  /** World of Tanks: the player whose recording it is; the only vehicle whose parts its replay follows. */
  const recorder = new Set<number>();
  // Deadlock writes a hit twice: `damaged` on the victim's row, `damage` on the dealer's. The dealer took none of it.
  const eventNames = new Set((find(d, ['event', 'events'])?.categories ?? []).map((c) => c.toLowerCase()));
  const damageIsDealt = eventNames.has('damaged') && eventNames.has('damage');
  const game = wt ? 'warthunder' : acmi ? 'tacview' : wows ? 'wows' : wot ? 'wot' : find(d, ['hitgroup']) ? 'shooter' : heroCol ? 'dota' : ocap ? 'arma' : '';

  // Who is who: tracks by life, by name and vehicle in a match, by label; each track's last time.
  const byLife = new Map<string, number>();
  const byName = new Map<string, number>();
  const byVehicle = new Map<string, number>();
  /** Who plays a hero in a match: `other` names the hero, not the player. */
  const byHero = new Map<string, number>();
  const heroOfP = new Map<string, string>();
  // Loaded together, matches run on one clock, and a player of several is one track: what it sat in, what burned on it
  // and who hit it a moment before is asked by the track and the match.
  const inMatch = (p: number, m: string) => `${p}\u0000${m}`;
  /** Each track's last time per match and life. */
  const lastTime = new Map<string, number>();
  const livedTo = (p: number, m: string, lf: string, t: number) => {
    const k = `${inMatch(p, m)}\u0000${lf}`;
    lastTime.set(k, Math.max(lastTime.get(k) ?? t, t));
  };
  /** Per track, what its last row said it is, and the latest time of its life so far. */
  const who: ({ t: number; match: string | null; life: string; name: string; hero: string; vehicle: string } | undefined)[] = [];
  const nameOf = new Map<number, string>();
  const vehicleOfP = new Map<string, string>();
  const labels = new Map<string, number>();
  d.personLabels.forEach((l, i) => {
    if (l) labels.set(l, i);
  });

  const raws: Raw[] = [];
  const notes: DamageNote[] = [];
  const marks: { person: number; match: string; life: string; time: number; severity: DamageResult; by: string; row: number }[] = [];
  const modulesLost: { person: number; match: string; life: string; time: number; part: string; row: number }[] = [];
  const open = new Map<string, Raw>();
  const moduleRows: ModuleRow[] = [];
  const repairs: DamageNote[] = [];

  const base = (r: number, kind: DamageKind, kindRecorded: boolean): Raw => ({
    time: tOf(r),
    end: null,
    kind,
    kindRecorded,
    victimPerson: -1,
    victim: '',
    victimVehicle: '',
    life: '',
    match: match(r),
    attackerPerson: -1,
    attacker: '',
    attackerVehicle: '',
    attackerRecorded: true,
    weapon: '',
    ammo: '',
    part: '',
    damaged: [],
    destroyed: [],
    knockedOut: [],
    partsKnown: false,
    crew: null,
    amount: null,
    amountShells: 1,
    healthAfter: null,
    result: 'unknown',
    local: null,
    row: r,
    side: 'victim',
    victimLife: '',
    attackerLabel: '',
  });
  const localAt = (r: number): Vec3 | null => {
    const x = lx(r), y = ly(r), z = lz(r);
    return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) && (x !== 0 || y !== 0 || z !== 0) ? [x, y, z] : null;
  };
  /** The parts a hit's row lists: damaged, knocked out (no health left) and destroyed, and whether that is all of them. */
  const partsOf = (e: Raw, r: number) => {
    const names = list(damagedCol(r));
    const left = leftCol(r).split(',');
    e.partsKnown = damagedFrom(r) === 'health';
    e.knockedOut = names.filter((_, i) => left[i]?.trim() === '0');
    e.damaged = names.filter((_, i) => left[i]?.trim() !== '0');
    e.destroyed = list(destroyedCol(r)).filter((n) => !e.knockedOut.includes(n));
    e.crew = fin(crewCol(r));
  };
  const resultOf = (amount: number | null, health: number | null): DamageResult =>
    health !== null && health <= 0 ? 'kill' : amount === null ? 'unknown' : amount > 0 ? 'damage' : 'none';

  for (let r = 0; r < d.count; r++) {
    if (r % STEP_ROWS === STEP_ROWS - 1) yield;
    const p = personOf(r);
    const t = tOf(r);
    const m = match(r);
    const w = p >= 0 ? (who[p] ??= { t: -Infinity, match: null, life: '', name: '', hero: '', vehicle: '' }) : null;
    // A unit's samples say who it is over and over: its names are gone through when one changes, not on every row (five
    // texts put together a row were gigabytes of them over an evening's battles, and the collections those bring).
    if (w && (w.match !== m || w.life !== life(r) || w.name !== player(r) || (heroCol && w.hero !== heroCol(r)) || w.vehicle !== vehicle(r))) {
      const lf = life(r);
      const pm = inMatch(p, m);
      if (w.match !== m || w.life !== lf) {
        if (w.match !== null) livedTo(p, w.match, w.life, w.t);
        w.t = -Infinity;
      }
      w.match = m;
      w.life = lf;
      w.name = player(r);
      w.hero = heroCol?.(r) ?? '';
      w.vehicle = vehicle(r);
      if (lf && !byLife.has(`${m}\u0000${lf}`)) byLife.set(`${m}\u0000${lf}`, p);
      const nm = player(r);
      if (nm && !nameOf.has(p)) nameOf.set(p, nm);
      if (nm && !byName.has(`${m}\u0000${nm}`)) byName.set(`${m}\u0000${nm}`, p);
      const h = heroCol?.(r);
      if (h && !heroOfP.has(pm)) heroOfP.set(pm, h);
      if (h && !byHero.has(`${m}\u0000${h}`)) byHero.set(`${m}\u0000${h}`, p);
      const v = vehicle(r);
      if (v && !vehicleOfP.has(pm)) vehicleOfP.set(pm, v);
      if (v && !byVehicle.has(`${m}\u0000${v}`)) byVehicle.set(`${m}\u0000${v}`, p);
    }
    if (w && t > w.t) w.t = t;
    const ev = event(r);
    if (wot && p >= 0 && ownCol(r) === 1) recorder.add(p);
    if (!ev || ev === 'position') continue;
    // A World of Tanks health change says why in words (`fire`, `ramming`); `shot` says no more than the shell's own row.
    const kindSaid = kindWord(kindCol(r)) ?? (textCol && /^hurt$/i.test(ev) ? kindWord(textCol(r)) : null);

    // Spans: fire, flooding, bleeding, on the unit that burns.
    const span: DamageKind | null = FIRE_ON.test(ev) ? 'fire' : FLOOD_ON.test(ev) ? 'flooding' : BLEED_ON.test(ev) ? 'bleed' : null;
    const spanEnd: DamageKind | null = FIRE_OFF.test(ev) ? 'fire' : FLOOD_OFF.test(ev) ? 'flooding' : BLEED_OFF.test(ev) ? 'bleed' : null;
    if (span) {
      const e = base(r, span, true);
      e.victimPerson = p;
      e.victim = player(r);
      e.victimVehicle = vehicle(r);
      e.life = life(r);
      e.part = firePart(r) || fireNode(r) || partCol(r);
      e.result = 'damage';
      const fl: Vec3 = [fx(r), fy(r), fz(r)];
      e.local = fl.every(Number.isFinite) ? fl : localAt(r);
      e.weapon = weaponName(r) || weaponCol(r);
      e.attacker = other(r);
      raws.push(e);
      open.set(`${span}\u0000${inMatch(p, m)}\u0000${spanId(r) || '_'}`, e);
      continue;
    }
    if (spanEnd) {
      const id = spanId(r) || '_';
      let key = `${spanEnd}\u0000${inMatch(p, m)}\u0000${id}`;
      if (!open.has(key)) {
        // No id: the oldest of the unit's still open.
        for (const k of open.keys()) if (k.startsWith(`${spanEnd}\u0000${inMatch(p, m)}\u0000`)) {
          key = k;
          break;
        }
      }
      const e = open.get(key);
      if (e) {
        e.end = t;
        // World of Warships: a fire's own damage. With two at once the ticks do not say whose they are.
        const did = wows ? fin(amountCol(r)) : null;
        if (did !== null) {
          e.amount = did;
          e.amountSaid = true;
        }
        open.delete(key);
      }
      continue;
    }
    if (MODULE_STATE.test(ev)) {
      const st = moduleState(r).toLowerCase() as ModuleState;
      const part = modulePart(r);
      if (part && MODULE_STATES.includes(st)) {
        const g = gunId(r);
        moduleRows.push({ time: t, person: p, life: life(r), match: m, id: Number.isFinite(g) ? `${part} ${g + 1}` : part, state: st, health: fin(partHealth(r)) ?? fin(amountCol(r)), by: other(r), row: r });
      }
      continue;
    }
    if (MODULE.test(ev)) {
      modulesLost.push({ person: p, match: m, life: life(r), time: t, part: modulePart(r) || weaponCol(r), row: r });
      continue;
    }
    if (CREW_LOST.test(ev)) {
      modulesLost.push({ person: p, match: m, life: life(r), time: t, part: crewRole(r) || 'crew', row: r });
      continue;
    }
    if (REPAIR.test(ev)) {
      repairs.push({ time: t, what: 'repair', person: p, life: life(r), match: m, by: '', weapon: '', row: r });
      continue;
    }
    const mk = MARK.exec(ev);
    if (mk) {
      marks.push({ person: p, match: m, life: life(r), time: t, severity: 'critical', by: weaponCol(r), row: r });
      continue;
    }
    if (BAILOUT.test(ev) || EJECT.test(ev)) {
      notes.push({ time: t, what: BAILOUT.test(ev) ? 'bailout' : 'eject', person: p, life: life(r), match: m, by: '', weapon: '', row: r });
      continue;
    }
    if (CRASH.test(ev)) {
      const e = base(r, 'crash', true);
      e.victimPerson = p;
      e.victim = player(r);
      e.victimVehicle = vehicle(r);
      e.life = life(r);
      e.result = 'kill';
      raws.push(e);
      continue;
    }
    // OCAP's victim rows: who, by whom, with what.
    if (ocap) {
      const om = OCAP_HIT.exec(ev);
      if (om) {
        const kill = om[1].toLowerCase() === 'killed';
        const w = weaponCol(r);
        const e = base(r, kindSaid ?? kindOfWeapon(w), !!kindSaid);
        e.victimPerson = p;
        e.victim = victimCol(r) || player(r);
        e.victimVehicle = vehicle(r);
        e.attacker = killerCol(r);
        e.attackerLabel = killerCol(r);
        e.weapon = w;
        e.result = kill ? 'kill' : 'damage';
        e.part = partCol(r);
        raws.push(e);
        if (kill) notes.push({ time: t, what: 'death', person: p, life: '', match: m, by: killerCol(r), weapon: w, row: r });
        continue;
      }
    }
    if (DEATH.test(ev)) {
      const by = acmi ? shooterCol(r) : ocap ? killerCol(r) : other(r);
      notes.push({ time: t, what: 'death', person: p, life: life(r), match: m, by, weapon: weaponName(r) || weaponCol(r), kind: kindSaid ?? undefined, part: ron ? ronSaid(detailCol(r), 'LastBoneHit').toLowerCase() || undefined : undefined, row: r });
      // The death's own kind, where the converter says (World of Warships' death reason): a hit the rows had not.
      if (kindSaid) {
        const e = base(r, kindSaid, true);
        e.victimPerson = p;
        e.victim = player(r);
        e.victimVehicle = vehicle(r);
        e.life = life(r);
        e.attacker = by;
        e.attackerLabel = by;
        e.weapon = weaponName(r) || weaponCol(r);
        e.result = 'kill';
        e.tick = true; // joins a hit of the moment rather than counting twice
        raws.push(e);
      }
      continue;
    }
    // The shooter's row naming the unit it hit.
    if (SHOOTER_HIT.test(ev) && (otherVehicle(r) || otherLife(r)) && !acmi) {
      const w = weaponName(r) || weaponCol(r);
      const an = ammoName(r);
      const out = WT_OUTCOME[outcome(r)];
      const at = ammoType(r);
      const explosive = /^(he|heat|hesh|hefs|hei|explosive|frag|atgm)/i.test(at.trim());
      let kind: DamageKind;
      let recorded = false;
      if (kindSaid) {
        kind = kindSaid;
        recorded = true;
      } else if (explosive) kind = 'explosion';
      else if (out) {
        kind = out[0];
        recorded = true;
      } else kind = kindOfWeapon(w, an, at);
      const e = base(r, kind, recorded);
      e.side = 'shooter';
      e.victim = other(r);
      e.victimVehicle = otherVehicle(r);
      e.victimLife = otherLife(r);
      e.attackerPerson = p;
      e.attacker = player(r);
      e.attackerVehicle = vehicle(r);
      e.weapon = w;
      e.ammo = an || (at && !/^(kinetic|explosive)$/i.test(at) ? at : '');
      e.part = partCol(r);
      partsOf(e, r);
      e.amount = fin(amountCol(r));
      e.local = localAt(r);
      e.result = out ? out[1] : e.amount !== null ? (e.amount > 0 ? 'damage' : 'none') : 'unknown';
      if (e.destroyed.length) e.result = worse(e.result, 'destroyed');
      else if ((e.damaged.length || e.knockedOut.length) && (e.result === 'unknown' || e.result === 'none')) e.result = 'damage';
      else if (e.partsKnown && e.result === 'unknown') e.result = 'none';
      raws.push(e);
      continue;
    }
    // A World of Warships `damage` row of the recording player: damage it dealt.
    if (wows && /^damage$/i.test(ev) && ownCol(r) === 1) {
      const e = base(r, kindSaid ?? 'unknown', !!kindSaid);
      e.side = 'shooter';
      e.victim = other(r);
      e.victimVehicle = otherVehicle(r);
      e.attackerPerson = p;
      e.attacker = player(r);
      e.attackerVehicle = vehicle(r);
      e.amount = fin(amountCol(r));
      e.part = partCol(r);
      e.result = resultOf(e.amount, fin(healthCol(r)));
      e.tick = true; // only names the attacker of the `hurt` of the moment, where there is one
      raws.push(e);
      continue;
    }
    // World of Warships' `damage` rows are only ever the recording player's dealt damage.
    if (wows && /^damage$/i.test(ev)) continue;
    // World of Tanks' are the attacker's half of a `hurt` row, which names both.
    if (wot && /^damage$/i.test(ev)) continue;
    if (damageIsDealt && /^damage$/i.test(ev)) continue;
    // A victim's row: the damage it took.
    if (VICTIM_DAMAGE.test(ev)) {
      if (acmi && !/^damage(d)?$/i.test(ev)) continue; // Tacview's `hit` rows are the weapon's; its `damage` row is the unit's
      const w = abilityCol?.(r) || heroText?.(r) || weaponName(r) || weaponCol(r) || (ron ? '' : detailCol(r));
      const amount = fin(amountCol(r)) ?? (ron ? fin(Number(ronSaid(detailCol(r), 'Damage') || NaN)) : null);
      const health = ron ? null : fin(healthCol(r));
      let kind: DamageKind;
      let recorded = false;
      if (kindSaid) {
        kind = kindSaid;
        recorded = true;
      } else if (acmi) kind = kindOfAcmiType(weaponType(r)) ?? kindOfWeapon(w);
      else if (abilityCol?.(r) || heroText?.(r)) kind = 'ability';
      else kind = kindOfWeapon(w, ammoName(r), ammoType(r));
      // A World of Tanks shell's later points: rows of their own with no damage, the same moment.
      if (/^struck$/i.test(ev) && amount === null) {
        const prev = raws[raws.length - 1];
        if (prev && prev.row !== r && prev.victimPerson === p && prev.time === t) continue;
      }
      const e = base(r, kind, recorded);
      e.victimPerson = p;
      e.victim = (heroCol?.(r) && player(r)) || player(r) || heroCol?.(r) || '';
      e.victimVehicle = heroCol?.(r) || vehicle(r);
      e.life = life(r);
      e.attacker = acmi ? shooterCol(r) : other(r) || (ron ? targetCol(r) : '');
      e.attackerLabel = e.attacker;
      e.attackerVehicle = acmi ? shooterVehicle(r) || otherVehicle(r) : '';
      e.weapon = w;
      e.ammo = ammoName(r);
      e.part = partCol(r);
      partsOf(e, r);
      e.amount = amount;
      e.healthAfter = health;
      e.local = localAt(r);
      e.result = resultOf(amount, health);
      if (isOverTime(kind)) e.tick = true;
      raws.push(e);
    }
  }
  who.forEach((w, p) => w && livedTo(p, w.match ?? '', w.life, w.t));
  yield;

  // Each event's victim and attacker tracks, where the rows only named them.
  const lookup = (m: string, lifeId: string, name: string, veh: string, label: string): number => {
    if (lifeId) {
      const p = byLife.get(`${m}\u0000${lifeId}`);
      if (p !== undefined) return p;
    }
    if (label) {
      const p = labels.get(label);
      if (p !== undefined) return p;
    }
    if (name) {
      const p = byName.get(`${m}\u0000${name}`);
      if (p !== undefined) return p;
    }
    if (veh) {
      const p = byVehicle.get(`${m}\u0000${veh}`);
      if (p !== undefined) return p;
    }
    return -1;
  };
  for (const e of raws) {
    if (e.victimPerson < 0) e.victimPerson = lookup(e.match, e.victimLife, e.victim, e.victimVehicle, '');
    if (e.attackerPerson < 0 && (e.attacker || e.attackerLabel)) e.attackerPerson = lookup(e.match, '', e.attacker, '', e.attackerLabel);
    if (e.attackerPerson < 0 && e.attacker) {
      const p = byHero.get(`${e.match}\u0000${e.attacker}`);
      if (p !== undefined) {
        e.attackerPerson = p;
        e.attackerVehicle = heroOfP.get(inMatch(p, e.match)) ?? '';
        e.attacker = nameOf.get(p) || d.personLabels[p] || e.attacker;
      }
    }
    if (!e.victim && e.victimPerson >= 0) e.victim = nameOf.get(e.victimPerson) ?? '';
    if (!e.victimVehicle && e.victimPerson >= 0) e.victimVehicle = vehicleOfP.get(inMatch(e.victimPerson, e.match)) ?? '';
    if (!e.attackerVehicle && e.attackerPerson >= 0) e.attackerVehicle = vehicleOfP.get(inMatch(e.attackerPerson, e.match)) ?? '';
    if (!e.life && e.victimLife) e.life = e.victimLife;
    // A fire never put out burns to the last row of the unit's life.
    if (isOverTime(e.kind) && !e.tick && e.end === null && e.victimPerson >= 0) e.end = lastTime.get(`${inMatch(e.victimPerson, e.match)}\u0000${e.life}`) ?? e.time;
  }
  yield;

  // By victim, in time order, to join rows that tell one thing twice.
  const perVictim = new Map<string, Raw[]>();
  for (const e of raws) {
    if (e.victimPerson < 0) continue;
    const k = inMatch(e.victimPerson, e.match);
    let l = perVictim.get(k);
    if (!l) perVictim.set(k, (l = []));
    l.push(e);
  }
  let n = 0;
  for (const evs of perVictim.values()) {
    if (++n % 256 === 0) yield;
    evs.sort((a, b) => a.time - b.time || a.row - b.row);
    if (wot) joinTankHits(evs);
    // Squad says each loss twice: what did it, and the health it left. One hit, or one tick of a fire: a helicopter
    // that burned for six minutes showed 370 hits.
    if (claimed) {
      const left = new Map<string, number>();
      for (const h of evs) {
        if (h.dropped || h.healthAfter === null) continue;
        // The points lost: the health before less the health after, as the file gives no other number.
        const before = left.get(h.life);
        if (before !== undefined && h.amount === null && before > h.healthAfter) h.amount = Math.round((before - Math.max(0, h.healthAfter)) * 1000) / 1000;
        left.set(h.life, h.healthAfter);
        if (h.weapon || h.attacker || h.tick) continue;
        const same = evs.find((s) => s !== h && !!s.weapon && !s.dropped && s.healthAfter === null && s.life === h.life && Math.abs(s.time - h.time) <= 0.02);
        if (!same) continue;
        same.healthAfter = h.healthAfter;
        same.amount ??= h.amount;
        if (same.result === 'unknown') same.result = h.result;
        h.dropped = true;
      }
    }
    const direct = evs.filter((e) => !isOverTime(e.kind) && !e.tick && e.kind !== 'crash' && !e.dropped);
    // The recording player's dealt damage names the attacker of the victim's `hurt` of that moment.
    for (const e of evs) {
      if (!(e.tick && e.side === 'shooter')) continue;
      const hurt = evs.find((h) => h.side === 'victim' && !h.dropped && !h.attacker && Math.abs(h.time - e.time) < 0.05 && (h.amount === null || e.amount === null || Math.abs(h.amount - e.amount) < 0.5));
      if (hurt) {
        hurt.attacker = e.attacker;
        hurt.attackerPerson = e.attackerPerson;
        hurt.attackerVehicle = e.attackerVehicle;
        hurt.attackerRecorded = false;
        if (e.kindRecorded && !hurt.kindRecorded) {
          hurt.kind = e.kind;
          hurt.kindRecorded = true;
        }
        e.dropped = true;
      } else {
        e.tick = false; // no hurt to join: damage dealt in its own right
      }
    }
    // A victim's damage row and the shooter's hit row on it at the same moment: one hit.
    for (const h of evs) {
      if (h.side !== 'victim' || h.dropped || h.tick || isOverTime(h.kind) || h.kind === 'crash') continue;
      const near = (s: Raw) => s.side === 'shooter' && !s.dropped && s.time >= h.time - JOIN_WINDOW && s.time <= h.time + 0.1 && !(h.attacker && s.attacker && h.attacker !== s.attacker);
      // The shooter's row already holds this booking's damage (the game's own per-shell report): the same hit told twice.
      const same = h.amount !== null ? direct.find((s) => near(s) && s.amount !== null && !s.joined && Math.abs(s.amount - h.amount!) < 0.5) : undefined;
      if (same) {
        same.joined = true;
        if (same.healthAfter === null) same.healthAfter = h.healthAfter;
        if (!same.part) same.part = h.part;
        h.dropped = true;
        continue;
      }
      // The game booked one number for the shells of the moment without one of their own: on the first, said as theirs together.
      const group = direct.filter((s) => near(s) && s.amount === null);
      let best: Raw | null = null;
      for (const s of group) if (!best || Math.abs(s.time - h.time) < Math.abs(best.time - h.time)) best = s;
      if (!best) continue;
      best.amountShells = Math.max(1, group.length);
      best.amount = h.amount;
      best.healthAfter = h.healthAfter;
      best.result = worse(best.result === 'unknown' ? 'damage' : best.result, h.result);
      if (!best.part) best.part = h.part;
      if (h.kindRecorded && !best.kindRecorded) {
        best.kind = h.kind;
        best.kindRecorded = true;
      }
      h.dropped = true;
    }
    // Ticks of damage over time into their span (`fire_on`), else joined into spans of their own.
    let last: Raw | null = null;
    for (const e of evs) {
      if (!e.tick || e.dropped || e.side === 'shooter') continue;
      if (!isOverTime(e.kind)) {
        // A death's own kind: the hit of the moment if there is one, else a kill of its own.
        const hit = direct.find((h) => !h.dropped && h !== e && Math.abs(h.time - e.time) <= KILL_WINDOW && h.time <= e.time + 0.1);
        if (hit) e.dropped = true;
        else e.tick = false;
        continue;
      }
      const span = evs.find((s) => s !== e && !s.tick && s.kind === e.kind && s.life === e.life && s.time <= e.time + 0.1 && (s.end ?? Infinity) + 0.5 >= e.time);
      if (span) {
        if (!span.amountSaid) span.amount = (span.amount ?? 0) + (e.amount ?? 0);
        if (e.healthAfter !== null) span.healthAfter = e.healthAfter;
        if (!span.attacker && e.attacker) {
          span.attacker = e.attacker;
          span.attackerPerson = e.attackerPerson;
        }
        e.dropped = true;
        continue;
      }
      if (last && last.kind === e.kind && last.life === e.life && last.attacker === e.attacker && e.time - (last.end ?? last.time) <= TICK_GAP) {
        last.end = e.time;
        last.amount = last.amount === null && e.amount === null ? null : (last.amount ?? 0) + (e.amount ?? 0);
        if (e.healthAfter !== null) last.healthAfter = e.healthAfter;
        if (e.result === 'kill') last.result = 'kill';
        e.dropped = true;
      } else {
        e.end = e.time;
        last = e;
      }
    }
    // A fire or flood with no attacker: the hit on the unit just before lit it.
    for (const e of evs) {
      if (e.dropped || !isOverTime(e.kind) || e.attacker) continue;
      let hit: Raw | null = null;
      for (const h of direct) {
        if (h.dropped || h.time > e.time + 0.1) continue;
        if (h.time >= e.time - LIT_WINDOW && (h.attacker || h.attackerVehicle)) hit = h;
      }
      if (hit) {
        e.attacker = hit.attacker;
        e.attackerPerson = hit.attackerPerson;
        e.attackerVehicle = hit.attackerVehicle;
        e.attackerRecorded = false;
        if (!e.weapon) e.weapon = hit.ammo || hit.weapon;
      }
    }
  }
  yield;

  // War Thunder's critical / severe records: the shooter's hit nearest in time, else one of its own.
  for (const mk of marks) {
    const pm = inMatch(mk.person, mk.match);
    const evs = perVictim.get(pm) ?? [];
    let best: Raw | null = null;
    for (const h of evs) {
      if (h.dropped || isOverTime(h.kind) || h.tick) continue;
      if (h.time < mk.time - MARK_WINDOW || h.time > mk.time + 0.1) continue;
      if (!best || Math.abs(h.time - mk.time) < Math.abs(best.time - mk.time)) best = h;
    }
    if (best) best.result = worse(best.result, mk.severity);
    else {
      const e = base(mk.row, 'unknown', false);
      e.victimPerson = mk.person;
      e.victim = nameOf.get(mk.person) ?? '';
      e.victimVehicle = vehicleOfP.get(pm) ?? '';
      e.life = mk.life;
      // War Thunder writes the shooter's vehicle in `weapon` on these rows.
      e.attackerVehicle = mk.by;
      e.attackerRecorded = false;
      e.result = mk.severity;
      raws.push(e);
      if (!perVictim.has(pm)) perVictim.set(pm, []);
      perVictim.get(pm)!.push(e);
    }
  }
  // Destroyed modules (older War Thunder tables): onto the hit of that moment.
  for (const ml of modulesLost) {
    const evs = perVictim.get(inMatch(ml.person, ml.match)) ?? [];
    let hit: Raw | null = null;
    for (const h of evs) if (!h.dropped && !isOverTime(h.kind) && !h.tick && h.time <= ml.time + 0.1 && h.time >= ml.time - 0.6) hit = h;
    if (hit) {
      if (ml.part && !hit.destroyed.includes(ml.part) && !hit.knockedOut.includes(ml.part)) hit.destroyed.push(ml.part);
      if (!hit.knockedOut.includes(ml.part)) hit.result = worse(hit.result, 'destroyed');
    }
  }
  // A repair of the whole unit is one only where something was broken before in that life (War Thunder tables before
  // converter 0.13 have a row at every spawn), and since the repair before it.
  moduleRows.sort((a, b) => a.time - b.time);
  const moduleRowsBy = new Map<number, number[]>();
  moduleRows.forEach((m, i) => {
    if (m.person < 0) return;
    let l = moduleRowsBy.get(m.person);
    if (!l) moduleRowsBy.set(m.person, (l = []));
    l.push(i);
  });
  // World of Tanks tells the shell and what it broke apart: together again, by the shooter and the moment.
  if (wot) {
    for (const x of moduleRows) {
      if (x.state === 'repaired' || !x.by) continue;
      const hit = (perVictim.get(inMatch(x.person, x.match)) ?? []).find((h) => !h.dropped && h.attacker === x.by && Math.abs(h.time - x.time) <= 0.15);
      if (!hit) continue;
      (x.state === 'damaged' ? hit.damaged : hit.knockedOut).push(x.id);
      if (hit.result === 'none' || hit.result === 'unknown') hit.result = 'damage';
    }
  }
  const mended = new Map<string, number>();
  for (const rp of repairs.sort((a, b) => a.time - b.time)) {
    if (++n % 256 === 0) yield;
    const pm = inMatch(rp.person, rp.match);
    const k = `${pm}\u0000${rp.life}`;
    const since = mended.get(k) ?? -Infinity;
    const hurt =
      (perVictim.get(pm) ?? []).some((h) => !h.dropped && h.life === rp.life && h.result !== 'none' && h.time > since && h.time <= rp.time) ||
      (moduleRowsBy.get(rp.person) ?? []).map((i) => moduleRows[i]).some((x) => x.life === rp.life && x.match === rp.match && x.state !== 'repaired' && x.time > since && x.time <= rp.time);
    if (!hurt) continue;
    mended.set(k, rp.time);
    notes.push(rp);
  }
  // Deaths: the killer's last hit before is the killing one.
  const seen = new Map<string, number>();
  const keptNotes: DamageNote[] = [];
  for (const nt of notes.sort((a, b) => a.time - b.time)) {
    if (nt.what === 'death') {
      // `dead` and `death` of one moment (War Thunder writes both): one death.
      const prev = seen.get(inMatch(nt.person, nt.match));
      if (prev !== undefined && Math.abs(keptNotes[prev].time - nt.time) < 1) {
        const k = keptNotes[prev];
        if (!k.by) k.by = nt.by;
        if (!k.weapon) k.weapon = nt.weapon;
        k.kind ??= nt.kind;
        k.part ??= nt.part;
        continue;
      }
      seen.set(inMatch(nt.person, nt.match), keptNotes.length);
    }
    keptNotes.push(nt);
  }
  for (const nt of keptNotes) {
    if (nt.what !== 'death') continue;
    const pm = inMatch(nt.person, nt.match);
    const evs = perVictim.get(pm) ?? [];
    // What burns on after the end is a wreck: the fire on the unit was as long as the unit.
    for (const e of evs) if (!e.dropped && isOverTime(e.kind) && e.end !== null && e.life === nt.life && e.time <= nt.time && e.end > nt.time) e.end = nt.time;
    let hit: Raw | null = null;
    for (const h of evs) {
      if (h.dropped || h.time > nt.time + 0.2 || h.time < nt.time - KILL_WINDOW) continue;
      if (nt.by && h.attacker && h.attacker !== nt.by && h.attackerLabel !== nt.by) continue;
      if (!h.tick || isOverTime(h.kind)) hit = h;
    }
    if (hit) {
      hit.result = 'kill';
      if (!hit.attacker && nt.by) hit.attacker = nt.by;
    } else if (nt.by || nt.weapon) {
      // A death with a killer and no hit in the rows: the kill itself, so the summary has it.
      const e = base(nt.row, kindOfWeapon(nt.weapon), false);
      e.victimPerson = nt.person;
      e.victim = nameOf.get(nt.person) ?? '';
      e.victimVehicle = vehicleOfP.get(pm) ?? '';
      e.life = nt.life;
      e.attacker = nt.by;
      e.attackerPerson = lookup(nt.match, '', nt.by, '', nt.by);
      e.attackerVehicle = e.attackerPerson >= 0 ? (vehicleOfP.get(inMatch(e.attackerPerson, nt.match)) ?? '') : '';
      e.weapon = nt.weapon;
      e.result = 'kill';
      raws.push(e);
    }
  }
  yield;

  // In time order, then the file's; as columns, their indices and what they say at all in one go, a step at a time: an
  // evening's battles have tens of thousands.
  const kept = raws.filter((e) => !e.dropped);
  const order = Uint32Array.from(kept, (_, i) => i);
  yield* sortByKeySteps(order, Float64Array.from(kept, (e) => e.row));
  yield* sortByKeySteps(order, Float64Array.from(kept, (e) => e.time));
  yield;
  const events = new DamageEventsBuilder(kept.length);
  const byVictim = new Map<number, number[]>();
  const byAttacker = new Map<number, number[]>();
  const push = (m: Map<number, number[]>, k: number, i: number) => {
    if (k < 0) return;
    let l = m.get(k);
    if (!l) m.set(k, (l = []));
    l.push(i);
  };
  const byRow = new Map<number, number>();
  const has: Coverage = { amount: false, health: false, part: false, modules: moduleRows.length > 0, attacker: false, weapon: false, overTime: false, point: false };
  const partStates = !!find(d, ['moduleState']);
  const followed = new Set<number>(moduleRowsBy.keys());
  for (let i = 0; i < order.length; i++) {
    if (i % STEP_EVENTS === STEP_EVENTS - 1) yield;
    const e = kept[order[i]];
    events.push(e);
    byRow.set(e.row, i);
    push(byVictim, e.victimPerson, i);
    if (e.attackerPerson !== e.victimPerson) push(byAttacker, e.attackerPerson, i);
    has.amount ||= e.amount !== null;
    has.health ||= e.healthAfter !== null;
    has.part ||= !!e.part;
    has.modules ||= e.partsKnown || e.damaged.length > 0 || e.destroyed.length > 0;
    has.attacker ||= !!e.attacker || !!e.attackerVehicle;
    has.weapon ||= !!e.weapon || !!e.ammo;
    has.overTime ||= isOverTime(e.kind);
    has.point ||= e.local !== null;
    if (e.partsKnown || (wows && partStates)) followed.add(e.victimPerson);
  }
  const notesBy = new Map<number, number[]>();
  keptNotes.forEach((nt, i) => push(notesBy, nt.person, i));
  // World of Warships writes every ship's modules; War Thunder those of the units its replay follows; World of Tanks
  // those of the recording player's tank.
  // No row at all: nothing was hit, or this game version's replays do not say. The file does not tell which.
  if (wot && moduleRows.length) for (const p of recorder) followed.add(p);
  followed.delete(-1);
  return { events: events.finish(), notes: keptNotes, byVictim, byAttacker, notesBy, byRow, moduleRows, moduleRowsBy, game, has, followed, partStates };
}

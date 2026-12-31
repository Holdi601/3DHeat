/**
 * The hits on vehicles a recording holds, each in the frame of the vehicle
 * that was hit, with what the hit did: what the vehicle heatmap shows on its
 * figure.
 *
 * Read from columns any converter can write (the convention, metres in the
 * figure frame: x forward, y up, z right):
 *
 *   hitLocalX/Y/Z   the hit point on the unit hit, in its own frame
 *   hitDirX/Y/Z     the way the shot travelled, in the same frame (optional)
 *   otherVehicle    the vehicle hit, when the row is the shooter's
 *   otherLife       that unit's life, to tie hits to its death (optional)
 *   hitPart         a number the game gives the hit (optional)
 *   hitgroup        the body part hit (CS2)
 *   hitComponent, hitU/V/W, hitExitU/V/W
 *                   a collision component and where the shell went in and
 *                   where its path ended, as fractions of the component's
 *                   box (World of Tanks; placed on the figure by `boxes.ts`)
 *
 * Per game, the rows:
 *
 *   War Thunder   `shot` - the shooter's row, the unit hit `other`; what a
 *                 hit did from the `hit_critical`, `hit_severe`,
 *                 `module_destroyed` and death rows that follow it
 *   CS2           `hurt` - the victim's row, the attacker `other`, with the
 *                 damage, the armour's and the health left
 *   World of Tanks `struck` - the victim's row, one a point, the damage on
 *                 the first (none: it bounced or did not get through)
 *   World of Warships `impact` - the shooter's row; on a ship it names the
 *                 ship and the point in its frame, `reason` the hit type
 *   Squad         `hit` - a vehicle's row where a shell struck it (the impact
 *                 in the world, placed in the vehicle's frame from its own
 *                 rows when the converter gives no point), the damage type in
 *                 `detail`, the damage from the `damaged` row of the moment
 *   Arma (OCAP)   `hit` / `killed` - the victim's row, `Killer`,
 *                 `Weapon`, `Distance`: who, with what, from how far; no point
 *   Dota 2        `hurt` without a hitgroup - the hero's row, the attacker
 *                 `other`, the damage `value`, the ability `text`; no point
 *   IL-2          `hit` / `damage` with `local_x/y/z` - the player's own
 *                 aircraft, the point in its frame, the force
 *   Ready or Not  `impact` - the victim's row, the shooter `target`, the bone
 *                 and the place in the world (heat3d-ron 0.3.3), put into
 *                 the frame of the person's own row of the moment; the
 *                 damage from their `hit` row of the moment. A `hit` with no
 *                 impact stands at the person's own place: no point
 *   Any           a victim's row (`hit`, `impact`, `hurt`, `wounded`...) with
 *                 `hitBone` (a skeleton bone, a hit zone, an Arma selection)
 *                 or `hitLocalX/Y/Z`
 *   Tacview ACMI  see `acmiHits.ts`
 */

import type { AttributeColumn, Dataset } from '../state/types';
import type { Vec3 } from '../race/geometry';
import { HitStore } from './hitStore';
import { regionOf } from './regions';
import { acmiHitsSteps, isAcmiData } from './acmiHits';
import { localFromWorld } from './places';
import { columnsPending, columnsRead } from '../data/columnWant';
import { markSlicePending, runSlice, sliceLeft } from '../data/slices';
import { vehicleWorkDone } from '../state/vehicleStore';
import { rowReader } from '../data/packed';
import { personRowsSteps } from '../data/flight';
import { matchIdsOf } from '../data/matchRows';
import { moduleGroup } from '../damage/model';
import { notSaid, partsOfHit, type HitPart, type PartsBasis } from './hitParts';

export type HitKind = 'hit' | 'module';

/**
 * What a hit did, worst first: it killed (the killing shot), destroyed a
 * module, was a critical or a severe hit (the game's words), did damage,
 * did none (bounced or did not get through), or nothing is known.
 */
export type Outcome = 'kill' | 'module' | 'critical' | 'severe' | 'damage' | 'nodamage' | 'hit';
export const OUTCOMES: Outcome[] = ['kill', 'module', 'critical', 'severe', 'damage', 'nodamage', 'hit'];
const RANK: Record<Outcome, number> = { kill: 0, module: 1, critical: 2, severe: 3, damage: 4, nodamage: 5, hit: 6 };

/** A World of Tanks point as sent: its component and where in that component's box (0..1 each axis). */
export interface BoxPoint {
  component: number;
  entry: Vec3;
  exit: Vec3 | null;
  /** The victim's turret yaw then, radians, + to the right; null when not known. */
  turret: number | null;
}

export interface VehicleHit {
  /** The hit's index in its set's `hits`. */
  id: number;
  /** Whose place the dataset row `row` holds: the victim's (a hurt, a struck) or the shooter's (a shot). */
  side: 'victim' | 'shooter';
  /** The victim's and the shooter's tracks (person ids) where the data ties them; -1: found by name. */
  victimPerson: number;
  shooterPerson: number;
  /** Metres from the shooter to the victim, where the data says. */
  distance: number | null;
  /** The vehicle hit, as the data names it (a War Thunder id, "soldier" for a shooter's people). */
  vehicle: string;
  victim: string;
  /** The victim's life ('' when unknown): hits of one life end in one death. */
  life: string;
  shooter: string;
  shooterVehicle: string;
  weapon: string;
  match: string;
  time: number;
  /** The dataset row it came from. */
  row: number;
  /** The point in the vehicle's frame (m: x forward, y up, z right); null when only a region or a box is known. */
  local: Vec3 | null;
  /** Where the shell's path ended (a penetration's exit), same frame; null when not known. */
  exit: Vec3 | null;
  /** A point in a component's box, to be placed on the figure (World of Tanks). */
  box: BoxPoint | null;
  /** The way the shot travelled in the vehicle's frame, a unit vector; null when not known. */
  dir: Vec3 | null;
  /** The body region (CS2 hitgroup), or null. */
  region: string | null;
  /** A destroyed module's number, or the hit's part number as sent; null when none. */
  part: number | null;
  /** The game's own code for the hit (a hit type, a flag), '' when none. */
  code: string;
  damage: number | null;
  armorDamage: number | null;
  /** The victim's health after the hit, where the data says. */
  healthAfter: number | null;
  outcome: Outcome;
  /** The hit was among those that killed: on the life, by its killer, in the moments before it died. */
  fatal: boolean;
  /** The one hit that killed: the killer's last before the death (or the hurt that left no health). */
  killingShot: boolean;
  /** Seconds from the hit to the death of the life it struck; null when that life did not die in the data. */
  toDeath: number | null;
  /** The killing shot's share of all the damage that life took (0..1); null where damage is not known. */
  share: number | null;
  /** The shell's calibre, mm, where the data says (War Thunder: per shot). */
  calibre: number | null;
  /** The round's type where the data says: a specific one (APFSDS, HEAT, HESH...), else 'explosive' or 'kinetic'; null when not known. */
  ammoType: string | null;
  /** The round's own name in the game (War Thunder: e.g. 125mm_3bm46), and the slot it was loaded in; null when not known. */
  ammoName: string | null;
  ammoSlot: string | null;
  /** The belt the gun fired (War Thunder aircraft guns and machine guns: 'default' or the belt's name); null when not known. */
  ammoBelt: string | null;
  /** Modules destroyed right after it (War Thunder). */
  modules: number;
  kind: HitKind;
  /**
   * What the hit was, in the shared words (`damageKind`: penetration, overpen, nopen, ricochet, explosion,
   * torpedo, impact...), where the data says (World of Warships from heat3d-wows 0.11, else its hit type).
   */
  damageKind?: string;
  /** The part struck by name (`damagePart`: bow, midship, stern, citadel...). */
  partName?: string;
  /**
   * How the converter knows this hit's damage (`matchedBy`): 'exact' (the game's own report of the shell),
   * 'matched' (tied to one damage booking), 'group' (one booking for several shells: `groupDamage` over
   * `groupShells`), 'none' (no damage booked). Undefined where the data does not say.
   */
  damageBasis?: 'exact' | 'matched' | 'group' | 'none';
  groupDamage?: number;
  groupShells?: number;
  /** The shell's speed as it struck, m/s. */
  speed?: number;
  /**
   * How `speed` is known: 'recorded' (the game wrote it), 'measured' (from the weapon's own places just before it
   * struck); 'none': not in the file. Undefined: no such thing for this hit (a person's).
   */
  speedBasis?: 'recorded' | 'measured' | 'none';
  /** The parts and crew this hit damaged or knocked out (`partsBasis`). */
  parts?: HitPart[];
  /** What `parts` holds, and what it leaves open. Undefined: the unit has none (a person). */
  partsBasis?: PartsBasis;
}

/** World of Warships hit types before the converter named them (heat3d-wows < 0.11): `reason` to `damageKind`. */
export const WOWS_HIT_TYPE: Record<string, string> = { '96': 'penetration', '97': 'ricochet', '98': 'penetration', '99': 'impact', '100': 'overpen', '104': 'impact', '112': 'impact' };

/**
 * What a hit did, from its kind and damage: one that glanced off or did not get in did none; a citadel
 * penetration is a critical hit; a hit whose damage is known by it; else it struck.
 */
export function outcomeOfKind(kind: string, part: string, damage: number | null, basis: VehicleHit['damageBasis']): Outcome {
  if (kind === 'ricochet' || kind === 'nopen' || basis === 'none') return 'nodamage';
  if (damage !== null && damage <= 0) return 'nodamage';
  if (part === 'citadel') return 'critical';
  if (damage !== null && damage > 0) return 'damage';
  return 'hit';
}

export type HitSource = 'warthunder' | 'ghpc' | 'cs2' | 'wot' | 'wows' | 'squad' | 'ron' | 'ocap' | 'acmi' | 'il2' | 'dota' | 'generic' | 'none';

export interface HitSet {
  /** One small object each, reading columns (`hitStore.ts`): `hitWith` makes one with other values, not a spread. */
  hits: VehicleHit[];
  source: HitSource;
  /** Hits whose rows name a vehicle but carry no point (converted before the columns existed). */
  unplaced: number;
  /** The same per vehicle hit. */
  unplacedBy: Map<string, number>;
  /** Per vehicle: the hits, and what the data says it is (its kind and display name, for the figure). */
  vehicles: Map<string, VehicleInfo>;
}

export interface VehicleInfo {
  id: string;
  name: string;
  kind: string;
  hits: number;
  modules: number;
}

/** A row's text in a category column, '' when the column is missing. */
type Text = (row: number) => string;
/** A row's number, NaN when missing. */
type Num = (row: number) => number;

function find(d: Dataset, ...names: string[]): AttributeColumn | null {
  for (const n of names) {
    const lower = n.toLowerCase();
    const a = d.attrs.find((c) => c.name.toLowerCase() === lower);
    if (a) return a;
  }
  return null;
}

function text(d: Dataset, ...names: string[]): Text {
  const a = find(d, ...names);
  if (!a) return () => '';
  if (a.kind === 'category' && a.categories) {
    const at = rowReader(a);
    const cats = a.categories;
    return (r) => cats[at(r)] ?? '';
  }
  const at = rowReader(a);
  return (r) => (Number.isFinite(at(r)) ? String(at(r)) : '');
}

const NONE: Num = () => NaN;

function num(d: Dataset, ...names: string[]): Num | null {
  const a = find(d, ...names);
  if (!a || a.kind === 'category') return null;
  return rowReader(a);
}

const fin = (v: number): number | null => (Number.isFinite(v) ? v : null);

/** Events that end a life. */
const DEATH = /^(death|dead|destroyed|killed|player_death)$/i;
/** Seconds before a death in which its killer's hits count as the killing ones. */
export const FATAL_WINDOW = 2.5;
/** Seconds before a destroyed module in which the last hit on the unit is where it was. */
export const MODULE_WINDOW = 0.6;
/** Seconds round a War Thunder critical or severe hit record in which the shooter's hit is the one it means. */
export const MARK_WINDOW = 0.6;

const CS2_HIT = /^(hurt|player_hurt)$/i;
/** OCAP's victim rows: `hit`, `killed` (older tables: "hit ← killer (weapon, 120 m)"); not the shooter's `hits` ("hit → victim"). */
const OCAP_HIT = /^(hit|killed)\b(?!\s*→)/i;
/** A victim's row that names a bone or a point. */
const VICTIM_HIT = /^(hit|impact|hurt|wound(ed)?|damage(d)?|hit_?part)$/i;
const SQUAD_HIT = /^hit$/i;
const IL2_HIT = /^(hit|damage)$/i;
const WT_SHOT = /^shot$/i;
const WOT_STRUCK = /^struck$/i;
const WOWS_IMPACT = /^impact$/i;
const MODULE = /^module_destroyed$/i;
/** A crew member lost, on the victim's row (Gunner, HEAT, PC!). */
const CREW_LOST = /^crew_ko$/i;
const MARK = /^hit_(critical|severe)$/i;
const PART = /(\d+)\s*$/;
/** Every test of an event word in `hitsSteps`: a word none of them takes is a row passed over. */
const EVENT_TESTS = [OCAP_HIT, DEATH, SQUAD_HIT, IL2_HIT, MODULE, CREW_LOST, MARK, WOT_STRUCK, CS2_HIT, VICTIM_HIT, WT_SHOT, WOWS_IMPACT];
/**
 * The War Thunder converter's `hitOutcome` as an outcome: a penetration did damage, a non-penetration none.
 * Gunner, HEAT, PC!'s recorder writes the same words, and `ricochet` for a round that glanced off.
 */
const WT_OUTCOME: Record<string, Outcome> = { kill: 'kill', critical: 'critical', penetration: 'damage', nonpenetration: 'nodamage', ricochet: 'nodamage' };

/** A unit vector from three columns at a row, or null. */
function unit(a: Num, b: Num, c: Num, r: number): Vec3 | null {
  const x = a(r), y = b(r), z = c(r);
  const n = Math.hypot(x, y, z);
  return Number.isFinite(n) && n > 1e-6 ? [x / n, y / n, z / n] : null;
}

/**
 * Every hit on a vehicle the dataset holds, with what it did. One pass over
 * the rows; nothing is kept of rows that are not hits.
 */
export function hitsFromDataset(d: Dataset): HitSet {
  return drain(hitsSteps(d));
}

/** Runs a generator of steps to its end. */
export function drain<T>(g: Generator<void, T, void>): T {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/** A hero's name for comparing: Dota 2 names an attacker "hero_hoodwink", their own rows "Hoodwink". */
const heroKey = (name: string): string => name.toLowerCase().replace(/^(npc_dota_)?hero_/, '').replace(/[^\p{L}\p{N}]/gu, '');

/** Rows a step of `hitsSteps` goes through before it yields. */
const STEP_ROWS = 2048;

/**
 * `hitsFromDataset` in steps: it yields every `STEP_ROWS` rows, so a caller
 * that must keep its frames short can spread the work over several.
 */
export function* hitsSteps(d: Dataset): Generator<void, HitSet, void> {
  const event = text(d, 'event', 'events', 'event type', 'eventType');
  const player = text(d, 'player', 'name');
  const other = text(d, 'other');
  const vehicleCol = text(d, 'Vehicle', 'vehicle');
  const otherVehicle = text(d, 'otherVehicle');
  const otherType = text(d, 'otherType');
  /** What the shooter's rows say the vehicle hit is, where the vehicle's own rows cannot be read back. */
  const typeOf = new Map<string, string>();
  const life = text(d, 'life');
  const otherLife = text(d, 'otherLife');
  const weapon = text(d, 'weaponName', 'weapon');
  const weaponRaw = text(d, 'weapon');
  const hitgroup = text(d, 'hitgroup');
  const reason = text(d, 'reason');
  const matchCol = find(d, 'match') ? text(d, 'match') : null;
  const session = d.sessionId;
  const match: Text = matchCol ?? ((r) => (session ? (d.sessionLabels[session[r]] ?? '') : ''));
  const lx = num(d, 'hitLocalX') ?? NONE;
  const ly = num(d, 'hitLocalY') ?? NONE;
  const lz = num(d, 'hitLocalZ') ?? NONE;
  const dx = num(d, 'hitDirX') ?? NONE;
  const dy = num(d, 'hitDirY') ?? NONE;
  const dz = num(d, 'hitDirZ') ?? NONE;
  const partCol = num(d, 'hitPart') ?? NONE;
  const flagCol = num(d, 'hitFlag') ?? NONE;
  // War Thunder's converter: what the hit did, as the server sent it, and the shell's calibre.
  const wtOutcome = text(d, 'hitOutcome');
  const calibreCol = num(d, 'calibre') ?? NONE;
  const ammoTypeCol = text(d, 'ammoType');
  const ammoNameCol = text(d, 'ammoName');
  const ammoSlotCol = text(d, 'ammoSlot');
  const ammoBeltCol = text(d, 'ammoBelt');
  // The shell's speed as it struck (War Thunder `shellSpeed`; `impactSpeed` in Gunner, HEAT, PC! and any converter).
  const speedCol = num(d, 'shellSpeed', 'impactSpeed') ?? NONE;
  const damagedCol = text(d, 'damagedParts');
  const leftCol = text(d, 'damagedHealth');
  const destroyedCol = text(d, 'destroyedParts');
  const damagedFrom = text(d, 'damagedFrom');
  const moduleName = text(d, find(d, 'partName') ? 'partName' : 'module');
  const crewRole = text(d, 'crewRole');
  const comp = num(d, 'hitComponent') ?? NONE;
  const bu = num(d, 'hitU') ?? NONE, bv = num(d, 'hitV') ?? NONE, bw = num(d, 'hitW') ?? NONE;
  const eu = num(d, 'hitExitU') ?? NONE, ev_ = num(d, 'hitExitV') ?? NONE, ew = num(d, 'hitExitW') ?? NONE;
  const turretCol = num(d, 'turretYaw') ?? NONE;
  const damageCol = num(d, 'damage', 'value') ?? NONE;
  const armorCol = num(d, 'armorDamage') ?? NONE;
  const healthCol = num(d, 'health') ?? NONE;
  // What a hit was and how its damage is known (World of Warships, heat3d-wows 0.11; any converter may write them).
  const kindWord = find(d, 'damageKind') ? text(d, 'damageKind') : null;
  const partWord = find(d, 'damagePart') ? text(d, 'damagePart') : null;
  const matchedBy = find(d, 'matchedBy') ? text(d, 'matchedBy') : null;
  const groupDmgCol = num(d, 'groupDamage') ?? NONE;
  const groupShellsCol = num(d, 'groupShells') ?? NONE;
  const time = d.time;
  const pid = d.personId;
  const personOf = (r: number) => (pid ? pid[r] : -1);
  // OCAP: the victim's and the killer's names, the distance; the victim's own kind.
  const ocap = !!find(d, 'Victim') && !!find(d, 'Killer');
  const victimCol = text(d, 'Victim');
  const killerCol = text(d, 'Killer');
  const distCol = num(d, 'Distance', 'distance') ?? NONE;
  const ocapType = text(d, 'Type');
  // Dota 2: the hero hurt and the ability that did it.
  const heroCol = find(d, 'hero') ? text(d, 'hero') : null;
  const abilityCol = find(d, 'inflictor', 'ability') ? text(d, 'inflictor', 'ability') : heroCol ? text(d, 'text') : null;
  // Squad: the actor a row is about, its blueprint, the damage type.
  const squad = !!find(d, 'entity') && !!find(d, 'pawn');
  // Gunner, HEAT, PC!'s recorder: War Thunder's `shot` rows, told apart by the game's own penetration level.
  const ghpc = !!find(d, 'penetrationLevel');
  const entityCol = text(d, 'entity');
  const pawnCol = text(d, 'pawn');
  const detailCol = text(d, 'detail');
  const boneCol = find(d, 'hitBone', 'hitZone', 'bone', 'selection') ? text(d, 'hitBone', 'hitZone', 'bone', 'selection') : null;
  // IL-2's telemetry: a hit on the player's aircraft, in its frame, and the force.
  const il2x = num(d, 'local_x'), il2y = num(d, 'local_y'), il2z = num(d, 'local_z');
  const forceCol = num(d, 'force') ?? NONE;
  const fx = num(d, 'force_x') ?? NONE, fy = num(d, 'force_y') ?? NONE, fz = num(d, 'force_z') ?? NONE;
  const lifeOf: Text = squad ? (r) => life(r) || entityCol(r) : life;
  const hasEvents = !!find(d, 'event', 'events', 'event type', 'eventType');
  const hasLocal = !!find(d, 'hitLocalX');
  const acmi = isAcmiData(d);

  const store = new HitStore();
  const hits = store.hits;
  const modules: { row: number; part: number | null; name: string }[] = [];
  const crewLost: { row: number; name: string }[] = [];
  const marks: { victim: string; shooter: string; time: number; match: string; severity: Outcome }[] = [];
  const deaths: { life: string; victim: string; killer: string; time: number; match: string }[] = [];
  /** A vehicle's display name and kind, from the first row that names it (that gives its name, if any does). */
  const infoRow = new Map<string, number>();
  const nameCol = text(d, 'VehicleName');
  const kindCol = text(d, 'kind', 'type');
  const vehicleAttr = find(d, 'Vehicle', 'vehicle');
  if (vehicleAttr?.kind === 'category') {
    const ids = rowReader(vehicleAttr);
    // 1: a row seen, 2: a row with the name seen.
    const seen = new Uint8Array(vehicleAttr.categories!.length);
    for (let r = 0; r < d.count; r++) {
      if (r % STEP_ROWS === STEP_ROWS - 1) yield;
      const id = ids(r);
      if (seen[id] === 2) continue;
      const v = vehicleAttr.categories![id];
      if (!v) continue;
      const named = nameCol(r) !== '';
      if (seen[id] === 0 || named) infoRow.set(v, r);
      seen[id] = named ? 2 : 1;
    }
  }
  // Who plays each hero, by match: Dota 2 and Deadlock name an attacker by the hero. '': two of them do.
  const playerOf = new Map<string, string>();
  const heroAttr = heroCol && find(d, 'other') && find(d, 'player') ? find(d, 'hero') : null;
  if (heroAttr?.kind === 'category' && pid) {
    const heroes = rowReader(heroAttr);
    const seen = new Set<number>();
    for (let r = 0; r < d.count; r++) {
      if (r % STEP_ROWS === STEP_ROWS - 1) yield;
      const at = ((session ? session[r] : 0) * 0x400000 + pid[r]) * 0x400 + heroes(r);
      if (seen.has(at)) continue;
      seen.add(at);
      const hero = heroAttr.categories![heroes(r)];
      if (!hero || !player(r)) continue;
      const key = `${match(r)}\0${heroKey(hero)}`;
      playerOf.set(key, (playerOf.get(key) ?? player(r)) === player(r) ? player(r) : '');
    }
  }
  /** Who a victim's row says did it: the player, where the row names their hero, and that hero as what they were in. */
  const by = (r: number): { shooter: string; shooterVehicle: string } => {
    const name = other(r);
    const who = name && playerOf.size ? playerOf.get(`${match(r)}\0${heroKey(name)}`) : '';
    return who ? { shooter: who, shooterVehicle: name } : { shooter: name, shooterVehicle: '' };
  };
  let unplaced = 0;
  const unplacedBy = new Map<string, number>();
  const sources = new Set<HitSource>();
  if (!hasEvents && !hasLocal) return { hits, source: 'none', unplaced, unplacedBy: new Map(), vehicles: new Map() };

  const base = (r: number, t: number): Omit<VehicleHit, 'vehicle' | 'victim' | 'shooter' | 'shooterVehicle' | 'life'> => ({
    id: 0,
    side: 'victim',
    victimPerson: personOf(r),
    shooterPerson: -1,
    distance: null,
    weapon: weapon(r),
    match: match(r),
    time: t,
    row: r,
    local: null,
    exit: null,
    box: null,
    dir: unit(dx, dy, dz, r),
    region: null,
    part: null,
    code: '',
    damage: null,
    armorDamage: null,
    healthAfter: null,
    outcome: 'hit',
    calibre: null,
    ammoType: null,
    ammoName: null,
    ammoSlot: null,
    ammoBelt: null,
    fatal: false,
    killingShot: false,
    toDeath: null,
    share: null,
    modules: 0,
    kind: 'hit',
  });
  const localAt = (r: number): Vec3 | null => {
    const x = lx(r), y = ly(r), z = lz(r);
    // A file without the columns reads 0 where another has them: no point.
    return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) && (x !== 0 || y !== 0 || z !== 0) ? [x, y, z] : null;
  };
  // World of Tanks sends a hit's points as rows of their own; the damage is on the first.
  let lastStruck: VehicleHit | null = null;
  // A person, and an actor's number, is in each match loaded on its own.
  const matchAt = matchIdsOf(d).at;
  // Ready or Not has Squad's columns of actors too, and its own events of people.
  const ron = !!find(d, 'deathReason') && !!find(d, 'fakeSurrender');
  const targetCol = text(d, 'target');
  const ronHits = ron ? yield* ronMoments(d, event, targetCol, detailCol) : null;
  const squadIndex = squad && !ron ? squadRows(d, event, entityCol, healthCol) : null;

  // Per event word: 1 where no test below takes a row of it (most rows are places). Such a row is passed over at once,
  // unless it names the vehicle hit beside a point; read whole, 43 War Thunder battles' 18M rows took 0.8 s of the
  // Match tab's frames.
  const eventAttr = find(d, 'event', 'events', 'event type', 'eventType');
  const quiet =
    eventAttr?.kind === 'category' && eventAttr.categories
      ? Uint8Array.from(eventAttr.categories, (c) => (EVENT_TESTS.some((re) => re.test(c ?? '')) ? 0 : 1))
      : null;
  const eventIds = quiet ? rowReader(eventAttr!) : null;

  // A Tacview recording's hits are found apart (`acmiHits.ts`): the rows go round once there.
  for (let r = 0; r < (acmi ? 0 : d.count); r++) {
    if (r % STEP_ROWS === STEP_ROWS - 1) yield;
    if (quiet && quiet[eventIds!(r)] && !(hasLocal && otherVehicle(r))) continue;
    const ev = event(r);
    const t = time ? time[r] : 0;
    if (ocap) {
      const m = OCAP_HIT.exec(ev);
      if (m) {
        const type = ocapType(r);
        const own = vehicleCol(r);
        const infantry = !own || /^(infantry|man|unit|soldier|person)$/i.test(type);
        const vehicle = infantry ? 'soldier' : own;
        if (!typeOf.has(vehicle)) typeOf.set(vehicle, infantry ? 'person' : type);
        const kill = m[1].toLowerCase() === 'killed';
        const victim = victimCol(r);
        const shooter = killerCol(r);
        store.add({
          ...base(r, t),
          vehicle,
          victim,
          life: '',
          shooter,
          shooterVehicle: '',
          distance: fin(distCol(r)),
          outcome: kill ? 'kill' : 'hit',
          fatal: kill,
          killingShot: kill,
          ...(infantry ? {} : notSaid()),
        });
        if (kill) deaths.push({ life: '', victim, killer: shooter, time: t, match: match(r) });
        sources.add('ocap');
        continue;
      }
    }
    if (DEATH.test(ev)) {
      deaths.push({ life: lifeOf(r), victim: player(r), killer: other(r), time: t, match: match(r) });
      continue;
    }
    if (ronHits && RON_HIT.test(ev)) {
      const at = `${matchAt(r)}|${personOf(r)}|${t}`;
      const impact = /^impact$/i.test(ev);
      // The impacts of the moment say it better: the `hit` gave them its damage.
      if (!impact && ronHits.struck.has(at)) continue;
      const bone = (impact && boneCol?.(r)) || '';
      if (impact && !bone) continue;
      // Written twice, once without the shooter.
      if (impact && !targetCol(r) && ronHits.said.has(`${at}|${bone}`)) continue;
      const region = bone && regionOf(bone) ? bone : null;
      const ref = impact ? ronHits.near(r) : -1;
      const local = ref >= 0 ? localFromWorld(d, ref, d.px[r], d.py[r], d.pz[r]) : null;
      // One damage a moment, whatever number of bones: on the first of them.
      const damage = impact ? ronHits.damage.get(at) : Number(ronSaid(detailCol(r), 'Damage') || NaN);
      if (impact) ronHits.damage.delete(at);
      store.add({
        ...base(r, t),
        vehicle: 'soldier',
        victim: player(r),
        life: lifeOf(r),
        shooter: targetCol(r),
        shooterVehicle: '',
        local: local && Math.hypot(local[0], local[2]) < 2 ? local : null,
        region,
        code: bone,
        damage: damage !== undefined && Number.isFinite(damage) ? damage : null,
        outcome: damage !== undefined && damage > 0 ? 'damage' : 'hit',
      });
      sources.add('ron');
      continue;
    }
    if (squadIndex && SQUAD_HIT.test(ev) && !boneCol?.(r)) {
      const entity = entityCol(r);
      const ref = squadIndex.near(entity, r);
      const local = localAt(r) ?? (ref >= 0 ? localFromWorld(d, ref, d.px[r], d.py[r], d.pz[r]) : null);
      const drop = squadIndex.drop.get(`${matchAt(r)}|${entity}|${t}`);
      const vehicle = pawnCol(r) || player(r);
      if (!typeOf.has(vehicle)) typeOf.set(vehicle, SQUAD_HELI.test(vehicle) ? 'helicopter' : '');
      store.add({
        ...base(r, t),
        victimPerson: ref >= 0 ? personOf(ref) : personOf(r),
        vehicle,
        victim: player(r),
        life: entity,
        shooter: '',
        shooterVehicle: '',
        local,
        weapon: detailCol(r),
        code: detailCol(r),
        damage: drop ? drop.damage : null,
        healthAfter: drop ? drop.health : null,
        outcome: drop ? (drop.health <= 0 ? 'kill' : drop.damage > 0 ? 'damage' : 'nodamage') : 'hit',
        ...notSaid(),
      });
      if (!local) {
        unplaced++;
        unplacedBy.set(vehicle, (unplacedBy.get(vehicle) ?? 0) + 1);
      }
      sources.add('squad');
      continue;
    }
    if (il2x && il2y && il2z && IL2_HIT.test(ev)) {
      const x = il2x(r), y = il2y(r), z = il2z(r);
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        const vehicle = vehicleCol(r) || 'aircraft';
        if (!typeOf.has(vehicle)) typeOf.set(vehicle, 'aircraft');
        const f = forceCol(r);
        store.add({
          ...base(r, t),
          vehicle,
          victim: player(r),
          life: life(r),
          shooter: other(r),
          shooterVehicle: '',
          local: [x, y, z],
          dir: unit(fx, fy, fz, r),
          code: Number.isFinite(f) ? `${ev.toLowerCase()} ${Math.round(f)} N` : ev.toLowerCase(),
          outcome: /^damage$/i.test(ev) ? 'damage' : 'hit',
          ...notSaid(),
        });
        sources.add('il2');
        continue;
      }
    }
    if (MODULE.test(ev)) {
      const m = PART.exec(weaponRaw(r));
      modules.push({ row: r, part: m ? Number(m[1]) : null, name: moduleName(r) });
      continue;
    }
    if (CREW_LOST.test(ev)) {
      crewLost.push({ row: r, name: crewRole(r) || 'crew' });
      continue;
    }
    const mark = MARK.exec(ev);
    if (mark) {
      marks.push({ victim: player(r), shooter: other(r), time: t, match: match(r), severity: mark[1].toLowerCase() as Outcome });
      continue;
    }
    if (WOT_STRUCK.test(ev)) {
      const c = comp(r);
      const dmg = damageCol(r);
      const same = lastStruck && lastStruck.time === t && lastStruck.victim === player(r) && !Number.isFinite(dmg);
      const h: VehicleHit = {
        ...base(r, t),
        vehicle: vehicleCol(r),
        victim: player(r),
        life: '',
        shooter: other(r),
        shooterVehicle: '',
        damage: fin(dmg),
        code: Number.isFinite(c) ? String(c) : '',
        ...notSaid(),
      };
      if (Number.isFinite(c)) {
        const exit: Vec3 = [eu(r), ev_(r), ew(r)];
        h.box = { component: c, entry: [bu(r), bv(r), bw(r)], exit: exit.every(Number.isFinite) ? exit : null, turret: fin(turretCol(r)) };
      }
      // A later point of the same shell shares the first's damage and what it did.
      if (same && lastStruck) h.outcome = lastStruck.outcome;
      else h.outcome = Number.isFinite(dmg) ? (dmg > 0 ? 'damage' : 'nodamage') : 'hit';
      if (!h.box && !h.dir) {
        unplaced++;
        unplacedBy.set(h.vehicle, (unplacedBy.get(h.vehicle) ?? 0) + 1);
      }
      store.add(h);
      lastStruck = h;
      sources.add('wot');
      continue;
    }
    if (CS2_HIT.test(ev) && !hitgroup(r).trim() && !boneCol?.(r) && !localAt(r)) {
      // A hurt with no body part (Dota 2's combat log): a hit on the unit, no point.
      const dmg = damageCol(r);
      const health = healthCol(r);
      const vehicle = heroCol?.(r) || vehicleCol(r) || player(r);
      if (!vehicle) continue;
      if (!typeOf.has(vehicle)) typeOf.set(vehicle, heroCol ? 'hero' : '');
      store.add({
        ...base(r, t),
        vehicle,
        victim: player(r),
        life: life(r),
        ...by(r),
        weapon: abilityCol?.(r) || weapon(r),
        damage: fin(dmg),
        healthAfter: fin(health),
        outcome: Number.isFinite(health) && health <= 0 ? 'kill' : Number.isFinite(dmg) ? (dmg > 0 ? 'damage' : 'nodamage') : 'hit',
      });
      sources.add(heroCol ? 'dota' : 'generic');
      continue;
    }
    if (CS2_HIT.test(ev) && hitgroup(r).trim()) {
      const g = hitgroup(r).trim().toLowerCase();
      const dmg = damageCol(r);
      const health = healthCol(r);
      store.add({
        ...base(r, t),
        vehicle: 'soldier',
        victim: player(r),
        life: '',
        shooter: other(r),
        shooterVehicle: '',
        local: localAt(r),
        region: g,
        code: g,
        damage: fin(dmg),
        armorDamage: fin(armorCol(r)),
        healthAfter: fin(health),
        outcome: Number.isFinite(health) && health <= 0 ? 'kill' : Number.isFinite(dmg) && dmg > 0 ? 'damage' : 'nodamage',
        // The hurt that leaves no health is the one that killed.
        fatal: Number.isFinite(health) && health <= 0,
        killingShot: Number.isFinite(health) && health <= 0,
      });
      sources.add('cs2');
      continue;
    }
    // A victim's row naming a bone or a point (Squad's impacts, Arma's hit parts, Reforger's hit zones, any converter).
    if (VICTIM_HIT.test(ev) && !otherVehicle(r)) {
      const bone = boneCol?.(r) ?? '';
      const local = localAt(r);
      if (bone || local) {
        const region = bone && regionOf(bone) ? bone : null;
        const vehicle = region !== null ? 'soldier' : vehicleCol(r) || pawnCol(r) || player(r);
        const dmg = damageCol(r);
        const health = healthCol(r);
        store.add({
          ...base(r, t),
          vehicle,
          victim: player(r),
          life: lifeOf(r),
          ...by(r),
          local,
          region,
          code: bone || detailCol(r),
          damage: fin(dmg),
          healthAfter: fin(health),
          distance: fin(distCol(r)),
          outcome: Number.isFinite(health) && health <= 0 ? 'kill' : Number.isFinite(dmg) ? (dmg > 0 ? 'damage' : 'nodamage') : 'hit',
        });
        sources.add(squad ? 'squad' : 'generic');
        continue;
      }
    }
    // A hit with a point: the shooter's row naming the vehicle hit (War Thunder, World of Warships, any converter).
    const vehicle = otherVehicle(r);
    const wt = WT_SHOT.test(ev);
    if (!wt && !(WOWS_IMPACT.test(ev) && vehicle) && !(hasLocal && vehicle)) continue;
    if (!vehicle) continue;
    const local = localAt(r);
    if (!local) {
      if (wt || WOWS_IMPACT.test(ev)) {
        unplaced++;
        unplacedBy.set(vehicle, (unplacedBy.get(vehicle) ?? 0) + 1);
      }
      continue;
    }
    const part = partCol(r);
    const flag = flagCol(r);
    if (!typeOf.has(vehicle)) {
      const ty = otherType(r);
      if (ty) typeOf.set(vehicle, ty);
    }
    const wows = WOWS_IMPACT.test(ev);
    // World of Warships: the hit type and, where the converter tied it to the shell, its damage.
    const dk = kindWord ? kindWord(r) : wows ? (WOWS_HIT_TYPE[reason(r)] ?? '') : '';
    const pn = partWord ? partWord(r) : wows && reason(r) === '98' ? 'citadel' : '';
    const mb = matchedBy ? matchedBy(r) : '';
    const basis: VehicleHit['damageBasis'] = mb === 'exact' ? 'exact' : mb === 'group' ? 'group' : mb === 'none' ? 'none' : mb ? 'matched' : undefined;
    const own = basis === 'exact' || basis === 'matched' ? fin(damageCol(r)) : null;
    const v = speedCol(r);
    const said = wt ? partsOfHit(damagedCol(r), leftCol(r), destroyedCol(r), damagedFrom(r)) : null;
    // Gunner, HEAT, PC!'s recorder writes every crew member and module lost, on rows of their own (below).
    if (said && ghpc) said.basis = 'out';
    store.add({
      ...base(r, t),
      side: 'shooter',
      victimPerson: -1,
      shooterPerson: personOf(r),
      vehicle,
      ...(dk ? { damageKind: dk } : {}),
      ...(pn ? { partName: pn } : {}),
      ...(basis ? { damageBasis: basis } : {}),
      ...(basis === 'group' ? { groupDamage: fin(groupDmgCol(r)) ?? undefined, groupShells: fin(groupShellsCol(r)) ?? undefined } : {}),
      victim: other(r),
      life: otherLife(r),
      shooter: player(r),
      shooterVehicle: vehicleCol(r),
      local,
      part: fin(part),
      code: wt ? (Number.isFinite(flag) ? String(flag) : Number.isFinite(part) ? String(Math.floor(part / 256)) : '') : reason(r),
      outcome: wt ? (WT_OUTCOME[wtOutcome(r)] ?? 'hit') : dk || basis ? outcomeOfKind(dk, pn, own, basis) : 'hit',
      ...(basis ? { damage: own } : {}),
      // Where the data says how far (Gunner, HEAT, PC!'s recorder, shooter to impact).
      distance: fin(distCol(r)),
      calibre: fin(calibreCol(r)),
      ammoType: ammoTypeCol(r) || null,
      ammoName: ammoNameCol(r) || null,
      ammoSlot: ammoSlotCol(r) || null,
      ammoBelt: ammoBeltCol(r) || null,
      ...(v > 0 ? { speed: v, speedBasis: 'recorded' as const } : wt || wows ? { speedBasis: 'none' as const } : {}),
      ...(said ? { parts: said.parts, partsBasis: said.basis } : wows ? { parts: [], partsBasis: 'none' as const } : {}),
    });
    sources.add(wt ? (ghpc ? 'ghpc' : 'warthunder') : WOWS_IMPACT.test(ev) ? 'wows' : 'generic');
  }

  yield;
  if (acmi) {
    const found = yield* acmiHitsSteps(d);
    for (const h of found.hits) store.add(h);
    for (const [k, v] of found.kinds) if (!typeOf.has(k)) typeOf.set(k, v);
    if (found.hits.length) sources.add('acmi');
  }

  yield;
  // Hits by life (or by victim where lives are not named), in time order, for deaths, marks and modules.
  const byLife = new Map<string, VehicleHit[]>();
  const byVictim = new Map<string, VehicleHit[]>();
  const keyOf = (lifeId: string, victim: string, m: string) => (lifeId ? `L${m}\u0000${lifeId}` : `V${m}\u0000${victim}`);
  let step = 0;
  for (const h of hits) {
    if (++step % STEP_ROWS === 0) yield;
    for (const [map, k] of [
      [byLife, keyOf(h.life, h.victim, h.match)],
      [byVictim, `${h.match}\u0000${h.victim}`],
    ] as const) {
      let list = map.get(k);
      if (!list) map.set(k, (list = []));
      list.push(h);
    }
  }
  // Sorted a few thousand hits a step: many lives' sorts at once are too long for one.
  let sorted = 0;
  for (const map of [byLife, byVictim]) {
    for (const list of map.values()) {
      list.sort((a, b) => a.time - b.time);
      sorted += list.length;
      if (sorted >= STEP_ROWS) {
        sorted = 0;
        yield;
      }
    }
  }
  yield;
  const better = (h: VehicleHit, o: Outcome) => {
    if (RANK[o] < RANK[h.outcome]) h.outcome = o;
  };
  // A life found without its match (`lifeIndex`), from one pass over the lives, not one per module and death.
  const lives = lifeIndex(byLife);
  // The hits gone through since the last yield: marks, modules and deaths each go over a victim's or a life's
  // hits, and 43 War Thunder battles' of them in one step held a frame 66 ms.
  let work = 0;
  const busy = (n: number) => (work += n) >= STEP_ROWS && ((work = 0), true);

  // War Thunder's critical and severe hit records: the shooter's hit on the victim nearest in time.
  for (const m of marks) {
    if (busy(1)) yield;
    const list = byVictim.get(`${m.match}\u0000${m.victim}`);
    if (!list) continue;
    if (busy(list.length)) yield;
    let best: VehicleHit | null = null;
    for (const h of list) {
      if (m.shooter && h.shooter && h.shooter !== m.shooter) continue;
      if (h.time < m.time - MARK_WINDOW || h.time > m.time + 0.1) continue;
      if (!best || Math.abs(h.time - m.time) < Math.abs(best.time - m.time)) best = h;
    }
    if (best) better(best, m.severity);
  }

  /** A part or crew member lost right after a hit: on the hit's list, unless it says so already. */
  const lose = (h: VehicleHit, name: string) => {
    const parts = name ? h.parts : undefined;
    if (!parts) return;
    const had = parts.find((p) => p.name === name);
    if (!had) parts.push({ name, left: 0, out: true, crew: moduleGroup(name) === 'crew' });
    else if (h.partsBasis !== 'all') had.out = true;
    h.parts = parts;
    if (h.partsBasis === 'none') h.partsBasis = 'out';
  };
  for (const c of crewLost) {
    if (busy(1)) yield;
    const r = c.row;
    const t = time ? time[r] : 0;
    const list = byLife.get(keyOf(life(r), player(r), match(r))) ?? lives(life(r), player(r));
    if (!list) continue;
    if (busy(list.length)) yield;
    let last: VehicleHit | null = null;
    for (const h of list) {
      if (h.time > t + 0.1) break;
      if (h.time >= t - MODULE_WINDOW && h.kind === 'hit' && (!other(r) || !h.shooter || h.shooter === other(r))) last = h;
    }
    if (last) lose(last, c.name);
  }

  for (const m of modules) {
    if (busy(1)) yield;
    const r = m.row;
    const t = time ? time[r] : 0;
    const victim = player(r);
    const lifeId = life(r);
    const list = byLife.get(keyOf(lifeId, victim, match(r))) ?? lives(lifeId, victim);
    if (list && busy(list.length)) yield;
    let last: VehicleHit | null = null;
    if (list) {
      for (const h of list) {
        if (h.time > t + 0.1) break;
        if (h.time >= t - MODULE_WINDOW && h.local) last = h;
      }
    }
    if (last) {
      last.modules++;
      better(last, 'module');
      lose(last, m.name);
    }
    store.add({
      ...base(r, t),
      dir: last?.dir ?? null,
      vehicle: vehicleCol(r),
      victim,
      life: lifeId,
      shooter: other(r) || last?.shooter || '',
      shooterVehicle: last?.shooterVehicle ?? '',
      weapon: last?.weapon ?? '',
      local: last?.local ?? null,
      part: m.part,
      code: m.part === null ? '' : String(m.part),
      outcome: 'module',
      kind: 'module',
    });
  }

  // Deaths: the killing shot, the hits in its moments, every hit's time to the death and the killing shot's share.
  const dead = new Set<VehicleHit[]>();
  for (const death of deaths) {
    if (busy(1)) yield;
    const list = byLife.get(keyOf(death.life, death.victim, death.match)) ?? lives(death.life, death.victim);
    if (list && busy(list.length)) yield;
    // CS2's people die many times a match under one name: their hurts are tied to deaths below, by health.
    if (!list || dead.has(list) || list[0].region !== null) continue;
    dead.add(list);
    let killing: VehicleHit | null = null;
    let total = 0;
    let known = true;
    // Where no hit of the life has a point (OCAP, Dota 2), the killer's last hit is the killing one all the same.
    const placed = list.some((h) => h.local || h.box || h.region);
    for (const h of list) {
      if (h.kind !== 'hit' || h.time > death.time + 0.2) continue;
      h.toDeath = Math.max(0, death.time - h.time);
      if (h.damage === null) known = false;
      else total += h.damage;
      if (h.time < death.time - FATAL_WINDOW) continue;
      if (death.killer && h.shooter && death.killer !== h.shooter) continue;
      h.fatal = true;
      if (h.local || h.box || h.region || !placed) killing = h;
    }
    // CS2 says which hurt killed; elsewhere the killer's last hit before the death.
    const own = list.find((h) => h.killingShot) ?? killing;
    if (own) {
      own.killingShot = true;
      better(own, 'kill');
      if (known && total > 0 && own.damage !== null) own.share = own.damage / total;
    }
  }
  // CS2 lives are not named: a victim's hurts up to the one that left no health are that life's.
  for (const list of byVictim.values()) {
    if (busy(list.length)) yield;
    let from = 0;
    for (let i = 0; i < list.length; i++) {
      const h = list[i];
      if (!h.killingShot || h.region === null) continue;
      let total = 0;
      for (let j = from; j <= i; j++) {
        total += list[j].damage ?? 0;
        list[j].toDeath = h.time - list[j].time;
      }
      if (total > 0 && h.damage !== null) h.share = h.damage / total;
      from = i + 1;
    }
  }

  yield;
  store.done();
  const vehicles = new Map<string, VehicleInfo>();
  let counted = 0;
  for (const h of hits) {
    if (++counted % STEP_ROWS === 0) yield;
    if (!h.vehicle) continue;
    let v = vehicles.get(h.vehicle);
    if (!v) {
      const row = infoRow.get(h.vehicle);
      v = {
        id: h.vehicle,
        name: row !== undefined ? nameCol(row) || h.vehicle : h.vehicle,
        kind: (row !== undefined ? kindCol(row) : '') || typeOf.get(h.vehicle) || (h.vehicle === 'soldier' ? 'person' : ''),
        hits: 0,
        modules: 0,
      };
      vehicles.set(h.vehicle, v);
    }
    if (h.kind === 'module') v.modules++;
    else v.hits++;
  }
  const source: HitSource = sources.size === 0 ? 'none' : sources.size === 1 ? [...sources][0] : 'generic';
  return { hits, source, unplaced, unplacedBy, vehicles };
}

/** Ready or Not's rows of somebody struck. */
const RON_HIT = /^(impact|hit)$/i;

/** A value in the message Ready or Not's tables keep in `detail`: `Multicast_TakeDamage {"Damage": 160.0, ...}`; '' not there. */
export function ronSaid(detail: string, key: string): string {
  return new RegExp(`"${key}": "?([^",}]+)`).exec(detail)?.[1] ?? '';
}

interface RonMoments {
  /** Match, person and time of each impact, with the bone where its shooter is named; the damage of their `hit` rows then. */
  struck: Set<string>;
  said: Set<string>;
  damage: Map<string, number>;
  /** The person's own row (not their events') of the same match nearest in time to a row, within a second; -1: none. */
  near: (row: number) => number;
}

/** Ready or Not's impacts and the damage of their moments, for `hitsSteps`. */
function* ronMoments(d: Dataset, event: Text, target: Text, detail: Text): Generator<void, RonMoments | null, void> {
  const { personId: pid, time } = d;
  const idx = yield* personRowsSteps(d);
  if (!pid || !time || !idx) return null;
  const bone = text(d, 'bone');
  const matchAt = matchIdsOf(d).at;
  const out: Omit<RonMoments, 'near'> = { struck: new Set(), said: new Set(), damage: new Map() };
  for (let r = 0; r < d.count; r++) {
    if (r % STEP_ROWS === STEP_ROWS - 1) yield;
    const ev = event(r);
    if (!RON_HIT.test(ev)) continue;
    const at = `${matchAt(r)}|${pid[r]}|${time[r]}`;
    if (/^impact$/i.test(ev)) {
      out.struck.add(at);
      if (target(r)) out.said.add(`${at}|${bone(r)}`);
      continue;
    }
    const amount = Number(ronSaid(detail(r), 'Damage') || NaN);
    if (amount > 0) out.damage.set(at, (out.damage.get(at) ?? 0) + amount);
  }
  const near = (row: number): number => {
    const p = pid[row], t = time[row], m = matchAt(row);
    let lo = idx.start[p], hi = idx.start[p + 1];
    const end = hi, first = lo;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (time[idx.rows[mid]] < t) lo = mid + 1;
      else hi = mid;
    }
    let best = -1, off = 1;
    for (const step of [1, -1])
      for (let i = step > 0 ? lo : lo - 1; i >= first && i < end; i += step) {
        const r = idx.rows[i];
        const far = Math.abs(time[r] - t);
        if (far > off) break;
        if (matchAt(r) !== m || !/^(position)?$/i.test(event(r)) || !Number.isFinite(d.yaw?.[r] ?? NaN)) continue;
        if (far < off || best < 0) {
          best = r;
          off = far;
        }
        break;
      }
    return best;
  };
  return { ...out, near };
}

/** Squad's helicopters by their blueprints: the figure they are drawn as. */
const SQUAD_HELI = /heli|loach|uh60|uh1|mi8|mi17|ch146|sa330|mrh90|z8|cas_small|raven|bell|merlin/i;

/**
 * Squad's vehicle rows by actor: each actor's rows that place it (not its
 * hits, shots or seats), in time order, to place a hit in its frame; and the
 * damage of each `damaged` row - the fall of the health from the actor's
 * last before it - by actor and time, of each match on its own (an actor's number is another's in the next).
 */
function squadRows(d: Dataset, event: Text, entity: Text, health: Num): { near: (entity: string, row: number) => number; drop: Map<string, { damage: number; health: number }> } {
  const rows = new Map<string, number[]>();
  const drop = new Map<string, { damage: number; health: number }>();
  const last = new Map<string, number>();
  const time = d.time;
  const matchAt = matchIdsOf(d).at;
  const order = time ? Array.from({ length: d.count }, (_, i) => i).sort((a, b) => time[a] - time[b]) : Array.from({ length: d.count }, (_, i) => i);
  for (const r of order) {
    if (!entity(r)) continue;
    const e = `${matchAt(r)}|${entity(r)}`;
    const ev = event(r);
    if (/^(hit|fire|seat|position|wounded|revived|death)$/i.test(ev)) continue;
    let list = rows.get(e);
    if (!list) rows.set(e, (list = []));
    list.push(r);
    const h = health(r);
    if (!Number.isFinite(h)) continue;
    const before = last.get(e);
    if (/^(damaged|destroyed)$/i.test(ev) && before !== undefined) drop.set(`${e}|${time ? time[r] : 0}`, { damage: Math.max(0, before - h), health: h });
    last.set(e, h);
  }
  const near = (e: string, row: number): number => {
    const list = rows.get(`${matchAt(row)}|${e}`);
    if (!list || !list.length || !time) return list?.[0] ?? -1;
    const t = time[row];
    let lo = 0, hi = list.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (time[list[mid]] < t) lo = mid + 1;
      else hi = mid;
    }
    // The nearer of the row at or after the time and the one before it.
    const a = list[lo];
    const b = lo > 0 ? list[lo - 1] : a;
    return Math.abs(time[a] - t) <= Math.abs(time[b] - t) ? a : b;
  };
  return { near, drop };
}

/**
 * A life's hits found by its id alone or by the victim alone, whichever match the keys hold: the first such life
 * (`byLife`'s order). Was a walk over every life for each module and death without its match: 43 War Thunder
 * battles' took 36 ms of one frame.
 */
export function lifeIndex(byLife: Map<string, VehicleHit[]>): (lifeId: string, victim: string) => VehicleHit[] | undefined {
  const byId = new Map<string, VehicleHit[]>();
  const byVictim = new Map<string, VehicleHit[]>();
  for (const [k, list] of byLife) {
    const id = k.slice(k.indexOf('\u0000') + 1);
    const to = k[0] === 'L' ? byId : k[0] === 'V' ? byVictim : null;
    if (to && !to.has(id)) to.set(id, list);
  }
  return (lifeId, victim) => (lifeId ? byId.get(lifeId) : byVictim.get(victim));
}

/**
 * The number columns the hits are read from. A load may leave them in the
 * files until they are needed (the columns on demand): the hits ask for them
 * (`columnWant.ts`) and are worked out again once they are here. Without
 * them a War Thunder recording's shots have no point, and only the aircraft
 * whose modules were destroyed were left to pick.
 */
export const HIT_COLUMNS: readonly string[] = [
  'hitLocalX', 'hitLocalY', 'hitLocalZ', 'hitDirX', 'hitDirY', 'hitDirZ', 'hitPart', 'hitFlag', 'calibre',
  'hitComponent', 'hitU', 'hitV', 'hitW', 'hitExitU', 'hitExitV', 'hitExitW', 'turretYaw',
  'damage', 'value', 'armorDamage', 'health', 'Distance', 'local_x', 'local_y', 'local_z', 'force', 'force_x', 'force_y', 'force_z',
  'shellSpeed', 'impactSpeed',
];

/**
 * A dataset's hits, and whether they were read with every hit column the
 * data has (none of them waiting in the files then): hits read while some
 * were still there, or after they were given back to make room, are read
 * again once they are here.
 */
const cache = new WeakMap<Dataset, { set: HitSet; full: boolean; version: number }>();
let versions = 0;

/**
 * Whether the hits can be worked out with every column they are read from:
 * asks for those still in the files, false while they are read. True once
 * the hits are worked out with all of them.
 */
export function hitsReady(d: Dataset): boolean {
  if (cache.get(d)?.full) return true;
  return !columnsPending(HIT_COLUMNS);
}

/** `hitsFromDataset`, once per dataset (again once columns it was read without are here). */
export function hitsOf(d: Dataset): HitSet {
  return drain(hitsOfSteps(d));
}

const jobs = new WeakMap<Dataset, Generator<void, HitSet, void>>();

/**
 * `hitsOf` within the frame's share of time: null while the rows are gone through (millions of them take seconds;
 * `vehicleWorkDone` says when they are).
 */
export function hitsSoon(d: Dataset): HitSet | null {
  const c = cache.get(d);
  if (c && (c.full || columnsPending(HIT_COLUMNS))) return c.set;
  let g = jobs.get(d);
  if (!g) jobs.set(d, (g = hitsOfSteps(d)));
  const r = sliceLeft() > 0 ? runSlice(g) : undefined;
  if (!r) {
    markSlicePending();
    return null;
  }
  jobs.delete(d);
  vehicleWorkDone();
  return r.value;
}

/** `hitsOf` in steps (`hitsSteps`): the dataset's hits, worked out once whichever way they are asked for. */
export function* hitsOfSteps(d: Dataset): Generator<void, HitSet, void> {
  const c = cache.get(d);
  // Worked out again only once every column asked for is here: not once per column as they arrive.
  if (c && (c.full || columnsPending(HIT_COLUMNS))) return c.set;
  const full = !columnsPending(HIT_COLUMNS);
  const set = yield* hitsSteps(d);
  cache.set(d, { set, full, version: ++versions });
  if (full) columnsRead(HIT_COLUMNS);
  return set;
}

/** Which working out of the hits the dataset holds now, -1 when none: a key for what is made from them. */
export function hitsHeld(d: Dataset): number {
  return cache.get(d)?.version ?? -1;
}

/** Whether the hits held now were read with every hit column (`hitsReady`). */
export function hitsFull(d: Dataset): boolean {
  return !!cache.get(d)?.full;
}

/** What the view shows of the hits: one vehicle, and the filters. */
export interface HitFilter {
  vehicle: string | null;
  /** Null: all. */
  matches: string[] | null;
  shooters: string[] | null;
  weapons: string[] | null;
  outcomes?: Outcome[] | null;
  layer: 'all' | 'kills' | 'modules';
}

export function filterHits(set: HitSet, f: HitFilter): VehicleHit[] {
  return filterList(set.hits, f);
}

/** `filterHits` over any list of hits. */
export function filterList(list: VehicleHit[], f: HitFilter): VehicleHit[] {
  const ms = f.matches ? new Set(f.matches) : null;
  const ss = f.shooters ? new Set(f.shooters) : null;
  const ws = f.weapons ? new Set(f.weapons) : null;
  const os = f.outcomes ? new Set(f.outcomes) : null;
  return list.filter(
    (h) =>
      (f.vehicle === null || h.vehicle === f.vehicle) &&
      (f.layer === 'modules' ? h.kind === 'module' : h.kind === 'hit') &&
      (f.layer !== 'kills' || h.fatal) &&
      (!ms || ms.has(h.match)) &&
      (!ss || ss.has(h.shooter)) &&
      (!ws || ws.has(h.weapon || h.shooterVehicle)) &&
      (!os || os.has(h.outcome)),
  );
}

/** What a hit's weapon is shown as: its weapon, else the shooter's vehicle (War Thunder names no gun per hit). */
export function weaponOf(h: VehicleHit): string {
  return h.weapon || h.shooterVehicle;
}

/** Where a shot came from, as a pilot or a tank crew says it. */
export type Sector = 'front' | 'rear' | 'left' | 'right' | 'above' | 'below';

/** The side a shot travelling `dir` (vehicle frame) came in from. */
export function sectorOf(dir: Vec3): Sector {
  // It came from where it travelled away from.
  const fx = -dir[0], fy = -dir[1], fz = -dir[2];
  const ax = Math.abs(fx), ay = Math.abs(fy), az = Math.abs(fz);
  if (ay >= ax && ay >= az) return fy > 0 ? 'above' : 'below';
  if (ax >= az) return fx > 0 ? 'front' : 'rear';
  return fz > 0 ? 'right' : 'left';
}

export const SECTORS: Sector[] = ['front', 'rear', 'left', 'right', 'above', 'below'];

/**
 * Whether a round's type (`VehicleHit.ammoType`) is one that bursts on the
 * surface or blasts through it: high explosive, HEAT, HESH, fragmentation,
 * rockets, missiles, bombs. Armour piercing rounds are kinetic, those with a
 * filler (APHE, APCBC) too: they burst inside, past the plate, not on it.
 */
export function explosiveAmmo(type: string | null): boolean {
  if (!type) return false;
  if (/^(kinetic|AP|ball|solid|shot|shrapnel)/i.test(type)) return false;
  return /explosive|HE|frag|ATGM|missile|rocket|bomb|mine|torpedo|grenade/i.test(type);
}

/** Whether an outcome says the shell got through (did damage or more); null when the data does not say. */
export function penetrated(o: Outcome): boolean | null {
  if (o === 'hit') return null;
  return o !== 'nodamage';
}

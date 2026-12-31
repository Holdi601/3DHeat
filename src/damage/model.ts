/**
 * The damage a unit took (and dealt), one model for every game: each event
 * when, from whom, with what, where on the unit, how much and of what kind,
 * the unit's modules and their state over time, and summaries by kind, by
 * part and by attacker. Read from a recording's rows by `read.ts`; drawn by
 * the damage panel (`ui/damage/DamagePanel.tsx`).
 *
 * Every game fills what its rows carry. What a game's data does not carry is
 * said by `Coverage`, never made up: a War Thunder replay has no hit points,
 * a Tacview recording no parts, a World of Warships `hurt` row no attacker
 * (until its converter writes one).
 *
 * Damage over time - fire, flooding, bleeding - is a span (`end`), drawn
 * striped and in its own colour everywhere, never as an impact.
 */

/** How the damage came. `OVER_TIME` kinds are spans, the rest moments. */
export type DamageKind =
  | 'impact'
  | 'penetration'
  | 'overpen'
  | 'nopen'
  | 'ricochet'
  | 'explosion'
  | 'torpedo'
  | 'ammo_rack'
  | 'secondary'
  | 'ram'
  | 'crash'
  | 'fall'
  | 'ability'
  | 'fire'
  | 'flooding'
  | 'bleed'
  | 'unknown';

/** Every kind, in the order the panel lists them: direct hits, blasts, other, over time. */
export const DAMAGE_KINDS: readonly DamageKind[] = [
  'penetration',
  'impact',
  'overpen',
  'nopen',
  'ricochet',
  'secondary',
  'explosion',
  'torpedo',
  'ammo_rack',
  'ram',
  'crash',
  'fall',
  'ability',
  'fire',
  'flooding',
  'bleed',
  'unknown',
];

/** Damage that goes on for a while: a span from `time` to `end`. */
export const OVER_TIME: ReadonlySet<DamageKind> = new Set<DamageKind>(['fire', 'flooding', 'bleed']);

export const isOverTime = (k: DamageKind): boolean => OVER_TIME.has(k);

/** A kind word as a converter writes it (`damageKind`), or null when it is not one of ours. */
export function kindWord(s: string): DamageKind | null {
  const w = s.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!w) return null;
  if ((DAMAGE_KINDS as readonly string[]).includes(w)) return w as DamageKind;
  // A few spellings converters may use.
  const alias: Record<string, DamageKind> = {
    pen: 'penetration',
    penetrated: 'penetration',
    citadel: 'penetration',
    hit: 'impact',
    over_penetration: 'overpen',
    overpenetration: 'overpen',
    no_penetration: 'nopen',
    nonpenetration: 'nopen',
    shatter: 'nopen',
    bounce: 'ricochet',
    he: 'explosion',
    blast: 'explosion',
    splash: 'explosion',
    bomb: 'explosion',
    rocket: 'explosion',
    missile: 'explosion',
    torpedoes: 'torpedo',
    ammo: 'ammo_rack',
    detonation: 'ammo_rack',
    ramming: 'ram',
    collision: 'ram',
    burn: 'fire',
    burning: 'fire',
    flood: 'flooding',
    bleeding: 'bleed',
    spell: 'ability',
  };
  return alias[w] ?? null;
}

/** What the damage did, worst first. */
export type DamageResult = 'kill' | 'destroyed' | 'critical' | 'damage' | 'none' | 'unknown';
export const DAMAGE_RESULTS: readonly DamageResult[] = ['kill', 'destroyed', 'critical', 'damage', 'none', 'unknown'];
const RESULT_RANK: Record<DamageResult, number> = { kill: 0, destroyed: 1, critical: 2, damage: 3, none: 4, unknown: 5 };

/** The worse of two results. */
export function worse(a: DamageResult, b: DamageResult): DamageResult {
  return RESULT_RANK[a] <= RESULT_RANK[b] ? a : b;
}

export type Vec3 = [number, number, number];

export interface DamageEvent {
  /** Seconds, the dataset's time. */
  time: number;
  /** Where the damage went on for a while (fire, flooding, bleeding): when it stopped; null for a moment. */
  end: number | null;
  kind: DamageKind;
  /** The data says the kind (`damageKind`, the game's own outcome); false: worked out from the ammunition or weapon. */
  kindRecorded: boolean;
  /** The unit that took it: its track (-1 not known), name, vehicle, life. */
  victimPerson: number;
  victim: string;
  victimVehicle: string;
  life: string;
  match: string;
  /** Who did it: track (-1 not known), name ('' not known), vehicle. */
  attackerPerson: number;
  attacker: string;
  attackerVehicle: string;
  /** The data names the attacker on this row; false: taken from the hit just before (a fire lit by a hit). */
  attackerRecorded: boolean;
  weapon: string;
  ammo: string;
  /** The part or module struck, the game's own id ('' not known). */
  part: string;
  /** Modules this damaged and destroyed (the game's ids). */
  damaged: string[];
  destroyed: string[];
  /** Parts it knocked out that may be repaired or replaced again (their health 0). */
  knockedOut: string[];
  /** The data follows every part of the unit: with nothing damaged, the hit is known to have damaged no part. */
  partsKnown: boolean;
  /** Crew members hurt, where the data says. */
  crew: number | null;
  /** Hit points taken (a span: in all), null where the data does not say. */
  amount: number | null;
  /** How many hits `amount` is for: 1, or more where the game booked several shells' damage as one number (on the first of them). */
  amountShells: number;
  /** Hit points left after it. */
  healthAfter: number | null;
  result: DamageResult;
  /** The point in the unit's frame (m: forward, up, right), null where not known. */
  local: Vec3 | null;
  /** The dataset row it came from. */
  row: number;
}

/** Things that happened to the unit that are not damage: shown in the timeline between the damage. */
export interface DamageNote {
  time: number;
  what: 'death' | 'bailout' | 'eject' | 'repair' | 'extinguished';
  person: number;
  life: string;
  match: string;
  /** For a death: the killer and weapon where the data says. */
  by: string;
  weapon: string;
  /** For a death: how, where the data says (World of Warships' reason). */
  kind?: DamageKind;
  /** For a death: the part last struck, where the data says it with the death (Ready or Not). */
  part?: string;
  row: number;
}

/** What a game's data carries, so the panel can say plainly what it does not. */
export interface Coverage {
  amount: boolean;
  part: boolean;
  attacker: boolean;
  weapon: boolean;
  modules: boolean;
  overTime: boolean;
  health: boolean;
  point: boolean;
}

export const COVERAGE_KEYS: readonly (keyof Coverage)[] = ['amount', 'health', 'part', 'modules', 'attacker', 'weapon', 'overTime', 'point'];

export interface DamageLog {
  events: DamageEvent[];
  notes: DamageNote[];
  /** person -> indices into `events` of damage it took / dealt, in time order. */
  byVictim: Map<number, number[]>;
  byAttacker: Map<number, number[]>;
  notesBy: Map<number, number[]>;
  /** Modules' changes of state the rows give directly, and per track their indices. */
  moduleRows: ModuleRow[];
  moduleRowsBy: Map<number, number[]>;
  /** dataset row -> index into `events`: a hit mark's damage (the mark's row is its event's). */
  byRow: Map<number, number>;
  /** Which game the rows look like ('' not one we know). */
  game: string;
  has: Coverage;
  /** The units whose parts' state the file follows: which came back, and when, is known of these. */
  followed: Set<number>;
  /** The file has the column that says a part's state (`moduleState`): older War Thunder tables do not. */
  partStates: boolean;
}

export const EMPTY_LOG: DamageLog = {
  events: [],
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

/* ---------------- colours: panel, legend, marks agree ---------------- */

/** One colour a kind (sRGB 0..255). Over-time kinds are drawn striped as well. */
export const DAMAGE_KIND_COLOURS: Record<DamageKind, [number, number, number]> = {
  penetration: [226, 72, 72],
  impact: [200, 200, 210],
  overpen: [236, 160, 160],
  nopen: [120, 140, 160],
  ricochet: [150, 170, 200],
  secondary: [220, 200, 140],
  explosion: [250, 200, 40],
  torpedo: [40, 200, 200],
  ammo_rack: [255, 255, 255],
  ram: [170, 120, 80],
  crash: [140, 110, 90],
  fall: [130, 130, 130],
  ability: [190, 120, 240],
  fire: [255, 130, 20],
  flooding: [40, 120, 255],
  bleed: [180, 20, 40],
  unknown: [110, 110, 110],
};

export function kindCss(k: DamageKind): string {
  const [r, g, b] = DAMAGE_KIND_COLOURS[k];
  return `rgb(${r},${g},${b})`;
}

/** A CSS background for a kind: over-time kinds striped, so they read apart from impacts without colour too. */
export function kindFill(k: DamageKind): string {
  const c = kindCss(k);
  if (!isOverTime(k)) return c;
  return `repeating-linear-gradient(135deg, ${c} 0 4px, rgba(0,0,0,0.45) 4px 7px)`;
}

/* ---------------- kinds from what the data says ---------------- */

const FIRE_WEAPON = /molotov|incendiar|inferno|napalm|flame|burn|\bfire\b/i;
const TORPEDO_WEAPON = /torpedo/i;
const BLAST_WEAPON = /grenade|\bmine\b|rocket|bomb|missile|\bied\b|satchel|\bc4\b|explos|mortar|artillery|\bfrag|\bhe\b|_he\b|\bhe_|blast|\bgbu|\bagm|\baim|\bfab|\bmk_?8\d|\bkab|\bs-?\d|rpg|at4|law\b|javelin|tow\b|hellfire|claymore|\bsc\d{2,}|charge/i;
const FALL_WEAPON = /^(world|fall|falling|fall_damage|gravity)$/i;

/** A direct hit's kind from its weapon and ammunition words, where nothing else says. */
export function kindOfWeapon(weapon: string, ammo = '', ammoType = ''): DamageKind {
  const w = `${weapon} ${ammo}`;
  if (FALL_WEAPON.test(weapon.trim())) return 'fall';
  if (TORPEDO_WEAPON.test(w)) return 'torpedo';
  if (FIRE_WEAPON.test(w)) return 'fire';
  if (/^(he|heat|hesh|hefs|hei|explosive|frag|he-?frag|atgm|bomb|rocket|missile|mine)/i.test(ammoType.trim())) return 'explosion';
  if (BLAST_WEAPON.test(w)) return 'explosion';
  return 'impact';
}

/** A Tacview weapon type (`Weapon+Missile`, `Projectile+Shell`) as a kind. */
export function kindOfAcmiType(type: string): DamageKind | null {
  if (/torpedo/i.test(type)) return 'torpedo';
  if (/missile|bomb|rocket|grenade|mine/i.test(type)) return 'explosion';
  if (/shell|bullet|projectile/i.test(type)) return 'impact';
  return null;
}

/* ---------------- modules ---------------- */

export type ModuleState = 'damaged' | 'out' | 'destroyed' | 'burning' | 'flooding' | 'repaired';

/** A module's change of state as a converter wrote it (World of Warships' `module` rows), on the unit's own row. */
export interface ModuleRow {
  time: number;
  person: number;
  life: string;
  /** The module's id: its part word, with its number where there are several (`main_turret 2`). */
  id: string;
  state: ModuleState;
  /** Its health after, 0..1, where the data says. */
  health: number | null;
  /** Who did it, '' not known. */
  by: string;
  row: number;
}

export interface ModuleChange {
  time: number;
  state: ModuleState;
  /** The event that did it (index into the log's events), -1 none. */
  event: number;
}

export interface ModuleTrack {
  id: string;
  /** What kind of module: crew, engine, weapon, ammo, mobility, fuel, structure, other. */
  group: ModuleGroup;
  changes: ModuleChange[];
}

export type ModuleGroup = 'crew' | 'engine' | 'fuel' | 'weapon' | 'ammo' | 'mobility' | 'control' | 'structure' | 'other';
export const MODULE_GROUPS: readonly ModuleGroup[] = ['crew', 'engine', 'fuel', 'weapon', 'ammo', 'mobility', 'control', 'structure', 'other'];

const GROUP_RULES: [RegExp, ModuleGroup][] = [
  [/driver|commander|gunner|loader|pilot|radio|operator|crew|captain|bombardier|navigator|head|chest|stomach|arm|leg|neck|body/i, 'crew'],
  [/^(torpedo_tube|main_turret|aa_mount)/i, 'weapon'],
  [/^(fore|aft|midship|amidships_)/i, 'structure'],
  [/ammo|magazine|shell_rack|ammunition|bomb_bay|torpedo_tube/i, 'ammo'],
  [/fuel|tank_l|tank_r|fuel_tank/i, 'fuel'],
  [/engine|transmission|radiator|oil|water|turbine|boiler|propulsion|prop|cooler|supercharger|gearbox/i, 'engine'],
  [/gun|barrel|breech|cannon|turret_drive|elevation|horizontal_drive|vertical_drive|main_battery|secondary|aa_|torpedo|launcher|missile|mg\b|weapon|artillery/i, 'weapon'],
  [/track|wheel|suspension|drive|steering|rudder|gear|chassis/i, 'mobility'],
  [/aileron|elevator|flap|stabilizer|control|cable|keel|fin/i, 'control'],
  [/wing|fuse|tail|hull|body|superstructure|citadel|bow|stern|casemate|deck|structure|armor|armour|cockpit/i, 'structure'],
];

/** War Thunder's part names (`..._dm`), by how they begin: `ammo_body_01_dm` is ammunition, not a body. */
const DM_GROUPS: [RegExp, ModuleGroup][] = [
  [/^(driver_controls|track|wheel|gear)/, 'mobility'],
  [/^(ex_)?aps_|^rangefinder/, 'other'],
  // Plates and what hangs on them: `ex_armor_...`, `body_front`, not somebody's arm or body; `turret_commander` is his cupola.
  [/armor|skirt|^ex_|^bulkhead|^turret_(?!hydraulics)|^(body|mid|bow|stern|superstructure)_/, 'structure'],
  [/^(commander_panoramic|optic|radio_station|electronic|fire_control|power_system|antenna|aps_|apu|countermeasure)/, 'other'],
  [/^ammo/, 'ammo'],
  [/^(fuel_tank|tank)/, 'fuel'],
  [/^(drive_turret|turret_hydraulics|gun_|cannon|autoloader|m?gun\d*_dm)/, 'weapon'],
  [/^(wingcontrol|tailcontrol|cockpit_countrol|stab|fin)/, 'control'],
];

/** Armour bolted on and what hangs on it (War Thunder `ex_armor_...`, `ex_decor_...`): lost, not out of order. */
export function isPlate(id: string): boolean {
  return /(armor|^ex_(?!aps)).*_dm$/i.test(id);
}

/** A module id's group, from its words. */
export function moduleGroup(id: string): ModuleGroup {
  if (/_dm$/i.test(id)) for (const [re, g] of DM_GROUPS) if (re.test(id)) return g;
  for (const [re, g] of GROUP_RULES) if (re.test(id)) return g;
  return 'other';
}

/** A module or part id as words: `radiator_l_dm` -> `radiator l`, `turret_01_front` -> `turret 1 front`. */
export function partWords(id: string): string {
  return id
    .replace(/_dm$/i, '')
    .replace(/[_.]+/g, ' ')
    .replace(/\b0+(\d)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The modules of a life, each with its changes over time, from its damage
 * events: damaged, destroyed, burning while a fire on it burns (damaged
 * again when it is out), flooding likewise. `known` adds the unit's modules
 * from its model (none damaged yet) so the list shows the whole unit.
 */
export function moduleTracks(log: Pick<DamageLog, 'events'>, eventIdx: readonly number[], known: readonly string[] = [], rows: readonly ModuleRow[] = []): ModuleTrack[] {
  const tracks = new Map<string, ModuleTrack>();
  const track = (id: string): ModuleTrack => {
    let t = tracks.get(id);
    if (!t) tracks.set(id, (t = { id, group: moduleGroup(id), changes: [] }));
    return t;
  };
  for (const id of known) track(id);
  for (const i of eventIdx) {
    const e = log.events[i];
    for (const id of e.damaged) track(id).changes.push({ time: e.time, state: 'damaged', event: i });
    for (const id of e.knockedOut) track(id).changes.push({ time: e.time, state: 'out', event: i });
    for (const id of e.destroyed) track(id).changes.push({ time: e.time, state: 'destroyed', event: i });
    if (isOverTime(e.kind) && e.kind !== 'bleed' && e.part) {
      const t = track(e.part);
      t.changes.push({ time: e.time, state: e.kind === 'fire' ? 'burning' : 'flooding', event: i });
      if (e.end !== null) t.changes.push({ time: e.end, state: 'damaged', event: i });
    }
  }
  for (const r of rows) track(r.id).changes.push({ time: r.time, state: r.state, event: -1 });
  for (const t of tracks.values()) t.changes.sort((a, b) => a.time - b.time);
  const order = (t: ModuleTrack) => MODULE_GROUPS.indexOf(t.group);
  return [...tracks.values()].sort((a, b) => order(a) - order(b) || a.id.localeCompare(b.id, 'en', { numeric: true }));
}

/** A module's state at `time`: its last change at or before it; 'ok' before any. A destroyed module stays destroyed. */
export function moduleStateAt(t: ModuleTrack, time: number): ModuleState | 'ok' {
  let s: ModuleState | 'ok' = 'ok';
  for (const c of t.changes) {
    if (c.time > time) break;
    s = s === 'destroyed' && c.state === 'damaged' ? 'destroyed' : c.state;
  }
  return s;
}

/* ---------------- summaries ---------------- */

export interface KindRow {
  key: DamageKind;
  count: number;
  /** Hit points, null where no event of the kind says. */
  amount: number | null;
  /** Seconds the over-time kinds went on, all spans added. */
  seconds: number;
}

export interface PartRow {
  key: string;
  count: number;
  amount: number | null;
  kinds: DamageKind[];
}

export interface WeaponRow {
  key: string;
  count: number;
  amount: number | null;
}

export interface AttackerRow {
  /** Their name, '' where the events name none; `person` is their track then, -1 for none. */
  key: string;
  person: number;
  vehicle: string;
  count: number;
  amount: number | null;
  weapons: WeaponRow[];
}

export interface DamageSummary {
  count: number;
  /** Hit points in all, null where no event says. */
  total: number | null;
  /** The part of `total` from fire, flooding and bleeding. */
  overTimeTotal: number | null;
  /** Events whose kind the data says. */
  recordedKinds: number;
  byKind: KindRow[];
  byPart: PartRow[];
  byAttacker: AttackerRow[];
  /** Modules damaged / destroyed, counted per event. */
  modulesDamaged: number;
  modulesDestroyed: number;
}

/** A flight recording's label of one life, `Viper (F-16C_50) #1903`: the same pilot had one a life, and was as many enemies. */
const plainName = (label: string) => label.replace(/\s*\([^()]*\) #[0-9a-f]+$/i, '');

const add = (a: number | null, b: number | null): number | null => (b === null ? a : (a ?? 0) + b);

/**
 * The events summed by kind, by the part struck and by who did it (and with
 * what). Works on any list: a life's, a unit's, every unit of one type over
 * many matches, damage taken or dealt. Each list sorted most first.
 * `side` 'dealt' groups by the unit hit rather than the attacker.
 * `trackName`: what a track is called, where the events name it only now and then.
 */
export function summarise(events: readonly DamageEvent[], side: 'taken' | 'dealt' = 'taken', trackName: (person: number) => string = () => ''): DamageSummary {
  const kinds = new Map<DamageKind, KindRow>();
  const parts = new Map<string, PartRow & { kindSet: Set<DamageKind> }>();
  const who = new Map<string, AttackerRow & { weaponMap: Map<string, WeaponRow> }>();
  let total: number | null = null;
  let overTimeTotal: number | null = null;
  let recordedKinds = 0;
  let modulesDamaged = 0;
  let modulesDestroyed = 0;
  // One enemy, one line: a file names the shooter in one event and gives only their ship or track in the next.
  const nameOf = new Map<number, string>();
  const vehiclesOf = new Map<string, Set<string>>();
  const person = (e: DamageEvent) => (side === 'taken' ? e.attackerPerson : e.victimPerson);
  const named = (e: DamageEvent) => plainName(side === 'taken' ? e.attacker : e.victim) || nameOf.get(person(e)) || (person(e) >= 0 ? plainName(trackName(person(e))) : '');
  const whoOf = (e: DamageEvent) => named(e) || (person(e) >= 0 ? `\u0001${person(e)}` : '');
  for (const e of events) if (person(e) >= 0 && named(e)) nameOf.set(person(e), named(e));
  for (const e of events) {
    const v = side === 'taken' ? e.attackerVehicle : e.victimVehicle;
    const w = whoOf(e);
    if (v && w) vehiclesOf.set(w, (vehiclesOf.get(w) ?? new Set()).add(v));
  }
  for (const e of events) {
    total = add(total, e.amount);
    if (isOverTime(e.kind)) overTimeTotal = add(overTimeTotal, e.amount);
    if (e.kindRecorded) recordedKinds++;
    modulesDamaged += e.damaged.length;
    modulesDestroyed += e.destroyed.length;
    let k = kinds.get(e.kind);
    if (!k) kinds.set(e.kind, (k = { key: e.kind, count: 0, amount: null, seconds: 0 }));
    k.count++;
    k.amount = add(k.amount, e.amount);
    if (e.end !== null) k.seconds += Math.max(0, e.end - e.time);
    const partKey = e.part || '';
    let p = parts.get(partKey);
    if (!p) parts.set(partKey, (p = { key: partKey, count: 0, amount: null, kinds: [], kindSet: new Set() }));
    p.count++;
    p.amount = add(p.amount, e.amount);
    p.kindSet.add(e.kind);
    const name = named(e);
    const only = vehiclesOf.get(whoOf(e));
    const vehicle = (side === 'taken' ? e.attackerVehicle : e.victimVehicle) || (only?.size === 1 ? [...only][0] : '');
    const whoKey = whoOf(e) || vehicle ? `${whoOf(e)}\u0000${vehicle}` : '';
    let a = who.get(whoKey);
    if (!a) who.set(whoKey, (a = { key: name, person: person(e), vehicle, count: 0, amount: null, weapons: [], weaponMap: new Map() }));
    a.count++;
    a.amount = add(a.amount, e.amount);
    const wKey = e.ammo || e.weapon || (isOverTime(e.kind) ? e.kind : '');
    let w = a.weaponMap.get(wKey);
    if (!w) a.weaponMap.set(wKey, (w = { key: wKey, count: 0, amount: null }));
    w.count++;
    w.amount = add(w.amount, e.amount);
  }
  const most = <T extends { count: number; amount: number | null }>(a: T, b: T) => (b.amount ?? 0) - (a.amount ?? 0) || b.count - a.count;
  const byKind = [...kinds.values()].sort((a, b) => most(a, b) || DAMAGE_KINDS.indexOf(a.key) - DAMAGE_KINDS.indexOf(b.key));
  const byPart = [...parts.values()]
    .map(({ kindSet, ...p }) => ({ ...p, kinds: DAMAGE_KINDS.filter((k) => kindSet.has(k)) }))
    // The unknown part last, whatever its count.
    .sort((a, b) => (a.key === '' ? 1 : 0) - (b.key === '' ? 1 : 0) || most(a, b) || a.key.localeCompare(b.key));
  const byAttacker = [...who.values()]
    .map(({ weaponMap, ...a }) => ({ ...a, weapons: [...weaponMap.values()].sort(most) }))
    .sort((a, b) => (a.key === '' && a.vehicle === '' ? 1 : 0) - (b.key === '' && b.vehicle === '' ? 1 : 0) || most(a, b));
  return { count: events.length, total, overTimeTotal, recordedKinds, byKind, byPart, byAttacker, modulesDamaged, modulesDestroyed };
}

/** Events of a list matching a kind filter (null: all), over-time ones or moments only. */
export function filterKinds(events: readonly DamageEvent[], show: ReadonlySet<DamageKind> | null): DamageEvent[] {
  return show ? events.filter((e) => show.has(e.kind)) : events.slice();
}

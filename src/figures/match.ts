/**
 * Which figure a tracked thing is, from what the data says about it: a name
 * (a DCS unit type, a War Thunder id, a Battlefield vehicle, a Tacview Name)
 * matched against the catalogue and its aliases, else a type (Tacview's tags
 * like `Air+Rotorcraft`, War Thunder's map icons like `MediumTank`, plain words
 * like "tank" or "infantry") mapped to a class, else nothing - the caller
 * decides what nothing means (a box, or a soldier for a game of people).
 */

import { ALIASES, CATALOG, type FigureDomain } from './catalog';
import { mobaFigure } from './specs/moba';
import { NO_OBJECT_NAMES } from './specs/aliases-milsim';

/** Cyrillic letters that look like Latin ones, as a name typed in the wrong keyboard layout has them ("Мig-21"). */
const LOOKALIKE: Record<string, string> = { а: 'a', в: 'b', е: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x', і: 'i' };
const norm = (s: string) => s.toLowerCase().replace(/[авекмнорстухі]/g, (c) => LOOKALIKE[c]).replace(/[^a-z0-9]+/g, '');

let index: Map<string, string> | null = null;
let byClass: Map<string, string> | null = null;
/** The index's names by their first four characters, each list in the index's order: a name's beginning is looked up in one list, not in tens of thousands. */
let byHead: Map<string, string[]> | null = null;
/** The one build under way (`matchIndexSteps`): every caller steps it on, none starts over. */
let building: Generator<void, void, void> | null = null;

/** The index now: what a build under way has left done here (a caller that cannot wait), else the whole. */
function build(): void {
  const g = matchIndexSteps();
  while (!g.next().done);
}

/** Whether the index is built (`installMatchWarm` builds it between frames at startup). */
export function matchIndexBuilt(): boolean {
  return index !== null;
}

/** Names a step of `matchIndexSteps` indexes: well under a millisecond. */
const NAMES_STEP = 1000;

/**
 * The index of the catalogue's names and aliases, built in steps for work
 * spread over frames (`figures/hitmarks.ts`, `ui/replay/warmMatch.ts`): the
 * whole takes several milliseconds (about 21 with a game's model pack). Taken
 * into use only once it is whole. Callers share one build: a caller that
 * cannot wait (`build`) does only what is left of it, not all of it again.
 */
export function* matchIndexSteps(): Generator<void, void, void> {
  if (index) return;
  building ??= indexSteps();
  const g = building;
  while (!g.next().done) yield;
}

function* indexSteps(): Generator<void, void, void> {
  const ix = new Map<string, string>();
  const cl = new Map<string, string>();
  let n = 0;
  for (const name of Object.keys(CATALOG)) {
    if (++n % NAMES_STEP === 0) yield;
    ix.set(norm(name), name);
    const cls = CATALOG[name].cls;
    if (!cl.has(cls)) cl.set(cls, name);
  }
  // A catalogue name keeps its own key: an alias spelt like another figure's name never takes it over.
  const own = new Set(ix.keys());
  // Domain aliases ("air:ariete") are looked up only by `figureFor`, never by spelling.
  // `for in`, not `Object.entries`: tens of thousands of pairs made at once were a step of their own.
  for (const alias in ALIASES) {
    if (++n % NAMES_STEP === 0) yield;
    const name = ALIASES[alias];
    if (CATALOG[name] && !alias.includes(':') && !own.has(norm(alias))) ix.set(norm(alias), name);
  }
  const heads = new Map<string, string[]>();
  for (const key of ix.keys()) {
    if (++n % NAMES_STEP === 0) yield;
    if (key.length < 4) continue;
    const head = key.slice(0, 4);
    const of = heads.get(head);
    if (of) of.push(key);
    else heads.set(head, [key]);
  }
  index = ix;
  byHead = heads;
  byClass = cl;
  building = null;
}

/**
 * A `hero` column's value as its hero's figure name when the `hero:` aliases
 * know it (Dota 2's "Crystal Maiden" -> `dota-crystal-maiden`), else the value
 * itself. Only for a column of that name: "Viper" or "Phoenix" elsewhere is
 * an aircraft or a missile.
 */
export function heroColumnName(value: string): string {
  const f = value ? ALIASES[`hero:${value.trim().toLowerCase()}`] : undefined;
  return f && CATALOG[f] ? f : value;
}

/** Whether a column holds hero names (`heroColumnName`). */
export const HERO_COLUMN = /^hero$/i;

/** Vehicles that also stand here without their cover, by their usual figure: for a name that says it is open. */
const OPEN_BODY: Record<string, string> = {
  mtvr: 'mtvr-open',
  m939: 'm939-open',
  m35a2: 'm35a2-open',
  truck: 'm35a2-open',
  'm1083-fmtv': 'm1083-fmtv-open',
  'man-hx': 'man-hx-open',
  'kamaz-43101': 'kamaz-43101-open',
  'gaz-66': 'gaz-66-open',
  'zil-131-kung': 'zil-131-open',
  'zil-131-covered': 'zil-131-open',
  'ural-4320': 'ural-4320-flatbed',
  'land-rover-109': 'land-rover-109-open',
  'uaz-469': 'uaz-469-open',
};
/** What a pickup's name says stands on its bed ("Datsun 620 Pickup (PKM)"). */
const ON_THE_BED: [RegExp, string][] = [
  [/zu-?23/i, 'technical-zu-23'],
  [/mortar/i, 'technical-mortar'],
  [/rocket|ub-?32|artillery/i, 'technical-rocket'],
  [/\b(dshkm?|dhskm|pkm|nsv|kord|m2|m134|m240|hmg|gmg|mg|mk-?19|spg-?9|ags(-?30)?|9k38|metis|kornet|tow)\b/i, 'technical-hmg'],
];

/** The figure `f` of a name as the rest of the name says it is: its cover off, or a weapon on its bed. */
function asNamed(label: string, f: string): string {
  let better: string | undefined;
  if (f === 'pickup') better = ON_THE_BED.find(([re]) => re.test(label))?.[1];
  else if (OPEN_BODY[f] && /\bopen\b/i.test(label)) better = OPEN_BODY[f];
  return better && CATALOG[better] ? better : f;
}

/** The catalogue figure a name stands for: exact, by alias, or by the longest known prefix of it, with an open body or a weapon where the name says so. */
export function figureForName(label: string): string | null {
  const f = label ? plainFigureForName(label) : null;
  return f && asNamed(label, f);
}

/** The catalogue figure a name stands for: exact, by alias, or by the longest known prefix of it. */
function plainFigureForName(label: string): string | null {
  if (!index) build();
  if (!label) return null;
  if (CATALOG[label]) return label;
  const alias = ALIASES[label.toLowerCase()];
  if (alias && CATALOG[alias]) return alias;
  const wot = wotAlias(label);
  if (wot) return wot;
  // A Dota 2 unit name ("npc_dota_creep_goodguys_melee"); a hero the aliases above do not know ('') has none.
  const moba = mobaFigure(label);
  if (moba !== null) return moba && CATALOG[moba] ? moba : null;
  const n = norm(label);
  if (n.length < 2) return null;
  const hit = index!.get(n);
  if (hit) return hit;
  // "F-16C_50" -> "f16c": the longest prefix that names a figure, of four characters or more.
  for (let k = n.length - 1; k >= 4; k--) {
    const p = index!.get(n.slice(0, k));
    if (p) return p;
  }
  // "Mi-24P" -> "mi-24p-hind": the shortest figure name that begins with it.
  if (n.length >= 4) {
    let best = '';
    for (const key of byHead!.get(n.slice(0, 4)) ?? []) if (key.startsWith(n) && (!best || key.length < best.length)) best = key;
    if (best) return index!.get(best)!;
  }
  const rest = bySuffix(label);
  if (rest) return rest;
  // "Mil Mi-8 (Rockets)", "Land Rover HardTop FFR (Green)": a variant or colour in brackets names no other figure.
  const bare = label.replace(/\s*[([][^)\]]*[)\]]\s*/g, ' ').trim();
  return bare && bare !== label ? plainFigureForName(bare) : null;
}

/** A World of Tanks vehicle id: nation, a colon, the vehicle's code and name ("ussr:R04_T-34", "uk:GB01_Medium_Mark_I"). */
const WOT_ID = /^(?:ussr|germany|usa|china|france|uk|japan|czech|sweden|poland|italy):[a-z]+\d+_/i;

/**
 * A WoT id's variant ("germany:G04_PzVI_Tiger_I_IGR", "..._bot", "..._7x7")
 * as the vehicle it copies: its trailing words dropped in turn until an alias
 * (`specs/aliases-wot.ts`) knows the rest. Never below the code and one word.
 */
function wotAlias(label: string): string | null {
  const head = WOT_ID.exec(label);
  if (!head) return null;
  const prefix = head[0].toLowerCase();
  const words = label.slice(head[0].length).toLowerCase().split('_');
  for (let k = words.length - 1; k >= 1; k--) {
    const f = ALIASES[prefix + words.slice(0, k).join('_')];
    if (f && CATALOG[f]) return f;
  }
  return null;
}

/** Words a prefixed name may end in that name no figure of their own ("Truck_Desert", "Gun_Night"). */
const GENERIC_WORDS = new Set([
  'vehicle', 'vehicles', 'station', 'snow', 'night', 'desert', 'forest', 'short', 'long', 'deploy', 'deployed', 'trench', 'wheeled', 'coastal',
  'projectile', 'launcher', 'platform', 'mount', 'gasmask', 'stationary', 'towable', 'transport', 'airplane', 'plane', 'tank', 'heli', 'boat',
  'truck', 'supply', 'beacon', 'right', 'left', 'shield', 'spawn', 'trailer',
]);

/**
 * A name with nation or category words before the model ("DEU_Tank_Tiger_I",
 * "GBR_Air_Spitfire", "CN_MBT_ZTZ99"): its leading words dropped in turn, each
 * rest looked up exactly first, then by its longest known prefix (five
 * characters or more).
 */
function bySuffix(label: string): string | null {
  const words = label.split(/[_\s]+/).filter(Boolean);
  if (words.length < 2) return null;
  const rests: string[] = [];
  for (let i = 1; i < words.length; i++) {
    const n = norm(words.slice(i).join(''));
    if (n.length >= 4 && !GENERIC_WORDS.has(n)) rests.push(n);
  }
  for (const n of rests) {
    const hit = index!.get(n);
    if (hit) return hit;
  }
  for (const n of rests)
    for (let k = n.length - 1; k >= 5; k--) {
      const p = index!.get(n.slice(0, k));
      if (p) return p;
    }
  return null;
}

/** A class's figure: its generic one when the catalogue has it, else the first named one of the class. */
export function figureForClass(cls: string): string | null {
  if (!byClass) build();
  if (CATALOG[cls]) return cls;
  return byClass!.get(cls) ?? null;
}

/**
 * Ordered: the first rule a type string matches gives the figure. Each lists
 * figure names or classes to try in turn - the catalogue's neutral class
 * figures first, so a bare "Helicopter" is a plain helicopter rather than an
 * Apache - and the domain the type belongs to.
 */
/** A type that says the thing fights aircraft from the ground ("Ground+AntiAircraft", "SPAA"). */
const ANTI_AIR = /antiaircraft|anti.?air|airdefen[cs]e|\bspaa(?![a-z])|\baaa?\b/i;

const TYPE_RULES: [RegExp, string[], FigureDomain][] = [
  // Points of reference that are no object (Tacview's bullseye, waypoints): no figure at all.
  [/bullseye|waypoint|navaid/i, [], 'marker'],
  // A map marker a player put down (OCAP's "Marker" rows: Arma 3, Reforger) is drawn as a pin where it stands; the
  // mission's own rows (events about no one, placed at the middle of everything) are no object.
  [/^marker$/i, ['waypoint'], 'marker'],
  [/^mission$/i, [], 'marker'],
  // An unguided rocket ("rocket", War Thunder's "rocket+arh_shell") is a rocket, not an air-to-air missile.
  [/(?<!spaa.?|anti.?air.?|air.?defen[cs]e.?|guided.?)rocket\b(?!.*missile)/i, ['rocket', 'aam'], 'missile'],
  // Not a missile-armed vehicle's class ("spaa_missile", "SAM_launcher" stays a missile only when bare).
  [/(?<!spaa.?|anti.?air.?|air.?defen[cs]e.?)missile|rocket\b|\baam\b|\bsam\b/i, ['aam', 'agm'], 'missile'],
  // Not "bomber": that is an aircraft (rule below).
  [/bomb(?!er)/i, ['bomb'], 'missile'],
  [/torpedo/i, ['aam'], 'missile'],
  // Before the aircraft rule: "AntiAircraft" and "AircraftCarrier" have "Aircraft" in them.
  [ANTI_AIR, ['spaa', 'sam'], 'ground'],
  [/aircraftcarrier|\bcarrier\b/i, ['carrier'], 'sea'],
  [/submarine/i, ['submarine'], 'sea'],
  // A tank destroyer ("tank_destroyer", "TankDestroyer") is no warship: the tank rule below takes it.
  [/warship|(?<!tank.?)destroyer|cruiser|frigate|battleship|\bship\b/i, ['destroyer', 'battleship'], 'sea'],
  [/watercraft|boat/i, ['patrol-boat', 'rhib'], 'sea'],
  // Drones before the helicopters: a quadcopter is no helicopter.
  [/\bdrones?\b|\buav\b|\bucav\b|quadcopter|multicopter|\brpas?\b/i, ['drone-fixed', 'quadcopter'], 'air'],
  // A fixed-wing gunship ("gunship_aircraft", the AC-130) is an aircraft.
  [/attack.?heli|gunship(?!.?(aircraft|plane))|\bah-/i, ['attack-helicopter', 'heli-attack'], 'heli'],
  [/scout.?heli|light.?heli/i, ['scout-helicopter', 'heli-scout'], 'heli'],
  [/rotorcraft|helicopter|\bheli/i, ['transport-helicopter', 'heli-transport'], 'heli'],
  [/airship|zeppelin|dirigible|\bblimp\b/i, ['zeppelin', 'blimp'], 'air'],
  [/attack.?(plane|jet|aircraft)|ground.?attack|close.?air.?support/i, ['attack'], 'air'],
  [/(transport|cargo).?(plane|aircraft)|airlifter/i, ['transport'], 'air'],
  [/bomber/i, ['bomber', 'ww2-bomber'], 'air'],
  // "assault" for an aircraft's role, not an assault gun.
  [/fixedwing|aircraft|fighter|assault(?!.?gun)|airplane|\bplane\b|\bjet\b/i, ['multirole-jet', 'multirole', 'fighter'], 'air'],
  // Rail vehicles, before the tank and truck rules (a "tank wagon", a "flat car"); template names join words with "_".
  [/(?<![a-z])tram(?![a-z])|streetcar|trolley.?car/i, ['tram'], 'ground'],
  [/locomotive|(?<![a-z])loco(?![a-z])|shunter/i, ['diesel-locomotive', 'steam-locomotive'], 'ground'],
  [/passenger.?(car(?![a-z])|coach|wagon)|rail.?coach/i, ['rail-passenger-car'], 'ground'],
  [/tank.?(wagon|car(?![a-z]))|tanker.?wagon/i, ['rail-tank-car'], 'ground'],
  [/flat.?(car(?![a-z])|wagon)/i, ['rail-flat-car'], 'ground'],
  [/open.?wagon|gondola|(?<![a-z])hopper/i, ['rail-open-wagon'], 'ground'],
  // War Thunder replays type the rail wagons a ground map parks on its sidings `unit_loader` (template
  // "unit_loader+rail_wagon") and give them no vehicle name.
  [/(?<![a-z])(rail|wagon)|(?<![a-z])train(?!er|ing)|boxcar|freight|^unit.?loader$/i, ['rail-boxcar', 'ww2-goods-wagon'], 'ground'],
  [/\bhorses?\b|cavalry|mounted/i, ['horse'], 'ground'],
  // Tacview's landing places ("Ground+Static+Aerodrome": FARPs, helipads, rigs) before the static guns: a pad, not a gun.
  [/aerodrome|helipad|(?<![a-z])farp(?![a-z])/i, ['helipad'], 'ground'],
  // A mortar is the mortar figure (Arma 3 types its tubes "Mortar"), not the emplaced gun.
  [/mortar/i, ['mortar'], 'ground'],
  [/static|stationary.?weapon|field.?gun|emplacement|\bturret\b|\bmg\b|machine.?gun|launcher/i, ['emplacement-gun'], 'ground'],
  [/tank.?destroyer|assault.?gun|\btd\b/i, ['light-tank', 'mbt'], 'ground'],
  [/lighttank|light_tank/i, ['light-tank'], 'ground'],
  [/heavytank|mediumtank|\btank\b|\bmbt\b|tracked/i, ['mbt'], 'ground'],
  [/armou?r|\bifv\b|\bapc\b/i, ['ifv', 'apc-wheeled'], 'ground'],
  [/artillery|howitzer|\bmlrs\b/i, ['sp-artillery', 'mlrs'], 'ground'],
  [/truck|wheeled|vehicle|\bcar\b|jeep/i, ['truck', 'jeep'], 'ground'],
  // An ejected pilot under the canopy (Tacview's "Parachutist"), before every other person.
  [/parachut/i, ['parachutist', 'soldier'], 'person'],
  [/human|infantry|soldier|pilot|person|player|\bman\b|on.?foot|dismount/i, ['soldier'], 'person'],
];

/** The domain a type string says a thing is in, or null when no rule knows it. */
export function domainOfType(type: string): FigureDomain | null {
  if (!type) return null;
  for (const [re, , domain] of TYPE_RULES) if (re.test(type)) return domain;
  return null;
}

/** The figure a type string's class has, or null when no rule knows it. */
export function figureForType(type: string): string | null {
  if (!type) return null;
  for (const [re, classes] of TYPE_RULES) {
    if (!re.test(type)) continue;
    if (!classes.length) return null;
    for (const c of classes) {
      const f = figureForClass(c);
      if (f) return f;
    }
  }
  return null;
}

/**
 * Whether a figure of `figure`'s domain can be a thing the type puts in `domain`: aircraft are never trucks. A soldier
 * the name gives fits a ground air-defence type (`antiAir`): DCS types its MANPADS gunners and their spotters
 * "Ground+AntiAircraft", the same as a SAM launcher, yet "Soldier stinger" is a man with the tube on his shoulder.
 */
function fits(figure: string, domain: FigureDomain | null, antiAir = false): boolean {
  if (!domain) return true;
  const d = CATALOG[figure]?.domain;
  if (!d || d === 'marker') return true;
  if (d === domain) return true;
  // An ejection seat is typed as whatever the game makes it (Arma 3: a Car; elsewhere an aircraft's part): its name says what it is.
  if (CATALOG[figure].cls === 'ejection-seat') return true;
  if (antiAir && d === 'person' && domain === 'ground' && CATALOG[figure].cls === 'soldier') return true;
  // Air and helicopter types overlap in data ("Aircraft" for a helicopter, a tiltrotor or drone called a
  // helicopter); ground and person do not. A fixed-wing figure is no helicopter: "Venom" typed as one is not the jet.
  return (d === 'air' && domain === 'heli' && /tilt|vtol|rotor|drone|uav/.test(CATALOG[figure].cls)) || (d === 'heli' && domain === 'air');
}

/**
 * Names first (they are specific), then types; null when nothing is known. A
 * name whose figure is in another domain than the type says is not taken: a
 * "Typhoon" that the data calls a truck is not the Hawker fighter of that name.
 * A name that is only a class word ("Truck", "RHIB": a generic figure of its
 * own name) gives way to a later name with a figure of its own (Arma 3's
 * "Truck" and its real counterpart).
 */
export function figureFor(names: string[], types: string[]): string | null {
  // A name that is no object (an Arma 3 mod's stretcher typed Tank, a rope helper typed Car): no figure, not the type's.
  if (names.some((n) => n && NO_OBJECT_NAMES.has(n.trim().toLowerCase()))) return null;
  // A name that is a figure's own catalogue name (a converter's `figure` column: "deadlock-mirage") is what the data
  // says the row is, wherever it stands: before another name that only sounds like a vehicle ("Mirage", "Abrams")
  // and whatever class a type column worked out from that one.
  for (const n of names) {
    if (n && CATALOG[n] && CATALOG[n].cls !== n && /^[a-z0-9]+(-[a-z0-9]+)+$/.test(n)) return n;
  }
  const domain = types.map(domainOfType).find((d) => d !== null) ?? null;
  const antiAir = domain === 'ground' && types.some((t) => ANTI_AIR.test(t));
  let bare: string | null = null;
  for (const n of names) {
    const f = figureForName(n);
    if (f && fits(f, domain, antiAir)) {
      if (CATALOG[f]?.cls !== f || n.trim().toLowerCase().replace(/[\s_]+/g, '-') !== f) return f;
      bare ??= f;
      continue;
    }
    // A name that is another domain's figure, or a word too plain to alias for every domain, may have an alias in
    // this one ("air:ariete", the fighter of the tank's name; "missile:heat", the BL755's bomblet).
    const d = domain ? ALIASES[`${domain}:${n.toLowerCase()}`] : undefined;
    if (d && CATALOG[d] && fits(d, domain)) return d;
    // A name only one type makes safe (Arma 3's bare 'M6' typed Mortar: "mortar:m6", the 60 mm mortar of that name).
    for (const t of types) {
      const k = t ? ALIASES[`${t.trim().toLowerCase()}:${n.trim().toLowerCase()}`] : undefined;
      if (k && CATALOG[k] && fits(k, domain)) return k;
    }
  }
  // An engine class the type column names exactly ("CNPC_Trooper", "CDOTA_BaseNPC_Tower"): before a bare class word.
  for (const t of types) {
    const c = t ? ALIASES[`class:${t.trim().toLowerCase()}`] : undefined;
    if (c && CATALOG[c]) return c;
  }
  if (bare) return bare;
  // A type that says the row is no object (a bullseye) ends the search: a class word beside it draws nothing either.
  if (domain === 'marker' && types.some((t) => domainOfType(t) === 'marker' && !figureForType(t))) return null;
  for (const t of types) {
    const f = figureForType(t);
    if (f) return f;
  }
  return null;
}

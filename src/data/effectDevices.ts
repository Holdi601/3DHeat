/**
 * How far what goes off reaches, and what it does there: a grenade, a charge, a shell, a bomb. The first that knows:
 * the recording's own radius on the row, the game's files (`catalogDevice`, on this computer), values published for the
 * game or for the real weapon, and at last a size worked out from the calibre. Each says where it is from, and one
 * nobody knows has radius 0: its name can be said and who it caught, but no ring is drawn.
 *
 * Worked out is the blast alone, from the filling's weight W: 2.4 and 4.4 m times its third root, where the pressure is
 * about 100 kPa (thrown down, ears burst) and 35 kPa (knocked over). Fragments fly further, which no calibre says.
 */

import { catalogDevice, type DeviceEffect } from '../figures/unitcatalog';
import { calibreIn } from './blasts';

export const EFFECT_KINDS = ['he', 'flash', 'stinger', 'gas', 'pepper', 'smoke', 'fire', 'breach', 'emp', 'shell', 'bomb', 'rocket', 'depth'] as const;
export type EffectKind = (typeof EFFECT_KINDS)[number];
/** What can be switched off on its own. */
export const EFFECT_GROUPS = ['blast', 'stun', 'gas', 'smoke', 'fire', 'emp'] as const;
export type EffectGroup = (typeof EFFECT_GROUPS)[number];
export const GROUP_OF: Record<EffectKind, EffectGroup> = {
  he: 'blast', breach: 'blast', shell: 'blast', bomb: 'blast', rocket: 'blast', depth: 'blast', flash: 'stun', stinger: 'stun', gas: 'gas', pepper: 'gas', smoke: 'smoke', fire: 'fire', emp: 'emp',
};

const NONE_OFF: ReadonlySet<EffectGroup> = new Set();
let lastOff: { of: readonly string[]; set: ReadonlySet<EffectGroup> } | null = null;
/** The groups switched off, as a set kept while the setting stays (asked every frame). */
export function groupsOff(of: readonly string[] | undefined): ReadonlySet<EffectGroup> {
  if (!of?.length) return NONE_OFF;
  if (lastOff?.of !== of) lastOff = { of, set: new Set(of as EffectGroup[]) };
  return lastOff.set;
}

export const DOES = ['damage', 'blind', 'stun', 'gas', 'burn', 'hide', 'disable', 'kill'] as const;
export type Does = (typeof DOES)[number];
/** What each kind does where nothing says more. */
const USUALLY: Record<EffectKind, Does[]> = {
  he: ['damage'], breach: ['damage'], shell: ['damage'], bomb: ['damage'], rocket: ['damage'], depth: ['damage'], flash: ['blind', 'stun'], stinger: ['stun', 'damage'], gas: ['gas'], pepper: ['gas'], smoke: ['hide'], fire: ['burn', 'damage'], emp: ['disable'],
};

/** Where a radius is from; `real`: of the real weapon, not the game's; `estimate`: worked out from the calibre. */
export type EffectSource = 'recording' | 'game' | 'published' | 'real' | 'estimate' | 'unknown';

export interface EffectDevice {
  kind: EffectKind;
  /** As the game calls it; '': only its kind (and calibre) is known. */
  name: string;
  /** Millimetres; 0: not said. */
  mm: number;
  /** Metres: as far as it does anything (0: not known), and as far as it does all of it (0: not known). */
  radius: number;
  inner: number;
  /** How long it lasts; 0: over at once. */
  seconds: number;
  /** One device goes off so many times. */
  times: number;
  /** The share that is left behind a wall; 0: not known. */
  walls: number;
  does: readonly Does[];
  source: EffectSource;
}

/** What a word in a name says it is. The first that fits. */
const KIND_WORDS: readonly [RegExp, EffectKind][] = [
  [/smoke/i, 'smoke'],
  [/stinger|sting.?ball|concussion|grzmot/i, 'stinger'],
  [/flash|bang|stun|blind|m84\b/i, 'flash'],
  [/pepper/i, 'pepper'],
  [/\bcs.?gas|gas\b|_gas|gas_|tear|smokescreen|toxic/i, 'gas'],
  [/molotov|incendiar|inferno|napalm|thermite|fire/i, 'fire'],
  [/\bemp\b|disrupt/i, 'emp'],
  [/\bc2\b|breach|exothermic/i, 'breach'],
  [/depth.?charge/i, 'depth'],
  [/\b(gbu|fab|ofab|kab|betab|jdam|mk.?8[1234]|an.?m\d+|sc.?\d+|bomb)|_bomb/i, 'bomb'],
  [/missile|rocket|hydra|hvar|zuni|\bs-?(5|8|13|24|25)\b|\brpg|\bm72|\blaw\b/i, 'rocket'],
  [/mortar|artillery|howitzer|shell\b|_shell/i, 'shell'],
  [/grenade|frag|nitro|c4\b|claymore|mine\b|satchel|explosi|vest|\bhe\b|_he_|m67|rgd|\bf-?1\b|\bugl\b|vog|m203|charge/i, 'he'],
];

/** A catalogue's own words for a kind, else what its name says. */
function kindOf(said: string, name: string): EffectKind | null {
  const s = said.toLowerCase();
  if ((EFFECT_KINDS as readonly string[]).includes(s)) return s as EffectKind;
  if (s === 'concussion') return 'stinger';
  if (s === 'grenade' || s === 'mine' || s === 'explosive') return 'he';
  if (s === 'missile') return 'rocket';
  if (s === 'frag') return 'he';
  for (const [re, k] of KIND_WORDS) if (re.test(name)) return k;
  return s === 'damage' ? 'he' : null;
}

export function kindOfName(name: string): EffectKind | null {
  return kindOf('', name);
}

/**
 * Published for the game (metres), by the name its recordings give. Counter-Strike's lengths are in units of an inch:
 * a high explosive grenade's damage is over at 350 (csdb.gg), a molotov's flames reach 150 (`inferno_max_range`) and
 * burn 7 s, a smoke stands 144 wide for 18 s (Counter-Strike wiki; it fills the room it is in, so the ring is about).
 */
const PUBLISHED: Record<string, Record<string, Partial<EffectDevice> & { kind: EffectKind }>> = {
  cs2: {
    'high explosive grenade': { kind: 'he', radius: 8.9 },
    molotov: { kind: 'fire', radius: 3.8, seconds: 7 },
    'incendiary grenade': { kind: 'fire', radius: 3.8, seconds: 7 },
    'smoke grenade': { kind: 'smoke', radius: 3.7, seconds: 18 },
    flashbang: { kind: 'flash' },
  },
};

/** Of the real weapon: the M67's killing and wounding distances (US Army FM 3-23.30). */
const REAL: readonly [RegExp, Partial<EffectDevice> & { kind: EffectKind }][] = [[/\bm67\b|_m67/i, { kind: 'he', inner: 5, radius: 15 }]];

/** Kilograms of explosive in the usual bombs and aircraft rockets. The first that fits. */
const FILLINGS: readonly [RegExp, number][] = [
  [/mk.?-?81\b/i, 45], [/mk.?-?82|gbu-?_?(12|38|54|49)\b/i, 87], [/mk.?-?83|gbu-?_?(16|32)\b/i, 202], [/mk.?-?84|gbu-?_?(10|24|31)\b/i, 429], [/gbu-?_?39/i, 16], [/m-?117\b/i, 183],
  [/an.?-?m57/i, 58], [/an.?-?m64/i, 121], [/an.?-?m65/i, 240], [/an.?-?m66/i, 482],
  [/fab.?-?100\b/i, 39], [/fab.?-?250/i, 99], [/fab.?-?500/i, 213], [/fab.?-?1500/i, 675], [/\bsc.?-?50\b/i, 25], [/\bsc.?-?500/i, 220],
  [/hvar/i, 3.4], [/hydra|m151\b/i, 1], [/\bs-?24/i, 23.5], [/zuni/i, 4.3],
];
/**
 * Kilograms of whole warhead in guided missiles, as commonly published, by a game's names of them (DCS writes P_73 for
 * the R-73, SA5B55 for the S-300PS's). Of a warhead about two fifths are explosive, the rest its case and fragments.
 */
const WARHEADS: readonly [RegExp, number][] = [
  [/aim.?-?9(?!\d)/i, 9.4], [/aim.?-?120/i, 20], [/aim.?-?7(?!\d)|sea.?sparrow/i, 40], [/aim.?-?54/i, 61],
  [/\b[rp].?-?60/i, 3], [/\b[rp].?-?73/i, 7.4], [/\b[rp].?-?27/i, 39], [/\b[rp].?-?77/i, 22.5],
  [/agm.?-?65/i, 57], [/agm.?-?84/i, 221], [/agm.?-?88/i, 66], [/agm.?-?114/i, 9], [/\b[xk]h?.?-?25/i, 90], [/\b[xk]h?.?-?29/i, 317], [/\b[xk]h?.?-?58/i, 150], [/\b[xk]h?.?-?31/i, 87],
  [/5[bv]55/i, 133], [/5[bv]27/i, 70], [/9m38/i, 70], [/3m9/i, 59], [/9m33[018]/i, 15], [/9m311/i, 9], [/57e6/i, 20], [/mim.?-?104/i, 90], [/sm.?-?2(?!\d)/i, 62],
];
const WARHEAD_SHARE = 0.4;
/** A shell's filling, kg a cubic millimetre: measured on 122 to 155 mm; a ship's big shell has less. */
const FILL_SHELL = 1.6e-6;
const FILL_BIG = 1.1e-6;
const BIG_MM = 180;
/** A bomb's by its diameter (a 273 mm Mk 82 holds 87 kg). */
const FILL_BOMB = 4.3e-6;
const HEAT_SHARE = 0.5;
/** Smaller than this it is a burst on the skin of what it hit, no area. */
const LEAST_MM = 30;
/** A bomb thinner than this is a bomblet of many: what one does is not said. */
const LEAST_BOMB_MM = 100;
const LEAST_M = 1.2;
const INNER_K = 2.4;
const OUTER_K = 4.4;
/** Ammunition whose filling, if any, goes off inside what it went through. */
const SOLID = /^(ap|sap|apcr|apds|apfsds|aphe|apbc|apcbc|apc|semi.?ap|bomb.?ap|bomb.?sap|armou?r)/i;
/** ... and that whose filling is what it is for (War Thunder's bare "explosive" is any shell that burst, a solid one with a pinch too). */
const FILLED = /^(he|heat|hesh|frag|artillery|high.?explosive|hollow|shaped)/i;
const HOLLOW = /^(heat|hollow|shaped|hesh)/i;

/** The blast of so many kg, metres. */
export function blastOf(kg: number): { inner: number; radius: number } {
  const c = Math.cbrt(Math.max(0, kg));
  return { inner: INNER_K * c, radius: OUTER_K * c };
}

const DEVICE: EffectDevice = { kind: 'he', name: '', mm: 0, radius: 0, inner: 0, seconds: 0, times: 1, walls: 0, does: [], source: 'unknown' };
const made = (p: Partial<EffectDevice> & { kind: EffectKind }): EffectDevice => {
  const e = { ...DEVICE, ...p };
  // The inner one is the outer one where it does all of it as far as it does anything.
  if (e.inner >= e.radius) e.inner = 0;
  return e.does.length ? e : { ...e, does: USUALLY[e.kind] };
};

const DOES_WORD: Record<string, Does> = { damage: 'damage', blind: 'blind', flash: 'blind', stun: 'stun', concussion: 'stun', gas: 'gas', burn: 'burn', fire: 'burn', smoke: 'hide', emp: 'disable' };
function ofFile(name: string, e: DeviceEffect): EffectDevice | null {
  const kind = kindOf(e.kind, name);
  if (!kind) return null;
  const does = e.what.flatMap((w) => DOES_WORD[w] ?? []);
  return made({ kind, name, radius: e.radius ?? 0, inner: e.inner ?? 0, seconds: (e.seconds ?? 0) >= LASTS_S && kind !== 'flash' ? e.seconds! : 0, times: Math.max(1, e.times ?? 1), walls: e.walls ?? 0, does, source: e.radius ? 'game' : 'unknown' });
}
/** A burst of bursts shorter than this is over at once. */
const LASTS_S = 3;

/** A word that says the kind and no name. */
const ONLY_KIND = /^(bomb|rocket|shell|depth charge|he|smoke|flash|molotov|incendiary)$/i;

/** An id of the game's as words: "Grenade_CSGas_V2" is "CSGas", "BP_Hydra_Small_Left" "Hydra Small"; "P_73" stays a whole name. */
function readable(id: string): string {
  if (!id.includes('_')) return id.trim();
  const own = id.replace(/^BP_/i, '').replace(/(_(single|dual|left|right))+$/i, '');
  return own.replace(/^(Grenade|Projectile|LauncherProjectile|Ammo|Warhead|weapon|Device)_/i, '').replace(/_V\d+.*$|_C$|(?<=_.*)_\d+$/i, '').replace(/_/g, ' ').trim();
}

/**
 * What went off, by everything a row says of it. `words`: names, the best first (weapon, gadget, object, prefab);
 * `ammo`: the kind of its ammunition; `label`: the row's event. Null: a row that is no area's (a solid shot).
 */
export function effectDevice(game: string, words: readonly string[], ammo = '', calibre = 0, label = ''): EffectDevice | null {
  const said = words.map((w) => w.trim()).filter(Boolean);
  for (const w of said) {
    const hit = catalogDevice(game, w);
    const e = hit && ofFile(hit.name, hit.effect);
    // A named one the files have no reach of: the values published for it, if any.
    if (e && e.radius > 0) return e;
  }
  for (const w of said) {
    const p = PUBLISHED[game]?.[w.toLowerCase()];
    if (p) return made({ source: p.radius ? 'published' : 'unknown', ...p, name: w });
  }
  // A torpedo opens the hull it runs into; no reach of one is known.
  if (SOLID.test(ammo) || [...said, ammo].some((w) => /torpedo/i.test(w))) return null;
  const name = said.length && !ONLY_KIND.test(said[0]) ? (catalogDevice(game, said[0])?.name ?? readable(said[0])) : '';
  // ("105mm_m67" is a howitzer's shell.)
  for (const [re, p] of REAL) if (said.some((w) => re.test(w) && !calibreIn(w.replace(/_/g, ' ')))) return made({ ...p, name, source: 'real' });
  const all = [...said, ammo, label].join(' ');
  let kind = said.reduce<EffectKind | null>((k, w) => k ?? kindOfName(w), null);
  const mm = calibre > 0 ? calibre : said.reduce((n, w) => n || calibreIn(w.replace(/_/g, ' ')) || 0, 0);
  // A calibre with nothing thrown or dropped named: a gun's shell, whose filling is known where its kind is said.
  kind ??= mm > 0 ? (FILLED.test(ammo) || /flak/i.test(label) ? 'shell' : null) : (kindOfName(ammo) ?? kindOfName(label));
  // A gun's shell may say "HE" in its name.
  if (kind === 'he' && calibre > 0) kind = 'shell';
  if (!kind) return null;
  const harms = kind === 'he' || kind === 'shell' || kind === 'bomb' || kind === 'rocket';
  if (harms) {
    const warhead = kind === 'rocket' ? WARHEADS.find(([re]) => re.test(all)) : undefined;
    const known = FILLINGS.find(([re]) => re.test(all)) ?? (warhead && ([warhead[0], warhead[1] * WARHEAD_SHARE] as const));
    const kg = known ? known[1] : mm >= (kind === 'bomb' ? LEAST_BOMB_MM : LEAST_MM) ? mm ** 3 * (kind === 'bomb' ? FILL_BOMB : mm >= BIG_MM ? FILL_BIG : FILL_SHELL) * (HOLLOW.test(ammo) ? HEAT_SHARE : 1) : 0;
    const b = blastOf(kg);
    if (b.radius >= LEAST_M) return made({ kind, name: known ? name : kind === 'he' && said.length ? name : '', mm: known ? 0 : mm, ...b, source: 'estimate' });
  }
  return made({ kind, name, mm });
}

/** The same as what the recording says it did (Rainbow Six: `frag`, `stun`, `fire`): a reach the files give for something else it does is not this one's. */
export function asKind(e: EffectDevice, word: string): EffectDevice {
  const kind = kindOf(word, word);
  if (!kind || kind === e.kind) return e;
  return GROUP_OF[kind] === GROUP_OF[e.kind] ? { ...e, kind } : made({ kind, name: e.name });
}

/** The same with the radius the recording itself says, metres. */
export function saidRadius(e: EffectDevice, radius: number, seconds = 0): EffectDevice {
  return radius > 0 ? { ...e, radius, inner: e.source === 'recording' && e.inner < radius ? e.inner : 0, seconds: seconds > 0 ? seconds : e.seconds, source: 'recording' } : e;
}

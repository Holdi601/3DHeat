/**
 * How big a burst is drawn, how long and how it looks, from what its row says: its calibre, the weapon's or shell's
 * own words, the gadget's effect, or - War Thunder tables written before the converter named them - the game's
 * effect number. Every engine draws the same (`render/weapons.ts`, `render/gpuTracks/events.ts`).
 *
 * War Thunder's `explosion` rows (message 0xD08E) are one a shell that bursts, and more than half of them are the
 * 12.7 to 40 mm rounds of aircraft and flak guns. All drawn as one 3 m fireball, a match looked under fire from its
 * first second to its last (2026-12-21). The numbers' meaning is measured, not guessed: 43 matches, each burst's
 * direction followed back to the player who stood on that line and the gun he had.
 *
 * Sizes: a shell's burst goes with the third root of its explosive, and a shell's filling with the cube of its
 * calibre, so with the calibre: 2.2 m of radius for 100 mm (20 mm: 0.4 m, 122 mm: 2.7 m, 406 mm: 8.9 m).
 */

import type { Dataset } from '../state/types';
import { cell } from './packed';

/**
 * fire: a fireball, with dust from 1 m of radius on. spark: a short bright flash. smoke, gas: a cloud. water: a
 * column of water. stun, emp: a white, a blue flash.
 */
export type BlastLook = 'fire' | 'spark' | 'smoke' | 'gas' | 'water' | 'stun' | 'emp';
export const BLAST_LOOKS: readonly BlastLook[] = ['fire', 'spark', 'smoke', 'gas', 'water', 'stun', 'emp'];

export interface Blast {
  /** Radius at its largest, metres. */
  r: number;
  seconds: number;
  look: BlastLook;
}

/** Metres of radius a millimetre of calibre (high explosive). */
const PER_MM = 0.022;
/** The same share for a shaped charge, whose filling is smaller, and for a solid shot, which only strikes sparks. */
const HEAT_SHARE = 0.7;
const SOLID_SHARE = 0.35;
/** Below this calibre a burst is a spark. */
const SPARK_BELOW_MM = 45;
/** What a burst nothing is known of is drawn as, metres. */
const UNKNOWN_R = 2;

export function blastRadius(calibre: number): number {
  return PER_MM * calibre;
}

/** How long a burst of `r` metres is seen. */
export function blastSeconds(r: number): number {
  return Math.min(2.5, Math.max(0.25, 0.3 * r));
}

/** The least and the most of `blastPixels`, and pixels a metre between them (the shaders read them too). */
export const BLAST_PX = [1.2, 6, 1.5] as const;

/**
 * The fewest pixels of radius a burst of `r` metres is drawn with, however far off: a 122 mm shell can still be made
 * out across the map, a 20 mm round is a point. It was 10 for all: a ball of 20 pixels for each round of a machine gun.
 */
export function blastPixels(r: number): number {
  return Math.min(BLAST_PX[1], Math.max(BLAST_PX[0], BLAST_PX[2] * r));
}

const fire = (r: number): Blast => ({ r, seconds: blastSeconds(r), look: 'fire' });
const spark = (r: number): Blast => ({ r, seconds: 0.25, look: 'spark' });
const ofCalibre = (mm: number): Blast => (mm < SPARK_BELOW_MM ? spark(blastRadius(mm)) : fire(blastRadius(mm)));

/** War Thunder's burst kinds, as the converter names them (column `effect`, heat3d-warthunder 0.10). */
const EFFECT: Record<string, (mm: number) => Blast> = {
  autocannon: (mm) => spark(blastRadius(mm || 20)),
  shell: (mm) => ofCalibre(mm || 80),
  heat: (mm) => fire(HEAT_SHARE * blastRadius(mm || 90)),
  artillery: (mm) => fire(blastRadius(mm || 122)),
  // The battery's four ranging rounds, five seconds apart: smoke shells.
  artillery_ranging: () => ({ r: 3, seconds: 4, look: 'smoke' }),
};

/** A burst falling steeper than this is artillery's (its shells come down at about -0.85). */
const STEEP = -0.55;

/**
 * War Thunder's effect numbers, measured (see above): they move by one now and then with the game's version, so the
 * ranges are what was seen from November to December 2026. Null: a number not known.
 */
export function warThunderEffect(id: number, dirY: number): string | null {
  const steep = dirY < STEEP;
  if (id >= 550 && id <= 552) return 'autocannon';
  if (id >= 395 && id <= 397) return steep || !Number.isFinite(dirY) ? 'artillery' : 'autocannon';
  if (id === 8) return steep || !Number.isFinite(dirY) ? 'artillery_ranging' : 'autocannon';
  if (id === 9) return 'shell';
  if (id >= 813 && id <= 816) return 'heat';
  return null;
}

/** The effect number a War Thunder table's `type` holds: four bytes in hex, the lowest first ("27020000" is 551). */
export function effectNumber(type: string): number {
  const m = /^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(type.trim());
  return m ? parseInt(m[4] + m[3] + m[2] + m[1], 16) : NaN;
}

/** A calibre the words name, mm: "30mm", "37 mm", "50.cal"; NaN: none. */
export function calibreIn(words: string): number {
  const mm = /(?:^|[^\d.])(\d{1,3}(?:\.\d+)?)[\s_-]?mm\b/i.exec(words);
  if (mm) return Number(mm[1]);
  return /\.50\b|50[ _-]?cal/i.test(words) ? 12.7 : /\.30\b|30[ _-]?cal/i.test(words) ? 7.62 : NaN;
}

/** By the weapon's words where no calibre says: what each kind bursts like, metres. The first that fits. */
const WORDS: readonly [RegExp, Blast][] = [
  [/smoke/i, { r: 3, seconds: 4, look: 'smoke' }],
  // What a police shooter throws and sticks to doors: how far each reaches is the effect ring's to say (`effectZones.ts`).
  [/9-?_?bang|flash|stinger/i, { r: 1.2, seconds: 0.5, look: 'stun' }],
  [/pepper/i, { r: 0.35, seconds: 0.8, look: 'gas' }],
  [/cs_?-?gas|_gas/i, { r: 1.5, seconds: 2.5, look: 'gas' }],
  [/(^|_|\b)c2(_|\b)|breach/i, fire(1.4)],
  [/\b(c4|satchel|demolition|ied|mine|bomb)\b|_bomb|bomb_|^bomb/i, fire(9)],
  [/torpedo/i, fire(10)],
  [/atgm|missile|\btow\b|kornet|hellfire|javelin/i, fire(3.5)],
  [/mortar|artillery|howitzer/i, fire(2.7)],
  [/rocket|\brpg|\blaw\b|panzerfaust|bazooka/i, fire(2.5)],
  [/grenade|frag|\bhe\b|launcher|m203|gp-?25|ugl/i, fire(1.6)],
  [/machine.?gun|rifle|pistol|smg|bullet/i, spark(0.15)],
];

/** What a gadget's effect looks like (Rainbow Six `effect_start`): marks that it went off, no blast radius of the game's. */
const GADGET: Record<string, Blast> = {
  frag: { r: 2, seconds: 0.8, look: 'fire' },
  breach: { r: 1.4, seconds: 0.8, look: 'fire' },
  fire: { r: 1.4, seconds: 2, look: 'fire' },
  stun: { r: 1.6, seconds: 0.5, look: 'stun' },
  emp: { r: 1.6, seconds: 0.8, look: 'emp' },
  // The recording does not say when a cloud is gone: a puff where it started, not a cloud that lasts.
  smoke: { r: 1.5, seconds: 2.5, look: 'smoke' },
  gas: { r: 1.5, seconds: 2.5, look: 'gas' },
};

/** World of Warships' hit types that struck no ship: in the water, and where a torpedo's run ended. */
const WATER_HIT = new Set([32, 34, 64]);
const RUN_OUT = 0;
/** ... and that did not burst: a ricochet, one that went through. */
const SOLID_HIT = new Set([97, 100]);

const text = (d: Dataset, re: RegExp): ((r: number) => string) | null => {
  const a = d.attrs.find((c) => c.kind === 'category' && c.categories && re.test(c.name.trim()));
  return a ? (r) => a.categories![cell(a, r)] ?? '' : null;
};
const number = (d: Dataset, re: RegExp): ((r: number) => number) | null => {
  const a = d.attrs.find((c) => re.test(c.name.trim()));
  if (!a) return null;
  if (a.kind !== 'category') return (r) => cell(a, r);
  const v = (a.categories ?? []).map((c) => (c.trim() ? Number(c) : NaN));
  return (r) => v[cell(a, r)] ?? NaN;
};

/**
 * Reads a burst row: its size, its time and its look; null where nothing burst (a torpedo at the end of its run).
 * `person`: whether the row's own unit is a person on foot (a rifle's impact, not a tank's).
 */
export function blastReader(d: Dataset): (row: number, label: string, person?: boolean) => Blast | null {
  const radius = number(d, /^(blast|explosion|burst).?radius$/i);
  const effect = text(d, /^effect$/i);
  const type = text(d, /^type$/i);
  const calibre = number(d, /^calib(re|er)$/i);
  const words = [text(d, /^ammo.?type$/i), text(d, /^(weapon|ammo|ammunition|item)$/i), text(d, /^ammo.?name$/i)];
  // What went off, where a burst row names the thing itself (Ready or Not's `detonation`).
  const object = text(d, /^object$/i);
  const reason = number(d, /^reason$/i);
  const detail = text(d, /^detail$/i);
  // A category's words are read once each: a match has thousands of rows of a few.
  const effects = new Map<string, Blast | null>();
  // Where a bomb is planted, `explode` is that bomb going off (Counter-Strike).
  const planted = !!d.attrs.find((a) => a.kind === 'category' && /^events?$/i.test(a.name.trim()))?.categories?.some((c) => /^plant(ed)?$/i.test(c.trim()));
  const gadget = (json: string): Blast | null => {
    let b = effects.get(json);
    if (b === undefined) {
      try {
        const j = JSON.parse(json) as { effect?: string; radius?: number };
        const g = GADGET[(j.effect ?? '').toLowerCase()];
        b = g ? { ...g, r: Math.max(g.r, Number(j.radius) || 0) } : null;
      } catch {
        b = null;
      }
      effects.set(json, b);
    }
    return b;
  };
  return (row, label, person = false) => {
    if (/^effect_start$/i.test(label)) return detail ? gadget(detail(row)) : null;
    if (/^splash$/i.test(label)) return { r: 2, seconds: 1.5, look: 'water' };
    if (planted && /^explode(d)?$/i.test(label)) return fire(9);
    const said = radius ? radius(row) : NaN;
    if (said > 0) return fire(said);
    const mm = calibre ? calibre(row) : NaN;
    if (/^flak$/i.test(label)) return fire(blastRadius(mm > 0 ? mm : 88));
    const named = effect ? effect(row) : '';
    if (Object.hasOwn(EFFECT, named)) return EFFECT[named](mm > 0 ? mm : 0);
    const hex = type ? effectNumber(type(row)) : NaN;
    if (Number.isFinite(hex)) {
      const k = warThunderEffect(hex, d.pitch ? Math.sin(d.pitch[row]) : NaN);
      return k ? EFFECT[k](mm > 0 ? mm : 0) : fire(UNKNOWN_R);
    }
    const w = [...words, /^detonat/i.test(label) ? object : null].map((f) => (f ? f(row) : '')).filter(Boolean);
    if (mm > 0) {
      const hit = reason ? reason(row) : NaN;
      if (w.some((x) => /torpedo/i.test(x)) && hit === RUN_OUT) return null;
      const r = blastRadius(mm);
      if (WATER_HIT.has(hit)) return { r, seconds: Math.min(3, 1 + 0.2 * r), look: 'water' };
      if (SOLID_HIT.has(hit)) return spark(SOLID_SHARE * r);
      return w[0] && /^(AP|APHE|APCR|APDS|APFSDS|armou?r.?pierc)/i.test(w[0]) ? fire(HEAT_SHARE * r) : ofCalibre(mm);
    }
    for (const x of w) {
      const c = calibreIn(x);
      if (c > 0) return ofCalibre(c);
      for (const [re, b] of WORDS) if (re.test(x)) return b;
    }
    return /^impacts?$/i.test(label) && person ? spark(0.15) : fire(UNKNOWN_R);
  };
}

/**
 * What the servers hand out of a pack's `model-pack.json` and a game's `catalog.json` (vite.config.ts), kept here
 * so the pack coverage report (`packCoverage.test.ts`) resolves units exactly as the page does. No Node imports:
 * the tag, which needs a hash, is the caller's.
 */

import { packVariants, type ModelPackUnit } from './modelpack';
import type { CatalogDevice, CatalogInfluence, CatalogUnit, DeviceEffect } from './unitcatalog';
import { clipIndex, handSocket } from './clips.ts';

/** A unit's entry in a pack's `model-pack.json`, as far as the index reads it. */
export interface PackFileEntry {
  file?: string;
  domain?: string;
  type?: string;
  kind?: string;
  name?: string;
  names?: unknown;
  aliases?: unknown;
  variants?: unknown;
  /** A person's joints (`personRig.ts`). */
  rig?: unknown;
  /** The pack's unit drawn in its place while it is on the move. */
  movingAs?: unknown;
  /** Its movements, in a file of their own (`clips.ts`). */
  clips?: unknown;
  /** An item's places for the hands and its own parts; the index carries the right hand's (`handSocket`). */
  sockets?: unknown;
  key?: string;
  gameBuild?: string;
  source?: string;
}

/** The pack's game as the index names it: lower case, letters, digits, `_` and `-`. */
export function packGameName(game: unknown): string {
  return String(game ?? 'game').toLowerCase().replace(/[^a-z0-9_-]/g, '');
}

/** Whether a unit's entry names a file the server may hand out (none outside the pack's folder). */
export function packEntryServable(e: PackFileEntry | null | undefined): e is PackFileEntry & { file: string } {
  return !!e && typeof e.file === 'string' && !/[\\/]|\.\./.test(e.file);
}

/** A unit's index entry, without its tag. */
export function packIndexUnit(e: PackFileEntry): Omit<ModelPackUnit, 'tag'> {
  const strings = (x: unknown) => (Array.isArray(x) ? x.filter((a): a is string => typeof a === 'string') : []);
  const aliases = strings(e.aliases);
  const names = strings(e.names);
  const variants = packVariants(e.variants);
  const rig = indexRig(e.rig);
  const clips = clipIndex(e.clips);
  const handR = handSocket(e.sockets);
  return {
    ...(e.domain ? { domain: e.domain } : {}),
    ...(e.type ? { type: e.type } : {}),
    ...(typeof e.kind === 'string' && e.kind ? { kind: e.kind } : {}),
    ...(e.name ? { name: e.name } : {}),
    ...(names.length ? { names } : {}),
    ...(aliases.length ? { aliases } : {}),
    ...(variants.length ? { variants } : {}),
    ...(e.domain === 'person' && rig ? { rig } : {}),
    ...(e.domain === 'person' && typeof e.movingAs === 'string' && e.movingAs ? { movingAs: e.movingAs } : {}),
    ...(clips ? { clips } : {}),
    ...(handR ? { sockets: { handR } } : {}),
  };
}

/**
 * A person's rig (`personRig.ts`) as the index carries it: format 1, its points to the millimetre, armed, pose;
 * undefined for none or one without points.
 */
export function indexRig(x: unknown): { format: 1; points: Record<string, number[]>; armed?: boolean; pose?: string } | undefined {
  if (!x || typeof x !== 'object') return undefined;
  const r = x as { format?: unknown; points?: unknown; armed?: unknown; pose?: unknown };
  if (r.format !== 1 || !r.points || typeof r.points !== 'object') return undefined;
  const points: Record<string, number[]> = {};
  for (const [k, v] of Object.entries(r.points as Record<string, unknown>))
    if (Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n))) points[k] = v.map((n) => Math.round(n * 1000) / 1000);
  if (!Object.keys(points).length) return undefined;
  return { format: 1, points, ...(r.armed === true ? { armed: true } : {}), ...(typeof r.pose === 'string' ? { pose: r.pose.slice(0, 64) } : {}) };
}

/** Catalogue kinds that are no units (Arma 3's ammunition and gear): left out of the unit catalogue. */
export const FACT_KINDS = new Set(['ammo', 'magazine', 'vest', 'helmet', 'uniform', 'man']);

const KEEP = ['id', 'name', 'kind', 'class', 'nation', 'key', 'domain', 'unit', 'folder'] as const;

/** An ability's numbers the replay's ability layer draws from (`match/abilityShown.ts`); one number or one a level. */
export const ABILITY_NUMBERS = ['radius', 'duration', 'channelTime', 'castPoint', 'castRange', 'speed', 'delay'] as const;
const SHAPES = ['circle', 'line', 'cone', 'ring', 'wall'];
const AREA_AT = ['point', 'self', 'target'];
const AREA_NUMBERS = ['radius', 'inner', 'width', 'widthEnd', 'length', 'angle'];

function abilityNumbers(x: unknown): Record<string, number | number[]> | null {
  if (!x || typeof x !== 'object') return null;
  const kept = leveled(x as Record<string, unknown>, ABILITY_NUMBERS);
  return Object.keys(kept).length ? kept : null;
}

/** Those of `keys` that are a number, or a list of one a level. */
function leveled(x: Record<string, unknown>, keys: readonly string[]): Record<string, number | number[]> {
  const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  return Object.fromEntries(keys.filter((k) => finite(x[k]) || (Array.isArray(x[k]) && x[k].length > 0 && x[k].every(finite))).map((k) => [k, x[k] as number | number[]]));
}

/** The ground an ability covers (`match/abilityArea.ts`): its shape, where it lies, its lengths, how it grows. */
function abilityArea(x: unknown): Record<string, unknown> | null {
  if (!x || typeof x !== 'object') return null;
  const a = x as Record<string, unknown>;
  if (!SHAPES.includes(String(a.shape)) || !AREA_AT.includes(String(a.at))) return null;
  const lengths = leveled(a, AREA_NUMBERS);
  if (!Object.keys(lengths).length) return null;
  const grows = a.grows && typeof a.grows === 'object' ? leveled(a.grows as Record<string, unknown>, ['to', 'seconds', 'by', 'every']) : {};
  return { shape: a.shape, at: a.at, ...lengths, ...(Object.keys(grows).length ? { grows } : {}), ...(typeof a.what === 'string' && a.what ? { what: a.what } : {}) };
}

/** What a `catalog.json`'s effects change (`influences`), those that read; null: none. */
export function catalogInfluences(x: unknown): Record<string, CatalogInfluence> | null {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
  const out: Record<string, CatalogInfluence> = {};
  for (const [id, raw] of Object.entries(x as Record<string, unknown>)) {
    const e = raw as Record<string, unknown> | null;
    if (!e || typeof e !== 'object' || !Array.isArray(e.changes)) continue;
    const changes = (e.changes as (Record<string, unknown> | null)[]).flatMap((c) => {
      if (!c || typeof c.what !== 'string' || !c.what || ![-1, 0, 1].includes(c.effect as number)) return [];
      return [{ what: c.what, effect: c.effect, ...(c.on === 'incoming' ? { on: c.on } : {}), ...leveled(c, ['factor', 'add']), ...(typeof c.unit === 'string' && c.unit ? { unit: c.unit } : {}) }];
    });
    if (!changes.length) continue;
    out[id] = { name: typeof e.name === 'string' ? e.name : '', ...(typeof e.of === 'string' && e.of ? { of: e.of } : {}), changes: changes as CatalogInfluence['changes'], ...(e.only === true ? { only: true } : {}) };
  }
  return Object.keys(out).length ? out : null;
}

/** Lengths and times of a device's `effect`: metres, seconds, times. */
const EFFECT_NUMBERS = ['radius', 'inner', 'times', 'every', 'seconds', 'walls'] as const;
/** An Arma 3 blast is full as far as its ammunition's range says and gone at four times that (the engine's rule). */
const ARMA_FALLOFF = 4;

/**
 * What goes off with a reach (`data/effectDevices.ts`), from a `catalog.json`'s whole list: items with an `effect` in
 * metres, Arma 3's ammunition by its indirect hit, and the magazines by the ammunition they hold.
 */
export function catalogDevices(items: readonly (Record<string, unknown> | null | undefined)[]): CatalogDevice[] | null {
  const out: CatalogDevice[] = [];
  const byAmmo = new Map<string, DeviceEffect>();
  const above = (v: unknown, least = 0): v is number => typeof v === 'number' && Number.isFinite(v) && v > least;
  for (const it of items) {
    if (!it || typeof it.id !== 'string' || typeof it.name !== 'string') continue;
    const e = it.effect && typeof it.effect === 'object' ? (it.effect as Record<string, unknown>) : null;
    if (e && typeof e.kind === 'string' && e.kind) {
      const numbers = Object.fromEntries(EFFECT_NUMBERS.filter((k) => above(e[k])).map((k) => [k, e[k]]));
      const what = Array.isArray(e.what) ? e.what.filter((w): w is string => typeof w === 'string') : [];
      out.push({ id: it.id, name: it.name, effect: { kind: e.kind, what, ...numbers } });
    } else if (it.kind === 'ammo' && above(it.indirectHit) && above(it.indirectHitRange, 0.49)) {
      const effect: DeviceEffect = { kind: String(it.class ?? 'shell'), what: ['damage'], radius: ARMA_FALLOFF * it.indirectHitRange, inner: it.indirectHitRange };
      byAmmo.set(it.id, effect);
      out.push({ id: it.id, name: it.name, effect });
    }
  }
  for (const it of items) {
    if (it?.kind !== 'magazine' || typeof it.id !== 'string' || typeof it.name !== 'string' || typeof it.ammo !== 'string') continue;
    const effect = byAmmo.get(it.ammo);
    if (effect) out.push({ id: it.id, name: it.name, effect });
  }
  return out.length ? out : null;
}

/** A `catalog.json` item as the unit catalogue index lists it; null for one that is no unit. */
export function catalogIndexItem(it: Record<string, unknown> | null | undefined): CatalogUnit | null {
  if (!it || typeof it.id !== 'string' || typeof it.name !== 'string' || FACT_KINDS.has(String(it.kind ?? ''))) return null;
  const out: Record<string, unknown> = Object.fromEntries(KEEP.filter((k) => typeof it[k] === 'string' && it[k] !== '').map((k) => [k, it[k]]));
  // Further names of the vehicle (a short form, another designation), for matching across games.
  const names = [...(Array.isArray(it.names) ? it.names : []), it.short].filter((n): n is string => typeof n === 'string' && n !== '' && n !== it.name);
  if (names.length) out.names = [...new Set(names)];
  // Its type, rank and battle rating by difficulty (War Thunder), for the unit card.
  if (typeof it.type === 'string' && it.type) out.type = it.type;
  if (typeof it.rank === 'number' && Number.isFinite(it.rank)) out.rank = it.rank;
  if (it.br && typeof it.br === 'object') {
    const br = Object.fromEntries(Object.entries(it.br as Record<string, unknown>).filter(([, v]) => typeof v === 'number' && Number.isFinite(v)));
    if (Object.keys(br).length) out.br = br;
  }
  if (it.kind === 'ability' || it.kind === 'item') {
    const numbers = abilityNumbers(it.numbers);
    if (numbers) out.numbers = numbers;
    const area = abilityArea(it.area);
    if (area) out.area = area;
    // Whose it is: its id begins with the hero's name.
    if (typeof it.owner === 'string' && it.owner) out.owner = it.owner;
    // Cast at nothing: its area lies round the hero.
    if (Array.isArray(it.behaviour) && it.behaviour.includes('no_target')) out.noTarget = true;
  }
  return out as unknown as CatalogUnit;
}

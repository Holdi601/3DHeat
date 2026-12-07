/**
 * Which of a model's looks (camouflages, skins: `KHR_materials_variants`,
 * `skinLayout.ts` `SkinLook`) a unit is drawn in, as the game would pick it:
 * the unit's team or faction in the recording first, then the level's climate
 * (a winter map: the winter camouflage), then the unit's nation, else the
 * model's default. `setLookMode('default')` draws every model in its default.
 *
 * Only the looks picked are ever made into atlases (`render/figureSkins.ts`
 * builds an atlas when a frame draws with it).
 */

import type { SkinLook, SkinRef } from './skinLayout';

export type LookMode = 'auto' | 'default';
let mode: LookMode = 'auto';
/** Every model in its default look (`default`), or each in the one its game would pick (`auto`). */
export function setLookMode(m: LookMode): void {
  mode = m;
}
export function lookMode(): LookMode {
  return mode;
}

/**
 * What a unit's look is picked by: its team or faction values (any column), its nation, the level's climate (one, or
 * the game's own list for the level, first fitting first; `default` in it: the model's default look fits there).
 */
export interface LookContext {
  teams?: readonly string[];
  nation?: string;
  env?: string | readonly string[];
}

const norm = (s: string | undefined) => (s ?? '').trim().toLowerCase();

/** What picks a look: its team or faction, nation, climate (the default look's too, `SkinRef.lookDefault`). */
export type LookKeys = Pick<SkinLook, 'team' | 'faction' | 'nation' | 'env'>;

/**
 * The look to draw (0 the default, i the model's `looks[i - 1]`): by team or faction, then climate, then nation; at
 * each step the default wins where it matches too. With a list of climates (War Thunder's per level, `levelClimates`)
 * the first one a look has wins, as the game picks the camouflage sharing a climate with the map; `default` in the
 * list stops at the default look.
 */
export function pickLook(looks: readonly LookKeys[] | undefined, ctx: LookContext, own?: LookKeys): number {
  if (!looks?.length || mode === 'default') return 0;
  const step = (match: (l: LookKeys) => boolean): number | null => {
    if (own && match(own)) return 0;
    const i = looks.findIndex(match);
    return i >= 0 ? i + 1 : null;
  };
  const teams = (ctx.teams ?? []).map(norm).filter(Boolean);
  const envs = (typeof ctx.env === 'string' ? [ctx.env] : (ctx.env ?? [])).map(norm).filter(Boolean);
  const nation = norm(ctx.nation);
  const byEnv = (): number | null => {
    for (const env of envs) {
      if (env === 'default') return 0;
      const i = step((l) => norm(l.env) === env);
      if (i !== null) return i;
    }
    return null;
  };
  return (
    (teams.length ? step((l) => teams.includes(norm(l.team)) || teams.includes(norm(l.faction))) : null) ??
    byEnv() ??
    (nation ? step((l) => norm(l.nation) === nation) : null) ??
    0
  );
}

/** Climates read from a level's name: its words (`arcade_norway_snow`, `Landscape_Stalingrad_w`). */
const CLIMATES: [RegExp, string][] = [
  [/(^|[^a-z])(winter|snow|snowy|arctic|frozen|ice|tundra|siberia)($|[^a-z])|_w$/i, 'winter'],
  [/(^|[^a-z])(desert|sand|sands|dune|dunes|sinai|syria|egypt|tunisia|alamein|libya|afghan|afghanistan|arabia|persian|iraq|mojave|nevada|suez|fao)($|[^a-z])/i, 'desert'],
  [/(^|[^a-z])(jungle|vietnam|tropic|tropical|guadalcanal|burma|pacific)($|[^a-z])/i, 'jungle'],
  [/(^|[^a-z])(forest|woods|woodland|taiga)($|[^a-z])/i, 'forest'],
  [/(^|[^a-z])(urban|city|town|downtown)($|[^a-z])/i, 'urban'],
];

/** A level's climate (`winter`, `desert`, `jungle`, `forest`, `urban`) from what it says of itself or its name; undefined unknown. */
export function levelEnv(name: string | undefined, said?: unknown): string | undefined {
  if (typeof said === 'string' && said.trim()) return said.trim().toLowerCase();
  if (!name) return undefined;
  const words = name.replace(/([a-z])([A-Z])/g, '$1_$2');
  for (const [re, env] of CLIMATES) if (re.test(words)) return env;
  return undefined;
}

/** A level's name as the packs' `levelEnv` keys it: lower case, without folders or extension (`avg_abandoned_factory`). */
export function levelKey(name: string): string {
  return name.trim().toLowerCase().replace(/^.*[\\/]/, '').replace(/\.(glb|gltf|bin|blk|json)$/, '');
}

/** The model packs' level climates (`model-pack.json` `levelEnv`: level -> the climates its game picks skins by). */
const packClimates = new Map<string, readonly string[]>();
let climatesStamp = 0;

/** Sets the installed packs' `levelEnv` tables (each pack's, earlier packs first); replaces what was set. */
export function setPackLevelClimates(tables: readonly unknown[]): void {
  packClimates.clear();
  for (const t of tables) {
    if (!t || typeof t !== 'object') continue;
    for (const [level, list] of Object.entries(t as Record<string, unknown>)) {
      const k = levelKey(level);
      if (packClimates.has(k) || !Array.isArray(list)) continue;
      const climates = list.filter((c): c is string => typeof c === 'string' && c.trim() !== '').map((c) => c.trim().toLowerCase());
      if (climates.length) packClimates.set(k, climates);
    }
  }
  climatesStamp++;
}

/**
 * A level's climates, first fitting first: what its file says (`env`, one or a list), else its game's own list from
 * the model pack (War Thunder: the climates the game picks ground vehicles' camouflage by), else one read from its
 * name (`levelEnv`); undefined unknown.
 */
export function levelClimates(name: string | undefined, said?: unknown): string | readonly string[] | undefined {
  if (Array.isArray(said)) {
    const list = said.filter((c): c is string => typeof c === 'string' && c.trim() !== '').map((c) => c.trim().toLowerCase());
    if (list.length) return list;
  } else if (typeof said === 'string' && said.trim()) return said.trim().toLowerCase();
  const own = name ? packClimates.get(levelKey(name)) : undefined;
  return own ?? levelEnv(name);
}

let sceneLevel: { name?: string; said?: unknown } = {};
let sceneCtx: LookContext = {};
let sceneStamp = -1;
/** The loaded level (its name and the climate its file says): what a model's look is picked by where nothing about the unit picks one. */
export function setSceneLevel(name: string | undefined, said?: unknown): void {
  sceneLevel = { name, said };
  sceneStamp = -1;
}
/** The scene's look context (the level's climates, `levelClimates`); the same object until the level or the packs change. */
export function sceneLookContext(): LookContext {
  if (sceneStamp !== climatesStamp) {
    sceneStamp = climatesStamp;
    const env = sceneLevel.name !== undefined || sceneLevel.said !== undefined ? levelClimates(sceneLevel.name, sceneLevel.said) : undefined;
    sceneCtx = env ? { env } : {};
  }
  return sceneCtx;
}
/** What the scene's context is made of, as text: changes whenever `sceneLookContext` may answer otherwise. */
export function sceneLookStamp(): string {
  const env = sceneLookContext().env;
  return typeof env === 'string' ? env : (env ?? []).join(',');
}

/** The ref a mesh draws with for a context: its own (no looks), or the picked look's (`lookSkin`, the default pinned). */
export function lookFor(ref: SkinRef | undefined, ctx: LookContext, lookSkin: (ref: SkinRef, i: number) => SkinRef): SkinRef | undefined {
  if (!ref?.looks?.length) return ref;
  return lookSkin(ref, pickLook(ref.looks, ctx, ref.lookDefault));
}

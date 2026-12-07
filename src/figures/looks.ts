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

/** What a unit's look is picked by: its team or faction values (any column), its nation, the level's climate. */
export interface LookContext {
  teams?: readonly string[];
  nation?: string;
  env?: string;
}

const norm = (s: string | undefined) => (s ?? '').trim().toLowerCase();

/** What picks a look: its team or faction, nation, climate (the default look's too, `SkinRef.lookDefault`). */
export type LookKeys = Pick<SkinLook, 'team' | 'faction' | 'nation' | 'env'>;

/**
 * The look to draw (0 the default, i the model's `looks[i - 1]`): by team or faction, then climate, then nation; at
 * each step the default wins where it matches too.
 */
export function pickLook(looks: readonly LookKeys[] | undefined, ctx: LookContext, own?: LookKeys): number {
  if (!looks?.length || mode === 'default') return 0;
  const step = (match: (l: LookKeys) => boolean): number | null => {
    if (own && match(own)) return 0;
    const i = looks.findIndex(match);
    return i >= 0 ? i + 1 : null;
  };
  const teams = (ctx.teams ?? []).map(norm).filter(Boolean);
  const env = norm(ctx.env);
  const nation = norm(ctx.nation);
  return (
    (teams.length ? step((l) => teams.includes(norm(l.team)) || teams.includes(norm(l.faction))) : null) ??
    (env ? step((l) => norm(l.env) === env) : null) ??
    (nation ? step((l) => norm(l.nation) === nation) : null) ??
    0
  );
}

/** Climates read from a level's name: its words (`arcade_norway_snow`, `Landscape_Stalingrad_w`). */
const CLIMATES: [RegExp, string][] = [
  [/(^|[^a-z])(winter|snow|snowy|arctic|frozen|ice|tundra|siberia)($|[^a-z])|_w$/i, 'winter'],
  [/(^|[^a-z])(desert|sand|sands|dune|dunes|sinai|syria|egypt|tunisia|alamein|libya|afghan|afghanistan|arabia|persian|iraq|mojave|nevada)($|[^a-z])/i, 'desert'],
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

let sceneEnv: string | undefined;
/** The loaded level's climate (`levelEnv`): what a model's look is picked by where nothing about the unit picks one. */
export function setSceneEnv(env: string | undefined): void {
  sceneEnv = env;
}
export function sceneLookContext(): LookContext {
  return sceneEnv ? { env: sceneEnv } : {};
}

/** The ref a mesh draws with for a context: its own (no looks), or the picked look's (`lookSkin`, the default pinned). */
export function lookFor(ref: SkinRef | undefined, ctx: LookContext, lookSkin: (ref: SkinRef, i: number) => SkinRef): SkinRef | undefined {
  if (!ref?.looks?.length) return ref;
  return lookSkin(ref, pickLook(ref.looks, ctx, ref.lookDefault));
}

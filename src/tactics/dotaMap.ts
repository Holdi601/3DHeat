/**
 * Dota 2's map as a level for the heatmap: OpenDota's drawing of the current
 * map (opendota.com, whose site code is MIT), fetched when asked for and never
 * shipped. With Dota 2 installed, the separate 3DHeat Dota tool
 * (3DHeat-Ext-Dota, `heat3d-dota-maps`, also run by the Watcher's `dota-map`) makes the
 * map in 3D from the game's own files (terrain, water, trees, buildings, in the
 * replay tables' frame); once such a level has been loaded it is kept in the
 * level library and preferred (`isDotaLevel`). This image is for everyone else.
 *
 * Calibration: OpenDota draws its map over the 128-unit cells 64 to 191 of
 * Source 2's grid, north up (its `gameCoordToUV`). A cell starts 16384 units
 * below the world origin, so the image spans world -8192 to 8064 on both axes:
 *   u = (x + 8192) / 16256,  v = (8064 - y) / 16256
 * with u, v fractions of the image's width and height. Checked against a
 * public match's replay (patch 7.40): its 36 towers, barracks and ancients and
 * every hero's track land on the drawn bases and lanes.
 *
 * The tables the Watcher writes from Dota 2 replays are Z up with Y flipped
 * (their `heat3d` hints), so the viewer's world X is Dota's x and its Z is
 * Dota's -y: north is towards -Z. The image quad takes only its rectangle from
 * the anchors; `flipZ` is what turns the image's top row to that edge. Checked
 * in the viewer: heat and drawing agree lane for lane, and the Top view shows
 * north at the bottom of the screen, as it shows any such table.
 */

import type { ImageLevel, MapAnchor } from '../render/level';
import { levelMismatch, stem } from '../ui/panels/levelMismatch';

const ASSETS = 'https://www.opendota.com/assets/images/dota2/map/';
/** OpenDota's list of its map drawings, newest patch first. */
const LIST = 'https://raw.githubusercontent.com/odota/web/master/src/components/DotaMap/DotaMap.tsx';
/** The newest drawing when this was written, for when the list cannot be read. */
export const FALLBACK = 'detailed_740.webp';

/** World units at the image's left/bottom edge and its right/top edge. */
export const DOTA_MIN = -8192;
export const DOTA_MAX = 8064;

/** Fractions (u right, v down) of the image at Dota world position (x, y). */
export function dotaToMinimap(x: number, y: number): { u: number; v: number } {
  const span = DOTA_MAX - DOTA_MIN;
  return { u: (x - DOTA_MIN) / span, v: (DOTA_MAX - y) / span };
}

/** The two anchors that place the drawing, `width` x `height` pixels, under a Dota replay's table. */
export function dotaAnchors(width: number, height: number): [MapAnchor, MapAnchor] {
  return [
    { px: 0, py: 0, worldX: DOTA_MIN, worldZ: -DOTA_MAX },
    { px: width, py: height, worldX: DOTA_MAX, worldZ: -DOTA_MIN },
  ];
}

/** The file name of OpenDota's newest map drawing, from its own list; the fallback if that cannot be read. */
export async function newestDotaMap(fetcher: typeof fetch = fetch): Promise<string> {
  try {
    const res = await fetcher(LIST);
    if (!res.ok) return FALLBACK;
    const m = /detailed_(\d+)\.webp/.exec(await res.text());
    return m ? `detailed_${m[1]}.webp` : FALLBACK;
  } catch {
    return FALLBACK;
  }
}

/** `detailed_740.webp` as the patch it shows: 7.40. */
export function patchOf(file: string): string {
  const m = /detailed_(\d)(\d+)\./.exec(file);
  return m ? `${m[1]}.${m[2]}` : '';
}

/** The map drawing as a level. */
export async function dotaLevel(fetcher: typeof fetch = fetch): Promise<ImageLevel> {
  const file = await newestDotaMap(fetcher);
  const res = await fetcher(ASSETS + file);
  if (!res.ok) throw new Error(`opendota.com answered ${res.status}`);
  const bitmap = await createImageBitmap(await res.blob());
  return {
    kind: 'image',
    name: `Dota 2 ${patchOf(file)} (OpenDota)`.replace('  ', ' '),
    bitmap,
    width: bitmap.width,
    height: bitmap.height,
    anchors: dotaAnchors(bitmap.width, bitmap.height),
    elevation: 0,
    opacity: 1,
    desaturate: 0.5,
    brightness: 0.8,
    // The anchors give only the rectangle; this puts the image's top row (north) at its low Z edge.
    flipZ: true,
  };
}

/**
 * Whether a level is the Dota map from the 3DHeat Dota tool (`heat3d-dota-maps`). Any one of these says so:
 * - its parts: the first files named the buildings `structure:tower`, `structure:barracks` and `structure:ancient`; the
 *   textured ones (0.8.0 on) name each building after its model on both sides (`structure:radiant_tower002`,
 *   `structure:dire_barracks_melee001`, `structure:radiant_ancient001`, ...), the plain names only in the collision
 *   scene, which is not drawn. Neither has to have `ground:terrain` or `structure:tree` (instanced since 0.12.0);
 * - its own name (`dota.glb`, the tool's file);
 * - the data's map (`wanted`, the replay tables' hint `map: "dota"`) when the level's name is that map's.
 * Ancients on both sides are Dota's alone, so no other game's level matches by its parts.
 */
export function isDotaLevel(
  partNames: readonly string[] | undefined,
  name?: string | null,
  wanted?: { map: string | null } | null,
): boolean {
  const names = new Set(partNames ?? []);
  if (['structure:tower', 'structure:barracks', 'structure:ancient'].every((n) => names.has(n))) return true;
  if (dotaBuildingsOnBothSides(names)) return true;
  if (name && /^dota(?![a-z])/i.test(stem(name))) return true;
  return !!name && !!wanted?.map && fold(wanted.map) === 'dota' && !levelMismatch(wanted.map, name, null);
}

const DOTA_BUILDING = /^(?:structure|ground):(radiant|good|dire|bad)_\w*?(tower|barracks|ancient)/;

/** A tower, barracks and ancient model on each side (radiant/good and dire/bad), as the textured files name them. */
function dotaBuildingsOnBothSides(names: ReadonlySet<string>): boolean {
  const seen = new Set<string>();
  for (const n of names) {
    const m = DOTA_BUILDING.exec(n);
    if (m) seen.add(`${m[1] === 'radiant' || m[1] === 'good' ? 'r' : 'd'}${m[2]}`);
  }
  return ['tower', 'barracks', 'ancient'].every((b) => seen.has(`r${b}`) && seen.has(`d${b}`));
}

const fold = (s: string) => s.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** What the level library notes on a saved Dota 3D level, so the Dota button finds it again. */
export const DOTA_GAME = 'dota2';

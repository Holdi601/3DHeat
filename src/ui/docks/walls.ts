/**
 * How solid the map is, in three steps behind one button: as it is, glass, or
 * only its lines. Nothing is taken away, so no count changes. The three are
 * settings the level has anyway (its look in the Map panel), so they are drawn
 * by uniforms; the fine ones stay there. A map without buildings has them for
 * its ground.
 */

import type { Level, ModelLevel } from '../../render/level';
import { plantStructures } from '../../render/plants';

export type Walls = 'solid' | 'glass' | 'lines';

/** Below this the faces read as glass. */
const GLASS_BELOW = 0.6;
const GLASS = 0.22;
/** A ground of lines keeps a breath of its faces, or the lines behind a hill run through those before it. */
const LINES_GROUND = 0.06;

// Placed kinds drawn as structures count: a level whose buildings are all placed kinds (cells of a baked level's
// structures with detail steps) has buildings all the same.
export const hasBuildings = (l: ModelLevel): boolean => (l.structureIndices?.length ?? 0) > 0 || plantStructures(l.plants);
const hasLines = (l: ModelLevel): boolean => !hasBuildings(l) || (l.structureEdges?.length ?? 0) > 0 || plantStructures(l.plants);

export function wallsOf(l: ModelLevel): Walls {
  if (!hasBuildings(l)) return l.opacity >= GLASS_BELOW ? 'solid' : l.opacity > LINES_GROUND + 0.001 || !(l.groundWireOpacity ?? 0) ? 'glass' : 'lines';
  if (l.showStructureFaces === false) return 'lines';
  return (l.structureOpacity ?? 0.25) >= GLASS_BELOW ? 'solid' : 'glass';
}

export function nextWalls(l: ModelLevel): Walls {
  const now = wallsOf(l);
  return now === 'solid' ? 'glass' : now === 'glass' && hasLines(l) ? 'lines' : 'solid';
}

/** What to set for `to`; the solid look as it was before is kept on the level itself and comes back. */
export function wallsPatch(l: ModelLevel, to: Walls): Partial<Pick<ModelLevel, 'opacity' | 'groundWireOpacity' | 'structureOpacity' | 'showStructureFaces' | 'showStructureWire' | 'solidLook'>> {
  const was = wallsOf(l) === 'solid' ? { opacity: l.opacity, groundWireOpacity: l.groundWireOpacity, structureOpacity: l.structureOpacity, showStructureWire: l.showStructureWire } : l.solidLook;
  if (!hasBuildings(l)) {
    if (to === 'solid') return { opacity: was?.opacity ?? 1, groundWireOpacity: was?.groundWireOpacity ?? 0, solidLook: undefined };
    return { opacity: to === 'glass' ? GLASS : LINES_GROUND, groundWireOpacity: to === 'glass' ? (was?.groundWireOpacity ?? 0) : 0.6, solidLook: was };
  }
  if (to === 'solid') return { showStructureFaces: true, structureOpacity: was?.structureOpacity ?? 1, showStructureWire: was?.showStructureWire ?? l.showStructureWire, solidLook: undefined };
  return { showStructureFaces: to === 'glass', structureOpacity: GLASS, showStructureWire: true, solidLook: was };
}

export const isModel = (l: Level | null): l is ModelLevel => l?.kind === 'model';

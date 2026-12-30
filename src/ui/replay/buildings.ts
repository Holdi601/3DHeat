/**
 * Buildings in the match replay: where an extracted level paints each object
 * (its structure parts carry their own colours), the replay shows them solid
 * in those colours - they are the town the battle is fought in - while the
 * heat views keep the see-through shells, since seeing the data inside a
 * building is the point there. Which one the replay shows is the viewer's
 * choice (`replayStore.buildings`), applied when the match tab is entered and
 * when a level is loaded on it.
 */

import { useStore } from '../../state/store';
import { levelStructureTriangles, type ModelLevel } from '../../render/level';

/** The see-through shell's face opacity (the level panel's default). */
const SHELL_OPACITY = 0.25;

/**
 * Above this many structure triangles the edge overlay is off to begin with.
 *
 * An outline per object is a fine cue for a hundred buildings and useless for a
 * hundred thousand: an exported city at 2.2M triangles draws so many edges that
 * every pixel of the built-up area has one in it, and the whole district reads
 * as flat white. Faces alone still show the volumes. The toggle is right there
 * for anyone who wants the edges back on a smaller area, or after slicing.
 */
export const WIRE_OFF_ABOVE_TRIANGLES = 300_000;

/**
 * The see-through shell of a level with so many structures: a quiet grey-blue without edges, so the heat stands out
 * (2026-12: every tree and house of a Dota and a Berlin level was a block of cyan lines over it).
 */
const DENSE_SHELL: Partial<Omit<ModelLevel, 'kind'>> = { structureTexture: false, structureOpacity: 0.2, showStructureWire: false, structureTint: [0.56, 0.63, 0.7] };

/** How a level's structures are drawn, solid or see-through; `dense`, the see-through look of a level with very many. */
export function buildingsLook(solid: boolean, dense = false): Partial<Omit<ModelLevel, 'kind'>> {
  if (solid) return { structureTexture: true, structureOpacity: 1, showStructureWire: false, flatStructures: false };
  return dense ? DENSE_SHELL : { structureTexture: false, structureOpacity: SHELL_OPACITY, showStructureWire: true };
}

/** Whether the loaded level has buildings painted in their own colours (what the toggle is for). */
export function levelHasColouredBuildings(): boolean {
  const l = useStore.getState().level;
  return !!l && l.kind === 'model' && l.structureColours === true;
}

/** Whether the loaded level's buildings are drawn solid now. */
export function buildingsSolid(): boolean {
  const l = useStore.getState().level;
  return !!l && l.kind === 'model' && l.structureTexture === true && (l.structureOpacity ?? 0) >= 0.999;
}

/** Draws the loaded level's painted buildings solid or see-through; nothing for a level without painted buildings. */
export function applyBuildings(solid: boolean): void {
  if (!levelHasColouredBuildings()) return;
  const l = useStore.getState().level;
  const dense = l?.kind === 'model' && levelStructureTriangles(l) > WIRE_OFF_ABOVE_TRIANGLES;
  useStore.getState().patchLevel(buildingsLook(solid, dense));
}

/**
 * A figure's mesh as it travels from the model worker (`modelWorker.ts`) to the page: everything the page draws it
 * with goes along. A field left behind is not seen missing until something needs it (a ship's turrets laid out one by
 * one on WebGL2 all turned with the first, its `parts` not having made the trip).
 */

import type { FigureMesh } from './instances';

export interface ModelMesh {
  data: Float32Array;
  count: number;
  /** The mesh's atlas (`FigureMesh.skin`). */
  skin?: FigureMesh['skin'];
  /** Where each of its turrets' vertices are (`FigureMesh.parts`). */
  parts?: Uint32Array;
  /** Its turrets' vertices name their gun (`FigureMesh.guns`). */
  guns?: boolean;
  /** A person's mesh (`FigureMesh.person`): without it the people placed on the graphics card neither walk nor crouch. */
  person?: boolean;
}

const rest = (m: ModelMesh | FigureMesh) => ({ ...(m.skin ? { skin: m.skin } : {}), ...(m.parts ? { parts: m.parts } : {}), ...(m.guns ? { guns: true } : {}), ...(m.person ? { person: true } : {}) });

export function sentMesh(m: FigureMesh): ModelMesh {
  return { data: m.data, count: m.count, ...rest(m) };
}

/** The mesh as the page keeps it, under an id of its own. */
export function receivedMesh(m: ModelMesh, id: number, again?: () => void): FigureMesh {
  return { id, data: m.data, count: m.count, ...rest(m), ...(again ? { again } : {}) };
}

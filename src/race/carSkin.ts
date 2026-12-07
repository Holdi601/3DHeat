/**
 * A version 3 car's look: its images in one atlas per car (the figures' atlas,
 * `figures/skinLayout.ts`), laid out from the header's image sizes alone so a
 * level's meshes can carry their texture places (`carLods.ts`) before any
 * image is decoded. The atlas itself is made off the page's thread from the
 * car file at the images' offsets (`figures/skinWorker.ts`), and put on the
 * GPU a slice a frame by every renderer (`render/figureSkins.ts`).
 *
 * Normal and roughness/metal maps (and the materials' roughness and metal)
 * go into the figures' surface atlas beside it, cell for cell.
 *
 * Cars whose materials use the very same images (the same bytes in the file)
 * share one atlas. A textured part draws its image alone: the material's
 * colour is what a far car, or one whose atlas is still on its way, is drawn
 * in, never multiplied in.
 */

import { skinLayout, type SkinLayout, type SkinRef } from '../figures/skinLayout';
import type { ModelImage, ModelMaterial } from '../figures/modelSkin';
import type { CarPack, MaterialKind, PackCar } from './carPack';

/** What a level build needs of a car's atlas: its size, its cells, and each material's cell (-1: drawn in its colour). */
export interface CarSkinPlan {
  w: number;
  h: number;
  cells: { x: number; y: number; w: number; h: number; png: boolean }[];
  cellOf: number[];
}

/** Kinds never textured: the tail lamps glow in the brake's colour. */
const UNTEXTURED = new Set<MaterialKind>(['taillight']);

const plans = new WeakMap<PackCar, { ref: SkinRef; plan: CarSkinPlan } | null>();

/** The car's atlas and its plan, made once; null when no material of it has an image. */
export function carSkin(pack: CarPack, car: PackCar): { ref: SkinRef; plan: CarSkinPlan } | null {
  const had = plans.get(car);
  if (had !== undefined) return had;
  const out = makeSkin(pack, car);
  plans.set(car, out);
  return out;
}

function makeSkin(pack: CarPack, car: PackCar): { ref: SkinRef; plan: CarSkinPlan } | null {
  const images = car.images;
  if (!pack.blob || !images?.length || !car.materials?.length) return null;
  const modelImages: ModelImage[] = images.map((im, i) => ({ w: im.width, h: im.height, png: im.mime === 'image/png', src: i }));
  // Only a material with a base-colour image gets a cell; its normal and roughness/metal maps and factors go with it
  // into the surface atlas (`skinLayout.ts`), which the renderers light per pixel.
  const materials: ModelMaterial[] = car.materials.map((m) => {
    if (m.texture === undefined || UNTEXTURED.has(m.kind)) return { color: [1, 1, 1, 1] };
    return {
      color: [1, 1, 1, 1],
      image: m.texture,
      ...(m.normalTexture !== undefined ? { normal: m.normalTexture } : {}),
      ...(m.mrTexture !== undefined ? { mr: m.mrTexture } : {}),
      ...(m.roughness !== undefined ? { rough: m.roughness } : {}),
      ...(m.metallic !== undefined ? { metal: m.metallic } : {}),
    };
  });
  const layout: SkinLayout | null = skinLayout(modelImages, materials);
  if (!layout) return null;
  // One atlas for every car of the file drawing the same images the same way: keyed by the file, the images' places in
  // it and their cells.
  const at = (k: number | undefined) => (k === undefined || !images[k] ? '' : `${images[k].at}+${images[k].bytes}`);
  const used = layout.cells.map((c) => `${at(c.src)}|${at(c.nrm)}|${at(c.mr)}|${c.rough ?? ''}|${c.metal ?? ''}@${c.x},${c.y},${c.w},${c.h}`).join(';');
  const file = `${pack.game}|${pack.source}|${pack.blob.size}`;
  const ref: SkinRef = {
    key: `car:${file}:${layout.w}x${layout.h}:${used}`,
    at: `carfile:${pack.game}`,
    tag: String(pack.blob.size),
    w: layout.w,
    h: layout.h,
    cells: layout.cells,
    blob: pack.blob,
    images: images.map((im) => ({ at: im.at, bytes: im.bytes, mime: im.mime })),
    ...(layout.surface ? { surface: true } : {}),
  };
  const plan: CarSkinPlan = { w: layout.w, h: layout.h, cells: layout.cells.map((c) => ({ x: c.x, y: c.y, w: c.w, h: c.h, png: c.png })), cellOf: layout.cellOf };
  return { ref, plan };
}

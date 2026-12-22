/**
 * What a pack model's file says about how it looks: its materials (colour,
 * base-colour image, how alpha is drawn, what kind of surface), the size of
 * each image, and its vertices' colours and texture coordinates - read for
 * `figureFromModelGlb` (`modelpack.ts`) and the atlas builder
 * (`skinWorker.ts`). Like `modelpack.ts` this module imports nothing, so the
 * servers' config can take it.
 *
 * Colours: glTF gives `baseColorFactor` and `COLOR_0` in linear light; the
 * figures' colours are display values (as the textures are), so both are
 * turned into sRGB here.
 */

export interface GltfAccessor {
  bufferView?: number;
  componentType: number;
  count: number;
  byteOffset?: number;
  type?: string;
  normalized?: boolean;
}

export interface GltfBufferView {
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
}

export interface GltfMaterial {
  pbrMetallicRoughness?: {
    baseColorFactor?: number[];
    baseColorTexture?: { index: number; texCoord?: number };
    metallicRoughnessTexture?: { index: number; texCoord?: number };
    metallicFactor?: number;
    roughnessFactor?: number;
  };
  normalTexture?: { index: number; texCoord?: number; scale?: number };
  occlusionTexture?: { index: number; texCoord?: number; strength?: number };
  alphaMode?: string;
  alphaCutoff?: number;
  doubleSided?: boolean;
  extras?: { kind?: unknown; normalTexCoord?: unknown };
}

export interface GltfSkinParts {
  accessors: GltfAccessor[];
  bufferViews: GltfBufferView[];
  materials?: GltfMaterial[];
  textures?: { source?: number }[];
  images?: { bufferView?: number; mimeType?: string; uri?: string }[];
}

/** What kind of surface a material is (`extras.kind`): paint may be tinted for the team; glass is see-through. */
export type SurfaceKind = 'paint' | 'glass' | 'light' | 'track' | 'decal' | 'emissive';
const KINDS = new Set<string>(['paint', 'glass', 'light', 'track', 'decal', 'emissive']);

/** One material of a pack model, as the figure keeps it. */
export interface ModelMaterial {
  /** Its colour, sRGB 0..1, and its alpha (`baseColorFactor`). */
  color: [number, number, number, number];
  /** Its base-colour image (an index into `ModelFigure.images`). */
  image?: number;
  /** `MASK`: cut out below `cutoff`; `BLEND`: see-through. Absent: opaque. */
  alpha?: 'mask' | 'blend';
  cutoff?: number;
  kind?: SurfaceKind;
  /** Its normal map (an index into `ModelFigure.images`) and how strongly it bends the light (`normalTexture.scale`). */
  normal?: number;
  normalScale?: number;
  /** Its metal/roughness map (glTF channels: G roughness, B metal) and its occlusion map (R). */
  mr?: number;
  ao?: number;
  /**
   * Its roughness and metalness, 0..1 (glTF factors; the map's values are multiplied by them). Absent: rough 1 and
   * metal 0, the plain look (a file of the first texture pass writes neither).
   */
  rough?: number;
  metal?: number;
  /** Drawn only in one of the model's camouflages (`ModelVariant`), never by default: no atlas cell of its own. */
  spare?: true;
}

/**
 * One of a model's looks (glTF `KHR_materials_variants`): its camouflage or skin as the game picks it, by the unit's
 * team or faction, the level's climate, its nation; one is the model's default. `map`: pairs of a default material
 * and the material it is drawn with in this look.
 */
export interface ModelVariant {
  name: string;
  label?: string;
  default?: boolean;
  team?: string;
  faction?: string;
  nation?: string;
  env?: string;
  map: number[];
}

/** One image of a pack model (a base colour, normal or metal/roughness map): its size, whether it is a PNG (else a JPEG), and its index in the file. */
export interface ModelImage {
  w: number;
  h: number;
  png: boolean;
  src: number;
}

/** A linear value as sRGB, both 0..1. */
export function toSrgb(x: number): number {
  const c = x < 0 ? 0 : x > 1 ? 1 : x;
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);

/** A number as the 16 bits of a half float (round to nearest; out of range to infinity). */
export function halfBits(x: number): number {
  f32[0] = x;
  const b = u32[0];
  const sign = (b >>> 16) & 0x8000;
  const exp = (b >>> 23) & 0xff;
  let man = b & 0x7fffff;
  if (exp === 0xff) return sign | 0x7c00 | (man ? 0x200 : 0);
  const e = exp - 127 + 15;
  if (e >= 0x1f) return sign | 0x7c00;
  if (e <= 0) {
    if (e < -10) return sign;
    man |= 0x800000;
    const shift = 14 - e;
    let h = man >> shift;
    if ((man >> (shift - 1)) & 1) h++;
    return sign | h;
  }
  let h = sign | (e << 10) | (man >> 13);
  if (man & 0x1000) h++;
  return h & 0xffff;
}

/** A half float's 16 bits as a number. */
export function halfValue(h: number): number {
  const sign = h & 0x8000 ? -1 : 1;
  const exp = (h >> 10) & 0x1f;
  const man = h & 0x3ff;
  if (exp === 0) return sign * man * 2 ** -24;
  if (exp === 0x1f) return man ? NaN : sign * Infinity;
  return sign * (1 + man / 1024) * 2 ** (exp - 15);
}

/** Width, height and kind of a PNG or JPEG from its first bytes; null when it is neither or does not read. */
export function imageSize(b: Uint8Array): { w: number; h: number; png: boolean } | null {
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const w = dv.getUint32(16);
    const h = dv.getUint32(20);
    return w > 0 && h > 0 ? { w, h, png: true } : null;
  }
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let o = 2;
  while (o + 9 < b.length) {
    if (b[o] !== 0xff) {
      o++;
      continue;
    }
    const m = b[o + 1];
    if (m === 0xff) {
      o++;
      continue;
    }
    // Markers without a length.
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      o += 2;
      continue;
    }
    const len = (b[o + 2] << 8) | b[o + 3];
    // A start of frame (not DHT c4, JPG c8, DAC cc): height, then width.
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      const h = (b[o + 5] << 8) | b[o + 6];
      const w = (b[o + 7] << 8) | b[o + 8];
      return w > 0 && h > 0 ? { w, h, png: false } : null;
    }
    if (m === 0xd9 || m === 0xda) return null;
    o += 2 + len;
  }
  return null;
}

const COMPS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

/**
 * An accessor's values as floats (normalized integers to 0..1 or -1..1), `comps` a vertex; null when it does not read.
 * Honours a view's byte stride.
 */
export function readFloats(g: Pick<GltfSkinParts, 'accessors' | 'bufferViews'>, bin: Uint8Array, i: number | undefined): { data: Float32Array; comps: number } | null {
  if (i === undefined) return null;
  const a = g.accessors[i];
  if (!a || a.bufferView === undefined) return null;
  const v = g.bufferViews[a.bufferView];
  const comps = COMPS[a.type ?? 'SCALAR'] ?? 0;
  if (!v || !comps) return null;
  const size = a.componentType === 5126 || a.componentType === 5125 ? 4 : a.componentType === 5123 || a.componentType === 5122 ? 2 : 1;
  const stride = v.byteStride && v.byteStride > 0 ? v.byteStride : comps * size;
  const start = (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
  if (a.count > 0 && start + (a.count - 1) * stride + comps * size > bin.length) return null;
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const out = new Float32Array(a.count * comps);
  const norm = a.normalized === true;
  for (let k = 0; k < a.count; k++) {
    const at = start + k * stride;
    for (let c = 0; c < comps; c++) {
      const o = at + c * size;
      let x: number;
      switch (a.componentType) {
        case 5126:
          x = dv.getFloat32(o, true);
          break;
        case 5121:
          x = dv.getUint8(o);
          if (norm) x /= 255;
          break;
        case 5123:
          x = dv.getUint16(o, true);
          if (norm) x /= 65535;
          break;
        case 5120:
          x = dv.getInt8(o);
          if (norm) x = Math.max(-1, x / 127);
          break;
        case 5122:
          x = dv.getInt16(o, true);
          if (norm) x = Math.max(-1, x / 32767);
          break;
        case 5125:
          x = dv.getUint32(o, true);
          break;
        default:
          return null;
      }
      out[k * comps + c] = x;
    }
  }
  return { data: out, comps };
}

/** An embedded image's bytes and type (`image/png` or `image/jpeg`), or null. */
export function imageBytes(g: GltfSkinParts & { bufferViews: GltfBufferView[] }, bin: Uint8Array, src: number): { bytes: Uint8Array; mime: string } | null {
  const im = g.images?.[src];
  if (!im || im.bufferView === undefined) return null;
  const v = g.bufferViews[im.bufferView];
  if (!v) return null;
  const at = v.byteOffset ?? 0;
  if (at + v.byteLength > bin.length) return null;
  const bytes = bin.subarray(at, at + v.byteLength);
  const size = imageSize(bytes);
  if (!size) return null;
  return { bytes, mime: size.png ? 'image/png' : 'image/jpeg' };
}

/**
 * A model's materials and the images they draw with: each material's sRGB colour, its image (images that do not read
 * are left out and counted in `badImages`, the material keeping its colour), alpha mode and kind, and where the file
 * has them its normal, metal/roughness and occlusion maps and its roughness and metal factors (contract: maps read
 * only on texture coordinates 0).
 */
export function modelMaterials(g: GltfSkinParts, bin: Uint8Array): { materials: ModelMaterial[]; images: ModelImage[]; badImages: number } {
  const images: ModelImage[] = [];
  const imageOf = new Map<number, number>();
  let badImages = 0;
  /** A texture's image as an index into `images`; undefined when it has none or it does not read. */
  const imageFor = (tex: number | undefined, texCoord: unknown): number | undefined => {
    const src = tex !== undefined ? g.textures?.[tex]?.source : undefined;
    if (src === undefined || ((typeof texCoord === 'number' ? texCoord : 0) !== 0)) return undefined;
    let k = imageOf.get(src);
    if (k === undefined) {
      const got = imageBytes(g as GltfSkinParts & { bufferViews: GltfBufferView[] }, bin, src);
      const size = got ? imageSize(got.bytes) : null;
      if (size) {
        k = images.length;
        images.push({ w: size.w, h: size.h, png: size.png, src });
      } else {
        k = -1;
        badImages++;
      }
      imageOf.set(src, k);
    }
    return k >= 0 ? k : undefined;
  };
  const num = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
  const unit = (x: number) => Math.max(0, Math.min(1, x));
  const materials = (g.materials ?? []).map((m): ModelMaterial => {
    const pbr = m.pbrMetallicRoughness ?? {};
    const f = Array.isArray(pbr.baseColorFactor) && pbr.baseColorFactor.length >= 3 ? pbr.baseColorFactor : [1, 1, 1, 1];
    const out: ModelMaterial = { color: [toSrgb(num(f[0], 1)), toSrgb(num(f[1], 1)), toSrgb(num(f[2], 1)), unit(num(f[3], 1))] };
    const kind = typeof m.extras?.kind === 'string' ? m.extras.kind.toLowerCase() : '';
    if (KINDS.has(kind)) out.kind = kind as SurfaceKind;
    if (m.alphaMode === 'MASK') {
      out.alpha = 'mask';
      out.cutoff = Math.max(0.01, Math.min(1, num(m.alphaCutoff, 0.5)));
    } else if (m.alphaMode === 'BLEND') out.alpha = 'blend';
    const image = imageFor(pbr.baseColorTexture?.index, pbr.baseColorTexture?.texCoord);
    if (image !== undefined) out.image = image;
    const nrm = imageFor(m.normalTexture?.index, m.extras?.normalTexCoord ?? m.normalTexture?.texCoord);
    if (nrm !== undefined) {
      out.normal = nrm;
      const k = num(m.normalTexture?.scale, 1);
      if (k !== 1) out.normalScale = Math.max(0, Math.min(4, k));
    }
    const mr = imageFor(pbr.metallicRoughnessTexture?.index, pbr.metallicRoughnessTexture?.texCoord);
    if (mr !== undefined) out.mr = mr;
    const ao = imageFor(m.occlusionTexture?.index, m.occlusionTexture?.texCoord);
    if (ao !== undefined && num(m.occlusionTexture?.strength, 1) > 0) out.ao = ao;
    // glTF's defaults are rough 1 and metal 1; a file without a metal factor or map is not taken for bare metal.
    if (typeof pbr.roughnessFactor === 'number' || mr !== undefined) out.rough = unit(num(pbr.roughnessFactor, 1));
    if (typeof pbr.metallicFactor === 'number' || mr !== undefined) out.metal = unit(num(pbr.metallicFactor, 1));
    return out;
  });
  return { materials, images, badImages };
}

/** Whether a material has anything for the surface maps' shading: a normal, metal/roughness or occlusion map, or factors off the plain look. */
export function hasSurface(m: ModelMaterial): boolean {
  return m.normal !== undefined || m.mr !== undefined || m.ao !== undefined || (m.rough !== undefined && m.rough < 0.999) || (m.metal !== undefined && m.metal > 0.001);
}

interface GltfVariantsJson {
  extensions?: { KHR_materials_variants?: { variants?: { name?: unknown; extras?: Record<string, unknown> }[] } };
  meshes?: { primitives?: { material?: number; extensions?: { KHR_materials_variants?: { mappings?: { material?: unknown; variants?: unknown }[] } } }[] }[];
}

/** At most this many looks a model in a browser (the contract's default + 3); the app keeps every look (`skinLimits`). */
export const MAX_VARIANTS = 4;

/** Looks a model keeps here: a browser's `MAX_VARIANTS`, every one in the app's page (and its workers, `setSkinApp`). */
let variantsMax = typeof globalThis !== 'undefined' && '__TAURI_INTERNALS__' in globalThis ? Infinity : MAX_VARIANTS;

export function setModelVariantsMax(n: number): void {
  variantsMax = n;
}

/**
 * A model's looks (`KHR_materials_variants`), at most `MAX_VARIANTS`, the default first; marks the materials only a
 * look draws (`spare`). Empty for a file without the extension or with one look only.
 */
export function modelVariants(g: GltfVariantsJson, materials: ModelMaterial[], max = variantsMax): ModelVariant[] {
  const list = g.extensions?.KHR_materials_variants?.variants;
  if (!Array.isArray(list) || list.length < 2) return [];
  const str = (x: unknown) => (typeof x === 'string' && x.trim() ? x.trim() : undefined);
  const maps = list.map(() => new Map<number, number>());
  const drawn = new Set<number>();
  const mapped = new Set<number>();
  const ok = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0 && x < materials.length;
  for (const mesh of g.meshes ?? [])
    for (const q of mesh.primitives ?? []) {
      if (!ok(q.material)) continue;
      drawn.add(q.material);
      for (const m of q.extensions?.KHR_materials_variants?.mappings ?? []) {
        if (!ok(m.material) || !Array.isArray(m.variants)) continue;
        for (const vi of m.variants) {
          if (typeof vi !== 'number' || !maps[vi] || maps[vi].has(q.material)) continue;
          maps[vi].set(q.material, m.material);
          mapped.add(m.material);
        }
      }
    }
  for (const k of mapped) if (!drawn.has(k)) materials[k].spare = true;
  const out: ModelVariant[] = list.map((v, i) => {
    const x = v?.extras ?? {};
    const map: number[] = [];
    for (const [from, to] of maps[i]) if (from !== to) map.push(from, to);
    const team = str(x.team);
    const faction = str(x.faction);
    const nation = str(x.nation);
    const env = str(x.env);
    const label = str(x.label);
    return { name: str(v?.name) ?? `look ${i + 1}`, ...(x.default === true ? { default: true } : {}), ...(label ? { label } : {}), ...(team ? { team } : {}), ...(faction ? { faction } : {}), ...(nation ? { nation } : {}), ...(env ? { env } : {}), map };
  });
  // The default first (the file's marked one, else the first), then the others in the file's order, at most four.
  const d = Math.max(0, out.findIndex((v) => v.default));
  const sorted = [out[d], ...out.filter((_, i) => i !== d)].slice(0, max);
  sorted[0] = { ...sorted[0], default: true, map: [] };
  return sorted;
}

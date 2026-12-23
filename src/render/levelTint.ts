/**
 * Textures tinted by their vertex colour.
 *
 * A level's vertex colour is normally only its fallback where a texture is drawn: the extractors write the
 * texture's average there, for the view with textures off. Some games paint one texture many ways - Source 2
 * tints each placed object (a wall's concrete in a dozen shades); baked into the texture, that made one image per
 * shade, 445 images for a map became 1,840. A material can say instead that its `COLOR_0` multiplies its texture
 * (`extras.tintByVertexColor: true`), as glTF itself defines vertex colour: the texture stays one image and the
 * shade rides in the vertices.
 *
 * The flag reaches the shaders in the colour itself, so no renderer needs another vertex attribute (the native
 * viewport takes the level's buffers as they are): a tinted vertex's colour is stored raised by `TINT_MARK`.
 * The shaders read anything at or above `TINT_SPLIT` as a tint, take the mark off, and multiply the texel by it;
 * with textures off it is the vertex colour as any other. A level without the flag never has a colour above 1, so
 * it is drawn as before.
 */

/** What a tinted vertex's colour is raised by. */
export const TINT_MARK = 2;

/** At or above this a colour channel is a tint (half way between a colour's 1 and the mark's 2). */
export const TINT_SPLIT = 1.5;

/** The mark and the split as shader source (GLSL and WGSL alike). */
export const TINT_MARK_SRC = TINT_MARK.toFixed(1);
export const TINT_SPLIT_SRC = TINT_SPLIT.toFixed(1);

/** Whether a glTF material asks for its texture to be tinted by the vertex colour. */
export function tintsTexture(material: { extras?: unknown } | undefined): boolean {
  const extras = material?.extras as { tintByVertexColor?: unknown } | undefined;
  return extras?.tintByVertexColor === true;
}

/** Raise a tinted primitive's colours (3 a vertex, 0..1) by the mark, in place. */
export function markTint(colours: Float32Array): Float32Array {
  for (let i = 0; i < colours.length; i++) colours[i] = Math.min(1, Math.max(0, colours[i])) + TINT_MARK;
  return colours;
}

/** A stored colour channel as the colour it stands for, marked or not. */
export function unmarked(c: number): number {
  return c >= TINT_SPLIT ? Math.min(1, Math.max(0, c - TINT_MARK)) : c;
}

/**
 * The colour a textured fragment starts from, as the three shaders compute it: the texel, times the vertex
 * colour where that is a tint. `colour` as stored (marked or not), one fragment's.
 */
export function texturedBase(texel: [number, number, number], colour: [number, number, number]): [number, number, number] {
  if (colour[0] < TINT_SPLIT) return [texel[0], texel[1], texel[2]];
  return [texel[0] * unmarked(colour[0]), texel[1] * unmarked(colour[1]), texel[2] * unmarked(colour[2])];
}

/**
 * The plan: how an open level is drawn from above (`openRoofs.ts`). See-through walls over see-through walls were a
 * light haze in which floors, walls, furniture and trees were one grey. As on an architect's plan the walls are solid
 * and dark, darkest where they are cut, their cut face black, and the floors light; the storeys under the one shown and
 * the ground outside are dimmer; what stands lower than a person is quiet, and what lies round the building fades.
 *
 * It rides on the level's cut (`cut/draw.ts`): the lane that says whether a slab cuts holds `-(PLAN_FROM + units a
 * metre)`, and the slab's own four lanes, free then, where the building stands (min x, min z, max x, max z).
 */

/** The lane's value for one unit a metre is -(this + 1): apart from -1 and 2, the viewer's own cuts. */
export const PLAN_FROM = 3;

/**
 * How far under the cut a wall's inside is drawn black, metres: the band a cut wall shows from above. Deeper, the planters,
 * bushes and furniture on the storey's floor stand, whose leaf cards seen from behind are no wall's inside.
 */
export const PLAN_WALL_DEPTH_M = 1;

/** Turns the lanes of an open roof into the plan's. `at`: where the building stands, world units. */
export function planLanes(cut: Float32Array, at: { minX: number; minZ: number; maxX: number; maxZ: number }, unitsPerMetre: number): Float32Array {
  const out = cut.slice();
  out[7] = -(PLAN_FROM + unitsPerMetre);
  out[8] = at.minX;
  out[9] = at.minZ;
  out[10] = at.maxX;
  out[11] = at.maxZ;
  return out;
}

/** The body of the shaders' `planShade`, in the words both languages share: `F`, `P2` declare a number and a pair, `V2`, `V3` make vectors. */
const body = (hi: string, slab: string, F: string, P2: string, V2: string, V3: string) => `
  ${F} metre = -${hi}.w - ${PLAN_FROM.toFixed(1)};
  ${F} down = (${hi}.y - p.y) / metre;
  ${F} flat_ = smoothstep(0.5, 0.75, abs(n.y));
  ${P2} off = max(max(${slab}.xy - p.xz, p.xz - ${slab}.zw), ${V2}(0.0)) / metre;
  // Walls: darkest where they are cut, lighter toward the floor, where most of the furniture is; the two ways walls run apart.
  // Out of the building nothing is cut: a tree's leaves at the cut's height were as dark as a cut wall, black patches round it.
  ${F} wall = mix(0.13, 0.42, clamp((down - 0.5) / 1.5 + (off.x + off.y) / 2.0, 0.0, 1.0)) * (1.0 + 0.22 * dot(n, ${V3}(0.8, 0.0, 0.6)));
  // Floors: the storey shown lightest, what lies on tables and shelves a shade under it, what lies deeper dimmer.
  ${F} floor_ = mix(0.56, 0.74, smoothstep(1.2, 1.8, down)) * mix(1.0, 0.5, smoothstep(2.6, 7.0, down));
  ${F} grey = mix(wall, floor_, flat_);
  // The inside of a wall, seen where it is cut: in the building, standing, in the band just under the cut. Elsewhere a
  // face seen from behind is a sheet - a leaf card, a trailer's roof, a bush or a planter on a floor - and was a black
  // patch in and beside the plan.
  if (back && off.x + off.y <= 0.0 && down < ${PLAN_WALL_DEPTH_M.toFixed(1)} && flat_ < 0.5) { grey = 0.05; }
  grey = mix(grey, 0.13, 0.72 * smoothstep(3.0, 16.0, length(off)));
  return ${V3}(0.97, 0.985, 1.0) * grey;
`;

/**
 * The inside of what a cut goes through - a wall, a floor, the ground - seen because the cut took away what stood
 * before it: `CUT_FACE`, whichever way it is cut (storey, band, side, box) and in every game. The eye is then in what
 * is cut away, since what stays is convex: from inside it, a face seen from behind is one seen so without a cut too.
 * Not a textured surface: a fence, a net or a leaf is one sheet with a picture on it and has no inside.
 */
export const CUT_FACE = 'vec3<f32>(0.048, 0.049, 0.05)';
export const CUT_FACE_GLSL = CUT_FACE.replace('vec3<f32>', 'vec3');

/** `planShade(p, n, back)`: the colour at a place with this normal, `back` seen from behind; `planned()` whether the cut is a plan's. */
export const planWgsl = (hi: string, slab: string): string => /* wgsl */ `
fn planned() -> bool { return ${hi}.w < -${(PLAN_FROM - 0.5).toFixed(1)}; }
fn planShade(p : vec3<f32>, n : vec3<f32>, back : bool) -> vec3<f32> {${body(hi, slab, 'let', 'let', 'vec2<f32>', 'vec3<f32>').replace('let grey', 'var grey')}}
`;

export const PLAN_GLSL = /* glsl */ `
bool planned() { return uCutHi.w < -${(PLAN_FROM - 0.5).toFixed(1)}; }
vec3 planShade(vec3 p, vec3 n, bool back) {${body('uCutHi', 'uCutSlab', 'float', 'vec2', 'vec2', 'vec3')}}
`;

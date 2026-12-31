
struct MeshUniforms {
  viewProj : mat4x4<f32>,
  camera   : vec4<f32>,
  cfg      : vec4<f32>,
  tint     : vec4<f32>,
  relief   : vec4<f32>,
  elev     : vec4<f32>,
  // The cut (cut/draw.ts): low xyz and what is left outside it, high xyz and 1 with a slab, the slab on the ground.
  cutLo    : vec4<f32>,
  cullAxis : vec4<f32>,
  cullCfg  : vec4<f32>,
  cutHi    : vec4<f32>,
  cutSlab  : vec4<f32>,
  // The follow cut (followCut.ts): its far end xyz, its radius there; 0: nobody followed.
  follow   : vec4<f32>,
  // The ground that stays (keepGround); x 0: none.
  followKeep : vec4<f32>,
};
@group(0) @binding(0) var<uniform> u : MeshUniforms;

fn cutAway(p : vec3<f32>) -> bool {
  if (any(p < u.cutLo.xyz) || any(p > u.cutHi.xyz)) { return true; }
  if (u.cutHi.w < 0.5) { return false; }
  let s = dot(p.xz, u.cutSlab.xy);
  return s < u.cutSlab.z || s > u.cutSlab.w;
}

fn followGap(p : vec3<f32>) -> f32 {
  if (u.follow.w == 0.0) { return 1e20; }
  let d = u.follow.xyz - u.camera.xyz;
  let q = p - u.camera.xyz;
  let t = dot(q, d) / max(dot(d, d), 1e-20);
  if ((t <= 0.0 && u.follow.w > 0.0) || t >= 1.0) { return 1e20; }
  let side = length(q - d * t) - select(-u.follow.w, u.follow.w * t, u.follow.w > 0.0);
  if (u.followKeep.x == 0.0) { return side; }
  let len = length(d.xz);
  let way = select(vec2<f32>(1.0, 0.0), d.xz / max(len, 1e-6), len > 1e-6);
  let ahead = dot(q.xz, way);
  let aside = abs(q.x * way.y - q.z * way.x);
  let h = abs(u.followKeep.x);
  let toward = min(0.4, -u.followKeep.y / h) * max(0.0, h - ahead);
  let ground = u.followKeep.y + max(0.0, 0.4 * aside - u.followKeep.z) + 0.4 * max(0.0, ahead - h) + max(u.followKeep.z + min(toward, 0.0), toward);
  return max(side, ground - sign(u.followKeep.x) * q.y);
}
fn followAway(p : vec3<f32>) -> bool { return followGap(p) < 0.0; }
fn followEdge(p : vec3<f32>, span : f32) -> f32 {
  let g = followGap(p);
  return select(1.0 - smoothstep(0.0, 1.5, g / max(span, 1e-9)), 0.0, g < 0.0);
}


struct WireOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) world : vec3<f32>,
  @location(1) distanceFade : f32,
};

@vertex
fn vsWire(@location(0) position : vec3<f32>) -> WireOut {
  var out : WireOut;
  out.world = position;
  // cfg.xy are the fade thresholds. Structure edges are given values beyond any
  // scene, i.e. no fade; the ground's triangle grid needs one or it becomes a
  // white moire sheet past the distance where its cells stop resolving.
  out.distanceFade =
    1.0 - smoothstep(u.cfg.x, u.cfg.y, distance(position, u.camera.xyz));
  out.pos = u.viewProj * vec4<f32>(position - u.camera.xyz, 1.0);
  return out;
}

/**
 * Is this world position outside the distance bounds?
 *
 * A second copy of the mesh shader's function, because these are two separate
 * shader modules and WGSL has no include. They must stay identical: a cut that
 * removed a wall's faces and left its wireframe behind would read as a bug in the
 * geometry rather than as a cut.
 */
fn cullsAway(world : vec3<f32>) -> bool {
  if (u.cullCfg.x <= 0.0 && u.cullCfg.y <= 0.0) { return false; }
  var camDist = distance(world, u.camera.xyz);
  if (u.cullAxis.w > 0.5) { camDist = dot(world - u.camera.xyz, u.cullAxis.xyz); }
  if (u.cullCfg.x > 0.0 && camDist < u.cullCfg.x) { return true; }
  if (u.cullCfg.y > 0.0 && camDist > u.cullCfg.y) { return true; }
  return false;
}

@fragment
fn fsWire(in : WireOut) -> @location(0) vec4<f32> {
  var fade = in.distanceFade;
  if (fade <= 0.0) { discard; }
  if (cullsAway(in.world)) { discard; }
  if (cutAway(in.world)) {
    if (u.cutLo.w <= 0.0) { discard; }
    fade = fade * u.cutLo.w;
  }
  if (followAway(in.world)) { discard; }
  return vec4<f32>(u.tint.rgb, u.cfg.z * fade);
}

@vertex
fn vsWirePlant(
  @location(0) position : vec3<f32>,
  @location(5) row0 : vec4<f32>,
  @location(6) row1 : vec4<f32>,
  @location(7) row2 : vec4<f32>,
) -> WireOut {
  var out : WireOut;
  out.world = vec3<f32>(dot(row0.xyz, position) + row0.w, dot(row1.xyz, position) + row1.w, dot(row2.xyz, position) + row2.w);
  out.distanceFade = 1.0 - smoothstep(u.cfg.x, u.cfg.y, distance(out.world, u.camera.xyz));
  out.pos = u.viewProj * vec4<f32>(vec3<f32>(dot(row0.xyz, position) + (row0.w - u.camera.x), dot(row1.xyz, position) + (row1.w - u.camera.y), dot(row2.xyz, position) + (row2.w - u.camera.z)), 1.0);
  return out;
}

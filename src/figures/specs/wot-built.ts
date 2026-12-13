/**
 * Tanks that were built (prototypes and small series) and that World of Tanks
 * players drive most among those that drew a near relative's figure until
 * now: the high-tier ones first (Bat.-Chatillon 25 t, Object 268, Object 704,
 * T32, WZ-111, the T-10 prototype that the game calls IS-5, KV-13), then the
 * low tiers every new player starts in (Pz.Kpfw. I, TKS, Type 97 Te-Ke,
 * Marder II, Grille).
 *
 * Overall sizes are the published ones (Wikipedia's specification boxes, see
 * sources.md); where a source gives only the length with the gun, the hull's
 * length is estimated and says so. Turret shapes, wheel sizes and where the
 * casemate stands are judged from the vehicles' public photographs, never
 * from a game's model. The gun's reach is set so the length with the gun
 * forward is the published one.
 */

import type { GroundSpec, TurretSpec } from '../ground';
import type { Named, SpecSet } from './index';
import { hull, run, turret, TANKS } from './tanks';

const G: Named<GroundSpec> = {};

/** A turret whose bustle overhangs the deck: its underside rises from `from` back to its rear end `rear`, `lift` m up there. */
function bustle(t: TurretSpec, rear: number, from: number, lift: number): TurretSpec {
  const o = t.outline!;
  const front = Math.max(...o.plan.map((p) => p[0]));
  return { ...t, outline: { ...o, bottom: [[rear, lift], [from, 0], [front, 0]] } };
}

// T32: the M26's hull lengthened to seven road wheels a side under a large cast turret with the 90 mm T15E2 (L/73).
// Hull 7.07 m, 10.84 m with the gun, 3.77 m over the sand shields, 2.81 m over the cupola. The deck's height, the
// glacis, the belly at the M26's 0.44 m ground clearance, the track run's raised idler and sprocket and the turret's outline (reaching forward over the glacis to its
// mantlet, the roof highest over the ring) are fitted to the WT reference (estimates; before, a generic hull and cast
// turret stood the turret 0.4 m too far back).
G.t32 = {
  cls: 'heavy-tank', chassis: 'tracked', length: 7.07, width: 3.77, hullHeight: 1.67, roadWheels: 7, roadWheelRadius: 0.33, hull: 'tank',
  trackProfile: run(7.07, 1.05, [3.45, 0.8], [-3.5, 0.78], -2.6, 2.65),
  hullOutline: hull(7.07, 3.77, 1.67, 0.44, 1.6, 1.25, 0.05, 10),
  turret: bustle(turret(0.7, [[-2.335, 0.8], [-1.9, 1.15], [0.1, 1.3], [0.9, 1.1], [1.25, 0.75], [1.6, 0.5]], [[-2.335, 0.6], [-1.9, 0.76], [-1.15, 0.86], [-0.2, 0.91], [0.3, 0.81], [0.75, 0.71], [1, 0.6], [1.6, 0.4]], 3, 1.5), -2.335, -1.6, 0.3),
  guns: [{ mount: 'turret', length: 5.1, calibre: 0.09, muzzle: true, at: 0.45 }],
  cupola: true,
};

// Object 268: the T-10M's seven-wheeled hull with a big casemate set at the back and the 152 mm M-64 reaching forward
// over the whole hull. 9.1 m with the gun, 3.27 m wide, 2.675 m high; the T-10M's 7.04 m hull.
G['object-268'] = {
  cls: 'tank-destroyer', chassis: 'tracked', length: 7.04, width: 3.27, hullHeight: 1.4, roadWheels: 7, hull: 'tank',
  turret: { x: -1.1, length: 4.0, width: 3.1, height: 1.275, shape: 'casemate', slope: 0.12 },
  guns: [{ mount: 'turret', length: 4.6, calibre: 0.152, muzzle: true, at: 0.5 }],
};

// Object 704: the IS hull (six road wheels) under a low casemate with steeply sloped sides and front, the 152 mm
// ML-20SM (32 calibres) slightly right of the centre. 9.18 m with the gun, 3.07 m wide, 2.48 m high; IS hull 6.77 m.
G['object-704'] = {
  cls: 'tank-destroyer', chassis: 'tracked', length: 6.77, width: 3.07, hullHeight: 1.5, roadWheels: 6, hull: 'tank',
  turret: { x: 0.9, length: 3.7, width: 3.0, height: 0.98, shape: 'casemate', slope: 0.22, side: 0.1 },
  guns: [{ mount: 'turret', length: 3.65, calibre: 0.152, muzzle: true, at: 0.42 }],
};

// WZ-111: a Chinese heavy prototype with the IS-3's pointed nose and a low, wide cast turret, the 122 mm forward.
// 10.625 m with the gun, 3.3 m wide, 2.497 m high; hull length estimated 6.9 m, six road wheels a side.
G['wz-111'] = {
  cls: 'heavy-tank', chassis: 'tracked', length: 6.9, width: 3.3, hullHeight: 1.55, roadWheels: 6, roadWheelRadius: 0.3,
  trackProfile: run(6.7, 0.95, [3.35, 0.62], [-3.35, 0.6], -2.4, 2.4),
  hullOutline: { ...hull(6.9, 3.3, 1.55, 0.92, 2.2, 0.95, 0.3, 6), plan: [[-3.45, 1.55], [1.2, 1.65], [3.45, 0.25]] },
  turret: turret(0.1, [[-1.6, 0.55], [-1.3, 1.15], [-0.2, 1.4], [0.8, 1.25], [1.5, 0.7], [1.7, 0.35]], [[-1.6, 0.25], [-1.0, 0.62], [0.1, 0.95], [0.9, 0.78], [1.7, 0.3]], 2.2, 1.65),
  guns: [{ mount: 'turret', length: 5.25, calibre: 0.122, muzzle: true, at: 0.36 }],
};

// T-10 (Object 730, which World of Tanks calls IS-5): the T-10M's hull and turret with the first T-10's 122 mm D-25TA,
// a double-baffle brake and no fume extractor; 9.875 m with the gun (the T-10M 10.6 m).
G['t-10'] = { ...TANKS.ground!['t-10m'], guns: [{ mount: 'turret', length: 5.3, calibre: 0.122, muzzle: true, at: 0.33 }] };

// KV-13: a lighter "universal" tank on a shortened KV-1 running gear (five road wheels a side, estimated), a cast
// three-man turret with the 76 mm ZiS-5. 6.65 m with the gun, 2.8 m wide, 2.5 m high; hull estimated 5.9 m.
G['kv-13'] = {
  cls: 'medium-tank', chassis: 'tracked', length: 5.9, width: 2.8, hullHeight: 1.62, roadWheels: 5, hull: 'ww2',
  turret: { x: 0.45, length: 2.5, width: 1.95, height: 0.88, shape: 'cast' },
  guns: [{ mount: 'turret', length: 1.2, calibre: 0.076, at: 0.5 }],
};

// Bat.-Chatillon 25 t: a light 25-tonne medium on six double road wheels a side, the two-part oscillating turret near
// the middle with the 90 mm D.911 and its autoloader in the bustle. 5.67 m long, 3.16 m wide, 2.37 m high (Wikipedia's
// box, with the combat mass to the kilogram; tank-afv's rounded 5.8 x 3.1 x 2.5 m gives no source and is not used);
// the gun's reach past the hull estimated (about 2.2 m).
G['bat-chatillon-25t'] = {
  cls: 'mbt', chassis: 'tracked', length: 5.67, width: 3.16, hullHeight: 1.3, roadWheels: 6, roadWheelRadius: 0.29,
  trackProfile: run(5.55, 0.8, [2.78, 0.58], [-2.78, 0.55], -2.2, 2.2),
  hullOutline: hull(5.67, 3.16, 1.3, 0.75, 1.3, 0.9, 0.12, 6),
  turret: turret(-0.25, [[-1.7, 0.7], [-1.3, 0.95], [0.5, 1.15], [1.15, 0.75], [1.35, 0.45]], [[-1.7, 0.85], [-1.2, 1.02], [0.5, 1.0], [1.35, 0.5]], 6, 1.2),
  guns: [{ mount: 'turret', length: 3.3, calibre: 0.09, muzzle: true, at: 0.45 }],
};

// Pz.Kpfw. I: a small two-man tank on four road wheels a side with the trailing idler on the ground, the little
// turret off to the right with two machine guns. 4.02 x 2.06 m, 1.72 m high.
G['pz-i'] = {
  cls: 'light-tank', chassis: 'tracked', length: 4.02, width: 2.06, hullHeight: 1.15, roadWheels: 4, hull: 'ww2',
  turret: { x: 0.25, side: 0.22, length: 1.3, width: 1.15, height: 0.57, shape: 'sloped' },
  guns: [{ mount: 'turret', count: 2, length: 0.55, calibre: 0.008, spread: 0.18, at: 0.5 }],
};

// TKS: a two-man tankette without a turret, the crew under a low armoured box over the front, the gun (20 mm on the
// up-gunned ones) in its front plate; two bogies of two road wheels a side. 2.58 x 1.78 m, 1.32 m high.
G.tks = {
  cls: 'light-tank', chassis: 'tracked', length: 2.58, width: 1.78, hullHeight: 0.95, roadWheels: 4, hull: 'ww2',
  turret: { x: 0.35, length: 1.15, width: 1.45, height: 0.37, shape: 'casemate', slope: 0.15 },
  guns: [{ mount: 'turret', length: 0.85, calibre: 0.02, at: 0.5 }],
};

// Type 97 Te-Ke: a two-man tankette, longer than the Type 94, its small round turret with the 37 mm over the middle,
// four road wheels a side and the trailing idler. 3.68 x 1.8 m, 1.9 m high.
G['type-97-te-ke'] = {
  cls: 'light-tank', chassis: 'tracked', length: 3.68, width: 1.8, hullHeight: 1.3, roadWheels: 4, hull: 'ww2',
  turret: { x: 0.05, length: 1.15, width: 1.1, height: 0.6, shape: 'round' },
  guns: [{ mount: 'turret', length: 0.55, calibre: 0.037, at: 0.5 }],
};

// Marder II (Sd.Kfz. 131): the Pz.Kpfw. II hull (five road wheels) with the 7.5 cm Pak 40 behind a wide shield in an
// open compartment over the middle. 6.36 m with the gun, 2.28 m wide, 2.2 m high; the Pz.Kpfw. II's 4.81 m hull.
G['marder-ii'] = {
  cls: 'tank-destroyer', chassis: 'tracked', length: 4.81, width: 2.28, hullHeight: 1.3, roadWheels: 5, hull: 'ww2',
  turret: { x: -0.25, length: 2.0, width: 2.15, height: 0.9, shape: 'open' },
  guns: [{ mount: 'turret', length: 3.1, calibre: 0.075, muzzle: true, at: 0.6 }],
};

// Grille (Ausf. M): the 15 cm sIG 33 in a tall open box at the back of the Pz.Kpfw. 38(t)'s hull, the engine moved to
// the middle; four large road wheels a side. 4.95 x 2.15 m, 2.47 m high.
G.grille = {
  cls: 'sp-artillery', chassis: 'tracked', length: 4.95, width: 2.15, hullHeight: 1.3, roadWheels: 4, hull: 'ww2',
  turret: { x: -1.1, length: 2.3, width: 2.1, height: 1.17, shape: 'open' },
  guns: [{ mount: 'turret', length: 1.5, calibre: 0.15, at: 0.55, elevation: 0.12 }],
};

// VK 30.01 (H): Henschel's 1941 medium prototype, a Pz.Kpfw. IV-like box hull on seven overlapping road wheels a side
// with three return rollers, a boxy turret over the middle with the short 7.5 cm KwK 37 (L/24).
// 5.775 x 3.155 m, 2.575 m high (Wikipedia's box).
G['vk-3001h'] = {
  cls: 'medium-tank', chassis: 'tracked', length: 5.775, width: 3.155, hullHeight: 1.75, roadWheels: 7, roadWheelRadius: 0.33, hull: 'ww2',
  running: { wheels: [-2.1, -1.4, -0.7, 0, 0.7, 1.4, 2.1], rollers: [-1.4, 0, 1.4], interleave: 'overlap' },
  turret: { x: 0.15, length: 2.2, width: 1.95, height: 0.82, shape: 'box' },
  guns: [{ mount: 'turret', length: 1.2, calibre: 0.075, at: 0.45 }],
  cupola: true,
};

// VK 36.01 (H): the VK 30.01 (H) grown toward the Tiger, a longer hull with the Tiger's square front on seven
// overlapping road wheels a side; the 8.8 cm in a Tiger-like turret as the game carries it. No size is published for
// it: about 6.05 x 3.14 m and 2.7 m high, estimated between the VK 30.01 (H) and the Tiger.
G['vk-3601h'] = {
  cls: 'heavy-tank', chassis: 'tracked', length: 6.05, width: 3.14, hullHeight: 1.82, roadWheels: 7, roadWheelRadius: 0.38, hull: 'ww2',
  running: { wheels: [-2.25, -1.5, -0.75, 0, 0.75, 1.5, 2.25], rollers: [-1.5, 0, 1.5], interleave: 'overlap' },
  turret: { x: 0.05, length: 2.6, width: 2.2, height: 0.88, shape: 'box' },
  guns: [{ mount: 'turret', length: 3.6, calibre: 0.088, muzzle: true, at: 0.45 }],
  cupola: true,
};

// Covenanter (Cruiser Mk V, A13 Mk III): a very low cruiser on four big Christie road wheels a side, the flat
// lozenge-shaped turret with sloped faces and the 2-pounder. 5.79 x 2.62 m, 2.24 m high (Wikipedia's box).
G.covenanter = {
  cls: 'light-tank', chassis: 'tracked', length: 5.79, width: 2.62, hullHeight: 1.6, roadWheels: 4, roadWheelRadius: 0.4, hull: 'ww2',
  turret: { x: 0.25, length: 1.95, width: 1.75, height: 0.64, shape: 'sloped', slope: 0.3 },
  guns: [{ mount: 'turret', length: 1.5, calibre: 0.04, at: 0.5 }],
};

// Vickers Medium Mk II: the tall 1920s tank, its tracks running high round a narrow hull on many small road wheels,
// the round turret with the 3-pounder over the middle. 5.33 x 2.82 m, 2.69 m high (Wikipedia's box).
const VICKERS_MEDIUM: GroundSpec = {
  chassis: 'tracked', length: 5.33, width: 2.82, hullHeight: 2.0, roadWheels: 10, roadWheelRadius: 0.17, hull: 'ww2',
  trackProfile: run(5.3, 1.55, [2.65, 0.95], [-2.65, 0.9], -1.85, 1.75),
  turret: { x: -0.15, length: 1.55, width: 1.5, height: 0.69, shape: 'cylinder' },
  guns: [{ mount: 'turret', length: 1.05, calibre: 0.047, at: 0.5 }],
};
G['vickers-medium-ii'] = { cls: 'medium-tank', ...VICKERS_MEDIUM };
// Vickers Medium Mk III: the longer successor (three built) with two small machine-gun turrets ahead of the main one,
// which carries a radio bulge at the back. 6.55 x 2.67 m, 2.79 m high (Wikipedia's box).
G['vickers-medium-iii'] = {
  ...VICKERS_MEDIUM, cls: 'medium-tank', length: 6.55, width: 2.67, hullHeight: 2.05, roadWheels: 12,
  trackProfile: run(6.5, 1.55, [3.25, 0.95], [-3.25, 0.9], -2.4, 2.3),
  turret: { x: -0.35, length: 1.9, width: 1.6, height: 0.74, shape: 'cylinder' },
  turrets: [
    { x: 1.65, side: 0.55, length: 0.75, width: 0.75, height: 0.45, shape: 'cylinder' },
    { x: 1.65, side: -0.55, length: 0.75, width: 0.75, height: 0.45, shape: 'cylinder' },
  ],
  guns: [
    { mount: 'turret', length: 1.05, calibre: 0.047, at: 0.5 },
    { mount: 'turret', turret: 1, length: 0.5, calibre: 0.008, at: 0.5 },
    { mount: 'turret', turret: 2, length: 0.5, calibre: 0.008, at: 0.5 },
  ],
};

// FV601 Saladin: a 6x6 armoured car on three evenly spaced axles of big tyres, the low flat turret over the middle
// with the short 76 mm. Hull 4.93 m (5.28 m with the gun), 2.54 m wide, 2.39 m high (Wikipedia's box).
G.saladin = {
  cls: 'scout-car', chassis: 'wheeled', length: 4.93, width: 2.54, hullHeight: 1.72, axles: 3, axleAt: [0.62, 0, -0.62], wheelRadius: 0.54,
  turret: { x: -0.1, length: 1.9, width: 1.95, height: 0.67, shape: 'sloped' },
  guns: [{ mount: 'turret', length: 2.0, calibre: 0.076, at: 0.45 }],
  cupola: true,
};

// Sexton: the Canadian 25-pounder carrier on the Ram (later Grizzly) hull, three vertical-volute bogies of two road
// wheels a side, a tall open box over the middle with the gun just left of the centre and its muzzle brake.
// 6.12 x 2.72 m, 2.44 m high (Wikipedia's box); the gun's place after History of War.
G.sexton = {
  cls: 'sp-artillery', chassis: 'tracked', length: 6.12, width: 2.72, hullHeight: 1.65, roadWheels: 6, hull: 'ww2',
  turret: { x: 0.1, side: -0.25, length: 3.2, width: 2.6, height: 0.79, shape: 'open' },
  guns: [{ mount: 'turret', length: 1.7, calibre: 0.088, muzzle: true, at: 0.55, elevation: 0.08 }],
};

// M40 GMC: the 155 mm Long Tom on a widened M4A3 hull on horizontal-volute bogies (six double road wheels a side),
// the engine moved forward, the gun on an open platform at the back with a big spade. 9.1 m with the gun, 3.15 m wide,
// 2.7 m high (Wikipedia's box); hull length estimated 6.65 m.
G['m40-gmc'] = {
  cls: 'sp-artillery', chassis: 'tracked', length: 6.65, width: 3.15, hullHeight: 1.75, roadWheels: 6, hull: 'ww2', spade: true,
  turret: { x: -1.9, length: 1.8, width: 2.9, height: 0.85, shape: 'open' },
  guns: [{ mount: 'turret', length: 6.8, calibre: 0.155, at: 0.6, elevation: 0.08 }],
};

// SU-14 (SU-14-1, and the SU-14-2 the game calls the SU-14-Br2): a long T-35-derived hull on eight road wheels a side,
// the armoured box over the back half with the 152 mm Br-2 reaching far over the front. 3.2 m wide (ru Wikipedia); no
// length or height is published: hull about 9.7 m and 3.2 m high, estimated from the T-35's.
G['su-14'] = {
  cls: 'sp-artillery', chassis: 'tracked', length: 9.7, width: 3.2, hullHeight: 1.95, roadWheels: 8, hull: 'ww2',
  turret: { x: -1.9, length: 4.4, width: 3.1, height: 1.25, shape: 'casemate', slope: 0.05 },
  guns: [{ mount: 'turret', length: 6.2, calibre: 0.152, at: 0.6, elevation: 0.02 }],
};

// S-51: the 203 mm B-4 howitzer behind a tall shield over the front half of a turretless KV-1S hull (six road wheels a
// side), open above, the crew working it from the back. 9.35 m long, 3.35 m wide, 3.40 m high (Wikipedia's box); the KV hull's 6.75 m.
G['s-51'] = {
  cls: 'sp-artillery', chassis: 'tracked', length: 6.75, width: 3.35, hullHeight: 1.55, roadWheels: 6, hull: 'ww2',
  turret: { x: 0.3, length: 2.4, width: 2.6, height: 1.85, shape: 'open' },
  guns: [{ mount: 'turret', length: 4.5, calibre: 0.203, at: 0.55, elevation: 0.05 }],
};

// Object 430: the T-64's forerunner, a low hull on six small road wheels a side with three return rollers and a
// round, domed turret with the 100 mm. Hull 6.048 m (8.785 m with the gun), 3.12 m wide, 2.16 m high (ru Wikipedia).
G['object-430'] = {
  cls: 'mbt', chassis: 'tracked', length: 6.048, width: 3.12, hullHeight: 1.3, roadWheels: 6, roadWheelRadius: 0.3, hull: 'tank',
  running: { wheels: [-2.15, -1.29, -0.43, 0.43, 1.29, 2.15], rollers: [-1.3, 0, 1.3] },
  turret: { x: -0.1, length: 2.4, width: 2.3, height: 0.86, shape: 'round' },
  guns: [{ mount: 'turret', length: 4.65, calibre: 0.1, at: 0.4 }],
};

export const WOT_BUILT: SpecSet = { ground: G };

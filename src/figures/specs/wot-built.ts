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

import type { GroundSpec } from '../ground';
import type { Named, SpecSet } from './index';
import { hull, run, turret, TANKS } from './tanks';

const G: Named<GroundSpec> = {};

// T32: the M26's hull lengthened to seven road wheels a side under a large cast turret with the 90 mm T15E2 (L/73).
// Hull 7.07 m, 10.84 m with the gun, 3.77 m over the sand shields, 2.81 m over the cupola.
G.t32 = {
  cls: 'heavy-tank', chassis: 'tracked', length: 7.07, width: 3.77, hullHeight: 1.72, roadWheels: 7, hull: 'tank',
  turret: { x: 0.1, length: 3.5, width: 2.95, height: 0.98, shape: 'cast' },
  guns: [{ mount: 'turret', length: 5.4, calibre: 0.09, muzzle: true, at: 0.45 }],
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
// the middle with the 90 mm D.911 and its autoloader in the bustle. 5.67 m long, 3.16 m wide, 2.37 m high; the gun's
// reach past the hull estimated (about 2.2 m).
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

export const WOT_BUILT: SpecSet = { ground: G };

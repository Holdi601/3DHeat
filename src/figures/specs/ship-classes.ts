/**
 * Ships and boats by class, drawn from their own outlines: the hull from its
 * deck line (sheer, forecastle, quarterdeck) and its half-beam plan, the
 * superstructure, bridges, stacks and sails as bodies of their own, and on
 * them the builder's turrets, launchers, funnels, masts and radars where the
 * class has them.
 *
 * Length and beam are published values; deck heights, the blocks' sizes and
 * places are judged from the general shape of the real ship (estimates, not
 * traced from any drawing or game model). Coordinates: forward from the
 * ship's middle, out from the centre line, up from the waterline; metres.
 */

import type { Named, SpecSet } from './index';
import { defaultHull, type NavalSpec, type NavalTurret } from '../naval';
import { lerpPoly, type Outline, type P2 } from '../parts';

const N: Named<NavalSpec> = {};

/** A hull from its stations, bow to stern: forward position, deck height, half-beam. */
function hullOf(rows: [number, number, number][], round = 8): Outline {
  return { top: rows.map(([x, d]) => [x, d] as P2), bottom: rows.map(([x]) => [x, 0] as P2), plan: rows.map(([x, , w]) => [x, w] as P2), round, stations: 30 };
}

/** A block from x0 (front) back to x1, from z0 up to z1, `half` wide each side; its front raked back over `rake`, its back over `aft`. */
function blockOf(x0: number, x1: number, z0: number, z1: number, half: number, rake = 0, aft = 0, side?: number): Outline {
  const top: P2[] = [];
  if (rake > 0) top.push([x0, z0 + 0.05], [x0 - rake, z1]);
  else top.push([x0, z1]);
  if (aft > 0) top.push([x1 + aft, z1], [x1, z0 + 0.05]);
  else top.push([x1, z1]);
  return { top, bottom: [[x0, z0], [x1, z0]], plan: [[x0, half], [x1, half]], side, round: 10, stations: 4 };
}


// ---------------------------------------------------------------- a class from its layout

interface ShipO {
  cls: string;
  /** Length, beam, the main (or forecastle) deck's height, its rise to the bow. */
  L: number;
  B: number;
  fb: number;
  sheer?: number;
  /** A forecastle ending at this x, the deck stepping down this much aft of it. */
  fc?: [number, number];
  transom?: number;
  /**
   * The guns, one mount per word: x[,side]:barrels/calibre(mm)[^raised][b][m] - side mirrors it to both beams,
   * ^ raises it above the deck there (superfiring), b faces aft, m is a modern faceted mount.
   */
  guns?: string;
  /** Funnels: x, height above the deck, diameter fore and aft; its width across (default 0.8 of the diameter), rake (top aft per metre of height), cap band. */
  funnels?: [number, number, number, number?, number?, number?][];
  /** The funnels' rake for the whole class (top aft per metre of height), unless a funnel gives its own. */
  rake?: number;
  /** Superstructure blocks: front x, back x, top above the waterline, half-width, the front's rake. */
  blocks?: [number, number, number, number, number?][];
  /** Blocks standing on something (a platform, a director's tower, a gallery): front x, back x, bottom and top above the waterline, half-width, the front's rake. */
  raised?: [number, number, number, number, number, number?][];
  /** Masts: x, height above the deck; t a tripod, l a lattice; the height its foot stands on over the deck. */
  masts?: [number, number, ('t' | 'l' | 'p')?, number?][];
  /** Searchlight towers: x, the platform's height over the waterline. */
  sl?: [number, number][];
  /** Fire-control directors: x, the top of their pedestal over the waterline, half-width. */
  dirs?: [number, number, number?][];
  /** A deckhouse under every raised (superfiring) gun, the gun standing on its roof (default for destroyers, escorts and sloops). */
  house?: boolean;
  /** More guns (a secondary battery), added to `guns` by the class's aft parts. */
  guns2?: string;
  launchers?: NavalSpec['launchers'];
  radars?: NavalSpec['radars'];
  helideck?: boolean;
  /** The hull from its own stations, bow to stern (forward position, deck height, half-beam), in place of the default. */
  hull?: [number, number, number][];
  /** Blocks on one side only (front x, back x, top, half-width, side, the front's rake): a deckhouse or crane off the centre line. */
  oneSide?: [number, number, number, number, number, number?][];
  /** More bodies from outlines, mirrored when off the centre line. */
  extra?: Outline[];
  /** Anything else of the spec: decks, ducts, the hull kind. */
  more?: Partial<NavalSpec>;
  /** How round the hull's sections are (default 8, hard-chined; 3-4 a turtle-backed boat). */
  hullRound?: number;
  /** Missile launcher arms (Mk 13, Mk 26, Shtil, Osa-M): x, arms, raised over the deck, facing aft. */
  arms?: [number, number, number?, boolean?][];
  /** Torpedo tube mounts on the centre line aft of the funnels: how many, tubes in each. */
  tt?: [number, number];
  /** Where the first torpedo mount's tubes lie (their middle) and how far apart the mounts are (default 5 m aft of the funnels, 8 m apart). */
  ttAt?: [number, number];
}

/** The guns, one mount per word (see `ShipO.guns`), standing on the deck `deck(x)` over the freeboard `fb`. */
function gunsOf(guns: string | undefined, deck: (x: number) => number, fb: number): NavalTurret[] {
  const turrets: NavalTurret[] = [];
  for (const tok of (guns ?? '').split(/\s+/).filter(Boolean)) {
    const g = tok.match(/^(-?[\d.]+)(?:,(-?[\d.]+))?:(\d)\/(\d+)([bmose]*)(?:\^(-?[\d.]+))?([bmose]*)$/);
    if (!g) throw new Error(`bad gun ${tok}`);
    // The flags may stand before or after the raise.
    const m = [g[0], g[1], g[2], g[3], g[4], g[6], g[5] + g[7]];
    const x = +m[1];
    const n = +m[3];
    const cal = +m[4] / 1000;
    // A machine gun's or light cannon's tub is far smaller than a gunhouse.
    const size = cal < 0.05 ? 0.6 + cal * 40 + 0.2 * n : cal < 0.14 ? 2.6 + 0.6 * n : 3 + cal * 22 + (n - 1) * cal * 3;
    // s: a small open mount (a light gun or cannon); o: one side only, not mirrored; e: an enclosed single gunhouse
    // (the 5-inch/38); m: a modern faceted mount. Otherwise a single gun stands behind its shield and two or three in
    // a gunhouse.
    const small = m[6].includes('s');
    const kind: NavalTurret['kind'] = m[6].includes('m') ? 'mount' : cal >= 0.2 ? 'box' : small || cal < 0.05 ? 'round' : m[6].includes('e') ? 'mount' : n >= 2 ? 'box' : 'shield';
    // The gunhouse's height (estimates): a destroyer's or cruiser's about 2.5-3 m, a modern mount a little lower.
    const height = cal < 0.05 || cal >= 0.2 || small ? undefined : kind === 'mount' && !m[6].includes('e') ? 1.6 + cal * 6 : kind === 'shield' ? 1.9 + cal * 4 : 2.2 + cal * 5;
    const t: NavalTurret = { x, size: small ? 0.6 + cal * 12 : size, barrels: n, length: small ? 1 + cal * 40 : cal * 50, calibre: cal, up: deck(x) - fb + (m[5] ? +m[5] : 0), back: m[6].includes('b'), kind, height };
    if (m[2] && !m[6].includes('o')) for (const sd of [-1, 1]) turrets.push({ ...t, side: sd * +m[2] });
    else turrets.push(m[2] ? { ...t, side: +m[2] } : t);
  }
  return turrets;
}

/** The barbette under each raised (superfiring) gun, from the deck up to the gunhouse, so no turret floats. */
function barbettes(turrets: NavalTurret[], deck: (x: number) => number, fb: number): Outline[] {
  const out: Outline[] = [];
  for (const t of turrets) {
    const base = deck(t.x);
    const top = fb + (t.up ?? 0);
    if (top - base < 0.3) continue;
    const r = t.size * 0.42;
    out.push({ top: [[t.x + r, top], [t.x - r, top]], bottom: [[t.x + r, base - 0.2], [t.x - r, base - 0.2]], plan: [[t.x + r, 0.1], [t.x + r * 0.7, r * 0.71], [t.x, r], [t.x - r * 0.7, r * 0.71], [t.x - r, 0.1]], round: 10, side: t.side, stations: 6 });
  }
  return out;
}

/** A crane's jib or a boom: a thin beam from (x0, z0) to (x1, z1). */
function jib(x0: number, z0: number, x1: number, z1: number): Outline {
  return { top: [[x0, z0 + 0.35], [x1, z1 + 0.35]], bottom: [[x0, z0], [x1, z1]], plan: [[x0, 0.25], [x1, 0.25]], round: 4, stations: 2 };
}

/** A searchlight tower: its pedestal from the deck `z0` up, the platform round it at `z`, the light on it. */
function slOf(x: number, z0: number, z: number): Outline[] {
  return [blockOf(x + 0.5, x - 0.5, z0, z, 0.5), blockOf(x + 1.6, x - 1.6, z - 0.3, z, 1.6), blockOf(x + 0.6, x - 0.6, z, z + 1.1, 0.55)];
}

/** A fire-control director on its pedestal from `z0` to `z`: the hood, the rangefinder's arms across it. */
function dirOf(x: number, z0: number, z: number, w = 1.3): Outline[] {
  return [blockOf(x + 0.7, x - 0.7, z0, z, 0.7), blockOf(x + w, x - w, z, z + w * 1.3, w, w * 0.3), blockOf(x + 0.4, x - 0.4, z + w * 0.5, z + w * 0.9, w * 2.6)];
}

/** Classes whose superfiring guns stand on a deckhouse rather than a barbette. */
const HOUSED = new Set(['destroyer', 'frigate', 'sloop', 'minelayer', 'corvette', 'torpedo-boat', 'patrol-ship', 'minesweeper']);

function ship(o: ShipO): NavalSpec & { cls: string } {
  const base: NavalSpec = { length: o.L, beam: o.B, freeboard: o.fb, sheer: o.sheer, forecastle: o.fc ? { x: o.fc[0], step: o.fc[1] } : undefined, transom: o.transom };
  const hull = o.hull ? hullOf(o.hull, o.hullRound) : defaultHull(base);
  const deck = (x: number) => lerpPoly(hull.top, x);
  const turrets = gunsOf(o.guns, deck, o.fb);
  const houses: Outline[] = [];
  if (o.house ?? HOUSED.has(o.cls)) {
    // The deckhouse under a superfiring gun, running from it toward the ship's middle.
    for (const t of turrets) {
      const top = o.fb + (t.up ?? 0);
      if (t.calibre < 0.07 || t.size < 1.5 || top - deck(t.x) < 1.2 || t.side) continue;
      const r = t.size * 0.6;
      const [x0, x1] = t.x > 0 ? [t.x + r, t.x - r * 2.2] : [t.x + r * 2.2, t.x - r];
      houses.push(blockOf(x0, x1, Math.min(deck(x0), deck(x1)) - 0.2, top, Math.max(r * 0.95, o.B * 0.2)));
    }
  }
  if (o.tt) {
    // The mounts stand aft of the funnels, one behind the other; the tubes lie over their mount.
    const fx = o.ttAt ? o.ttAt[0] : o.funnels?.length ? Math.min(...o.funnels.map(([x]) => x)) - 5 : 0;
    const step = o.ttAt?.[1] ?? 8;
    for (let i = 0; i < o.tt[0]; i++) {
      const x = fx - step * i;
      turrets.push({ x: x - 3.4, size: 1.2 + o.tt[1] * 0.25, barrels: o.tt[1], length: 7, calibre: 0.27, kind: 'mount', up: deck(x) - o.fb });
    }
    // A destroyer's searchlight tower stands between its first two torpedo mounts.
    if (o.tt[0] >= 2 && !o.sl && o.cls === 'destroyer') {
      const x = fx - step / 2;
      houses.push(...slOf(x, deck(x) - 0.2, deck(x) + 4.2));
    }
  }
  for (const [x, n, up, back] of o.arms ?? []) turrets.push({ x, size: 2.6, barrels: n, length: 4.4, calibre: 0.3, kind: 'mount', up: deck(x) - o.fb + (up ?? 0), back });
  return {
    cls: o.cls, ...base,
    ...(o.hull ? { hullOutline: hull } : {}),
    bodies: [
      ...(o.blocks ?? []).map(([x0, x1, z1, half, rake]) => blockOf(x0, x1, Math.min(deck(x0), deck(x1)) - 0.2, z1, half, rake ?? 0)),
      ...(o.raised ?? []).map(([x0, x1, z0, z1, half, rake]) => blockOf(x0, x1, z0, z1, half, rake ?? 0)),
      // A funnel aft of a forecastle break stands on a casing up from the lower deck.
      ...(o.funnels ?? []).filter(([x]) => deck(x) < o.fb - 0.1).map(([x, , d]) => blockOf(x + d * 0.6, x - d * 0.6, deck(x) - 0.2, o.fb + 0.1, d * 0.6)),
      ...houses,
      ...(o.sl ?? []).flatMap(([x, z]) => slOf(x, deck(x) - 0.2, z)),
      ...(o.dirs ?? []).flatMap(([x, z, w]) => dirOf(x, Math.min(deck(x) - 0.2, z - 2), z, w)),
      ...(o.extra ?? []),
    ],
    oneSide: (o.oneSide ?? []).map(([x0, x1, z1, half, side, rake]) => blockOf(x0, x1, Math.min(deck(x0), deck(x1)) - 0.2, z1, half, rake ?? 0, 0, side)),
    funnels: (o.funnels ?? []).map(([x, h, d, w, rake, cap]) => ({ x, height: h + deck(x) - o.fb, diameter: d, width: w ?? d * 0.8, rake: rake ?? o.rake, cap })),
    // A mast stands on the deck where it is (a quarterdeck lower than the freeboard), its height over that deck.
    masts: (o.masts ?? []).map(([x, h, kind, foot]) => ({ x, height: h + deck(x) - o.fb, kind: kind === 't' ? ('tripod' as const) : kind === 'l' ? ('lattice' as const) : undefined, base: deck(x) - o.fb + (foot ?? 0) })),
    turrets, launchers: o.launchers?.map((l) => ({ ...l, up: (l.up ?? 0) + deck(l.x) - o.fb })), radars: o.radars, helideck: o.helideck,
    ...o.more,
  };
}

// ---------------------------------------------------------------- modern warships

// Arleigh Burke (Flight IIA): a flared, sheered flush-deck hull; the tall forward deckhouse with its four SPY-1 faces
// and raked bridge; two square stacks; the aft deckhouse with the twin hangars; the raked mast; the 5-inch gun and
// the VLS fore and aft (155.3 x 20.1 m).
N['arleigh-burke'] = {
  cls: 'destroyer', length: 155.3, beam: 20.1, freeboard: 7.2,
  hullOutline: hullOf([[77.65, 9.5, 0.2], [70, 9.0, 3.5], [55, 8.3, 7.8], [35, 7.6, 9.8], [0, 7.2, 10.05], [-45, 6.8, 9.8], [-70, 6.4, 8.6], [-77.65, 6.3, 7.4]]),
  bodies: [blockOf(36, 4, 7.0, 15.5, 7.0, 3.5), blockOf(31, 15, 15.5, 19.5, 5.2, 2), blockOf(6, -1, 7.0, 21, 2.6, 0, 1.2), blockOf(-13, -20, 6.8, 19.5, 2.6, 0, 1.2), blockOf(4, -8, 7.0, 11, 4.2), blockOf(-6, -48, 6.8, 14.5, 7.0, 1.5)],
  turrets: [{ x: 58, size: 4.5, barrels: 1, length: 7, calibre: 0.127, kind: 'mount' }],
  // The tripod mast stepped on the deckhouse behind the bridge, raked aft (about 14 degrees, from photos).
  masts: [{ x: 13, height: 26, kind: 'tripod', base: 8.3, rake: 0.25 }],
  // The cells flush with the deck where it is (it rises to the bow and falls to the stern).
  launchers: [{ x: 46, length: 13, width: 8, up: 0.78 }, { x: -56, length: 10, width: 8, up: -0.58 }],
  radars: [{ x: 24, up: 9, kind: 'faces', size: 4 }],
  helideck: true,
};

// ---------------------------------------------------------------- Second World War

// Fletcher: a long flush-deck destroyer with sheer forward, the bridge, two raked funnels, five single 5-inch mounts
// (two forward, the third on the aft deckhouse, two aft) (114.8 x 12.0 m).
N['fletcher'] = ship({
  cls: 'destroyer', L: 114.8, B: 12.0, fb: 5.3,
  hull: [[57.4, 7.6, 0.15], [50, 7.0, 2.6], [35, 6.0, 5.4], [10, 5.3, 6.0], [-30, 5.0, 5.8], [-50, 4.9, 4.8], [-57.4, 5.0, 3.8]],
  guns: '41:1/127e 34:1/127e^2.2 -21:1/127e^2.9b -33:1/127e^1.5b -45:1/127eb 18,4:2/40s^3 -26,3:2/40s^1.6',
  funnels: [[11, 8.5, 3.0, 2.6, 0.08, 0.4], [-3, 8.0, 3.0, 2.6, 0.08, 0.4]],
  blocks: [[31, 21, 12.5, 3.6, 1.5], [28, 23, 14.3, 2.4], [-16, -38, 6.4, 3.2]],
  dirs: [[25, 16.6, 1.5]],
  masts: [[20, 18]],
  tt: [2, 5], ttAt: [4, 13],
});
// Bismarck: the Atlantic bow with its sheer, four twin 38 cm turrets (Anton and Bruno forward, Caesar and Dora aft),
// the tall forward tower, the single big funnel, the aft superstructure, six twin 15 cm turrets on the sides
// (251 x 36 m). Deck line, turret places and heights, tower, funnel, aft superstructure and masts from the ONI 204
// Tirpitz profile with its height scale (sources.md).
N['bismarck-battleship'] = {
  cls: 'battleship', length: 251, beam: 36, freeboard: 7.1,
  hullOutline: hullOf([[125.5, 9.6, 0.3], [115, 9.0, 6.5], [95, 8.1, 14.5], [70, 7.4, 17.5], [0, 7.1, 18], [-70, 7.0, 17.5], [-105, 6.9, 13.5], [-125.5, 6.8, 8.0]]),
  bodies: [blockOf(39, 9, 7, 19.5, 8, 2), blockOf(27, 19, 19.5, 23, 5, 2), blockOf(18, 12, 23, 31.2, 3), blockOf(-15, -48, 7, 16.2, 7.5, 0, 2), blockOf(-19, -30, 16.2, 22, 3.5), blockOf(-34.5, -37.5, 16.2, 26.8, 1.5)],
  funnels: [{ x: 0.5, height: 19.9, diameter: 10 }],
  masts: [{ x: 7.6, height: 34 }, { x: -19.9, height: 40 }],
  turrets: [
    { x: 64.5, size: 14, barrels: 2, length: 20, calibre: 0.38, kind: 'box' }, { x: 48.5, size: 14, barrels: 2, length: 20, calibre: 0.38, up: 4, kind: 'box' },
    { x: -57, size: 14, barrels: 2, length: 20, calibre: 0.38, up: 4, back: true, kind: 'box' }, { x: -73.5, size: 14, barrels: 2, length: 20, calibre: 0.38, back: true, kind: 'box' },
    ...[30, 12, -6].flatMap((x) => [-1, 1].map((s) => ({ x, size: 6, barrels: 2, length: 8, calibre: 0.15, up: 3, side: s * 11, kind: 'box' as const, back: x < 0 }))),
  ],
};

// Yamato: the long sheered hull with its dip amidships, three triple 46 cm turrets (two forward, one aft), the
// stepped tower bridge, the strongly raked funnel, triple 15.5 cm turrets fore and aft of the superstructure (263 x 38.9 m).
N['yamato'] = {
  cls: 'battleship', length: 263, beam: 38.9, freeboard: 10,
  hullOutline: hullOf([[131.5, 17.0, 0.3], [115, 14.5, 8.5], [95, 12.0, 16.5], [60, 10.5, 19.4], [0, 10.0, 19.45], [-60, 9.5, 19.0], [-100, 8.6, 15.0], [-131.5, 8.6, 9.0]]),
  bodies: [blockOf(32, 6, 10, 24, 9.5), blockOf(28, 12, 24, 36, 5.5, 2), blockOf(24, 15, 36, 44, 3.2), blockOf(-16, -40, 10, 18, 7)],
  funnels: [{ x: -2, height: 17, diameter: 11 }],
  masts: [{ x: -24, height: 28 }],
  turrets: [
    { x: 70, size: 15, barrels: 3, length: 21, calibre: 0.46, kind: 'box' }, { x: 51, size: 15, barrels: 3, length: 21, calibre: 0.46, up: 4, kind: 'box' },
    { x: -62, size: 15, barrels: 3, length: 21, calibre: 0.46, back: true, kind: 'box' },
    { x: 36, size: 8, barrels: 3, length: 10, calibre: 0.155, up: 9, kind: 'box' }, { x: -44, size: 8, barrels: 3, length: 10, calibre: 0.155, up: 4, back: true, kind: 'box' },
  ],
};

// ---------------------------------------------------------------- submarines

// Kilo: a blunt teardrop hull awash, the long low sail well forward, the cruciform stern planes (73.8 x 9.9 m).
N['kilo-submarine'] = {
  cls: 'submarine', length: 73.8, beam: 9.9, freeboard: 0, hull: 'submarine',
  hullOutline: { top: [[36.9, 0], [35.5, 2.5], [30, 3.6], [10, 4.0], [-15, 3.8], [-30, 2.2], [-36.9, 0.2]], bottom: [[36.9, 0], [35.5, -2.5], [30, -4.4], [0, -4.95], [-20, -4.0], [-36.9, -0.2]], plan: [[36.9, 0.1], [35.5, 2.7], [30, 4.3], [5, 4.95], [-15, 4.2], [-36.9, 0.15]], round: 2.2, stations: 24 },
  bodies: [
    { top: [[14.5, 4.2], [13.5, 8.6], [5.5, 9.2], [4.0, 4.0]], bottom: [[14.5, 3.8], [4.0, 3.8]], plan: [[14.5, 0.3], [12.5, 1.4], [6, 1.3], [4.0, 0.3]], round: 3, stations: 8 },
    { top: [[-31, 0.15], [-35.5, 0.15]], bottom: [[-31, -0.15], [-35.5, -0.15]], plan: [[-31, 1.5], [-33, 3.8], [-35.5, 3.8]], round: 4, stations: 4 },
    { top: [[-31, 0.5], [-33, 4.6], [-35.5, 4.6]], bottom: [[-31, -0.5], [-33, -4.4], [-35.5, -4.4]], plan: [[-31, 0.15], [-35.5, 0.15]], round: 4, stations: 4 },
  ],
};

// Type VIIC: the narrow pressure hull under its flat casing deck, the conning tower with the "Wintergarten" aft,
// the 88 mm deck gun forward of it, the bow planes (67.1 x 6.2 m).
N['type-viic'] = {
  cls: 'submarine', length: 67.1, beam: 6.2, freeboard: 2.6, hull: 'submarine',
  hullOutline: { top: [[33.55, 1.0], [30, 2.4], [20, 2.6], [-20, 2.5], [-30, 2.0], [-33.55, 1.2]], bottom: [[33.55, 0.6], [30, -1.5], [10, -3.0], [-20, -2.8], [-33.55, 0.2]], plan: [[33.55, 0.1], [28, 1.8], [10, 3.1], [-15, 3.0], [-33.55, 0.2]], round: 3, stations: 24 },
  bodies: [
    { top: [[4.5, 2.6], [3.5, 6.2], [-3.0, 6.0], [-5.0, 3.6], [-6.5, 3.6], [-7.0, 2.6]], bottom: [[4.5, 2.4], [-7.0, 2.4]], plan: [[4.5, 0.4], [3.0, 1.0], [-3.0, 1.1], [-7.0, 0.5]], round: 3, stations: 10 },
    { top: [[29, 0.6], [27, 0.6]], bottom: [[29, 0.45], [27, 0.45]], plan: [[29, 3.4], [27, 3.6]], round: 4, stations: 2 },
  ],
  turrets: [{ x: 10, size: 1.2, barrels: 1, length: 3.5, calibre: 0.088, kind: 'mount' }],
};

// ---------------------------------------------------------------- battleships and battlecruisers by class
// Layouts (turrets fore, amidships, aft; superfiring; wing turrets), funnels, towers and masts by class; main
// dimensions published, heights and places estimates.
// Where a class is measured on Jane's Fighting Ships 1914, its heights stand over the real waterline, 1.7 m above the
// hull's drawn foot: the drawings end the hull at the belt's lower edge (the Arkansas page's published heights of the
// guns above water put the waterline there).

const S: Record<string, Parameters<typeof ship>[0]> = {
  // United States.
  // Delaware from Jane's Fighting Ships 1914 (profile and plan): the forecastle 8.3 m to C, the quarterdeck 5 m with D and E
  // level; the cage mainmast between the funnels.
  'delaware': { cls: 'battleship', L: 158.2, B: 26.0, fb: 8.3, fc: [-30, 3.3], guns: '49.1:2/305 38.1:2/305^2.4 -15.7:2/305b -41.8:2/305b -54.4:2/305b', funnels: [[16, 15.4, 5], [-3.5, 15.4, 5.1]], blocks: [[31, 25.7, 11.3, 5]], raised: [[29.9, 25.7, 11.3, 16.9, 3]], masts: [[22.6, 33.8, 'l'], [4.2, 33.8, 'l']] },
  // Wyoming: the turrets' places and roofs and the deck's rise to the bow from Jane's Fighting Ships 1914 (profile and
  // plan); the single funnel of the 1920s oil-firing refit, the cage foremast and the tripod mainmast as FM 30-50 (1941)
  // draws Arkansas.
  'wyoming': { cls: 'battleship', L: 171.3, B: 28.4, fb: 6.2, sheer: 3, guns: '54.8:2/305^-1.9 43.5:2/305^2.7 -10.4:2/305^3.5b -22.5:2/305^-0.6b -41:2/305^3.5b -52.8:2/305^0.5b', funnels: [[12.7, 16.5, 5.5]], blocks: [[40, 28, 22, 6, 1]], masts: [[28.4, 31.8], [-36.3, 30.3]] },
  // New York, Nevada, New Mexico, Pennsylvania (1941): turret places (and Nevada's masts and funnel) measured on the FM 30-50
  // (1941) plans and profiles, scaled by the overall length (sources.md).
  'new-york': { cls: 'battleship', L: 174.7, B: 29.1, fb: 8, guns: '49.2:2/356 35.6:2/356^2.5 -19.4:2/356b -40.8:2/356^2.5b -53.3:2/356b', funnels: [[2.5, 14, 6]], blocks: [[26.2, 15.7, 22, 6, 1]], masts: [[19.8, 34], [-5.3, 28]] },
  'nevada': { cls: 'battleship', L: 177.7, B: 32.9, fb: 8, guns: '54.6:3/356 42.7:2/356^2.5 -43.2:2/356^2.5b -54.8:3/356b', funnels: [[5.8, 14, 6]], blocks: [[23, 12, 24, 6, 1]], masts: [[15.4, 34], [-19, 28]] },
  'pennsylvania': { cls: 'battleship', L: 185.4, B: 32.4, fb: 8, guns: '61.6:3/356 51.8:3/356^2.5 -44.1:3/356^2.5b -55:3/356b', funnels: [[4, 14, 6]], blocks: [[38, 24, 24, 6, 1], [-14, -24, 18, 5]], masts: [[30, 36], [-16, 30]] },
  'tennessee': { cls: 'battleship', L: 190.3, B: 34.8, fb: 8, guns: '64:3/356 51:3/356^2.5 -52:3/356^2.5b -65:3/356b 20,13:2/127^3 2,13:2/127^3', funnels: [[0, 14, 7]], blocks: [[36, 14, 24, 8, 1], [34, 22, 32, 4]], masts: [[26, 36]] },
  'new-mexico': { cls: 'battleship', L: 190.2, B: 32.4, fb: 8, guns: '60.2:3/356 47.8:3/356^2.5 -42.2:3/356^2.5b -55.1:3/356b', funnels: [[6.7, 14, 6]], blocks: [[40, 20, 16, 7, 1], [38, 28, 30, 4.5, 1]], masts: [[-18, 26]] },
  // Colorado (1941): turrets, conning tower and bridge, the funnel and the cage masts measured on the FM 30-50 (1941) plan and
  // profile, scaled by the overall length (sources.md): the forward turrets sit well back from the bow, the funnel aft of the middle.
  'colorado': { cls: 'battleship', L: 190.2, B: 29.7, fb: 8, guns: '43.6:2/406 29.7:2/406^2.5 -38.7:2/406^2.5b -52.8:2/406b', funnels: [[-18, 12.5, 6]], blocks: [[20.5, 4.4, 23.2, 6, 1]], masts: [[9, 29], [-28.5, 27.4]] },
  'north-carolina': { cls: 'battleship', L: 222.1, B: 33.0, fb: 9, sheer: 4, guns: '62:3/406 46:3/406^3 -55:3/406b 18,12:2/127^3 2,12:2/127^3 -14,12:2/127^3b', funnels: [[6, 12, 7], [-10, 12, 7]], blocks: [[34, 12, 28, 8, 2], [30, 18, 38, 3.5]], masts: [[-4, 30]] },
  'south-dakota': { cls: 'battleship', L: 207.3, B: 33.0, fb: 9, sheer: 4, guns: '56:3/406 41:3/406^3 -52:3/406b 16,12:2/127^3 2,12:2/127^3 -12,12:2/127^3b', funnels: [[4, 13, 9]], blocks: [[30, 8, 28, 9, 2], [26, 16, 38, 3.5]], masts: [[-6, 26]] },
  'iowa': { cls: 'battleship', L: 270.4, B: 33.0, fb: 9, sheer: 6, guns: '78:3/406 61:3/406^3 -72:3/406b 26,12:2/127^3 10,12:2/127^3 -8,12:2/127^3b', funnels: [[8, 12, 7], [-14, 12, 7]], blocks: [[44, 18, 30, 8, 2], [38, 26, 40, 3.5], [-20, -36, 18, 5]], masts: [[0, 32]] },
  'alaska': { cls: 'battlecruiser', L: 246.4, B: 27.8, fb: 9, sheer: 5, guns: '70:3/305 55:3/305^3 -64:3/305b 24,10:2/127^3 -24,10:2/127^3b', funnels: [[0, 12, 7]], blocks: [[36, 14, 26, 7, 2], [32, 20, 34, 3]], masts: [[-8, 28]] },
  // Germany.
  // Nassau from Jane's Fighting Ships 1914 (profile and plan): the hull side 7.7 m, the turrets' roofs 8.8-9.3 m; the two
  // funnels abreast amidships (one in profile; their spacing an estimate); pole masts 38.3 m over the waterline.
  'nassau': { cls: 'battleship', L: 146.1, B: 26.9, fb: 7.7, guns: '36.7:2/280^-2 -36.7:2/280^-2b 12.2,8:2/280^-2.5 -11.2,8:2/280^-2.5b', blocks: [[30.9, 14.3, 11.9, 5]], raised: [[28, 19, 11.9, 16, 3.5]], masts: [[21, 31.1], [-24.8, 31.1]], more: { funnels: [{ x: 0.3, height: 12.1, diameter: 5, width: 4, side: 2.6 }, { x: 0.3, height: 12.1, diameter: 5, width: 4, side: -2.6 }] } },
  // Helgoland from Jane's Fighting Ships 1914 (profile and plan): the deck 7.2 m, 3.7 m aft of Y; A and Y on the centre line, the
  // wing pairs abreast fore and aft of the three close funnels; pole masts 51.3 m over the waterline.
  'helgoland': { cls: 'battleship', L: 167.2, B: 28.5, fb: 7.2, fc: [-44, 3.5], guns: '50.9:2/305^0.4 -41:2/305^-0.9b 25.5,9:2/305^-0.3 -14.5,9:2/305^-0.3b', funnels: [[13, 15.3, 4.4], [5.1, 15.3, 4.4], [-3.2, 15.3, 4.2]], blocks: [[42.9, 32.4, 14.7, 4.5]], masts: [[34.1, 43.8], [-24, 44.5]] },
  // Kaiser from Jane's Fighting Ships 1914 (profile and plan): the forward deck 6.9 m, the battery deck amidships 8.2 m,
  // the quarterdeck 5.4 m; A, the wing turrets en echelon, C on the battery deck, D on the quarterdeck.
  'kaiser': { cls: 'battleship', L: 172.4, B: 29.0, fb: 6.9, fc: [-40, 1.5], guns: '44.4:2/305^1.3 13.7,8.4:2/305^1.3o 0.8,-8.4:2/305^1.3o -32.5:2/305^1.3b -44.6:2/305b', funnels: [[27, 15.2, 4.7], [-10.3, 15.4, 4.8]], blocks: [[40, -40, 8.2, 12.5], [39, 22, 10.9, 5]], raised: [[37.5, 29, 10.9, 13.9, 4]], masts: [[33, 39.4], [-16.4, 39.4]] },
  // Konig: the turrets' places and the superstructures' ends from the plan in Jane's Fighting Ships 1914 (marked
  // approximate there); funnels and masts estimates.
  'konig': { cls: 'battleship', L: 175.4, B: 29.5, fb: 8, guns: '49.3:2/305 35.8:2/305^2.5 -2.9:2/305 -38.4:2/305^2.5b -51:2/305b', funnels: [[18, 14, 5], [8, 14, 5]], blocks: [[29, 17.3, 18, 5, 1]], masts: [[27, 26], [-22, 22]] },
  // Von der Tann from Jane's Fighting Ships 1914 (profile and plan): the forecastle 7.3 m to the fore funnel, 5.9 m aft of
  // it; the wing turrets en echelon, the tall pole masts.
  'von-der-tann': { cls: 'battlecruiser', L: 171.7, B: 26.6, fb: 7.3, fc: [31, 1.4], guns: '51.2:2/280 7.6,8.2:2/280o -14.6,-8.8:2/280o -46.2:2/280b', funnels: [[27.5, 11.1, 5.1], [-3.5, 11.1, 5.5]], blocks: [[44.6, 31.4, 11.2, 5]], raised: [[41, 31.4, 11.2, 15.6, 4]], masts: [[32.8, 54], [-29.9, 53.4]] },
  // Derfflinger from Jane's Fighting Ships 1914 (profile and plan): flush deck 7.8 m, A and B forward, C and D aft, the
  // two funnels and the pole masts as built.
  'derfflinger': { cls: 'battlecruiser', L: 210.4, B: 29.0, fb: 7.8, guns: '53.3:2/305 42.1:2/305^2.8 -36:2/305^0.3b -62:2/305^-1.5b', funnels: [[17.2, 14.3, 6.6], [-15, 14.6, 6.8]], blocks: [[39, 13.4, 10, 6]], raised: [[33, 20.5, 10, 18.3, 4]], masts: [[27.6, 44.4], [-23.3, 44.4]] },
  'mackensen': { cls: 'battlecruiser', L: 223.0, B: 30.4, fb: 8, sheer: 4, guns: '80:2/350 67:2/350^2.5 -58:2/350^2.5b -72:2/350b', funnels: [[22, 14, 6], [4, 14, 6]], blocks: [[50, 36, 20, 6, 1]], masts: [[44, 28], [-14, 24]] },
  'ersatz-yorck': { cls: 'battlecruiser', L: 227.8, B: 30.4, fb: 8, sheer: 4, guns: '80:2/380 67:2/380^2.5 -60:2/380^2.5b -74:2/380b', funnels: [[10, 15, 8]], blocks: [[48, 34, 22, 6, 1]], masts: [[42, 28], [-14, 24]] },
  'bayern': { cls: 'battleship', L: 180.0, B: 30.0, fb: 8, guns: '63:2/380 51:2/380^2.5 -50:2/380^2.5b -63:2/380b', funnels: [[12, 14, 6], [2, 14, 6]], blocks: [[38, 26, 20, 6, 1]], masts: [[32, 30], [-18, 22]] },
  // Scharnhorst (and Gneisenau re-gunned): the deck line with its Atlantic bow, turret places, tower, funnel, aft
  // superstructure and masts from the ONI 204 profile with its height scale (sources.md).
  'scharnhorst': { cls: 'battleship', L: 235.0, B: 30.0, fb: 5.6, hull: [[117.5, 8.5, 0.45], [108.1, 7.9, 5.25], [89.3, 6.7, 10.5], [51.7, 5.8, 14.55], [23.5, 5.6, 15], [-65.8, 5.6, 15], [-101, 5.5, 12.75], [-117.5, 5.4, 8.25]], guns: '53.7:3/283 38.5:3/283^3 -62.3:3/283b 28,10:2/150^3 12,10:2/150^3 -30,10:1/150^3b', funnels: [[-7, 16.3, 8.5]], blocks: [[30.9, 5.4, 13.2, 8.8, 2]], raised: [[18.5, 6.2, 13.2, 28.3, 3.5]], masts: [[6, 30.4]] },
  'gneisenau-380': { cls: 'battleship', L: 235.0, B: 30.0, fb: 5.6, hull: [[117.5, 8.5, 0.45], [108.1, 7.9, 5.25], [89.3, 6.7, 10.5], [51.7, 5.8, 14.55], [23.5, 5.6, 15], [-65.8, 5.6, 15], [-101, 5.5, 12.75], [-117.5, 5.4, 8.25]], guns: '53.7:2/380 38.5:2/380^3 -62.3:2/380b 28,10:2/150^3 12,10:2/150^3 -30,10:1/150^3b', funnels: [[-7, 16.3, 8.5]], blocks: [[30.9, 5.4, 13.2, 8.8, 2]], raised: [[18.5, 6.2, 13.2, 28.3, 3.5]], masts: [[6, 30.4]] },
  // Russia and the Soviet Union.
  // Gangut from Jane's Fighting Ships 1914 (profile and plan): four triple turrets on the centre line on a flush deck 6 m,
  // the two funnels and pole masts as built (topmasts 48.3 and 42.3 m over the waterline).
  'gangut': { cls: 'battleship', L: 181.2, B: 26.9, fb: 6, sheer: 0.5, guns: '57.5:3/305 17.3:3/305 -12.8:3/305b -54:3/305b', funnels: [[37.1, 14.3, 5.2], [3.7, 14.3, 6.1]], blocks: [[48.8, 39.7, 13.5, 4.5]], masts: [[41.7, 42.7], [-40.1, 36.2]] },
  'imperatritsa-mariya': { cls: 'battleship', L: 168.0, B: 27.4, fb: 7, guns: '58:3/305 18:3/305 -20:3/305b -58:3/305b', funnels: [[34, 14, 5], [-2, 14, 5]], blocks: [[46, 36, 22, 5, 1]], masts: [[40, 26], [-38, 22]] },
  'izmail': { cls: 'battlecruiser', L: 223.9, B: 30.5, fb: 8, guns: '75:3/356 25:3/356 -28:3/356b -76:3/356b', funnels: [[48, 14, 5], [4, 14, 5], [-12, 14, 5]], blocks: [[60, 50, 22, 5, 1]], masts: [[55, 28], [-50, 24]] },
  // Cavour (as rebuilt) and Doria (1940): turret places and heights, the forecastle's end, bridge tower, funnels and
  // masts measured on the ONI 202 (1943) Cavour profile with its height scale and the Doria silhouette, scaled by the
  // overall length (sources.md).
  'cavour-1933': { cls: 'battleship', L: 186.4, B: 28.0, fb: 6.8, sheer: 0.6, fc: [-47, 2.8], guns: '44:3/320 27.5:2/320^3.5 -38:2/320^1b -56.5:3/320b', funnels: [[2, 13.4, 5.5], [-8.5, 12, 6]], blocks: [[23, -3, 12.6, 6, 1], [22, 10, 23.7, 3.5, 1], [17, 13, 28.3, 2.5]], masts: [[15, 26.4], [-29, 27.4, 't']] },
  'doria-1940': { cls: 'battleship', L: 186.9, B: 28.0, fb: 7.6, sheer: 0.7, fc: [-48, 3], guns: '43:3/320 28.5:2/320^3.5 -41:2/320^1b -58:3/320b', funnels: [[-1.8, 11.9, 5], [-11.8, 11, 5]], blocks: [[25, 3, 14, 6, 1], [17, 7, 24.9, 3.5, 1], [15, 11, 29.3, 2.5]], masts: [[7.2, 33], [-37, 22]] },
  'kronshtadt': { cls: 'battlecruiser', L: 250.5, B: 31.6, fb: 9, sheer: 5, guns: '78:3/305 62:3/305^3 -70:3/305b', funnels: [[2, 14, 8]], blocks: [[44, 18, 30, 7, 2], [38, 24, 38, 3]], masts: [[-14, 28]] },
  'stalingrad': { cls: 'battlecruiser', L: 273.5, B: 32.0, fb: 9, sheer: 6, guns: '86:3/305 69:3/305^3 -78:3/305b', funnels: [[0, 14, 8]], blocks: [[48, 20, 30, 7, 2], [42, 26, 38, 3]], masts: [[-16, 28]] },
  'sovetsky-soyuz': { cls: 'battleship', L: 269.4, B: 38.9, fb: 10, sheer: 6, guns: '82:3/406 65:3/406^3 -76:3/406b 30,13:2/152^4 -30,13:2/152^4b', funnels: [[0, 15, 10]], blocks: [[44, 18, 32, 9, 2], [38, 24, 42, 4]], masts: [[-18, 28]] },
  // Royal Sovereign, Warspite (modernised) and Barham (as Malaya, unmodernised): turret places, bridge, funnel and
  // masts measured on the ONI 201-I (1945) broadside silhouettes, scaled by the overall length (sources.md).
  'royal-sovereign': { cls: 'battleship', L: 189.2, B: 27.0, fb: 8, guns: '50.7:2/381 35.2:2/381^3 -38:2/381^3b -53:2/381b', funnels: [[5, 16.5, 7]], blocks: [[20.7, 9.8, 21, 6, 1], [19, 11, 32, 4, 1]], masts: [[11.8, 37], [-22, 37]] },
  // Britain.
  // Invincible from Jane's Fighting Ships 1914 (profile and plan): the forecastle 5.8 m to the after turret, the wing
  // turrets en echelon, the tall fore funnel, the two tripods' topmasts 54.3 and 50.3 m over the waterline.
  'invincible-1908': { cls: 'battlecruiser', L: 172.8, B: 23.9, fb: 5.8, fc: [-36, 2], guns: '46.7:2/305 4.5,8.6:2/305o -3.7,-6.5:2/305o -41.2:2/305b', funnels: [[31.2, 15.7, 6], [14.8, 13.1, 5.6], [-12.5, 13.1, 3.8]], blocks: [[45, 12, 9.5, 6]], raised: [[45, 39.6, 9.5, 18.1, 3]], masts: [[37.2, 48.3, 't'], [-17.2, 44.1, 't']] },
  // Colossus from Jane's Fighting Ships 1914 (profile and plan): the hull side 7.7 m to X, 3.7 m aft; the wing turrets en
  // echelon under the flying decks, roofs just over the hull line; X superfiring over Y; the tall fore funnel, the tripod
  // behind it (topmast 53.3 m over the waterline), the derrick post aft.
  'colossus-1910': { cls: 'battleship', L: 166.4, B: 26.4, fb: 7.7, fc: [-38, 4], guns: '41:2/305^-1.7 10.9,8.5:2/305^-3.9o -6.5,-8.5:2/305^-3.9o -33.3:2/305^-0.3b -43.1:2/305^0.6b', funnels: [[27.1, 13.4, 4.4], [2.3, 10.6, 4.1]], blocks: [[35.4, 27.7, 13.1, 5]], raised: [[35, 28, 13.1, 16.4, 3.5]], masts: [[20.7, 45.6, 't'], [-22.7, 10.4]] },
  // Orion from Jane's Fighting Ships 1914 (profile and plan): the forecastle 7.4 m to the second funnel, 5.2 m aft; B and X
  // superfiring; the narrow fore funnel; the tripod between the funnels (topmast 42.3 m over the waterline).
  'orion': { cls: 'battleship', L: 177.0, B: 27.0, fb: 7.4, fc: [-2, 2.2], guns: '43.9:2/343 30.2:2/343^3.6 -7.5:2/343 -40.2:2/343^3.1b -52:2/343b', funnels: [[15.2, 13.3, 3.6], [2.1, 13.3, 4.4]], blocks: [[22.8, 18.5, 17.1, 3.5]], masts: [[9.7, 34.9, 't']] },
  // Queen Mary, "generally of Lion type" (Jane's Fighting Ships 1914, which draws only Lion): the turrets, the three
  // funnels with Q between the second and third, the tripod foremast and pole mainmast from Lion's profile, heights over
  // the corrected waterline.
  'queen-mary': { cls: 'battlecruiser', L: 214.4, B: 27.2, fb: 8.9, guns: '72.9:2/343^0.2 55.1:2/343^3.7 -5.8:2/343^0.7 -68.6:2/343^-1.3b', funnels: [[24.4, 20.6, 5.4], [11.3, 20.6, 7.5], [-28.3, 20.6, 6.6]], blocks: [[41, 30.9, 14.6, 6]], raised: [[40, 33, 14.6, 27.1, 3.5]], masts: [[30, 45.4, 't'], [-34.6, 45.4]] },
  'glorious': { cls: 'battlecruiser', L: 239.8, B: 24.7, fb: 8, sheer: 4, guns: '75:2/381 -75:2/381b', funnels: [[6, 14, 7]], blocks: [[44, 24, 24, 6, 1]], masts: [[36, 34]] },
  // Renown and Nelson: turret places and heights, bridge, funnels and masts measured on the ONI 201-I (1945)
  // broadside silhouettes, scaled by the overall length (sources.md).
  'renown': { cls: 'battlecruiser', L: 242.0, B: 27.4, fb: 7.4, sheer: 0.8, fc: [-70, 2], guns: '58:2/381 43:2/381^3 -79:2/381b', funnels: [[4, 18, 7], [-12.6, 18, 7]], blocks: [[39, 13, 17.5, 6, 1], [31.7, 20.7, 29.5, 4, 1]], masts: [[16, 36], [-39, 33]] },
  'nelson': { cls: 'battleship', L: 216.4, B: 32.3, fb: 9.2, sheer: 1, guns: '40:3/406 21:3/406^4 -2.5:3/406 -62,9:2/152^2b -78,9:2/152^2b', funnels: [[-47, 15, 7]], blocks: [[-16, -38, 16.8, 7, 1], [-21, -34, 37.8, 4.5, 1]], masts: [[-70, 39]] },
  'warspite': { cls: 'battleship', L: 196.8, B: 31.7, fb: 8, guns: '54:2/381 38.5:2/381^3 -46.4:2/381^3b -60:2/381b', funnels: [[1, 16, 7]], blocks: [[30, 10, 17, 7, 1], [28, 14, 29, 5.5, 1.5], [24, 16, 38, 3.5]], masts: [[11.5, 41], [-30.7, 41]] },
  'barham': { cls: 'battleship', L: 196.8, B: 31.7, fb: 8, guns: '54:2/381 38.5:2/381^3 -46.4:2/381^3b -60:2/381b', funnels: [[-5, 16.4, 9]], blocks: [[30.6, 12, 18, 6, 1], [26.5, 15, 33, 4, 1]], masts: [[16, 36], [-28.6, 41]] },
  'hood': { cls: 'battlecruiser', L: 262.3, B: 31.8, fb: 9, sheer: 5, guns: '88:2/381 75:2/381^2.5 -72:2/381^2.5b -86:2/381b', funnels: [[22, 14, 7], [4, 14, 7]], blocks: [[50, 34, 28, 7, 1]], masts: [[44, 36], [-14, 26]] },
  'vanguard': { cls: 'battleship', L: 248.2, B: 32.9, fb: 9, sheer: 7, guns: '80:2/381 67:2/381^3 -64:2/381^3b -78:2/381b', funnels: [[10, 13, 7], [-10, 13, 7]], blocks: [[40, 22, 30, 8, 2], [34, 26, 38, 3.5]], masts: [[18, 34], [-18, 26]] },
  'lion-1938': { cls: 'battleship', L: 239.6, B: 32.0, fb: 9, sheer: 6, guns: '76:3/406 60:3/406^3 -70:3/406b', funnels: [[8, 13, 7], [-10, 13, 7]], blocks: [[40, 22, 30, 8, 2], [34, 26, 38, 3.5]], masts: [[14, 32], [-20, 26]] },
  // Japan.
  // Kawachi and Settsu from Jane's Fighting Ships 1914 (profile and plan): the hull side 8.5 m, A and Y on the centre line,
  // the wing pairs abreast, three funnels, pole masts (topmasts over 58.3 m above the waterline).
  'kawachi': { cls: 'battleship', L: 160.6, B: 25.7, fb: 8.5, guns: '55.6:2/305^-0.9 -45.5:2/305^-0.9b 21,9:2/305^-1.3 -16.3,9:2/305^-1.3b', funnels: [[32.2, 13.6, 5.1], [10.3, 13.6, 5.1], [-2.5, 13.6, 5.1]], blocks: [[47.9, 39.9, 16.6, 4.5]], masts: [[39.2, 54], [-11, 51.8]] },
  // Kongo and Nagato as rebuilt: deck line and quarterdeck step, turret places and heights, the pagoda's steps,
  // funnels, masts and the after superstructure measured on the ONI 222-J profiles (sources.md).
  'kongo': { cls: 'battlecruiser', L: 222.0, B: 31.0, fb: 8, sheer: 0.5, fc: [-45, 3], guns: '58:2/356 45:2/356^3.4 -26:2/356^3.4b -68:2/356b', funnels: [[5.5, 15.6, 7], [-10.3, 15.2, 7]], blocks: [[43, 20, 13.5, 7, 1], [35, 21, 30, 4.5, 1], [33, 23, 39, 3]], masts: [[-70, 20]] },
  // Fuso and Ise: turret places, pagoda, funnel, mainmast tower and mast measured on the ONI 41-42 (1942) broadside
  // model photographs, scaled by the overall length (sources.md); Fuso's pagoda top about 50 m over the waterline
  // (published).
  'fuso': { cls: 'battleship', L: 212.8, B: 33.1, fb: 8, sheer: 3, guns: '53:2/356 40:2/356^3 5:2/356 -26:2/356b -55:2/356^3b -67:2/356b', funnels: [[-13.4, 17, 6]], blocks: [[35, 19, 16, 7, 1], [33, 21, 30, 4.5], [31, 23, 48.5, 3]], masts: [[-43.5, 40]] },
  'ise': { cls: 'battleship', L: 215.8, B: 33.8, fb: 8, sheer: 3, guns: '57:2/356 45:2/356^3 -14:2/356^2.5b -25.5:2/356b -61.5:2/356^3b -75:2/356b', funnels: [[0.3, 18, 7]], blocks: [[36.5, 17.6, 16, 7, 1], [34, 20, 28, 4.5], [31, 23, 37, 3]], masts: [[-49, 33]] },
  'nagato': { cls: 'battleship', L: 224.9, B: 34.6, fb: 8, sheer: 1.4, fc: [-75, 3], guns: '57:2/410 43.4:2/410^4 -54:2/410^3.8b -67:2/410b', funnels: [[-3.4, 21, 9]], blocks: [[38.6, 15, 16.6, 7, 1], [36, 20.5, 30, 5, 1], [34, 22, 36.6, 4], [33, 24.5, 44, 2.5]], masts: [[-25, 32]] },
  'tosa': { cls: 'battleship', L: 231.7, B: 30.5, fb: 8, sheer: 3, guns: '76:2/410 63:2/410^2.5 -24:2/410b -60:2/410^2.5b -74:2/410b', funnels: [[14, 13, 8]], blocks: [[46, 32, 26, 7, 1]], masts: [[40, 32]] },
  'amagi': { cls: 'battlecruiser', L: 252.0, B: 30.8, fb: 8, sheer: 3, guns: '84:2/410 71:2/410^2.5 -10:2/410b -66:2/410^2.5b -80:2/410b', funnels: [[22, 13, 8], [6, 13, 8]], blocks: [[50, 36, 26, 7, 1]], masts: [[44, 32]] },
  // Italy.
  // Dante Alighieri from Jane's Fighting Ships 1914 (profile and plan): four triple turrets on the centre line, four funnels
  // in two pairs with a pole mast inside each pair (topmasts 50.3 m over the waterline); the deck rising to the bow as the
  // turrets' roofs stand (12.1 m forward, 10.3 m amidships, 9.2 m aft).
  'dante-alighieri': { cls: 'battleship', L: 168.1, B: 26.6, fb: 6.3, sheer: 1.7, guns: '50:3/305 8.9:3/305 -8.3:3/305b -45.1:3/305b', funnels: [[33, 10.5, 4.1], [25.5, 10.5, 4.1], [-24, 10.5, 4.1], [-32.2, 10.5, 4.1]], blocks: [[45, 22.3, 10.3, 6]], raised: [[42, 34, 10.3, 15.6, 3]], masts: [[30.1, 42.6], [-27.1, 42.6]] },
  // Cavour as built: the turrets stand where the rebuilt ship's do (ONI 202, above), 5.2 m further forward of the
  // middle because the rebuild added 10.4 m at the bow; the Q turret amidships between the funnels.
  // Conte di Cavour as built, from Jane's Fighting Ships 1914 (Giulio Cesare's profile and plan): triple A, C and E, twin
  // B and D superfiring; two funnels, tripod masts; the forecastle 8.4 m to D, the quarterdeck 3.8 m.
  'cavour-1915': { cls: 'battleship', L: 176.0, B: 28.0, fb: 8.4, fc: [-40, 4.6], guns: '51.8:3/305^-1.8 39.2:2/305^2.1 0.5:3/305^-0.85 -34.7:2/305^-0.9b -46.8:3/305^-0.75b', funnels: [[21.5, 13.5, 4.9], [-14.4, 13.5, 5]], blocks: [[32.7, 26.9, 16.3, 4]], masts: [[16.1, 25.8, 't'], [-10.1, 31.7, 't']] },
  'caracciolo': { cls: 'battleship', L: 212.0, B: 29.6, fb: 8, guns: '72:2/381 60:2/381^2.5 -56:2/381^2.5b -70:2/381b', funnels: [[14, 13, 6], [-2, 13, 6]], blocks: [[40, 30, 22, 6, 1]], masts: [[34, 30]] },
  // Littorio: turret places, the 152 mm wing turrets, bridge tower, funnels, aft superstructure and masts measured on
  // the ONI 202 (1943) profile and plan with their height scale, scaled by the overall length (sources.md).
  'littorio': { cls: 'battleship', L: 240.7, B: 32.8, fb: 8.3, sheer: 1.5, fc: [-77, 1], guns: '49.5:3/381 28:3/381^3.5 -59:3/381b 15,11:3/152^3 -47,11:3/152^3b', funnels: [[-4, 17.1, 7], [-18, 15.9, 7]], blocks: [[22, -10, 16.3, 8, 2], [17, 2, 34, 4]], masts: [[8.5, 41], [-32, 27.6]] },
  // France.
  // Courbet from Jane's Fighting Ships 1914 (profile and plan): A and B forward, the wing turrets abreast amidships, C and
  // D aft (D on the quarterdeck, 4.3 m); the pole foremast between the forward funnels and the wing turrets. Jane's draws
  // three funnels as built; the forward two were trunked into one in the 1920s refits (that funnel's size an estimate).
  'courbet': { cls: 'battleship', L: 166.0, B: 27.0, fb: 7.8, fc: [-38, 3.5], guns: '52.1:2/305 39.7:2/305^3 2.2,8.9:2/305^-1.3 -31.8:2/305^-0.6b -44.5:2/305b', funnels: [[19.9, 13.5, 8, 4.5], [-4.6, 13.5, 5]], blocks: [[32.5, 13.5, 10.3, 5.5]], raised: [[32.5, 25, 10.3, 16.7, 3.5]], masts: [[10.3, 30.6], [-23.4, 23]] },
  // Bretagne: hull, turrets, funnels and superstructures from Jane's Fighting Ships 1914 (profile and plan): the forecastle
  // 8.1 m to Y, 4 m aft; A, B superfiring, Q amidships, X over Y. The masts stand where Jane's draws them, the tripod
  // foremast of the 1920s refits at an estimated height.
  'bretagne': { cls: 'battleship', L: 166.0, B: 26.9, fb: 8.1, fc: [-45, 4.1], guns: '45.8:2/340^-1.2 35.8:2/340^2.8 0.2:2/340^1.6 -39.8:2/340^0.4b -50.4:2/340^1.6b', funnels: [[17.7, 11.7, 5.7], [-12.2, 11.7, 4.6]], blocks: [[29.6, 14.8, 10.7, 5.5]], raised: [[29.6, 26.6, 10.7, 17.4, 2.5]], masts: [[22.7, 28]] },
  'dunkerque': { cls: 'battleship', L: 214.5, B: 31.1, fb: 9, sheer: 6, guns: '64:4/330 49:4/330^3 -50:4/130^2b -62,8:4/130b', funnels: [[0, 13, 8]], blocks: [[34, 16, 30, 8, 2], [30, 22, 38, 3]], masts: [[-10, 24]] },
  'richelieu': { cls: 'battleship', L: 247.9, B: 33.1, fb: 9, sheer: 7, guns: '76:4/380 59:4/380^3 -60:3/152^2b -40,10:3/152^3b', funnels: [[-2, 13, 8]], blocks: [[40, 20, 32, 9, 2], [34, 26, 42, 3.5]], masts: [[-10, 28]] },

  // ---------------------------------------------------------------- cruisers by class
  // United States.
  // Omaha from FM 30-50 (1941), "Light cruisers, Omaha class" (profile): the forecastle 9 m to the mainmast, the low
  // quarterdeck; the four funnels in two pairs, the twin 6-inch turrets fore and on the after deckhouse, the bridge, the
  // fore and main tripods.
  'omaha': { cls: 'light-cruiser', L: 169.4, B: 16.9, fb: 9.0, fc: [-40, 4.5], guns: '62.3:2/152^0.4 -46.2:2/152^6b', funnels: [[22.4, 11.1, 4], [12.7, 11.1, 4], [-6.1, 11.1, 4], [-15.3, 11.1, 4]], blocks: [[51.5, 33, 15.4, 4.5]], raised: [[46, 35, 15.4, 17.9, 3]], masts: [[40, 25.6], [-34.8, 27.5]] },
  // Northampton from FM 30-50 (1941) (profile): the deck 9 m to the main tripod, which stands far aft by the after
  // turret; the two funnels 32 m apart, the fore one taller; the bridge and hangar.
  'northampton': { cls: 'heavy-cruiser', L: 182.9, B: 20.1, fb: 9, fc: [-60, 3.4], guns: '53.8:3/203^0.1 41.3:3/203^2.6 -48.3:3/203^-0.7b', funnels: [[14.8, 14.6, 7], [-16.8, 10.9, 6.1]], blocks: [[33.6, 19.7, 14.7, 5.5]], raised: [[30, 22, 14.7, 19.5, 3.5]], masts: [[25, 31.4], [-53.6, 25.2]] },
  // Portland from FM 30-50 (1941) (profile): the deck 9.3 m to the main tripod far aft by the after turret, the two
  // funnels 31 m apart, the bridge and the hangar.
  'portland': { cls: 'heavy-cruiser', L: 186.0, B: 20.1, fb: 9.3, fc: [-60, 4.1], guns: '55:3/203^0.3 40.3:3/203^2.8 -49:3/203^-1b', funnels: [[13.6, 13.7, 6.7], [-17.7, 12.6, 5.8]], blocks: [[33.6, 20.3, 15.2, 5.5]], raised: [[31, 22, 15.2, 18.5, 3.5]], masts: [[24.9, 29], [-54.8, 19.7]] },
  // Pensacola from FM 30-50 (1941), "Heavy cruisers, Pensacola class" (profile): the triples superfiring over the twins,
  // the two funnels 30 m apart, the tall fore tripod over the bridge, the main tripod; the deck stepping down at the mainmast.
  'pensacola': { cls: 'heavy-cruiser', L: 178.5, B: 19.9, fb: 8, fc: [-40, 2.4], guns: '61.3:2/203^-0.7 45.8:3/203^3.8 -51:3/203^3.1b -64.6:2/203^-0.8b', funnels: [[17.4, 12.7, 6.5], [-13, 12, 6.2]], blocks: [[37.7, 23.7, 15, 5.5]], raised: [[34, 26, 15, 19.7, 3.5]], masts: [[30, 33], [-37.5, 23.4]] },
  // New Orleans: deck line and plan, turrets, funnels, towers, directors and masts measured on the Bureau of
  // Construction and Repair outboard profile and main deck plan of San Francisco (CA-38), as fitted about 1942 (sources.md).
  'new-orleans': {
    cls: 'heavy-cruiser', L: 179.2, B: 18.8, fb: 6.2,
    hull: [[89.4, 8.8, 0.3], [85, 8.5, 2.1], [80, 8.2, 3.3], [75, 7.8, 4.6], [70, 7.4, 4.9], [65, 7.1, 5.9], [60, 6.9, 6.1], [50, 6.5, 6.9], [40, 6.35, 7.6], [30, 6.25, 8.1], [15, 6.2, 8.7], [0, 6.2, 9.0], [-25, 6.1, 9.1], [-41, 6.05, 8.6], [-49.6, 6.0, 8.3], [-50.4, 4.5, 8.25], [-61, 4.6, 7.9], [-70, 4.7, 6.8], [-76, 4.75, 6.6], [-81, 4.8, 5.2], [-85.5, 4.85, 3.7], [-88.8, 4.9, 1.0]],
    guns: '54.2:3/203^0.4 39.6:3/203^3.6 -55:3/203^0.5b 27,6.6:1/127^1.4 14.5,6.6:1/127^1.4 5.5,6.6:1/127^1.4 -1,6.6:1/127^1.4',
    funnels: [[13.6, 14.8, 5.3, 4.4, 0.02], [-3.1, 14.2, 6.0, 4.8, 0.02]],
    blocks: [[35, -6, 10.4, 6.1], [-6, -29.5, 10.0, 6.0], [-29.7, -52, 10.1, 5.0], [30, 24.6, 21.5, 2.2]],
    raised: [[34.5, 18, 10.4, 15.6, 4.4, 1], [33, 19.5, 15.6, 17.8, 4.3], [31, 20.5, 17.8, 19.9, 3.9], [33.8, 21.4, 19.9, 20.3, 3.9], [26.8, 23, 24.2, 26.9, 1.6], [-46.9, -49.8, 10.1, 16.6, 1.6], [-40.7, -50.7, 13.4, 14.3, 3.5], [-33.6, -34.7, 10, 20.8, 0.5]],
    dirs: [[-45.3, 19.4, 1.5]],
    masts: [[20.6, 30.9, 't'], [-39.2, 31, 't']],
  },
  'brooklyn': { cls: 'light-cruiser', L: 185.4, B: 18.6, fb: 8, guns: '62:3/152 51:3/152^2.5 40:3/152 -52:3/152^2.5b -64:3/152b', funnels: [[6, 11, 4], [-6, 11, 4]], blocks: [[30, 18, 20, 6, 1]], masts: [[22, 26], [-14, 22]] },
  'cleveland': { cls: 'light-cruiser', L: 186.0, B: 20.2, fb: 8, sheer: 3, guns: '56:3/152 45:3/152^2.5 -48:3/152^2.5b -60:3/152b', funnels: [[6, 11, 4], [-8, 11, 4]], blocks: [[32, 18, 22, 6, 2], [-14, -24, 16, 4]], masts: [[16, 26], [-10, 22]] },
  'fargo': { cls: 'light-cruiser', L: 186.0, B: 20.2, fb: 8, sheer: 3, guns: '56:3/152 45:3/152^2.5 -48:3/152^2.5b -60:3/152b', funnels: [[-2, 11, 5]], blocks: [[32, 14, 22, 7, 2], [-14, -24, 16, 4]], masts: [[16, 26], [-10, 22]] },
  'atlanta': { cls: 'light-cruiser', L: 165.0, B: 16.2, fb: 7, sheer: 3, guns: '56:2/127 48:2/127^2.5 40:2/127^5 -40:2/127^5b -48:2/127^2.5b -56:2/127b', funnels: [[6, 10, 3.5], [-6, 10, 3.5]], blocks: [[32, 16, 20, 5, 1]], masts: [[14, 26]] },
  'worcester': { cls: 'light-cruiser', L: 207.1, B: 21.5, fb: 8, sheer: 4, guns: '66:2/152 55:2/152^2.5 44:2/152^5 -46:2/152^5b -57:2/152^2.5b -68:2/152b', funnels: [[8, 12, 5], [-8, 12, 5]], blocks: [[36, 18, 24, 7, 2]], masts: [[16, 28]] },
  'baltimore': { cls: 'heavy-cruiser', L: 205.3, B: 21.6, fb: 8, sheer: 4, guns: '64:3/203 51:3/203^2.5 -60:3/203b 28,9:2/127^3 -24,9:2/127^3b', funnels: [[6, 12, 5], [-10, 12, 5]], blocks: [[36, 18, 24, 7, 2]], masts: [[16, 28], [-16, 22]] },
  'oregon-city': { cls: 'heavy-cruiser', L: 205.3, B: 21.6, fb: 8, sheer: 4, guns: '64:3/203 51:3/203^2.5 -60:3/203b 28,9:2/127^3 -24,9:2/127^3b', funnels: [[-2, 12, 6]], blocks: [[36, 14, 24, 7, 2]], masts: [[16, 28], [-16, 22]] },
  'des-moines': { cls: 'heavy-cruiser', L: 218.4, B: 23.3, fb: 9, sheer: 4, guns: '68:3/203 54:3/203^2.5 -64:3/203b', funnels: [[-2, 13, 6]], blocks: [[38, 18, 26, 8, 2], [34, 22, 32, 4]], masts: [[10, 30], [-18, 24]] },
  // Germany.
  // Pillau: the funnels' and masts' places and heights from the sketch of her as the Russian Mooraviev Amursky in Jane's
  // Fighting Ships 1914 (marked building; the guns as completed for Germany are estimates).
  'pillau': { cls: 'light-cruiser', L: 135.3, B: 13.6, fb: 7, fc: [-10, 2.4], guns: '48:1/150 -48:1/150b 20,5:1/150 -10,5:1/150b', funnels: [[21.2, 9.6, 3], [4.3, 9.6, 3], [-11.5, 9.6, 3]], blocks: [[30, 24, 14, 3, 1]], masts: [[17.4, 33], [-37.5, 33]] },
  // Emden: forecastle to the aft guns, deck line, gun places, bridge and tower, the two funnels, masts from the ONI 204
  // profile with its height scale (sources.md).
  'emden-1925': { cls: 'light-cruiser', L: 155.1, B: 14.3, fb: 6.3, fc: [-57, 2.4], sheer: 1.7, guns: '52:1/150 -46:1/150b 20,6:1/150 6,6:1/150 -58.5,6:1/150b', funnels: [[9.7, 12.0, 4.6], [-3.6, 12.2, 4.6]], blocks: [[34, 14, 14.5, 4, 1]], raised: [[20, 15, 14.5, 20.3, 1.8]], masts: [[17, 23.4]] },
  // Königsberg (Köln): the long forecastle to the aft turrets, deck line, turret places, bridge tower, funnels and masts
  // from the ONI 204 profile with its height scale (sources.md).
  'konigsberg': { cls: 'light-cruiser', L: 174.0, B: 15.3, fb: 6.4, fc: [-43.5, 2.2], sheer: 1.9, guns: '57.5:3/150^0.4 -36.4:3/150^0.9b -50.6:3/150^0.9b', funnels: [[29.4, 11.9, 4.7, 3.8], [7.5, 13.7, 4.7, 3.8]], blocks: [[51.7, 33, 12.3, 5.0, 1.5]], raised: [[42, 35, 12.3, 19.8, 2.5]], masts: [[37, 24.6]] },
  // Leipzig (and Nürnberg): the forecastle to the aft turrets, deck line, turret places, bridge tower, funnel and masts
  // from the ONI 204 profile with its height scale (sources.md).
  'leipzig': { cls: 'light-cruiser', L: 177.0, B: 16.3, fb: 7.0, fc: [-50.6, 2.3], sheer: 2.2, guns: '58.4:3/150^0.5 -41:3/150^0.5b -55:3/150^0.45b', funnels: [[12.2, 12.7, 7.5, 5.5]], blocks: [[53.6, 35.6, 15.2, 5, 1.5], [39, 27.5, 9.2, 4]], raised: [[41.8, 37, 15.2, 27.8, 2.2]], masts: [[36, 25.6]] },
  // Deutschland (Lützow): the nearly level main deck stepping down aft, turret places, tower, funnel and masts from the
  // ONI 204 profile with its height scale (sources.md).
  'deutschland': { cls: 'heavy-cruiser', L: 186.0, B: 21.7, fb: 7.2, fc: [-57, 2.4], sheer: 0.5, guns: '47:3/283^0.5 -40:3/283^0.9b 10,9:1/150 -6,9:1/150b', funnels: [[2.2, 15.5, 7.0]], blocks: [[42, 18, 15.5, 6.5, 2], [20, -6, 13.6, 6]], raised: [[30, 22, 15.5, 29.0, 3.0]], masts: [[26, 25.3]] },
  // Admiral Hipper: the flush deck and its sheer, turret places, tower, funnel, aft superstructure and masts from the
  // ONI 204 profile with its height scale (sources.md).
  'hipper': { cls: 'heavy-cruiser', L: 202.8, B: 21.3, fb: 5.6, hull: [[101.4, 7.8, 0.32], [93.3, 7.0, 3.7], [77.1, 6.0, 7.5], [44.6, 5.7, 10.3], [20.3, 5.6, 10.65], [-56.8, 5.5, 10.65], [-87.2, 5.3, 9.05], [-101.4, 5.3, 5.86]], guns: '56:2/203 47.5:2/203^1.8 -47.5:2/203^1.8b -56.5:2/203b', funnels: [[9.6, 17.1, 8.0, 6.4]], blocks: [[44, 16.5, 14.8, 6.5, 2], [5, -16, 12.3, 5.5]], raised: [[26, 17.5, 14.8, 28.0, 3.0]], masts: [[-15.5, 39.9]] },
  // Soviet Union.
  'krasny-kavkaz': { cls: 'light-cruiser', L: 169.5, B: 15.7, fb: 7, fc: [-20, 2.2], guns: '56:1/180 46:1/180^2 -48:1/180^2b -58:1/180b', funnels: [[14, 11, 4], [0, 11, 4]], blocks: [[32, 24, 18, 4, 1]], masts: [[28, 24], [-20, 20]] },
  'svetlana': { cls: 'light-cruiser', L: 158.4, B: 15.4, fb: 7, fc: [-14, 2.4], guns: '52:1/130 -52:1/130b 20,6:1/130 -10,6:1/130b', funnels: [[16, 11, 3], [6, 11, 3], [-4, 11, 3]], blocks: [[32, 24, 15, 4, 1]], masts: [[28, 22], [-28, 18]] },
  'kirov-1936': { cls: 'light-cruiser', L: 191.4, B: 17.7, fb: 8, sheer: 3, guns: '58:3/180 46:3/180^2.5 -56:3/180b', funnels: [[2, 12, 5]], blocks: [[32, 20, 24, 5, 2]], masts: [[26, 28], [-18, 22]] },
  'maxim-gorky': { cls: 'light-cruiser', L: 191.2, B: 17.5, fb: 8, sheer: 3, guns: '58:3/180 46:3/180^2.5 -56:3/180b', funnels: [[2, 12, 5]], blocks: [[34, 18, 26, 6, 2], [30, 22, 32, 3]], masts: [[-18, 22]] },
  'chapayev': { cls: 'light-cruiser', L: 201.0, B: 19.7, fb: 8, sheer: 3, guns: '64:3/152 52:3/152^2.5 -52:3/152^2.5b -64:3/152b', funnels: [[8, 12, 5], [-10, 12, 5]], blocks: [[36, 22, 22, 6, 2]], masts: [[30, 28], [-18, 22]] },
  'sverdlov': { cls: 'light-cruiser', L: 210.0, B: 22.0, fb: 8, sheer: 4, guns: '68:3/152 56:3/152^2.5 -56:3/152^2.5b -68:3/152b', funnels: [[8, 12, 6], [-12, 12, 6]], blocks: [[38, 22, 24, 7, 2]], masts: [[22, 28], [-20, 24]] },
  // Britain.
  // Hawkins (Frobisher): forecastle to the aft deckhouse, deck line, gun places, the two broad stacks, bridge tower,
  // masts from the ONI 201 profile, heights scaled to the sheet's figures (W.L. to stack 62.5 ft, to foretop 90 ft).
  'hawkins': { cls: 'heavy-cruiser', L: 184.4, B: 19.8, fb: 5.65, fc: [-42, 1.15], sheer: 1.85, guns: '65.5:1/190 45.1:1/190^2.4 -45.8:1/190b -71.7:1/190b 4,8:1/190', funnels: [[22.8, 13.4, 6.0, 4.4], [4.6, 13.3, 6.0, 4.4]], blocks: [[40.5, 29.7, 16.1, 4.5, 1]], raised: [[38, 31, 16.1, 26.5, 2.0]], masts: [[30.1, 30.7]] },
  'emerald': { cls: 'light-cruiser', L: 173.7, B: 16.6, fb: 7, fc: [-30, 2.4], guns: '60:2/152 48:1/152^2 -48:1/152b -60:1/152b', funnels: [[16, 12, 4], [6, 12, 4], [-4, 12, 4]], blocks: [[36, 26, 18, 5, 1]], masts: [[30, 26], [-28, 20]] },
  // Arethusa: forecastle to the aft turret, deck line, turret places, bridge, the two stacks, masts from the ONI 201
  // profile, heights scaled to the sheet's published figures (W.L. to first stack 62 ft, to director 68 ft).
  'arethusa': { cls: 'light-cruiser', L: 154.2, B: 15.5, fb: 7.0, fc: [-48, 2.1], sheer: 1.5, guns: '47.2:2/152 38.7:2/152^3.4 -55.3:2/152^0.4b', funnels: [[4.9, 11.9, 5.2], [-22.1, 10.8, 5.2]], blocks: [[33.3, 12, 11.7, 5, 1.5], [-0.8, -18.9, 8.6, 4]], raised: [[26, 18, 11.7, 18.3, 2.5]], dirs: [[23.5, 20.7, 1.4]], masts: [[13.3, 27.7]] },
  // Leander: deck line, the single broad stack, tripods, turrets and blocks from the ONI 201 profile and its published heights (sources.md).
  'leander': { cls: 'light-cruiser', L: 169.0, B: 17.0, fb: 7.3, fc: [0, 2.0], sheer: 1.0, guns: '47:2/152^1.2 38.5:2/152^5 -45:2/152^4.4b -56:2/152^0.2b', funnels: [[5, 12.4, 8.5, 5.5]], blocks: [[31, 15, 17.3, 4.5, 1.5], [15, 0, 10.9, 4.0], [-2, -25, 7.6, 4.5], [-28, -42, 7.0, 4.0]], raised: [[-31.5, -37, 7, 13.4, 1.8]], masts: [[19.5, 30.7, 't'], [-35, 29.7, 't']] },
  // Dido: forecastle to the aft turrets, deck line, the three forward and two aft turrets, bridge, the raked stacks,
  // masts from the ONI 201 profile, heights checked against the sheet's figures (W.L. to first stack 62 ft).
  'dido': { cls: 'light-cruiser', L: 156.1, B: 15.4, fb: 6.6, fc: [-45, 2.5], sheer: 2.0, guns: '53.4:2/133^0.6 45.1:2/133^2.3 36.6:2/133^4.6 -42.4:2/133^0.2b -50.2:2/133^0.4b', funnels: [[4.6, 12.2, 4.6, 3.7, 0.15], [-18.8, 12.2, 4.6, 3.7, 0.15]], blocks: [[28.2, 12.6, 12.9, 5, 1.5], [48, 28, 8.8, 4.5]], raised: [[27, 14, 12.9, 17.0, 3]], dirs: [[23.5, 22.3, 1.4]], masts: [[10.7, 25.8]] },
  // Kent: the high flush deck, turret places, the three tall stacks, bridge, aft director tower, masts from the ONI 201
  // profile, heights scaled to the sheet's figures (W.L. to stack 79 ft, foc'sle deck to stack 53.5 ft).
  'kent': { cls: 'heavy-cruiser', L: 192.0, B: 20.8, fb: 7.8, sheer: 1.8, guns: '62.1:2/203 49.4:2/203^3.8 -48.2:2/203^4.4b -61.7:2/203b', funnels: [[19.9, 16.7, 4.5], [8.7, 16.5, 4.5], [-3.6, 15.9, 4.5]], blocks: [[41, 23.5, 14.8, 5.5, 1]], raised: [[39, 26.5, 14.8, 19.4, 3.5], [34.5, 31.3, 19.4, 22.6, 1.2]], masts: [[26.7, 24.0]] },
  'london-1941': { cls: 'heavy-cruiser', L: 192.8, B: 20.1, fb: 10, guns: '64:2/203 52:2/203^2.5 -52:2/203^2.5b -64:2/203b', funnels: [[8, 13, 5], [-8, 13, 5]], blocks: [[36, 20, 26, 7, 2]], masts: [[16, 30], [-24, 24]] },
  'york': { cls: 'heavy-cruiser', L: 175.3, B: 17.4, fb: 10, guns: '56:2/203 45:2/203^2.5 -56:2/203b', funnels: [[8, 12, 4], [-4, 12, 4]], blocks: [[32, 20, 22, 6, 1]], masts: [[24, 28], [-18, 22]] },
  // Southampton: forecastle to the aft turrets, deck line, turret places, bridge, the two raked stacks, hangar, masts
  // from the ONI 201 profile, heights scaled to the sheet's published figures (W.L. to first stack 76 ft).
  'southampton': { cls: 'light-cruiser', L: 180.3, B: 19.3, fb: 7.2, fc: [-51.4, 2.45], sheer: 2.0, guns: '59.3:3/152 49.2:3/152^4.5 -46.8:3/152^1.45b -57.8:3/152b', funnels: [[17.5, 15.7, 5.5, 4.4], [-8.1, 12.8, 5.5, 4.4]], blocks: [[42, 21.7, 13.5, 5.5, 1.5], [-12, -24, 9.8, 6]], raised: [[38, 22.4, 13.5, 18.5, 3.5]], dirs: [[30, 27.4, 1.5]], masts: [[22.4, 32.3]] },
  'belfast': { cls: 'light-cruiser', L: 187.0, B: 19.3, fb: 8, sheer: 3, guns: '62:3/152 51:3/152^2.5 -52:3/152^2.5b -64:3/152b', funnels: [[8, 12, 5], [-10, 12, 5]], blocks: [[36, 22, 24, 7, 2], [0, -4, 16, 6]], masts: [[22, 30], [-20, 26]] },
  // Fiji: forecastle to the aft turrets, deck line, turret places, the big bridge block round the first stack, hangar,
  // masts from the ONI 201 profile, heights checked against the sheet's figures (W.L. to first stack 74 ft).
  'fiji': { cls: 'light-cruiser', L: 169.3, B: 18.9, fb: 7.0, fc: [-50.5, 2.2], sheer: 2.4, transom: 0.8, guns: '56.1:3/152 45.8:3/152^2.3 -48.1:3/152^0.3b -58:3/152b', funnels: [[14.6, 15.7, 5.0, 4.0], [-10.2, 12.9, 5.0, 4.0]], blocks: [[41, 10.7, 15.6, 6, 1], [-12.5, -26.6, 9.3, 6]], raised: [[38.2, 22, 15.6, 19.5, 4]], dirs: [[30, 22.0, 1.5]], masts: [[22, 28.4]] },
  'tiger-1959': { cls: 'light-cruiser', L: 169.3, B: 19.5, fb: 8, sheer: 3, guns: '56:2/152m -54:2/152mb 44:2/76m -42,6:2/76mb', funnels: [[6, 10, 5], [-10, 10, 5]], blocks: [[34, 16, 22, 7, 2], [-4, -26, 16, 6]], masts: [[18, 26], [-6, 22]] },
  // Japan.
  // Kuma: gun places, the bridge, the three funnels and the masts measured on the ONI 41-42 (Aug. 1942) recognition-model
  // broadside, scaled by the overall length (sources.md); the beam guns abreast the bridge as its notes give them.
  'kuma': { cls: 'light-cruiser', L: 162.1, B: 14.2, fb: 7, fc: [-6, 2.4], guns: '59.2:1/140 54.3:1/140^2 -40.3:1/140^2b -55.7:1/140b 36,6:1/140', funnels: [[21.6, 9.6, 3.5], [8.7, 9.6, 3.5], [-4.3, 9.6, 3.5]], blocks: [[48.5, 32.2, 18.6, 4, 1]], masts: [[34.6, 25], [-45, 20.3]] },
  // Sendai: gun places (three aft), the bridge, the four funnels and the tripods measured on the ONI 41-42 (Aug. 1942)
  // recognition-model broadside, scaled by the overall length (sources.md); the beam guns abreast the bridge as its notes give them.
  'sendai': { cls: 'light-cruiser', L: 162.1, B: 14.2, fb: 7, fc: [-6, 2.4], guns: '61.2:1/140 55:1/140^2 -26.1:1/140b -43.1:1/140^2b -56.8:1/140b 36,6:1/140', funnels: [[25, 8.4, 3.5], [12.3, 8.4, 3.5], [1.2, 8.4, 3.5], [-11.6, 8.4, 3.5]], blocks: [[48.1, 33.6, 18, 4, 1]], masts: [[36.7, 20.4], [-33.3, 22.3]] },
  // Yubari: gun places, the bridge, the trunked funnel and the masts measured on the ONI 41-42 (April 1943) recognition-model
  // broadside, scaled by the overall length (sources.md).
  'yubari': { cls: 'light-cruiser', L: 139.0, B: 12.0, fb: 6, fc: [-18, 2.2], guns: '44.7:1/140 38.6:2/140^2 -35.2:2/140^2b -41:1/140b', funnels: [[8.5, 8.3, 4]], blocks: [[28.7, 15.7, 16, 4, 1]], masts: [[17.3, 20], [-26.9, 16]] },
  // Furutaka (rebuilt): turrets, bridge tower, the trunked fore funnel and the thin aft one, the deckhouses and masts measured
  // on the ONI 41-42 (1943) recognition-model broadside, scaled by the overall length (sources.md).
  'furutaka': { cls: 'heavy-cruiser', L: 185.2, B: 16.9, fb: 8, fc: [-22, 2.4], guns: '55.5:2/203 47:2/203^2.5 -53.8:2/203b', funnels: [[8.9, 13.2, 7, 4.2], [-7.7, 10.3, 2.6]], blocks: [[35.4, 21, 21.2, 5, 1], [30.9, 23, 27.3, 3.2]], masts: [[19.4, 26], [-46.8, 24.4]] },
  // Myoko (Nachi): turrets, bridge and tower, funnels and masts measured on the ONI 41-42 (1943) recognition-model broadside,
  // scaled by the overall length (sources.md).
  'myoko': { cls: 'heavy-cruiser', L: 203.8, B: 19.0, fb: 8, fc: [-20, 2.4], guns: '58:2/203 49.8:2/203^2.5 43.9:2/203^0.5 -46.2:2/203^2.5b -55.7:2/203b', funnels: [[8.9, 12.9, 7, 4.4], [-7.8, 10.8, 4.4]], blocks: [[33.5, 20.7, 18.8, 6, 1], [28.3, 21, 24, 3.6]], masts: [[-14.1, 29]] },
  // Mogami: turrets (the first two on the forecastle deck, the third superfiring), bridge tower, the big funnel and the tripods
  // measured on the ONI 41-42 (Dec. 1942) recognition-model broadside, scaled by the overall length (sources.md).
  'mogami': { cls: 'heavy-cruiser', L: 200.6, B: 20.2, fb: 8, fc: [-20, 2.4], guns: '68.5:2/203 52.4:2/203 44.4:2/203^2.5 -49.3:2/203^2.5b -58.5:2/203b', funnels: [[5.4, 13.1, 5]], blocks: [[32.8, 23, 21.6, 6, 1]], masts: [[-11.8, 24.7]] },
  'mogami-1943': { cls: 'heavy-cruiser', L: 200.6, B: 20.2, fb: 8, fc: [-20, 2.4], guns: '68.5:2/203 52.4:2/203 44.4:2/203^2.5', funnels: [[5.4, 13.1, 5]], blocks: [[32.8, 23, 21.6, 6, 1], [-34, -92, 8.4, 9]], masts: [[-11.8, 24.7]] },
  // Tone: the four forward turrets, bridge and tower, the raked funnel, the tripods and the crane's jib measured on the ONI
  // 41-42 (1943) recognition-model broadside, scaled by the overall length (sources.md).
  'tone': { cls: 'heavy-cruiser', L: 201.6, B: 19.4, fb: 8, fc: [-20, 2.4], guns: '65.4:2/203 57.2:2/203^2.5 49.9:2/203^0.5 36.4:2/203^2', funnels: [[-2.6, 15.1, 5]], blocks: [[24.5, 9.8, 22.2, 6, 1], [22.8, 13.3, 27.7, 3.6]], masts: [[-27.2, 23.6]], extra: [jib(-46.4, 31.6, -29.1, 12.6)] },
  'agano': { cls: 'light-cruiser', L: 174.1, B: 15.2, fb: 7, fc: [-14, 2.4], guns: '56:2/152 46:2/152^2.5 -50:2/152b', funnels: [[4, 11, 4]], blocks: [[30, 20, 20, 5, 1]], masts: [[-10, 20]] },
  'oyodo': { cls: 'light-cruiser', L: 192.1, B: 16.6, fb: 7, fc: [-10, 2.4], guns: '58:3/155 48:3/155^2.5', funnels: [[6, 12, 5]], blocks: [[32, 20, 22, 6, 1], [-8, -30, 14, 6]], masts: [[-6, 22]] },
  // Ikoma (Tsukuba class) from Jane's Fighting Ships 1914 (profile and plan; 475 ft over all): the 12-inch turrets fore and
  // aft, the 6-inch in casemates (no 8-inch turrets), two funnels, pole masts; heights over the corrected waterline.
  'ikoma': { cls: 'armoured-cruiser', L: 144.8, B: 22.8, fb: 8.2, fc: [-18, 2.8], guns: '43.9:2/305^-2.4 -24.8:2/305^-2b', funnels: [[24.8, 12.3, 3.7], [8.6, 12.3, 3.7]], blocks: [[37.2, 32.2, 13.6, 4.5]], masts: [[29.4, 33], [-8.8, 22.9]] },
  // Kurama from Jane's Fighting Ships 1914 (Ibuki's profile and plan, the sister's; Kurama's masts tripods as its photo
  // shows): the 12-inch turrets fore and aft, the 8-inch pairs on the beams, three funnels; heights over the real waterline.
  'kurama': { cls: 'armoured-cruiser', L: 147.8, B: 22.8, fb: 8.3, fc: [-28, 0.8], guns: '42.4:2/305^-0.5 -34.2:2/305^-2.3b 21.4,8:2/203^-2.9 -13.8,8:2/203^-2.9b', funnels: [[21.5, 11.5, 4.2], [8.3, 11.1, 4.2], [-6, 11.1, 4]], blocks: [[33.8, 25.4, 13.4, 4.5]], masts: [[25.9, 41.1], [-15.2, 41.9]] },
  // Italy.
  // Trento, Zara (as Gorizia), Giussano (as Cadorna), Montecuccoli and Abruzzi (as Garibaldi): turret places, the
  // forecastle's end, bridge, funnels and masts measured on the ONI 202 (1943) profiles (Trieste, Montecuccoli) and
  // silhouettes, scaled by the overall length (sources.md).
  'trento': { cls: 'heavy-cruiser', L: 196.9, B: 20.6, fb: 8, sheer: 3, guns: '49.5:2/203 41:2/203^2.5 -47:2/203^3b -55:2/203b', funnels: [[15.3, 10.5, 7], [-20.4, 10, 6]], blocks: [[39, 25, 14, 5, 1], [29, 25, 28, 2], [24, 8, 11, 4.5]], masts: [[27, 20]] },
  'zara': { cls: 'heavy-cruiser', L: 182.8, B: 20.6, fb: 5.8, sheer: 1.4, fc: [-41, 2.6], guns: '40.5:2/203 30:2/203^3 -37.5:2/203^0.6b -46:2/203b', funnels: [[7, 12.8, 5.5], [-20, 11.5, 6]], blocks: [[26, 3, 10, 5, 1], [25, 13, 16.3, 4.5, 1], [21.5, 16.5, 23.5, 3]], masts: [[18, 25.5]] },
  'giussano': { cls: 'light-cruiser', L: 169.3, B: 15.5, fb: 7, fc: [-35, 3.2], guns: '50.5:2/152 41:2/152^2.5 -41.3:2/152^2.6b -50.3:2/152b', funnels: [[15.7, 9, 5], [-12.3, 8.7, 4]], blocks: [[36.7, 24.7, 16.5, 4.5, 1], [26.7, 24.7, 22.7, 2], [22, 10, 15, 4]], masts: [[25.7, 16]] },
  'montecuccoli': { cls: 'light-cruiser', L: 182.2, B: 16.5, fb: 7, sheer: 3, guns: '51:2/152 43.5:2/152^2.5 -47.5:2/152^2.5b -55.5:2/152b', funnels: [[20.8, 11, 5], [-22.5, 11, 5]], blocks: [[40, 31, 16.5, 5, 1], [37, 34, 21, 2.5], [16, -12, 9.3, 5.5]], masts: [[37, 20], [-16.5, 19.5]] },
  'abruzzi': { cls: 'light-cruiser', L: 187.0, B: 18.9, fb: 7.4, sheer: 1, fc: [-33, 3.2], guns: '44.5:3/152 34.5:2/152^2.5 -36.5:2/152^2.6b -46.5:3/152b', funnels: [[7.5, 10, 5], [-6.5, 8.8, 5]], blocks: [[29.5, 3.5, 13, 5, 1], [29.5, 21.5, 16, 4, 1], [25.5, 23.5, 21.2, 2]], masts: [[24.5, 14]] },
  'etna': { cls: 'light-cruiser', L: 153.8, B: 14.5, fb: 6, fc: [-10, 2], guns: '50:2/135 41:2/135^2.5 -46:2/135b', funnels: [[0, 11, 4]], blocks: [[28, 18, 18, 5, 1]], masts: [[20, 22]] },
  'capitani-romani': { cls: 'light-cruiser', L: 142.9, B: 14.4, fb: 6, fc: [-14, 2], guns: '48:2/135 40:2/135^2.5 -40:2/135^2.5b -48:2/135b', funnels: [[8, 10, 3.5], [-4, 10, 3.5]], blocks: [[26, 18, 16, 4, 1]], masts: [[18, 20]] },
  // France.
  'jeanne-d-arc': { cls: 'light-cruiser', L: 170.0, B: 17.7, fb: 8, fc: [-26, 2.4], guns: '56:2/155 46:2/155^2.5 -46:2/155^2.5b -56:2/155b', funnels: [[8, 12, 5], [-6, 12, 5]], blocks: [[32, 20, 22, 6, 1]], masts: [[24, 26], [-20, 22]] },
  'duguay-trouin': { cls: 'light-cruiser', L: 181.3, B: 17.5, fb: 7, fc: [-20, 2.4], guns: '60:2/155 50:2/155^2.5 -50:2/155^2.5b -60:2/155b', funnels: [[12, 12, 4], [-2, 12, 4]], blocks: [[34, 22, 20, 5, 1]], masts: [[28, 26], [-24, 22]] },
  'suffren': { cls: 'heavy-cruiser', L: 194.0, B: 19.3, fb: 8, fc: [-24, 2.4], guns: '62:2/203 52:2/203^2.5 -52:2/203^2.5b -62:2/203b', funnels: [[12, 12, 5], [-8, 12, 5]], blocks: [[34, 24, 22, 6, 1]], masts: [[28, 28], [-20, 22]] },
  'algerie': { cls: 'heavy-cruiser', L: 186.2, B: 20.0, fb: 8, sheer: 3, guns: '62:2/203 52:2/203^2.5 -52:2/203^2.5b -62:2/203b', funnels: [[0, 12, 6]], blocks: [[34, 18, 26, 7, 2], [30, 22, 32, 3]], masts: [[-10, 22]] },
  'emile-bertin': { cls: 'light-cruiser', L: 177.0, B: 16.0, fb: 7, fc: [-20, 2.2], guns: '58:3/152 48:3/152^2.5 -54:3/152b', funnels: [[10, 11, 4], [-2, 11, 4]], blocks: [[30, 20, 20, 5, 1]], masts: [[24, 24]] },
  'la-galissoniere': { cls: 'light-cruiser', L: 179.5, B: 17.5, fb: 7, fc: [-20, 2.2], guns: '58:3/152 48:3/152^2.5 -54:3/152b', funnels: [[0, 12, 5]], blocks: [[30, 18, 22, 6, 2]], masts: [[-12, 22]] },

  // ---------------------------------------------------------------- destroyers by class
  // United States.
  // Clemson: deck line, deckhouses, the four stacks and the tall masts from the Bureau of Ships outboard profile (sources.md).
  'clemson': { cls: 'destroyer', L: 95.8, B: 9.4, fb: 3.8, sheer: 1.6, guns: '29:1/102^1.0 6,3.6:1/102^1.8 -37:1/102^1.4b -45:1/76b', funnels: [[14.5, 7.6, 2.4], [9, 7.6, 2.4], [1.5, 7.7, 2.4], [-3.5, 7.5, 2.4]], blocks: [[26.5, 18.5, 9.3, 2.2, 1], [17, -7, 5.6, 2.2], [-27, -42, 5.3, 2.4]], raised: [[25, 19, 9.3, 10.8, 2.6], [-13.5, -16, 3.5, 10.0, 1.2]], masts: [[17.5, 26.5], [-31.5, 12.2]], more: { stem: 1.0 } },
  // Farragut: forecastle and main deck, the bridge, the single stack and the galley pipe, the boats, the deckhouses,
  // gun and tube places and both masts measured on the Bureau of Construction and Repair outboard profile of Hull
  // (DD-350) (sources.md); beam published, the plan estimated.
  'farragut': {
    cls: 'destroyer', L: 104.0, B: 10.4, fb: 5.7,
    hull: [[52.3, 6.9, 0.15], [48, 6.7, 2.2], [40, 6.45, 4.0], [30, 6.2, 5.0], [20, 5.85, 5.2], [10.2, 5.7, 5.2], [8.0, 3.05, 5.2], [0, 3.0, 5.2], [-20, 3.05, 5.1], [-35, 3.15, 4.7], [-45, 3.25, 4.0], [-51.0, 3.3, 3.2]],
    guns: '36:1/127e 28.7:1/127e^1.6 -6:1/127^2.6b -33:1/127^2.2b -41.5:1/127b',
    funnels: [[0.5, 10.9, 3.75, 3.2, 0.03], [8.2, 11.5, 0.6, 0.6, 0]],
    blocks: [[21, 10, 8.8, 3.0, 0.8], [20.6, 14.3, 11.9, 2.6, 0.6], [19.9, 15.9, 12.6, 1.4], [7.4, -9.4, 5.6, 2.2], [-25.1, -39.4, 5.3, 2.4]],
    raised: [[-26.7, -29.5, 9.3, 10.3, 1.0]],
    // The boats on their davits either side (mirrored).
    extra: [[-1.5, 6.5, 5.9, 7.6], [7.7, 14.2, 6.0, 7.8]].map(([x0, x1, z0, z1]) => ({ top: [[x1, z1], [x0, z1]] as P2[], bottom: [[x1, z1 - 0.4], [(x0 + x1) / 2, z0], [x0, z1 - 0.4]] as P2[], plan: [[x1, 0.3], [(x0 + x1) / 2, 1.0], [x0, 0.3]] as P2[], side: 4.3, round: 2.5, stations: 8 })),
    masts: [[13.8, 21.5, 't'], [-29.9, 19.8]],
    ttAt: [-9.1, 10.4],
  },
  // Mahan: deck line, deckhouses, funnels and mast from the Bureau of Ships outboard profile of Dunlap, her near sister (sources.md).
  'mahan': { cls: 'destroyer', L: 104.0, B: 10.5, fb: 6.0, fc: [9, 2.1], sheer: 0.6, guns: '37:1/127e 28:1/127e^2.4 -27:1/127^2.7b -37:1/127^2.7b -45:1/127b', funnels: [[7.5, 11.4, 3.4], [-6, 9.7, 3.4]], blocks: [[26, 12.5, 12.8, 3.2, 1], [32, 24, 8.4, 3.0], [3, -12, 5.6, 2.2], [-21, -41, 6.6, 3.0]], masts: [[11.5, 21.5, 't']] },
  // Bagley (and Gridley): the forecastle running back past the bridge to the funnel's casing, the one big trunked
  // stack, the tall director tower, the pole mast, the after deckhouse with the two after guns, measured on the ONI 54-I
  // destroyer silhouette (Dec. 1943) scaled by the published length (sources.md).
  'bagley': { cls: 'destroyer', L: 104.0, B: 10.9, fb: 5.0, fc: [9.5, 1.0], sheer: 1.4, guns: '38.5:1/127e 31:1/127e^2.1 -27.5:1/127e^3.6b -36.5:1/127e^1.5b', funnels: [[3.8, 11.3, 4.5, 3.0]], blocks: [[25, 12, 9.6, 3.0, 1], [9, -6, 6.4, 2.2, 1.5]], raised: [[24, 15, 9.6, 11.9, 2.0], [19.2, 15.8, 11.9, 15.2, 1.2]], masts: [[9, 21, 't']] },
  // Porter from FM 30-50 (1941) (profile): the forecastle 6.8 m to the second funnel, the superfiring twin mounts fore and
  // aft, the two funnels close together, the tripod foremast and the mainmast.
  'porter': { cls: 'destroyer', L: 116.2, B: 11.1, fb: 6.8, fc: [0, 1.7], guns: '36.8:2/127^-1.1 30.1:2/127^1.9 -29.6:2/127^1b -36.3:2/127^-1.1b', funnels: [[10.4, 7.6, 3.6], [-1.3, 7.6, 3.8]], blocks: [[22.9, 8.4, 15, 3.5]], masts: [[13, 23.4], [-15.2, 19.1]] },
  // Somers from FM 30-50 (1941) (profile): the forecastle 6.4 m, the twin mounts' places and heights, the single trunked
  // funnel, the tripod and the bridge.
  'somers': { cls: 'destroyer', L: 116.2, B: 11.0, fb: 6.4, fc: [-10, 1.3], guns: '38.6:2/127 30.7:2/127^1.7 -30.3:2/127^0.8b -37.4:2/127^-1b', funnels: [[1.9, 8.6, 4.7]], blocks: [[22.1, 13.7, 12.2, 3.5]], raised: [[22, 15, 12.2, 16.4, 2]], masts: [[11.9, 24.3]] },
  // Allen M. Sumner: the deck line falling from the bow to the stern, the three twin mounts, the two funnels, the
  // bridge and its director, the tripod and the after pole mast, measured on the ONI 54-I destroyer silhouette
  // (Dec. 1943) scaled by the published length (sources.md).
  'sumner': { cls: 'destroyer', L: 114.8, B: 12.5, fb: 5.0, hull: [[57.4, 6.3, 0.15], [50, 5.6, 2.8], [35, 5.0, 5.6], [15, 4.7, 6.2], [-10, 4.4, 6.25], [-35, 3.8, 5.6], [-57.4, 3.4, 4.0]], guns: '41:2/127 31:2/127^2.4 -41:2/127^1.2b', funnels: [[7.2, 9.0, 4.0, 2.8], [-6.8, 8.6, 4.0, 2.8]], blocks: [[27, 12.5, 9.8, 3.6, 1], [-15, -44, 6.0, 3.0]], raised: [[20, 15.5, 9.8, 13.5, 1.2]], masts: [[12.5, 22.3, 't'], [-5, 13.6]] },
  'gearing': { cls: 'destroyer', L: 119.0, B: 12.5, fb: 5.6, sheer: 2, guns: '44:2/127 36:2/127^2 -42:2/127b', funnels: [[10, 8, 3], [-6, 8, 3]], blocks: [[30, 22, 13, 3.5, 1]], masts: [[20, 18]] },
  'mitscher': { cls: 'destroyer', L: 150.3, B: 14.8, fb: 6.5, sheer: 3, guns: '56:1/127m -56:1/127mb', funnels: [[12, 9, 3.5], [-6, 9, 3.5]], blocks: [[36, 22, 14, 5, 1], [-14, -30, 11, 4]], masts: [[24, 20], [2, 18]] },
  'forrest-sherman': { cls: 'destroyer', L: 127.4, B: 13.7, fb: 6, sheer: 3, guns: '46:1/127m -40:1/127^2bm -52:1/127mb', funnels: [[8, 8, 3.2], [-10, 8, 3.2]], blocks: [[32, 16, 13, 4, 1]], masts: [[18, 20]] },
  'charles-f-adams': { cls: 'destroyer', L: 133.2, B: 14.3, fb: 6, sheer: 3, guns: '50:1/127m -54:1/127mb', funnels: [[10, 8, 3.2], [-10, 8, 3.2]], blocks: [[34, 16, 13, 4, 1], [-12, -22, 11, 4]], masts: [[16, 20], [-4, 18]], launchers: [{ x: -42, length: 5, width: 4, kind: 'box' }] },
  // Germany.
  // Raubtier (Wolf, Möwe): layout, deck line, funnels and masts from the ONI 204 profile (sources.md).
  'raubtier': { cls: 'destroyer', L: 92.6, B: 8.6, fb: 4.7, fc: [15, 2.0], sheer: 0.5, guns: '28:1/105 -26:1/105^1.5b -38:1/105b', funnels: [[12.5, 10.1, 4.6, 3.2, 0.05], [-6, 7.8, 3.2, 2.6]], blocks: [[23, 15, 9.0, 2.6, 0.5]], raised: [[21, 16, 9, 10.4, 2.0]], masts: [[14.5, 22.3]] },
  // Type 1934 and 1934A (Maass): low flush hull, layout, funnels and masts from the ONI 204 profile (sources.md).
  'type-1934a': { cls: 'destroyer', L: 119.0, B: 11.3, fb: 3.2, sheer: 1.2, guns: '47:1/127^0.7 38:1/127^2.9 -30:1/127^3.2b -39:1/127^2.2b -48:1/127b', funnels: [[17.5, 12.6, 5.0, 3.8, 0.08], [-1.5, 10.6, 4.5, 3.5, 0.06]], blocks: [[29.5, 14.5, 9.6, 3.0, 1.5], [3, -11, 7.7, 2.6], [-24, -48, 5.4, 3.0], [15, 10, 6.8, 2.0]], raised: [[28, 21, 9.6, 12, 2.0], [-27, -33, 5.4, 6.2, 2.4]], masts: [[21.5, 28.5]] },
  // Type 1936 (Karl Galster): flush hull, layout, funnels and masts from the ONI 204 profile (sources.md).
  'type-1936': { cls: 'destroyer', L: 123.4, B: 11.8, fb: 5.2, sheer: 1.4, guns: '51:1/127 42:1/127^0.5 -31:1/127^1.2b -40:1/127^0.8b -55:1/127b', funnels: [[15, 7.9, 5.0, 3.8, 0.06], [-5, 6.1, 4.0, 3.2]], blocks: [[30, 14.5, 10.5, 3.0, 1.5], [-1, -12, 7.8, 2.6], [-27, -49, 6.7, 3.0]], raised: [[28, 20, 10.5, 12.5, 2.0]], masts: [[18.5, 24.6]] },
  // Type 1936A (Narvik): forecastle to aft of the first funnel, layout, funnels, masts and gun places from the ONI 204
  // profile (sources.md); the twin 15 cm turret forward where the sheet's single gun stands.
  'type-1936a': { cls: 'destroyer', L: 127.0, B: 12.0, fb: 4.9, fc: [13.6, 1.6], sheer: 1.8, guns: '40.6:2/150 -28.1:1/150^2b -39.3:1/150^2b -46.7:1/150b', funnels: [[16.2, 9.0, 5.4, 3.8, 0.06], [-2.3, 8.4, 3.9, 3.0]], blocks: [[36.2, 29, 8.8, 3.0, 1], [30.1, 20, 10.5, 3.2, 1], [-23, -43.2, 5.6, 3.0], [0.5, -11, 7.1, 3.2]], raised: [[30, 23.3, 10.5, 12.6, 2.0]], masts: [[20.6, 22.5]] },
  'type-1936c': { cls: 'destroyer', L: 127.0, B: 12.2, fb: 6, sheer: 3, guns: '50:2/128 -38:2/128^2b -52:2/128b', funnels: [[10, 8, 3], [-4, 8, 3]], blocks: [[32, 24, 13, 4, 1]], masts: [[22, 18]] },
  'type-1939': { cls: 'destroyer', L: 102.5, B: 10.0, fb: 5.4, fc: [-6, 1.4], guns: '40:1/105 -30:1/105^2b -42:1/105b', funnels: [[6, 7, 3], [-6, 7, 3]], blocks: [[26, 20, 10, 3, 1]], masts: [[18, 14]] },
  'z51': { cls: 'destroyer', L: 114.3, B: 11.0, fb: 6, sheer: 3, guns: '44:1/128 36:1/128^2 -36:1/128^2b -46:1/128b', funnels: [[2, 8, 3.5]], blocks: [[28, 20, 12, 3.4, 1]], masts: [[18, 18]] },
  'z52': { cls: 'destroyer', L: 126.2, B: 12.0, fb: 6, sheer: 3, guns: '48:2/128 -36:2/128^2b -50:2/128b', funnels: [[4, 8, 3.6]], blocks: [[30, 22, 13, 3.6, 1]], masts: [[20, 18]] },
  // Russia and the Soviet Union.
  'novik': { cls: 'destroyer', L: 102.4, B: 9.5, fb: 4.8, sheer: 2, guns: '40:1/102 -40:1/102b 0:1/102', funnels: [[18, 7, 2.4], [10, 7, 2.4], [2, 7, 2.4], [-6, 7, 2.4]], blocks: [[30, 24, 9, 2.4, 1]], masts: [[24, 14], [-30, 12]] },
  // Derzky and Bespokoiny classes (Frunze, ex-Bystry; Kerch): the Novik's successors with three stacks - the long
  // raised forecastle running aft past the third stack, the low quarterdeck with the aft guns, the bridge over the
  // forward gun, two tall pole masts. Places along the hull from public-domain photographs of Frunze (sources.md),
  // corrected for their perspective by the stacks' widths; length and beam published, heights estimates.
  'frunze': {
    cls: 'destroyer', L: 98.0, B: 9.3, fb: 4.4,
    hull: [[49, 5.0, 0.15], [45, 4.85, 2.0], [40, 4.7, 3.3], [32, 4.55, 4.2], [20, 4.45, 4.6], [0, 4.4, 4.65], [-11.6, 4.4, 4.55], [-12.2, 2.5, 4.5], [-25, 2.45, 4.1], [-38, 2.4, 3.4], [-49, 2.4, 2.4]],
    guns: '34:1/102 -33:1/102^1.4b -43:1/102b',
    funnels: [[13, 5.4, 3.0], [3, 5.4, 3.0], [-7, 5.4, 3.0]],
    blocks: [[31, 22, 8.6, 2.6, 0.5], [-15, -30, 4.6, 2.2]],
    masts: [[24, 19], [-22, 16]],
    tt: [3, 2], ttAt: [11.4, 10],
    // The plumb stem (photos).
    more: { stem: 0.4 },
  },
  'opytny': { cls: 'destroyer', L: 113.5, B: 10.2, fb: 5.6, guns: '44:1/130 -38:1/130^2b -50:1/130b', funnels: [[6, 8, 3], [-6, 8, 3]], blocks: [[30, 22, 12, 3.5, 1]], masts: [[20, 16]] },
  'type-7u': { cls: 'destroyer', L: 112.5, B: 10.2, fb: 5.4, guns: '44:1/130 37:1/130^2 -38:1/130^2b -48:1/130b', funnels: [[8, 8, 3], [-4, 8, 3]], blocks: [[28, 22, 12, 3.2, 1]], masts: [[20, 16]] },
  'leningrad': { cls: 'destroyer', L: 127.5, B: 11.7, fb: 5.6, guns: '50:1/130 42:1/130^2 -38:1/130^2b -50:1/130b -58:1/130b', funnels: [[14, 8, 3], [4, 8, 3], [-6, 8, 3]], blocks: [[32, 26, 13, 3.5, 1]], masts: [[24, 18]] },
  'regele-ferdinand': { cls: 'destroyer', L: 101.9, B: 9.6, fb: 5.4, guns: '40:1/120 32:1/120^2 -36:1/120^2b -46:1/120b', funnels: [[6, 7, 2.8], [-4, 7, 2.8]], blocks: [[26, 20, 11, 3, 1]], masts: [[20, 14]] },
  'project-30bis': { cls: 'destroyer', L: 120.5, B: 11.8, fb: 6, sheer: 2, guns: '46:2/130 -46:2/130b', funnels: [[8, 8, 3.2], [-6, 8, 3.2]], blocks: [[32, 22, 13, 3.5, 1]], masts: [[22, 18], [-20, 14]] },
  'project-48': { cls: 'destroyer', L: 127.8, B: 11.7, fb: 6, guns: '50:2/130 41:2/130^2 -48:2/130b', funnels: [[8, 8, 3.4], [-6, 8, 3.4]], blocks: [[32, 22, 14, 4, 1]], masts: [[22, 18]] },
  'kotlin': { cls: 'destroyer', L: 126.1, B: 12.7, fb: 6, sheer: 2, guns: '48:2/130 -44:2/130b 34:4/45 -34:4/45^2b', funnels: [[8, 8, 3.4], [-8, 8, 3.4]], blocks: [[32, 20, 13, 4, 1]], masts: [[20, 18], [-2, 14]] },
  'project-41': { cls: 'destroyer', L: 133.8, B: 13.6, fb: 6, sheer: 2, guns: '50:2/130 -48:2/130b', funnels: [[10, 9, 3.6], [-8, 9, 3.6]], blocks: [[34, 22, 14, 4, 1]], masts: [[22, 20]] },
  // Britain.
  // V and W (as the AA "Wair" conversions, Vega among them): layout from the ONI 201-I silhouette (sources.md).
  'v-class': { cls: 'destroyer', L: 95.1, B: 9.0, fb: 6.2, fc: [10, 2.4], sheer: 0.5, guns: '29:2/102 -36:2/102^1.6b', funnels: [[12, 5.9, 3.0], [2.7, 5.5, 3.2]], blocks: [[24, 14, 10.3, 2.6, 1], [-24, -40, 6.0, 2.6], [-5, -10, 6.7, 2.0]], raised: [[21, 16, 10.3, 12.5, 1.6], [-14.5, -17, 3.8, 8.7, 1.0]], masts: [[14.8, 16.6]] },
  // A to I classes (G among them): layout from the ONI 201-I silhouette (sources.md).
  'g-class': { cls: 'destroyer', L: 98.5, B: 10.1, fb: 5.3, fc: [9, 1.9], sheer: 0.9, guns: '37:1/120 25:1/120^2.2 -33:1/120^2.6b -42:1/120b', funnels: [[8, 7.6, 3.6], [-4.5, 6.5, 3.0]], blocks: [[23, 9.5, 11.8, 2.6, 1], [-27, -41, 6.0, 2.8], [3, -1, 6.6, 2.0]], raised: [[-17, -21, 3.4, 8.2, 1.4]], masts: [[10, 20.2, 't']] },
  // Q to W classes (S, Saumarez): layout from the ONI 201-I silhouette (sources.md).
  's-class': { cls: 'destroyer', L: 110.5, B: 10.9, fb: 6.2, fc: [6, 2.2], sheer: 1.8, guns: '36:1/120 26:1/120^2.1 -19:1/120^2.5b -39:1/120^1.8b', funnels: [[2, 9.0, 5.0]], blocks: [[22, 8, 13.0, 3.0, 1], [-14, -22, 6.7, 2.4], [-32, -45, 6.0, 2.6], [-1, -7, 7.0, 2.0]], masts: [[8.5, 21.1, 'l'], [-29.5, 14.5]] },
  'hunt-ii': { cls: 'destroyer', L: 85.3, B: 9.6, fb: 4.8, fc: [-6, 1.2], guns: '34:2/102 27:2/102^2 -34:2/102b', funnels: [[0, 6, 2.8]], blocks: [[22, 14, 9, 3, 1]], masts: [[14, 13]] },
  'hunt-iii': { cls: 'destroyer', L: 85.3, B: 9.6, fb: 4.8, fc: [-6, 1.2], guns: '34:2/102 -34:2/102b', funnels: [[0, 6, 2.8]], blocks: [[24, 14, 9, 3, 1]], masts: [[14, 13]] },
  'hunt-iv': { cls: 'destroyer', L: 90.2, B: 10.4, fb: 5, guns: '36:2/102 28:2/102^2 -36:2/102b', funnels: [[2, 6.5, 3]], blocks: [[24, 14, 9.5, 3.2, 1]], masts: [[14, 14]] },
  // Tribal: layout from the ONI 201-I silhouette (sources.md).
  'tribal': { cls: 'destroyer', L: 115.1, B: 11.1, fb: 6.1, fc: [9.5, 2.7], sheer: 1.4, guns: '41:2/120 32:2/120^2.2 -36:2/120^3.8b -50.5:2/120b', funnels: [[6.5, 9.7, 3.8], [-7, 7.9, 3.5]], blocks: [[24.5, 10, 12.7, 3.0, 1], [36, 26, 8.6, 2.8], [-19, -46, 7.2, 3.0], [0, -20, 4.9, 1.6]], raised: [[-25, -28, 7.2, 11.3, 1.2]], masts: [[10, 20.7, 't']] },
  // J, K and N: layout from the ONI 201-I silhouette (sources.md).
  'j-class': { cls: 'destroyer', L: 108.7, B: 10.9, fb: 6.0, fc: [7, 2.7], sheer: 1.8, guns: '38:2/120 29:2/120^2 -38:2/120^3.1b', funnels: [[3, 9.5, 4.8]], blocks: [[23, 10, 12.5, 2.8, 1], [-26, -48, 6.4, 2.8], [0, -6, 6.0, 2.0]], raised: [[-19, -22, 3.3, 9.0, 1.0]], masts: [[7.5, 20.7, 't']] },
  'battle': { cls: 'destroyer', L: 115.5, B: 12.3, fb: 5.6, fc: [6, 1.3], guns: '44:2/114 36:2/114^2', funnels: [[0, 8, 3.6]], blocks: [[28, 18, 13, 4, 1]], masts: [[10, 16]] },
  'daring': { cls: 'destroyer', L: 118.9, B: 13.1, fb: 6, sheer: 2, guns: '44:2/114m 36:2/114^2m -46:2/114mb', funnels: [[0, 7, 4]], blocks: [[28, 14, 13, 4, 1]], masts: [[10, 18]] },
  // Japan.
  // Momi (and Wakatake, identical in appearance): the short raised forecastle, the low flush main deck, the well with
  // the forward tubes, the bridge, the two upright stacks, the gun platforms and the masts measured on the ONI 41-42
  // profile and plan (sources.md); the forecastle in front of the stacks is about 2.4 m above the main deck.
  'momi': {
    cls: 'destroyer', L: 85.3, B: 7.9, fb: 3.1,
    hull: [[42.65, 4.55, 0.15], [41, 4.5, 0.75], [39, 4.45, 1.4], [36, 4.4, 2.2], [32, 4.35, 2.8], [27.4, 4.3, 3.35], [26.8, 1.95, 3.4], [20, 1.9, 3.55], [10, 1.85, 3.8], [0, 1.85, 3.9], [-10, 1.8, 3.85], [-20, 1.8, 3.65], [-28, 1.75, 3.3], [-34, 1.75, 2.8], [-38, 1.72, 2.3], [-42.65, 1.72, 2.0]],
    guns: '30.6:1/120 2.05:1/120^2.0 -22.1:1/120^1.95b',
    funnels: [[8.4, 6.85, 3.0], [-2.8, 6.15, 2.0]],
    blocks: [[19.3, 11.4, 5.2, 2.2, 0.3], [19.3, 14.3, 7.95, 2.0, 0.3], [10.8, 4.8, 3.1, 1.6], [4.8, -0.9, 3.85, 2.2], [-17.3, -25.3, 3.74, 2.4]],
    masts: [[12.9, 18.8, 't', 3.3], [-18.5, 14.0, undefined, 2.0]],
    ttAt: [26.4, 36],
    more: { stem: 2.0 },
  },
  // Kamikaze and Mutsuki: one appearance (ONI 41-42: the Kamikazes' tubes in twin mounts, the Mutsukis' in triples).
  // The raised forecastle with the curved break, the well before the bridge with the first tubes, the low main deck,
  // the two raked stacks on the casing, the gun platform between them, the aft deckhouse with two guns and the
  // mainmast, measured on the ONI 41-42 profile and plan (sources.md).
  'kamikaze': {
    cls: 'destroyer', L: 102.6, B: 9.2, fb: 3.4,
    hull: [[51.3, 5.8, 0.15], [48, 5.55, 2.0], [43, 5.3, 3.2], [37, 5.05, 3.9], [32.6, 4.8, 4.05], [32.0, 3.3, 4.1], [22.8, 3.3, 4.4], [22.2, 2.2, 4.4], [10, 2.15, 4.6], [0, 2.15, 4.6], [-10, 2.1, 4.55], [-20, 2.05, 4.3], [-30, 2.0, 3.9], [-40, 2.0, 3.4], [-48, 2.0, 2.8], [-51.3, 2.0, 2.3]],
    guns: '33.3:1/120 6.6:1/120^2.6 -26.8:1/120^2.2b -34:1/120^2.2b',
    funnels: [[13.8, 8.2, 3.3], [-0.4, 7.9, 4.3]],
    blocks: [[23.0, 16.8, 6.8, 2.6, 0.5], [23.6, 18.7, 9.05, 2.2, 0.6], [17.0, -3.9, 3.4, 2.0], [10.1, 3.2, 4.8, 2.0], [-3.7, -8.6, 6.2, 2.0], [-24.6, -37.3, 4.16, 2.4], [-29.2, -32.0, 6.0, 1.5], [29.7, 25.2, 5.0, 1.6]],
    masts: [[18.1, 18.2, 't', 4.6], [-30.6, 14.8, undefined, 4.0]],
    ttAt: [-2.6, 12],
    more: { stem: 1.5 },
  },
  'mutsuki': {
    cls: 'destroyer', L: 102.7, B: 9.2, fb: 3.4,
    hull: [[51.35, 5.8, 0.15], [48, 5.55, 2.0], [43, 5.3, 3.2], [37, 5.05, 3.9], [32.6, 4.8, 4.05], [32.0, 3.3, 4.1], [22.8, 3.3, 4.4], [22.2, 2.2, 4.4], [10, 2.15, 4.6], [0, 2.15, 4.6], [-10, 2.1, 4.55], [-20, 2.05, 4.3], [-30, 2.0, 3.9], [-40, 2.0, 3.4], [-48, 2.0, 2.8], [-51.35, 2.0, 2.3]],
    guns: '33.3:1/120 6.6:1/120^2.6 -26.8:1/120^2.2b -34:1/120^2.2b',
    funnels: [[13.8, 8.2, 3.3], [-0.4, 7.9, 4.3]],
    blocks: [[23.0, 16.8, 6.8, 2.6, 0.5], [23.6, 18.7, 9.05, 2.2, 0.6], [17.0, -3.9, 3.4, 2.0], [10.1, 3.2, 4.8, 2.0], [-3.7, -8.6, 6.2, 2.0], [-24.6, -37.3, 4.16, 2.4], [-29.2, -32.0, 6.0, 1.5], [29.7, 25.2, 5.0, 1.6]],
    masts: [[18.1, 18.2, 't', 4.6], [-30.6, 14.8, undefined, 4.0]],
    ttAt: [-2.6, 12],
    more: { stem: 1.5 },
  },
  // Hatsuharu: deck line, forecastle, funnels, bridge, masts and tube places from the ONI 222-J profile with its
  // height scale (sources.md); the guns as built.
  'hatsuharu': { cls: 'destroyer', L: 109.5, B: 10.0, fb: 4.7, fc: [17.8, 1.4], sheer: 1.15, guns: '39.1:2/127 32:2/127^2 -36.5:2/127b', funnels: [[12.7, 8.4, 4.0, 3.0], [-3.1, 8.0, 3.4, 2.6]], blocks: [[29.4, 21.8, 11.7, 3.0, 1], [-16.8, -24.9, 5.6, 2.4]], raised: [[27.3, 22.0, 11.7, 14.3, 1.8]], masts: [[18.6, 17.1]] },
  // Shiratsuyu: deck line, forecastle break, bridge and director, funnels, masts and gun places measured on the
  // ONI 222-J profile of the Hatsuharu-Shigure class (sources.md); both after mounts stand level there.
  'shiratsuyu': { cls: 'destroyer', L: 107.5, B: 9.9, fb: 4.8, fc: [16, 1.7], sheer: 0.8, guns: '40:2/127 -31:1/127^1b -39:2/127^1b', funnels: [[12.4, 9, 3], [-3, 8.4, 3]], blocks: [[29, 22, 12.8, 3, 1]], raised: [[27.5, 23.5, 12.8, 14.6, 2]], sl: [[-10, 8.5]], masts: [[19, 16]] },
  // Kagero (Asashio-Kagero): forecastle break, the low main deck, gun and tube places, funnels, bridge and masts from
  // the ONI 222-J profile with its height scale (sources.md).
  'kagero': { cls: 'destroyer', L: 118.5, B: 10.8, fb: 4.8, fc: [24.7, 2.15], sheer: 1.3, guns: '42:2/127 -26:2/127^1.4b -33.6:2/127b', funnels: [[16.6, 8.8, 4.2, 2.8], [1.0, 7.6, 3.2, 2.4]], blocks: [[36.2, 26.8, 7.4, 3.2, 1]], masts: [[23.1, 20.8]] },
  // Matsu: the forecastle ending at the long low bridge, the widely spaced upright stacks, the quadruple tubes between
  // them, the aft deckhouse and the twin 5-inch on the stern, measured on the ONI 222-J profile (sources.md; its
  // height scale for the heights, the length published).
  'matsu': {
    cls: 'destroyer', L: 100.0, B: 9.4, fb: 5.3,
    hull: [[50, 6.6, 0.15], [46, 6.4, 1.65], [38, 6.0, 3.3], [30, 5.7, 4.2], [22, 5.4, 4.56], [19, 5.3, 4.65], [17.5, 4.5, 4.7], [15.5, 2.8, 4.7], [10, 2.7, 4.7], [-28, 2.7, 4.7], [-43, 2.7, 4.0], [-50, 2.7, 2.6]],
    guns: '34.2:1/127 -32.6:2/127b',
    funnels: [[8.4, 8.7, 2.2], [-9.9, 8.7, 2.2]],
    blocks: [[26.8, 13.0, 8.9, 2.8, 0.6], [24.5, 14.8, 11.2, 2.2, 0.5], [14.2, 6.6, 5.3, 2.0], [-7.9, -13.5, 5.3, 2.0], [-17.0, -26.4, 5.9, 2.4], [-2.3, -6.2, 7.9, 1.6]],
    // The foremast to its masthead (70 ft on the sheet's scale), not the thin pole above it.
    masts: [[12.1, 18.9, 't', 2.6], [-18.3, 13.2, undefined, 3.2]],
    ttAt: [5.7, 8],
    more: { stem: 2.8 },
  },
  'shimakaze': { cls: 'destroyer', L: 129.5, B: 11.2, fb: 5.6, fc: [22, 1.5], guns: '50:2/127 -38:2/127^2b -50:2/127b', funnels: [[12, 7.5, 3], [0, 7.5, 3]], blocks: [[34, 28, 12, 3.2, 1]], masts: [[26, 16]] },
  // Italy.
  // Turbine: deck line, bridge, funnels and masts measured on the broadside photo in ONI 202 (sources.md).
  'turbine': { cls: 'destroyer', L: 93.2, B: 9.2, fb: 5.2, fc: [24, 1.3], sheer: 0.8, guns: '39:2/120 -26:2/120^1.6b', funnels: [[20.5, 8.6, 4.4, 3.4], [12, 7.1, 3.6, 2.9]], blocks: [[37, 25, 12, 3.0, 1]], masts: [[25, 20.6]] },
  'freccia': { cls: 'destroyer', L: 96.2, B: 9.8, fb: 5, fc: [10, 1.2], guns: '38:2/120 -38:2/120b', funnels: [[2, 6.5, 3.4]], blocks: [[24, 16, 10, 3, 1]], masts: [[14, 14]] },
  // Maestrale (Grecale): forecastle to aft of the bridge, the low main deck, the big trunked funnel, bridge tower, gun
  // and tube places from the ONI 202 profile with its height scale (sources.md).
  'maestrale': { cls: 'destroyer', L: 106.7, B: 10.2, fb: 4.0, fc: [10.3, 1.8], sheer: 1.1, guns: '31:2/120 -33.2:2/120^2b', funnels: [[7.4, 8.5, 5.4, 3.6]], blocks: [[25.2, 13.4, 9.4, 3.0, 1], [-28.5, -39.8, 4.1, 2.6], [-14.4, -18.1, 5.0, 1.8], [1.3, -3.2, 5.1, 2.2]], raised: [[16.0, 13.4, 9.4, 14.4, 1.4]], masts: [[13.2, 13.4]] },
  // Soldati: the Oriani/Maestrale hull (106.7 x 10.2 m, the same lines), laid out as the Maestrale sheet; the fifth
  // gun (star shell) between the tube mounts.
  'soldati': { cls: 'destroyer', L: 106.7, B: 10.2, fb: 4.0, fc: [10.3, 1.8], sheer: 1.1, guns: '31:2/120 -33.2:2/120^2b -16.2:1/120', funnels: [[7.4, 8.5, 5.4, 3.6]], blocks: [[25.2, 13.4, 9.4, 3.0, 1], [-28.5, -39.8, 4.1, 2.6], [1.3, -3.2, 5.1, 2.2]], raised: [[16.0, 13.4, 9.4, 14.4, 1.4]], masts: [[13.2, 13.4]] },
  'navigatori': { cls: 'destroyer', L: 107.3, B: 10.2, fb: 5.2, fc: [14, 1.2], guns: '40:2/120 -2:2/120 -40:2/120b', funnels: [[10, 7, 3], [-12, 7, 3]], blocks: [[26, 18, 11, 3, 1]], masts: [[16, 15]] },
  'leone': { cls: 'destroyer', L: 113.4, B: 10.4, fb: 5.2, fc: [18, 1.3], guns: '42:2/120 35:2/120^2 -35:2/120^2b -44:2/120b', funnels: [[12, 7, 2.6], [4, 7, 2.6], [-4, 7, 2.6]], blocks: [[28, 22, 11, 3, 1]], masts: [[20, 15]] },
  'medaglie-d-oro': { cls: 'destroyer', L: 120.7, B: 12.1, fb: 5.6, sheer: 2, guns: '46:1/135 39:1/135^2 -40:1/135^2b -50:1/135b', funnels: [[2, 8, 3.6]], blocks: [[30, 22, 12, 3.6, 1]], masts: [[20, 17]] },
  'impetuoso': { cls: 'destroyer', L: 127.6, B: 13.2, fb: 6, sheer: 2, guns: '50:2/127m -50:2/127mb', funnels: [[8, 7, 3.6], [-8, 7, 3.6]], blocks: [[32, 14, 13, 4, 1]], masts: [[16, 20], [-2, 16]] },
  // Vifor (Aquila, Nibbio in Italian service): deck line, three widely spaced funnels and masts measured on a broadside photo, NH 55784 (sources.md).
  'vifor': { cls: 'destroyer', L: 94.7, B: 9.5, fb: 4.7, fc: [20, 0.8], guns: '36:1/120 -10:1/120 -36:1/120b', funnels: [[13.5, 6.6, 2.8], [1.5, 6.4, 2.8], [-11.5, 6.0, 2.8]], blocks: [[30, 21, 9.5, 2.8, 1]], masts: [[20, 21]] },
  // France.
  'bourrasque': { cls: 'destroyer', L: 105.8, B: 9.6, fb: 5, fc: [16, 1.3], guns: '40:1/130 33:1/130^2 -34:1/130^2b -44:1/130b', funnels: [[12, 7, 2.6], [4, 7, 2.6], [-4, 7, 2.6]], blocks: [[26, 20, 10, 3, 1]], masts: [[18, 14]] },
  'jaguar-1923': { cls: 'destroyer', L: 126.8, B: 11.4, fb: 5.6, fc: [20, 1.3], guns: '48:1/130 41:1/130^2 -34:1/130^2b -46:1/130b -56:1/130b', funnels: [[18, 8, 2.6], [12, 8, 2.6], [2, 8, 2.6], [-4, 8, 2.6]], blocks: [[32, 26, 12, 3.4, 1]], masts: [[24, 18]] },
  'guepard': { cls: 'destroyer', L: 130.2, B: 11.8, fb: 5.8, fc: [24, 1.3], guns: '50:1/138 43:1/138^2 -34:1/138^2b -46:1/138b -58:1/138b', funnels: [[18, 8, 2.8], [10, 8, 2.8], [2, 8, 2.8], [-6, 8, 2.8]], blocks: [[34, 28, 12, 3.4, 1]], masts: [[26, 18]] },
  'le-fantasque': { cls: 'destroyer', L: 132.4, B: 12.4, fb: 6, fc: [24, 1.3], guns: '52:1/138 45:1/138^2 -36:1/138^2b -48:1/138b -60:1/138b', funnels: [[16, 8, 3], [6, 8, 3], [-4, 8, 3]], blocks: [[34, 28, 12, 3.4, 1]], masts: [[26, 18]] },
  'mogador': { cls: 'destroyer', L: 137.5, B: 12.7, fb: 6, fc: [26, 1.4], guns: '54:2/138 46:2/138^2 -46:2/138^2b -58:2/138b', funnels: [[10, 8, 3.4], [-2, 8, 3.4]], blocks: [[34, 26, 13, 3.6, 1]], masts: [[26, 18]] },
};
/** Torpedo tube mounts by destroyer class: mounts, tubes in each (published armament; places estimates). */
const TT: Record<string, [number, number]> = {
  'clemson': [2, 3], 'farragut': [2, 4], 'mahan': [3, 4], 'bagley': [2, 4], 'porter': [2, 4], 'somers': [3, 4], 'sumner': [2, 5], 'gearing': [2, 5],
  'raubtier': [2, 3], 'type-1934a': [2, 4], 'type-1936': [2, 4], 'type-1936a': [2, 4], 'type-1936c': [2, 4], 'type-1939': [2, 3],
  'novik': [3, 3], 'opytny': [3, 3], 'type-7u': [2, 3], 'leningrad': [2, 4], 'regele-ferdinand': [2, 3], 'project-30bis': [2, 5], 'project-48': [2, 3], 'kotlin': [2, 5], 'project-41': [2, 5],
  'g-class': [2, 4], 's-class': [2, 4], 'hunt-iii': [1, 2], 'tribal': [1, 4], 'j-class': [2, 5], 'battle': [2, 4], 'daring': [2, 5],
  'momi': [2, 2], 'kamikaze': [2, 2], 'mutsuki': [2, 3], 'hatsuharu': [2, 3], 'shiratsuyu': [2, 4], 'kagero': [2, 4], 'matsu': [1, 4], 'shimakaze': [3, 5],
  'turbine': [2, 3], 'freccia': [2, 3], 'maestrale': [2, 3], 'soldati': [2, 3], 'navigatori': [2, 3], 'leone': [2, 3], 'medaglie-d-oro': [2, 3],
  'bourrasque': [2, 3], 'jaguar-1923': [2, 3], 'guepard': [2, 3], 'le-fantasque': [3, 3], 'mogador': [2, 3],
};
/**
 * What stands aft of the bridge and on it, by class (from the first ship pass, which drew only the bridge block): the
 * aft superstructure, its director, the searchlight towers, masts as they were (t tripod, l lattice), the funnels'
 * rake. Places and heights are estimates from the ships' general arrangement; any field here replaces the class's,
 * the lists of blocks, raised blocks, searchlights and directors are added to it.
 */
const AFT: Record<string, Partial<ShipO>> = {
  // Orion: the tripod foremast stood between the funnels (Centurion's ahead of them).
  'orion': { masts: [[9.7, 34.9, 't']], blocks: [[-21.9, -34.5, 10, 4]] },
  // Battleships and battlecruisers: the aft superstructure (the after conning position on the dreadnoughts, a whole
  // aft tower on the later ships), the mainmast, the aft director and the secondary guns on the superstructure deck.
  'delaware': { masts: [[22.6, 33.8, 'l'], [4.2, 33.8, 'l']], sl: [[-9, 19.9]] },
  'wyoming': { masts: [[28.4, 31.8, 'l'], [-36.3, 30.3, 't']], blocks: [[-30, -40, 12.5, 3.5]] },
  'new-york': { masts: [[19.8, 34, 't'], [-5.3, 26]], blocks: [[-24, -32, 14, 4.5]], dirs: [[-26, 18]] },
  'nevada': { masts: [[15.4, 34, 't'], [-19, 30, 't']], blocks: [[-12, -30, 15, 5]], dirs: [[-24, 20]], guns2: '22,12:1/127^1.2 12,12:1/127^1.2 -10,12:1/127^1.2b' },
  'pennsylvania': { masts: [[30, 36, 't'], [-18, 30, 't']], dirs: [[-20, 22]], guns2: '22,12:1/127^1.2 12,12:1/127^1.2 -8,12:1/127^1.2b' },
  'tennessee': { masts: [[26, 36, 't'], [-24, 22]], blocks: [[-14, -34, 16, 5]], dirs: [[-26, 20]] },
  'new-mexico': { masts: [[30, 24], [-20, 26]], blocks: [[-12, -30, 15, 5]], dirs: [[-24, 19]], guns2: '20,12:1/127^1.2 8,12:1/127^1.2 -8,12:1/127^1.2b' },
  'colorado': { masts: [[9, 29, 'l'], [-28.5, 27.4, 'l']], blocks: [[-22, -33, 13, 4]], guns2: '27,12:1/127^1.2 19,12:1/127^1.2 -21,12:1/127^1.2b' },
  'north-carolina': { blocks: [[-16, -34, 18, 6]], dirs: [[-26, 22]], masts: [[-6, 30], [-22, 20]] },
  'south-dakota': { blocks: [[-12, -30, 17, 6]], dirs: [[-22, 21]] },
  'iowa': { dirs: [[-30, 22]], masts: [[0, 32, 't'], [-24, 22]] },
  'alaska': { blocks: [[-16, -36, 16, 5.5]], dirs: [[-28, 20]], masts: [[-8, 28], [-24, 18]] },
  'nassau': { blocks: [[-17.7, -26.5, 11, 4]], masts: [[21, 31.1], [-24.8, 31.1]] },
  'helgoland': { blocks: [[-22.5, -33, 10.7, 4]] },
  'kaiser': { blocks: [[-13, -25, 10.9, 4]], raised: [[-13, -20, 10.9, 13.8, 3]] },
  'konig': { blocks: [[-14.5, -31, 13, 4]] },
  'von-der-tann': { blocks: [[-29.5, -40.6, 10.1, 4.5]], raised: [[-29.5, -34, 10.1, 14.3, 3]] },
  'derfflinger': { blocks: [[-10.7, -29.9, 10.6, 5]], raised: [[-10.7, -19, 10.6, 17.1, 4]] },
  'mackensen': { blocks: [[-20, -44, 13, 4]], masts: [[44, 28, 't'], [-14, 24]] },
  'ersatz-yorck': { blocks: [[-20, -46, 13.5, 4]], masts: [[42, 28, 't'], [-14, 24]] },
  'bayern': { blocks: [[-14, -38, 13.5, 4]], masts: [[32, 30, 't'], [-18, 22]] },
  'scharnhorst': { blocks: [[-13.6, -49.4, 12.5, 7]], raised: [[-24.7, -37, 12.5, 13.8, 4]], dirs: [[-30, 14.5, 1.8]], masts: [[6, 30.4, 'p', 22.7], [-39.5, 38.4]] },
  'gneisenau-380': { blocks: [[-13.6, -49.4, 12.5, 7]], raised: [[-24.7, -37, 12.5, 13.8, 4]], dirs: [[-30, 14.5, 1.8]], masts: [[6, 30.4, 'p', 22.7], [-39.5, 38.4]] },
  'gangut': { blocks: [[-42.3, -46.2, 14.2, 3]] },
  'imperatritsa-mariya': { blocks: [[-32, -44, 12.5, 3.5]] },
  'izmail': { blocks: [[-40, -52, 12.5, 3.5]] },
  'cavour-1933': { blocks: [[-12, -33, 12.6, 5]], guns2: '12,10:2/120^3 -16,10:2/120^3b' },
  'doria-1940': { blocks: [[-14, -31, 12.9, 5], [-31, -36, 18.9, 2.5]], guns2: '20,10:3/135^3 -22,10:3/135^3b' },
  'kronshtadt': { blocks: [[-18, -50, 16, 6], [-26, -42, 20, 4]], dirs: [[-36, 24, 1.8]], masts: [[-14, 28], [-44, 18]], guns2: '24,11:2/152^4 -22,11:2/152^4b' },
  'stalingrad': { blocks: [[-18, -56, 16, 6], [-26, -46, 20, 4]], dirs: [[-40, 24, 1.8]], guns2: '28,11:2/130^4 -26,11:2/130^4b' },
  'sovetsky-soyuz': { blocks: [[-18, -52, 17, 7], [-26, -44, 22, 4.5]], dirs: [[-38, 26, 2]] },
  'royal-sovereign': { blocks: [[-5, -30, 15, 5]], dirs: [[-26, 19]], masts: [[11.8, 37, 't'], [-22, 37, 't']], guns2: '6,10:2/102^3' },
  'invincible-1908': { blocks: [[-10.5, -33.6, 10.3, 5]], raised: [[-21.6, -33.6, 10.3, 12.1, 4]] },
  'colossus-1910': { blocks: [[-19.6, -28.4, 11, 4]], masts: [[20.7, 45.6, 't'], [-22.7, 10.4]] },
  'queen-mary': { blocks: [[-39.5, -59.4, 10.7, 4]], masts: [[30, 45.4, 't'], [-34.6, 45.4]] },
  'glorious': { blocks: [[-20, -50, 14, 4]], masts: [[36, 34, 't']] },
  'renown': { blocks: [[-20, -45, 12, 5], [-50, -68, 11, 4]], dirs: [[-30, 18]], masts: [[16, 36, 't'], [-39, 33]], guns2: '24,11:2/114^3 10,11:2/114^3 -10,11:2/114^3b' },
  'nelson': { blocks: [[-38, -83, 13, 5]], masts: [[-70, 39]] },
  'warspite': { blocks: [[-20, -40, 15, 5]], dirs: [[-34, 19]], masts: [[11.5, 41], [-30.7, 41]], guns2: '2,11:2/102^3 -6,11:2/102^3' },
  'barham': { blocks: [[-20.5, -39, 14, 4.5]], dirs: [[-33, 18]], masts: [[16, 36, 't'], [-28.6, 41]], guns2: '2,11:2/102^3' },
  'hood': { blocks: [[-14, -50, 15, 5], [-38, -48, 19, 3.5]], dirs: [[-44, 22]], masts: [[44, 36, 't'], [-14, 26]], guns2: '12,12:2/102^3 -4,12:2/102^3 -20,12:2/102^3' },
  'vanguard': { blocks: [[-16, -46, 16, 6]], dirs: [[-34, 22]], guns2: '26,12:2/133^3 14,12:2/133^3 -26,12:2/133^3b -38,12:2/133^3b' },
  'lion-1938': { blocks: [[-18, -46, 16, 6]], dirs: [[-34, 22]], guns2: '24,12:2/133^3 12,12:2/133^3 -24,12:2/133^3b -36,12:2/133^3b' },
  'kawachi': { blocks: [[-26.5, -38.2, 13.6, 4]] },
  'kongo': { blocks: [[0, -19, 12, 5]], dirs: [[-15, 22]], masts: [[-6, 36, 't'], [-70, 20]], guns2: '8,10:2/127^5 -4,10:2/127^5' },
  'fuso': { blocks: [[-42, -51, 22, 3.5]], guns2: '6,10:2/127^5' },
  'ise': { blocks: [[-44, -55, 20, 3.5]], guns2: '6,10:2/127^5 -2,10:2/127^5' },
  'nagato': { blocks: [[13, -21, 14, 6], [-8, -21, 21, 3.5]], dirs: [[-14, 23]], masts: [[-25, 32, 't']], guns2: '6,10:2/127^5 -4,10:2/127^5' },
  'tosa': { blocks: [[-34, -50, 13, 4]], masts: [[40, 32, 't'], [-40, 22]] },
  'amagi': { blocks: [[-20, -58, 13, 4]], masts: [[44, 32, 't'], [-30, 22]] },
  'courbet': { blocks: [[-1.3, -12.5, 11.4, 4.5], [-17.6, -26.3, 11.4, 4]], masts: [[10.3, 30.6], [-23.4, 23]] },
  'bretagne': { blocks: [[-25.7, -34.3, 13.1, 4]], masts: [[22.7, 28, 't'], [-26.7, 24]] },
  'dunkerque': { blocks: [[-8, -40, 16, 6]], dirs: [[-20, 20]] },
  'richelieu': { blocks: [[-10, -44, 16, 6]], dirs: [[-24, 21]] },
  'caracciolo': { blocks: [[-18, -44, 13, 4]] },
  'littorio': { blocks: [[-10, -48, 13.5, 6], [-28, -35, 25.8, 2.5]], dirs: [[-50, 15.8]] },
  'cavour-1915': { blocks: [[-20.7, -28.3, 13.1, 4]] },
  'dante-alighieri': { blocks: [[-21.5, -38.4, 9.8, 5]] },
  // United States cruisers.
  'omaha': { blocks: [[-40, -52.5, 10.5, 4]], dirs: [[-27, 13.5]], sl: [[-12, 14]], masts: [[40, 25.6, 't'], [-34.8, 27.5, 't']], launchers: [{ x: -8, length: 5, width: 2.2, kind: 'tubes', count: 1, elevation: 0 }] },
  'northampton': { blocks: [[-12, -31.6, 13, 6.5], [-50.3, -57.6, 15.5, 4]], dirs: [[-30, 19]], sl: [[-1, 17]], masts: [[25, 31.4, 't'], [-53.6, 25.2, 't']] },
  'portland': { blocks: [[-12, -21.4, 14, 6.5], [-21.4, -33, 15.2, 4], [-51, -56, 13.6, 3.5]], dirs: [[-30, 19]], sl: [[-1, 17]], masts: [[24.9, 29, 't'], [-54.8, 19.7, 't']] },
  // The searchlight platforms round the after funnel (CA-38 outboard profile).
  'new-orleans': { sl: [[6.5, 14.2]] },
  'pensacola': { blocks: [[-16.6, -24, 15.6, 4.5], [-34, -41, 13, 4]], dirs: [[-28, 17]], sl: [[-2, 16]], masts: [[30, 33, 't'], [-37.5, 23.4, 't']] },
  'brooklyn': { blocks: [[-10, -30, 13.5, 6], [-14, -26, 17, 4]], dirs: [[-24, 20]], sl: [[0, 16]] },
  'cleveland': { blocks: [[-12, -30, 13, 6.5]], dirs: [[-22, 19]], masts: [[16, 26, 't'], [-10, 22]] },
  'fargo': { blocks: [[-10, -30, 13, 6.5]], dirs: [[-22, 19]], masts: [[16, 26, 't'], [-10, 22]] },
  'atlanta': { blocks: [[-14, -32, 13, 5], [-18, -28, 15.5, 3.5]], dirs: [[-26, 18]], masts: [[14, 26, 't'], [-14, 18]], launchers: [{ x: -2, length: 5, width: 2.2, kind: 'tubes', count: 1, elevation: 0 }] },
  'worcester': { blocks: [[-14, -36, 14, 7], [-18, -30, 17, 5]], dirs: [[-26, 20]], masts: [[16, 28, 't'], [-14, 20]] },
  'baltimore': { blocks: [[-14, -32, 13.5, 7], [-18, -28, 17, 5]], dirs: [[-26, 20]], masts: [[16, 28, 't'], [-16, 22]] },
  'oregon-city': { blocks: [[-10, -32, 13.5, 7], [-14, -26, 17, 5]], dirs: [[-24, 20]], masts: [[16, 28, 't'], [-16, 22]] },
  'des-moines': { blocks: [[-14, -36, 14.5, 7.5], [-18, -30, 18, 5.5]], dirs: [[-28, 21]], masts: [[10, 30, 't'], [-18, 24]] },
  // German cruisers.
  'pillau': { blocks: [[-18, -28, 10.5, 2.5]], sl: [[-6, 12.5]] },
  'emden-1925': { blocks: [[-24, -40, 10.8, 3.5]], sl: [[-8, 13]], masts: [[17, 23.4, 't'], [-34, 18.3]] },
  'konigsberg': { blocks: [[-5.2, -17.7, 11.2, 4.5]], dirs: [[-11.5, 13.4, 1.4]], masts: [[37, 24.6, 'p', 13.4], [-5.2, 23.6]], launchers: [{ x: -2, length: 6, width: 2.4, kind: 'tubes', count: 1, elevation: 0 }] },
  'leipzig': { blocks: [[-5.8, -22.6, 10.4, 5]], dirs: [[-8.7, 15.2, 1.6]], masts: [[36, 25.6, 'p', 20.8], [8.5, 25.6]], launchers: [{ x: -8, length: 6, width: 2.4, kind: 'tubes', count: 1, elevation: 0 }] },
  'deutschland': { blocks: [[-12, -26, 13.5, 5.5]], dirs: [[26, 31, 2.0], [-20, 14.8, 1.6]], masts: [[26, 25.3, 'p', 21.8], [-2, 26.3]] },
  'hipper': { blocks: [[-19, -41, 10.8, 6]], raised: [[-28, -36, 10.8, 15.9, 3.5]], dirs: [[21.5, 30.5, 2.0], [-32, 16.6, 1.6]], masts: [[17.3, 31.2, 'p', 22.4], [-15.5, 39.9]], launchers: [{ x: -6, length: 7, width: 2.4, kind: 'tubes', count: 1, elevation: 0 }] },
  // Soviet cruisers.
  'krasny-kavkaz': { blocks: [[-22, -32, 10.5, 3]], sl: [[-8, 13]] },
  'svetlana': { blocks: [[-20, -30, 10, 2.5]], sl: [[-10, 12]] },
  'kirov-1936': { blocks: [[-12, -32, 12, 5], [-16, -28, 15, 3.5]], dirs: [[-24, 18]], masts: [[26, 28, 't'], [-18, 22]] },
  'maxim-gorky': { blocks: [[-12, -32, 12, 5], [-16, -28, 15, 3.5]], dirs: [[-24, 18]], masts: [[-18, 22]] },
  'chapayev': { blocks: [[-14, -34, 12, 5.5], [-18, -30, 15, 4]], dirs: [[-26, 18]], masts: [[30, 28, 't'], [-18, 22]] },
  'sverdlov': { blocks: [[-16, -40, 12.5, 6], [-20, -34, 15.5, 4.5]], dirs: [[-30, 19, 1.6]], masts: [[22, 28, 't'], [-20, 24, 't']], launchers: [{ x: -6, length: 7, width: 2.4, kind: 'tubes', count: 1, elevation: 0 }] },
  // British cruisers.
  'hawkins': { blocks: [[-28.2, -42, 9.3, 4]], dirs: [[-35, 11.5, 1.2]], masts: [[30.1, 30.7, 't'], [-20.4, 29.2, 't']] },
  'emerald': { blocks: [[-22, -32, 11, 3.5]], dirs: [[-28, 14]], masts: [[30, 26, 't'], [-28, 20]] },
  'arethusa': { blocks: [[-25.3, -47.2, 8.8, 4]], dirs: [[-46.5, 11.6, 1.2]], masts: [[13.3, 27.7, 't'], [-41.4, 25.9, 't']] },
  'leander': { masts: [[19.5, 30.7, 't'], [-35, 29.7, 't']] },
  'dido': { blocks: [[-22, -33, 10.5, 4]], dirs: [[-31, 13, 1.2]], masts: [[10.7, 25.8, 't'], [-29.5, 25.8, 't']] },
  'kent': { blocks: [[-23.5, -55, 10.1, 5]], dirs: [[-29, 20.2, 1.4]], masts: [[26.7, 24.0, 't'], [-38.6, 23.3, 't']] },
  'london-1941': { blocks: [[-14, -32, 15, 6], [-18, -28, 18, 4]], dirs: [[-26, 21]], masts: [[16, 30, 't'], [-24, 24]] },
  'york': { blocks: [[-12, -26, 14, 4.5], [-16, -24, 16.5, 3]], dirs: [[-22, 19]] },
  'southampton': { blocks: [[-25.8, -39.3, 10.5, 5]], dirs: [[-37, 19.3, 1.4]], masts: [[22.4, 32.3, 't'], [-28, 26.9, 't']] },
  'belfast': { blocks: [[-12, -32, 13, 6], [-16, -28, 15.5, 4.5]], dirs: [[-24, 18]], masts: [[22, 30, 't'], [-20, 26, 't']] },
  'fiji': { blocks: [[-26.6, -42.8, 11.4, 5]], dirs: [[-41, 14.5, 1.4]], masts: [[22, 28.4, 't'], [-33, 27.6, 't']] },
  'tiger-1959': { masts: [[18, 26, 'l'], [-6, 22, 'l']] },
  // Japanese cruisers: the funnels raked.
  'kuma': { blocks: [[-17.5, -38, 9, 3]], sl: [[-13.8, 11]], masts: [[34.6, 25, 't'], [-45, 20.3]], rake: 0.1 },
  'sendai': { blocks: [[-14.3, -25, 8, 3]], sl: [[-18.8, 11]], masts: [[36.7, 20.4, 't'], [-33.3, 22.3, 't']], rake: 0.1 },
  'yubari': { blocks: [[-13.2, -17, 9.5, 3]], masts: [[17.3, 20, 't'], [-26.9, 16]], rake: 0.25 },
  'furutaka': { blocks: [[-5.3, -16.4, 11.7, 4.5], [-16.4, -27.4, 10, 3.5], [-35.5, -50, 10.7, 4]], dirs: [[-11.8, 15.3]], masts: [[19.4, 26], [-46.8, 24.4, 't']], rake: 0.15 },
  'myoko': { blocks: [[-10, -26, 11.5, 5.5], [-14, -24, 14, 3.5]], dirs: [[-22, 17]], masts: [[19.5, 26.9, 't'], [-14.1, 29]], rake: 0.18 },
  'mogami': { blocks: [[-12, -28, 11.5, 5], [-14, -24, 14, 3.5]], dirs: [[-20, 17]], masts: [[20.1, 23.7, 't'], [-11.8, 24.7, 't']], rake: 0.12 },
  'mogami-1943': { dirs: [[-20, 17]], masts: [[20.1, 23.7, 't'], [-11.8, 24.7, 't']], rake: 0.12 },
  'tone': { blocks: [[-8.2, -28, 14, 5], [-22.8, -56.4, 10.1, 4.5]], dirs: [[-12.5, 18.5]], masts: [[9.5, 27.1, 't'], [-27.2, 23.6, 't']], rake: 0.12 },
  'agano': { blocks: [[-14, -28, 10.5, 4], [-16, -24, 13, 3]], dirs: [[-22, 16]], masts: [[24, 24, 't'], [-10, 20]], rake: 0.12 },
  'oyodo': { masts: [[26, 26, 't'], [-6, 22]], rake: 0.12 },
  'ikoma': { blocks: [[-12.5, -18.6, 10.7, 4]] },
  'kurama': { blocks: [[-18.7, -26, 11.1, 4]], masts: [[25.9, 41.1, 't'], [-15.2, 41.9, 't']] },
  // Italian cruisers.
  'trento': { blocks: [[-12, -27, 12, 4.5], [-28, -40, 10.5, 3.5]], dirs: [[-36, 13]], masts: [[27, 20, 't'], [-13, 18, 't']] },
  'zara': { blocks: [[-11, -24, 9, 5], [-26, -32, 9.4, 4]], dirs: [[-29.5, 13.6]], masts: [[18, 25.5, 't'], [-13, 33, 't']] },
  'giussano': { blocks: [[-9, -16, 9.5, 4]], masts: [[25.7, 16], [-7.3, 13]] },
  'montecuccoli': { blocks: [[-26, -37, 9.5, 4.5]] },
  'abruzzi': { blocks: [[-2, -12, 11, 4.5], [-27.5, -31, 13.3, 3]], masts: [[24.5, 14, 't'], [-26.5, 17.4]] },
  'etna': { blocks: [[-12, -24, 10.5, 4]] },
  'capitani-romani': { blocks: [[-12, -22, 10, 3.5]], dirs: [[-18, 13]] },
  // French cruisers.
  'jeanne-d-arc': { blocks: [[-14, -28, 12, 4.5]], dirs: [[-22, 15]] },
  'duguay-trouin': { blocks: [[-14, -28, 11.5, 4]], dirs: [[-22, 15]], masts: [[28, 26, 't'], [-24, 22]] },
  'suffren': { blocks: [[-14, -30, 12.5, 4.5], [-18, -26, 14.5, 3]], dirs: [[-24, 17]], masts: [[28, 28, 't'], [-20, 22, 't']] },
  'algerie': { blocks: [[-12, -30, 12.5, 5], [-16, -26, 15, 3.5]], dirs: [[-22, 18]] },
  'emile-bertin': { blocks: [[-12, -26, 11, 4]], dirs: [[-20, 15]] },
  'la-galissoniere': { blocks: [[-14, -30, 12, 4.5], [-18, -26, 14.5, 3]], dirs: [[-24, 17]] },

  // United States destroyers: the 5-inch/38 in enclosed gunhouses forward.
  'clemson': { masts: [[17.5, 26.5], [-31.5, 12.2]] },
  'mahan': { masts: [[11.5, 21.5, 't'], [-16.5, 7.3]] },
  'bagley': { guns: '38.5:1/127e 31:1/127e^2.1 -27.5:1/127e^3.6b -36.5:1/127e^1.5b', masts: [[9, 21, 't'], [-15, 7.5]], blocks: [[-20, -38.5, 5.6, 2.6], [-12.8, -17, 6.3, 1.5]], raised: [[-20.5, -24.5, 5.6, 9.8, 1.5]] },
  'porter': { masts: [[13, 23.4, 't'], [-15.2, 19.1]], blocks: [[-17, -23, 13.3, 2.5]] },
  'somers': { masts: [[11.9, 24.3, 't']] },
  'sumner': { blocks: [[-16, -28, 8.6, 3]], dirs: [[-22, 10.6, 1]], masts: [[12.5, 22.3, 't'], [-5, 13.6]] },
  'gearing': { blocks: [[-18, -30, 8.6, 3]], dirs: [[-24, 10.6, 1]], masts: [[20, 18, 't']] },
  'mitscher': { masts: [[24, 20, 'l'], [2, 18, 'l']] },
  'forrest-sherman': { blocks: [[-14, -34, 10, 4]], masts: [[18, 20, 't'], [-2, 14, 'l']] },
  'charles-f-adams': { masts: [[16, 20, 'l'], [-4, 18, 'l']] },
  // German destroyers.
  'raubtier': { masts: [[14.5, 22.3], [-7.5, 13.1]] },
  'type-1934a': { masts: [[21.5, 28.5], [-24, 11.5]] },
  'type-1936': { masts: [[18.5, 24.6], [-35, 9.6]] },
  'type-1936a': { masts: [[20.6, 22.5, 't'], [-33.8, 10.9, 'p', 2.2]], sl: [[-5.7, 10.5]], ttAt: [10.4, 27.4] },
  'type-1936c': { blocks: [[-24, -30, 8.4, 2.4]], masts: [[22, 18, 't'], [-22, 10]] },
  'type-1939': { masts: [[18, 14, 't']] },
  // Soviet destroyers.
  'novik': { blocks: [[-30, -38, 6.6, 2.2]], masts: [[24, 14], [-30, 12]] },
  'opytny': { masts: [[20, 16, 't'], [-22, 10]] },
  'type-7u': { masts: [[20, 16, 't'], [-22, 10]] },
  'leningrad': { masts: [[24, 18, 't'], [-26, 10]] },
  'regele-ferdinand': { masts: [[20, 14, 't'], [-20, 9]] },
  'project-30bis': { masts: [[22, 18, 't'], [-20, 14]] },
  'project-48': { masts: [[22, 18, 't'], [-20, 12]] },
  'kotlin': { masts: [[20, 18, 't'], [-2, 14, 't']] },
  'project-41': { masts: [[22, 20, 't'], [-10, 14]] },
  // British destroyers.
  'g-class': { masts: [[10, 20.2, 't']] },
  's-class': { masts: [[8.5, 21.1, 'l'], [-29.5, 14.5]] },
  'hunt-ii': { masts: [[14, 13, 't']] },
  'hunt-iii': { masts: [[14, 13, 't']] },
  'hunt-iv': { masts: [[14, 14, 't']] },
  'tribal': { masts: [[10, 20.7, 't']] },
  'j-class': { masts: [[7.5, 20.7, 't']] },
  'battle': { blocks: [[-14, -24, 8.6, 3]], dirs: [[-20, 10.6, 1.2]], masts: [[10, 16, 'l']] },
  'daring': { masts: [[10, 18, 'l']] },
  // Japanese destroyers: the funnels raked, the foremast a tripod, a short mainmast aft.
  'momi': { rake: 0.02, sl: [[-5.9, 5.2]] },
  'kamikaze': { rake: 0.1 },
  'mutsuki': { rake: 0.1 },
  'hatsuharu': { masts: [[18.6, 17.1, 't'], [-23.0, 12.0]], rake: 0.15, sl: [[-6.5, 7.7]], ttAt: [7.4, 16.6] },
  'shiratsuyu': { masts: [[19, 16, 't'], [-24, 13, 't']], rake: 0.15 },
  'kagero': { funnels: [[16.6, 8.8, 4.2, 2.8], [1.0, 7.6, 3.2, 2.4]], masts: [[23.1, 20.8, 't'], [-18.4, 12.8]], rake: 0.14, blocks: [[32, 26.3, 13.3, 2.6]], sl: [[-3.0, 8.8]], ttAt: [11.6, 17.2] },
  'matsu': { rake: 0.02, sl: [[-12.6, 7.1]] },
  'shimakaze': { masts: [[26, 16, 't'], [-30, 10]], rake: 0.14 },
  // Italian destroyers.
  'turbine': { masts: [[25, 20.6], [-18, 24]] },
  'freccia': { masts: [[14, 14, 't'], [-18, 8]] },
  'maestrale': { masts: [[13.2, 13.4, 't'], [-28.2, 15.2]], ttAt: [-5.9, 13.8] },
  'soldati': { masts: [[13.2, 13.4, 't'], [-28.2, 15.2]], ttAt: [-5.9, 13.8] },
  'navigatori': { masts: [[16, 15, 't'], [-22, 9]] },
  'leone': { masts: [[20, 15, 't'], [-24, 10]] },
  'medaglie-d-oro': { masts: [[20, 17, 't']] },
  'vifor': { masts: [[20, 21], [-23, 16]] },
  // French destroyers.
  'bourrasque': { masts: [[18, 14, 't'], [-22, 9]] },
  'jaguar-1923': { masts: [[24, 18, 't'], [-28, 10]] },
  'guepard': { masts: [[26, 18, 't'], [-28, 10]] },
  'le-fantasque': { masts: [[26, 18, 't'], [-28, 10]] },
  'mogador': { masts: [[26, 18, 't'], [-30, 10]] },
  // Destroyers of the later lists.
  'gleaves': { guns: '38:1/127e 31:1/127e^2 -31:1/127^2b -42:1/127b', masts: [[18, 17]] },
  'akizuki': { masts: [[16.5, 15.5, 't'], [-19, 10.5]], rake: 0.16, sl: [[-9, 11]] },
  'fubuki': { masts: [[20.1, 20.3, 't'], [-29.2, 14.4]], rake: 0.12, sl: [[-6.6, 9.9]] },
  'yugumo': { masts: [[20.5, 15, 't'], [-23.5, 13]], rake: 0.14, funnels: [[13, 9.5, 3.6, 2.8], [-2.6, 8.2, 3, 2.4]] },
  'tashkent': { masts: [[24, 20, 't'], [-24, 14]] },
  'abdiel': { masts: [[17, 20, 't'], [-26, 12]] },
  'centurion-1911': { blocks: [[36.5, 20.9, 13.3, 6], [-22.7, -32.3, 13.9, 4]], raised: [[34, 26, 13.3, 16.3, 4], [30, 21, 16.3, 22.3, 2.5], [-24, -27.5, 13.9, 19.3, 2]] },
};

/** A class with its aft parts (see `AFT`) and the director on its bridge, for the cruisers and destroyers of the 1910s-50s. */
function withAft(name: string, o: ShipO): ShipO {
  const a = AFT[name];
  const r: ShipO = a ? { ...o, ...a, blocks: [...(o.blocks ?? []), ...(a.blocks ?? [])], raised: [...(o.raised ?? []), ...(a.raised ?? [])], sl: [...(o.sl ?? []), ...(a.sl ?? [])], dirs: [...(o.dirs ?? []), ...(a.dirs ?? [])], launchers: [...(o.launchers ?? []), ...(a.launchers ?? [])] } : { ...o };
  if (!a?.sl?.length) delete r.sl;
  if (a?.guns2) r.guns = `${a.guns ?? o.guns ?? ''} ${a.guns2}`;
  // The main director (or rangefinder) on the bridge's roof.
  const bridge = (o.blocks ?? []).filter(([x0]) => x0 > 0).sort((p, q) => q[2] - p[2])[0];
  if (bridge && /cruiser|destroyer/.test(o.cls) && (o.cls !== 'destroyer' || o.L < 140)) {
    const [x0, x1, z] = bridge;
    r.dirs = [...(r.dirs ?? []), [x1 + (x0 - x1) * 0.4, z + 1.2, o.cls === 'destroyer' ? 1.0 : 1.4]];
  }
  return r;
}

for (const [name, o] of Object.entries(S)) N[name] = ship(withAft(name, TT[name] ? { ...o, tt: TT[name] } : o));
// The Gnevny-class Type 7 keeps its catalogue name, now drawn from its layout: one funnel, two guns fore and aft, the
// two triple torpedo tube mounts on the centre line aft of the funnel.
N['type-7-destroyer'] = ship({ cls: 'destroyer', L: 112.8, B: 10.2, fb: 5.4, guns: '44:1/130 37:1/130^2 -38:1/130^2b -48:1/130b', funnels: [[2, 8, 3.6]], blocks: [[28, 22, 12, 3.2, 1]], masts: [[20, 16]], tt: [2, 3] });

// ---------------------------------------------------------------- coastal forces and escorts by class

const C: Record<string, Parameters<typeof ship>[0]> = {
  // Motor torpedo boats and gunboats: a low planing hull, the bridge, guns and torpedo tubes along the sides.
  'elco-80': { cls: 'torpedo-boat', L: 24.4, B: 6.3, fb: 1.6, sheer: 0.6, guns: '6:2/13^0.6 -6,1.8:2/13^0.6 -10:1/40b', blocks: [[5, 1, 2.9, 1.4, 0.6]], masts: [[1, 3]], launchers: [{ x: 2, length: 6, width: 1.2, kind: 'tubes', count: 2, elevation: 0 }] },
  'higgins-78': { cls: 'torpedo-boat', L: 23.8, B: 6.1, fb: 1.5, sheer: 0.5, guns: '7:1/20 -5,1.6:2/13^0.5 -10:1/40b', blocks: [[4, 0, 2.8, 1.5, 0.4]], masts: [[0, 3]], launchers: [{ x: 1, length: 6, width: 1.2, kind: 'tubes', count: 2, elevation: 0 }] },
  'vosper-mtb': { cls: 'torpedo-boat', L: 22.0, B: 5.9, fb: 1.5, sheer: 0.6, guns: '-6:1/20b 4,1.5:2/8^0.4', blocks: [[3, 0, 2.6, 1.3, 0.5]], masts: [[0, 3]], launchers: [{ x: 0, length: 6, width: 1.2, kind: 'tubes', count: 1, elevation: 0 }] },
  'mas-boat': { cls: 'torpedo-boat', L: 18.0, B: 4.7, fb: 1.3, sheer: 0.5, guns: '-5:1/20b', blocks: [[3, -1, 2.3, 1.2, 0.4]], launchers: [{ x: 0, length: 5, width: 1, kind: 'tubes', count: 1, elevation: 0 }] },
  'vtb-boat': { cls: 'torpedo-boat', L: 20.0, B: 4.5, fb: 1.4, sheer: 0.5, guns: '-6:1/20b 3:2/13^0.4', blocks: [[4, 0, 2.5, 1.3, 0.4]], launchers: [{ x: -1, length: 5, width: 1, kind: 'tubes', count: 1, elevation: 0 }] },
  'fairmile-b': { cls: 'patrol-boat', L: 34.1, B: 5.6, fb: 2.2, sheer: 0.8, guns: '10:1/76 -12:1/20b', blocks: [[6, 0, 4.6, 1.8, 0.6]], masts: [[3, 5]] },
  'fairmile-d': { cls: 'torpedo-boat', L: 35.1, B: 6.4, fb: 2.4, sheer: 1.0, guns: '12:1/57 4,2:2/13^1 -10:1/57b', blocks: [[6, 0, 5.0, 2.2, 0.6]], masts: [[2, 5]], launchers: [{ x: -3, length: 6, width: 1.3, kind: 'tubes', count: 2, elevation: 0 }] },
  'r-boot': { cls: 'patrol-boat', L: 37.8, B: 5.8, fb: 2.2, sheer: 0.8, guns: '12:1/20 -12:1/37b', blocks: [[4, -2, 4.4, 2, 0.6]], masts: [[0, 6]], funnels: [[-3, 2, 1.2]] },
  'project-183': { cls: 'torpedo-boat', L: 25.4, B: 6.2, fb: 1.6, sheer: 0.6, guns: '7:2/25 -8:2/25b', blocks: [[4, -2, 3.2, 1.8, 0.5]], masts: [[0, 4]], launchers: [{ x: -2, length: 6, width: 1.2, kind: 'tubes', count: 1, elevation: 0 }] },
  // Project 206 (Shershen): hull deck line and plan, the long narrow deckhouse, the two AK-230 turrets, the four tubes
  // along the sides, the lattice mast with its radome and the director, measured on the CC BY three-view by Ebs08 (sources.md).
  'project-206': {
    cls: 'torpedo-boat', L: 34.7, B: 6.7, fb: 2.0, transom: 0.95,
    hull: [[17.3, 2.65, 0.05], [15.9, 2.55, 1.0], [14.2, 2.45, 1.9], [10.5, 2.3, 2.65], [6.7, 2.15, 3.1], [3, 2.0, 3.3], [-3, 1.85, 3.35], [-10, 1.7, 3.3], [-17.1, 1.5, 3.2]],
    guns: '8:2/30m^0.3 -11.1:2/30bm^0.3',
    blocks: [[6.3, 2.3, 4.1, 1.05, 0.6], [2.3, -9.6, 3.7, 1.05], [6.0, 2.3, 4.8, 1.0, 0.5]],
    raised: [[-3.0, -4.3, 4.1, 6.0, 0.6]],
    masts: [[1.1, 7.15, 'l', 2.15]],
    radars: [{ x: 1.1, up: 5.5, kind: 'dome', size: 1.4 }],
    launchers: [{ x: 3.5 - 4.45, length: 8.9, width: 0.7, kind: 'tubes', count: 1, elevation: 0, side: 2.7, up: 0.5 }, { x: -13.2 + 4.45, length: 8.9, width: 0.7, kind: 'tubes', count: 1, elevation: 0, side: 2.4, up: 0.5 }],
  },
  'type-143-fac': { cls: 'fast-attack-craft', L: 57.6, B: 7.8, fb: 3.2, sheer: 1.0, guns: '22:1/76m -22:1/76bm', blocks: [[12, -6, 7, 3, 1]], masts: [[4, 9]], launchers: [{ x: -12, length: 6, width: 4, kind: 'box' }] },
  'pc-subchaser': { cls: 'patrol-boat', L: 52.9, B: 7.0, fb: 3.2, sheer: 1.0, guns: '18:1/76 -18:1/40b', funnels: [[-2, 3.5, 1.8]], blocks: [[10, 2, 6.5, 2.2, 0.8]], masts: [[6, 10]] },
  // Corvettes, sloops, escorts and frigates.
  'flower-corvette': { cls: 'corvette', L: 62.5, B: 10.1, fb: 4.4, sheer: 1.8, fc: [12, 1.6], guns: '24:1/102 -24:1/40^1.5b', funnels: [[0, 6, 2.2]], blocks: [[16, 8, 9, 3, 1]], masts: [[11, 14]] },
  'aviso-elan': { cls: 'corvette', L: 78.3, B: 8.7, fb: 4.2, sheer: 1.5, fc: [10, 1.2], guns: '28:1/100 -28:1/100b', funnels: [[0, 5, 2.4]], blocks: [[18, 6, 9, 2.8, 1]], masts: [[12, 12]] },
  'gabbiano-corvette': { cls: 'corvette', L: 64.4, B: 8.7, fb: 4.0, sheer: 1.5, guns: '24:1/100 -26:1/20b', funnels: [[0, 4, 2.2]], blocks: [[16, 4, 8, 2.8, 1]], masts: [[8, 12]] },
  'hiburi-kaibokan': { cls: 'corvette', L: 78.8, B: 9.1, fb: 4.4, sheer: 1.5, fc: [10, 1.2], guns: '28:1/120 -24:2/120^1.5b', funnels: [[-6, 5, 2.4]], blocks: [[16, 4, 9, 3, 1]], masts: [[10, 12]] },
  'ciclone-tb': { cls: 'torpedo-boat', L: 87.8, B: 9.9, fb: 4.6, sheer: 1.5, fc: [14, 1.3], guns: '34:1/100 -30:1/100^1.5b -40:1/100b', funnels: [[2, 5, 2.6]], blocks: [[22, 12, 10, 3, 1]], masts: [[16, 14]] },
  'river-frigate': { cls: 'frigate', L: 91.9, B: 11.1, fb: 5, sheer: 1.8, fc: [8, 1.4], guns: '36:2/102 -36:1/102b', funnels: [[2, 6, 2.6]], blocks: [[24, 12, 11, 3.5, 1]], masts: [[16, 16]] },
  'buckley-de': { cls: 'frigate', L: 93.3, B: 11.3, fb: 5, sheer: 1.5, guns: '36:1/76 30:1/76^1.5 -36:1/76b', funnels: [[2, 5, 2.8]], blocks: [[24, 14, 11, 3.5, 1]], masts: [[16, 16]] },
  'koln-frigate': { cls: 'frigate', L: 109.9, B: 11.0, fb: 5.5, sheer: 2, guns: '42:1/100m 30:1/100^1.5m -32:1/100^1.5bm -42:1/100bm', funnels: [[6, 5, 3], [-8, 5, 3]], blocks: [[26, 14, 12, 4, 1], [-2, -18, 10, 4]], masts: [[12, 16]] },
};
for (const [name, o] of Object.entries(C)) N[name] = ship(o);
// Project 206M (Turya): the Shershen's layout on the longer, wider hull of the hydrofoil boat (39.6 x 7.6 m over the
// hull; the bow foil sits under water at rest), the twin 57 mm AK-725 turret aft and the open twin 25 mm forward.
{
  const o = C['project-206'];
  const k = 39.6 / 34.7;
  const kb = 7.6 / 6.7;
  N['project-206m'] = ship({
    ...o, L: 39.6, B: 7.6,
    hull: o.hull!.map(([x, h, b]) => [x * k, h, b * kb]),
    guns: '9.1:2/25s^0.3 -12.7:2/57bm^0.3',
    blocks: o.blocks!.map(([a, b, ...r]) => [a * k, b * k, ...r]),
    raised: o.raised!.map(([a, b, ...r]) => [a * k, b * k, ...r]),
    masts: o.masts!.map(([x, ...r]) => [x * k, ...r]),
    radars: o.radars!.map((r) => ({ ...r, x: r.x * k })),
    launchers: o.launchers!.map((l) => ({ ...l, x: l.x! * k, side: l.side! * kb })),
  } as typeof o);
}

// ---------------------------------------------------------------- carriers and big-deck amphibious ships

interface CarrierO {
  cls: string;
  /** Hull length and beam on the waterline; the flight deck's top above the water. */
  L: number;
  B: number;
  deck: number;
  /** The flight deck's outline round it, (forward, side), starboard positive: the angled deck, sponsons and lifts. */
  plan: P2[];
  /** Island blocks: front x, back x, top above the water, side of its middle, half-width, the front's rake. */
  island: [number, number, number, number, number, number?][];
  /** Masts: x, height over the flight deck, side. */
  masts?: [number, number, number][];
  radars?: NavalSpec['radars'];
  turrets?: NavalTurret[];
  /** A ski-jump ramp: front x, back x, its lip over the deck, side of its middle, half-width. */
  ramp?: [number, number, number, number, number];
  /** The hull's middle forward of the deck's (a deck overhanging the stern more than the bow). */
  shift?: number;
  more?: Partial<NavalSpec>;
}

function carrier(o: CarrierO): NavalSpec & { cls: string } {
  const fb = o.deck - 1;
  const base: NavalSpec = { length: o.L, beam: o.B, freeboard: fb, sheer: 0.8, transom: 0.8, hull: 'carrier' };
  const h = defaultHull(base);
  const dx = o.shift ?? 0;
  const mv = (p: P2[]) => p.map(([x, v]) => [x + dx, v] as P2);
  const oneSide = o.island.map(([x0, x1, z1, side, half, rake]) => blockOf(x0, x1, fb + 0.9, z1, half, rake ?? 0, 0, side));
  if (o.ramp) {
    const [x0, x1, lip, side, half] = o.ramp;
    oneSide.push({ top: [[x0, o.deck + lip], [x0 - (x0 - x1) * 0.4, o.deck + lip * 0.45], [x1, o.deck]], bottom: [[x0, fb], [x1, fb]], plan: [[x0, half], [x1, half]], side, round: 12, stations: 8 });
  }
  return {
    cls: o.cls, ...base,
    hullOutline: { ...h, top: mv(h.top), bottom: mv(h.bottom), plan: mv(h.plan) },
    decks: [{ plan: o.plan, up: fb + 0.5, thickness: 1 }],
    oneSide,
    masts: (o.masts ?? []).map(([x, height, side]) => ({ x, height, side })),
    radars: o.radars, turrets: o.turrets,
    ...o.more,
  };
}

/** Guns standing at the height `z` (a gallery, a sponson) on a ship of freeboard `fb`, by the gun words of `ShipO.guns`. */
const level = (guns: string, z: number, fb: number) => gunsOf(guns, () => z, fb);

// Nimitz: the angled deck to port, three lifts to starboard and one to port aft, the island between the second and
// third lift with its mast and the radar mast aft of it (332.8 m long, 40.8 m beam on the waterline, 76.8 m over the
// flight deck; about 100,000 t full load).
N['nimitz-carrier'] = carrier({
  cls: 'carrier', L: 326, B: 40.8, deck: 19.5,
  plan: [[166.4, -9], [166.4, 9], [150, 17], [120, 22], [60, 22], [60, 32], [39, 32], [39, 22], [32, 22], [32, 32], [11, 32], [11, 22], [-50, 22], [-50, 32], [-71, 32], [-71, 22], [-150, 22], [-166.4, 17], [-166.4, -17], [-140, -22], [-126, -24.5], [-126, -37], [-105, -37], [-105, -27], [40, -46], [62, -44], [95, -30], [130, -20]],
  island: [[-2, -40, 33, 18, 4.5, 1], [-6, -34, 39, 18, 3.8, 1], [-10, -26, 43.5, 18.4, 3, 1.5]],
  masts: [[-20, 40, 18.5], [-47, 24, 19.5]],
  radars: [{ x: -21, up: 30, kind: 'panel', size: 5, side: 18.5 }, { x: -47, up: 20, kind: 'array', size: 7, side: 19.5 }],
});
// Gerald R. Ford: the same hull, a smaller, taller island 43 m further aft with its fixed array faces, two lifts
// forward of it to starboard, none aft, one to port (337 m long, 41 m beam on the waterline, 78 m over the flight deck;
// about 100,000 t).
N['ford-carrier'] = carrier({
  cls: 'carrier', L: 330, B: 41, deck: 19.5,
  plan: [[168.5, -10], [168.5, 10], [150, 18], [120, 23], [44, 23], [44, 33], [23, 33], [23, 23], [12, 23], [12, 33], [-9, 33], [-9, 23], [-152, 23], [-168.5, 17], [-168.5, -17], [-140, -23], [-128, -25], [-128, -38], [-107, -38], [-107, -27.5], [38, -47], [66, -45], [92, -33], [130, -21]],
  island: [[-46, -78, 34, 19, 4.5, 1], [-49, -74, 41, 19, 3.8, 1], [-54, -70, 49.5, 19.2, 3.2]],
  masts: [[-62, 37, 19.2]],
  radars: [{ x: -61, up: 23, kind: 'faces', size: 4.5, side: 19 }],
});
// Forrestal: the first angled-deck supercarrier; the island forward of the middle, one lift ahead of it, two aft of it,
// the port lift at the forward end of the angled deck (325 m long as modernised, 39.5 m beam on the waterline, 76.8 m
// over the flight deck; 81,000 t).
N['forrestal'] = carrier({
  cls: 'carrier', L: 318, B: 39.5, deck: 18.5,
  plan: [[162.5, -8], [162.5, 8], [145, 16], [115, 21], [50, 21], [50, 31], [29, 31], [29, 21], [-18, 21], [-18, 31], [-39, 31], [-39, 21], [-46, 21], [-46, 31], [-67, 31], [-67, 21], [-148, 21], [-162.5, 16], [-162.5, -16], [-130, -22], [20, -40], [20, -50], [41, -50], [41, -40], [62, -36], [100, -24], [130, -16]],
  island: [[20, -12, 31, 17.5, 4.2, 1], [16, -6, 37, 17.8, 3.4, 1.5]],
  masts: [[2, 32, 18]],
  radars: [{ x: 2, up: 25, kind: 'array', size: 8, side: 18 }],
});
// Admiral Kuznetsov: the ski-jump bow, the angled deck, the long island to starboard between two lifts with its mast
// and dome (305 m long, 270 m on the waterline, 35 m beam on the waterline, 72 m over the flight deck; 58,500 t full).
N['kuznetsov'] = carrier({
  cls: 'carrier', L: 292, B: 35, deck: 17, shift: 6,
  plan: [[152.5, -10], [152.5, 10], [130, 16], [100, 20], [45, 20], [45, 30], [30, 30], [30, 20], [-48, 20], [-48, 30], [-63, 30], [-63, 20], [-140, 20], [-152.5, 15], [-152.5, -15], [-120, -22], [30, -38], [60, -37], [90, -24], [120, -15]],
  ramp: [152.5, 100, 6, -1, 12],
  island: [[14, -38, 30, 17.5, 5, 1], [8, -30, 38, 17.5, 4, 2], [0, -18, 47, 17.8, 3, 1]],
  masts: [[-8, 38, 17.8]],
  radars: [{ x: -8, up: 31, kind: 'array', size: 6, side: 17.8 }, { x: -8, up: 39, kind: 'dome', size: 3.5, side: 17.8 }],
});
// Essex: a straight deck ending short of the open bow, the island on the starboard edge with its big raked funnel, the
// four twin 5-inch turrets fore and aft of it, the port deck-edge lift (270.7 m long, 28.3 m beam on the waterline;
// 36,380 t full).
N['essex'] = carrier({
  cls: 'carrier', L: 266, B: 28.3, deck: 16, shift: 2,
  plan: [[126, -10], [126, 10], [120, 16.5], [-130, 16.5], [-137, 14], [-137, -14], [-130, -16.5], [-10, -16.5], [-10, -27], [8, -27], [8, -16.5], [120, -16.5]],
  island: [[48, -48, 17.5, 17.2, 2.8], [22, -22, 27, 17.2, 3.2, 1], [16, -2, 31, 17.3, 2.6, 1], [-4, -20, 34, 17.3, 3.6, 3]],
  masts: [[6, 26, 17.3]],
  turrets: level('42,17.2:2/127o 33,17.2:2/127^3o -33,17.2:2/127^3bo -42,17.2:2/127bo', 16, 15),
});
// Lexington (CV-2, as in 1941): the battlecruiser hull plated up to the flight deck, the deck as wide as the hull and
// narrowing to a squared end at the bow, the small island and the huge flat-sided funnel in line on the starboard
// edge, the two pairs of twin 8-inch turrets fore and aft of them (270.7 m overall, 266.4 m on the waterline, 32.1 m
// beam; flight deck 264 x 32.3 m). The flight deck's height over the water is measured on the outboard profile
// (NARA 76058200, sources.md); the island's, funnel's and turrets' places and the funnel's height on a broadside
// aerial photo of 1930 (general proportions).
N['lexington-cv2'] = carrier({
  cls: 'carrier', L: 266.4, B: 32.1, deck: 15.2,
  plan: [[132, -9], [132, 9], [126, 13.5], [112, 16.15], [-122, 16.15], [-132, 13.5], [-132, -13.5], [-122, -16.15], [112, -16.15], [126, -13.5]],
  island: [[36, 22, 22, 13.2, 3.0], [33, 25, 29, 13.2, 2.6, 1], [31, 27, 35, 13.2, 2.0]],
  masts: [[28, 39, 13.2]],
  turrets: level('52,12:2/203o 43,12:2/203^3o -25,12:2/203^3bo -35,12:2/203bo', 15.2, 14.2),
  more: { funnels: [{ x: -3, height: 24, diameter: 30, width: 9, side: 11.8, rake: 0 }] },
});
// Yorktown: a straight deck open at bow and stern, a compact island with the funnel built in and a tripod mast, the
// 5-inch singles in galleries at the deck's four corners (251.4 m long, 25.4 m beam on the waterline; 25,500 t full).
// The flight deck's height (18.3 m), the island's place forward of the middle, its heights, funnel and tripod measured on
// FM 30-50's (1941) profile; the galleries' heights follow the deck (estimates).
N['yorktown'] = carrier({
  cls: 'carrier', L: 245, B: 25.4, deck: 18.3,
  plan: [[116, -9], [116, 9], [110, 13], [-118, 13], [-125, 11], [-125, -11], [-118, -13], [110, -13]],
  island: [[35.3, 14.7, 25.9, 14.8, 2.8, 1], [14.7, -9.9, 25.9, 14.8, 2.6, 1], [14.7, -4.8, 32.8, 14.9, 3.4, 3]],
  masts: [[20.4, 28.7, 14.8]],
  turrets: level('100,13.8:1/127 92,13.8:1/127 -102,13.8:1/127b -110,13.8:1/127b', 16.3, 17.3),
  more: { bodies: [blockOf(105, 87, 14.8, 16.3, 2.2, 0, 0, 13.4), blockOf(-97, -115, 14.8, 16.3, 2.2, 0, 0, 13.4)] },
});
// Wasp (CV-7): a smaller Yorktown on a narrower hull, the island to starboard with its tall funnel, the deck-edge lift
// folding out on the port side forward of the middle, the 5-inch singles in galleries at the deck's four corners
// (225.9 m overall, 24.6 m beam on the waterline). The flight deck's height (18.2 m), the island's length, heights, funnel
// and mast measured on FM 30-50's (1941) profile; the galleries' heights follow the deck (estimates).
N['wasp-cv7'] = carrier({
  cls: 'carrier', L: 215, B: 24.6, deck: 18.2,
  plan: [[111, -8], [111, 8], [105, 12.5], [-104, 14], [-110, 12], [-110, -12], [-104, -14], [-4, -14], [-4, -17.5], [10, -17.5], [10, -13.8], [105, -12.5]],
  island: [[27.9, 18, 21.9, 13.2, 2.4, 1], [18, -19.3, 26, 13.2, 2.6, 1], [-0.8, -8, 35.7, 13.4, 3.4, 3]],
  masts: [[8.4, 29.3, 13.2]],
  turrets: level('96,12.6:1/127 88,12.6:1/127 -92,12.6:1/127b -100,12.6:1/127b', 16.2, 17.2),
  more: { bodies: [blockOf(101, 83, 14.7, 16.2, 2.0, 0, 0, 12.8), blockOf(-87, -105, 14.7, 16.2, 2.0, 0, 0, 12.8)] },
});
// Shokaku: a long flight deck, a small island well forward to starboard, the two funnels curving down and out over the
// starboard side amidships, twin 12.7 cm mounts in sponsons along both sides (257.5 m long, 26 m beam on the
// waterline; 32,105 t full).
N['shokaku'] = carrier({
  cls: 'carrier', L: 254, B: 26, deck: 15,
  plan: [[110, -10], [110, 10], [100, 14.5], [-122, 14.5], [-130, 12], [-130, -12], [-122, -14.5], [100, -14.5]],
  island: [[52, 42, 22, 15.3, 2.6, 1], [50, 44, 25, 15.3, 2.0]],
  masts: [[46, 16, 15.3]],
  turrets: level('86,14.5:2/127 70,14.5:2/127 -62,14.5:2/127b -80,14.5:2/127b', 12.5, 14),
  more: { bodies: [blockOf(91, 65, 11, 12.5, 2.4, 0, 0, 14), blockOf(-57, -85, 11, 12.5, 2.4, 0, 0, 14)] },
});
N['shokaku'].oneSide!.push(blockOf(7, 1, 4.5, 10.5, 2.6, 0, 0, 15), blockOf(-3, -9, 4.5, 10.5, 2.6, 0, 0, 15), blockOf(6, 2, 4.5, 6.5, 2.0, 0, 0, 18), blockOf(-4, -8, 4.5, 6.5, 2.0, 0, 0, 18));
// Invincible: the ski jump at the port bow, the Sea Dart launcher on the forecastle beside it, the long island with two
// funnels and two masts, the flight deck offset to port (209.1 m long, 27.5 m beam on the waterline, 36 m over the
// deck; 22,000 t full).
N['invincible'] = carrier({
  cls: 'carrier', L: 206, B: 27.5, deck: 14,
  plan: [[100, -12], [100, -1], [72, 6], [45, 10], [-95, 10], [-104.5, 9], [-104.5, -14], [-80, -17], [60, -17], [85, -14]],
  ramp: [101, 76, 4, -6, 6],
  island: [[42, -56, 23, 13.8, 3.6, 1], [36, 20, 28, 13.8, 3.0, 1.5], [13, 2, 30, 13.8, 2.6], [-22, -34, 30, 13.8, 2.6], [-4, -14, 26, 13.8, 2.2]],
  masts: [[28, 26, 13.8], [-9, 22, 13.8]],
  radars: [{ x: 28, up: 21, kind: 'array', size: 7, side: 13.8 }, { x: -9, up: 18, kind: 'array', size: 4, side: 13.8 }],
  turrets: [{ x: 86, side: 6, size: 3.4, barrels: 2, length: 3.6, calibre: 0.3, kind: 'mount', up: 0 }],
});
// Colossus class as ARA Veinticinco de Mayo: a light carrier with an angled deck added, a small island with its raked
// funnel and the lattice mast with the big search radar (211.8 m long, 24.5 m beam on the waterline; 19,900 t full).
N['colossus'] = carrier({
  cls: 'carrier', L: 206, B: 24.5, deck: 13, shift: 2,
  plan: [[104, -9], [104, 9], [96, 11.5], [-100, 11.5], [-106, 10], [-106, -11], [-60, -13], [40, -20], [60, -18], [90, -11]],
  island: [[18, -12, 21, 13, 2.8, 1], [14, 2, 25, 13, 2.2, 1], [0, -12, 28, 13.1, 2.6, 2.5]],
  masts: [[6, 24, 13]],
  radars: [{ x: 6, up: 21, kind: 'array', size: 7, side: 13 }],
});
// Ark Royal (1937): the high hull closed up to the flight deck over two hangar decks, the flight deck overhanging bow
// and stern, the long island to starboard with the big funnel at its after end and the tripod mast, eight twin 4.5-inch
// turrets in sponsons at the deck's corners, four a side (243.8 m over the flight deck, 28.9 m beam; flight deck about
// 20 m over the water; 27,700 t full).
N['ark-royal-1937'] = carrier({
  cls: 'carrier', L: 226, B: 28.9, deck: 20, shift: -3,
  plan: [[119, -7], [119, 7], [110, 13], [60, 14.6], [-112, 14.6], [-124.8, 12], [-124.8, -12], [-112, -14.6], [60, -14.6], [110, -13]],
  island: [[10, -32, 27, 14.4, 3, 1], [6, -14, 31, 14.4, 2.4, 1], [-16, -32, 37, 14.6, 3.6, 2]],
  masts: [[-4, 22, 14.4]],
  turrets: level('72,15.4:2/114 60,15.4:2/114 -70,15.4:2/114b -82,15.4:2/114b', 17.5, 19),
  more: { bodies: [blockOf(77, 55, 16.3, 17.5, 1.9, 0, 0, 15.4), blockOf(-65, -87, 16.3, 17.5, 1.9, 0, 0, 15.4)] },
});
// Ark Royal (R09) after her 1967-70 refit: the full 8.5 degree angled deck to port making the flight deck half again
// as wide as the hull, the bridle-catcher horn over the port bow catapult, the long island on the starboard edge
// amidships with the funnel in its middle and two masts, the forward one with the double search radar; no guns left
// (257.6 m overall over the catcher, 34.4 m beam on the hull, 50.6 m over the flight deck; deck height, the island's
// place and the masts' heights estimates from photos, general proportions only).
N['ark-royal-r09'] = carrier({
  cls: 'carrier', L: 230, B: 34.4, deck: 17,
  plan: [[121, -11], [121, -7.5], [133, -7], [133, -5], [121, -4.5], [121, 9], [110, 15], [60, 18], [-110, 18], [-125, 15], [-125, -14], [-100, -18], [10, -32.6], [40, -32.6], [60, -27], [90, -18], [110, -15]],
  island: [[16, -46, 27, 16.5, 3.6, 1], [12, -6, 31, 16.5, 3.0, 1], [0, -18, 35, 16.7, 3.4, 2]],
  masts: [[8, 30, 16.5], [-32, 26, 16.5]],
  radars: [{ x: 8, up: 24, kind: 'array', size: 8, side: 16.5 }],
});
// Illustrious (1940): the armoured-hangar carrier, the flight deck ending short of bow and stern with round-downs over
// a hull longer than it, the island to starboard amidships with the funnel at its after end and the mast, eight twin
// 4.5-inch turrets in pairs at the deck's corners, their roofs at flight-deck level (226.7 m overall, 29.2 m beam;
// flight deck 189 x 29 m; its height over the water an estimate).
N['illustrious-1940'] = carrier({
  cls: 'carrier', L: 222, B: 29.2, deck: 13,
  plan: [[95, -8], [95, 8], [88, 13], [-86, 13], [-94, 10], [-94, -10], [-86, -13], [88, -13]],
  island: [[14, -16, 21, 13.6, 2.8, 1], [10, -2, 25, 13.6, 2.2, 1], [-4, -16, 29, 13.8, 3.2, 2]],
  masts: [[2, 22, 13.6]],
  turrets: level('86,13.6:2/114 76,13.6:2/114 -80,13.6:2/114b -90,13.6:2/114b', 12.4, 12),
  more: { bodies: [blockOf(91, 71, 10.6, 12.4, 2.2, 0, 0, 13.6), blockOf(-75, -95, 10.6, 12.4, 2.2, 0, 0, 13.6)] },
});
// Tarawa (LHA): a full-length straight flight deck on a slab-sided hull, the big island to starboard with two masts,
// the 5-inch guns on sponsons at the forward corners and one aft, the port side lift (254 m long, 32.3 m beam; 39,400 t
// full).
N['tarawa'] = carrier({
  cls: 'amphibious', L: 250, B: 32.3, deck: 20, shift: -2,
  plan: [[118, -10], [118, 10], [105, 16], [-127, 16], [-127, -16], [-42, -16], [-42, -23], [-25, -23], [-25, -16], [105, -16]],
  island: [[28, -36, 30, 11.5, 4.5, 1], [20, -22, 36, 11.8, 3.5, 1.5], [12, 0, 40, 11.8, 2.6]],
  masts: [[14, 34, 11.8], [-24, 26, 12]],
  radars: [{ x: 14, up: 26, kind: 'array', size: 6, side: 11.8 }, { x: -24, up: 20, kind: 'dish', size: 4, side: 12 }],
  turrets: level('108,12:1/127m', 15, 19).concat(level('-112,-12:1/127mbo', 15, 19)),
  more: { bodies: [blockOf(112, 103, 13.5, 15, 4, 0, 0, 10), blockOf(-107, -117, 13.5, 15, 4, 0, 0, 10)] },
});

// ---------------------------------------------------------------- submarines by class

interface SubO {
  cls: string;
  L: number;
  /** The hull's diameter. */
  D: number;
  /** The hull's axis below the waterline as a share of its diameter (default 0.1). */
  sink?: number;
  /** The rounded bow's and the tapering stern's lengths as shares of the length. */
  bow?: number;
  tail?: number;
  /** The sail: front x, back x, its top over the water, half-width; how far its front and its back slope. */
  sail: [number, number, number, number, number?, number?];
  /** Planes on the sail: their span from the centre line, and their height up the sail as a share of it. */
  sailPlanes?: [number, number];
  /** Bow planes: x, span from the centre line. */
  bowPlanes?: [number, number];
  /** The stern's cross of fins: span from the axis, chord; with plates at the planes' tips. */
  fins: [number, number, boolean?];
  /** A pod on the upper rudder: length, diameter. */
  pod?: [number, number];
  /** A raised deck aft of the sail (the missile compartment): front x, back x, its rise over the hull. */
  hump?: [number, number, number];
  /** More bodies (a stepped sail, a casing). */
  extra?: Outline[];
}

/** A modern submarine: a round hull awash, its sail, planes and the cross of fins at the stern. */
function sub(o: SubO): NavalSpec & { cls: string } {
  const R = o.D / 2;
  const h = o.L / 2;
  const z0 = -(o.sink ?? 0.1) * o.D;
  const nose = (o.bow ?? 0.1) * o.L;
  const tail = (o.tail ?? 0.3) * o.L;
  const rad: P2[] = [];
  for (const u of [0, 0.08, 0.2, 0.4, 0.6, 0.8, 1]) rad.push([h - nose * u, R * Math.max(0.06, Math.sqrt(1 - (1 - u) ** 2))]);
  for (const v of [0, 0.2, 0.4, 0.6, 0.8, 0.92, 1]) rad.push([-h + tail * (1 - v), R * (1 - 0.92 * v ** 1.6)]);
  const top = rad.map(([x, r]) => [x, z0 + r] as P2);
  if (o.hump) {
    const [a, b, rise] = o.hump;
    const at = (x: number) => z0 + lerpPoly(rad, x);
    const keep = top.filter(([x]) => x > a + 3 || x < b - 3);
    keep.push([a + 3, at(a + 3)], [a, at(a) + rise], [b, at(b) + rise], [b - 3, at(b - 3)]);
    top.splice(0, top.length, ...keep.sort((p, q) => q[0] - p[0]));
  }
  const hullOutline: Outline = { top, bottom: rad.map(([x, r]) => [x, z0 - r] as P2), plan: rad, round: 2.2, stations: 28 };
  const [s0, s1, st, sw, fr, ar] = o.sail;
  const sb = z0 + lerpPoly(rad, (s0 + s1) / 2) * 0.8;
  const sail: Outline = {
    top: [[s0, sb + (fr ?? 0) * 0.1], [s0 - (fr ?? 0), st], [s1 + (ar ?? 0), st], [s1, sb + (ar ? 0.3 : st - sb)]],
    bottom: [[s0, sb], [s1, sb]],
    plan: [[s0, sw * 0.3], [s0 - Math.min(2, (s0 - s1) * 0.2), sw], [s1 + Math.min(2, (s0 - s1) * 0.2), sw], [s1, sw * (ar ? 0.3 : 0.6)]],
    round: 3.5, stations: 10,
  };
  const bodies: Outline[] = [sail, ...(o.extra ?? [])];
  const flat = (x0: number, x1: number, z: number, span: number, t = 0.25): Outline => ({ top: [[x0, z + t], [x1, z + t]], bottom: [[x0, z - t], [x1, z - t]], plan: [[x0, span * 0.85], [x0 - (x0 - x1) * 0.35, span], [x1, span]], round: 6, stations: 4 });
  if (o.sailPlanes) {
    const [span, share] = o.sailPlanes;
    const c = Math.min(4, (s0 - s1) * 0.3);
    bodies.push(flat(s0 - 1, s0 - 1 - c, sb + (st - sb) * share, span, 0.35));
  }
  if (o.bowPlanes) bodies.push(flat(o.bowPlanes[0], o.bowPlanes[0] - 2.5, z0 + R * 0.35, o.bowPlanes[1], 0.2));
  // The stern's cross: planes level with the axis and the rudders above and below it.
  const [span, chord, plates] = o.fins;
  const xa = -h + chord * 1.4;
  const xb = xa - chord;
  bodies.push({ top: [[xa, z0 + 0.25], [xb, z0 + 0.25]], bottom: [[xa, z0 - 0.25], [xb, z0 - 0.25]], plan: [[xa, R * 0.4], [xa - chord * 0.5, span], [xb, span]], round: 6, stations: 6 });
  bodies.push({ top: [[xa, z0 + R * 0.4], [xa - chord * 0.5, z0 + span], [xb, z0 + span]], bottom: [[xa, z0 - R * 0.4], [xa - chord * 0.5, z0 - span], [xb, z0 - span]], plan: [[xa, 0.25], [xb, 0.25]], round: 6, stations: 6 });
  if (plates) bodies.push({ top: [[xa - chord * 0.45, z0 + span * 0.3], [xb, z0 + span * 0.3]], bottom: [[xa - chord * 0.45, z0 - span * 0.3], [xb, z0 - span * 0.3]], plan: [[xa - chord * 0.45, 0.2], [xb, 0.2]], round: 6, stations: 2, side: span });
  if (o.pod) {
    const [pl, pd] = o.pod;
    const p0 = xa - chord * 0.25;
    const zp = z0 + span;
    bodies.push({ top: [[p0, zp + pd * 0.2], [p0 - 1.5, zp + pd * 0.5], [p0 - pl + 1, zp + pd * 0.5], [p0 - pl, zp + pd * 0.1]], bottom: [[p0, zp - pd * 0.2], [p0 - 1.5, zp - pd * 0.5], [p0 - pl + 1, zp - pd * 0.5], [p0 - pl, zp - pd * 0.1]], plan: [[p0, 0.3], [p0 - 1.5, pd / 2], [p0 - pl + 1, pd / 2], [p0 - pl, 0.3]], round: 2.2, stations: 8 });
  }
  return { cls: o.cls, length: o.L, beam: o.D, freeboard: 0, hull: 'submarine', hullOutline, bodies };
}

// Los Angeles (688): a long cylinder, the sail well forward with its planes, the cross of stern planes with small end
// plates (109.7 m long, 10.1 m beam; 6,927 t submerged).
N['los-angeles'] = sub({ cls: 'submarine', L: 109.7, D: 10.1, sail: [33, 22, 10.6, 1.4, 1, 0], sailPlanes: [4.8, 0.62], fins: [5.6, 5, true] });
// Virginia: the sail with its fillet at the foot, no sail planes but bow planes low forward, the cross of stern
// planes (114.9 m long, 10.4 m beam; 7,800 t submerged).
N['virginia'] = sub({ cls: 'submarine', L: 114.9, D: 10.4, sail: [31, 20, 10.4, 1.5, 2.5, 0], bowPlanes: [44, 4.4], fins: [5.6, 5.4, true] });
// Ohio: very long, the sail forward with its planes, the raised flat missile deck aft of it, the cross of fins with
// plates (170.7 m long, 12.8 m beam; 18,750 t submerged).
N['ohio'] = sub({ cls: 'submarine', L: 170.7, D: 12.8, sail: [52, 38, 13.2, 1.6, 1, 0], sailPlanes: [5.6, 0.6], hump: [37, -34, 0.9], fins: [7, 6.5, true], tail: 0.24 });
// Akula (Project 971): the long, low sail blending aft into the casing, the big pod on the upper rudder, the planes in
// the bow drawn in (110.3 m long, 13.6 m beam; 12,770 t submerged).
N['akula'] = sub({ cls: 'submarine', L: 110.3, D: 13.6, sink: 0.12, sail: [20, -8, 11.5, 2.2, 2, 9], fins: [6.4, 6, false], pod: [8, 2.6], hump: [26, -30, 0.6] });
// Type 093 (Shang): the sail with planes, the hump aft of it, the cross of fins (110 m long, 11 m beam; about 7,000 t
// submerged, estimate).
N['type-093'] = sub({ cls: 'submarine', L: 110, D: 11, sail: [30, 19, 11.2, 1.6, 1.5, 0], sailPlanes: [5, 0.6], hump: [18, -10, 1.1], fins: [6, 5.4, false] });
// Tango (Project 641B): a long high casing over the hull, the long stepped sail, the stern planes (90.2 m long,
// 9.1 m beam; 3,800 t submerged).
N['tango'] = sub({
  cls: 'submarine', L: 90.2, D: 9.1, sink: 0.05, bow: 0.12, sail: [18, -2, 9.4, 1.5, 1.5, 1.5], fins: [5, 4.5, false], hump: [40, -30, 1.2],
  extra: [{ top: [[17, 9], [16, 10.4], [9, 10.4], [8, 9]], bottom: [[17, 8.5], [8, 8.5]], plan: [[17, 0.5], [15, 1.3], [9, 1.2], [8, 0.5]], round: 3, stations: 6 }],
});

// ---------------------------------------------------------------- Second World War submarines by class

interface WSubO {
  cls: string;
  L: number;
  B: number;
  /** The casing deck's height over the water. */
  fb: number;
  /** The conning tower: front x, back x, its top, half-width. */
  tower: [number, number, number, number];
  /** Platforms on or by the tower (gun decks, the cut-down bridge): front x, back x, top, half-width. */
  steps?: [number, number, number, number][];
  guns?: string;
  /** A rounded, streamlined (GUPPY) bow instead of a ship's stem. */
  round?: boolean;
  /** Bow planes: x, span. */
  planes?: [number, number];
}

/** A submarine of the 1910s-50s on the surface: the pressure hull under a flat casing, the ship's bow, the tower. */
function wsub(o: WSubO): NavalSpec & { cls: string } {
  const h = o.L / 2;
  const b = o.B / 2;
  const L = o.L;
  const fb = o.fb;
  const hullOutline: Outline = {
    top: [[h, o.round ? fb * 0.75 : fb * 1.08], [h - L * 0.05, fb * 1.02], [h - L * 0.2, fb], [-h + L * 0.2, fb * 0.97], [-h + L * 0.07, fb * 0.75], [-h, fb * 0.45]],
    bottom: [[h, o.round ? 0 : fb * 0.55], [h - L * 0.06, -b * 0.6], [h - L * 0.2, -b * 0.95], [-h + L * 0.25, -b * 0.95], [-h + L * 0.06, -b * 0.35], [-h, fb * 0.15]],
    plan: [[h, o.round ? b * 0.25 : 0.1], [h - L * 0.08, b * 0.55], [h - L * 0.25, b], [-h + L * 0.3, b * 0.95], [-h + L * 0.1, b * 0.5], [-h, 0.15]],
    round: 3, stations: 26,
  };
  const [t0, t1, tt, tw] = o.tower;
  const bodies: Outline[] = [
    { top: [[t0, fb], [t0 - 1.2, tt], [t1 + 0.6, tt], [t1, fb]], bottom: [[t0, fb - 0.2], [t1, fb - 0.2]], plan: [[t0, tw * 0.35], [t0 - 2, tw], [t1 + 1, tw], [t1, tw * 0.5]], round: 3, stations: 10 },
    ...(o.steps ?? []).map(([x0, x1, z, w]) => blockOf(x0, x1, fb - 0.2, z, w)),
    // The stern planes and the rudder.
    { top: [[-h + 3, fb * 0.1 + 0.15], [-h + 0.5, fb * 0.1 + 0.15]], bottom: [[-h + 3, fb * 0.1 - 0.15], [-h + 0.5, fb * 0.1 - 0.15]], plan: [[-h + 3, b * 0.5], [-h + 0.5, b * 0.9]], round: 6, stations: 2 },
  ];
  if (o.planes) bodies.push({ top: [[o.planes[0], 0.6], [o.planes[0] - 2, 0.6]], bottom: [[o.planes[0], 0.4], [o.planes[0] - 2, 0.4]], plan: [[o.planes[0], o.planes[1]], [o.planes[0] - 2, o.planes[1]]], round: 4, stations: 2 });
  return { cls: o.cls, length: L, beam: o.B, freeboard: fb, hull: 'submarine', hullOutline, bodies, turrets: gunsOf(o.guns, () => fb, fb) };
}

// Gato: the fleet boat's long casing, the cut-down tower with gun platforms fore and aft, the 3-inch gun aft of it
// (95 m long, 8.3 m beam; 2,460 t submerged).
N['gato'] = wsub({ cls: 'submarine', L: 95, B: 8.3, fb: 2.4, tower: [7, -9, 6.6, 1.3], steps: [[9, 6, 5.0, 1.0], [-8, -12, 5.0, 1.1]], guns: '-17:1/76 7.5:1/20^2.6s -10:1/20^2.6bs', planes: [40, 3.6] });
// Balao: the same hull, built deeper, its 5-inch gun forward of the tower and 40 mm guns on the platforms (95 m long,
// 8.3 m beam; 2,463 t submerged).
N['balao'] = wsub({ cls: 'submarine', L: 95, B: 8.3, fb: 2.4, tower: [6, -8, 6.4, 1.3], steps: [[9, 5, 5.0, 1.2], [-7, -13, 5.0, 1.2]], guns: '16:1/127 7:1/40^2.6s -10:1/40^2.6bs', planes: [40, 3.6] });
// GUPPY II as ARA Santa Fe: the fleet boat streamlined, the rounded bow, the stepped fin sail, no guns (93.6 m long,
// 8.2 m beam; 2,420 t submerged).
N['guppy-ii'] = wsub({ cls: 'submarine', L: 93.6, B: 8.2, fb: 2.2, round: true, tower: [9, -10, 7.2, 1.4], steps: [[2, -9, 9.0, 1.1]] });
// Type IIB: a small coastal boat, the tower with a 20 mm gun on its platform (42.7 m long, 4.1 m beam; 414 t
// submerged).
N['type-iib'] = wsub({ cls: 'submarine', L: 42.7, B: 4.1, fb: 1.5, tower: [3, -3, 4.2, 0.8], steps: [[-2, -4.5, 3.4, 0.8]], guns: '-3.5:1/20^1.9bs' });
// Shch (Series X): the streamlined "limousine" tower with a 45 mm gun at each end (58.8 m long, 6.2 m beam; 704 t
// submerged).
N['shchuka'] = wsub({ cls: 'submarine', L: 58.8, B: 6.2, fb: 2.0, tower: [7, -7, 5.4, 1.1], steps: [[9, 6, 3.6, 1.0], [-6, -9, 3.6, 1.0]], guns: '7.5:1/45^1.6 -7.5:1/45^1.6b' });

// ---------------------------------------------------------------- modern surface combatants by class
// Gun words as in `ShipO.guns`; a Phalanx, AK-630 or Goalkeeper is a small `m` mount of 20-30 mm.

const M: Record<string, ShipO> = {
  // Ticonderoga: the Spruance hull with its sheer, the two tall deckhouses each with two SPY-1 faces, a pair of square
  // stacks in each, two masts, the 5-inch gun and VLS at each end (172.8 x 16.8 m; 9,800 t full).
  'ticonderoga': {
    cls: 'cruiser', L: 172.8, B: 16.8, fb: 7, sheer: 3.5, transom: 0.6,
    guns: '64:1/127m -68:1/127mb 30,4.5:1/20m^9.5 -36,4.5:1/20m^8',
    blocks: [[42, 6, 17, 7, 2.5], [36, 16, 21.5, 5, 1.5], [4, -4, 21, 2.6], [-6, -40, 15.5, 6.8, 1], [-10, -24, 19.5, 5.2], [-24, -32, 22, 2.6]],
    masts: [[14, 31], [-17, 25]],
    launchers: [{ x: 51, length: 10, width: 7 }, { x: -55, length: 10, width: 7 }],
    // Four SPY-1 faces in all: the forward deckhouse's pair looks forward, the aft deckhouse's pair aft.
    radars: [{ x: 29, up: 10.5, kind: 'faces', size: 3.8, look: 'fwd' }, { x: -16, up: 9, kind: 'faces', size: 3.8, look: 'aft' }, { x: 14, up: 24, kind: 'array', size: 5 }],
  },
  // Oliver Hazard Perry: the long box superstructure, the Mk 13 arm on the forecastle, the 76 mm gun on the roof aft of
  // the single square stack, the lattice mast with its big search array, twin hangars and the flight deck (135.6 x
  // 13.7 m; 4,100 t full).
  'oliver-hazard-perry': {
    cls: 'frigate', L: 135.6, B: 13.7, fb: 6.2, sheer: 2.6, transom: 0.7,
    guns: '-14:1/76m^7 -34:1/20m^7',
    arms: [[47, 1, 0.4]],
    blocks: [[36, -42, 13, 6.2, 1.5], [36, 24, 16, 4.8, 1.5], [26, 20, 19, 1.6], [2, -6, 19.5, 2.6, 1.5], [-20, -24, 17.5, 1.5]],
    masts: [[16, 26]],
    radars: [{ x: 16, up: 23, kind: 'array', size: 6.5 }, { x: 23, up: 13.6, kind: 'dome', size: 2.4 }, { x: -22, up: 12.4, kind: 'dome', size: 2.2 }],
    helideck: true,
  },
  // Leander (gun-armed): the twin 4.5-inch turret forward, the bridge, the lattice foremast, the single capped funnel,
  // the big double-bedstead radar aft of it, the hangar with Seacat on its roof and the flight deck (113.4 x 12.5 m;
  // 2,860 t full).
  'leander-frigate': {
    cls: 'frigate', L: 113.4, B: 12.5, fb: 5.6, sheer: 3, transom: 0.6,
    guns: '36:2/114 -30:4/40m^6',
    funnels: [[-2, 7.5, 4.8]],
    blocks: [[28, 12, 12.5, 4.6, 1.5], [25, 17, 15, 3.4, 1], [8, -16, 10, 4.4], [-20, -36, 11.2, 5]],
    masts: [[10, 22], [-12, 19]],
    radars: [{ x: 10, up: 17, kind: 'array', size: 3.5 }, { x: -12, up: 19, kind: 'array', size: 7 }],
    helideck: true,
  },
  // Type 23 (Duke): the 4.5-inch Mk 8 forward, the Sea Wolf silo, the Harpoon launchers across the deck before the
  // bridge, the faceted superstructure with the foremast tower and the exhaust mack, the hangar and flight deck
  // (133 x 16.1 m; 4,900 t full).
  'type-23': {
    cls: 'frigate', L: 133, B: 16.1, fb: 7, sheer: 3, transom: 0.7,
    guns: '50:1/114m -26,5:1/30m^7',
    blocks: [[31, -40, 12.5, 7.4, 1.5], [30, 16, 15.5, 6, 2], [17, 8, 24, 2.6, 1.5], [-4, -14, 18, 3.6, 1], [-24, -40, 14, 6.4]],
    masts: [[12, 22], [-10, 18]],
    launchers: [{ x: 41, length: 7, width: 6 }, { x: 34, length: 3, width: 9, kind: 'box' }],
    radars: [{ x: 12, up: 18, kind: 'array', size: 5 }, { x: -10, up: 13, kind: 'dish', size: 2 }],
    helideck: true,
  },
  // Type 45 (Daring): the 4.5-inch gun, the Sylver silo, the tall faceted foremast with SAMPSON on top, the wide
  // superstructure, the big funnel, the aft mast with its long search array, the hangar and flight deck (152.4 x
  // 21.2 m; 8,500 t full).
  'type-45': {
    cls: 'destroyer', L: 152.4, B: 21.2, fb: 7.5, sheer: 3.5, transom: 0.7,
    guns: '57:1/114m',
    blocks: [[36, -46, 15.5, 9.4, 2], [34, 20, 19.5, 7, 2.5], [22, 6, 30, 4.4, 3], [17, 10, 36.5, 2.2, 1], [-2, -18, 23.5, 4.2, 1], [-6, -14, 27, 2.8], [-30, -46, 16.5, 8]],
    masts: [[-10, 19]],
    launchers: [{ x: 45, length: 10, width: 8 }],
    radars: [{ x: 13.5, up: 30.5, kind: 'panel', size: 4.5 }, { x: -10, up: 18, kind: 'array', size: 7 }],
    helideck: true,
  },
  // Kirov (Pyotr Velikiy): the long forecastle with the S-300F and Granit silos, the massive superstructure with its two
  // macks (combined masts and stacks), the big back-to-back array forward, the twin 130 mm aft (252 x 28.5 m; 28,000 t full).
  'kirov': {
    cls: 'cruiser', L: 252, B: 28.5, fb: 9, sheer: 4.5, transom: 0.7,
    guns: '-102:2/130mb 52,10:1/30m^1 -60,10:1/30mb^1',
    blocks: [[50, -58, 18.5, 11, 2], [46, 22, 26, 8.5, 2], [38, 26, 32, 5.5, 1.5], [24, 12, 41, 4.2, 1], [-4, -32, 30, 6.4, 1], [-12, -24, 37, 4]],
    masts: [[18, 44], [-18, 38]],
    launchers: [{ x: 90, length: 14, width: 10 }, { x: 68, length: 22, width: 13 }, { x: -76, length: 10, width: 8 }],
    radars: [{ x: 18, up: 36, kind: 'array', size: 10 }, { x: -18, up: 30, kind: 'array', size: 7 }, { x: 32, up: 25, kind: 'dome', size: 4 }, { x: -44, up: 10, kind: 'dome', size: 4 }],
    helideck: true,
  },
  // Slava (Moskva): the twin 130 mm on the bow, the sixteen big P-1000 tubes in pairs along both sides of the forward
  // structure, the pyramid foremast, the big exhaust block, the S-300F silo and the Top Dome aft (186.4 x 20.8 m;
  // 11,490 t full).
  'slava': {
    cls: 'cruiser', L: 186.4, B: 20.8, fb: 7.5, sheer: 3.5, transom: 0.7,
    guns: '72:2/130m -30,8:1/30m^5',
    blocks: [[50, 14, 11, 3.6], [16, -8, 18, 7.4, 2], [12, 0, 23, 5.4, 1.5], [-12, -32, 15, 7.6], [-16, -28, 23.5, 5.4, 1], [-34, -42, 18.5, 3.2]],
    masts: [[6, 34]],
    launchers: [{ x: 42, length: 13, width: 4, kind: 'tubes', count: 2, elevation: 0.13, up: 1.2 }, { x: 26, length: 13, width: 4, kind: 'tubes', count: 2, elevation: 0.13, up: 1.2 }, { x: -52, length: 16, width: 9 }],
    radars: [{ x: 6, up: 28, kind: 'array', size: 9 }, { x: -38, up: 14, kind: 'dome', size: 6 }],
    helideck: true,
  },
  // Udaloy (Project 1155): two 100 mm guns forward, the quad SS-N-14 boxes beside the bridge, the lattice foremast,
  // two pairs of side-by-side funnels, the tall mainmast, twin hangars and the flight deck (163.5 x 19.3 m; 7,570 t full).
  'udaloy': {
    cls: 'destroyer', L: 163.5, B: 19.3, fb: 7, sheer: 3.5, transom: 0.7,
    guns: '62:1/100m 52:1/100m^2.4',
    blocks: [[56, 46, 9.4, 3], [42, 16, 16, 7, 2], [38, 24, 19.5, 5, 1.5], [10, -22, 12.5, 6.4], [-22, -44, 14.5, 8.6]],
    extra: [blockOf(7, 1, 9, 20, 1.6, 0, 1, 2.2), blockOf(-11, -17, 9, 20, 1.6, 0, 1, 2.2)],
    masts: [[22, 26], [-4, 31]],
    launchers: [{ x: 32, length: 8, width: 3.2, kind: 'tubes', count: 1, elevation: 0.25, up: 1.5 }],
    radars: [{ x: 22, up: 23, kind: 'array', size: 7 }, { x: -4, up: 28, kind: 'array', size: 6 }],
    helideck: true,
  },
  // Sovremenny (Project 956): twin 130 mm turrets fore and aft, the Shtil arm launchers behind them, the quad Moskit
  // launchers beside the bridge, the big single funnel, the telescopic hangar (156.5 x 17.2 m; 7,940 t full).
  'sovremenny': {
    cls: 'destroyer', L: 156.5, B: 17.2, fb: 7, sheer: 3.5, transom: 0.7,
    guns: '58:2/130m -64:2/130mb',
    arms: [[46, 1, 2], [-52, 1, 2, true]],
    blocks: [[49, 43, 9.5, 2.8], [38, 14, 16.5, 6.4, 2], [34, 22, 20, 4.8, 1.5], [12, -24, 12.5, 5.4], [-24, -38, 14, 6.4], [-49, -55, 9.5, 2.8]],
    funnels: [[-4, 10, 6]],
    masts: [[18, 29], [-16, 22]],
    launchers: [{ x: 28, length: 9, width: 3.6, kind: 'tubes', count: 2, elevation: 0.27, up: 1.6 }],
    radars: [{ x: 18, up: 25, kind: 'array', size: 7 }, { x: -16, up: 19, kind: 'array', size: 5 }],
    helideck: true,
  },
  // Neustrashimy (Project 11540): the 100 mm gun, the Kinzhal silo, the long integrated superstructure with its mast and
  // stack, the hangar and flight deck (129.8 x 15.6 m; 4,250 t full).
  'neustrashimy': {
    cls: 'frigate', L: 129.8, B: 15.6, fb: 6.5, sheer: 3, transom: 0.7,
    guns: '46:1/100m -26,5:1/30m^7',
    blocks: [[28, -40, 13.5, 6.8, 1.5], [26, 12, 17, 5.4, 2], [-8, -20, 19, 3.6, 1.5], [-28, -40, 15, 6.6]],
    masts: [[4, 28]],
    launchers: [{ x: 36, length: 8, width: 6 }],
    radars: [{ x: 4, up: 24, kind: 'array', size: 6 }],
    helideck: true,
  },
  // Krivak II (Rezky): the big URPK-5 quad box on the bow, the Osa-M bins, the bridge and foremast, the wide low funnel,
  // two single 100 mm guns aft (123 x 14.2 m; 3,600 t full).
  'krivak': {
    cls: 'frigate', L: 123, B: 14.2, fb: 6, sheer: 3, transom: 0.7,
    guns: '-42:1/100m^2.6b -52:1/100mb',
    blocks: [[30, 10, 13, 5, 1.5], [26, 16, 15.5, 3.5, 1], [8, -24, 10, 5], [-24, -48, 9.4, 3.8]],
    funnels: [[-4, 5, 7]],
    masts: [[16, 20, 'l']],
    launchers: [{ x: 46, length: 7, width: 4.4, kind: 'box', height: 2.8 }, { x: 37, length: 3, width: 3, kind: 'box', height: 1.8 }, { x: -34, length: 3, width: 3, kind: 'box', height: 1.8 }],
    radars: [{ x: 16, up: 18, kind: 'array', size: 5 }, { x: 20, up: 10, kind: 'dome', size: 2.6 }],
  },
  // Grisha (Albatros, Project 1124): the Osa-M bin forward, the RBU-6000s before the bridge, the pole mast, the low
  // stack, the twin 57 mm turret aft (71.2 x 9.8 m; 1,070 t full).
  'grisha': {
    cls: 'corvette', L: 71.2, B: 9.8, fb: 4.4, sheer: 2, transom: 0.7,
    guns: '-25:2/57mb -15:1/30m^3',
    blocks: [[14, -10, 9.5, 3.8, 1.5], [12, 2, 11.5, 2.8, 1], [-12, -18, 7, 2.6]],
    funnels: [[-4, 6, 3]],
    masts: [[5, 16]],
    launchers: [{ x: 24, length: 3.5, width: 3, kind: 'box' }],
    radars: [{ x: 5, up: 14, kind: 'array', size: 3.5 }, { x: 10, up: 7.5, kind: 'dome', size: 1.8 }],
  },
  // Tarantul / Molniya (Project 1241): the 76 mm gun forward, the wide superstructure with its radome and mast, two
  // pairs of Moskit tubes aft angled up, the AK-630s at the stern (56.1 x 10.2 m; 493 t full).
  'tarantul': {
    cls: 'corvette', L: 56.1, B: 10.2, fb: 3.6, sheer: 1.4, transom: 0.8,
    guns: '19:1/76m -22,2:1/30m^1.6b',
    blocks: [[12, -6, 7.5, 4.4, 1.5], [9, 1, 9.5, 3, 1], [-16, -26, 5.2, 4]],
    masts: [[0, 13]],
    launchers: [{ x: -10, length: 9, width: 3.6, kind: 'tubes', count: 2, elevation: 0.16, up: 0.9 }],
    radars: [{ x: 4, up: 7, kind: 'dome', size: 2.8 }, { x: 0, up: 11, kind: 'array', size: 2 }],
  },
  // Project 22160 (Vasily Bykov): a patrol ship with a long, flat-sided superstructure and its tower mast, the 76 mm gun
  // forward, the hangar and the long flight deck aft (94 x 14 m; 1,700 t full).
  'project-22160': {
    cls: 'patrol-ship', L: 94, B: 14, fb: 6, sheer: 2.5, transom: 0.8,
    guns: '33:1/76m',
    blocks: [[25, -20, 13.5, 6.6, 2], [22, 10, 16, 5.6, 2], [10, 2, 23, 2.6, 2]],
    masts: [[6, 19]],
    radars: [{ x: 6, up: 17, kind: 'array', size: 4 }],
    helideck: true,
  },
  // Ropucha (Project 775): a landing ship with a long open foredeck over the tank deck and bow doors, the superstructure
  // aft of the middle with mast and stack, twin 57 mm turrets on the bridge front and the stern (112.5 x 15 m; 4,080 t full).
  'ropucha': {
    cls: 'amphibious', L: 112.5, B: 15, fb: 7,
    hull: [[56.25, 8.4, 2.2], [54.5, 8.2, 5.2], [49, 7.8, 7.1], [32, 7.2, 7.5], [-40, 7.0, 7.5], [-56.25, 7.0, 6.4]],
    guns: '-2:2/57m^5 -48:2/57mb^2.5',
    blocks: [[-4, -38, 13, 6.8, 1.5], [-8, -26, 17, 5, 1.5], [-46, -52, 9.2, 2.4]],
    funnels: [[-30, 9, 4]],
    masts: [[-14, 18]],
    launchers: [{ x: 26, length: 3, width: 9, kind: 'box' }],
    radars: [{ x: -14, up: 16, kind: 'array', size: 4 }],
  },
  // Osa (Project 205; the Chinese Type 021): four big P-15 launch boxes in pairs aft, the small bridge with its radar,
  // twin 30 mm turrets fore and aft (38.6 x 7.6 m; 245 t full).
  'osa-missile-boat': {
    cls: 'fast-attack', L: 38.6, B: 7.6, fb: 2.6, sheer: 1, transom: 0.85,
    guns: '14:2/30m -17:2/30mb',
    blocks: [[9, -1, 5.4, 2.4, 1], [6, 1, 6.5, 1.4]],
    masts: [[3, 8]],
    launchers: [{ x: -6, length: 8, width: 3.6, kind: 'tubes', count: 2, elevation: 0.2, up: -0.2 }],
    radars: [{ x: 3, up: 7.5, kind: 'dome', size: 1.6 }],
  },
  // Type 052B (Guangzhou): the 100 mm gun, Shtil arm launchers fore and aft, the bridge with its pyramid mast, the big
  // funnel, YJ-83 launchers amidships, the hangar and flight deck (154 x 17 m; 6,500 t full).
  'type-052b': {
    cls: 'destroyer', L: 154, B: 17, fb: 7, sheer: 3.5, transom: 0.7,
    guns: '61:1/100m',
    arms: [[49, 1, 2], [-48, 1, 2, true]],
    blocks: [[52, 44, 9.4, 2.6], [38, 16, 16.5, 6.6, 2], [34, 22, 20.5, 5, 1.5], [10, -36, 12.5, 6], [-22, -38, 14.5, 7], [-44, -52, 9.4, 2.6]],
    funnels: [[-6, 9, 6]],
    masts: [[18, 27], [-16, 20]],
    launchers: [{ x: 4, length: 6, width: 4, kind: 'tubes', count: 2, elevation: 0.2, up: 4.8 }],
    radars: [{ x: 18, up: 25, kind: 'array', size: 7 }],
    helideck: true,
  },
  // Type 052C (Lanzhou): the four big array faces on the forward superstructure, the revolver VLS forward and aft, the
  // 100 mm gun, the tall funnel, the hangar and flight deck (155.5 x 17.2 m; 7,000 t full).
  'type-052c': {
    cls: 'destroyer', L: 155.5, B: 17.2, fb: 7, sheer: 3.5, transom: 0.7,
    guns: '62:1/100m',
    blocks: [[40, 10, 17, 7, 2], [36, 16, 24, 5.6, 2], [10, -38, 12.5, 6.4], [-2, -12, 21, 3.4, 1], [-22, -38, 15, 7]],
    masts: [[20, 30]],
    launchers: [{ x: 50, length: 12, width: 9 }, { x: -16, length: 6, width: 6 }, { x: 4, length: 6, width: 4, kind: 'tubes', count: 2, elevation: 0.2, up: 4.8 }],
    radars: [{ x: 26, up: 13, kind: 'faces', size: 5 }, { x: 20, up: 28, kind: 'array', size: 4 }],
    helideck: true,
  },
  // Type 054A (Jiangkai II): the 76 mm gun, the 32-cell VLS, the flat-sided superstructure with its closed mast, YJ-83
  // launchers across the waist, the hangar and flight deck (134 x 16 m; 4,053 t full).
  'type-054a': {
    cls: 'frigate', L: 134, B: 16, fb: 6.5, sheer: 3, transom: 0.7,
    guns: '48:1/76m -28,5:1/30m^7',
    blocks: [[31, 8, 13, 6.8, 2], [30, 18, 16, 5.4, 2], [16, 8, 24, 2.6, 2], [-6, -38, 13, 6.8, 1], [-8, -16, 17, 3.4]],
    masts: [[12, 19]],
    launchers: [{ x: 39, length: 8, width: 6 }, { x: 2, length: 7, width: 3.6, kind: 'tubes', count: 2, elevation: 0.2, up: -0.4 }],
    radars: [{ x: 12, up: 18, kind: 'array', size: 5 }],
    helideck: true,
  },
  // Type 071 (Yuzhao): a high-sided dock ship, the big superstructure forward of the middle with its closed mast, the
  // 76 mm gun on the bow, the hangar and long flight deck aft (210 x 28 m; 25,000 t full).
  'type-071': {
    cls: 'amphibious', L: 210, B: 28, fb: 10, sheer: 2.5, transom: 0.95,
    guns: '88:1/76m 60,10:1/30m^1',
    blocks: [[64, -12, 26, 13.4, 2], [60, 40, 30, 11, 2], [34, 22, 40, 3.6, 2], [-12, -30, 21, 12]],
    masts: [[28, 32]],
    radars: [{ x: 28, up: 29, kind: 'array', size: 6 }],
    more: { decks: [{ plan: [[-30, -13], [-30, 13], [-104, 13], [-104, -13]], up: 10.1, thickness: 0.2 }] },
  },
  // Castle class (HMS Dumbarton Castle): an offshore patrol ship with the bridge forward and a big flight deck raised
  // amidships, a single 30 mm gun on the bow (81 x 11.5 m; 1,427 t full).
  'castle-opv': {
    cls: 'patrol-ship', L: 81, B: 11.5, fb: 5, sheer: 2.4, transom: 0.8,
    guns: '30:1/30m',
    blocks: [[25, 8, 11.5, 5, 1.5], [21, 12, 14, 3.6, 1], [8, -32, 8.2, 5.6]],
    masts: [[14, 17]],
    radars: [{ x: 14, up: 15, kind: 'array', size: 3 }],
    more: { decks: [{ plan: [[4, -5.7], [4, 5.7], [-30, 5.7], [-30, -5.7]], up: 8.3, thickness: 0.3 }] },
  },
  // La Combattante IIa: the 76 mm gun forward, the superstructure and mast amidships, two pairs of Exocet launchers
  // angled out aft, the twin 40 mm on the stern (47 x 7.1 m; 255 t full).
  'la-combattante': {
    cls: 'fast-attack', L: 47, B: 7.1, fb: 2.8, sheer: 1, transom: 0.85,
    guns: '15:1/76m -19:2/40mb',
    blocks: [[8, -4, 6, 2.8, 1], [6, 0, 7.4, 2]],
    masts: [[2, 10]],
    launchers: [{ x: -10, length: 6, width: 3.6, kind: 'tubes', count: 2, elevation: 0.15, up: 0.2 }],
    radars: [{ x: 2, up: 8.5, kind: 'dome', size: 1.6 }],
  },
};
for (const [name, o] of Object.entries(M)) N[name] = ship(o);
// Project 22160 with the Tor-M2KM module bolted onto its flight deck: the box with its eight missiles upright and the
// search radar on top (as above).
N['project-22160-tor'] = ship({ ...M['project-22160'], extra: [blockOf(-27, -35, 6, 9.6, 2.2), blockOf(-29, -33, 9.6, 10.8, 1.6)], radars: [...M['project-22160'].radars!, { x: -31, up: 5.4, kind: 'panel', size: 2.4 }] });

// Arleigh Burke Flight I: the Flight IIA's hull a little shorter at the stern, no hangar; the aft deckhouse short and
// low, the aft VLS behind it and the flight deck on the stern (153.9 x 20.1 m; 8,300 t full).
N['arleigh-burke-flight-i'] = {
  cls: 'destroyer', length: 153.9, beam: 20.1, freeboard: 7.2,
  hullOutline: hullOf([[76.95, 9.5, 0.2], [69.3, 9.0, 3.5], [54.3, 8.3, 7.8], [34.3, 7.6, 9.8], [-0.7, 7.2, 10.05], [-45.7, 6.8, 9.8], [-69.3, 6.4, 8.6], [-76.95, 6.3, 7.4]]),
  bodies: [blockOf(35.3, 3.3, 7.0, 15.5, 7.0, 3.5), blockOf(30.3, 14.3, 15.5, 19.5, 5.2, 2), blockOf(5.3, -1.7, 7.0, 21, 2.6, 0, 1.2), blockOf(-13.7, -20.7, 6.8, 19.5, 2.6, 0, 1.2), blockOf(3.3, -8.7, 7.0, 11, 4.2), blockOf(-6.7, -28, 6.8, 12.5, 6.0, 1.5)],
  turrets: [{ x: 57.3, size: 4.5, barrels: 1, length: 7, calibre: 0.127, kind: 'mount' }, { x: 36, size: 2.6, barrels: 1, length: 1.2, calibre: 0.02, kind: 'mount', up: 8.4 }, { x: -24, size: 2.6, barrels: 1, length: 1.2, calibre: 0.02, kind: 'mount', up: 5.5, back: true }],
  masts: [{ x: 12.3, height: 26, kind: 'tripod', base: 8.3, rake: 0.25 }],
  launchers: [{ x: 45.3, length: 13, width: 8, up: 0.76 }, { x: -38, length: 10, width: 8, up: -0.33 }],
  radars: [{ x: 23.3, up: 9, kind: 'faces', size: 4 }],
  helideck: true,
};

// ---------------------------------------------------------------- more Second World War warships by class

const W: Record<string, ShipO> = {
  // Gleaves: a flush-decker with sheer forward, two round funnels, four single 5-inch mounts (two forward, two aft, the
  // inner ones superfiring), two quintuple torpedo mounts (106.2 x 11 m; 2,395 t full).
  'gleaves': {
    cls: 'destroyer', L: 106.2, B: 11.0, fb: 5.4, sheer: 2.5,
    guns: '38:1/127 31:1/127^2 -31:1/127^2b -42:1/127b',
    funnels: [[10, 8, 3], [-1, 8, 3]],
    blocks: [[27, 19, 11.5, 3, 1], [25, 21, 13.2, 2.2], [-26, -35, 7.6, 2.6]],
    masts: [[18, 17]],
    launchers: [{ x: 4, length: 6, width: 2.4, kind: 'tubes', count: 1, elevation: 0 }, { x: -12, length: 6, width: 2.4, kind: 'tubes', count: 1, elevation: 0 }],
  },
  // Akizuki: the long forecastle, four twin 10 cm gunhouses (superfiring pairs fore and aft), the single big raked
  // funnel, one quadruple torpedo mount (134.2 x 11.6 m; 3,700 t full). Deck line, forecastle break, bridge, funnel,
  // masts, gun and torpedo mount places measured on the ONI 222-J profile of the Teruzuki class (sources.md).
  'akizuki': {
    cls: 'destroyer', L: 134.2, B: 11.6, fb: 4, fc: [-2, 1], sheer: 2.5,
    guns: '45:2/100m 35:2/100m^2.4 -30.5:2/100mb^2 -39.5:2/100mb',
    funnels: [[7.5, 8, 5.8]],
    blocks: [[27, 16, 10.5, 3.4, 1], [26, 21.5, 15.3, 2.6, 1]],
    raised: [[24.5, 22, 15.3, 17, 1.2]],
    masts: [[16.5, 15.5], [-19, 10.5]],
    tt: [1, 4], ttAt: [-3, 8],
  },
  // King George V: an almost level deck, the quadruple 14-inch turret forward with the twin superfiring over it, the
  // quadruple aft, two upright funnels, the tower bridge, eight twin 5.25-inch turrets along the sides (227.1 x 31.4 m;
  // 42,237 t full).
  'king-george-v': {
    cls: 'battleship', L: 227.1, B: 31.4, fb: 9, sheer: 2,
    // Turret places, bridge, funnels, after superstructure and masts measured on the ONI 201-I (1945) broadside
    // silhouette, scaled by the overall length (sources.md); the 5.25-inch groups moved with the bridge and funnels.
    guns: '46.7:4/356 33:2/356^3 -61:4/356b 20,11:2/133^3 8,11:2/133^3 -34,11:2/133^3b -46,11:2/133^3b',
    funnels: [[0, 15.7, 7], [-24.8, 15.7, 7]],
    blocks: [[28.5, 10.3, 20, 8, 2], [26, 14, 28, 5, 1.5], [23, 17, 34, 3], [-20.4, -53, 16, 6], [-38, -48, 20, 3.5]],
    masts: [[6.7, 36.8], [-43, 34]],
  },
  // Iron Duke: five twin 13.5-inch turrets (A and B forward, Q amidships, X and Y aft), two funnels close together,
  // the tripod foremast (189.8 x 27.4 m; 29,560 t full). Places and heights from Jane's Fighting Ships 1914 (profile):
  // the forecastle deck 8.3 m to the second funnel, 6.8 m aft; the tripod's topmast 51.3 m over the waterline, the
  // derrick post between the funnels.
  'iron-duke': {
    cls: 'battleship', L: 189.8, B: 27.4, fb: 8.3, fc: [-3, 1.5],
    guns: '50.3:2/343 36.3:2/343^3 -12:2/343 -41.6:2/343^3.5b -53.9:2/343^0.5b',
    funnels: [[13.5, 16.9, 4.7], [-1.4, 17.3, 5]],
    blocks: [[30, 17, 14.2, 6], [-26.3, -34.5, 14.2, 4]],
    raised: [[28, 15, 14.2, 17.7, 4]],
    masts: [[19.9, 42.8, 't'], [4.1, 17.3]],
  },
  // A heavy and a light cruiser of the 1930s-40s, not of one class (estimates, 190 x 20 m and 170 x 17 m).
  'heavy-cruiser': {
    cls: 'cruiser', L: 190, B: 20, fb: 8, fc: [-24, 2.4],
    guns: '60:3/203 48:3/203^2.5 -56:3/203b',
    funnels: [[6, 12, 5], [-8, 12, 5]],
    blocks: [[34, 20, 22, 6, 1], [-28, -38, 13, 4]],
    masts: [[26, 28], [-22, 22]],
  },
  'light-cruiser': {
    cls: 'cruiser', L: 170, B: 17, fb: 7, sheer: 3,
    guns: '56:3/152 45:3/152^2.5 -46:3/152^2.5b -57:3/152b',
    funnels: [[6, 11, 4.5], [-8, 11, 4.5]],
    blocks: [[32, 18, 20, 6, 1.5]],
    masts: [[22, 26], [-14, 20]],
  },

  // ---------------------------------------------------------------- landing ships and craft

  // LST Mk 2: the bluff bow with its doors, the long main deck, the bridge and quarters aft, LCVPs in davits, 40 mm guns
  // at bow and stern (100 x 15.24 m; 4,080 t loaded).
  'lst-mk2': {
    cls: 'amphibious', L: 100, B: 15.24, fb: 4.6,
    hull: [[50, 6.6, 3.2], [48.5, 6.4, 6.0], [44, 5.8, 7.4], [36, 5.0, 7.62], [-42, 4.6, 7.62], [-50, 4.7, 6.4]],
    guns: '45:1/40s -46:1/40bs 20,6.5:1/20s -20,6.5:1/20s',
    blocks: [[-28, -44, 11.5, 6.8, 0.5], [-30, -40, 14, 4.2]],
    masts: [[-34, 13]],
    extra: [blockOf(-2, -13, 4.6, 7, 1.6, 0, 0, 7.6)],
  },
  // Bayfield attack transport (C3 hull): the merchant's midships house and funnel, kingposts and booms, the landing
  // craft stacked along both sides, a 5-inch gun aft (150 x 21.2 m; 16,100 t full).
  'attack-transport': {
    cls: 'amphibious', L: 150, B: 21.2, fb: 8, sheer: 3, transom: 0.7,
    guns: '64:1/76s -70:1/127mb',
    funnels: [[-12, 14, 6]],
    blocks: [[8, -18, 15, 9.5, 1], [4, -8, 18.5, 7, 1]],
    masts: [[40, 22], [26, 14], [-30, 14], [-46, 20]],
    extra: [blockOf(32, 10, 8, 11, 1.6, 0, 0, 9.6), blockOf(-22, -42, 8, 11, 1.6, 0, 0, 9.6)],
  },
  // LCI(L): a ship's bow with the two gangway ramps along its sides, the round conning tower amidships, 20 mm guns (48.3 x
  // 7.2 m; 387 t loaded).
  'lci-l': {
    cls: 'landing-craft', L: 48.3, B: 7.2, fb: 2.4, sheer: 0.8, transom: 0.8,
    guns: '15:1/20s -16:1/20bs -21:1/20bs',
    blocks: [[-2, -10, 5.2, 2.6, 0.5]],
    extra: [{ top: [[-4, 7.4], [-9, 7.4]], bottom: [[-4, 4.8], [-9, 4.8]], plan: [[-4, 0.2], [-4.7, 1.8], [-6.5, 2.5], [-8.3, 1.8], [-9, 0.2]], round: 10, stations: 6 }, { top: [[23, 1.4], [12, 3.6]], bottom: [[23, 1.0], [12, 3.2]], plan: [[23, 0.6], [12, 0.6]], side: 3.0, round: 8, stations: 2 }],
    masts: [[-7, 9]],
  },
  // LCT Mk 5: a box hull with its high sides round the tank deck, the bow ramp raised, the deckhouse aft, 20 mm guns
  // on its wings (35.7 x 9.8 m; 286 t loaded).
  'lct': {
    cls: 'landing-craft', L: 35.7, B: 9.8, fb: 2.6,
    hull: [[17.85, 2.9, 4.4], [17.3, 2.9, 4.9], [-17, 2.6, 4.9], [-17.85, 2.6, 4.6]],
    guns: '-14,3.8:1/20^2.6s',
    blocks: [[-12, -17.8, 5.4, 4.6], [-13, -16, 7, 1.6]],
    extra: [blockOf(18.2, 17.6, 0.6, 3.6, 4.0)],
  },
  // LCM(3): the bow ramp, the open well, the coxswain's and engine housing aft (15.2 x 4.3 m; 52 t loaded).
  'lcm': {
    cls: 'landing-craft', L: 15.2, B: 4.3, fb: 1.7,
    hull: [[7.6, 1.9, 1.8], [7.2, 1.9, 2.15], [-7.1, 1.7, 2.15], [-7.6, 1.7, 1.9]],
    blocks: [[-5.2, -7.4, 2.6, 2.0]],
    oneSide: [[-5.4, -6.2, 3.2, 0.4, 1.4]],
    extra: [blockOf(7.9, 7.4, 0.4, 2.4, 1.8)],
  },
  // LCA: an armoured boat, the bow doors and ramp, the coxswain's and the Bren gunner's armoured shelters forward,
  // the covered well (12.6 x 3.05 m; 13.5 t loaded).
  'lca': {
    cls: 'landing-craft', L: 12.6, B: 3.05, fb: 1.3,
    hull: [[6.3, 1.6, 1.0], [5.8, 1.6, 1.4], [-5.8, 1.3, 1.52], [-6.3, 1.3, 1.3]],
    oneSide: [[4.8, 3.2, 2.3, 0.45, 0.9, 0.3], [4.8, 3.6, 2.1, 0.4, -0.9, 0.3]],
    blocks: [[-1, -6.0, 1.9, 1.5]],
    extra: [blockOf(6.5, 6.1, 0.3, 1.9, 1.1)],
  },
  // Daihatsu: the twin-keeled bow with its ramp, the open well, the steering shelter aft (14.8 x 3.4 m; 9.5 t empty).
  'daihatsu': {
    cls: 'landing-craft', L: 14.8, B: 3.4, fb: 1.5,
    hull: [[7.4, 1.9, 0.9], [7.0, 1.8, 1.5], [5.0, 1.6, 1.7], [-6.0, 1.4, 1.7], [-7.4, 1.5, 1.3]],
    blocks: [[-5, -7, 2.5, 1.0]],
    extra: [blockOf(7.6, 7.2, 0.5, 2.3, 1.2)],
  },
  // Marinefaehrprahm (Type A): a flat landing barge, the bow ramp, the bridge and the gun platforms aft (47 x 6.5 m;
  // 220 t).
  'marinefahrprahm': {
    cls: 'landing-craft', L: 47, B: 6.5, fb: 2.2,
    hull: [[23.5, 2.7, 1.7], [22, 2.7, 2.8], [18, 2.4, 3.25], [-20, 2.2, 3.25], [-23.5, 2.4, 2.9]],
    guns: '-12:1/88b^1.2 -21:1/20bs^3.4',
    blocks: [[-15, -22, 4.8, 2.8, 0.5], [-17, -21, 6.2, 1.8]],
    masts: [[-18, 7]],
    extra: [blockOf(23.8, 23.2, 0.6, 3.2, 1.6)],
  },
  // X-lighter ("Beetle"): a small steel landing barge, the bow ramp, the wheelhouse aft (32.2 x 6.4 m; 135 t, estimate).
  'x-lighter': {
    cls: 'landing-craft', L: 32.2, B: 6.4, fb: 2.6,
    hull: [[16.1, 3.0, 2.0], [15, 3.0, 3.0], [12, 2.8, 3.2], [-15, 2.6, 3.2], [-16.1, 2.6, 2.9]],
    blocks: [[-11, -16, 5, 2.6, 0.4]],
    masts: [[-13, 6]],
    extra: [blockOf(16.4, 15.8, 0.6, 3.6, 1.8)],
  },
  // LCVP (Higgins boat): the steel bow ramp, the open well, the coxswain aft to starboard, two .30 guns in tubs aft
  // (10.9 x 3.3 m; 8.2 t empty).
  'lcvp-landing-craft': {
    cls: 'landing-craft', L: 10.9, B: 3.3, fb: 1.5,
    hull: [[5.45, 1.8, 1.4], [5.1, 1.8, 1.6], [-4.8, 1.6, 1.65], [-5.45, 1.5, 1.45]],
    guns: '-3.8,1.1:1/8^0.4s',
    blocks: [[-3.4, -5.4, 2.0, 1.5]],
    oneSide: [[-3.0, -4.0, 2.7, 0.35, 0.8]],
    extra: [blockOf(5.7, 5.3, 0.4, 2.2, 1.35)],
  },

  // ---------------------------------------------------------------- boats

  // Schnellboot (S-100 class): the raised forecastle with the two torpedo tubes in it, the armoured dome bridge, a
  // 20 mm gun in the bow well, the twin 20 mm amidships and the 40 mm aft (34.9 x 5.3 m; 117 t full).
  'schnellboot': {
    cls: 'fast-attack', L: 34.9, B: 5.3, fb: 2.0, sheer: 1, fc: [6, 0.5], transom: 0.75,
    guns: '11:1/20s^-0.3 -5:2/20s -15:1/40bs',
    masts: [[-1, 5.5]],
    extra: [{ top: [[14, 2.8], [6, 2.8]], bottom: [[14, 1.6], [6, 1.6]], plan: [[14, 0.45], [6, 0.45]], side: 1.5, round: 2, stations: 4 }, { top: [[3.5, 1.9], [2.7, 3.4], [1.4, 3.9], [-1.2, 3.9], [-2.5, 2.4]], bottom: [[3.5, 1.2], [-2.5, 1.2]], plan: [[3.5, 0.8], [2, 1.7], [-1.5, 1.7], [-2.5, 1.2]], round: 2.5, stations: 8 }],
  },
  // G-5: a stepped hydroplane with a turtle-back deck, the small conning cupola, the two torpedoes in troughs at the
  // stern (19.1 x 3.4 m; 17.8 t).
  'g-5-torpedo-boat': {
    cls: 'fast-attack', L: 19.1, B: 3.4, fb: 1.1, hullRound: 3.5,
    hull: [[9.55, 1.3, 0.2], [8, 1.45, 1.1], [4, 1.5, 1.65], [-8, 1.3, 1.7], [-9.55, 1.2, 1.55]],
    guns: '1:1/8s^0.6',
    extra: [{ top: [[3, 1.4], [2.4, 2.3], [0.8, 2.3], [0.2, 1.4]], bottom: [[3, 1.2], [0.2, 1.2]], plan: [[3, 0.3], [2.4, 0.75], [0.6, 0.7], [0.2, 0.3]], round: 2.5, stations: 6 }, blockOf(-3, -9.5, 0.9, 1.5, 0.35, 0, 0, 1.0)],
  },
  // Coastal Motor Boat (40 ft): a turtle-backed hydroplane, the small cockpit, the torpedo in its trough at the stern
  // (12.2 x 2.6 m; 4.25 t).
  'coastal-motor-boat': {
    cls: 'fast-attack', L: 12.2, B: 2.6, fb: 1.0, hullRound: 3.5,
    hull: [[6.1, 1.1, 0.15], [5, 1.2, 0.9], [2, 1.25, 1.25], [-5, 1.15, 1.3], [-6.1, 1.1, 1.2]],
    extra: [blockOf(-0.5, -2.2, 1.0, 1.6, 0.6, 0.3), blockOf(-3, -6.1, 0.9, 1.5, 0.3)],
  },
  // CB90: the narrow bow with its ramp, the armoured cabin with the gun on its roof, the waterjets (15.9 x 3.8 m;
  // 20.5 t loaded).
  'cb90': {
    cls: 'attack-boat', L: 15.9, B: 3.8, fb: 1.6, sheer: 0.4, transom: 0.9,
    // The full, blunt bow that carries the landing ramp (photos), the beam kept to the wide transom.
    hull: [[7.95, 2.0, 0.6], [7.3, 1.95, 1.25], [6, 1.85, 1.6], [4, 1.75, 1.85], [0, 1.65, 1.9], [-4, 1.6, 1.9], [-7.95, 1.6, 1.85]],
    guns: '-1:1/13s^1.9 5.5:1/13s',
    blocks: [[3, -4, 3.4, 1.7, 0.6]],
    // The bow ramp, raised, standing on the bow inside the stem.
    extra: [blockOf(7.5, 6.9, 1.4, 2.1, 0.6)],
  },
  // PBR Mk II: a fibreglass river boat, the twin .50 guns in the bow tub, the canopied coxswain's flat, a .50 aft
  // (9.8 x 3.5 m; 7.3 t).
  'pbr': {
    cls: 'patrol-boat', L: 9.8, B: 3.5, fb: 0.9, sheer: 0.3, transom: 0.9,
    guns: '3.4:2/13s^0.5 -3.9:1/13bs',
    blocks: [[1.2, -1.6, 2.5, 1.3, 0.6]],
  },
  // An armed speedboat with an open cockpit and a machine gun (estimate, 11 x 2.8 m).
  'armed-speedboat': {
    cls: 'patrol-boat', L: 11, B: 2.8, fb: 1.0, sheer: 0.4, transom: 0.9,
    guns: '3:1/13s^0.4',
    blocks: [[0.6, -1.4, 1.9, 1.1, 0.8]],
  },
  // Project 1124 armoured river boat: two T-34 turrets fore and aft of the armoured conning tower (25.3 x 4 m; 52 t).
  'gunboat-1124': {
    cls: 'patrol-boat', L: 25.3, B: 4.0, fb: 1.3, sheer: 0.6, transom: 0.8,
    guns: '6.5:1/76^0.4 -6.5:1/76^0.4b',
    blocks: [[2, -1.5, 3.3, 1.2, 0.3]],
    masts: [[0, 5]],
  },
  // A fast interceptor with a long foredeck and a low, raked enclosed cabin (estimate, 15.7 x 3.2 m).
  'interceptor-boat': {
    cls: 'patrol-boat', L: 15.7, B: 3.2, fb: 1.0, sheer: 0.4, transom: 0.85,
    guns: '-5:1/13bs^0.4',
    blocks: [[3, -4, 2.3, 1.3, 2.5]],
  },
  // An airboat: a flat punt, the raised driver's seat, the big caged fan aft (5.5 x 2.4 m).
  'airboat': {
    cls: 'patrol-boat', L: 5.5, B: 2.4, fb: 0.5,
    hull: [[2.75, 0.7, 0.9], [2.3, 0.6, 1.15], [-2.75, 0.5, 1.2]],
    blocks: [[0.2, -0.8, 1.4, 0.5]],
    more: { ducts: [{ x: -2.0, side: 0, up: 1.6, diameter: 2.0, length: 0.5 }] },
  },
  // A rigid-hulled inflatable boat: the inflated tubes round a deep-vee hull, the console, the radar arch, twin
  // outboards (11 x 3.4 m).
  'rhib': {
    cls: 'rhib', L: 11, B: 3.4, fb: 0.9,
    hull: [[5.5, 1.0, 0.3], [4.5, 0.95, 1.0], [2, 0.9, 1.3], [-5.5, 0.8, 1.25]],
    blocks: [[0.6, -0.8, 1.9, 0.5]],
    extra: [
      { top: [[3, 1.15], [-5.5, 1.1]], bottom: [[3, 0.5], [-5.5, 0.55]], plan: [[3, 0.32], [-5.5, 0.3]], side: 1.38, round: 2, stations: 4 },
      { top: [[5.6, 1.35], [3, 1.15]], bottom: [[5.6, 0.75], [3, 0.5]], plan: [[5.6, 0.2], [4.8, 1.0], [3, 1.7]], round: 2.5, stations: 6 },
      blockOf(-3.3, -3.6, 0.9, 2.9, 0.08, 0, 0, 1.05), blockOf(-3.3, -3.6, 2.7, 2.9, 1.15), blockOf(-5.3, -5.9, 0.4, 1.6, 0.3, 0, 0, 0.5),
    ],
  },
  // A 7 m military RHIB (Squad's RHIB; the Zodiac Hurricane 733's published 7.21 x 2.74 m): the tubes round a short
  // deep-vee hull, the centre console, a row of jockey seats behind it, twin outboards on the transom.
  'rhib-7m': {
    cls: 'rhib', L: 6.9, B: 2.74, fb: 0.75,
    hull: [[3.45, 0.8, 0.2], [2.85, 0.78, 0.68], [1.2, 0.74, 0.92], [-3.45, 0.66, 0.9]],
    blocks: [[0.5, -0.1, 1.65, 0.38]],
    extra: [
      { top: [[2.0, 0.98], [-3.55, 0.92]], bottom: [[2.0, 0.45], [-3.55, 0.48]], plan: [[2.0, 0.27], [-3.55, 0.25]], side: 1.1, round: 2, stations: 4 },
      { top: [[3.62, 1.12], [2.0, 0.98]], bottom: [[3.62, 0.68], [2.0, 0.45]], plan: [[3.62, 0.15], [3.05, 0.75], [2.0, 1.37]], round: 2.5, stations: 6 },
      blockOf(-0.25, -1.5, 0.74, 1.3, 0.22), blockOf(-3.3, -3.62, 0.25, 1.3, 0.18, 0, 0, 0.42),
    ],
  },
  // The 11 m Naval Special Warfare RIB (Arma 3's RHIB, the nearest real class: published 11.0 x 3.2 m, twin diesels on
  // waterjets): the long tubes, the console under its arch, rows of shock seats for the eight passengers, the flat
  // transom with the jets.
  'nsw-rib': {
    cls: 'rhib', L: 10.6, B: 3.2, fb: 0.95,
    hull: [[5.3, 1.05, 0.3], [4.3, 1.0, 0.95], [2, 0.95, 1.22], [-5.3, 0.85, 1.2]],
    blocks: [[1.4, -0.4, 2.1, 0.6]],
    extra: [
      { top: [[3, 1.2], [-5.4, 1.15]], bottom: [[3, 0.55], [-5.4, 0.6]], plan: [[3, 0.3], [-5.4, 0.28]], side: 1.3, round: 2, stations: 4 },
      { top: [[5.5, 1.4], [3, 1.2]], bottom: [[5.5, 0.8], [3, 0.55]], plan: [[5.5, 0.2], [4.7, 0.95], [3, 1.6]], round: 2.5, stations: 6 },
      blockOf(-0.3, -0.5, 0.95, 3.0, 0.08, 0, 0, 1.0), blockOf(-0.3, -0.6, 2.85, 3.0, 1.1),
      blockOf(-0.8, -3.6, 0.95, 1.6, 0.4), blockOf(-5.3, -5.5, 0.35, 0.8, 0.25, 0, 0, 0.6),
    ],
  },
  // Zodiac F470 combat rubber raiding craft (Arma 3's Assault Boat and Rescue Boat): an all-inflatable boat - the fat
  // tubes round a low floor, the tubes running past the transom, one outboard (published 4.70 x 1.90 m).
  'zodiac-f470': {
    cls: 'rhib', L: 4.2, B: 1.9, fb: 0.45,
    hull: [[2.1, 0.42, 0.25], [1.5, 0.4, 0.5], [-2.1, 0.38, 0.5]],
    extra: [
      { top: [[1.4, 0.64], [-2.38, 0.62]], bottom: [[1.4, 0.16], [-2.38, 0.16]], plan: [[1.4, 0.24], [-2.2, 0.24], [-2.38, 0.18]], side: 0.71, round: 2, stations: 4 },
      { top: [[2.36, 0.78], [1.4, 0.64]], bottom: [[2.36, 0.45], [1.4, 0.16]], plan: [[2.36, 0.12], [2.0, 0.55], [1.4, 0.95]], round: 2.5, stations: 6 },
      blockOf(-2.1, -2.42, 0.05, 1.05, 0.16),
    ],
  },
  // A generic patrol boat with a cabin, mast and a cannon forward (estimate, 25 x 5.5 m).
  'patrol-boat': {
    cls: 'patrol-boat', L: 25, B: 5.5, fb: 2.2, sheer: 0.8, transom: 0.85,
    guns: '8:1/30m',
    blocks: [[4, -4, 4.8, 2.0, 1]],
    masts: [[0, 7]],
  },
  // PTF 'Nasty' (Norway's Tjeld class, bought by the US Navy): a fast patrol boat with a 40 mm aft, two 20 mm by the
  // bridge and the .50 of the 81 mm mortar/.50 combination forward (published 24.5 x 7.5 m, Wikipedia; the low wheelhouse estimated).
  'ptf-nasty': {
    cls: 'torpedo-boat', L: 24.5, B: 7.5, fb: 1.6, sheer: 0.6,
    guns: '8:1/13 1.5,2.2:1/20 -9:1/40b',
    blocks: [[5, -1, 3.0, 1.6, 0.6]],
    masts: [[1, 3.5]],
  },
  // An inshore fishing boat (a small trawler): the high bow, the open working deck forward, the wheelhouse aft of the
  // middle, a foremast with its derrick and a short gantry mast at the stern. 15 x 5 m is an estimate inside FAO's
  // 12-17.9 m length class for decked fishing vessels; deck and wheelhouse heights are estimates too.
  'fishing-boat': {
    cls: 'trawler', L: 15, B: 5, fb: 1.5, sheer: 1.0, transom: 0.8,
    blocks: [[-1.6, -4.8, 4.0, 1.5, 0.3]],
    masts: [[3, 6], [-6.4, 3.5]],
  },
  // Round 53: an outboard runabout, the nearest real small craft for Arma 3's 'Small Boat' (open and closed; a game
  // design with no published size): the open boat with its centre console, at a 17 ft class boat's published 5.28 x
  // 2.21 m (Boston Whaler 170 Montauk spec sheet); the closed one the same hull with a small cuddy cabin forward of the
  // helm. Freeboard, console and cabin sizes are estimates.
  'outboard-skiff': {
    cls: 'motorboat', L: 5.28, B: 2.21, fb: 0.6, sheer: 0.2, transom: 0.7,
    blocks: [[0.1, -0.5, 1.45, 0.35, 0.4]],
  },
  'outboard-skiff-cabin': {
    cls: 'motorboat', L: 5.28, B: 2.21, fb: 0.6, sheer: 0.2, transom: 0.7,
    blocks: [[1.6, -0.6, 1.45, 0.85, 0.8]],
  },
  // A sampan: the upswept bow and stern, the arched mat roof amidships (8 x 1.8 m).
  'sampan': {
    cls: 'sampan', L: 8, B: 1.8, fb: 0.5, hullRound: 4,
    hull: [[4, 1.0, 0.25], [3, 0.7, 0.75], [0, 0.55, 0.9], [-3, 0.7, 0.8], [-4, 0.95, 0.45]],
    extra: [{ top: [[1.6, 1.1], [1.2, 1.55], [-1.6, 1.55], [-2.0, 1.1]], bottom: [[1.6, 0.5], [-2.0, 0.5]], plan: [[1.6, 0.75], [-2.0, 0.75]], round: 2.4, stations: 4 }],
  },
  // A harbour tug: the high bow, the wheelhouse forward of the middle, the funnel behind it, the low towing deck aft
  // (estimate, 30 x 9 m).
  'harbour-tug': {
    cls: 'merchant', L: 30, B: 9, fb: 2.4, sheer: 1.6, transom: 0.75,
    funnels: [[-2, 4.5, 1.8]],
    blocks: [[8, -6, 4.6, 3.4, 0.5], [6, 0, 6.6, 2.8, 1]],
    masts: [[2, 8]],
  },
  // A small passenger ship with a long deckhouse and the wheelhouse forward (estimate, 25 x 5 m).
  'passenger-launch': {
    cls: 'merchant', L: 25, B: 5, fb: 1.6, sheer: 0.7, transom: 0.8,
    blocks: [[6, -9, 3.8, 2.2, 1.2], [6, 2, 5.0, 1.8, 1]],
    masts: [[3, 6.5]],
  },
  // A Freycinet canal barge (peniche): the long hold under its hatch boards, the wheelhouse and quarters aft (38.5 x
  // 5.05 m).
  'peniche': {
    cls: 'merchant', L: 38.5, B: 5.05, fb: 1.2,
    hull: [[19.25, 1.6, 1.4], [18.2, 1.4, 2.3], [16, 1.25, 2.52], [-17, 1.2, 2.52], [-19.25, 1.4, 2.0]],
    blocks: [[-15, -17.5, 3.6, 1.2, 0.2], [-13.5, -18.6, 2.4, 2.2]],
    extra: [{ top: [[15, 1.2], [14.5, 1.9], [-12.5, 1.9], [-13, 1.2]], bottom: [[15, 1.1], [-13, 1.1]], plan: [[15, 2.2], [-13, 2.2]], round: 3, stations: 4 }],
  },
  // A river cargo ship: the hold amidships, the bridge and funnel aft (estimate, 60 x 9 m).
  'river-cargo-ship': {
    cls: 'merchant', L: 60, B: 9, fb: 2.2, sheer: 0.8, transom: 0.85,
    funnels: [[-24, 7.5, 1.6]],
    blocks: [[-18, -28, 6, 4, 1], [-20, -26, 7.8, 2.8, 1]],
    masts: [[18, 7]],
    extra: [blockOf(16, -14, 1.9, 3.2, 3.6)],
  },

  // ---------------------------------------------------------------- merchant ships

  // Fleet tanker (Elnya, Project 160 Altay class): the forecastle, the long tank deck with its masts, the bridge,
  // quarters and funnel aft (106.2 x 15.5 m; 7,230 t full).
  'tanker': {
    cls: 'merchant', L: 106.2, B: 15.5, fb: 5, sheer: 2, fc: [44, 1.5], transom: 0.7,
    funnels: [[-47, 15, 3.5]],
    blocks: [[-36, -53, 14, 7.4, 1], [-38, -48, 17, 5.5, 1]],
    masts: [[30, 14], [-4, 10]],
  },
  // A Handysize bulk carrier: five hatches with four deck cranes between them, the forecastle, the tall house and
  // funnel aft (estimate, 180 x 30 m).
  'bulker': {
    cls: 'merchant', L: 180, B: 30, fb: 7, sheer: 2.5, transom: 0.75,
    funnels: [[-80, 26, 6]],
    blocks: [[90, 80, 10, 12], [-66, -82, 26, 13, 1], [-68, -78, 30, 9, 1]],
    masts: [[52, 22], [30, 22], [8, 22], [-14, 22]],
    extra: [blockOf(62, 48, 6.8, 8.6, 10), blockOf(40, 26, 6.8, 8.6, 10), blockOf(18, 4, 6.8, 8.6, 10), blockOf(-4, -18, 6.8, 8.6, 10), blockOf(-26, -40, 6.8, 8.6, 10)],
  },
  // A general cargo ship: the hatches, derrick masts, the house and funnel three-quarters aft (estimate, 130 x 19 m).
  'cargo-ship': {
    cls: 'merchant', L: 130, B: 19, fb: 6.5, sheer: 2.5, transom: 0.75,
    funnels: [[-38, 15, 4]],
    blocks: [[63, 56, 8.5, 8], [-26, -40, 16, 8.4, 1], [-28, -36, 19, 6, 1]],
    masts: [[40, 16], [12, 16], [-56, 14]],
    extra: [blockOf(52, 44, 6.3, 8, 6.4), blockOf(32, 22, 6.3, 8, 6.4), blockOf(4, -14, 6.3, 8, 6.4), blockOf(-46, -56, 6.3, 8, 6.4)],
  },
  // A container and ro-ro ship (Atlantic Conveyor): the long container stacks, the house and funnel aft (212 x 31 m;
  // the house's place an estimate).
  'container-ship': {
    cls: 'merchant', L: 212, B: 31, fb: 9, sheer: 2.5, transom: 0.8,
    funnels: [[-76, 27, 6]],
    blocks: [[-62, -78, 30, 14, 1], [-64, -74, 34, 10, 1]],
    extra: [blockOf(96, -58, 8.8, 17, 13.5)],
  },
  // Seawise Giant: the longest ship built, a flat tank deck, the forecastle, the house and funnel at the stern
  // (458.5 x 68.8 m; 657,019 DWT).
  'supertanker': {
    cls: 'merchant', L: 458.5, B: 68.8, fb: 10, sheer: 3, transom: 0.8,
    funnels: [[-218, 32, 9]],
    blocks: [[229, 214, 14, 30], [-196, -222, 32, 26, 1], [-200, -216, 40, 18, 1]],
    masts: [[200, 14]],
    extra: [blockOf(12, -12, 9.8, 12, 22)],
  },
  // Liberty ship (EC2): the midships house with its funnel, three masts with derricks over five hatches, gun tubs at
  // bow and stern (134.6 x 17.3 m; 14,474 t full).
  'liberty-ship': {
    cls: 'merchant', L: 134.6, B: 17.3, fb: 6.5, sheer: 2.6, transom: 0.7,
    guns: '60:1/76^1.6 -62:1/127b^2.4 0,8:1/20s^9',
    funnels: [[-4, 13, 4]],
    blocks: [[64, 58, 8.6, 5], [8, -12, 13, 7.6, 0.5], [6, -8, 16, 5.8, 0.5]],
    masts: [[38, 22], [20, 16], [-40, 20]],
    extra: [blockOf(52, 42, 6.3, 7.8, 5.5), blockOf(30, 18, 6.3, 7.8, 5.5), blockOf(-18, -28, 6.3, 7.8, 5.5), blockOf(-46, -56, 6.3, 7.8, 5.5)],
  },
  // T2 tanker: the bridge house forward of the middle, the engine house and funnel aft, a 3-inch gun on the bow and a
  // 5-inch on the stern (159.6 x 20.7 m; 21,880 t full).
  'ww2-tanker': {
    cls: 'merchant', L: 159.6, B: 20.7, fb: 5.6, sheer: 2.2, transom: 0.7,
    guns: '70:1/76^2 -72:1/127b^2.8',
    funnels: [[-66, 13, 5]],
    blocks: [[30, 16, 14, 7.4, 1], [26, 18, 17, 5, 1], [-50, -78, 12.5, 9.4, 0.5], [-56, -72, 15, 6]],
    masts: [[50, 16], [-30, 14]],
  },
};
for (const [name, o] of Object.entries(W)) N[name] = ship(withAft(name, o));
// Project 1124 with the BM-13 rocket launcher in place of the aft turret (as above).
N['gunboat-1124-mrls'] = ship({ ...W['gunboat-1124'], guns: '6.5:1/76^0.4', launchers: [{ x: -6.5, length: 5, width: 2.2, kind: 'tubes', count: 2, elevation: 0.3, up: 0 }] });
// The 7 m RHIB with a DShK heavy machine gun on a post on the foredeck (Squad's insurgent RHIB DShK).
N['rhib-7m-dshk'] = ship({ ...W['rhib-7m'], guns: '2.2:1/13s^0.3' });
// Mk 8 SEAL Delivery Vehicle (Arma 3's SDV, a free-flooding swimmer delivery vehicle; published 6.7 m long, 1.8 m beam,
// the height an estimate): the blunt, flat-sided hull, the raised cockpit with its hatches forward of the middle, the
// cross of stern fins and the shrouded propeller.
N['sdv-mk8'] = {
  cls: 'submarine', length: 6.7, beam: 1.8, freeboard: 0, hull: 'submarine',
  hullOutline: {
    top: [[3.2, -0.2], [2.95, 0.25], [2.4, 0.5], [-1.8, 0.55], [-2.9, 0.3], [-3.2, 0.05]],
    bottom: [[3.2, -0.45], [2.9, -0.75], [2.2, -0.85], [-2.0, -0.85], [-2.9, -0.55], [-3.2, -0.3]],
    plan: [[3.2, 0.2], [2.9, 0.6], [2.2, 0.9], [-2.0, 0.9], [-2.9, 0.55], [-3.2, 0.25]],
    round: 3.5, stations: 16,
  },
  bodies: [
    { top: [[1.8, 0.55], [1.5, 0.8], [0.4, 0.82], [0.1, 0.55]], bottom: [[1.8, 0.45], [0.1, 0.45]], plan: [[1.8, 0.3], [1.5, 0.5], [0.4, 0.5], [0.1, 0.3]], round: 3, stations: 6 },
    { top: [[-2.3, -0.1], [-3.0, -0.1]], bottom: [[-2.3, -0.2], [-3.0, -0.2]], plan: [[-2.3, 0.6], [-2.75, 1.05], [-3.0, 1.05]], round: 6, stations: 4 },
    { top: [[-2.3, 0.4], [-2.75, 0.85], [-3.0, 0.85]], bottom: [[-2.3, -0.7], [-2.75, -1.15], [-3.0, -1.15]], plan: [[-2.3, 0.06], [-3.0, 0.06]], round: 6, stations: 4 },
    { top: [[-3.15, 0.05], [-3.5, 0.05]], bottom: [[-3.15, -0.45], [-3.5, -0.45]], plan: [[-3.15, 0.25], [-3.5, 0.25]], round: 2.2, stations: 4 },
  ],
};

// LCAC: the skirt round the buoyancy box, the open cargo deck between the two side structures with the control cabin
// forward to starboard, the two ducted propellers aft (26.4 x 14.3 m; 150 t full).
N['lcac-hovercraft'] = {
  cls: 'hovercraft', length: 26.4, beam: 14.3, freeboard: 2.0, hull: 'boat',
  hullOutline: { top: [[13.2, 1.2], [12.4, 1.8], [-12.4, 1.8], [-13.2, 1.2]], bottom: [[13.2, 0], [-13.2, 0]], plan: [[13.2, 5.5], [12.6, 6.9], [11, 7.15], [-11, 7.15], [-12.6, 6.9], [-13.2, 5.5]], round: 3, stations: 16 },
  decks: [{ plan: [[12, -4.2], [12, 4.2], [-12, 4.2], [-12, -4.2]], up: 2.0, thickness: 0.3 }],
  bodies: [blockOf(11.5, -11, 1.6, 4.4, 1.3, 0.8, 0, 5.4)],
  oneSide: [blockOf(11, 6, 4.2, 7.2, 1.2, 0.6, 0, 5.4), blockOf(11, 7, 4.2, 6.2, 1.1, 0.6, 0, -5.4)],
  ducts: [{ x: -10.6, side: 4.6, up: 4.3, diameter: 4.0, length: 2.0 }, { x: -10.6, side: -4.6, up: 4.3, diameter: 4.0, length: 2.0 }],
};
// A small assault hovercraft: the skirt, the enclosed cabin forward, a gun on its roof, one big ducted fan aft (as in
// Battlefield; estimate, 12 x 6 m).
N['assault-hovercraft'] = {
  cls: 'hovercraft', length: 12, beam: 6, freeboard: 1.6, hull: 'boat',
  hullOutline: { top: [[6, 1.0], [5.5, 1.5], [-5.5, 1.5], [-6, 1.0]], bottom: [[6, 0], [-6, 0]], plan: [[6, 2.2], [5.5, 2.9], [4.5, 3.0], [-5, 3.0], [-5.8, 2.6], [-6, 2.0]], round: 3, stations: 12 },
  bodies: [{ top: [[4.5, 1.5], [3.0, 3.0], [-1.5, 3.0], [-2.5, 1.5]], bottom: [[4.5, 1.4], [-2.5, 1.4]], plan: [[4.5, 1.6], [3, 2.1], [-2.5, 2.1]], round: 5, stations: 8 }],
  turrets: [{ x: 0.5, size: 1.2, barrels: 1, length: 1.6, calibre: 0.02, up: 1.4 }],
  ducts: [{ x: -4.6, side: 0, up: 3.0, diameter: 2.8, length: 1.0 }],
};

// ---------------------------------------------------------------- classes that data named by a near relative
// War Thunder ships that pointed at a sister or a look-alike now get their own class.

/** A hydrofoil's struts and foils below the hull: x, side of each strut (mirrored when not 0), the foil's span and depth. */
function foils(rows: [number, number, number][], depth: number): Outline[] {
  return rows.flatMap(([x, side, span]) => [
    blockOf(x + 0.4, x - 0.4, -depth, 0.3, 0.12, 0, 0, side || undefined),
    { top: [[x + 0.8, -depth + 0.12], [x - 0.8, -depth + 0.12]], bottom: [[x + 0.8, -depth - 0.12], [x - 0.8, -depth - 0.12]], plan: [[x + 0.8, span], [x - 0.8, span]], side: side || undefined, round: 8, stations: 2 },
  ]);
}

const R: Record<string, ShipO> = {
  // Fubuki ("special type"): the long forecastle, three twin 12.7 cm gunhouses (one forward, two aft), two funnels
  // the forward one the larger, three triple torpedo mounts (118.4 x 10.4 m; 2,090 t full).
  // Fubuki: forecastle break, the low main deck, gun, tube and funnel places, bridge and masts from the ONI 222-J profile
  // with its height scale (sources.md).
  'fubuki': { cls: 'destroyer', L: 118.4, B: 10.4, fb: 4.8, fc: [14.0, 1.9], sheer: 2.2, guns: '40.7:2/127m^1.0 -32.5:2/127mb^3.5 -42.2:2/127mb^0.8', funnels: [[15.3, 9.75, 5.0], [-1.4, 11.1, 4.3]], blocks: [[30.7, 21.6, 12.5, 3.2, 1], [-27.7, -38.4, 5.3, 2.4]], masts: [[20.1, 20.3], [-29.2, 14.4]], tt: [3, 3], ttAt: [12.5, 15.6] },
  // Yugumo: Kagero's improved sister, three twin 12.7 cm turrets, two funnels, two quadruple torpedo mounts (119.2 x
  // 10.8 m; 2,520 t full).
  // Yugumo: deck line, funnels, masts, gun and torpedo mount places measured on the ONI 222-J profile of the Takanami
  // class (sources.md).
  'yugumo': { cls: 'destroyer', L: 119.2, B: 10.8, fb: 4.9, fc: [18, 1.4], sheer: 1, guns: '40:2/127m -28:2/127mb^1.5 -37:2/127mb', funnels: [[13, 9.5, 3.2], [-2.6, 8.2, 3]], blocks: [[32, 24, 12, 3.4, 2.5], [29.5, 24.5, 14.2, 2.4, 2]], masts: [[20.5, 15]], tt: [2, 4], ttAt: [3, 16] },
  // Nagara: Kuma's successor, seven single 14 cm guns, three funnels, the aircraft hangar in the bridge's base (162.1 x
  // 14.2 m; 5,570 t full).
  // Gun places (three aft), the bridge, the funnels and masts measured on the ONI 41-42 (Aug. 1942) recognition-model broadside
  // of the Natori class, scaled by the overall length (sources.md); the beam guns abreast the bridge as its notes give them.
  'nagara': { cls: 'light-cruiser', L: 162.1, B: 14.2, fb: 7, fc: [-6, 2.4], guns: '60.8:1/140 56.2:1/140^2 -38.5:1/140b -47:1/140^2b -53.2:1/140b 36,6:1/140', funnels: [[20.5, 9.2, 3.5], [8.1, 9.2, 3.5], [-4.5, 9.2, 3.5]], blocks: [[50.4, 44.5, 13.4, 3, 1], [44.5, 33.4, 18, 4, 1]], masts: [[37.1, 27.8], [-42, 23.9]], tt: [2, 4] },
  // Dreadnought (1906): five twin 12-inch turrets, one forward, two on the wings amidships and two aft, two funnels
  // with the tripod foremast aft of the fore funnel, as built (160.6 x 25 m; 21,060 t full).
  // Dreadnought from Jane's Fighting Ships 1914 (profile and plan): the forecastle 8.3 m, A on it, the wing turrets abreast
  // the tripod, the centre-line turret and Y on the upper deck; the tripod foremast ahead of the second funnel.
  'dreadnought': { cls: 'battleship', L: 160.6, B: 25, fb: 8.3, fc: [-47, 3], guns: '41:2/305 14.3,9:2/305^-2.7 -13.2:2/305^-2.7b -41.3:2/305^-2.7b', funnels: [[24, 11.8, 4.2], [-0.4, 11.8, 5.3]], blocks: [[34.8, 25.8, 14.3, 5], [9.6, -3.9, 10.9, 4]], raised: [[34.8, 30.5, 14.3, 17.6, 3]], masts: [[15.7, 40, 't'], [-29.8, 26.2]] },
  // Tashkent: the Italian-built destroyer leader, three twin 130 mm turrets, two funnels, three triple torpedo mounts
  // (139.7 x 13.7 m; 4,175 t full).
  'tashkent': { cls: 'destroyer', L: 139.7, B: 13.7, fb: 6, sheer: 3, guns: '50:2/130m 42:2/130m^2.5 -46:2/130mb', funnels: [[6, 9, 4], [-8, 9, 4]], blocks: [[34, 24, 14, 3.8, 1.5], [31, 26, 16.5, 2.6]], masts: [[24, 20], [-24, 14]], tt: [2, 3] },
  // Abdiel: a fast minelayer, a long forecastle, three funnels, three twin 4-inch mounts, the mine deck aft (127.4 x
  // 12.2 m; 4,000 t full).
  'abdiel': { cls: 'minelayer', L: 127.4, B: 12.2, fb: 6, fc: [-30, 1.8], sheer: 2.5, guns: '44:2/102 36:2/102^2 -42:2/102b', funnels: [[10, 8, 4], [0, 8, 4], [-10, 8, 4]], blocks: [[28, 18, 14, 3.6, 1.5], [25, 20, 16.5, 2.4]], masts: [[17, 20], [-26, 12]] },
  // Egret: a sloop, two twin 4-inch mounts forward and two aft, the bridge, one funnel (89.4 x 11.3 m; 1,600 t full).
  'egret-sloop': { cls: 'sloop', L: 89.4, B: 11.3, fb: 5, fc: [-14, 1.6], sheer: 2, guns: '32:2/102 26:2/102^2 -22:2/102b^2 -30:2/102b', funnels: [[2, 6, 3.2]], blocks: [[20, 12, 11, 3.4, 1]], masts: [[11, 16]] },
  // Admirable: a minesweeper with a 3-inch gun forward, the tall bridge, one funnel and 40 mm guns aft (56.2 x 10.1 m;
  // 945 t full).
  'admirable-am': { cls: 'minesweeper', L: 56.2, B: 10.1, fb: 4, sheer: 1.6, guns: '18:1/76 -14:1/40bs -20:1/40bs', funnels: [[-3, 5, 2.2]], blocks: [[12, 0, 8.6, 3.4, 1], [10, 3, 10.4, 2.4]], masts: [[5, 14]] },
  // Dealey: an early post-war escort, enclosed twin 3-inch mounts fore and aft, one capped funnel (95.9 x 11.2 m;
  // 1,914 t full).
  'dealey-de': { cls: 'frigate', L: 95.9, B: 11.2, fb: 5.2, sheer: 2.5, guns: '31:2/76m -34:2/76mb', funnels: [[-2, 6, 3]], blocks: [[23, 6, 10.5, 4.2, 1], [21, 12, 13, 3]], masts: [[9, 18]], radars: [{ x: 9, up: 15, kind: 'array', size: 4 }] },
  // Asheville: a patrol gunboat, the enclosed 3-inch gun forward, the superstructure with its mast, the 40 mm aft (50.1 x
  // 7.3 m; 245 t full).
  'asheville-pg': { cls: 'gunboat', L: 50.1, B: 7.3, fb: 3.2, sheer: 1.2, transom: 0.85, guns: '16:1/76m -18:1/40b', blocks: [[9, -7, 6.4, 3, 1], [7, 1, 8, 2.2, 1]], masts: [[2, 10]], radars: [{ x: 2, up: 8, kind: 'array', size: 2 }] },
  // Cyclone: a coastal patrol ship, a tall superstructure with its mast, 25 mm guns fore and aft (54.6 x 7.9 m; 331 t full).
  'cyclone-pc': { cls: 'patrol-ship', L: 54.6, B: 7.9, fb: 3.4, sheer: 1.5, transom: 0.85, guns: '17:1/25m -14:1/25mb', blocks: [[11, -8, 7.2, 3.4, 1.5], [9, 1, 9.2, 2.6, 1]], masts: [[3, 12]], radars: [{ x: 3, up: 10, kind: 'array', size: 2 }] },
  // PGM-39 class (Kim Qui, PGM-59): a small steel gunboat, a 40 mm gun forward, the bridge amidships, a twin 20 mm aft
  // (30.8 x 6.4 m; 146 t full).
  'pgm-39': { cls: 'gunboat', L: 30.8, B: 6.4, fb: 2.4, sheer: 1, transom: 0.85, guns: '9:1/40 -9:2/20bs', blocks: [[4, -4, 4.8, 2.4, 0.8], [3, -1, 6, 1.6]], masts: [[0, 7]] },
  // Nasty (PTF): a Norwegian-built fast patrol boat, the low bridge, a 40 mm aft and a 20 mm forward (24.5 x 7.5 m;
  // 85 t full).
  'nasty-ptf': { cls: 'torpedo-boat', L: 24.5, B: 7.5, fb: 1.8, sheer: 0.7, transom: 0.85, guns: '8:1/20s -9:1/40b', blocks: [[3, -2, 3.6, 2.2, 0.8]], masts: [[0, 5]] },
  // Flagstaff (PGH-1): a hydrofoil gunboat, the main foils forward on two struts, the tail foil aft on one, the gun on
  // the foredeck (22.2 x 6.6 m; 67.5 t full; as built with a 40 mm gun).
  'flagstaff-pgh': { cls: 'gunboat', L: 22.2, B: 6.6, fb: 2.2, sheer: 0.8, transom: 0.85, guns: '7:1/40', blocks: [[3, -3, 4.4, 2.4, 1]], masts: [[0, 6]], extra: foils([[2, 2.8, 1.6], [-9.5, 0, 2.2]], 3) },
  // Tucumcari (PGH-2): a hydrofoil gunboat with one bow foil and the main foil aft on two struts, a 40 mm gun forward
  // (22.6 x 5.9 m; 58 t full).
  'tucumcari-pgh': { cls: 'gunboat', L: 22.6, B: 5.9, fb: 2.2, sheer: 0.8, transom: 0.85, guns: '6:1/40 -7:2/13bs', blocks: [[2, -3, 4.2, 2.2, 1]], masts: [[0, 6]], extra: foils([[9, 0, 1.2], [-6, 2.4, 1.6]], 3) },
  // Riga (Project 50): a patrol ship, the forecastle with two 100 mm guns, one funnel, a triple torpedo mount, the third
  // 100 mm aft (91.5 x 10.2 m; 1,510 t full).
  'riga-frigate': { cls: 'frigate', L: 91.5, B: 10.2, fb: 5, fc: [-10, 1.4], sheer: 2, guns: '28:1/100m 21:1/100m^2 -30:1/100mb', funnels: [[0, 7, 3.4]], blocks: [[16, 8, 11, 3.4, 1], [14, 9, 12.6, 2.4]], masts: [[10, 16]], tt: [1, 3] },
  // Petya (Project 159): a patrol ship, twin 76 mm turrets fore and aft, the bridge and mast, the wide low funnel, a
  // quintuple torpedo mount (81.8 x 9.2 m; 1,150 t full).
  'petya': { cls: 'frigate', L: 81.8, B: 9.2, fb: 4.6, sheer: 2, transom: 0.7, guns: '24:2/76m -28:2/76mb', funnels: [[-6, 4, 6, 5, 0.25]], blocks: [[15, 2, 9.6, 3.4, 1.5], [13, 6, 11.5, 2.4]], masts: [[7, 16]], radars: [{ x: 7, up: 14, kind: 'array', size: 3 }], tt: [1, 5] },
  // Parchim (Project 1331): a small anti-submarine ship, the long superstructure, a twin 57 mm aft, a twin 30 mm
  // forward (75.2 x 9.8 m; 960 t full).
  'parchim': { cls: 'corvette', L: 75.2, B: 9.8, fb: 4.4, sheer: 2, transom: 0.75, guns: '22:2/30m -27:2/57mb', blocks: [[14, -16, 8.8, 3.8, 1.5], [12, 2, 11, 2.8, 1]], masts: [[4, 15]], radars: [{ x: 4, up: 13, kind: 'array', size: 3 }] },
  // Leopard (Type 41): a diesel frigate, no funnels but the exhausts in the masts, twin 4.5-inch turrets fore and aft,
  // the long superstructure (103.6 x 12.2 m; 2,300 t full).
  'leopard-type-41': { cls: 'frigate', L: 103.6, B: 12.2, fb: 5.4, sheer: 2.6, transom: 0.7, guns: '33:2/114 -33:2/114b', blocks: [[25, -24, 9.6, 4.8, 1], [22, 12, 12.4, 3.4, 1], [2, -4, 13, 2], [-14, -20, 13, 2]], masts: [[16, 18], [-17, 16]], radars: [{ x: 16, up: 15, kind: 'array', size: 4 }, { x: -17, up: 13, kind: 'array', size: 4 }] },
  // Whitby (Type 12): the high raked bow, a twin 4.5-inch turret forward, the bridge and lattice mast, one funnel, the
  // Limbo mortar well aft (112.8 x 12.5 m; 2,560 t full).
  'whitby-type-12': { cls: 'frigate', L: 112.8, B: 12.5, fb: 5.4, sheer: 3.6, transom: 0.65, guns: '35:2/114', funnels: [[-4, 7, 4.2]], blocks: [[27, 12, 11.5, 4.4, 1.5], [24, 16, 14, 3.2, 1], [-10, -26, 9, 4]], masts: [[9, 20]], radars: [{ x: 9, up: 17, kind: 'array', size: 4 }] },
  // Restigouche: a Canadian escort, a twin 3-inch/70 forward and a twin 3-inch/50 aft, one funnel, the lattice mast
  // (113.1 x 12.8 m; 2,800 t full).
  'restigouche': { cls: 'frigate', L: 113.1, B: 12.8, fb: 5.6, sheer: 3.4, transom: 0.65, guns: '35:2/76m -36:2/76mb', funnels: [[-2, 7, 4]], blocks: [[27, 12, 11.6, 4.4, 1.5], [24, 16, 14, 3.2, 1], [-10, -26, 9, 4]], masts: [[10, 20]], radars: [{ x: 10, up: 17, kind: 'array', size: 4 }] },
  // Le Corse (E 50): a French escort, two twin 57 mm forward and one aft, one funnel, the mast with its radar (99.8 x
  // 10.3 m; 1,702 t full).
  'le-corse-e50': { cls: 'frigate', L: 99.8, B: 10.3, fb: 5.2, sheer: 2.6, transom: 0.7, guns: '33:2/57m 26:2/57m^2 -33:2/57mb', funnels: [[-2, 6, 3.6]], blocks: [[20, 8, 11, 3.6, 1.5], [18, 11, 13.5, 2.6]], masts: [[10, 18]], radars: [{ x: 10, up: 15, kind: 'array', size: 4 }], tt: [1, 3] },
  // Albatros (Italian corvette): two 76 mm guns fore and aft, the bridge and one funnel (76.3 x 9.6 m; 950 t full).
  'albatros-corvette': { cls: 'corvette', L: 76.3, B: 9.6, fb: 4.6, sheer: 2, transom: 0.7, guns: '25:1/76m -26:1/76mb', funnels: [[-2, 5, 2.8]], blocks: [[16, 4, 9.4, 3.4, 1], [14, 8, 11.2, 2.4]], masts: [[7, 15]] },
  // Cassiopea: an offshore patrol ship, the 76 mm gun forward, the superstructure and mast, the hangar and the flight deck
  // aft (79.8 x 11.8 m; 1,475 t full).
  'cassiopea-opv': { cls: 'patrol-ship', L: 79.8, B: 11.8, fb: 5, sheer: 2.2, transom: 0.8, guns: '27:1/76m', blocks: [[19, -14, 10, 5, 1.5], [16, 6, 12.6, 3.8, 1.5]], masts: [[6, 18]], radars: [{ x: 6, up: 15, kind: 'array', size: 3 }], helideck: true },
  // Peacock: a Hong Kong patrol ship (later the Irish Orla), the 76 mm gun forward, a long superstructure with its mast
  // (62.6 x 10 m; 712 t full).
  'peacock-pc': { cls: 'corvette', L: 62.6, B: 10, fb: 4.2, sheer: 1.8, transom: 0.8, guns: '21:1/76m', blocks: [[13, -12, 8.4, 4.2, 1.5], [11, 3, 10.4, 3, 1.5]], masts: [[4, 13]], radars: [{ x: 4, up: 11, kind: 'array', size: 2.5 }] },
  // Jaguar (Type 140): a German torpedo boat, 40 mm guns fore and aft, the low bridge, four torpedo tubes along the
  // sides (42.6 x 7.1 m; 210 t full).
  'jaguar-type-140': { cls: 'torpedo-boat', L: 42.6, B: 7.1, fb: 2.4, sheer: 1, transom: 0.85, guns: '13:1/40 -16:1/40b', blocks: [[6, -1, 5, 2.6, 0.8]], masts: [[2, 8]], launchers: [{ x: -6, length: 7, width: 3, kind: 'tubes', count: 1, elevation: 0 }] },
  // Brave: a gas-turbine fast patrol boat, 40 mm guns fore and aft, the low bridge, torpedo tubes on the sides (29.9 x
  // 7.8 m; 114 t full).
  'brave-fpb': { cls: 'torpedo-boat', L: 29.9, B: 7.8, fb: 1.9, sheer: 0.7, transom: 0.9, guns: '9:1/40 -10:1/40b', blocks: [[3, -2.5, 4, 2.6, 0.8]], masts: [[0, 6]], launchers: [{ x: -4, length: 6, width: 2.6, kind: 'tubes', count: 1, elevation: 0 }] },
  // Trident: a French patrol boat, a 40 mm gun forward, the bridge, SS-12 missile rails aft (40.7 x 5.9 m; 145 t full).
  'trident-pc': { cls: 'patrol-boat', L: 40.7, B: 5.9, fb: 2.4, sheer: 1, transom: 0.85, guns: '12:1/40', blocks: [[5, -3, 5.4, 2.4, 1]], masts: [[1, 8]], launchers: [{ x: -11, length: 3, width: 2, kind: 'tubes', count: 1, elevation: 0.2, up: -0.5 }] },
};
for (const [name, o] of Object.entries(R)) N[name] = ship(withAft(name, o));

// ---------------------------------------------------------------- more classes that data named by a near relative
// Each War Thunder ship that pointed at a look-alike of another class now gets its own figure: the escorts, the small
// combatants and the boats by their own layout (main dimensions published, the rest estimates).

const R2: Record<string, ShipO> = {
  // Ayanami (DD-103): the first post-war Japanese destroyers, a long forecastle, three twin 3-inch/50 mounts (one
  // forward, two aft), two funnels, the lattice foremast, a quadruple torpedo mount (109 x 10.7 m; 2,500 t full).
  'ayanami-dd': { cls: 'destroyer', L: 109, B: 10.7, fb: 5.6, fc: [-12, 1.6], sheer: 2.5, transom: 0.7, guns: '38:2/76m -24:2/76mb^2 -42:2/76mb', funnels: [[6, 6, 3.4], [-6, 6, 3.2]], blocks: [[28, 16, 11.5, 3.8, 1.5], [26, 19, 13.6, 2.8, 1]], masts: [[15, 19, 'l'], [-14, 10]], radars: [{ x: 15, up: 16, kind: 'array', size: 3.4 }], tt: [1, 4], ttAt: [-10, 8] },
  // Isuzu (DE-211): a flush-decked escort, twin 3-inch/50 mounts fore and aft, the single broad funnel, the lattice mast,
  // a quadruple torpedo mount and the Bofors ASW rocket launcher before the bridge (94 x 10.4 m; 1,790 t full).
  'isuzu-de': { cls: 'frigate', L: 94, B: 10.4, fb: 5.4, sheer: 2.6, transom: 0.7, guns: '33:2/76m -34:2/76mb', funnels: [[-3, 6, 4.2, 3.4]], blocks: [[22, 8, 10.6, 3.8, 1.5], [20, 13, 12.8, 2.8, 1], [-12, -24, 8.4, 3]], masts: [[11, 18, 'l']], radars: [{ x: 11, up: 15, kind: 'array', size: 3 }], tt: [1, 4], ttAt: [-9, 8] },
  // Chikugo (DE-215): a twin 3-inch/50 forward, the big ASROC box amidships, the twin 40 mm aft, the combined mast and
  // stack ("mack") over the engine room (93 x 10.8 m; 1,800 t full).
  'chikugo-de': { cls: 'frigate', L: 93, B: 10.8, fb: 5.6, sheer: 2.6, transom: 0.75, guns: '31:2/76m -38:2/40mb', blocks: [[24, 2, 10.4, 4.2, 1.5], [21, 13, 12.8, 3, 1], [-2, -10, 12.8, 2.4], [-20, -32, 8.6, 3.6]], masts: [[-6, 21, 'l']], launchers: [{ x: -14, length: 5, width: 3.2, kind: 'box', up: 0.8 }], radars: [{ x: -6, up: 18, kind: 'array', size: 3 }, { x: 17, up: 7.4, kind: 'dome', size: 1.8 }] },
  // Ikazuchi (DE-202): a small diesel escort, single 3-inch/50 guns fore and aft, twin 40 mm guns on the bridge front,
  // one low funnel, the tripod foremast (88 x 8.7 m; 1,180 t full).
  'ikazuchi-de': { cls: 'frigate', L: 88, B: 8.7, fb: 4.8, sheer: 2.2, transom: 0.7, guns: '30:1/76 -32:1/76b 21:2/40^2.6', funnels: [[-1, 4.4, 3.2, 2.4]], blocks: [[20, 9, 9.6, 3.2, 1], [18, 13, 11.6, 2.4]], masts: [[13, 15, 't'], [-20, 8]] },
  // Akebono (DE-201): a steam turbine escort, the same guns but a taller funnel, the bridge further aft (91.8 x 8.7 m;
  // 1,450 t full).
  'akebono-de': { cls: 'frigate', L: 91.8, B: 8.7, fb: 4.8, sheer: 2.4, transom: 0.7, guns: '31:1/76 -34:1/76b 18:2/40^2.6 -24:2/40b^1.8', funnels: [[-2, 6.2, 3.6, 2.8, 0.08]], blocks: [[17, 7, 9.6, 3.2, 1], [15, 10, 11.8, 2.4]], masts: [[10, 16, 't']] },
  // Tsugaru: a fast minelayer, a twin 12.7 cm high-angle mount fore and aft, the big bridge, one raked funnel, the
  // mine deck and its rails aft (124.5 x 15.6 m; 4,400 t full).
  'tsugaru': { cls: 'minelayer', L: 124.5, B: 15.6, fb: 6.5, fc: [8, 1.8], sheer: 2.5, transom: 0.8, guns: '44:2/127 -42:2/127b', funnels: [[-2, 9, 5.4, 4.2, 0.14]], blocks: [[30, 16, 13.5, 5, 1.5], [27, 20, 16.5, 3.4, 1], [-12, -28, 9.6, 5.5]], masts: [[22, 22, 't'], [-32, 16]], sl: [[-8, 12.5]] },
  // Kanonenboot K2 (ex-Dutch K 2): a gunboat with three single 12 cm guns (two forward, one aft), one funnel, the
  // tripod mast (77.8 x 10.2 m; 1,800 t full).
  'kanonenboot-k': { cls: 'sloop', L: 77.8, B: 10.2, fb: 4.8, fc: [-6, 1.4], sheer: 2.2, transom: 0.7, guns: '28:1/120 21:1/120^2 -28:1/120b', funnels: [[0, 6, 3.2]], blocks: [[16, 7, 10.2, 3.6, 1], [14, 9, 12.2, 2.6]], masts: [[10, 16, 't'], [-18, 10]] },
  // Lorelei (K4, ex-Belgian Artevelde): a large escort with a clipper bow, a long forecastle, the tall bridge, one
  // funnel, 10.5 cm guns fore and aft (98.5 x 10.4 m; 2,400 t full).
  'lorelei-k4': { cls: 'sloop', L: 98.5, B: 10.4, fb: 5.2, fc: [-18, 1.6], sheer: 2.6, transom: 0.7, guns: '36:1/105 29:1/105^2 -34:1/105b -24:1/37s^2', funnels: [[2, 7, 3.8, 3]], blocks: [[22, 10, 11.6, 3.8, 1.5], [19, 13, 14, 2.8]], masts: [[12, 18, 't'], [-20, 12]] },
  // Drache (ex-Yugoslav seaplane tender Zmaj): the high forecastle and bridge, one funnel, the long deck aft with its
  // cranes, 8.8 cm guns fore and aft (83 x 13 m; 2,400 t full).
  'drache': { cls: 'minelayer', L: 83, B: 13, fb: 5.6, fc: [10, 1.6], sheer: 2.4, transom: 0.75, guns: '32:1/88 -36:1/88b -22:1/37s^2.5', funnels: [[2, 8, 3.6, 3]], blocks: [[18, 6, 11.5, 4.5, 1], [15, 9, 13.6, 3]], masts: [[12, 16], [-12, 14]], extra: [blockOf(-4, -16, 4.2, 6.8, 4.6)] },
  // Type 1935 minesweeper (M 17): a coal-and-oil escort, two 10.5 cm guns fore and aft, the bridge, one funnel (68.1 x
  // 8.7 m; 874 t full).
  // M 1935 (M-1 class): deck line, bridge, funnel, masts, deckhouses and gun places measured on the ONI 204 side
  // profile with its height scale (sources.md); beam published.
  'm1935-minesweeper': {
    cls: 'minesweeper', L: 68.1, B: 8.7, fb: 3.7,
    hull: [[34.05, 4.8, 0.1], [30, 4.6, 1.9], [24, 4.4, 3.3], [16, 4.1, 4.2], [8, 3.8, 4.35], [-10, 3.4, 4.35], [-24, 3.3, 4.0], [-30, 3.35, 3.5], [-34.05, 3.45, 2.8]],
    guns: '23.5:1/105 -19.5:1/105b^0.6 -15.5:1/37s^1.2',
    funnels: [[6.3, 6.45, 3.6]],
    blocks: [[19.4, 11, 8.1, 3.2, 1], [18.5, 11.5, 9.7, 2.4], [11, -8, 5.1, 2.5], [-8.1, -16.9, 4.8, 2.2]],
    masts: [[11.8, 20.5], [-9.6, 10.0]],
  },
  // Type 1943 minesweeper (M 802): the simplified flush-decker, one 10.5 cm forward, the bridge, the short funnel, light
  // flak aft (62.3 x 8.9 m; 821 t full).
  'm1943-minesweeper': { cls: 'minesweeper', L: 62.3, B: 8.9, fb: 4, sheer: 1.8, transom: 0.75, guns: '22:1/105 -20:1/37s^1.4 -8:4/20s^2', funnels: [[-1, 4, 2.6]], blocks: [[14, 4, 8.8, 3.2, 1], [12, 7, 10.2, 2.2]], masts: [[7, 13]] },
  // Kondor II (Bernau): an East German minesweeper, the flush hull with its long superstructure, three twin 25 mm
  // mounts, the short stack (56.5 x 7.7 m; 480 t full).
  'kondor-ii': { cls: 'minesweeper', L: 56.5, B: 7.7, fb: 3.6, sheer: 1.6, transom: 0.8, guns: '19:2/25m 9,2.6:2/25m^3.4 -22:2/25mb', funnels: [[-4, 3.2, 2.4, 1.8]], blocks: [[13, -8, 7.2, 3.2, 1.5], [10, 1, 9, 2.4, 1]], masts: [[3, 13, 'l']], radars: [{ x: 3, up: 10, kind: 'array', size: 2 }] },
  // Schuetze (Type 340): a West German fast minesweeper, wooden, the 40 mm gun forward, the bridge and mast amidships,
  // the sweep deck aft (47.2 x 7.2 m; 280 t full).
  'schutze-340': { cls: 'minesweeper', L: 47.2, B: 7.2, fb: 3, sheer: 1.4, transom: 0.85, guns: '15:1/40m', funnels: [[-6, 2.6, 2, 1.6]], blocks: [[8, -4, 6.4, 3, 1], [6, 0, 7.8, 2.2, 1]], masts: [[2, 10]], radars: [{ x: 2, up: 8, kind: 'array', size: 1.6 }] },
  // Artilleriefaehrprahm (AF): the MFP landing barge armed as a gunboat, two 8.8 cm guns behind shields, the armoured
  // bridge aft, light flak (47 x 6.5 m; 280 t).
  'artilleriefahrprahm': { cls: 'gunboat', L: 47, B: 6.5, fb: 2.2, hull: [[23.5, 2.8, 1.8], [22, 2.8, 2.9], [18, 2.5, 3.25], [-20, 2.3, 3.25], [-23.5, 2.5, 2.9]], guns: '12:1/88^0.3 -4:1/88^0.3 -21:4/20bs^3.4 4:1/37s^1.8', blocks: [[-14, -22, 5.2, 2.8, 0.5], [-16, -21, 6.6, 1.8]], masts: [[-18, 8]] },
  // Siebel ferry (SF 40): two bridging pontoons side by side under a gun platform, the deckhouse to one side, heavy or
  // light flak on the deck (24 x 14.7 m; 130 t).
  'siebel-ferry': { cls: 'gunboat', L: 24, B: 14.7, fb: 2.3, hull: [[12, 0.4, 0.6], [11.5, 0.4, 1.0], [-11.5, 0.4, 1.0], [-12, 0.4, 0.6]], guns: '5,4:1/88^0.4 -5,4:1/88b^0.4 0:1/88^0.4', extra: [{ top: [[12, 1.6], [10.5, 1.9], [-11, 1.9], [-12, 1.6]], bottom: [[12, 0.9], [10.5, 0], [-11, 0], [-12, 0.6]], plan: [[12, 1.0], [10.5, 1.6], [-11, 1.6], [-12, 1.2]], side: 5.8, round: 4, stations: 6 }, blockOf(11, -11, 1.9, 2.3, 7.3)], oneSide: [[-6, -11, 5.2, 1.6, 5.5, 0.4]] },
  // Krischan der Grosse (Flusi 1): a river barge armed as a flak boat, the 8.8 cm gun on the bow, two quadruple 20 mm
  // mounts, the wheelhouse aft (34 x 6.6 m, estimate).
  'flusi': { cls: 'gunboat', L: 34, B: 6.6, fb: 2.0, hull: [[17, 2.4, 1.6], [16, 2.3, 2.8], [12, 2.1, 3.3], [-15, 2.0, 3.3], [-17, 2.2, 2.6]], guns: '11:1/88^0.4 2:4/20s^1.2 -7:4/20bs^1.2', blocks: [[-11, -16, 4.6, 2.2, 0.4]], masts: [[-13, 7]] },
  // VS 8: a hydrofoil transport, the long low hull on its two foils, the bridge forward of the middle, 15 mm turrets
  // (31.9 x 6 m; 98 t full).
  'vs-8': { cls: 'hydrofoil', L: 31.9, B: 6, fb: 1.9, sheer: 0.8, transom: 0.85, guns: '13:1/15s^0.4 6,1.6:1/15s^1.9 -12:1/15bs^0.4', blocks: [[8, 1, 3.8, 2.4, 0.8], [6, 2, 4.6, 1.6]], masts: [[3, 6]], extra: foils([[8, 2.4, 2.2], [-11, 2.4, 2.4]], 2.4) },
  // VS 10: a hydrofoil torpedo boat, the turtle-backed hull, the small bridge, two torpedoes aft, the foils (25.6 x
  // 5.4 m; 46 t).
  'vs-10': { cls: 'hydrofoil', L: 25.6, B: 5.4, fb: 1.7, sheer: 0.7, transom: 0.85, hullRound: 4, guns: '10:1/15s^0.3 7,1.4:1/15s^0.3 1:1/15s^1.4 -9,1.4:1/15bs^0.3', blocks: [[3, -1, 3.0, 1.6, 0.6]], launchers: [{ x: -6, length: 5.5, width: 1.2, kind: 'tubes', count: 1, elevation: 0 }], extra: foils([[6, 2, 1.8], [-8, 0, 2]], 2) },
  // Pr.131.400 Libelle (V 990): an East German small torpedo boat, the low aluminium hull, the twin 23 mm aft, the
  // torpedo troughs at the stern (18.7 x 4.4 m; 28 t).
  'libelle': { cls: 'torpedo-boat', L: 18.7, B: 4.4, fb: 1.2, sheer: 0.5, transom: 0.9, guns: '-3:2/23m', blocks: [[4, 0, 2.6, 1.5, 0.6]], extra: [blockOf(-4, -9.4, 0.9, 1.4, 0.35, 0, 0, 1.2)] },
  // Komsomolets (Pr.123): an aluminium torpedo boat, two 450 mm tubes on deck either side, two twin 14.5 mm turrets,
  // the low wheelhouse (18.7 x 3.4 m; 21 t).
  'komsomolets': { cls: 'torpedo-boat', L: 18.7, B: 3.4, fb: 1.2, sheer: 0.5, transom: 0.9, guns: '4:2/15m^0.2 -6:2/15mb^0.2', blocks: [[2, -1.5, 2.4, 1.3, 0.6]], launchers: [{ x: -1, length: 5, width: 1, kind: 'tubes', count: 1, elevation: 0.05 }] },
  // Komsomolets on hydrofoils (Pr.123K, A-10bis): the same boat lifted on bow foils (as above).
  'komsomolets-foil': { cls: 'torpedo-boat', L: 18.7, B: 3.4, fb: 1.2, sheer: 0.5, transom: 0.9, guns: '4:2/15m^0.2 -6:2/15mb^0.2', blocks: [[2, -1.5, 2.4, 1.3, 0.6]], launchers: [{ x: -1, length: 5, width: 1, kind: 'tubes', count: 1, elevation: 0.05 }], extra: foils([[6, 1.4, 1.6]], 1.4) },
  // D-3: a wooden torpedo boat, the two torpedoes in drop collars along the sides, the small wheelhouse, machine guns
  // (21.6 x 3.9 m; 32 t).
  'd-3': { cls: 'torpedo-boat', L: 21.6, B: 3.9, fb: 1.4, sheer: 0.6, transom: 0.85, guns: '-4:1/13bs^0.3 4:1/13s^0.3', blocks: [[3, -1, 2.6, 1.3, 0.4]], masts: [[1, 4.5]], extra: [blockOf(1, -7, 1.6, 2.0, 0.28, 0, 0, 2.1)] },
  // MO-4: a wooden sub-chaser ("small hunter"), two 45 mm guns fore and aft, the wheelhouse, the mast (26.9 x 3.9 m;
  // 56 t).
  'mo-4': { cls: 'patrol-boat', L: 26.9, B: 3.9, fb: 1.6, sheer: 0.7, transom: 0.85, guns: '8:1/45 -9:1/45b', blocks: [[3, -2, 3.2, 1.4, 0.4]], masts: [[1, 6]] },
  // Type 5 escort boat (Ko, steel): a small escort for landing barges, the 75 mm Type 88 AA gun on the foredeck, the low
  // wheelhouse amidships, a 20 mm on its roof and one on the afterdeck, depth charges at the stern (60 t; length, beam and
  // the layout are estimates).
  'type-5-escort-boat': { cls: 'patrol-boat', L: 24, B: 4.5, fb: 1.5, sheer: 0.6, transom: 0.85, guns: '6.5:1/75 0:1/20^1.6 -7.5:1/20b', blocks: [[3, -2.5, 3.1, 1.5, 0.4]], masts: [[1, 4.5]], extra: [blockOf(-10.2, -11.6, 1.5, 2.0, 0.3, 0, 0, 1.4)] },
  // OD-200: the post-war wooden sub-chaser, a 45 mm forward, the wheelhouse, twin heavy machine guns aft (24 x 4.1 m;
  // 49 t).
  'od-200': { cls: 'patrol-boat', L: 24, B: 4.1, fb: 1.6, sheer: 0.7, transom: 0.85, guns: '7:1/45 -7:2/13bs^0.4', blocks: [[2.5, -2.5, 3.4, 1.5, 0.5], [1, -1.5, 4.0, 1.1]], masts: [[0, 6]] },
  // Pr.122 (BO type): a large sub-chaser, the 85 mm gun forward, the bridge and funnel, 37 mm guns aft (49.5 x 6.3 m;
  // 300 t).
  'pr-122': { cls: 'patrol-boat', L: 49.5, B: 6.3, fb: 2.8, sheer: 1.2, transom: 0.8, guns: '16:1/85 -12:1/37s^1 -19:1/37bs', funnels: [[-3, 3.2, 2, 1.6]], blocks: [[9, 1, 5.8, 2.4, 0.8], [7, 3, 7, 1.6]], masts: [[4, 10]] },
  // Pr.253L (MT-1): a small wooden minesweeper, the wheelhouse forward, the sweep deck aft, twin heavy machine guns
  // (28 x 5.4 m, estimate).
  'pr-253l': { cls: 'minesweeper', L: 28, B: 5.4, fb: 1.9, sheer: 0.9, transom: 0.85, guns: '7:2/13s^0.3 -1:2/13s^2.2', funnels: [[-3, 2.2, 1.2]], blocks: [[4, -2, 3.8, 1.8, 0.4]], masts: [[1, 7]] },
  // Fugas (Strela, Project 3): a minesweeper, the 100 mm guns fore and aft, the bridge, one funnel (62 x 7.6 m;
  // 490 t full).
  'fugas': { cls: 'minesweeper', L: 62, B: 7.6, fb: 3.8, fc: [6, 1.2], sheer: 1.8, transom: 0.75, guns: '22:1/100 -22:1/100b^1.4 -8,2:1/45s', funnels: [[-1, 5, 2.4]], blocks: [[13, 5, 8.6, 2.6, 1], [11, 7, 10.2, 1.8]], masts: [[8, 13]] },
  // Uragan (Groza): a guard ship, two single 102 mm guns fore and aft, two funnels with the torpedo mount between them
  // (71.5 x 7.4 m; 580 t full).
  'uragan': { cls: 'sloop', L: 71.5, B: 7.4, fb: 4.2, fc: [10, 1.3], sheer: 2, transom: 0.7, guns: '26:1/102 -27:1/102b^1.4', funnels: [[4, 5.5, 2.4], [-8, 5.5, 2.4]], blocks: [[17, 9, 9.2, 2.6, 1], [15, 11, 10.8, 1.8]], masts: [[12, 14, 't'], [-20, 9]], tt: [1, 3], ttAt: [-2, 8] },
  // Shmel (Pr.1204): a river gunboat, the PT-76 turret forward, the rocket launcher amidships, the twin 25 mm aft
  // (27.7 x 4.3 m; 77 t).
  'shmel': { cls: 'gunboat', L: 27.7, B: 4.3, fb: 1.4, sheer: 0.6, transom: 0.85, guns: '8:1/76^0.4 -9:2/25mb^0.6', blocks: [[3, -3, 3.0, 1.6, 0.4]], masts: [[0, 5]], launchers: [{ x: -4.5, length: 2.4, width: 1.4, kind: 'tubes', count: 1, elevation: 0.3, up: 0 }] },
  // Pr.191: a post-war armoured river boat, the T-34-85 turret forward, the armoured wheelhouse, a 25 mm aft (30 x 4.6 m,
  // estimate).
  // Project 191M (BK-167 class): 26.0 x 4.43 m (navypedia); the layout scaled to it.
  'pr-191': { cls: 'gunboat', L: 26.0, B: 4.43, fb: 1.4, sheer: 0.6, transom: 0.85, guns: '6.5:1/85^0.5 -7:2/25mb^0.4', blocks: [[1.7, -2.2, 3.2, 1.3, 0.4]], masts: [[0, 5]] },
  // MBK (Pr.161): a large armoured gunboat, two T-34-85 turrets fore and aft, the armoured conning tower, light AA
  // guns (49.8 x 6.2 m, estimate).
  // Project 161 (MBK, BK-501 class): 36.2 x 5.5 m (navypedia), side 1.5 m high; the layout scaled to it.
  'mbk-161': { cls: 'gunboat', L: 36.2, B: 5.5, fb: 1.5, sheer: 0.6, transom: 0.85, guns: '11:1/85^0.6 -11:1/85b^0.6 3.6:1/37s^1.6 -4.4:1/37bs^1.6', blocks: [[2.2, -2.5, 4.1, 1.6, 0.5], [1.1, -1.1, 5.3, 1.0]], masts: [[0, 8]] },
  // Pr.201 (SO-1): a small sub-chaser, a flush steel hull, the bridge and low funnel, twin 25 mm mounts fore and aft,
  // the RBU launchers (42 x 6.1 m; 215 t).
  'so-1': { cls: 'patrol-boat', L: 42, B: 6.1, fb: 2.6, sheer: 1.2, transom: 0.8, guns: '13:2/25m -14:2/25mb', funnels: [[-3, 2.6, 2.4, 1.8]], blocks: [[7, 0, 5.4, 2.4, 0.8], [5, 1, 6.6, 1.8]], masts: [[3, 10]], radars: [{ x: 3, up: 8.5, kind: 'array', size: 1.6 }] },
  // Poti (Pr.204): a gas turbine sub-chaser, the long superstructure, the wide low exhaust, a twin 57 mm aft, the RBUs
  // forward (59.4 x 8 m; 580 t full).
  'poti': { cls: 'corvette', L: 59.4, B: 8, fb: 3.6, sheer: 1.6, transom: 0.8, guns: '-22:2/57mb', funnels: [[-8, 2.4, 4.2, 4.8, 0.2]], blocks: [[14, -14, 7, 3.2, 1.5], [12, 3, 9, 2.4, 1]], masts: [[5, 14, 'l']], radars: [{ x: 5, up: 12, kind: 'array', size: 2.4 }], launchers: [{ x: 19, length: 2.4, width: 3.6, kind: 'box', height: 1.2 }] },
  // Mirka (Pr.35): a gas turbine patrol ship, no funnel but the air intakes over the engine room and the exhausts in the
  // stern, twin 76 mm turrets fore and aft, the RBUs, a quintuple torpedo mount (82.4 x 9.1 m; 1,150 t full).
  'mirka': { cls: 'frigate', L: 82.4, B: 9.1, fb: 4.6, sheer: 2, transom: 0.8, guns: '25:2/76m -31:2/76mb', blocks: [[17, -14, 8.6, 3.6, 1.5], [14, 4, 10.6, 2.6, 1], [-2, -8, 9.8, 3.6]], masts: [[6, 16, 'l']], radars: [{ x: 6, up: 13, kind: 'array', size: 3 }], launchers: [{ x: 20, length: 2.4, width: 3.6, kind: 'box', height: 1.2 }], tt: [1, 5], ttAt: [-19, 8] },
  // Pauk (Pr.12412): a small anti-submarine ship, the 76 mm gun forward, the long superstructure with the lattice mast
  // and its radome, the AK-630 aft, the big dipping-sonar housing on the transom (57.6 x 10.2 m; 495 t full).
  'pauk': { cls: 'corvette', L: 57.6, B: 10.2, fb: 3.8, sheer: 1.6, transom: 0.85, guns: '19:1/76m -12:1/30m^3.2b', blocks: [[11, -13, 7.6, 4.2, 1.5], [9, -2, 9.6, 3, 1]], masts: [[2, 15, 'l']], radars: [{ x: 2, up: 12, kind: 'array', size: 2.4 }, { x: 6, up: 6.6, kind: 'dome', size: 2 }], launchers: [{ x: -18, length: 4, width: 1, kind: 'tubes', count: 1, elevation: 0 }], extra: [blockOf(-26.5, -29, 1.5, 6.2, 2.4)] },
  // Mukha (Pr.11451): a hydrofoil anti-submarine ship, the 76 mm gun forward, the high superstructure, the AK-630 aft,
  // the foils fore and aft (50 x 10 m; 465 t full).
  'mukha': { cls: 'hydrofoil', L: 50, B: 10, fb: 3.8, sheer: 1.4, transom: 0.85, guns: '16:1/76m -14:1/30m^3b', blocks: [[10, -16, 7.8, 4.2, 1.5], [8, -2, 10, 3, 1.5]], masts: [[1, 14, 'l']], radars: [{ x: 1, up: 11, kind: 'array', size: 2.4 }], extra: foils([[12, 3.2, 3.6], [-17, 3.6, 3.6]], 3.4) },
  // Petya's successor Pauk aside, the Krivak I (Bditelny): the URPK-4 quad box on the bow, the Osa-M bins, the bridge,
  // the wide low funnel, two twin 76 mm turrets aft (123 x 14.2 m; 3,575 t full).
  'krivak-i': {
    cls: 'frigate', L: 123, B: 14.2, fb: 6, sheer: 3, transom: 0.7,
    guns: '-42:2/76m^2.2b -52:2/76mb',
    blocks: [[30, 10, 13, 5, 1.5], [26, 16, 15.5, 3.5, 1], [8, -24, 10, 5], [-30, -46, 8.2, 3]],
    funnels: [[-4, 5, 7, 5.6]],
    masts: [[16, 20, 'l']],
    launchers: [{ x: 46, length: 7.6, width: 4.6, kind: 'box', height: 3.0 }, { x: 37, length: 3, width: 3, kind: 'box', height: 1.8 }, { x: -34, length: 3, width: 3, kind: 'box', height: 1.8 }],
    radars: [{ x: 16, up: 18, kind: 'array', size: 5 }, { x: 20, up: 10, kind: 'dome', size: 2.6 }],
  },
  // Isles class trawler (HMCS Liscomb): a naval trawler, the high bow, a 12-pounder on the forecastle, the bridge, the
  // tall single funnel, the mast forward (50 x 8.4 m; 770 t full).
  'isles-trawler': { cls: 'minesweeper', L: 50, B: 8.4, fb: 3.4, fc: [12, 1.2], sheer: 2.2, transom: 0.7, guns: '20:1/76^0.5 -18:1/20bs^1.2 4,3:1/20s^2.6', funnels: [[-2, 6.6, 2, 1.8]], blocks: [[8, 1, 7.6, 2.8, 0.5], [6, 2, 9.2, 2]], masts: [[12, 13]] },
  // Tacoma (PF, USS Hoquiam): a patrol frigate on merchant lines, the 3-inch guns fore and aft, the bridge, one funnel,
  // the pole mast (92.6 x 11.4 m; 2,415 t full).
  'tacoma-pf': { cls: 'frigate', L: 92.6, B: 11.4, fb: 5, fc: [10, 1.4], sheer: 2.4, transom: 0.7, guns: '34:1/76 -36:1/76b^1.6 -22:2/40bs^1.6 22:2/40s^2.6', funnels: [[-2, 6, 3, 2.4]], blocks: [[18, 6, 10.6, 3.6, 1], [16, 9, 12.6, 2.6]], masts: [[10, 18]] },
  // SC-497 (110 ft sub-chaser): a wooden boat, the 40 mm forward, the small bridge and mast, 20 mm guns aft (33.8 x 5.2 m;
  // 148 t full).
  'sc-497': { cls: 'patrol-boat', L: 33.8, B: 5.2, fb: 2.2, sheer: 1, transom: 0.8, guns: '11:1/40 -6:1/20bs^0.4 -10:1/20bs^0.4', funnels: [[-2, 1.8, 1, 0.8]], blocks: [[5, 0, 4.4, 1.9, 0.6], [3.5, 1, 5.4, 1.3]], masts: [[2, 9]] },
  // PGM-9 class: a PC-461 hull re-armed as a motor gunboat, the 3-inch forward, a row of 40 mm guns, no depth charges
  // (52.9 x 7 m; 450 t full).
  'pgm-9': { cls: 'gunboat', L: 52.9, B: 7, fb: 3.2, sheer: 1, guns: '18:1/76 12:1/40^1.4 -10:2/40b^1 -18:1/40b -4,2.4:1/20s^1', funnels: [[-2, 3.5, 1.8]], blocks: [[10, 2, 6.5, 2.2, 0.8]], masts: [[6, 10]] },
  // PT-810 to 812: the post-war motor torpedo boats, a long low hull, the enclosed deckhouse, 40 mm guns fore and aft
  // (27.4 x 7.3 m; 94 t, estimate for the class).
  'pt-810': { cls: 'torpedo-boat', L: 27.4, B: 7.3, fb: 1.9, sheer: 0.8, transom: 0.9, guns: '9:1/40m -9:1/40mb 1,2.4:2/20s^1.4', blocks: [[4, -4, 3.8, 2.6, 1], [2, -2, 4.8, 1.8, 0.6]], masts: [[0, 6]], radars: [{ x: 0, up: 4.4, kind: 'dome', size: 1 }] },
  // PT-11 class (11-go, PT-811 to PT-815, 1971-75): a broad planing hull, single 40/60 guns fore and aft, the
  // bridge and deckhouse amidships with the radar mast, four single 533 mm tubes on the side decks aft (35.0 x
  // 9.2 m; 100 t standard; Navypedia's published data; heights and places estimates).
  'pt-11': { cls: 'torpedo-boat', L: 35.0, B: 9.2, fb: 2.0, sheer: 0.9, transom: 0.9, guns: '11:1/40 -13:1/40b', blocks: [[6, -6, 3.6, 3.0, 0.8], [5, 1, 4.9, 2.0, 0.6]], masts: [[1.5, 6]], launchers: [{ x: -5.5, length: 7.2, width: 0.6, kind: 'tubes', count: 1, elevation: 0, side: 3.6 }, { x: -10, length: 7.2, width: 0.6, kind: 'tubes', count: 1, elevation: 0, side: 2.9 }] },
  // VLT 1 and 2: two wartime German air-sea rescue boat hulls finished in France as torpedo boats, single 40 mm guns
  // fore and aft, two 20 mm beside the bridge, two 550 mm tubes on the side decks (30.4 x 5.85 m; 94 t full;
  // Navypedia's published data; places estimates).
  'vlt-boat': { cls: 'torpedo-boat', L: 30.4, B: 5.85, fb: 1.7, sheer: 0.7, transom: 0.85, guns: '10:1/40 -12:1/40b -1,1.8:1/20s^0.6', blocks: [[4, -3, 3.5, 1.6, 0.5]], masts: [[0, 4.5]], launchers: [{ x: -6, length: 7.2, width: 0.6, kind: 'tubes', count: 1, elevation: 0, side: 2.2 }] },
  // LCS(L)(3): a landing craft hull built as a support gunboat, the twin 40 mm on the bow and on the deck before the round
  // conning tower, the twin 40 mm aft, the rocket rails (48.3 x 7.2 m; 387 t loaded).
  'lcs-l3': { cls: 'gunboat', L: 48.3, B: 7.2, fb: 2.4, sheer: 0.8, transom: 0.8, guns: '20:1/76^0.5 9:2/40^2.4 -18:2/40b^0.5 -4,2.6:1/20s^2', blocks: [[6, -10, 4.8, 2.8, 0.5]], extra: [{ top: [[2, 7.6], [-3, 7.6]], bottom: [[2, 4.6], [-3, 4.6]], plan: [[2, 0.2], [1.3, 1.8], [-0.5, 2.5], [-2.3, 1.8], [-3, 0.2]], round: 10, stations: 6 }], masts: [[-1, 10]] },
  // LCS(L)(2) (Fairmile H): a landing craft for close support, the 2-pounder in a tank turret forward, the bridge, the
  // 20 mm guns aft (31.5 x 6.6 m; 116 t).
  'lcs-l2': { cls: 'gunboat', L: 31.5, B: 6.6, fb: 2, sheer: 0.6, transom: 0.85, guns: '9:1/40m^0.6 -8,1.6:1/20bs^1', blocks: [[3, -3, 4.4, 2.2, 0.6]], masts: [[0, 7]] },
  // LCG(M): a landing craft gun (medium), a low armoured hull with two 25-pounder or 17-pounder turrets on the
  // centre line and the bridge between them (47.2 x 6.8 m; 380 t loaded).
  'lcg-m': { cls: 'gunboat', L: 47.2, B: 6.8, fb: 1.6, sheer: 0.6, transom: 0.85, guns: '9:1/88m^1.2 -12:1/88mb^1.2 -2,2:1/20s^2.6', blocks: [[3, -7, 4.6, 2.4, 0.5], [1, -4, 6, 1.4]], masts: [[-2, 8]] },
  // LCM(6) "Zippo": an armoured LCM, the well covered over, two flamethrower turrets and a 20 mm turret on the cover,
  // the armoured coxswain's house aft (17.1 x 4.3 m; 60 t).
  'lcm-zippo': { cls: 'landing-craft', L: 17.1, B: 4.3, fb: 1.7, hull: [[8.55, 1.9, 1.8], [8.1, 1.9, 2.15], [-8, 1.7, 2.15], [-8.55, 1.7, 1.9]], guns: '4:1/20m^0.9 0.5:1/15m^0.9 -3:1/15mb^0.9', blocks: [[6.5, -5, 2.6, 2.0], [-5.6, -8.2, 3.4, 2.0, 0.4]], extra: [blockOf(8.8, 8.3, 0.4, 2.4, 1.8)] },
  // LCM monitor: an LCM rebuilt as a river monitor, the 40 mm turret on the bow, the armoured superstructure, the 20 mm
  // turret aft (17.1 x 4.3 m, estimate).
  'lcm-monitor': { cls: 'landing-craft', L: 17.1, B: 4.3, fb: 1.7, hull: [[8.55, 1.9, 1.8], [8.1, 1.9, 2.15], [-8, 1.7, 2.15], [-8.55, 1.7, 1.9]], guns: '5:1/40m^0.9 -4:1/20mb^1.4', blocks: [[3, -7, 3.1, 2.0], [-5.6, -8.2, 3.6, 1.8, 0.4]], extra: [blockOf(8.8, 8.3, 0.4, 2.4, 1.8)] },
  // HDML (Harbour Defence Motor Launch): a small round-bilge launch, a 2-pounder forward, the wheelhouse, a 20 mm aft
  // (21.9 x 4.8 m; 54 t).
  'hdml': { cls: 'patrol-boat', L: 21.9, B: 4.8, fb: 1.6, sheer: 0.8, transom: 0.8, guns: '6:1/40s^0.3 -6:1/20bs^0.3', blocks: [[2, -2.5, 3.3, 1.6, 0.4], [1, -1, 4, 1.1]], masts: [[0.5, 6]] },
  // Dark class: a fast patrol boat, the high flared bow, the enclosed bridge, a 40 mm aft and a 4.5-pounder forward,
  // torpedo tubes on the sides (21.9 x 5.9 m; 64 t full; the 4.5-pounder is the 57 mm).
  'dark-class': { cls: 'torpedo-boat', L: 21.9, B: 5.9, fb: 1.8, sheer: 0.9, transom: 0.9, guns: '6:1/57^0.3 -6:1/40bs^0.3', blocks: [[2.5, -1.5, 3.6, 1.8, 0.7]], masts: [[0, 5]], launchers: [{ x: -2, length: 5.5, width: 1.2, kind: 'tubes', count: 1, elevation: 0 }] },
  // Steam gunboat (Grey Goose): a long narrow steel boat, the low bridge, the 3-inch gun aft, 2-pounders forward and
  // amidships (44.2 x 6.2 m; 260 t full).
  'sgb': { cls: 'gunboat', L: 44.2, B: 6.2, fb: 2.4, sheer: 1, transom: 0.8, guns: '13:1/40^0.4 -13:1/76b^0.4 -4:1/40^0.4', funnels: [[-2, 2, 1.6, 1.2]], blocks: [[6, 0, 4.8, 2.2, 0.6], [4, 1, 5.8, 1.4]], masts: [[2, 8]] },
  // Attack class (HMAS Arrow): a patrol boat, the 40 mm forward, the superstructure with its mast amidships (32.8 x 6.2 m;
  // 146 t full).
  'attack-pb': { cls: 'patrol-boat', L: 32.8, B: 6.2, fb: 2.3, sheer: 1, transom: 0.85, guns: '9:1/40m', blocks: [[4, -5, 4.8, 2.4, 1], [2, -2, 6, 1.8, 1]], masts: [[0, 8]] },
  // Fremantle class: a patrol boat, the 40 mm on the bow, the bridge forward of the middle, the 81 mm mortar aft (42 x
  // 7.2 m; 220 t full).
  'fremantle-pb': { cls: 'patrol-boat', L: 42, B: 7.2, fb: 2.6, sheer: 1.2, transom: 0.85, guns: '13:1/40m -10:1/13bs^0.4', blocks: [[7, -6, 5.2, 2.8, 1], [5, -1, 6.6, 2, 1]], masts: [[1, 9]] },
  // Soukou-tei (AB-tei): an armoured landing-support boat, a tank turret forward of the armoured wheelhouse (17 x 3.3 m;
  // 20 t, estimate).
  'ab-tei': { cls: 'gunboat', L: 17, B: 3.3, fb: 1.3, sheer: 0.4, transom: 0.85, guns: '4:1/37^0.5 -4:1/13bs^0.4', blocks: [[1.5, -2.5, 2.5, 1.3, 0.3]] },
  // Ujishima (MSC-655): a wooden coastal minesweeper, the 20 mm forward, the bridge and mast, the sweep deck aft (44 x
  // 8.4 m; 440 t full).
  'ujishima-msc': { cls: 'minesweeper', L: 44, B: 8.4, fb: 3, sheer: 1.4, transom: 0.85, guns: '14:1/20m', funnels: [[-6, 2.6, 1.8, 1.4]], blocks: [[9, -4, 6.6, 3.2, 1], [7, 0, 8, 2.4, 1]], masts: [[2, 11]] },
  // Kusentei No.13 class: a sub-chaser with a raked bow, the 40 mm forward, the bridge, the raked funnel, depth charges
  // aft (51 x 6.7 m; 438 t full).
  'kusentei': { cls: 'patrol-boat', L: 51, B: 6.7, fb: 3, fc: [8, 1], sheer: 1.6, transom: 0.75, guns: '17:1/40 -12:1/25bs^1', funnels: [[-3, 4, 2, 1.6, 0.15]], blocks: [[9, 2, 6.4, 2.2, 1], [7, 3, 7.6, 1.5]], masts: [[5, 11, 't']] },
  // Chidori: a torpedo boat with a destroyer's armament on a small hull, a twin 12.7 cm forward, single mounts aft,
  // the tall bridge, the single funnel (82 x 7.4 m; 737 t full, as rebuilt).
  'chidori-tb': { cls: 'torpedo-boat', L: 82, B: 7.4, fb: 4.2, fc: [10, 1.4], sheer: 2, transom: 0.7, guns: '28:2/127 -22:1/127b^1.6 -32:1/127b', funnels: [[1, 6, 3, 2.4, 0.14]], blocks: [[18, 10, 10, 2.8, 1], [16, 12, 12, 2]], masts: [[13, 13, 't']], tt: [1, 2], ttAt: [-6, 8] },
  // Sparviero (and the Japanese PG 1 class built from it): a hydrofoil missile boat, the OTO 76 mm on the bow, two missile
  // canisters aft, the foils (24.6 x 7 m; 63 t full).
  'sparviero': { cls: 'hydrofoil', L: 24.6, B: 7, fb: 2.2, sheer: 0.8, transom: 0.85, guns: '7:1/76m^0.2', blocks: [[2, -6, 4.4, 2.6, 1.2], [0, -4, 5.4, 1.8, 0.8]], masts: [[-3, 7]], launchers: [{ x: -9, length: 4.5, width: 1.2, kind: 'tubes', count: 1, elevation: 0.1, up: -0.4 }], extra: foils([[7, 0, 1.4], [-8, 3, 1.2]], 2.4) },
  // Freccia (P 493): a convertible fast patrol boat, the 40 mm guns fore and aft, the bridge amidships, torpedo tubes
  // (46.1 x 7.2 m; 205 t full).
  'freccia-fpb': { cls: 'torpedo-boat', L: 46.1, B: 7.2, fb: 2.6, sheer: 1.1, transom: 0.85, guns: '15:1/40m -16:1/40mb', blocks: [[6, -4, 5.4, 2.6, 1], [4, -1, 6.6, 1.8, 0.8]], masts: [[1, 9]], launchers: [{ x: -8, length: 6, width: 1.3, kind: 'tubes', count: 1, elevation: 0 }] },
  // Saetta (P 494): the Freccia hull with a gas turbine and the Sea Killer launcher aft, a 40 mm forward, a taller bridge
  // (46.1 x 7.2 m; 205 t full).
  'saetta-fpb': { cls: 'fast-attack', L: 46.1, B: 7.2, fb: 2.6, sheer: 1.1, transom: 0.85, guns: '15:1/40m', funnels: [[-4, 2.2, 3, 3.6, 0.2]], blocks: [[7, -2, 5.6, 2.6, 1.2], [5, 0, 7.4, 1.8, 0.8]], masts: [[2, 10, 'l']], launchers: [{ x: -14, length: 4, width: 2.6, kind: 'tubes', count: 1, elevation: 0.15, up: -0.2 }] },
  // VAS 201: an anti-submarine motor boat, a 13.2 mm turret and 20 mm guns, the wheelhouse forward of the middle (28 x
  // 4.7 m; 69 t).
  'vas': { cls: 'patrol-boat', L: 28, B: 4.7, fb: 1.8, sheer: 0.8, transom: 0.85, guns: '8:1/20s^0.3 -6:1/20bs^0.3', blocks: [[4, -1.5, 3.4, 1.5, 0.5]], masts: [[1.5, 6]] },
  // Arras class aviso (Arras, Amiens; the Marne class as its look-alike): two single 138 mm guns fore and aft, the
  // bridge, two funnels (75 x 8.7 m; 1,150 t full).
  'arras-aviso': { cls: 'sloop', L: 75, B: 8.7, fb: 4.4, fc: [6, 1.3], sheer: 2.2, transom: 0.7, guns: '26:1/138 -26:1/138b -6:1/75s^1.4', funnels: [[3, 6, 2.6], [-5, 6, 2.6]], blocks: [[15, 8, 9.4, 2.8, 1], [13, 10, 11, 2]], masts: [[10, 15], [-18, 11]] },
  // Aoba: Furutaka's sister as rebuilt, three twin 20 cm turrets, the bigger bridge, the trunked forward funnel, the
  // tripod mainmast with its aircraft crane (185.2 x 17.6 m; 10,800 t full).
  // Turrets, bridge and tower, funnels, deckhouses, masts and the crane's jib measured on the ONI 41-42 (1943) recognition-model
  // broadside, scaled by the overall length (sources.md).
  'aoba': { cls: 'heavy-cruiser', L: 185.2, B: 17.6, fb: 8, fc: [-22, 2.4], rake: 0.15, guns: '55.3:2/203 46.6:2/203^2.5 -53.7:2/203b', funnels: [[8.6, 12.2, 5.2, 4], [-7.7, 10.9, 3.6, 3]], blocks: [[36.6, 17.9, 16.8, 5.5, 1], [27.7, 19.2, 26.1, 3.6], [3, -3.9, 12.6, 4.5], [-11.6, -22, 11.8, 4.5], [-24.1, -35.1, 12, 3.5]], dirs: [[-16.5, 16.7]], masts: [[17.1, 23.7, 't'], [-23, 22.4, 't']], extra: [jib(-33, 28.8, -24.1, 13.3)] },
  // Bolzano: Trento's half-sister, the tall tower bridge, the raised forecastle, the funnels wide apart with the
  // catapult between them, four twin 20.3 cm turrets (196.9 x 20.6 m; 13,665 t full).
  // Turret places, the forecastle's end, bridge, funnels and masts measured on the ONI 202 (1943) silhouette, scaled
  // by the overall length (sources.md).
  'bolzano': { cls: 'heavy-cruiser', L: 196.9, B: 20.6, fb: 6.7, fc: [-50, 2.4], sheer: 1.2, guns: '51.5:2/203 40.5:2/203^3 -43:2/203^0.8b -55:2/203b', funnels: [[15.5, 12.5, 6], [-23.5, 12, 5]], blocks: [[35, 24, 18.5, 5, 1], [29, 24.5, 28, 3.2, 0.5], [-26, -38, 13, 4]], dirs: [[-35.5, 13]], masts: [[27, 21, 't'], [-15.5, 25]], extra: [blockOf(6, -14, 8, 9.2, 1.2)], launchers: [{ x: -8, length: 6, width: 2.4, kind: 'tubes', count: 1, elevation: 0 }] },
  // Centurion (King George V of 1911): Orion's successor, five twin 13.5-inch turrets on the centre line, the tripod
  // foremast forward of the first funnel (182.1 x 27.1 m; 26,100 t full).
  // Centurion (King George V class) from Jane's Fighting Ships 1914 (profile): the forecastle deck 8.3 m to the second
  // funnel, 6.1 m aft; Q on the upper deck, X superfiring over Y; the tripod foremast's topmast 56.3 m over the waterline.
  'centurion-1911': { cls: 'battleship', L: 182.1, B: 27.1, fb: 8.3, fc: [0, 2.2], guns: '51.7:2/343 40.4:2/343^2.5 -7.5:2/343 -39.2:2/343^3.4b -50.9:2/343b', funnels: [[17.8, 17.3, 6.2], [2.7, 17.3, 5.4]], masts: [[22.4, 47.7, 't'], [6.6, 22.9]] },
};
for (const [name, o] of Object.entries(R2)) N[name] = ship(withAft(name, o));
// Project 186 (MBK/MKL): the improved 161 with the T-34-85's turrets, 36.2 x 5.2 m.
N['mbk-186'] = ship({ ...R2['mbk-161'], B: 5.2 });

// ---------------------------------------------------------------- boats that shared a look-alike's figure
// The motor torpedo boats, gunboats and launches whose outlines differ from the boat they were drawn as (main
// dimensions published, cabins, guns and tubes placed by estimate).

const R3: Record<string, ShipO> = {
  // Elco 77 ft (PT-20 to PT-68): the long low trunk cabin, the twin .50 turrets either side of the cockpit, the four
  // tubes further aft than on the 80-footer, a steep sheer at the bow (23.5 x 6 m; 46 t).
  'elco-77': { cls: 'torpedo-boat', L: 23.5, B: 6.0, fb: 1.5, sheer: 0.9, transom: 0.9, guns: '1,1.3:2/13^0.6', blocks: [[8, -1, 2.5, 1.6, 1.4]], masts: [[0, 3]], launchers: [{ x: -4, length: 6, width: 1.2, kind: 'tubes', count: 2, elevation: 0 }] },
  // Huckins 78 ft (PT-95 to PT-102, PT-255 to PT-264): the tall narrow bridge forward, the turrets abreast behind it,
  // a 20 mm on the stern (23.8 x 6.1 m; 50 t).
  'huckins-78': { cls: 'torpedo-boat', L: 23.8, B: 6.1, fb: 1.6, sheer: 0.5, transom: 0.9, guns: '3,1.4:2/13^0.6 -10:1/20bs^0.3', blocks: [[7, 2, 2.9, 1.6, 0.8], [5.5, 2.5, 3.7, 1.1]], masts: [[3, 3.6]], launchers: [{ x: -2, length: 6, width: 1.2, kind: 'tubes', count: 2, elevation: 0 }] },
  // PT-3 (Fisher 59 ft): the small pre-war prototype, a low cockpit, two tubes and machine guns (18 x 4.6 m; 20 t,
  // estimate).
  'pt-3': { cls: 'torpedo-boat', L: 18, B: 4.6, fb: 1.3, sheer: 0.5, transom: 0.9, guns: '-2,1:1/13s^0.4', blocks: [[3, 0, 2.2, 1.2, 0.6]], launchers: [{ x: -4, length: 5, width: 1, kind: 'tubes', count: 1, elevation: 0 }] },
  // BPB 60 ft (MTB 1 to 19): the small turtle-decked boat, the two torpedoes in troughs at the stern, launched
  // backwards, twin Lewis guns at the cockpit (18.3 x 4.4 m; 22 t).
  'bpb-60': { cls: 'torpedo-boat', L: 18.3, B: 4.4, fb: 1.2, sheer: 0.5, transom: 0.9, hullRound: 4, guns: '0,1.1:2/8s^0.3', blocks: [[2, -1, 2.2, 1.1, 0.4]], extra: [blockOf(-3, -9.1, 0.9, 1.3, 0.32, 0, 0, 1.3)] },
  // BPB 70/71.5 ft (MGB 61 to 106, MTB 460): the bigger hard-chine boat, the power turrets with twin .50s abaft the
  // bridge, a 2-pounder forward, a 20 mm aft (21.9 x 6.1 m; 47 t).
  'bpb-71': { cls: 'torpedo-boat', L: 21.9, B: 6.1, fb: 1.6, sheer: 0.6, transom: 0.9, guns: '6:1/40^0.3 0,1.5:2/13m^1.2 -7:1/20bs^0.3', blocks: [[3, -0.5, 2.8, 1.5, 0.6]], masts: [[1, 4]] },
  // CRDA 60 t (MS boats): a round-bilge torpedo boat, the two tubes forward along the sides, the low bridge, 20 mm aft
  // (28 x 4.3 m; 63 t).
  'ms-crda': { cls: 'torpedo-boat', L: 28, B: 4.3, fb: 1.6, sheer: 0.8, transom: 0.85, guns: '-6:1/20bs^0.3 1,1.3:1/8s^0.3', blocks: [[3, -1, 3.0, 1.4, 0.6], [2, -0.5, 3.6, 1.0]], masts: [[0, 5]], launchers: [{ x: 7, length: 6, width: 1, kind: 'tubes', count: 1, elevation: 0 }] },
  // The CRDA hull re-armed as a motor gunboat (MC 485-492, MS 473): 40 mm guns fore and aft, the bridge, no tubes (28 x
  // 4.3 m; 70 t, estimate).
  'mc-gunboat': { cls: 'gunboat', L: 28, B: 4.3, fb: 1.6, sheer: 0.8, transom: 0.85, guns: '8:1/40m -8:1/40mb', blocks: [[3, -2, 3.2, 1.6, 0.6]], masts: [[0.5, 6]] },
  // R 301 class: the big Raeumboot of 1943, the 37 mm forward, the bridge, quadruple 20 mm aft (41 x 5.8 m; 175 t full).
  'r-301': { cls: 'patrol-boat', L: 41, B: 5.8, fb: 2.4, sheer: 0.9, transom: 0.8, guns: '14:1/37 -14:4/20bs^0.5 4:2/20s^1.6', blocks: [[6, -2, 4.8, 2.2, 0.6], [4, -1, 6, 1.6]], masts: [[1, 7]] },
  // Fairmile A (ML 100): the hard-chine motor launch, the high bow, the bridge aft of the middle, a 3-pounder forward
  // (33.5 x 5.3 m; 57 t).
  'fairmile-a': { cls: 'patrol-boat', L: 33.5, B: 5.3, fb: 2.2, sheer: 1.3, transom: 0.8, guns: '9:1/47^0.3 -12:1/20bs^0.3', blocks: [[1, -5, 4.4, 1.8, 0.5]], masts: [[-2, 6]] },
  // Fairmile C (MGB 312 to 335): the motor gunboat, 2-pounders fore and aft, the armoured bridge with the twin .50
  // turrets on its wings (33.5 x 5.2 m; 72 t).
  'fairmile-c': { cls: 'gunboat', L: 33.5, B: 5.2, fb: 2.2, sheer: 1, transom: 0.8, guns: '11:1/40^0.3 -11:1/40b^0.3 2,1.6:2/13m^1.4', blocks: [[5, 0, 4.6, 2, 0.6], [3.5, 1, 5.4, 1.3]], masts: [[2, 7]] },
  // Kari (PC 301): a post-war Japanese sub-chaser, the 40 mm forward, the bridge, a short funnel, the lattice mast (54 x
  // 6.6 m, estimate).
  'kari-pc': { cls: 'patrol-boat', L: 54, B: 6.6, fb: 3, sheer: 1.4, transom: 0.8, guns: '17:1/40 -16:1/20bs^0.5', funnels: [[-4, 3.6, 2.2, 1.8]], blocks: [[9, 1, 6.6, 2.6, 1], [7, 2, 8, 1.8]], masts: [[4, 11, 'l']] },
  // Leichtschnellboot (LS 3, LS 4): a small torpedo boat carried by an auxiliary cruiser, the low cockpit, a 20 mm
  // (12.5 x 3.5 m; 11.5 t).
  'ls-boat': { cls: 'torpedo-boat', L: 12.5, B: 3.5, fb: 1.1, sheer: 0.4, transom: 0.9, hullRound: 4, guns: '0:1/20s^0.4', blocks: [[2, 0, 1.8, 1.1, 0.4]] },
  // KM boat: a small coastal minelaying launch, the wheelhouse aft, the mine rails along the deck (16.3 x 4.5 m; 18 t,
  // estimate).
  'km-boat': { cls: 'patrol-boat', L: 16.3, B: 4.5, fb: 1.3, sheer: 0.6, transom: 0.85, guns: '3:1/8s^0.3', blocks: [[0, -3, 2.6, 1.4, 0.4]], extra: [blockOf(-3.5, -8, 1.2, 1.6, 0.3, 0, 0, 1.6)] },
};
for (const [name, o] of Object.entries(R3)) N[name] = ship(o);
// S 30 (S 26 to S 29 and the S 30 class): the smaller boat, the low forecastle with its tubes, the open bridge (32.8 x
// 4.5 m; 100 t full).
N['s-30'] = ship({ ...W['schnellboot'], L: 32.8, B: 4.5, fb: 1.8, guns: '10:1/20s^-0.3 -12:1/20bs', blocks: [[3, -1, 3.2, 1.4, 0.4]], extra: [W['schnellboot'].extra![0]] });
// S 38: the S-100's hull without the armoured bridge dome, an open bridge (34.9 x 5.1 m; 112 t full).
N['s-38'] = ship({ ...W['schnellboot'], B: 5.1, blocks: [[3, -1.5, 3.4, 1.5, 0.4]], extra: [W['schnellboot'].extra![0]] });
// S 700: the last S-boats, the dome bridge, twin 30 mm guns forward, amidships and aft (34.9 x 5.3 m; 120 t full).
N['s-700'] = ship({ ...W['schnellboot'], guns: '11:2/30m^-0.3 -5:2/30m -15:2/30mb' });
// Torpedo tubes on the beams where the class carried them there (general plans): Clemson's four triple mounts two a
// side on the main deck aft of the funnels; Mahan's two wing mounts abreast, the third on the centre line aft of them.
function beamTubes(spec: NavalSpec, side: number, keep: number): void {
  const tubes = (spec.turrets ?? []).filter((t) => t.calibre === 0.27 && !t.side).sort((p, q) => q.x - p.x);
  const wing = keep ? tubes.slice(0, 1) : tubes;
  const gone = keep ? tubes.slice(1, tubes.length - keep) : [];
  spec.turrets = [...spec.turrets!.filter((t) => !wing.includes(t) && !gone.includes(t)), ...wing.flatMap((t) => [-1, 1].map((s) => ({ ...t, side: s * side })))];
}
beamTubes(N['clemson'], 3.3, 0);
beamTubes(N['mahan'], 3.6, 1);
// Bagley (and Gridley): four quadruple mounts, two on each beam.
beamTubes(N['bagley'], 3.6, 0);
// T-51 (10-go to 19-go): a Japanese copy of the German S-boat type, the raised forecastle with the two tubes, an open
// bridge, three single 25 mm guns forward, amidships and aft (32.4 x 5.0 m; 84 t full; Navypedia's published data).
N['t-51-boat'] = ship({ ...W['schnellboot'], L: 32.4, B: 5.0, guns: '10:1/25s^-0.3 -4:1/25s -13:1/25bs', blocks: [[3, -1.5, 3.4, 1.5, 0.4]], extra: [W['schnellboot'].extra![0]] });
// T-14: the small single-engined wooden torpedo boat of 1944, a V-bottomed hull, the low wheelhouse amidships, the two
// torpedoes on their rails either side aft, one 13.2 mm or 25 mm gun on the foredeck (15.0 x 3.65 m; 14.5 t full;
// Navypedia's published data; places estimates).
N['t-14-boat'] = ship({
  cls: 'torpedo-boat', L: 15.0, B: 3.65, fb: 1.1, sheer: 0.4, transom: 0.9, hullRound: 4,
  guns: '4.5:1/25s^0.2', blocks: [[1.5, -1.5, 2.1, 1.0, 0.4]],
  launchers: [{ x: -4, length: 5, width: 0.5, kind: 'tubes', count: 1, elevation: 0, side: 1.2 }],
});

// ---------------------------------------------------------------- carriers by ship where the class figure differs
// Published dimensions; heights over the water, the island's, funnels' and mounts' places estimates from photos.

// Soryu: a long flight deck on a slim cruiser-like hull, the small island forward on a starboard extension, the two
// funnels curving down over the starboard side amidships, six twin 12.7 cm mounts three a side on sponsons (227.5 m
// overall, 21.3 m beam; flight deck 216.9 x 26 m, 12.8 m over the water).
N['soryu'] = carrier({
  cls: 'carrier', L: 222, B: 21.3, deck: 12.8,
  plan: [[101, -8], [101, 8], [93, 13], [-111, 13], [-115.9, 11], [-115.9, -11], [-111, -13], [93, -13]],
  island: [[66, 58, 20.5, 13.8, 2.0, 1], [64, 60, 23, 13.8, 1.6]],
  masts: [[61, 12, 13.8]],
  turrets: level('78,11.3:2/127 64,11.3:2/127 -68,11.3:2/127b', 10.4, 11.8),
  more: { bodies: [blockOf(83, 59, 8.4, 10.4, 2.0, 0, 0, 10.9), blockOf(-63, -73, 8.4, 10.4, 2.0, 0, 0, 10.9)] },
});
N['soryu'].oneSide!.push(blockOf(7, 1, 4, 9.5, 2.2, 0, 0, 11.6), blockOf(-3, -9, 4, 9.5, 2.2, 0, 0, 11.6), blockOf(6, 2, 4, 6, 1.7, 0, 0, 14), blockOf(-4, -8, 4, 6, 1.7, 0, 0, 14));
// Hiryu: Soryu's hull a little wider, the island on the port side and much further aft, near the middle, standing in
// on the flight deck's edge (227.4 m overall, 22.3 m beam; flight deck 216.9 x 27 m, 12.8 m over the water).
N['hiryu'] = carrier({
  cls: 'carrier', L: 222, B: 22.3, deck: 12.8,
  plan: [[101, -8], [101, 8], [93, 13.5], [-111, 13.5], [-115.9, 11.5], [-115.9, -11.5], [-111, -13.5], [93, -13.5]],
  island: [[18, 10, 20.5, -12.6, 2.0, 1], [16, 12, 23, -12.6, 1.6]],
  masts: [[13, 12, -12.6]],
  turrets: level('78,11.8:2/127 64,11.8:2/127 -68,11.8:2/127b', 10.4, 11.8),
  more: { bodies: [blockOf(83, 59, 8.4, 10.4, 2.0, 0, 0, 11.4), blockOf(-63, -73, 8.4, 10.4, 2.0, 0, 0, 11.4)] },
});
N['hiryu'].oneSide!.push(blockOf(7, 1, 4, 9.5, 2.2, 0, 0, 12.1), blockOf(-3, -9, 4, 9.5, 2.2, 0, 0, 12.1), blockOf(6, 2, 4, 6, 1.7, 0, 0, 14.5), blockOf(-4, -8, 4, 6, 1.7, 0, 0, 14.5));
// Akagi (after the 1935-38 rebuild): one long flight deck over the big converted battlecruiser hull, the small island
// on the port side amidships, the big funnel curving down over the starboard side with the small upright one behind
// it, six single 20 cm guns in casemates low aft, six twin 12 cm mounts on sponsons three a side (260.67 m overall,
// 31.32 m beam; flight deck 249.17 x 30.48 m; its height over the water an estimate).
N['akagi'] = carrier({
  cls: 'carrier', L: 255, B: 31.3, deck: 16,
  plan: [[118, -9], [118, 9], [108, 15.2], [-124, 15.2], [-131, 13], [-131, -13], [-124, -15.2], [108, -15.2]],
  island: [[20, 10, 23.5, -14.6, 2.2, 1], [18, 12, 26, -14.6, 1.7]],
  masts: [[14, 10, -14.6]],
  turrets: [
    ...level('42,15.6:2/120 30,15.6:2/120 -34,15.6:2/120b', 14, 15),
    ...[-62, -74, -86].flatMap((x) => [-1, 1].map((sd) => ({ x, side: sd * 15.4, size: 2.4, barrels: 1, length: 9, calibre: 0.2, kind: 'shield' as const, back: true, up: -9 }))),
  ],
  more: { bodies: [blockOf(47, 25, 12, 14, 2.0, 0, 0, 15.4), blockOf(-29, -39, 12, 14, 2.0, 0, 0, 15.4)] },
});
N['akagi'].oneSide!.push(blockOf(8, -4, 6, 13, 2.8, 0, 0, 15.8), blockOf(6, -2, 6, 9, 2.2, 0, 0, 18.4), blockOf(-6, -10, 9, 20.5, 1.7, 0, 0, 14.6));
// Ryujo (after the 1934-36 rebuild): a small, tall two-hangar hull with no island, the flight deck starting 23.5 m aft
// of the stem over the open forecastle, the glazed bridge under its forward lip, two small funnels curving down on the
// starboard side, four twin 12.7 cm mounts two a side (179.9 m overall, 20.78 m beam; flight deck 156.5 x 23 m, 14.9 m
// freeboard to the flight deck).
N['ryujo'] = carrier({
  cls: 'carrier', L: 176, B: 20.78, deck: 14.9,
  plan: [[66.4, -9], [66.4, 9], [62, 11.5], [-86, 11.5], [-90, 10], [-90, -10], [-86, -11.5], [62, -11.5]],
  island: [],
  turrets: level('50,11.2:2/127 -46,11.2:2/127b', 11, 13.9),
  more: { bodies: [blockOf(55, 45, 9, 11, 2.0, 0, 0, 10.8), blockOf(-41, -51, 9, 11, 2.0, 0, 0, 10.8)] },
});
// The forecastle two decks under the flight deck, the hangar's front with the bridge rising from it.
N['ryujo'].hullOutline = hullOf([[89.95, 9.6, 0.3], [82, 9.3, 5.5], [68, 9.2, 8.9], [66.6, 13.9, 9.3], [40, 13.9, 10.3], [-50, 13.9, 10.39], [-80, 13.9, 8.6], [-88, 13.9, 7.4]]);
N['ryujo'].oneSide!.push(blockOf(4, -1, 5, 11, 1.8, 0, 0, 11.0), blockOf(-4, -9, 5, 11, 1.8, 0, 0, 11.0), blockOf(3, 0, 5, 7.5, 1.4, 0, 0, 12.6), blockOf(-5, -8, 5, 7.5, 1.4, 0, 0, 12.6));
// Clemenceau class (Foch): the 8 degree angled deck to port over a slim hull, the island on the starboard edge with its
// tall funnel and the big search radar, single 100 mm turrets on sponsons at the corners (265 m overall, 31.7 m beam on
// the waterline, 51.2 m over the flight deck; deck height and the island's place estimates).
N['clemenceau'] = carrier({
  cls: 'carrier', L: 238, B: 31.7, deck: 15.5, shift: -4,
  plan: [[127, -9], [127, 9], [112, 14.5], [-128, 15.5], [-138, 13], [-138, -13], [-120, -16], [20, -26], [45, -25], [70, -17], [100, -12]],
  island: [[22, -8, 26, 14.8, 3.0, 1], [16, 0, 33, 15, 2.4, 1], [4, -6, 38, 15, 2.0]],
  masts: [[8, 26, 15]],
  radars: [{ x: 8, up: 22, kind: 'array', size: 6, side: 15 }],
  turrets: level('108,14:1/100m -112,14:1/100mb', 13, 14.5),
});
// Baku (Admiral Gorshkov as built, a Kiev-class development): the long forecastle with the anti-ship missile tubes and
// the two 100 mm guns, the angled flight deck to port from the island aft, the tall island to starboard with its
// fixed array faces (273.1 m overall, 31 m beam on the waterline, 53 m over the deck; heights and places estimates).
N['baku'] = carrier({
  cls: 'carrier', L: 258, B: 31, deck: 17, shift: -6,
  plan: [[48, -6], [44, -22], [10, -26.5], [-60, -23], [-128, -15], [-136.5, -10], [-136.5, 12], [-128, 15.5], [-45, 15.5], [-45, 4], [30, 4]],
  island: [[30, -42, 31, 11.5, 4.5, 1], [22, -32, 40, 11.8, 3.5, 1], [10, -20, 48, 12, 2.5]],
  masts: [[-6, 34, 12]],
  radars: [{ x: 0, up: 19, kind: 'faces', size: 4.5, side: 11.8 }, { x: -6, up: 32, kind: 'dome', size: 3, side: 12 }],
  turrets: level('122:1/100m 110:1/100m^1.5', 16.5, 16),
  more: { launchers: [{ x: 80, length: 18, width: 2, kind: 'tubes', count: 3, elevation: 12 }] },
});
// Goldenfels (later the raider Atlantis): a Hansa line cargo liner, the house and the broad funnel amidships, the masts
// and kingposts over the hatches fore and aft (155 m overall, 18.7 m beam; heights and places estimates).
N['goldenfels'] = ship({
  cls: 'merchant', L: 155, B: 18.7, fb: 7, sheer: 2.5, transom: 0.7,
  funnels: [[-6, 9, 6, 5]],
  blocks: [[72, 64, 9.5, 8], [16, -16, 13, 8.6, 1], [12, -2, 17.5, 6, 1], [-60, -70, 9.5, 7]],
  masts: [[38, 20], [-40, 20]],
  extra: [blockOf(58, 48, 7.3, 8.6, 6.2), blockOf(34, 22, 7.3, 8.6, 6.2), blockOf(-24, -34, 7.3, 8.6, 6.2), blockOf(-46, -56, 7.3, 8.6, 6.2)],
});
// No.1 and No.4 class submarine chasers: the kusentei's layout on their own longer, slimmer hulls (No.1: 65.3 m overall,
// 5.9 m beam; No.4: 56.2 x 5.6 m; published; places stretched with the hull, estimates).
N['ch-1'] = ship({ ...R2['kusentei'], L: 65.3, B: 5.9, fc: [10, 1], guns: '22:1/40 -16:1/25bs^1', funnels: [[-4, 4, 2, 1.6, 0.15]], blocks: [[12, 3, 6.4, 2.0, 1], [9, 4, 7.6, 1.4]], masts: [[7, 11, 't']] });
N['ch-4'] = ship({ ...R2['kusentei'], L: 56.2, B: 5.6, fc: [9, 1], guns: '19:1/40 -13:1/25bs^1', funnels: [[-3.5, 4, 2, 1.6, 0.15]], blocks: [[10, 2.5, 6.4, 2.0, 1], [8, 3.5, 7.6, 1.4]], masts: [[6, 11, 't']] });
// Saratoga (CV-3) from 1942: Lexington's hull, flight deck, island and funnel, her four 8-inch twin turrets replaced by
// four twin 5-inch/38 gunhouses in the same places.
N['saratoga-cv3'] = { ...N['lexington-cv2'], turrets: level('52,12:2/127o 43,12:2/127^3o -25,12:2/127^3bo -35,12:2/127bo', 15.2, 14.2) };

// Krivak I and II told apart from the side too: the Krivak I's twin 76 mm turrets low and flat, the Krivak II's single
// 100 mm gunhouses tall (estimates).
for (const t of N['krivak-i'].turrets ?? []) if (t.calibre === 0.076) t.height = 1.5;
for (const t of N['krivak'].turrets ?? []) if (t.calibre === 0.1) t.height = 2.9;

// Arleigh Burke Flight III: the Flight IIA's hull, the forward deckhouse built up a deck higher and wider for the big
// SPY-6 faces and their cooling plant, the new mast, the hangar aft (155.3 x 20.1 m; 9,700 t full).
N['arleigh-burke-flight-iii'] = {
  ...N['arleigh-burke'],
  bodies: [blockOf(36, 3, 7.0, 16.6, 7.4, 3.5), blockOf(31, 13, 16.6, 21.2, 5.8, 2), blockOf(6, -1, 7.0, 21.5, 2.6, 0, 1.2), blockOf(-13, -20, 6.8, 19.5, 2.6, 0, 1.2), blockOf(4, -9, 7.0, 13, 4.6), blockOf(-6, -48, 6.8, 14.5, 7.0, 1.5)],
  masts: [{ x: 12, height: 25, kind: 'tripod', base: 9.4, rake: 0.25 }],
  radars: [{ x: 24, up: 10.2, kind: 'faces', size: 4.6 }],
};

// ---------------------------------------------------------------- classes the War Thunder list added (2026-12)

// Takao (1944): the Myoko's hull and five twin 20 cm turrets, told apart by the massive bridge block (cut down in the
// 1938-39 rebuild but still the bulkiest of the treaty cruisers), the big raked and trunked fore funnel, the mainmast
// moved aft (203.8 x 20.4 m; published data, the blocks judged from public photos, estimates).
{
  const t = withAft('myoko', TT['myoko'] ? { ...S['myoko'], tt: TT['myoko'] } : { ...S['myoko'] });
  N['takao'] = ship({
    ...t, B: 20.4,
    blocks: [[37, 19, 19.5, 7.5, 1.5], [33, 22, 25.5, 5.2, 1], ...(t.blocks ?? []).filter(([x0]) => x0 < 0)],
    funnels: [[8.4, 13.4, 8.2, 4.8], [-7.8, 10.8, 4.4]],
    masts: [[19.5, 26.9, 't'], [-27, 22]],
  });
}

// Le Hardi (1940): a raised forecastle with one twin 130 mm mount, the bridge and tripod foremast, two raked funnels
// (the fore one bigger) with the triple torpedo mount between them, the twin mounts on each beam aft, two twin
// mounts aft, the upper superfiring (117.2 x 11.1 m; published data, heights and places estimates).
N['le-hardi'] = ship(withAft('le-hardi', {
  cls: 'destroyer', L: 117.2, B: 11.1, fb: 5.6, fc: [20, 1.3], sheer: 1.2, rake: 0.16,
  guns: '45:2/130 -33:2/130^2.2b -44:2/130b',
  funnels: [[11, 7.8, 3.6, 3.0], [-4, 7.2, 3.0, 2.6]],
  blocks: [[33, 24, 12.6, 3.4, 1], [-21, -28, 7.4, 2.4]],
  masts: [[24, 16, 't']],
  tt: [1, 3], ttAt: [7.0, 8],
}));
for (const s of [-1, 1]) N['le-hardi'].turrets!.push({ x: -14, side: s * 3.4, size: 1.7, barrels: 2, length: 7, calibre: 0.27, kind: 'mount', up: -1.3 });

// Audace (D551, as built): a flush-decked guided-missile destroyer - two 127 mm guns forward (B superfiring), the fore
// block with its "mack" (funnel and lattice mast with the search radar in one), four 76 mm guns amidships, the aft
// block with its own mack and the big 3D radar, the Mk 13 arm on its roof, the hangar for two helicopters and the
// flight deck aft (140.7 x 14.7 m; published data, the blocks judged from public photos, estimates).
N['audace'] = ship({
  cls: 'destroyer', L: 140.7, B: 14.7, fb: 6.6, sheer: 2.8, transom: 0.7,
  guns: '52:1/127m 43:1/127m^2.4 4,5.2:1/76m^2.2 -6,5.2:1/76m^2.2',
  blocks: [[37, 12, 13.5, 5.8, 1.5], [32, 24, 16.5, 4.0, 1.5], [-12, -46, 12.5, 6.2, 1]],
  funnels: [[16, 7.5, 3.4, 3.0], [-20, 7.0, 3.2, 2.8]],
  masts: [[18, 19, 'l'], [-17, 17, 'l']],
  radars: [{ x: 18, up: 17, kind: 'array', size: 5 }, { x: -17, up: 15.5, kind: 'panel', size: 4.2 }],
  arms: [[-29, 1, 6]],
  helideck: true,
});

// Danae (1944): a light cruiser of the C class lengthened for a sixth gun - six single 6-inch guns on the centre line
// (A and B forward, B superfiring, P between the bridge and the fore funnel, Q aft of the second, X superfiring over
// Y aft), two funnels, the tripod foremast (144.0 x 14.2 m; published data, places and heights estimates).
N['danae'] = ship(withAft('danae', {
  cls: 'light-cruiser', L: 144.0, B: 14.2, fb: 7.0, fc: [8, 2.4], sheer: 1.5,
  guns: '58:1/152 50:1/152^2.2 27:1/152 -12:1/152 -50:1/152^2.2b -60:1/152b',
  funnels: [[18, 12.5, 4.2], [3, 12.5, 4.2]],
  blocks: [[44, 33, 16.5, 4.5, 1], [-20, -34, 9.6, 3.8]],
  masts: [[37, 26, 't'], [-28, 20]],
}));

// Erie (PG-50): a gunboat built like a small cruiser - four single 6-inch guns, two forward and two aft with B and X
// superfiring, a flush deck with sheer forward, one funnel amidships, pole masts fore and aft (100.1 x 12.6 m;
// published data, heights estimates).
N['erie'] = ship({
  cls: 'sloop', L: 100.1, B: 12.6, fb: 5.8, sheer: 2.6,
  guns: '36:1/152 28:1/152^2.4 -28:1/152^2.4b -38:1/152b',
  funnels: [[1, 9, 3.6]],
  blocks: [[22, 8, 12.4, 4.0, 1], [19, 12, 15, 3.0, 0.8], [-6, -18, 9.2, 3.6]],
  masts: [[14, 18], [-20, 14]],
});

// PCE-842: a patrol craft escort on the Admirable minesweeper's hull - the 3-inch gun on the forecastle, a 40 mm
// superfiring behind it on the deckhouse front, the bridge, a short funnel, twin 40 mm aft (56.2 x 10.1 m; published
// data, heights estimates).
N['pce-842'] = ship({
  cls: 'corvette', L: 56.2, B: 10.1, fb: 4.2, sheer: 1.6,
  guns: '20:1/76 12:1/40^1.8 -20:2/40b -5,3.6:1/20s^1.2',
  funnels: [[-4, 3.2, 2.0]],
  blocks: [[14, -1, 8.6, 3.8, 1], [11, 4, 10.4, 2.8, 0.6]],
  masts: [[6, 12]],
});

// L-990: a Rhine barge carrying an M4A2 Sherman with its tracks taken off - the tank's hull and turret (the 75 mm gun)
// in the middle of a flat low barge, a small wheelhouse aft (the turret from the M4A2's own sizes; the barge about
// 22 x 5.5 m, judged from photos of the boat, estimates).
N['l-990'] = ship({
  cls: 'gunboat', L: 22, B: 5.5, fb: 1.3,
  hull: [[11, 1.5, 1.8], [10, 1.4, 2.75], [-10, 1.3, 2.75], [-11, 1.4, 2.4]],
  guns: '1.0:1/75e^1.6 -3.5:1/13s^1.2',
  blocks: [[3.0, -2.9, 2.9, 1.31, 0.9], [-6, -9, 3.4, 1.1, 0.3]],
  masts: [[-7.5, 3]],
});
// The Sherman's own turret: about 1.1 m tall and 2.2 m across, not a warship's gunhouse.
Object.assign(N['l-990'].turrets![0], { height: 1.1, size: 2.2 });

// VC-1: a 1950s French coastal patrol boat - a wooden hull of about 80 t, the deckhouse with the bridge forward of
// the middle, one 20 mm gun at the bow and one at the stern (about 31.6 x 5.2 m, estimates from its 80 t and public
// photos).
N['vc-1'] = ship({
  cls: 'patrol-boat', L: 31.6, B: 5.2, fb: 2.0, sheer: 1, transom: 0.8,
  guns: '11:1/20s^0.2 -11:1/20bs^0.2',
  blocks: [[5, -4, 4.2, 1.9, 0.6], [3.5, 0, 5.3, 1.3, 0.4]],
  masts: [[1, 8]],
});

// Type XXI: the streamlined "Elektroboot" - a smooth hull without a deck gun, the long faired tower with a twin 20 mm
// turret at each end (76.7 x 8.0 m; published data, the tower's height judged from photos, estimates).
N['type-xxi'] = wsub({ cls: 'submarine', L: 76.7, B: 8.0, fb: 1.7, round: true, tower: [9, -9, 5.4, 1.2], guns: '6.5:2/20s^2.4 -6.5:2/20bs^2.4' });

// Tang: the first post-war US fleet boats, after the Type XXI - a short streamlined hull, no deck guns, a tall sail
// (82 x 8.2 m as built; published data, the sail judged from photos, estimates).
N['tang'] = wsub({ cls: 'submarine', L: 82, B: 8.2, fb: 2.0, round: true, tower: [12, -4, 8.2, 1.3] });

// ---------------------------------------------------------------- ships World of Warships drew on a near class (2026-12)
// Lengths and beams published; the decks' heights, the turrets', islands' and funnels' places measured for proportion
// on the game's own models locally (never shipped), the shapes judged from public photographs and plans.

// Montana (BB-67, as designed): Iowa's layout lengthened for a fourth triple 16-inch turret - two forward (B
// superfiring), two aft (X superfiring), the ten twin 5-inch/54 mounts along the superstructure in two tiers, two
// funnels, the tower bridge and the aft fire-control tower (280.6 x 36.9 m).
N['montana'] = ship({
  cls: 'battleship', L: 280.6, B: 36.9, fb: 8.5, sheer: 3.5,
  guns: '75:3/406 54:3/406^2.8 -45:3/406^2.8b -67:3/406b 33,15.3:2/127 19,10.4:2/127^2.2 5,15.3:2/127 -8.5,10.4:2/127^2.2b -22,15.3:2/127b',
  funnels: [[8, 14, 8], [-12, 15, 9]],
  blocks: [[42, 9, 20, 9.4, 1.5], [30, 12, 27, 6, 1], [22, 12, 40, 3.5], [-24, -36, 17, 6]],
  masts: [[12, 34, 't'], [-19, 24]],
  dirs: [[-30, 22]],
});

// Midway (CVB-41, as built in 1945): a straight armoured flight deck over the long hull, the deck-edge lift to port
// amidships, the island on the starboard edge with its big funnel and the tall mast, the 5-inch/54 singles in
// galleries along both sides fore and aft (295 m overall, 274 m on the waterline, 34.4 m beam).
N['midway'] = carrier({
  cls: 'carrier', L: 276, B: 34.4, deck: 15.8, shift: -2.1,
  plan: [[139.5, -12], [139.5, 12], [125, 15.5], [100, 18.6], [-100, 19.2], [-140, 17.2], [-144.4, 14], [-144.4, -14], [-140, -17], [-100, -17.7], [-20, -19.8], [-20, -28.6], [0, -28.6], [0, -18.2], [100, -15.8], [125, -15.5]],
  island: [[28, -24, 30, 19.2, 3.6, 1], [20, -16, 34.5, 19.2, 3.2, 1], [16, 6, 44, 19.5, 2.8, 1.5]],
  masts: [[8, 42, 19.2]],
  turrets: level('100,18.6:1/127 88,18.6:1/127 76,18.6:1/127 -80,18.6:1/127b -92,18.6:1/127b -104,18.6:1/127b', 13.8, 14.8),
  more: { bodies: [blockOf(105, 71, 12.6, 13.8, 2.0, 0, 0, 18.2), blockOf(-75, -109, 12.6, 13.8, 2.0, 0, 0, 18.2)] },
});

// Langley (CV-1): the first US carrier, the collier Jupiter with a flight deck built over her on a framework of posts -
// open sides between the old hull's deck and the flight deck, no island, the two hinged funnels on the port side aft
// of the middle (165.3 m overall, 19.8 m beam; flight deck about 16.5 m over the water).
N['langley'] = carrier({
  cls: 'carrier', L: 159, B: 19.8, deck: 16.5,
  plan: [[73.7, -8.5], [73.7, 8.5], [70, 10], [-84, 10], [-86.7, 9], [-86.7, -9], [-84, -10], [70, -10]],
  island: [],
  more: {
    bodies: [-75, -55, -35, -15, 5, 25, 45, 65].map((x) => blockOf(x + 0.5, x - 0.5, 9, 15.6, 0.4, 0, 0, 9.4)),
    funnels: [{ x: -38, height: 6, diameter: 2.8, side: -11 }, { x: -30, height: 6, diameter: 2.8, side: -11 }],
  },
});
N['langley'].hullOutline = hullOf([[79, 13.9, 0.3], [72, 13.9, 6], [62, 9.2, 8.8], [40, 9, 9.9], [-60, 9, 9.9], [-76, 9.2, 8.4], [-81, 9.4, 6.2]]);
N['langley'].oneSide!.push(blockOf(-34, -40, 9, 15.6, 1.6, 0, 0, -9.6), blockOf(-26, -32, 9, 15.6, 1.6, 0, 0, -9.6));

// Hosho (as in 1944): the first purpose-built carrier - a small flush flight deck, no island, the three small funnels on
// the starboard side hinged down level beside the hull, the deck narrowing to the bow (168.25 m overall, 18 m beam;
// flight deck 168 x 22.7 m about 10 m over the water).
N['hosho'] = carrier({
  cls: 'carrier', L: 149, B: 18, deck: 10.1, shift: 1.85,
  plan: [[82.5, -4.5], [82.5, 4.5], [60, 7.8], [40, 11.35], [-70, 11.35], [-80.5, 9.5], [-80.5, -9.5], [-70, -11.35], [40, -11.35], [60, -7.8]],
  island: [],
});
N['hosho'].oneSide!.push(...[6.5, 0, -6.5].map((x) => blockOf(x + 1.3, x - 1.3, 5.5, 8.2, 1.1, 0, 0, 9.4)));

// Hermes (95, as in 1939): the first carrier designed as one - a slim cruiser-like hull, the long flight deck, the big
// island on the starboard side with the funnel in it and the heavy tripod mast with its fire-control top (182.3 m
// overall, 21.4 m beam; the flight deck about 10 m over the water as the model is drawn).
N['hermes'] = carrier({
  cls: 'carrier', L: 177.5, B: 21.4, deck: 10, shift: 5.45,
  plan: [[97.4, -6], [97.4, 6], [85, 9], [70, 13.2], [-60, 12.6], [-75, 11.6], [-81.1, 9.3], [-81.1, -9.3], [-75, -11.6], [-60, -12.6], [70, -13.2], [85, -9]],
  island: [[44, -12, 27, 9.3, 3.6, 1], [36, 0, 32, 9.5, 3, 1], [32, 24, 37, 9.5, 2.4]],
  masts: [[29, 36, 9.5]],
  more: { funnels: [{ x: 4, height: 23, diameter: 8, width: 5, side: 9.5, rake: 0 }] },
});

// Kaga (after the 1934-35 rebuild): the converted battleship hull under one long, high flight deck, the small island
// forward on the starboard edge, the long funnel trunk down the starboard side ending aft in a downturned outlet, ten
// single 20 cm guns in casemates low aft, five a side, and eight twin 12.7 cm mounts on sponsons (247.65 m overall,
// 32.5 m beam; flight deck 248.6 x 30.5 m about 20.5 m over the water).
N['kaga'] = carrier({
  cls: 'carrier', L: 241, B: 32.5, deck: 20.5, shift: 0.25,
  plan: [[127.2, -8], [127.2, 8], [118, 10], [100, 12.5], [80, 14], [60, 15.25], [-110, 15.25], [-116.1, 13], [-116.1, -13], [-110, -15.25], [60, -15.25], [80, -14], [100, -12.5], [118, -10]],
  island: [[48, 36, 30, 17.6, 2.8, 1], [46, 38, 34.4, 17.6, 2.2]],
  masts: [[42, 12, 17.6]],
  turrets: [
    ...level('62,17.2:2/127 50,17.2:2/127 -30,17.2:2/127b -42,17.2:2/127b', 18.5, 19.5),
    ...[-56, -66, -76, -86, -96].flatMap((x) => [-1, 1].map((sd) => ({ x, side: sd * (x < -80 ? 15.4 : 16.2), size: 2.4, barrels: 1, length: 9, calibre: 0.2, kind: 'shield' as const, back: true, up: -12 }))),
  ],
  more: { bodies: [blockOf(67, 45, 16.5, 18.5, 2.0, 0, 0, 17.2), blockOf(-25, -47, 16.5, 18.5, 2.0, 0, 0, 17.2)] },
});
N['kaga'].oneSide!.push(blockOf(-5, -45, 12, 16.5, 2.4, 0, 0, 17.6), blockOf(-45, -52, 9, 15, 2.0, 0, 0, 18.4));

// Graf Zeppelin: the German carrier never finished - a long cruiser-like hull with a flared bow, the flight deck over
// it, the big island on the starboard edge with the massive funnel and the tall mast, twin 15 cm guns in casemates
// low on both sides fore and aft and twin 10.5 cm mounts beside the island (262.5 m overall, 31.5 m beam; flight deck
// about 13.5 m over the water).
N['graf-zeppelin'] = carrier({
  cls: 'carrier', L: 250, B: 31.5, deck: 13.5, shift: -0.1,
  plan: [[115.2, -9], [115.2, 9], [100, 13.5], [80, 15], [-80, 15], [-100, 14], [-113.7, 12], [-113.7, -12], [-100, -14], [-80, -15], [80, -15], [100, -13.5]],
  island: [[62, 0, 33.5, 17, 3.8, 1], [40, 4, 37, 17.2, 3.2, 1], [18, 2, 40, 17.4, 3.6]],
  masts: [[28, 43, 17.2]],
  turrets: [
    ...level('80,15.4:2/150 68,15.4:2/150 -70,15.4:2/150b -82,15.4:2/150b', 7.5, 12.5),
    ...level('72,20:2/105o 62,20:2/105o -8,20:2/105o -18,20:2/105o', 13.5, 12.5),
  ],
});

// ---------------------------------------------------------------- more ships World of Warships drew on a near class (2026-12, second round)
// Lengths, beams and armament published (the sources named at each); deck heights, the islands', funnels' and guns' places
// judged from public photographs and plans (estimates, general proportions only; nothing measured on a game model).

// Mikasa (1902, as at Tsushima): the pre-dreadnought - two twin 12-inch guns in hooded barbettes fore and aft, the 6-inch
// guns in casemates along the sides (ten on the main deck, four at the battery's corners above), the central battery
// between them, two funnels between two pole masts with fighting tops (131.7 m overall, 23.2 m beam).
N['mikasa'] = ship({
  cls: 'battleship', L: 126.5, B: 23.2, fb: 6.8, sheer: 1.6,
  guns: '43:2/305 -43:2/305b 21,11.2:1/152^-2.2 13,11.2:1/152^-2.2 5,11.2:1/152^-2.2 -9,11.2:1/152^-2.2b -17,11.2:1/152^-2.2b 27,10:1/152^1.4 -23,10:1/152^1.4b',
  funnels: [[11, 13, 4.4, 0.75], [-7, 13, 4.4, 0.75]],
  blocks: [[27, -23, 9.8, 6.5], [35, 28, 15.5, 4, 1]],
  masts: [[31, 30], [-29, 26]],
});

// Moskva (Project 66, the 220 mm "medium cruiser" designed 1951-53 and never laid down): three triple 220 mm turrets, two
// forward (B superfiring) and one aft, four twin 130 mm mounts two a side amidships, two funnels, the tower bridge and
// the aft superstructure. Armament and size (252.5 x 25.7 m, draught 8.35 m, 30,750 t full load) after the design
// tables in Vasiliev and Morin, "Srednij krejser admirala N.G. Kuznetsova. Proekt 66" (Gangut, 2013) as the Russian
// encyclopedia quotes them; the layout after the Stalingrad and Sverdlov classes of the same office (estimates).
N['project-66'] = ship({
  cls: 'heavy-cruiser', L: 252.5, B: 25.7, fb: 9, sheer: 5,
  guns: '80:3/220 65:3/220^3 -74:3/220b 24,10.2:2/130^4 -24,10.2:2/130^4b',
  funnels: [[8, 13, 7], [-10, 13, 7]],
  blocks: [[50, 20, 28, 7, 2], [44, 26, 36, 3], [-20, -52, 17, 6]],
  masts: [[22, 30, 't'], [-34, 22]],
  dirs: [[-46, 22, 1.8]],
});

// Ranger (CV-4, as in 1942): the first US carrier designed as one - a flush flight deck over a light hull with the
// hangar open at the sides, the small island forward on the starboard edge, three hinged funnels on each side aft
// (raised here), the 5-inch/25 singles at the deck's corners and two each at bow and stern (234.4 m overall, 222.5 m
// on the waterline, 24.4 m beam; flight deck 216 m long).
N['ranger-cv4'] = carrier({
  cls: 'carrier', L: 222.5, B: 24.4, deck: 16.5,
  plan: [[108, -9], [108, 9], [102, 13.2], [-104, 13.2], [-108, 11], [-108, -11], [-104, -13.2], [102, -13.2]],
  island: [[26, 8, 24, 13.4, 2.4, 1], [22, 12, 28.5, 13.4, 1.8]],
  masts: [[16, 30, 13.4]],
  turrets: [...level('96,13.6:1/127 -98,13.6:1/127b', 15.2, 15.5), ...level('104,4:1/127 -106,4:1/127b', 11, 15.5)],
  more: { funnels: [-46, -54, -62].flatMap((x) => [-1, 1].map((sd) => ({ x, height: 5.5, diameter: 2.2, side: sd * 13.6 }))) },
});

// Independence (CVL-22, as in 1944): the light carrier on a Cleveland cruiser hull - a short flight deck ending well
// aft of the cruiser bow, the tiny island on a sponson forward to starboard, four funnels trunked out over the
// starboard side aft of it in two pairs (189.7 m overall, 180 m on the waterline, 21.8 m beam; flight deck 168 m).
N['independence-cvl'] = carrier({
  cls: 'carrier', L: 180, B: 21.8, deck: 14,
  plan: [[76, -7], [76, 7], [68, 11.1], [-88, 11.1], [-93, 9], [-93, -9], [-88, -11.1], [68, -11.1]],
  island: [[46, 38, 20, 12.6, 1.8, 1]],
  masts: [[42, 22, 12.6]],
  turrets: level('82:4/40s -84:4/40bs', 12.2, 13),
  more: { funnels: [20, 14, -2, -8].map((x) => ({ x, height: 4.5, diameter: 2.4, side: 13, rake: 0.3 })) },
});

// Bogue (CVE-9): the escort carrier on a C3 merchant hull - a wooden flight deck over the hangar, the small island
// forward on the starboard edge with its lattice mast, the two 5-inch guns on sponsons either side of the stern
// (151.1 m overall, 142 m on the waterline, 21.2 m beam; flight deck 134 x 25 m).
N['bogue'] = carrier({
  cls: 'carrier', L: 142, B: 21.2, deck: 13.5,
  plan: [[63, -9], [63, 9], [58, 12.5], [-69, 12.5], [-71, 11], [-71, -11], [-69, -12.5], [58, -12.5]],
  island: [[42, 33, 19.5, 13.2, 1.9, 1]],
  masts: [[37, 24, 13.2]],
  turrets: level('-68,10.4:1/127b', 10, 12.5),
});

// Furious (47, after the 1939 refit): the converted large light cruiser - the long flight deck over three quarters of
// her length ending forward in a step down to the lower flying-off deck over the bow, the small island added on the
// starboard edge, no funnel (the smoke led aft inside the hull), six twin 4-inch mounts: one on the lower deck forward,
// one aft, two on each side (239.8 m overall, 27.1 m beam; flight deck 175.6 x 28 m).
N['furious'] = carrier({
  cls: 'carrier', L: 228, B: 27.1, deck: 17, shift: 3,
  plan: [[66, -10], [66, 10], [58, 14], [-102, 14], [-110, 11.5], [-110, -11.5], [-102, -14], [58, -14]],
  island: [[34, 24, 24.5, 13.8, 2.0, 1]],
  masts: [[30, 30, 13.8]],
  turrets: [...level('88:2/102', 12.6, 16), ...level('44,13.8:2/102 -62,13.8:2/102b', 13.2, 16), ...level('-108:2/102b', 9.5, 16)],
});
N['furious'].hullOutline = hullOf([[117, 12.3, 0.3], [104, 12.3, 6.5], [84, 12.4, 11], [67, 12.5, 13.4], [65, 16, 13.55], [-90, 16, 13.55], [-104, 15.8, 11.5], [-111, 15.5, 7]]);

// Zuiho (as in 1942): the converted submarine tender - a flush flight deck with no island, the bridge under its forward
// lip, the funnel curving down and out on the starboard side amidships, four twin 12.7 cm mounts on sponsons, two a side
// (205.5 m overall, 18.2 m beam; flight deck 180 x 23 m).
N['zuiho'] = carrier({
  cls: 'carrier', L: 196, B: 18.2, deck: 12.5, shift: 2,
  plan: [[78, -8], [78, 8], [70, 11.5], [-96, 11.5], [-102, 10], [-102, -10], [-96, -11.5], [70, -11.5]],
  island: [],
  turrets: level('56,11:2/127 -50,11:2/127b', 10, 11.5),
  more: { bodies: [blockOf(61, 51, 8.5, 10, 2.0, 0, 0, 11), blockOf(-45, -55, 8.5, 10, 2.0, 0, 0, 11)] },
});
N['zuiho'].oneSide!.push(blockOf(4, -3, 4.5, 9.5, 2.2, 0, 0, 10.4), blockOf(3, -2, 4.5, 6.2, 1.8, 0, 0, 12.6));

// World of Warships carriers that drew Colossus (2026-12, third round): sizes and armament published (named at each);
// deck outline, island, mast and gun places measured on the local game models for proportions only (never shipped).

// Saipan (CVL-48, as built 1946): the light carrier on the Baltimore cruiser's hull - the flight deck ending well short
// of the bow, a compact island forward of amidships on the starboard edge with its tall pole mast (no funnels out over
// the side as on the Independence class), five quadruple and eleven twin 40 mm in galleries along both deck edges and
// at bow and stern (208.3 m overall, 202 m on the waterline, 23.4 m beam, 35 m over the deck; flight deck 180 m usable).
N['saipan'] = carrier({
  cls: 'carrier', L: 202, B: 23.4, deck: 14, shift: -1,
  plan: [[87, -8], [87, 8], [78, 15], [-98, 16], [-104.5, 14.6], [-104.5, -14.6], [-98, -16], [78, -15]],
  island: [[34, 15, 19.5, 13, 3.5, 1], [29, 22, 25.5, 13, 1.9, 1], [30.5, 20, 33.5, 13, 2.4, 1]],
  masts: [[25.5, 28, 13]],
  turrets: [
    ...level('93:4/40s -105:4/40bs', 9.5, 13),
    ...level('63,-16.5:4/40so -36,-16.5:4/40bso -78,16:4/40bso', 11.5, 13),
    ...level('72,-16:2/40so 51,-16.5:2/40so 9,-16.5:2/40so -18,-16.5:2/40bso -48,-16.3:2/40bso -81,-16.5:2/40bso', 11.5, 13),
    ...level('2,16.5:2/40so -18,16.5:2/40bso -39,16.5:2/40bso -66,16:2/40bso -93,15.8:2/40bso', 11.5, 13),
  ],
});

// Weser (1942-43): the heavy cruiser Seydlitz (Admiral Hipper class) cut down for conversion - a 200 x 30 m flight deck
// over the whole hull, the long island on the starboard side carrying the cruiser's big funnel and the tall tubular mast
// at its fore end, five twin 10.5 cm mounts on sponsons below the deck edge (a pair aft, three to port opposite the
// island), twin 3.7 cm beside them (210 m overall, 21.8 m beam over the hull; English Wikipedia, German cruiser Seydlitz).
N['weser'] = carrier({
  cls: 'carrier', L: 200, B: 21.8, deck: 13.5, shift: -2.6,
  plan: [[87, -8], [87, 8], [78, 12.5], [50, 15], [-60, 15.5], [-90, 13], [-112, 11.2], [-114.5, 8], [-114.5, -8], [-112, -11.2], [-90, -13], [-60, -15.5], [50, -15], [78, -12.5]],
  island: [[40, -7, 28, 12.5, 4.2, 1], [36, 1, 35, 11.8, 2.8, 1], [33, 15, 44, 12, 3.4, 2]],
  masts: [[29.7, 46, 11]],
  turrets: [
    ...level('-65,15:2/105 -12,-15.8:2/105o 30,-15.6:2/105o 52,-15:2/105o', 9.5, 12.5),
    ...level('-75,14.6:2/37s -51,15.2:2/37s', 10, 12.5),
  ],
});

// Rhein (1942 design): the small fleet carrier Germany meant to build in series - a diesel hull with no funnel, a flush
// flight deck tapering to both ends over the whole length (the 170 m minimum the design asked for and more), a long
// low island on the starboard side with a pole mast at each end, two twin 10.5 cm on sponsons either side aft and four
// twin 3.7 cm (armament as World of Warships lists it; 180 m overall, about 23 m beam, measured on the game's model -
// the design's own figures are not published).
N['rhein'] = carrier({
  cls: 'carrier', L: 172, B: 23, deck: 11,
  plan: [[90.5, -4], [90.5, 4], [72, 7.6], [48, 10.1], [30, 12], [-50, 12.5], [-66, 11.2], [-84, 8.8], [-89.6, 5], [-89.6, -5], [-84, -8.8], [-66, -11.2], [-50, -12.5], [30, -12], [48, -10.1], [72, -7.6]],
  island: [[19, -22, 18.5, 10, 3.9, 1], [15, -19, 22.5, 9.8, 3, 1]],
  masts: [[14.8, 18, 9.6], [-15.5, 18, 9.6]],
  turrets: [
    ...level('-39,15:2/105', 9.4, 10),
    ...level('6,-14.2:2/37so -15,-14.2:2/37so 15,-13:2/37so 3,14.6:2/37so', 9.5, 10),
  ],
});

// Every surface ship's raised guns stand on barbettes from the deck (the classes above and the hand-built ones alike).
for (const spec of Object.values(N)) {
  if (spec.hull === 'submarine' || spec.hull === 'carrier' || !spec.turrets?.length) continue;
  const top = (spec.hullOutline ?? defaultHull(spec)).top;
  const more = barbettes(spec.turrets, (x) => lerpPoly(top, x), spec.freeboard);
  if (more.length) spec.oneSide = [...(spec.oneSide ?? []), ...more];
}

/** War Thunder coastal and escort ships that had no figure, mapped to their class (from the public wiki's vehicle lists); boats of one look share a figure. */
const ALIASES: Record<string, string> = {
  'germ_kanonenboot_k4_lorelei': 'lorelei-k4',
  'germ_kanonenboot_k2': 'kanonenboot-k',
  'uk_egret_class': 'egret-sloop',
  'uk_minelayer_abdiel_class_abdiel': 'abdiel',
  'jp_minelayer_tsugaru': 'tsugaru',
  'us_pt6': 'higgins-78',
  'us_elco_77ft_pt20': 'elco-77',
  'us_nasty_ptf': 'nasty-ptf',
  'us_huckins_78ft_pt95': 'huckins-78',
  'us_pt3': 'pt-3',
  'us_elco_80ft_pt_boat': 'elco-80',
  'us_pc_451': 'pc-subchaser',
  'us_higgins_78ft_pt71': 'higgins-78',
  'us_sc_497': 'sc-497',
  'us_pc_466_carmi': 'pc-subchaser',
  'us_huckins_78ft_pt262': 'huckins-78',
  'us_elco_80ft_pt174': 'elco-80',
  'us_elco_80ft_pt109_boat': 'elco-80',
  'us_elco_80ft_pt_boat_mod01': 'elco-80',
  'us_higgins_78ft_pt625': 'higgins-78',
  'us_pgm_59_class': 'pgm-39',
  'us_elco_80ft_pt_boat_mod02': 'elco-80',
  'us_elco_77ft_pt59': 'elco-77',
  'us_lcm_zippo': 'lcm-zippo',
  'us_higgins_78ft_pt658': 'higgins-78',
  'us_elco_80ft_pt_boat_thunderbolt': 'elco-80',
  'us_flagstaff_pgh1': 'flagstaff-pgh',
  'us_tucumcari_pgh2': 'tucumcari-pgh',
  'us_ashville_class': 'asheville-pg',
  'us_pgm_9_class': 'pgm-9',
  'us_pt812': 'pt-810',
  'us_admirable_class': 'admirable-am',
  'us_pt811': 'pt-810',
  'us_ashville_class_douglas': 'asheville-pg',
  'us_pt810': 'pt-810',
  'us_lcs_l_3': 'lcs-l3',
  'us_cyclone_class_cyclone': 'cyclone-pc',
  'us_frigate_tacoma': 'tacoma-pf',
  'us_frigate_buckley_class_coolbaugh': 'buckley-de',
  'us_frigate_dealey': 'dealey-de',
  'germ_ls_class': 'ls-boat',
  'germ_rboot_r41': 'r-boot',
  'germ_s38': 's-38',
  'germ_ls4_class': 'ls-boat',
  'germ_km5': 'km-boat',
  'germ_s38b': 's-38',
  'germ_rboot_r130': 'r-boot',
  'germ_s30_s61': 's-30',
  'germ_rboot_r301': 'r-301',
  'germ_s_100_class': 'schnellboot',
  'germ_rboot_r310': 'r-301',
  'germ_s_100_s_174_class': 'schnellboot',
  'germ_sf40_schwere_flakkampffaehre': 'siebel-ferry',
  'germ_vs10_hydrofoil': 'vs-10',
  'germ_pr_131': 'libelle',
  'germ_sf40_leichte_flakkampffaehre': 'siebel-ferry',
  'germ_s_100_s204_lang': 'schnellboot',
  'germ_s_700_s_706': 's-700',
  'germ_vs8_hydrofoil': 'vs-8',
  'germ_s_700_s_701': 's-700',
  'germ_mz_1': 'artilleriefahrprahm',
  'germ_artilleriefahrprahm_typ_d1': 'artilleriefahrprahm',
  'germ_rdm242': 'flusi',
  'germ_minelayer_drache': 'drache',
  'germ_artilleriefahrprahm_typ_d3': 'artilleriefahrprahm',
  'germ_schutze_class': 'schutze-340',
  'germ_escort_typem1935': 'm1935-minesweeper',
  'germ_kondor2_class': 'kondor-ii',
  'germ_escort_typem1943': 'm1943-minesweeper',
  'germ_frigate_koln_lubeck': 'koln-frigate',
  'germ_skr_pr50_karl_marx': 'riga-frigate',
  'germ_type143_albatros': 'type-143-fac',
  'germ_type140_jaguar': 'jaguar-type-140',
  'germ_pr1331': 'parchim',
  'germ_pr_206': 'project-206',
  'germ_frigate_koln': 'koln-frigate',
  'germ_type152_hugin': 'nasty-ptf',
  'germ_type153_pfeil': 'brave-fpb',
  'germ_type143_bussard': 'type-143-fac',
  'ussr_g5_mtb': 'g-5-torpedo-boat',
  'ussr_mo_4': 'mo-4',
  'ussr_d3_tk126': 'd-3',
  'ussr_d3': 'd-3',
  'ussr_od_200': 'od-200',
  'ussr_pr_103_sm4': 'project-183',
  'ussr_g5_mtb_shvak': 'g-5-torpedo-boat',
  'ussr_g5_rct': 'g-5-torpedo-boat',
  'ussr_ya_5m': 'km-boat', // 18.7 x 3.56 m Yaroslavets motor boat (Navypedia): a small launch, not an 11 m speedboat
  'ussr_mpk_163': 'pr-122',
  'ussr_mpk_122a': 'pr-122',
  'ussr_pr253l': 'pr-253l',
  'ussr_pr_123bis': 'komsomolets',
  'ussr_1124_art': 'gunboat-1124',
  'ussr_pr_123k': 'komsomolets',
  'ussr_pr_123k_hydrofoils': 'komsomolets-foil',
  'ussr_1124_rct': 'gunboat-1124-mrls',
  'ussr_pr_1204': 'shmel',
  'ussr_mpk_122bis': 'pr-122',
  'ussr_pr_1204_late': 'shmel',
  'ussr_1124_ack': 'gunboat-1124',
  'ussr_pr_191': 'pr-191',
  'ussr_fugas_t1_strela': 'fugas',
  'ussr_pr_191m': 'pr-191',
  'ussr_pr_183_egypt_bm_21': 'project-183',
  'ussr_mbk_161_1943': 'mbk-161',
  'ussr_bmo': 'mo-4',
  'ussr_skr_groza_1943': 'uragan',
  'ussr_mkl_186': 'mbk-186',
  'ussr_pr_183': 'project-183',
  'ussr_mpk_201m': 'so-1',
  'ussr_mbk_161_1944': 'mbk-161',
  'ussr_mpk_204': 'poti',
  'ussr_mkl_186_mk85': 'mbk-186',
  'ussr_mpk_201k': 'so-1',
  'ussr_skr_pr50plo_rosomacha': 'riga-frigate',
  'ussr_mpk_pr12412p': 'pauk',
  'ussr_pr_206': 'project-206',
  'ussr_skr_pr50_jenot': 'riga-frigate',
  'ussr_mpk_pr12412': 'pauk',
  'ussr_pr_206m': 'project-206m',
  'ussr_mpk_pr1331m': 'parchim',
  'ussr_mpk_pr11451': 'mukha',
  'ussr_skr_pr159': 'petya',
  'ussr_mpk_pr_1124': 'grisha',
  'ussr_skr_pr35': 'mirka',
  'ussr_pr_205pe_k225': 'osa-missile-boat',
  'uk_mtb_1series': 'bpb-60',
  'uk_mtb_vosper_1series': 'vosper-mtb',
  'uk_mtb35_vosper': 'vosper-mtb',
  'uk_mtb_vosper_2series': 'vosper-mtb',
  'uk_fairmile_a_ml100': 'fairmile-a',
  'uk_hdml_ml1383': 'hdml',
  'uk_70ft_mgb': 'bpb-71',
  'uk_mtb_2series': 'bpb-60',
  'uk_73ft_vosper_type1': 'vosper-mtb',
  'uk_isles_class_trawler': 'isles-trawler',
  'uk_fairmile_b_ml345': 'fairmile-b',
  'uk_flower_class': 'flower-corvette',
  'uk_dark_class': 'dark-class',
  'uk_73ft_vosper_type2': 'vosper-mtb',
  'uk_71ft_mgb': 'bpb-71',
  'uk_71ft_mtb460': 'bpb-71',
  'uk_fairmile_c': 'fairmile-c',
  'uk_dark_class_mtb': 'dark-class',
  'uk_fairmile_lcs_l_h_mk2': 'lcs-l2',
  'uk_fairmile_d_617_632': 'fairmile-d',
  'uk_fairmile_d_601_616': 'fairmile-d',
  'uk_gay_class_archer': 'dark-class',
  'uk_higgins_78ft_mtb422': 'higgins-78',
  'uk_fairmile_d_5001_5029': 'fairmile-d',
  'uk_dark_class_mtb_td': 'dark-class',
  'uk_sgb_309': 'sgb',
  'uk_fairmile_d_697_800': 'fairmile-d',
  'uk_attack_class_arrow': 'attack-pb',
  'uk_sgb_304': 'sgb',
  'uk_fremantle_class': 'fremantle-pb',
  'uk_fairmile_c_332': 'fairmile-c',
  'uk_corvette_orla': 'peacock-pc',
  'uk_frigate_river': 'river-frigate',
  'uk_frigate_whitby': 'whitby-type-12',
  'uk_brave_borderer': 'brave-fpb',
  'uk_frigate_whitby_blackpool': 'whitby-type-12',
  'uk_destroyer_restigouche_class_terranova': 'restigouche',
  'uk_corvette_peacock': 'peacock-pc',
  'uk_frigate_leopard': 'leopard-type-41',
  'jp_t14_class': 't-14-boat',
  'jp_type_t1_1941': 'mas-boat',
  'jp_t14_class_mod02': 't-14-boat',
  'jp_abtei_pr1': 'ab-tei',
  'jp_type5_escortboat': 'type-5-escort-boat',
  'jp_t14_class_mod01': 't-14-boat',
  'jp_ujishima_msc': 'ujishima-msc',
  'jp_abtei_pr4': 'ab-tei',
  'jp_karotei_type2': 'mas-boat',
  'jp_type38_1944': 'mas-boat',
  'jp_sehatei_mod1': 'mas-boat',
  'jp_type1_pt2': 'pt-810',
  'jp_kusen_tei_13_1942': 'kusentei',
  'jp_karotei_type4': 'mas-boat',
  'jp_kusen_tei_13_1944': 'kusentei',
  'jp_no1_ch2': 'ch-1',
  'jp_t51b': 't-51-boat',
  'jp_no4_ch8': 'ch-4',
  'jp_pc301_kari_class': 'kari-pc',
  'jp_type7_pt808': 'pt-810',
  'jp_type9_pt809': 'pt-810',
  'jp_t51a': 't-51-boat',
  'jp_type_11_pt_15': 'pt-11',
  'jp_escort_chikugo_class': 'chikugo-de',
  'jp_escort_ikazuchi_class': 'ikazuchi-de',
  'jp_escort_akebono_class': 'akebono-de',
  'jp_pg02': 'sparviero',
  'jp_escort_hiburi_class_syonan': 'hiburi-kaibokan',
  'jp_destroyer_isuzu': 'isuzu-de',
  'jp_yuri_class_asagao': 'lcs-l3',
  'jp_destroyer_ayanami': 'ayanami-dd',
  'jp_destroyer_chidori': 'chidori-tb',
  'jp_escort_hiburi_class_shisaka': 'hiburi-kaibokan',
  'it_mas_classe500_3_1944': 'mas-boat',
  'it_mas_classe500_3': 'mas-boat',
  'it_vas_baglietto_68t_1serie': 'vas',
  'it_mas_classe429': 'mas-boat',
  'it_mas_classe500_4': 'mas-boat',
  'it_ms15_1a': 'ms-crda',
  'it_ms53_2a': 'ms-crda',
  'it_mas_stefano_turr': 'ms-crda', // 32 m, 64 t experimental MTB of 1937 (Navypedia): the 60 t CRDA boats' size, not a MAS
  'it_mas441': 'mas-boat',
  'it_a1_vosper': 'vosper-mtb',
  'it_ms471_1a': 'ms-crda',
  'it_ms473_2a': 'ms-crda',
  'it_ms444': 'ms-crda',
  'it_mc_485': 'mc-gunboat',
  'it_mc490_folgore': 'freccia-fpb', // Lampo-era fast attack craft, Freccia's size
  'it_ms473_2a_art': 'mc-gunboat',
  'it_mc492_baleno': 'freccia-fpb',
  'it_gabbiano_class': 'gabbiano-corvette',
  'it_gabbiano_class_c16': 'gabbiano-corvette',
  'it_p493_freccia': 'freccia-fpb',
  'it_p420_sparviero': 'sparviero',
  'it_alano_9851': 'lcs-l3',
  'it_ciclone_class_ghibli': 'ciclone-tb',
  'it_cassiopea_p401': 'cassiopea-opv',
  'it_albatros_class_f543': 'albatros-corvette',
  'it_p494_saetta': 'saetta-fpb',
  'it_albatros_class_f544': 'albatros-corvette',
  'fr_vtb8': 'vtb-boat',
  'fr_vtb11': 'vtb-boat',
  'fr_vtb14': 'vtb-boat',
  'fr_vtb13': 'vtb-boat',
  'fr_vtb12_mod': 'vtb-boat',
  'fr_lcm_monitor': 'lcm-monitor',
  'fr_vtb18': 'vtb-boat',
  'fr_vtb10': 'vtb-boat',
  'fr_vtb9': 'vtb-boat',
  'fr_type40k_vedette': 'vtb-boat',
  'fr_mtb96_vosper': 'vosper-mtb',
  'fr_flower_class_aconit': 'flower-corvette',
  'fr_lcg_m_l9059': 'lcg-m',
  'fr_arras_class_arras': 'arras-aviso',
  'fr_marne_class_marne': 'arras-aviso',
  'fr_arras_class_amiens': 'arras-aviso',
  'fr_trident_class_glaive_p671': 'trident-pc',
  'fr_marne_class_aisne': 'arras-aviso',
  'fr_vlt1': 'vlt-boat',
  'fr_elan_class_commandant_domine': 'aviso-elan',
  'fr_frigate_croix_de_lorraine_class_la_surprise': 'river-frigate',
  'fr_vlt2': 'vlt-boat',
  'fr_frigate_corse_class_corse': 'le-corse-e50',
  'fr_p730_combattante': 'la-combattante',
  'fr_frigate_corse_class_brestois': 'le-corse-e50',
  // The 1950s Adroit-class coastal escorts (L'Intrépide, 53 m): the size and layout of the US PC-461 sub-chaser.
  'fr_adroit_class': 'pc-subchaser',
  // Mission, AI and target ships (scripted or story units, models without or with fewer guns) drawn by their class, or by
  // the nearest figure of their kind and size where the class has none: a carrier as a carrier, never a destroyer.
  'germ_bb_tirpitz': 'bismarck-battleship',
  'ijn_bb_yamato': 'yamato',
  'ijn_bb_yamato_story': 'yamato',
  'ijn_bb_nagato': 'nagato',
  'ijn_bb_nagato_story': 'nagato',
  'uss_bb_arizona': 'pennsylvania',
  'uss_bb_arizona_story': 'pennsylvania',
  'ijn_ca_myoko': 'myoko',
  'ijn_ca_nagara': 'nagara',
  'uss_brooklyn': 'brooklyn',
  'uss_ca_sanfrancisco': 'new-orleans',
  'hms_leander': 'leander',
  'hms_leander_noguns': 'leander',
  'germ_dd_z28': 'type-1936a',
  'germ_dd_z28_noguns': 'type-1936a',
  'ijn_dd_shiratsuyu': 'shiratsuyu',
  'ijn_dd_shiratsuyu_light': 'shiratsuyu',
  'ijn_dd_shiratsuyu_noguns': 'shiratsuyu',
  'uss_dd_georgetown': 'clemson',
  'uss_dd_sims': 'bagley',
  'uss_dd_sims_guns': 'bagley',
  'uss_dd_sims_noguns': 'bagley',
  'uss_dd_sims_test': 'bagley',
  'uss_dd_sims_test_gun_main': 'bagley',
  'uss_dd_sims_test_gun_sec': 'bagley',
  'uss_dd_versus': 'fletcher',
  'uss_dd_versus_less_weapon': 'fletcher',
  'ussr_destroyer_rckt_pr956': 'sovremenny',
  'us_cruiser_rckt_california': 'ticonderoga',
  'jp_aircraftcarrier_shokaku': 'shokaku',
  'jp_aircraftcarrier_shokaku_ai': 'shokaku',
  'ijn_cv_zuikaku': 'shokaku',
  'ijn_cv_zuikaku_story': 'shokaku',
  'ijn_cv_akagi': 'akagi',
  'ijn_cv_akagi_story': 'akagi',
  'ijn_cv_hiryu': 'hiryu',
  'ijn_cv_hiryu_story': 'hiryu',
  'ijn_cv_soryu': 'soryu',
  'ijn_cv_soryu_story': 'soryu',
  'ijn_cv_soryu_immortal': 'soryu',
  'ijn_cvl_ryujo': 'ryujo',
  'uss_cv_enterprise': 'yorktown',
  'uss_cv_enterprise_story': 'yorktown',
  'uss_cv_wasp': 'wasp-cv7',
  'uss_cv_wasp_story': 'wasp-cv7',
  'uss_cv_immortal': 'yorktown',
  'uss_cv_lexington': 'lexington-cv2',
  'uss_cv_lexington_story': 'lexington-cv2',
  'hms_cv_illustrious': 'illustrious-1940',
  'ital_cv_aquila': 'yorktown',
  'us_aircraftcarrier_enterprise': 'yorktown',
  'us_aircraftcarrier_enterprise_ai': 'yorktown',
  'us_aircraftcarrier_saratoga': 'saratoga-cv3',
  'us_aircraftcarrier_saratoga_ai': 'saratoga-cv3',
  'us_aircraftcarrier_lexington': 'essex',
  'us_aircraftcarrier_lexington_ai': 'essex',
  'uk_aircraftcarrier_illustrious': 'illustrious-1940',
  'uk_aircraftcarrier_illustrious_ai': 'illustrious-1940',
  'uk_aircraftcarrier_ark_royal': 'ark-royal-r09',
  'uk_aircraftcarrier_ark_royal_ai': 'ark-royal-r09',
  'fr_aircraftcarrier_foch': 'clemenceau',
  'fr_aircraftcarrier_foch_ai': 'clemenceau',
  'ussr_aircraftcarrier_admiral_kuznetsov': 'kuznetsov',
  'ussr_aircraftcarrier_admiral_kuznetsov_ai': 'kuznetsov',
  'ussr_aircraftcarrier_baku': 'baku',
  'ussr_aircraftcarrier_baku_ai': 'baku',
  'germ_cargo_ship_goldenfels': 'goldenfels',
  'germ_cargo_ship_goldenfels_ec': 'goldenfels',
  'hms_cargo_ship': 'cargo-ship',
  'ijn_cargo_ship': 'cargo-ship',
  'ijn_cargo_ship_heavy': 'cargo-ship',
  'uss_cargo_ship': 'cargo-ship',
  'jp_cargo_ship_kashino': 'cargo-ship',
  'jp_cargo_ship_kashino_ec': 'cargo-ship',
  'uk_cargo_ship_liberty': 'liberty-ship',
  'uk_cargo_ship_liberty_ec': 'liberty-ship',
  'us_cargo_ship_liberty': 'liberty-ship',
  'us_cargo_ship_liberty_damaged': 'liberty-ship',
  'us_cargo_ship_liberty_ec': 'liberty-ship',
  'ussr_cargo_ship_liberty': 'liberty-ship',
  'uss_lst': 'lst-mk2',
  'uss_lst_heavy': 'lst-mk2',
  'uss_lst_includes': 'lst-mk2',
  'uss_lcvp': 'lcvp-landing-craft',
  'uss_lcvp_includes': 'lcvp-landing-craft',
  'uss_lcvp_lite': 'lcvp-landing-craft',
  'ijn_lcvp': 'daihatsu',
  'ijn_lcvp_lite': 'daihatsu',
  'jp_daihatsu_landing_craft': 'daihatsu',
  'uss_pt_109': 'elco-80',
  'uss_pt_109_lite': 'elco-80',
  'ussr_tb_g5': 'g-5-torpedo-boat',
  'ussr_tb_g5_lite': 'g-5-torpedo-boat',
  'jp_cruiser_takao': 'takao',
  'fr_destroyer_le_hardi_class_le_hardi': 'le-hardi',
  'it_destroyer_audace': 'audace',
  'uk_cruiser_danae_class': 'danae',
  'us_erie_class': 'erie',
  'us_pce_842_class': 'pce-842',
  'fr_l990_monitor': 'l-990',
  'fr_vc1': 'vc-1',
  'germ_sub_type_21': 'type-xxi',
  'us_sub_tang': 'tang',
  // USS Halsey (DDG-97): an Arleigh Burke Flight IIA.
  'us_destroyer_halsey': 'arleigh-burke',
  'cn_destroyer_type052d': 'type-052c', // nearest: the 052C's hull and superstructure with the four array faces
};

export const SHIP_CLASSES: SpecSet = { naval: N, aliases: ALIASES };

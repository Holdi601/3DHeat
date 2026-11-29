/**
 * War Thunder's own numbers for its weapons, as the converter's ranges
 * catalogue (`heat3d-wt-ranges`, `ranges.json` version 1) reads them from the
 * user's install: every shell's muzzle speed, mass, calibres, drag, its
 * penetration table (`armorPower`, mm at 0 degrees by distance) or de Marre
 * coefficients, its flight distance; each weapon's reach; and, where the
 * catalogue carries them (`units[].mainGun`, a later converter), the main
 * gun's rate of fire and turret drive. Nothing here is copied from the game:
 * the file stays on the user's machine.
 */

export interface WtShell {
  name: string;
  ammoType: string;
  /** Muzzle speed m/s. */
  speed?: number;
  mass?: number;
  /** mm. */
  caliber?: number;
  ballisticCaliber?: number;
  Cx?: number;
  explosiveMass?: number;
  maxDistance?: number;
  /** [distance m, mm] at 0 degrees, ascending. */
  armorPower?: [number, number][];
  demarre?: { k: number; speed: number; mass: number; caliber: number };
}

export interface WtWeapon {
  id: string;
  cls: string;
  name: string;
  range: [number, number, number];
  labels: string[];
  shells: WtShell[];
}

/** A vehicle's main gun and turret drive, from its unit file. */
export interface WtGun {
  /** Shots a second before crew skills (1 / base reload s). */
  shotFreq?: number;
  /** Turret traverse and gun elevation, degrees a second before crew skills and modifications. */
  speedYaw?: number;
  speedPitch?: number;
  /** The smallest reload multiplier its ammunition racks give (ready racks below 1). */
  reloadMultMin?: number;
  autoLoader?: boolean;
}

export interface WtGameData {
  shells: Map<string, WtShell>;
  weapons: WtWeapon[];
  /** Weapon by any of its labels (lower case). */
  weaponByLabel: Map<string, WtWeapon>;
  /** Vehicle id (lower case) -> its weapons. */
  unitWeapons: Map<string, WtWeapon[]>;
  guns: Map<string, WtGun>;
  /** Shaped-charge rounds (HEAT, HEAT-FS, ATGMs) by name (lower case): penetration in mm, the same at any range. */
  heat: Map<string, number>;
  built: string;
}

interface RawCatalogue {
  version?: number;
  built?: string;
  weapons?: { id: string; cls: string; name: string; range: [number, number, number]; labels?: string[]; detail?: { shells?: WtShell[] } }[];
  units?: { names: string[]; weapons: string[]; mainGun?: WtGun }[];
}

/** The catalogue as read; null when it is not one. `guns` adds or overrides per-vehicle gun data. */
export function wtGameData(raw: unknown, guns?: Record<string, WtGun>, heat?: Record<string, { mm: number; type?: string }>): WtGameData | null {
  const r = raw as RawCatalogue;
  if (!r || !Array.isArray(r.weapons)) return null;
  const shells = new Map<string, WtShell>();
  const weapons: WtWeapon[] = [];
  const weaponByLabel = new Map<string, WtWeapon>();
  const byId = new Map<string, WtWeapon>();
  for (const w of r.weapons) {
    const ws: WtWeapon = { id: w.id, cls: w.cls, name: w.name, range: w.range, labels: w.labels ?? [], shells: w.detail?.shells ?? [] };
    weapons.push(ws);
    byId.set(w.id, ws);
    for (const l of ws.labels) if (!weaponByLabel.has(l.toLowerCase())) weaponByLabel.set(l.toLowerCase(), ws);
    for (const s of ws.shells) if (s.name && !shells.has(s.name.toLowerCase())) shells.set(s.name.toLowerCase(), s);
  }
  const unitWeapons = new Map<string, WtWeapon[]>();
  const gunMap = new Map<string, WtGun>();
  for (const u of r.units ?? []) {
    const list = u.weapons.map((id) => byId.get(id)).filter((w): w is WtWeapon => !!w);
    for (const n of u.names) {
      unitWeapons.set(n.toLowerCase(), list);
      if (u.mainGun) gunMap.set(n.toLowerCase(), u.mainGun);
    }
  }
  for (const [k, g] of Object.entries(guns ?? {})) gunMap.set(k.toLowerCase(), { ...gunMap.get(k.toLowerCase()), ...g });
  const heatMap = new Map<string, number>();
  for (const [k, h] of Object.entries(heat ?? {})) if (h && h.mm > 0 && !/hesh|he_/i.test(h.type ?? '')) heatMap.set(k.toLowerCase(), h.mm);
  return { shells, weapons, weaponByLabel, unitWeapons, guns: gunMap, heat: heatMap, built: r.built ?? '' };
}

/** Kinetic rounds whose penetration the tables give; chemical ones (HEAT, HESH, HE, missiles) are left out. */
export const KINETIC = /^(APFSDS|APDS|APCR|APCBC|APBC|APHEBC|APHE|APC|AP)$/;

/** Drag constant k (1/m) of dv/ds = -k v, as the converter's drag model (`arsenal.impact_speed`). */
function dragK(s: WtShell): number | null {
  const cal = (s.ballisticCaliber ?? s.caliber) as number | undefined;
  if (!s.speed || !s.mass || !cal) return null;
  const area = Math.PI * (cal / 2000) ** 2;
  return (1.225 * (s.Cx ?? 0.35) * area) / (2 * s.mass);
}

/** Speed (m/s) at `distance` m by the drag model; NaN without the data. */
export function speedAt(s: WtShell, distance: number): number {
  const k = dragK(s);
  return k === null ? NaN : s.speed! * Math.exp(-k * Math.max(0, distance));
}

/** Time of flight (s) to `distance` m by the drag model (flat path); NaN without the data. */
export function flightTime(s: WtShell, distance: number): number {
  const k = dragK(s);
  if (k === null) return NaN;
  const d = Math.max(0, distance);
  return k > 1e-9 ? (Math.exp(k * d) - 1) / (k * s.speed!) : d / s.speed!;
}

/**
 * Penetration (mm, 0 degrees) at `distance` m: the game's own table where the shell has one, else de Marre at the
 * speed the drag model gives (the formula as commonly published for the game: `(v/1900)^1.43 * m^0.71 / (d/100)^1.07
 * * 100 * k`, d the calibre in mm); NaN where neither is known or the round is not kinetic.
 */
export function penetrationAt(s: WtShell, distance: number): number {
  if (!KINETIC.test(s.ammoType)) return NaN;
  const t = s.armorPower;
  if (t && t.length >= 2 && t.some(([, mm]) => mm > 20)) {
    if (distance <= t[0][0]) return t[0][1];
    for (let i = 1; i < t.length; i++)
      if (distance <= t[i][0]) {
        const f = (distance - t[i - 1][0]) / (t[i][0] - t[i - 1][0]);
        return t[i - 1][1] + (t[i][1] - t[i - 1][1]) * f;
      }
    return t[t.length - 1][1];
  }
  const dm = s.demarre;
  const cal = s.ballisticCaliber ?? s.caliber;
  if (!dm || !s.mass || !cal) return NaN;
  const v = speedAt(s, distance);
  if (!(v > 0)) return NaN;
  // A bursting charge weakens the body (the share of filler).
  const fill = s.explosiveMass && s.mass ? s.explosiveMass / s.mass : 0;
  const filler = fill < 0.0065 ? 1 : fill < 0.016 ? 0.93 : fill < 0.02 ? 0.9 : fill < 0.03 ? 0.85 : fill < 0.04 ? 0.75 : 0.65;
  return (v / 1900) ** dm.speed * s.mass ** dm.mass / (cal / 100) ** dm.caliber * 100 * dm.k * filler;
}

/** A weapon's farthest reach (m): its shells' flight distance, else the catalogue's most range. */
export function reachOf(w: WtWeapon): number {
  const shell = Math.max(0, ...w.shells.map((s) => s.maxDistance ?? 0));
  return shell > 0 ? shell : w.range[2];
}

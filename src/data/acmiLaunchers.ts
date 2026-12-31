/**
 * Who fired a Tacview recording's weapons, and who is a player: Tacview names neither. Used by the converter
 * (tools/acmi-to-parquet.mjs, run by Node as it is: no imports) and by the load of a recording as it was written
 * (`acmiTableNearMisses.ts`).
 */

/** What a weapon is by its Tacview type (a decoy is not one: it is dropped, not aimed). */
const WEAPON = /(^|\+)(Weapon|Missile|Rocket|Bomb|Torpedo|Projectile|Shell|Bullet|Grenade)(\+|$)/i;
/** What is no one's: decoys, debris, map objects. */
const NO_ONE = /Decoy|Flare|Chaff|Shrapnel|Debris|Container|Bullseye|Navaid|Waypoint|Misc|Aerodrome|FARP/i;
/** How far (m) and how long (s) from a weapon's first sample its launcher may have been. */
const LAUNCH_REACH_M = 1500;
const LAUNCH_WINDOW_S = 3;
/** How near (m) a unit not sampled within the window must be. */
const STILL_REACH_M = 400;
const CELL_M = 2000;

/** An object's properties by name, as the recording writes them. */
export interface Props {
  get(key: string): string | undefined;
}

/** An object's side: its colour, else its coalition. */
export const sideOf = (p: Props): string => (p.get('Color') || p.get('Coalition') || '').toLowerCase();

interface Seen {
  id: string;
  x: number;
  y: number;
  alt: number;
  t: number;
  label: string;
  actor: string;
  side: string;
  cell?: string;
}

export interface Launcher {
  actor: string;
  /** The launcher's label, '' for none known. */
  launcher: string;
  id: string | null;
}

/**
 * Player or AI for every row, and a weapon's launcher.
 * A DCS AI's pilot is its group's name with a number ("Senaki-patrol-Cap-01")
 * or its own name; a player's is the player's. A weapon is given to the unit
 * of its own side nearest where it appeared, within a few seconds and 1.5 km (each unit's
 * last place kept in 2 km cells), and is that unit's player or AI.
 */
export class Launchers {
  private readonly units = new Map<string, Seen>();
  private readonly cells = new Map<string, Set<string>>();
  private readonly weapons = new Map<string, Launcher>();

  static actorOf(p: Props): 'ai' | 'player' {
    const pilot = (p.get('Pilot') ?? '').trim();
    if (!pilot) return 'ai';
    // Ships and fixed objects are the mission's, whatever their pilot field says ("Blue Stennis").
    if (/(^|\+)(Sea|Watercraft|Static|Building|Bullseye)(\+|$)/i.test(p.get('Type') ?? '')) return 'ai';
    const g = (p.get('Group') ?? '').trim().toLowerCase();
    const pl = pilot.toLowerCase();
    if ((g && pl.startsWith(g)) || pl === (p.get('Name') ?? '').trim().toLowerCase()) return 'ai';
    return 'player';
  }

  row(row: { id: string; event: string; alt: number }, p: Props, label: string, x: number, y: number, t: number): Launcher {
    if (!row.id) return { actor: '', launcher: '', id: null };
    const type = p.get('Type') ?? '';
    if (WEAPON.test(type)) {
      let w = this.weapons.get(row.id);
      if (!w) {
        w = this.nearest(x, y, row.alt, t, sideOf(p)) ?? { launcher: '', actor: '', id: null };
        this.weapons.set(row.id, w);
      }
      if (row.event === 'Removed') this.weapons.delete(row.id);
      return w;
    }
    const actor = NO_ONE.test(type) ? '' : Launchers.actorOf(p);
    if (row.event === 'Removed') this.forget(row.id);
    else if (actor && Number.isFinite(x) && Number.isFinite(y)) this.place(row.id, { id: row.id, x, y, alt: Number.isFinite(row.alt) ? row.alt : 0, t, label, actor, side: sideOf(p) });
    return { actor, launcher: '', id: null };
  }

  private place(id: string, u: Seen): void {
    const cell = `${Math.floor(u.x / CELL_M)},${Math.floor(u.y / CELL_M)}`;
    const old = this.units.get(id);
    if (old && old.cell !== cell) this.cells.get(old.cell!)?.delete(id);
    if (!old || old.cell !== cell) {
      let c = this.cells.get(cell);
      if (!c) this.cells.set(cell, (c = new Set()));
      c.add(id);
    }
    u.cell = cell;
    this.units.set(id, u);
  }

  private forget(id: string): void {
    const old = this.units.get(id);
    if (old) this.cells.get(old.cell!)?.delete(id);
    this.units.delete(id);
  }

  private nearest(x: number, y: number, alt: number, t: number, side: string): Launcher | null {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const cx = Math.floor(x / CELL_M);
    const cy = Math.floor(y / CELL_M);
    let best: Seen | null = null;
    let score = Infinity;
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (const id of this.cells.get(`${cx + i},${cy + j}`) ?? []) {
          const u = this.units.get(id);
          if (!u) continue;
          // A fast shell first appears near what it is fired at as often as near its gun: never the other side's unit.
          if (side && u.side && u.side !== side) continue;
          const d = Math.hypot(u.x - x, u.y - y, u.alt - (Number.isFinite(alt) ? alt : u.alt));
          const dt = Math.abs(t - u.t);
          // A unit not sampled lately stands where it was (a SAM launcher is written once): only close by.
          if (d > (dt > LAUNCH_WINDOW_S ? STILL_REACH_M : LAUNCH_REACH_M)) continue;
          // Nearer in time counts as nearer in place: a fast aircraft's samples are far apart.
          const s = d + Math.min(dt, LAUNCH_WINDOW_S * 10) * 100;
          if (s < score) {
            score = s;
            best = u;
          }
        }
    return best ? { launcher: best.label, actor: best.actor, id: best.id } : null;
  }
}

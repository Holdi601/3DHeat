/**
 * A part of a vehicle in plain words, in the reader's language: `track_l_dm` is "Track (left)", `cannon_breech_dm` the
 * "Gun breech", `ammo_turret_03_dm` "Ammunition". A part no rule knows keeps the game's own word (`partWords`).
 */

import { t } from '../i18n';
import { partWords } from './model';

const NAMES: [RegExp, string][] = [
  [/^driver_controls|^steering/, 'steering'],
  [/^driver/, 'driver'],
  [/^commander_panoramic/, 'optics'],
  [/^commander/, 'commander'],
  [/^turret_commander/, 'cupola'],
  [/^machine_gunner/, 'machineGunner'],
  [/^gunner/, 'gunner'],
  [/^loader/, 'loader'],
  [/^(co_?)?pilot/, 'pilot'],
  [/^radio_operator/, 'radioOperator'],
  [/^bombardier/, 'bombardier'],
  [/^(ex_)?aps_/, 'activeProtection'],
  [/armor|^ex_(skirt|era)/, 'addOnArmour'],
  [/^ex_(decor|lantern)/, 'fittings'],
  [/^engine/, 'engine'],
  [/^transmission/, 'transmission'],
  [/^(radiator|water)/, 'cooling'],
  [/^oil/, 'oil'],
  [/^propeller/, 'propeller'],
  [/^(cannon_breech|main gun breech)/, 'breech'],
  [/^gun_barrel/, 'barrel'],
  [/^autoloader/, 'autoloader'],
  [/^drive_turret_h|^turret_hydraulics/, 'turretTurn'],
  [/^drive_turret_v|^gun_trunnion/, 'gunRaise'],
  [/^track/, 'track'],
  [/^wheel/, 'wheel'],
  [/^(fuel[ _]tank|tank)/, 'fuel'],
  [/^ammo/, 'ammo'],
  [/^optic/, 'optics'],
  [/^radio/, 'radio'],
  [/^fire_control/, 'fireControl'],
  [/^electronic/, 'electronics'],
  [/^power_system/, 'power'],
  [/^(cannon|m?gun)\d*(_dm)?$/, 'gun'],
  [/^spar/, 'spar'],
  [/^(wingcontrol|tailcontrol|cockpit_countrol)/, 'cables'],
  [/^wing/, 'wing'],
  [/^fuse/, 'fuselage'],
  [/^(tail|keel)/, 'tail'],
  [/^(fin|stab)/, 'stabiliser'],
  [/^aileron/, 'aileron'],
  [/^elevator/, 'elevator'],
  [/^rudder/, 'rudder'],
  [/^flap/, 'flap'],
  [/^gear/, 'gear'],
  // World of Warships.
  [/^main_turret/, 'mainTurret'],
  [/^secondary_turret/, 'secondaryTurret'],
  [/^torpedo_tube/, 'torpedoTube'],
  [/^aa_mount/, 'aaMount'],
  [/^magazine/, 'ammo'],
];

/** The part's name without its number; `side` said where the id has one. */
export function partLabel(id: string): string {
  const n = id.trim().toLowerCase();
  const hit = NAMES.find(([re]) => re.test(n));
  if (!hit) {
    const w = partWords(id);
    return w.charAt(0).toUpperCase() + w.slice(1);
  }
  const name = t(`damage.part.${hit[1]}`);
  // A turret of a ship has its number (`main_turret 2`): which one is what a player asks.
  const which = /^(main_turret|secondary_turret|torpedo_tube) (\d+)$/.exec(n);
  if (which) return `${name} ${which[2]}`;
  const side = /_(l|r)(_|\d|$)/.exec(n);
  return side && hit[1] !== 'ammo' && hit[1] !== 'fuel' ? t(side[1] === 'l' ? 'damage.part.left' : 'damage.part.right', { part: name }) : name;
}

/** Several parts in one line, the same ones counted: "Gunner, Ammunition ×3". At most `most`, then how many more. */
export function partList(ids: readonly string[], most = Infinity): string {
  const count = new Map<string, number>();
  for (const id of ids) {
    const l = partLabel(id);
    count.set(l, (count.get(l) ?? 0) + 1);
  }
  const all = [...count].map(([l, n]) => (n > 1 ? `${l} ×${n}` : l));
  return all.length <= most ? all.join(', ') : `${all.slice(0, most).join(', ')} ${t('damage.part.more', { n: all.length - most })}`;
}

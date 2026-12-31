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
  [/^bow$/, 'bow'],
  [/^midship$/, 'midship'],
  [/^citadel$/, 'citadel'],
  [/^hull(_section.*)?$/, 'shipHull'],
  [/^depth_charge/, 'depthCharges'],
  [/^amidships_fore$/, 'amidshipsFore'],
  [/^amidships_aft$/, 'amidshipsAft'],
  [/^stern$/, 'stern'],
  [/^fore$/, 'fore'],
  [/^aft$/, 'aft'],
  // World of Tanks: a number where the replay names no part.
  [/^crew_\d+$/, 'crewMember'],
];

/** A plate by what it is on and where (War Thunder): `body_top`, `turret_03_side`, `superstructure_front`. */
const PLATE = /^(turret|body|hull|superstructure|gun_mask)(?:_0*(\d+))?_(front|side|back|rear|top|bottom)(?:_dm)?$/;

/** A person's parts, as the shooters' tables name them. */
const BODY = /^(head|chest|stomach|(?:left|right)_(?:arm|leg)|body|legs)$/;

/** The part's name without its number; `side` said where the id has one. */
export function partLabel(id: string): string {
  const n = id.trim().toLowerCase();
  const nr = /^module_(\d+)$/.exec(n);
  if (nr) return t('damage.part.numbered', { n: nr[1] });
  const body = BODY.exec(n);
  if (body) return t(`phits.region.${body[1]}`);
  const plate = PLATE.exec(n);
  if (plate) {
    const on = plate[1] === 'superstructure' ? t('damage.part.superstructure') : plate[1] === 'gun_mask' ? t('damage.part.gunMask') : t(plate[1] === 'turret' ? 'vehicle.part.turret' : 'vehicle.part.hull');
    return t(`damage.plate.${plate[3] === 'rear' ? 'back' : plate[3]}`, { part: plate[2] && plate[2] !== '1' ? `${on} ${plate[2]}` : on });
  }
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

/**
 * The parts for a sentence: a plate as the turret or the hull it is on (`turret_02_side`, `superstructure_front`), a
 * part the file has only a number for left out. The lists say the plate itself.
 */
export function partsInWords(ids: readonly string[], most: number): string {
  const out: string[] = [];
  for (const id of ids) {
    const n = id.toLowerCase();
    if (/^(part[ _]?)?\d+$/.test(n)) continue;
    const l = /^(turret_(?!hydraulics|commander)|turret$|gun_mask)/.test(n) ? t('vehicle.part.turret') : /^(body|superstructure|hull)_(?!section)/.test(n) ? t('vehicle.part.hull') : partLabel(id);
    if (!out.includes(l)) out.push(l);
  }
  return out.length <= most ? out.join(', ') : `${out.slice(0, most).join(', ')} ${t('damage.part.more', { n: out.length - most })}`;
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

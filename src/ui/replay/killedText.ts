import type { KilledBy } from '../../damage/killedBy';
import { partsInWords } from '../../damage/partName';
import { t } from '../../i18n';
import { formatDistance } from '../../units/format';
import { unitPrefs } from '../../state/unitsStore';
import { prettyVehicle, vehicleWords } from './units';

/** Damage without a shot: said by what it was, and by whom where the file says so. */
const BY_KIND = ['fire', 'flooding', 'ram', 'ammo_rack'] as const;

const MOUNTED = /^(.+?) \[([^[\]]+?) ?\[([^[\]]*)\]\]$/;
const gunOf = (m: RegExpExecArray): string => (m[3] ? `${m[2]} [${m[3]}]` : m[2]);

/** A weapon under the name of who used it: a vehicle's gun without that vehicle once more. */
export function weaponWordsOf(id: string, who: string): string {
  const mounted = MOUNTED.exec(id);
  return mounted && mounted[1] === who ? gunOf(mounted) : weaponWords(id);
}

/** A weapon or round in words: Squad's damage classes as what they mean, any other by its own name. */
export function weaponWords(id: string): string {
  // Arma 3 writes a vehicle's gun inside its vehicle, `M1240 [M2 [M2 Ball]]`, and empty brackets where it knows no round.
  const mounted = MOUNTED.exec(id);
  if (mounted) return t('damage.weapon.mounted', { gun: gunOf(mounted), vehicle: mounted[1] });
  if (id.endsWith('[]')) return id.slice(0, -2).trim();
  if (/kinetic_?damagetype/i.test(id)) return t('damage.weapon.kinetic');
  if (/damagetype_?collision/i.test(id)) return t('damage.weapon.collision');
  if (/^sqburningdamage/i.test(id)) return t('damage.kind.fire');
  // War Thunder's belts as the game writes them: `ap_i` is AP-I, `he_frag_i_t` HE-FRAG-I-T.
  if (/^(ap|he|hef|apds|apcr|apc|sap|i|t)(_(ap|he|frag|fs|cr|c|bc|ds|sap|hc|i|t))+$/.test(id)) return id.toUpperCase().replace(/_/g, '-');
  // World of Warships' own words, and War Thunder's long names of its rounds, in the reader's language.
  const ship = /^(main_gun|secondary_gun|torpedo|aircraft|bomb|rocket|depth_charge)$/.exec(id);
  if (ship) return t(`damage.weapon.${ship[1]}`);
  if (/ (shell|bullet|round)$/i.test(id)) {
    if (/smoke/i.test(id)) return t('damage.weapon.smokeRound');
    if (/shaped|high[- ]explosive[- ]anti[- ]tank/i.test(id)) return t('damage.weapon.heat');
    if (/sabot|composite/i.test(id)) return t('damage.weapon.sabot');
    if (/armou?r[- ]piercing/i.test(id)) return t(/incendiary/i.test(id) ? 'damage.weapon.apIncendiary' : 'damage.weapon.kinetic');
    if (/high[- ]explosive|fragmentation/i.test(id)) return t('damage.weapon.explosive');
    if (/incendiary/i.test(id)) return t('damage.weapon.incendiary');
  }
  return prettyVehicle(id);
}

/** A killer as a sentence names them: the player with the vehicle, else the vehicle; Dota's `hero_warlock` as words. */
export function whoText(name: string, vehicle: string): string {
  const n = name.replace(/^(npc_dota_)?hero_(\w)/, (_, _p, c: string) => c.toUpperCase()).replace(/_(?=[a-z])/g, /^(npc_dota_)?hero_/.test(name) ? ' ' : '_');
  if (!vehicle || (n && (n.startsWith(vehicle) || n.includes(prettyVehicle(vehicle))))) return n;
  return n ? `${n} (${vehicleWords(vehicle)})` : vehicleWords(vehicle);
}

/**
 * What killed a unit, as one sentence for its card: "What killed you: Ammunition hit by X (T-90M), with 3BM60, from
 * 1.2 km, 4 s after the first hit". Only what the file says; `null` (it died, the file says of what not) is said so
 * for the player's own unit and left out for the others.
 */
export function killedText(k: KilledBy | null, own: boolean, nameOf: (person: number, raw: string, vehicle: string) => string): string {
  if (!k) return own ? t('damage.killed.unknown') : '';
  const parts = partsInWords(k.parts, 3);
  const who = k.self ? '' : nameOf(k.byPerson, k.by, k.byVehicle);
  const kind = (BY_KIND as readonly string[]).includes(k.kind) ? k.kind : '';
  const ammo = k.ammo ? weaponWordsOf(k.ammo, k.by) : k.kind === 'torpedo' ? t('damage.kind.torpedo') : '';
  let head: string;
  let withAmmo = !!ammo;
  if (k.self) head = t('damage.killed.self');
  else if (who && parts) head = t('damage.killed.part', { parts, who });
  else if (who) head = kind ? t(`damage.killed.${kind}`, { who }) : who;
  else if (parts) head = t('damage.killed.partOnly', { parts });
  else if (k.kind !== 'unknown') head = t(`damage.kind.${k.kind}`);
  else {
    head = ammo;
    withAmmo = false;
  }
  const words = [head];
  if (withAmmo && ammo !== head) words.push(t('damage.killed.with', { ammo }));
  if (k.range !== null) words.push(t(k.launched ? 'damage.killed.launched' : 'damage.killed.from', { range: formatDistance(k.range, unitPrefs()) }));
  if (k.after !== null) words.push(t('damage.killed.after', { s: Math.round(k.after) }));
  const what = words.join(', ') + (k.inferred ? ` ${t('damage.killed.inferred')}` : '');
  return t(own ? 'damage.killed.you' : 'damage.killed.it', { what });
}

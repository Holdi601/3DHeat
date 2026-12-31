import type { KilledBy } from '../../damage/killedBy';
import { partsInWords } from '../../damage/partName';
import { t } from '../../i18n';
import { formatDistance } from '../../units/format';
import { unitPrefs } from '../../state/unitsStore';
import { prettyVehicle, vehicleWords } from './units';

/** Damage without a shot: said by what it was, and by whom where the file says so. */
const BY_KIND = ['fire', 'flooding', 'ram', 'ammo_rack'] as const;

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
  const ammo = k.ammo ? prettyVehicle(k.ammo) : k.kind === 'torpedo' ? t('damage.kind.torpedo') : '';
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

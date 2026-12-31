import type { DamageLog } from '../../damage/model';
import { abilityOf, disabledOf, outagesFor, partsNow, type Outage } from '../../damage/repairs';
import { partList } from '../../damage/partName';
import { t } from '../../i18n';

/** The last answer per log: the card asks every frame, the text changes a few times a minute. */
const last = new WeakMap<DamageLog, Map<number, { key: string; text: string }>>();

/**
 * What the unit card says of the parts at `now`: that it cannot drive or shoot, what is out, and for a few seconds
 * what works again. Empty where nothing is out, and where the file does not follow the unit's parts.
 */
export function partsText(log: DamageLog, person: number, now: number): string {
  const all = outagesFor(log, person);
  if (!all.length) return '';
  const { out, back } = partsNow(all, now);
  if (!out.length && !back.length) return '';
  const ids = (l: Outage[]) => l.map((o) => o.id);
  const key = `${ids(out).join()}|${ids(back).join()}|${t('damage.out.nowDrive')}`;
  let m = last.get(log);
  if (!m) last.set(log, (m = new Map()));
  const had = m.get(person);
  if (had?.key === key) return had.text;
  const lines: string[] = [];
  if (out.length) {
    const cannot = [...new Set(disabledOf(out.filter((o) => abilityOf(o.id))).map((d) => d.what))].map((w) => t(w === 'drive' ? 'damage.out.nowDrive' : 'damage.out.nowShoot'));
    if (cannot.length) lines.push(cannot.join(' · '));
    lines.push(t('damage.out.now', { parts: partList(ids(out), 5) }));
  }
  if (back.length) lines.push(t('damage.out.back', { parts: partList(ids(back), 5) }));
  const text = lines.join('\n');
  m.set(person, { key, text });
  return text;
}

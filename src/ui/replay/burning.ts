/**
 * A unit's fires and floods now, in words for its card and the legend: "2 fires (zone 1, zone 3) · 1 flood (zone 2)",
 * each part as the data names it (a World of Warships zone, a War Thunder module). Fires and floods apart, each its own
 * count: they are not hits (`data/fires.ts`).
 */
import { t } from '../../i18n';
import { zoneOf, type BurningOn } from '../../data/fires';
import { partLabel as partWord } from '../../damage/partName';

/** A part's name for the card: a numbered zone as "zone N", else in plain words (`damage/partName.ts`). */
export function partLabel(part: string): string {
  const z = zoneOf(part);
  return z > 0 ? t('replay.card.zone', { n: z }) : partWord(part);
}

function group(parts: string[], one: string, many: string): string {
  if (!parts.length) return '';
  const named = parts.filter(Boolean).map(partLabel);
  const head = t(parts.length === 1 ? one : many, { n: parts.length });
  return named.length ? `${head} (${named.join(', ')})` : head;
}

/** The fires and floods on a unit now, '' for none. */
export function burningText(b: BurningOn): string {
  return [group(b.fires, 'replay.card.fireOne', 'replay.card.fireMany'), group(b.floods, 'replay.card.floodOne', 'replay.card.floodMany')].filter(Boolean).join(' · ');
}

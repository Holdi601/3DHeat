/** The small figure of "Where they were hit": head, chest, arms and legs in the colour of the damage they took (bodyShares.ts). */

import { t } from '../../i18n';
import type { BodyShare } from './bodyShares';

/** Grey for untouched, through amber to red for the most struck part. */
function fill(share: number, count: number): string {
  if (!count) return 'var(--surface-3)';
  const s = Math.max(0.15, Math.min(1, share));
  const hue = 45 - 45 * s;
  return `hsl(${hue.toFixed(0)} 90% ${(62 - 14 * s).toFixed(0)}%)`;
}

export function BodyFigure({ shares }: { shares: BodyShare[] }) {
  const of = (part: BodyShare['part']) => shares.find((s) => s.part === part)!;
  const tip = (s: BodyShare) => `${t(`docks.partHit.${s.part}`)}: ${t('damage.bodyHits', { count: s.count })}${s.amount !== null ? ` · ${Math.round(s.amount)}` : ''}`;
  const head = of('head');
  const chest = of('chest');
  const arms = of('arms');
  const legs = of('legs');
  return (
    <svg className="dmg-body" viewBox="0 0 60 120" width="60" height="120" role="img" aria-label={shares.map(tip).join(', ')} data-testid="damage-body">
      <circle cx="30" cy="13" r="10" fill={fill(head.share, head.count)}>
        <title>{tip(head)}</title>
      </circle>
      <rect x="18" y="26" width="24" height="36" rx="5" fill={fill(chest.share, chest.count)}>
        <title>{tip(chest)}</title>
      </rect>
      <g fill={fill(arms.share, arms.count)}>
        <title>{tip(arms)}</title>
        <rect x="6" y="27" width="10" height="34" rx="4" />
        <rect x="44" y="27" width="10" height="34" rx="4" />
      </g>
      <g fill={fill(legs.share, legs.count)}>
        <title>{tip(legs)}</title>
        <rect x="19" y="64" width="10" height="50" rx="4" />
        <rect x="31" y="64" width="10" height="50" rx="4" />
      </g>
    </svg>
  );
}

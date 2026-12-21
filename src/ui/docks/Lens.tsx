/**
 * The bar under the top bar: what is shown now. Today's bars of the tabs
 * (heat or figures, which heat, which match, the difference's two sides, the
 * board's game and sides) taken out of their panels, each as it is.
 */

import { t, useLang } from '../../i18n';
import { useRaceStore } from '../../state/raceStore';
import { RaceLaps } from './RaceLaps';
import { MOVABLES, SectionSlot } from '../shell/placement';

/** Which bars and in which order. One line: what needs more room is at the top of its page (`PAGE_BARS`). */
export const LENS_BARS = ['bar.matchView', 'bar.heatModes'] as const satisfies readonly (typeof MOVABLES)[number][];

export function Lens() {
  useLang();
  const race = useRaceStore((s) => s.tab === 'race');
  return (
    <div className="dock-lens" role="toolbar" aria-label={t('docks.lens')} data-testid="dock-lens">
      {race && <RaceLaps />}
      {LENS_BARS.map((id) => (
        <SectionSlot key={id} id={id} />
      ))}
    </div>
  );
}

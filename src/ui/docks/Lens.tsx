/**
 * The bar under the top bar: what is shown now. The kinds of picture and how
 * the heat is drawn come from the tab's own panel (today's bars, each as it
 * is), the teams and filters, the race's colours and the heat's scale are the
 * docks' own (Filters.tsx, RaceColours.tsx, Scale.tsx).
 */

import { t, useLang } from '../../i18n';
import { useRaceStore } from '../../state/raceStore';
import { useStore } from '../../state/store';
import { MOVABLES, SectionSlot } from '../shell/placement';
import { useRowsDataset } from '../replay/hooks';
import { Filters } from './Filters';
import { RaceColours } from './RaceColours';
import { RaceLaps } from './RaceLaps';
import { Scale } from './Scale';
import { Scope } from './Scope';
import './lens.css';

/** Which bars and in which order. One line: what needs more room is at the top of its page (`PAGE_BARS`). */
export const LENS_BARS = ['bar.heatModes'] as const satisfies readonly (typeof MOVABLES)[number][];

export function Lens() {
  useLang();
  const tab = useRaceStore((s) => s.tab);
  // Filters are of the rows: the heights a level's fit gives change none of them.
  const d = useRowsDataset();
  const heat = useStore((s) => s.mode !== 'team');
  const data = !!d && (tab === 'heat' || tab === 'match');
  return (
    <div className="dock-lens" role="toolbar" aria-label={t('docks.lens')} data-testid="dock-lens">
      {data && <Scope d={d} tab={tab} />}
      {tab === 'race' && <RaceColours />}
      {tab === 'race' && <RaceLaps />}
      {LENS_BARS.map((id) => (
        <SectionSlot key={id} id={id} />
      ))}
      {data && <Filters d={d} />}
      {data && heat && <Scale />}
    </div>
  );
}

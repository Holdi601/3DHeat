/**
 * The followed unit's speed, height and engine over time, in a small box at the
 * bottom right of the view (the chart of replay/TrackGraph.tsx), and its button
 * on the transport. Of vehicles, ships and aircraft: of somebody on foot there
 * is nothing worth a curve.
 */

import { useMemo } from 'react';
import { create } from 'zustand';
import { t, useLang } from '../../i18n';
import { useReplayStore } from '../../state/replayStore';
import { useStore } from '../../state/store';
import { useRowsDataset } from '../replay/hooks';
import { domainOf } from '../replay/kindFields';
import { TrackGraph } from '../replay/TrackGraph';
import { Icon } from '../shell/Icon';
import { CloseX } from '../shell/wayBack';

const useGraphs = create<{ open: boolean }>()(() => ({ open: false }));
const close = () => useGraphs.setState({ open: false });

/** The track the graphs are of; null for nobody followed, and for somebody on foot. */
function useGraphed(): number | null {
  const d = useRowsDataset();
  const person = useReplayStore((s) => s.follow);
  const team = useStore((s) => s.mode === 'team');
  return useMemo(() => (d && d.time && team && person !== null && domainOf(d, person) !== 'person' ? person : null), [d, team, person]);
}

export function GraphsButton() {
  const person = useGraphed();
  const open = useGraphs((s) => s.open);
  if (person === null) return null;
  return (
    <button type="button" className={`ghost dock-charts${open ? ' on' : ''}`} aria-pressed={open} title={t('docks.graphs.title')} data-usage="panel:graphs" data-testid="graphs" onClick={() => useGraphs.setState({ open: !open })}>
      <Icon name="analyse" /> <span>{t('docks.graphs.button')}</span>
    </button>
  );
}

export function Graphs() {
  useLang();
  const person = useGraphed();
  const open = useGraphs((s) => s.open);
  if (!open || person === null) return null;
  return (
    <div className="dock-graphs" role="group" aria-label={t('docks.graphs.button')} data-testid="graphs-box">
      <CloseX way="graphs" onClose={close} />
      <TrackGraph person={person} />
    </div>
  );
}

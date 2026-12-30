/**
 * The small bar over the map while two groups of the Compare window are shown
 * against each other: each with its colour and how many moments it has, one of
 * them alone or both, and the way back to the heat as it was.
 */

import { create } from 'zustand';
import { int, num, t, useLang } from '../../i18n';
import { useSplitStatus } from '../../state/splitStatus';
import { useStore } from '../../state/store';
import type { SplitRule, ViewMode } from '../../state/types';
import { usePair } from '../../versus/pairKeep';
import { pairOf, pairSideOf, pairSplit, type PairSide } from '../../versus/pair';
import { FEW_ROWS } from '../../versus/evidence';
import { Segmented } from '../controls';
import { errText, useVersus } from './VersusPanel';
import './pairBar.css';

interface Before {
  mode: ViewMode;
  split: SplitRule;
  positive: number[];
  negative: number[];
}

/** The picture before the first of the pairs shown since. */
const useBefore = create<{ before: Before | null }>(() => ({ before: null }));

/** Puts two groups on the map by `apply`, and keeps the picture to go back to. */
export function showPair(apply: () => void): void {
  const s = useStore.getState();
  const shown = s.mode === 'heat-difference' && s.split.kind === 'categories' && !!s.split.pair;
  if (!useBefore.getState().before || !shown) useBefore.setState({ before: { mode: s.mode, split: s.split, positive: s.positiveTeams, negative: s.negativeTeams } });
  apply();
}

export function backToHeat(): void {
  const st = useStore.getState();
  const b = useBefore.getState().before;
  st.setTeamSplit(b?.positive ?? st.positiveTeams, b?.negative ?? st.negativeTeams);
  st.setSplit(b?.split ?? { kind: 'teams' });
  st.setMode(b?.mode ?? 'heat-simple');
  useBefore.setState({ before: null });
}

export function PairBar() {
  useLang();
  const mode = useStore((s) => s.mode);
  const split = useStore((s) => s.split);
  const ds = useStore((s) => s.dataset);
  const scheme = useStore((s) => s.heat.scheme);
  const status = useSplitStatus();
  const work = usePair();
  if (mode !== 'heat-difference' || split.kind !== 'categories' || !split.pair) return null;
  const { pair } = split;
  const side = pairSideOf(split);
  const made = pairOf(ds, split.column);
  const [a, b] = pair.groups.map((g, i) => g.label || t('versus.groupN', { n: i + 1 }));
  const top = (ramp: typeof scheme.positive) => {
    const s = [...ramp].sort((x, y) => x.pos - y.pos).at(-1);
    return s ? `rgb(${s.rgb.join(' ')})` : 'transparent';
  };
  // What the map counts now: in the time window and under the filters. Both groups' own rows only.
  const about = status.exact ? '' : '≈ ';
  const now = (n: number) => `${about}${int(n)}`;
  const chip = (label: string, color: string, n: number | null) => (
    <span className="pair-side">
      <i style={{ background: color }} />
      <b title={label}>{label}</b>
      {made && n !== null && (
        <span className="pair-count">
          {now(n)}
          {status.exact && n < FEW_ROWS && <em title={t('versus.pair.fewTitle')}>{t('versus.few')}</em>}
        </span>
      )}
    </span>
  );
  const error = work.error && (work.error.kind === 'expr' ? errText(work.error.at) : t(`versus.pair.${work.error.kind}`));
  return (
    <div className="pair-bar" role="group" aria-label={t('versus.pair.label')} data-testid="pair-bar">
      <div className="pair-row">
        {side !== 'second' && chip(a, top(scheme.positive), status.positive)}
        {side === 'both' && <span className="pair-vs">{t('versus.against')}</span>}
        {side !== 'first' && chip(b, top(side === 'both' ? scheme.negative : scheme.positive), side === 'both' ? status.negative : status.positive)}
        <Segmented<PairSide>
          value={side}
          options={[
            { value: 'first', label: t('versus.pair.first'), title: t('versus.pair.only', { name: a }) },
            { value: 'both', label: t('versus.pair.difference'), title: t('versus.pair.differenceTitle') },
            { value: 'second', label: t('versus.pair.second'), title: t('versus.pair.only', { name: b }) },
          ]}
          onChange={(v) => useStore.getState().setSplit(pairSplit(pair, v))}
        />
        <button type="button" className="ghost" onClick={() => useVersus.getState().set({ open: true })}>
          {t('versus.pair.again')}
        </button>
        <button type="button" data-testid="pair-back" onClick={backToHeat}>
          {t('versus.pair.back')}
        </button>
      </div>
      {error ? (
        <div className="pair-note bad">{error}</div>
      ) : !made ? (
        <div className="pair-note">{t('versus.pair.counting', { pct: num((work.progress ?? 0) * 100, 0) })}</div>
      ) : (
        side === 'both' && made.counts[2] > 0 && <div className="pair-note">{t('versus.pair.inBoth', { count: made.counts[2] })}</div>
      )}
    </div>
  );
}

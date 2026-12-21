/**
 * How much of the picked files is loaded, as three choices in words (the
 * window "Data, map, memory", Data): everything; some matches, each complete;
 * or every match thinned out. Above them what the choice needs of the memory
 * there is, and whether that fits. The choices are the data panel's own
 * (SourcePanel.tsx: `useMatchSubset` and its stride).
 */

import { inApp } from '../../appHost';
import { formatBytes } from '../../data/memory';
import { t, useLang } from '../../i18n';
import { Segmented } from '../controls';
import { NumberBox } from '../NumberBox';
import { useShell } from '../shell/shellStore';
import { fitWord, type Way } from './partLines';
import { useHomes } from './homes';
import { openPage } from './pages';

export interface HowMuchProps {
  way: Way;
  fit: 'fits' | 'tight' | 'too-big';
  /** What it needs, and what there is for it, in bytes. */
  need: number;
  budget: number;
  /** The graphics card's memory is the tighter one. */
  onGpu: boolean;
  /** There is more than one match to choose from. */
  someOffered: boolean;
  /** Everything does not fit, some whole matches do. */
  recommended: boolean;
  stride: number;
  onWay: (way: Way) => void;
  onStride: (n: number) => void;
}

export function HowMuch(p: HowMuchProps) {
  useLang();
  return (
    <>
      <div className={`dw-fit ${p.fit === 'too-big' ? 'no' : p.fit}`} role="status" data-testid="how-much-fit">
        <span>
          {t(p.onGpu ? 'docks.dw.needsGpu' : inApp() ? 'docks.dw.needsApp' : 'docks.dw.needsTab', { need: formatBytes(p.need), budget: formatBytes(p.budget) })} · <b>{fitWord(p.fit)}</b>
        </span>
        {p.fit === 'too-big' && p.recommended && <span className="hint">{t(inApp() ? 'docks.dw.pickSome' : 'docks.dw.pickSomeTab')}</span>}
      </div>
      <Segmented<Way>
        value={p.way}
        options={[
          { value: 'all', label: t('docks.dw.way.all'), title: t('docks.dw.way.allTitle') },
          { value: 'some', label: t('docks.dw.way.some'), title: p.someOffered ? t('docks.dw.way.someTitle') : t('docks.dw.way.someNone'), disabled: !p.someOffered },
          { value: 'thin', label: t('docks.dw.way.thin'), title: t('docks.dw.way.thinTitle') },
        ]}
        onChange={p.onWay}
      />
      {p.recommended && p.way !== 'some' && <div className="hint">{t('docks.dw.someBetter')}</div>}
      {p.way === 'thin' && (
        <>
          <label className="row" data-testid="how-much-stride">
            <span>{t('docks.dw.every')}</span>
            <NumberBox className="narrow" step={1} digits={0} value={p.stride} onChange={(v) => p.onStride(Math.max(2, Math.floor(v || 2)))} />
          </label>
          <div className="hint warn">{t('docks.dw.thinWhy')}</div>
        </>
      )}
    </>
  );
}

/** Under "Leave rows out": what only hides something for a moment is the Filter page's. */
export function ToFilter() {
  const docks = useShell((s) => s.layout === 'docks');
  if (!docks) return null;
  return (
    <button
      type="button"
      className="link"
      onClick={() => {
        useHomes.getState().close();
        openPage('filter');
      }}
    >
      {t('docks.dw.toFilter')}
    </button>
  );
}

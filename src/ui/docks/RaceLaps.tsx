/** The race tab's bar under the top bar: ‹ the lap watched ›, the swap, the lap it is compared with and by how much, and loading another. */

import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { int, num, t } from '../../i18n';
import { formatLapTime } from '../../race/lap';
import { lapColors } from '../../race/scene';
import { rgbCss } from '../../race/geometry';
import { useRaceStore } from '../../state/raceStore';
import { useEngine } from '../EngineContext';
import { loadLapFiles } from '../race/actions';
import { Icon } from '../shell/Icon';
import { keyText, runShortcut } from '../shell/shortcuts';
import { againstOf, compareWith, lapsShown, othersIn, swapLaps, type Against, type LapsShown } from './lapStep';
import { openPage } from './pages';
import { usePopover, useUnder } from './TimeParts';

export function RaceLaps() {
  const laps = useRaceStore((s) => s.laps);
  const focusId = useRaceStore((s) => s.focusId);
  const analysis = useRaceStore((s) => s.analysis);
  const input = useRef<HTMLInputElement>(null);
  const engine = useEngine();
  const at = useMemo(() => lapsShown({ laps, focusId, analysis }), [laps, focusId, analysis]);
  const colors = useMemo(() => lapColors({ laps }), [laps]);
  const swatch = (i: number) => <span className="swatch" style={{ background: rgbCss(colors.get(laps[i].id)!) }} />;
  const watched = laps[at.watched];
  const other = laps[at.against];
  const pick = (what: Against) => {
    const i = againstOf(at, what);
    return (
      <button type="button" className={i >= 0 && i === at.against ? 'on' : ''} aria-pressed={i >= 0 && i === at.against} disabled={i < 0} title={t(`docks.laps.${what}Title`)} data-usage={`race:against-${what}`} data-testid={`lap-${what}`} onClick={() => compareWith(what)}>
        {t(`docks.laps.${what}`)}
      </button>
    );
  };
  return (
    <div className="dock-laps" data-testid="dock-laps">
      {watched && (
        <div className="dock-rounds" role="group" aria-label={t('docks.laps.watched')}>
          <button type="button" className="ghost icon-btn" disabled={at.watched <= 0} aria-label={t('shell.key.prevLap')} title={`${t('shell.key.prevLap')} (${keyText('prevLap')})`} data-usage="cmd:prevLap" data-testid="lap-prev" onClick={() => runShortcut('prevLap')}>
            <Icon name="left" size={14} />
          </button>
          <button type="button" className="ghost dock-lap-now" title={`${watched.label}\n${t('docks.laps.list')}`} data-usage="panel:laps" onClick={() => openPage('list')}>
            {swatch(at.watched)}
            <b>{t('docks.laps.now', { lap: int(at.watched + 1), count: int(laps.length) })}</b>
            <span className="mono">{formatLapTime(watched.seconds)}</span>
          </button>
          <button type="button" className="ghost icon-btn" disabled={at.watched >= laps.length - 1} aria-label={t('shell.key.nextLap')} title={`${t('shell.key.nextLap')} (${keyText('nextLap')})`} data-usage="cmd:nextLap" data-testid="lap-next" onClick={() => runShortcut('nextLap')}>
            <Icon name="right" size={14} />
          </button>
        </div>
      )}
      {watched && other && laps.length > 1 && (
        <>
          <button type="button" className="ghost icon-btn" disabled={watched === other} aria-label={t('docks.laps.swap')} title={t('docks.laps.swap')} data-usage="race:swap" data-testid="lap-swap" onClick={() => swapLaps()}>
            <Icon name="swap" size={15} />
          </button>
          <span className="dock-lap-against" title={other.label}>
            {swatch(at.against)}
            {t('docks.laps.against', { lap: int(at.against + 1) })}
            {at.gap !== null && <b className={`mono ${at.gap > 0 ? 'slower' : 'faster'}`} data-testid="lap-gap">{`${at.gap >= 0 ? '+' : '−'}${num(Math.abs(at.gap), 3)}`}</b>}
          </span>
          <div className="seg" role="group" aria-label={t('docks.laps.compare')}>
            {pick('best')}
            {pick('before')}
          </div>
          <Others at={at} swatch={swatch} />
        </>
      )}
      <button type="button" className={laps.length ? 'ghost' : ''} title={t('race.ui.laps.loadTitle')} data-usage="race:addLaps" onClick={() => input.current?.click()}>
        + {t('docks.laps.add')}
      </button>
      <input
        ref={input}
        type="file"
        multiple
        accept=".json,.csv,.txt,.ibt,.gz,.h3dcars"
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          void loadLapFiles(files, () => engine?.frameDataset(true));
        }}
      />
    </div>
  );
}

/** "other drivers...": each other car's fastest lap, to be compared with. */
function Others({ at, swatch }: { at: LapsShown; swatch: (lap: number) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const box = usePopover('laps-others', open, close);
  const place = useUnder('lap-others');
  const others = useMemo(() => othersIn(at), [at]);
  if (!others.length) return null;
  return (
    <div ref={box}>
      <button type="button" className={`ghost${open ? ' on' : ''}`} aria-haspopup="menu" aria-expanded={open} title={t('docks.laps.othersTitle')} data-usage="race:others" data-testid="lap-others" onClick={() => setOpen(!open)}>
        {t('docks.laps.others')}
      </button>
      {open && (
        <div className="dock-pop filter-pop" ref={place} role="menu" aria-label={t('docks.laps.othersTitle')} data-testid="lap-others-menu">
          {others.map(({ name, lap }) => (
            <button
              key={name}
              type="button"
              role="menuitemradio"
              aria-checked={lap === at.against}
              className={lap === at.against ? 'on' : undefined}
              title={at.laps[lap].label}
              data-usage="race:against-other"
              onClick={() => {
                useRaceStore.getState().setReference(at.laps[lap].id);
                close();
              }}
            >
              {swatch(lap)}
              <span>{name}</span>
              <small className="mono">{formatLapTime(at.laps[lap].seconds)}</small>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

import { useMemo } from 'react';
import { num, t, useLang } from '../../i18n';
import { useStore } from '../../state/store';
import { Section } from '../controls';
import { metresText } from '../insights/say';
import { reveal } from '../shell/commands';
import { levelBox, mapCheck } from './mapCheck';

/**
 * Map check, first version (DESIGN.md R3-14): whether a level lies under the data, whether the positions are on it,
 * and whether the two are of one size. Worked out here from the loaded level's box and the positions; a file's own
 * check knows no level and is not shown as if it did.
 */

const MARK = { ok: '✓', bad: '✗', big: '✗', small: '✗', none: '–' } as const;

export function MapCheckPanel() {
  useLang();
  const d = useStore((s) => s.dataset);
  const level = useStore((s) => s.level);
  // Once per data and level: a few thousand positions looked at, never on the frame path.
  const c = useMemo(() => (d ? mapCheck(d.px, d.pz, d.count, d.bounds, levelBox(level)) : null), [d, level]);
  if (!d || !c) return null;
  const box = levelBox(level);
  const line = (mark: keyof typeof MARK, text: string, id: string) => (
    <li className={`map-check-${mark === 'ok' ? 'ok' : mark === 'none' ? 'none' : 'bad'}`} data-testid={`map-check-${id}`}>
      <b aria-hidden="true">{MARK[mark]}</b>
      <span>{text}</span>
    </li>
  );
  return (
    <Section title={t('docks.mapCheck.title')} defaultOpen>
      <ul className="map-check">
        {line(c.level ? 'ok' : 'bad', c.level ? t('docks.mapCheck.level', { name: level!.name }) : t('docks.mapCheck.noLevel'), 'level')}
        {c.level &&
          line(
            c.verdict.inside ?? 'none',
            c.inside === null ? t('docks.mapCheck.insideNone') : t(c.verdict.inside === 'ok' ? 'docks.mapCheck.inside' : 'docks.mapCheck.outside', { share: `${num(c.inside * 100, 1)} %` }),
            'inside',
          )}
        {c.level &&
          box &&
          line(
            c.verdict.scale ?? 'none',
            c.ratio === null
              ? t('docks.mapCheck.scaleNone')
              : t(c.verdict.scale === 'ok' ? 'docks.mapCheck.scale' : c.verdict.scale === 'big' ? 'docks.mapCheck.scaleBig' : 'docks.mapCheck.scaleSmall', {
                  data: metresText(Math.hypot(d.bounds.maxX - d.bounds.minX, d.bounds.maxZ - d.bounds.minZ)),
                  level: metresText(Math.hypot(box.maxX - box.minX, box.maxZ - box.minZ)),
                  times: num(c.verdict.scale === 'small' ? 1 / c.ratio : c.ratio, 0),
                }),
            'scale',
          )}
      </ul>
      {!c.level && (
        <button type="button" className="small" data-usage="mapCheck:level" onClick={() => void reveal({ path: ['heat.levelPanel.title'] })}>
          {t('docks.mapCheck.openLevel')}
        </button>
      )}
      <p className="hint">{t('docks.mapCheck.note')}</p>
    </Section>
  );
}

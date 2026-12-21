import { num, t } from '../../i18n';
import { FIT_COLOURS } from '../../render/fitMesh';
import { RIM_COLOUR } from '../../render/levelDamage';
import { useLevelDamage } from '../../state/levelDamageStore';
import { changesBy } from '../../world/levelChanges';
import { Check } from '../controls';
import { usePlayhead } from '../replay/hooks';

const swatch = (c: readonly number[]) => `rgb(${c.map((v) => Math.round(v * 255)).join(',')})`;

/**
 * The level's destruction in the match replay: on or off, and what stands and
 * what is open at the playhead. Only with a match that says it (`shown`), or
 * to switch it back on.
 */
export function LevelDamageControl() {
  const on = useLevelDamage((s) => s.on);
  const setOn = useLevelDamage((s) => s.setOn);
  const shown = useLevelDamage((s) => s.shown);
  const changes = useLevelDamage((s) => (s.shown ? (s.docs[s.shown] ?? null) : null));
  const known = useLevelDamage((s) => Object.values(s.docs).some((d) => d));
  const cut = useLevelDamage((s) => s.cut);
  const offset = useLevelDamage((s) => s.offset);
  const now = usePlayhead(500);
  if (!shown && !(known && !on)) return null;
  const c = on && changes ? changesBy(changes, now + offset) : null;
  return (
    <>
      <Check label={t('far.levelDamage')} checked={on} onChange={setOn} title={t('far.levelDamageTitle')} />
      {c && (
        <div className="hit-mark-legend">
          <span className="hit-mark-legend-head">{t('far.levelDamageRound', { round: num(c.round, 0) })}</span>
          <span>
            <i className="hit-mark-swatch" style={{ background: swatch(FIT_COLOURS.wall) }} />
            {t('far.levelDamageReinforced', { walls: num(c.wall, 0), hatches: num(c.hatch, 0) })}
          </span>
          <span>
            <i className="hit-mark-swatch" style={{ background: swatch(FIT_COLOURS.barricade) }} />
            {t('far.levelDamageBarricades', { n: num(c.barricade, 0) })}
          </span>
          <span>
            <i className="hit-mark-swatch" style={{ background: swatch(RIM_COLOUR) }} />
            {t('far.levelDamageOpen', { holes: num(c.holes, 0), parts: num(c.parts, 0), down: num(c.down, 0) })}
          </span>
        </div>
      )}
      {c && !cut && <div className="hint">{t('far.levelDamageNoParts')}</div>}
    </>
  );
}

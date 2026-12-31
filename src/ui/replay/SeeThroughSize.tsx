import { Slider } from '../controls';
import { t } from '../../i18n';
import { FOLLOW_CUT_PARALLEL_SHARE, SEE_THROUGH_MAX } from '../../render/followCut';
import { useReplayStore } from '../../state/replayStore';
import { seeThroughBy, seeThroughWord } from './seeThrough';

/** How big the circle is in which walls before the followed unit are cut away: off at the left end, or as wide as the unit needs. */
export function SeeThrough() {
  const share = useReplayStore((s) => s.seeThrough);
  const set = (seeThrough: number | null) => useReplayStore.getState().patchSaved({ seeThrough });
  return (
    <div title={t('units.seeThrough.tip')} data-testid="see-through">
      <Slider
        label={t('units.seeThrough.title')}
        // By itself it is about this wide with a person followed close up.
        value={Math.round((share ?? FOLLOW_CUT_PARALLEL_SHARE) * 100)}
        min={0}
        max={SEE_THROUGH_MAX * 100}
        step={1}
        onChange={(v) => set(seeThroughBy(v / 100, 0))}
        format={() => seeThroughWord(share)}
      />
      {share !== null && (
        <button type="button" className="small link" onClick={() => set(null)} title={t('units.seeThrough.autoTitle')}>
          {t('units.seeThrough.toAuto')}
        </button>
      )}
    </div>
  );
}

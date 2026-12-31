import { Segmented } from '../controls';
import { t } from '../../i18n';
import { useStore } from '../../state/store';
import { useReplayStore } from '../../state/replayStore';
import { roofsCanOpen } from '../../render/openRoofs';
import { unitsPerMetre } from './replayData';
import { applyBuildings } from './buildings';

/** The level's painted buildings solid or see-through, and its rooms' roofs open or closed, and what hides the unit followed cut away or left: beside the figures' settings. */
export function BuildingsAndRoofs() {
  const buildings = useReplayStore((s) => s.buildings);
  const painted = useStore((s) => s.level?.kind === 'model' && s.level.structureColours === true);
  const roofs = useReplayStore((s) => s.roofs);
  const rooms = useStore((s) => !!s.dataset && roofsCanOpen(s.level, s.dataset, unitsPerMetre(s.dataset)));
  const inTheWay = useReplayStore((s) => s.inTheWay);
  const level = useStore((s) => s.level !== null);
  return (
    <>
      {painted && (
        <div className="field">
          <div className="label">
            <span>{t('units.buildings.title')}</span>
          </div>
          <Segmented<'solid' | 'seeThrough'>
            value={buildings}
            options={[
              {
                value: 'solid',
                label: t('units.buildings.solid'),
                title: t('units.buildings.solidTitle'),
              },
              {
                value: 'seeThrough',
                label: t('units.buildings.seeThrough'),
                title: t('units.buildings.seeThroughTitle'),
              },
            ]}
            onChange={(v) => {
              useReplayStore.getState().patchSaved({ buildings: v });
              applyBuildings(v === 'solid');
            }}
          />
        </div>
      )}
      {rooms && (
        <div className="field">
          <div className="label">
            <span>{t('units.roofs.title')}</span>
          </div>
          <Segmented<'open' | 'closed'>
            value={roofs}
            options={[
              {
                value: 'open',
                label: t('units.roofs.open'),
                title: t('units.roofs.openTitle'),
              },
              {
                value: 'closed',
                label: t('units.roofs.closed'),
                title: t('units.roofs.closedTitle'),
              },
            ]}
            onChange={(v) => useReplayStore.getState().patchSaved({ roofs: v })}
          />
        </div>
      )}
      {level && (
        <div className="field">
          <div className="label">
            <span>{t('units.inTheWay.title')}</span>
          </div>
          <Segmented<'cut' | 'leave'>
            value={inTheWay}
            options={[
              {
                value: 'cut',
                label: t('units.inTheWay.cut'),
                title: t('units.inTheWay.cutTitle'),
              },
              {
                value: 'leave',
                label: t('units.inTheWay.leave'),
                title: t('units.inTheWay.leaveTitle'),
              },
            ]}
            onChange={(v) => useReplayStore.getState().patchSaved({ inTheWay: v })}
          />
        </div>
      )}
    </>
  );
}

import { t } from '../../i18n';
import { useStore } from '../../state/store';
import { layoutsDoc, NO_LAYOUT, shownLayout, useLevelLayouts } from '../../state/levelLayoutsStore';
import { levelIdOfLevel } from '../../render/levelLayoutSource';

/** Whether the loaded level has layouts to choose from (none may be drawn: data of several modes). */
export function useLevelHasLayouts(): boolean {
  const level = useStore((s) => s.level);
  useLevelLayouts((s) => s.rev);
  const id = levelIdOfLevel(level);
  return !!id && !!layoutsDoc(id.game, id.level)?.doc.layouts.length;
}

/** The loaded level's layouts: which game mode's objectives, areas and spawns are drawn, or none. */
export function LevelLayoutPicker() {
  const level = useStore((s) => s.level);
  useLevelLayouts((s) => s.rev);
  const choose = useLevelLayouts((s) => s.choose);
  const picked = useLevelLayouts((s) => s.chosen);
  const id = levelIdOfLevel(level);
  if (!id) return null;
  const found = layoutsDoc(id.game, id.level);
  const shown = shownLayout(id.game, id.level);
  if (!found || !found.doc.layouts.length) return null;
  const { key, doc } = found;
  return (
    <>
      <div className="row" title={t('objectives.layoutTitle')}>
        <span>{t('objectives.layout')}</span>
        <select value={shown?.id ?? NO_LAYOUT} onChange={(e) => choose(key, e.target.value)}>
          <option value={NO_LAYOUT}>{t('objectives.layoutNone')}</option>
          {doc.layouts.map((l) => (
            <option key={l.id} value={l.id}>
              {l.stage === null ? l.name : `${l.name} · ${l.stageName ?? l.stage}`}
            </option>
          ))}
        </select>
      </div>
      {!shown && !picked[key] && <div className="hint">{t('objectives.layoutSeveral')}</div>}
    </>
  );
}

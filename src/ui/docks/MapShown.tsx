/** The map on screen by name, and where it came from, over the lists to pick another (CatalogSection.tsx). */

import { t, useLang } from '../../i18n';
import { useMapByItself, useMapName } from './DataWindow';

export function MapShown() {
  useLang();
  const byItself = useMapByItself();
  return (
    <div className="dw-map">
      <b>{useMapName()}</b>
      <span className="dw-ok">{t('docks.dw.map.isShown')}</span>
      {byItself && <div className="hint">{t('docks.dw.map.byItself')}</div>}
    </div>
  );
}

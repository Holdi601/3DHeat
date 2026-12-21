/** A line of the window "Data, map, memory": what it is, how much of it, that it is loaded, and the X that puts it away. */

import { t } from '../../i18n';
import { useStore } from '../../state/store';
import { unloadData } from '../../session/unload';
import { Icon } from '../shell/Icon';

export function LoadedRow({ name, line }: { name: string; line: string }) {
  const busy = useStore((s) => s.load.active);
  return (
    <div className="dw-source" data-testid="dw-loaded">
      <Icon name="folder" size={16} />
      <div>
        <b title={name}>{name}</b>
        <small>{line}</small>
      </div>
      <span className="dw-ok">{t('docks.dw.isLoaded')}</span>
      <button type="button" className="ghost" disabled={busy} aria-label={t('heat.unload.data')} title={t('heat.unload.dataTitle')} onClick={() => unloadData()}>
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}

/** "Use it as a group", on an area's card: what to count inside it, and off to the Compare window with it as one more group. */

import { useMemo, useState } from 'react';
import { t } from '../../i18n';
import { useStore } from '../../state/store';
import { condsText, eventsOf, withCounts } from '../../versus/conds';
import { buildSchema } from '../../versus/run';
import type { Volume } from '../../volumes/volume';
import { gid, useVersus } from './VersusPanel';

export function AreaGroup({ v }: { v: Volume }) {
  const ds = useStore((s) => s.dataset);
  const schema = useMemo(() => (ds ? buildSchema(ds) : null), [ds]);
  const [what, setWhat] = useState<'all' | 'made' | 'lost'>('all');
  if (!schema) return null;
  const kinds = (['all', 'made', 'lost'] as const).filter((k) => k === 'all' || eventsOf(k, schema).length > 0);
  const now = kinds.includes(what) ? what : 'all';
  const use = () => {
    const ui = useVersus.getState();
    // The groups the window would start with (the teams) are not asked for here: the first area starts a list of its own.
    const g = { id: gid(), label: now === 'all' ? v.name : `${v.name}: ${t(`versus.what.${now}`)}`, filter: condsText(withCounts([], now, schema)), areas: [v.id] };
    ui.set({ open: true, region: 'all', groups: ui.touched ? [...ui.groups, g] : [g], ref: ui.touched ? ui.ref : 0, touched: true });
  };
  return (
    <div className="area-group" role="radiogroup" aria-label={t('versus.useTitle')} data-testid="area-group">
      <h4>{t('versus.useTitle')}</h4>
      {kinds.map((k) => (
        <label key={k}>
          <input type="radio" name="area-what" checked={now === k} onChange={() => setWhat(k)} />
          {t(`versus.what.${k}`)}
        </label>
      ))}
      <button type="button" data-testid="area-use" onClick={use}>
        {t('versus.use')}
      </button>
    </div>
  );
}

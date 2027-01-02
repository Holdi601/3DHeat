/**
 * The kinds of what goes off with a reach (`data/effectZones.ts`) as ticks, under the small arrow beside the switch
 * "Effect radius" in the row "On the map": explosions, flash and stun, gas, smoke, fire, jammers. Only those the
 * recording holds, each with how many of it went off.
 */

import { useEffect, useReducer, useState } from 'react';
import { EFFECT_GROUPS, GROUP_OF, type EffectGroup } from '../../data/effectDevices';
import { effectZonesKnown, type Zones } from '../../data/effectZones';
import { t, useLang } from '../../i18n';
import { useStore } from '../../state/store';
import type { Dataset } from '../../state/types';
import { CloseX } from '../shell/wayBack';
import { usePopover, useShut, useUnder } from './TimeParts';

const counts = new WeakMap<Zones, Map<EffectGroup, number>>();
/** How many of each group went off, those whose size nobody knows too. */
export function groupCounts(z: Zones): Map<EffectGroup, number> {
  let out = counts.get(z);
  if (!out) {
    counts.set(z, (out = new Map()));
    for (const q of z.list) out.set(GROUP_OF[q.device.kind], (out.get(GROUP_OF[q.device.kind]) ?? 0) + q.count);
  }
  return out;
}

export function ReachArrow({ d }: { d: Dataset }) {
  useLang();
  const [open, setOpen] = useState(false);
  const close = useShut(setOpen);
  const box = usePopover(null, open, close);
  const place = useUnder('row-reach-parts');
  return (
    <span className="ability-arrow" ref={box}>
      <button type="button" className="arrow" aria-haspopup="true" aria-expanded={open} title={t('docks.reach.arrowTitle')} data-usage="row:reachParts" data-testid="row-reach-parts" onClick={() => setOpen(!open)}>
        ▾
      </button>
      {open && (
        <div className="dock-pop ability-pop" ref={place} role="dialog" aria-label={t('docks.reach.parts')} data-testid="reach-pop">
          <div className="dock-pop-head">
            {t('docks.reach.parts')}
            <CloseX way="reach-parts" onClose={close} />
          </div>
          <ReachTicks d={d} />
        </div>
      )}
    </span>
  );
}

export function ReachTicks({ d }: { d: Dataset }) {
  const off = useStore((s) => s.team.effectRadiusOff);
  const all = useStore((s) => s.team.effectRadius !== false);
  const patchTeam = useStore((s) => s.patchTeam);
  const zones = effectZonesKnown(d);
  const [, again] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (zones) return;
    const id = window.setTimeout(again, 400);
    return () => window.clearTimeout(id);
  });
  const have = zones ? groupCounts(zones) : null;
  const flip = (g: EffectGroup, on: boolean) => {
    const rest = (off ?? []).filter((x) => x !== g);
    patchTeam({ effectRadiusOff: on ? rest : [...rest, g] });
  };
  return (
    <div className="ticks ability-ticks" role="group" aria-label={t('docks.reach.parts')} data-testid="reach-ticks">
      {EFFECT_GROUPS.filter((g) => have?.has(g)).map((g) => (
        <label key={g} className="tick" data-testid={`reach-${g}`}>
          <input type="checkbox" checked={!off?.includes(g)} disabled={!all} onChange={(e) => flip(g, e.target.checked)} />
          {t(`docks.reach.${g}`)}
          <small>{` · ${have!.get(g)}`}</small>
        </label>
      ))}
      <p className="hint">{t('docks.reach.hint')}</p>
    </div>
  );
}

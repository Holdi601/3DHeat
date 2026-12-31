/**
 * Abilities in the new layout (DELTA4.md, 5): the parts of the one switch as ticks - the ability's name over
 * its hero, the line to what it hit, the ground it covers, what it leaves in the world, the heroes' states - under the small arrow beside the
 * switch in the row "On the map", and on the Display page with a sentence and the heat map of abilities. A part
 * the recording cannot fill is grey and says so. Rainbow Six says "Gadgets" for the same switch and parts.
 */

import { useCallback, useEffect, useReducer, useState } from 'react';
import { t, useLang } from '../../i18n';
import { useAbilityHeat } from '../../state/abilityHeatStore';
import { useStore, type TeamSettings } from '../../state/store';
import type { Dataset } from '../../state/types';
import { Check, Section, Segmented } from '../controls';
import { useRowsDataset } from '../replay/hooks';
import { abilityParts } from '../replay/AbilityHeat';
import { useShell } from '../shell/shellStore';
import { abilitiesPatch, abilityGame } from './mapRow';
import { openAbilityFilter } from './Filters';
import { CloseX } from '../shell/wayBack';
import { usePopover, useUnder } from './TimeParts';

export const ABILITY_PARTS = ['names', 'targets', 'rings', 'effects', 'signs'] as const;
export type AbilityPart = (typeof ABILITY_PARTS)[number];

/** The setting of each part (`state/store.ts`): shown unless false. */
export const PART_FIELD: Record<AbilityPart, keyof TeamSettings> = { names: 'abilityNames', targets: 'abilityTargets', rings: 'abilityRings', effects: 'abilityEffects', signs: 'abilitySigns' };

/** Rainbow Six's words where they differ: "Gadgets" for "Abilities". */
export const abilityWord = (d: Dataset | null, key: string): string => t(abilityGame(d) === 'siege' ? `${key}Siege` : key);

/** What the recording can fill, drawn again until it is worked out (between frames, by the layer that draws them). */
function useParts(d: Dataset | null) {
  const parts = abilityParts(d);
  const [, again] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (parts.ready) return;
    const id = window.setTimeout(again, 400);
    return () => window.clearTimeout(id);
  });
  return parts;
}

/** The ticks; a part the recording cannot fill is grey and says "not in this recording". */
export function AbilityTicks({ d }: { d: Dataset | null }) {
  useLang();
  const team = useStore((s) => s.team);
  const patchTeam = useStore((s) => s.patchTeam);
  const parts = useParts(d);
  const off = team.abilities === false;
  return (
    <div className="ticks ability-ticks" role="group" aria-label={abilityWord(d, 'docks.abilities.parts')} data-testid="ability-ticks">
      {ABILITY_PARTS.map((p) => {
        const can = parts[p];
        return (
          <label key={p} className={`tick${can ? '' : ' cannot'}`} title={can ? t(`docks.abilities.${p}Title`) : t('docks.abilities.notHere')} data-testid={`ability-${p}`}>
            <input type="checkbox" checked={can && team[PART_FIELD[p]] !== false} disabled={!can || off} onChange={(e) => patchTeam({ [PART_FIELD[p]]: e.target.checked })} />
            {t(`docks.abilities.${p}`)}
            {!can && <small>{` · ${t('docks.abilities.notHere')}`}</small>}
          </label>
        );
      })}
    </div>
  );
}

/** The 18 px arrow beside the switch in the row: its ticks, open while ticking. */
export function AbilityArrow({ d }: { d: Dataset }) {
  useLang();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  // Its X names the way back (`CloseX`); a press beside it closes it too.
  const box = usePopover(null, open, close);
  const place = useUnder('row-abilities-parts');
  return (
    <span className="ability-arrow" ref={box}>
      <button
        type="button"
        className="arrow"
        aria-haspopup="true"
        aria-expanded={open}
        title={abilityWord(d, 'docks.abilities.arrowTitle')}
        data-usage="row:abilityParts"
        data-testid="row-abilities-parts"
        onClick={() => setOpen(!open)}
      >
        ▾
      </button>
      {open && (
        <div className="dock-pop ability-pop" ref={place} role="dialog" aria-label={abilityWord(d, 'docks.abilities.parts')} data-testid="ability-pop">
          <div className="dock-pop-head">
            {abilityWord(d, 'docks.abilities.parts')}
            <CloseX way="ability-parts" onClose={close} />
          </div>
          <AbilityTicks d={d} />
        </div>
      )}
    </span>
  );
}

/** Whose cast ranges are drawn while they cast: nobody's, the followed hero's, everybody's. Only where the game's files name any. */
export function CastRange({ d }: { d: Dataset | null }) {
  useLang();
  const team = useStore((s) => s.team);
  const patchTeam = useStore((s) => s.patchTeam);
  const parts = useParts(d);
  if (!parts.ranges) return null;
  return (
    <div className="field" title={t('docks.abilities.rangeTitle')} data-testid="ability-range">
      <div className="label">{t('docks.abilities.range')}</div>
      <Segmented
        value={team.abilityRanges ?? 'followed'}
        options={[
          { value: 'off', label: t('docks.abilities.rangeOff'), disabled: team.abilities === false },
          { value: 'followed', label: t('docks.abilities.rangeFollowed'), title: t('docks.abilities.rangeFollowedTitle'), disabled: team.abilities === false },
          { value: 'all', label: t('docks.abilities.rangeAll'), title: t('docks.abilities.rangeAllTitle'), disabled: team.abilities === false },
        ]}
        onChange={(abilityRanges) => patchTeam({ abilityRanges })}
      />
    </div>
  );
}

/** Display › Abilities: the same switch as over the view, its ticks, whose cast ranges are drawn, what each is, and the heat map. */
export function AbilitiesPanel() {
  useLang();
  const d = useRowsDataset();
  const docks = useShell((s) => s.layout === 'docks');
  const on = useStore((s) => s.team.abilities !== false);
  // The heat of the casts stands in for the loaded rows: the panel stays for the loaded ones.
  const standing = useAbilityHeat((s) => s.standing);
  const game = abilityGame(standing?.loaded ?? d);
  if (!docks || !game) return null;
  // Each word written out, so that "Find a setting" and the list of every control know them.
  const hero = game === 'hero';
  return (
    <Section title={hero ? t('docks.abilities.title') : t('docks.abilities.titleSiege')} id="docks.abilities.title">
      <Check
        label={hero ? t('docks.abilities.show') : t('docks.abilities.showSiege')}
        title={hero ? t('docks.abilities.showTitle') : t('docks.abilities.showTitleSiege')}
        checked={on}
        onChange={(v) => useStore.getState().patchTeam(abilitiesPatch(d, v))}
      />
      <AbilityTicks d={standing?.loaded ?? d} />
      <CastRange d={standing?.loaded ?? d} />
      <div className="hint">{hero ? t('docks.abilities.say') : t('docks.abilities.saySiege')}</div>
      <button type="button" className="small" data-usage="panel:abilityHeat" data-testid="ability-heat-open" onClick={openAbilityFilter}>
        {hero ? t('docks.abilities.heat') : t('docks.abilities.heatSiege')}
      </button>
    </Section>
  );
}

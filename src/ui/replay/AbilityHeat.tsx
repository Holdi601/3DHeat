/** Abilities: whether the replay shows them (`AbilityShowControl`), and a heat map of them (`AbilityHeat`). */

import { useEffect, useMemo } from 'react';
import { catalogItem } from '../../figures/unitcatalog';
import { int, t, useLang } from '../../i18n';
import { abilitiesUsed, castsOf, chosen, type CastChoice, type Place } from '../../match/abilityHeat';
import { hasSiegeUses } from '../../match/siegeUses';
import { abilityUsesSoon, abilityUsesSteps } from '../../match/abilityUses';
import { abilityName, factsOf, SHOWN_KINDS } from '../../match/abilityShown';
import { doingsSoon } from '../../match/doings';
import { statusSpansSoon } from '../../match/statusSigns';
import { ANY, keepAbilityHeat, useAbilityHeat } from '../../state/abilityHeatStore';
import { useRaceStore } from '../../state/raceStore';
import { useStore } from '../../state/store';
import type { Dataset } from '../../state/types';
import { Check, Segmented, Select } from '../controls';
import { useSoon } from '../useSoon';

/** Whether a table has abilities at all: nobody else sees these controls. */
export function hasAbilities(d: Dataset | null): boolean {
  const named = (name: string) => d?.attrs.find((a) => a.kind === 'category' && a.name.trim().toLowerCase() === name)?.categories;
  return (!!named('event')?.some((c) => /^ability$/i.test(c.trim())) && !!named('text')) || (!!d && hasSiegeUses(d));
}

/** Which parts of the abilities a recording can fill (`team.abilityNames` and the rest); `ready` false while worked out. */
export interface AbilityParts {
  names: boolean;
  targets: boolean;
  rings: boolean;
  /** Each ability has an effect (`render/abilityFx.ts`), and what it threw or left in the world. */
  effects: boolean;
  /** Whether the game's files say how far any of them can be cast. */
  ranges: boolean;
  signs: boolean;
  ready: boolean;
}

const partsMemo = new WeakMap<Dataset, AbilityParts>();

/**
 * Whether the recording names abilities (names), what they hit (targets), where they were aimed or stood (rings), and
 * the heroes' states with their ends (signs). Worked out a slice a frame with the replay's own jobs: until then all
 * true, `ready` false. A Siege recording, for one, has no targets and no signs.
 */
export function abilityParts(d: Dataset | null): AbilityParts {
  if (!d || !hasAbilities(d)) return { names: false, targets: false, rings: false, effects: false, ranges: false, signs: false, ready: true };
  const hit = partsMemo.get(d);
  if (hit) return hit;
  const uses = abilityUsesSoon(d);
  const spans = statusSpansSoon(d);
  const doings = doingsSoon(d);
  if (!uses || !spans || !doings) return { names: true, targets: true, rings: true, effects: true, ranges: true, signs: true, ready: false };
  const shown = uses.filter((u) => SHOWN_KINDS.has(u.kind));
  const out = { names: shown.length > 0, targets: shown.some((u) => u.target !== ''), rings: shown.some((u) => !!u.at || u.placeRow >= 0 || factsOf(catalogItem(u.ability))?.area?.at === 'self'), effects: shown.length > 0 || doings.objects.length > 0, ranges: shown.some((u) => catalogItem(u.ability)?.numbers?.castRange !== undefined), signs: spans.size > 0, ready: true };
  partsMemo.set(d, out);
  return out;
}

/** Before `useFigureOverlay`, which reads the store's dataset: the loaded one is back by then. */
export function useAbilityHeatBack(): void {
  const tab = useRaceStore((s) => s.tab);
  const mode = useStore((s) => s.mode);
  const dataset = useStore((s) => s.dataset);
  useEffect(() => keepAbilityHeat(tab === 'heat' || tab === 'match'), [tab, mode, dataset]);
}

export function AbilityShowControl() {
  useLang();
  const has = useStore((s) => hasAbilities(s.dataset));
  const on = useStore((s) => s.team.abilities !== false);
  const patchTeam = useStore((s) => s.patchTeam);
  if (!has) return null;
  return <Check label={t('effects.abilities.show')} title={t('effects.abilities.showTitle')} checked={on} onChange={(abilities) => patchTeam({ abilities })} />;
}

const readable = (id: string) => abilityName(id, (a) => factsOf(catalogItem(a)));

export function AbilityHeat() {
  useLang();
  const dataset = useStore((s) => s.dataset);
  const { choice, place, standing, count, without, show, back } = useAbilityHeat();
  const loaded = standing?.loaded ?? dataset;
  const has = hasAbilities(loaded);
  // Worked out between frames, its columns fetched; then the casts are the same list with what each hit.
  const uses = useSoon(abilityUsesSteps, has ? loaded : null);
  const casts = useMemo(() => (uses && loaded ? castsOf(loaded) : []), [uses, loaded]);
  const lists = useMemo(() => {
    const heroes = [...new Set(casts.map((c) => c.person))].map((p) => ({ value: String(p), label: loaded?.personLabels[p] ?? String(p) }));
    return { heroes: heroes.sort((a, b) => a.label.localeCompare(b.label)) };
  }, [casts, loaded]);
  const abilities = useMemo(() => abilitiesUsed(chosen(casts, { ...ANY, person: choice.person })), [casts, choice.person]);
  if (!has || !casts.length) return null;
  const pick = (c: Partial<CastChoice>, p: Place = place) => {
    const next = { ...choice, ...c };
    // An ability the hero picked does not have: all of theirs.
    if (c.person !== undefined && next.ability && !chosen(casts, { ...ANY, person: c.person, ability: next.ability }).length) next.ability = '';
    show(next, p);
  };
  return (
    <div className="ability-heat" data-testid="ability-heat">
      <div className="label-row">{t('effects.abilities.heat')}</div>
      <Select label={t('effects.abilities.hero')} value={choice.person < 0 ? null : String(choice.person)} options={lists.heroes} allowEmpty onChange={(v) => pick({ person: v === null ? -1 : Number(v) })} />
      <Select label={t('effects.abilities.ability')} value={choice.ability || null} options={abilities.map((a) => ({ value: a.ability, label: `${readable(a.ability)} (${int(a.count)})` }))} allowEmpty onChange={(v) => pick({ ability: v ?? '' })} />
      <Segmented<CastChoice['hit']>
        value={choice.hit}
        onChange={(hit) => pick({ hit })}
        options={[
          { value: 'any', label: t('effects.abilities.any') },
          { value: 'hero', label: t('effects.abilities.hitHero') },
          { value: 'unit', label: t('effects.abilities.hitUnit') },
          { value: 'none', label: t('effects.abilities.hitNone'), title: t('effects.abilities.hitNoneTitle') },
        ]}
      />
      <Segmented<Place>
        value={place}
        onChange={(p) => pick({}, p)}
        options={[
          { value: 'landed', label: t('effects.abilities.landed'), title: t('effects.abilities.landedTitle') },
          { value: 'cast', label: t('effects.abilities.cast'), title: t('effects.abilities.castTitle') },
        ]}
      />
      {(standing || without > 0) && <div className="hint">{t('effects.abilities.count', { count })} {without > 0 && t('effects.abilities.without', { count: without })}</div>}
      {standing ? (
        <button type="button" className="small" onClick={back}>{t('effects.abilities.back')}</button>
      ) : (
        <button type="button" className="small" onClick={() => show(choice, place)}>{t('effects.abilities.go')}</button>
      )}
    </div>
  );
}

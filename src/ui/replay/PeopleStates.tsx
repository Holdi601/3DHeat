import { t } from '../../i18n';
import { personStateColumns, stateFiltersHide, statesOffered, withStateFilters, type PersonSide, type PersonState, type StatesHidden, type WeaponHold } from '../../person/personStates';
import { useStore } from '../../state/store';
import type { Dataset } from '../../state/types';

/**
 * Which people are drawn, by how they hold the weapon, what became of them and whose side they are on, as ticks:
 * whatever the recording says of them (person/personStates.ts), any game. Unticked is a filter of the store, so the
 * filter bar shows it as a chip and the heat leaves the same rows out.
 */
export function PeopleStates({ d }: { d: Dataset }) {
  const filters = useStore((s) => s.filters);
  const c = personStateColumns(d);
  const offered = statesOffered(c);
  if (!c) return null;
  const hidden = stateFiltersHide(filters, c);
  // Players and AI team mates go together where the recording cannot leave out one of them alone.
  const together = c.aiOthers && offered.sides.includes('aiTeam');
  const ticks = offered.sides.filter((s) => !together || s !== 'aiTeam');
  const under = (s: PersonSide): PersonSide[] => (together && s === 'player' ? ['player', 'aiTeam'] : [s]);
  const set = (p: Partial<StatesHidden>) => {
    const s = useStore.getState();
    s.setFilters(
      withStateFilters(s.filters, c, {
        ...stateFiltersHide(s.filters, c),
        ...p,
      }),
    );
  };
  const toggle = <T extends string>(list: readonly T[], v: T, on: boolean): T[] => (on ? list.filter((x) => x !== v) : [...list, v]);
  return (
    <>
      {offered.holds.length > 0 && (
        <div className="ticks" role="group" aria-label={t('replay.field.weapon')} data-testid="people-holds">
          <span className="ticks-name">{t('replay.field.weapon')}</span>
          {offered.holds.map((h: WeaponHold) => (
            <label key={h} className="tick">
              <input type="checkbox" checked={!hidden.holds.includes(h)} onChange={(e) => set({ holds: toggle(hidden.holds, h, e.target.checked) })} />
              {t(`docks.people.hold.${h}`)}
            </label>
          ))}
        </div>
      )}
      {offered.states.length > 0 && (
        <div className="ticks" role="group" aria-label={t('replay.field.state')} data-testid="people-states">
          <span className="ticks-name">{t('replay.field.state')}</span>
          {offered.states.map((s: PersonState) => (
            <label key={s} className="tick">
              <input type="checkbox" checked={!hidden.states.includes(s)} onChange={(e) => set({ states: toggle(hidden.states, s, e.target.checked) })} />
              {t(`docks.people.state.${s}`)}
            </label>
          ))}
        </div>
      )}
      {offered.sides.length > 0 && (
        <div className="ticks" role="group" aria-label={t('replay.field.side')} data-testid="people-sides">
          <span className="ticks-name">{t('replay.field.side')}</span>
          {ticks.map((s: PersonSide) => (
            <label key={s} className="tick">
              <input
                type="checkbox"
                checked={!under(s).some((x) => hidden.sides.includes(x))}
                onChange={(e) => set({ sides: [...hidden.sides.filter((x) => !under(s).includes(x)), ...(e.target.checked ? [] : under(s))] })}
              />
              {t(`docks.people.side.${s}`)}
              {under(s).length > 1 && ` · ${t('docks.people.side.aiTeam')}`}
            </label>
          ))}
        </div>
      )}
      {(offered.holds.length > 0 || offered.states.length > 0 || offered.sides.length > 0) && <div className="hint">{t('docks.people.statesHint')}</div>}
    </>
  );
}

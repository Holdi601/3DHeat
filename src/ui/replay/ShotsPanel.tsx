/**
 * The new layout's "Shots and hits" on the Display page in Match (DELTA4.md section 2): the switch Shots (the same as
 * in the row "On the map"), the hit marks on the part hit, and which hits keep their marks as four ticks (killed,
 * were critical, did damage, did nothing; figures/hitShow.ts). How long marks stay, the floating markers, their
 * size and the aim lines are folded under "More settings". Only with vehicles, whose hits the marks are; the
 * classic layout keeps these in the figures' panel.
 */

import { num, t } from '../../i18n';
import { MARK_SCALE_MAX, MARK_SCALE_MIN } from '../../figures/hitmarks';
import { groupShown, HIT_SHOW, withGroup } from '../../figures/hitShow';
import { useRaceStore } from '../../state/raceStore';
import { useStore } from '../../state/store';
import { Check, Section, Slider } from '../controls';
import { domainsOf, weaponsWith } from '../docks/mapRow';
import { PartMore } from '../docks/PartMore';
import { useShell } from '../shell/shellStore';
import { HeaderValue } from '../sectionValue';
import { useRowsDataset } from './hooks';

/** Whether the part is shown: the new layout, in Match, with vehicles. The figures' panel then leaves these lines to it. */
export function useShotsPart(): boolean {
  const dataset = useRowsDataset();
  const docks = useShell((s) => s.layout === 'docks');
  const match = useRaceStore((s) => s.tab === 'match');
  if (!docks || !match || !dataset) return false;
  const domains = domainsOf(dataset);
  return ['ground', 'sea', 'air'].some((x) => domains.has(x as 'ground'));
}

export function ShotsPanel() {
  const on = useShotsPart();
  const team = useStore((s) => s.team);
  const patchTeam = useStore((s) => s.patchTeam);
  if (!on) return null;
  const shots = team.weapons && team.shots;
  const hidden = HIT_SHOW.filter((g) => !groupShown(team.hitMarkHide, g)).length;
  const value = !team.hitMarks ? t('docks.value.off') : hidden ? t('docks.shots.someHidden') : t('docks.shots.allHits');
  return (
    <Section title={t('docks.shots.title')} right={<HeaderValue text={value} />}>
      <Check label={t('docks.row.shots')} checked={shots} onChange={(v) => patchTeam(weaponsWith(team, { shots: v }))} title={t('docks.row.shotsTitle')} />
      <Check label={t('docks.shots.marks')} checked={team.hitMarks} onChange={(v) => patchTeam({ hitMarks: v })} title={t('far.hitMarksTitle')} />
      {team.hitMarks && (
        <>
          <div className="label">{t('docks.shots.show')}</div>
          <div className="ticks" role="group" aria-label={t('docks.shots.show')} data-testid="shots-show">
            {HIT_SHOW.map((g) => (
              <label key={g} className="tick">
                <input type="checkbox" checked={groupShown(team.hitMarkHide, g)} onChange={(e) => patchTeam({ hitMarkHide: withGroup(team.hitMarkHide, g, e.target.checked) })} />
                {t(`docks.shots.${g}`)}
              </label>
            ))}
          </div>
        </>
      )}
      <PartMore id="shots">
        {team.hitMarks && (
          <Slider
            label={t('far.hitMarkSeconds')}
            value={team.hitMarkSeconds > 0 ? team.hitMarkSeconds : 300}
            min={1}
            max={300}
            logarithmic
            onChange={(v) => patchTeam({ hitMarkSeconds: v >= 299 ? 0 : Math.round(v) })}
            format={(v) => (v >= 299 ? t('far.hitMarkWhole') : `${num(v, 0)} s`)}
          />
        )}
        {team.hitMarks && <Check label={t('far.hitMarkFloat')} checked={team.hitMarkFloat} onChange={(v) => patchTeam({ hitMarkFloat: v })} title={t('far.hitMarkFloatTitle')} />}
        {team.hitMarks && (
          <Slider
            label={t('far.hitMarkScale')}
            hint={t('far.hitMarkScaleTitle')}
            value={team.hitMarkScale}
            min={MARK_SCALE_MIN}
            max={MARK_SCALE_MAX}
            logarithmic
            onChange={(v) => patchTeam({ hitMarkScale: Math.abs(v - 1) < 0.04 ? 1 : v })}
            format={(v) => `${num(v, v < 10 ? 2 : 1)}×`}
          />
        )}
        <Check label={t('far.fires')} checked={team.fires} onChange={(v) => patchTeam({ fires: v })} title={t('far.firesTitle')} />
        <Check label={t('far.aimLines')} checked={team.aimLines} onChange={(v) => patchTeam({ aimLines: v })} title={t('far.aimLinesTitle')} />
      </PartMore>
    </Section>
  );
}

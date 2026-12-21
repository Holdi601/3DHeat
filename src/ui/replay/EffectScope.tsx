/**
 * Whose explosions and shots the replay draws where matches play at the same time (`match/together.ts`): the choice
 * (`EffectScopeControl`, wherever the replay's display settings are) and the line over the view that says so while
 * not all are shown (`EffectScopeNote`).
 */

import { useEffect, useState } from 'react';
import { t, useLang } from '../../i18n';
import { ALL_UP_TO, SCOPE_ALL, SCOPE_NONE } from '../../match/together';
import { useStore } from '../../state/store';
import { Segmented } from '../controls';
import { useEngine } from '../EngineContext';
import './effectScope.css';

export interface Shown {
  scope: number;
  atOnce: number;
  label: string;
}

/** Outside the component: a timer made in it would keep the render it was made in, and with it the match. */
function watchShown(engine: { effectsShown: Shown }, set: (next: (was: Shown) => Shown) => void): () => void {
  const look = () => {
    const now = engine.effectsShown;
    set((was) => (was.scope === now.scope && was.atOnce === now.atOnce && was.label === now.label ? was : now));
  };
  look();
  const id = window.setInterval(look, 500);
  return () => window.clearInterval(id);
}

/** What the engine shows now, looked at twice a second: it changes when a unit is picked or data is loaded. */
export function useShown(): Shown {
  const engine = useEngine();
  const [shown, setShown] = useState<Shown>({ scope: -1, atOnce: 1, label: '' });
  useEffect(() => (engine ? watchShown(engine, setShown) : undefined), [engine]);
  return shown;
}

type Choice = 'one' | 'all' | 'off';

/**
 * Whether the line under the choice says why no explosion shows: one match's only (by choice, or 'auto' past
 * `ALL_UP_TO` matches at once) and no unit picked, so none (43 War Thunder battles: none at all, and nothing said why).
 */
export function noneShownHint(o: { weapons: boolean; effects: string; atOnce: number; scope: number }): boolean {
  const one = o.atOnce > 1 && (o.effects === 'one' || (o.effects === 'auto' && o.atOnce > ALL_UP_TO));
  return o.weapons && one && o.scope === SCOPE_NONE;
}

/** Explosions and shots: this match's, all matches', none; with one match playing: on or off. */
export function EffectScopeControl() {
  const weapons = useStore((s) => s.team.weapons);
  const effects = useStore((s) => s.team.effects);
  const patchTeam = useStore((s) => s.patchTeam);
  const { atOnce, scope } = useShown();
  const many = atOnce > 1;
  const one = many && (effects === 'one' || (effects === 'auto' && scope !== SCOPE_ALL));
  const value: Choice = !weapons ? 'off' : one ? 'one' : 'all';
  const options: { value: Choice; label: string; title?: string }[] = [
    ...(many ? [{ value: 'one' as const, label: t('effects.one'), title: t('effects.oneTitle') }] : []),
    { value: 'all', label: t(many ? 'effects.all' : 'effects.on'), title: many ? t('effects.allTitle') : undefined },
    { value: 'off', label: t('effects.off') },
  ];
  return (
    <div className="field" data-testid="effect-scope">
      <div className="label" title={t('effects.labelTitle')}>
        <span>{t('effects.label')}</span>
      </div>
      {/* With one match "On" keeps the choice by itself for the next load of many. */}
      <Segmented<Choice> value={value} options={options} onChange={(v) => patchTeam(v === 'off' ? { weapons: false } : { weapons: true, shots: true, explosions: true, ...(many ? { effects: v } : {}) })} />
      {/* Why none show: many matches at once and no unit picked (`match/together.ts` SCOPE_NONE); "All" is one click above. */}
      {noneShownHint({ weapons, effects, atOnce, scope }) && (
        <div className="effect-scope-hint" data-testid="effect-scope-hint">
          {t('effects.hint', { count: atOnce })}
        </div>
      )}
    </div>
  );
}

/** Over the view while some matches' explosions and shots are left out: whose are shown, or how to get some. */
export function EffectScopeNote() {
  useLang();
  const on = useStore((s) => s.mode === 'team' && s.team.weapons && s.team.figures && s.timeline.mode === 'play' && !!s.dataset);
  const patchTeam = useStore((s) => s.patchTeam);
  const { scope, atOnce, label } = useShown();
  if (!on || scope === -1 || atOnce <= 1) return null;
  return (
    <div className="effect-scope-note" data-testid="effect-scope-note">
      <span>{scope >= 0 ? t('effects.note.one', { match: label }) : t('effects.note.pick', { count: atOnce })}</span>
      <button type="button" onClick={() => patchTeam({ effects: 'all' })}>
        {t('effects.note.all')}
      </button>
    </div>
  );
}

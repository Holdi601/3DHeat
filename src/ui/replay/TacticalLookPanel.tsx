import { Check, Section, Segmented } from '../controls';
import { useReplayStore } from '../../state/replayStore';
import { LOOK_COLOURS, LOOK_QUALITIES, type TacticalLook } from '../../render/tacticalLook';
import { t } from '../../i18n';
import { useOnOffValue } from '../sectionValue';
import { useShell } from '../shell/shellStore';
import { PartFold } from '../docks/PartMore';

const SWITCHES: Array<keyof TacticalLook> = ['bloom', 'edges', 'contours', 'grid', 'scan', 'rings', 'ladders', 'panels', 'feedAll', 'director'];
/** The new layout's ticks with the tactical look on (DELTA4.md, 2); the other parts are folded. */
export const LOOK_TICKS: Array<keyof TacticalLook> = ['bloom', 'contours', 'grid', 'edges', 'rings', 'panels'];

/**
 * The tactical display: the replay redrawn as a debrief telemetry screen
 * (`render/tacticalLook.ts`), its quality, its colour and each of its parts.
 * Off by default; T switches it.
 */
export function TacticalLookPanel() {
  const look = useReplayStore((s) => s.look);
  const set = (p: Partial<TacticalLook>) => useReplayStore.getState().setLook(p);
  const value = useOnOffValue(look.on);
  const docks = useShell((s) => s.layout === 'docks');
  // The new layout: Natural or Tactical (key T), with Tactical its colour and six ticks; quality and the rest folded (DELTA4.md, 2).
  return (
    <Section title={t('replay.look.title')} defaultOpen={docks || look.on} right={value}>
      {docks ? <NaturalOrTactical /> : <Check label={t('replay.look.on')} checked={look.on} onChange={(on) => set({ on })} title={t('replay.look.onTitle')} />}
      {look.on && (
        <>
          {docks && <LookColour />}
          {docks && <LookTicks />}
          <PartFold on={docks} id="look">
            <div className="field">
              <div className="label">
                <span>{t('replay.look.quality')}</span>
              </div>
              <Segmented
                value={look.quality}
                options={LOOK_QUALITIES.map((q) => ({
                  value: q,
                  label: t(`replay.look.q.${q}`),
                }))}
                onChange={(quality) => set({ quality })}
              />
            </div>
            {!docks && <LookColour />}
            {SWITCHES.filter((k) => !docks || !LOOK_TICKS.includes(k)).map((k) => (
              <Check key={k} label={t(`replay.look.part.${k}`)} checked={look[k] as boolean} onChange={(v) => set({ [k]: v })} title={t(`replay.look.part.${k}Title`)} />
            ))}
          </PartFold>
        </>
      )}
    </Section>
  );
}

function NaturalOrTactical() {
  const on = useReplayStore((s) => s.look.on);
  return (
    <div className="field" title={t('replay.look.onTitle')}>
      <Segmented<'natural' | 'tactical'>
        value={on ? 'tactical' : 'natural'}
        options={[
          { value: 'natural', label: t('docks.look.natural') },
          { value: 'tactical', label: t('docks.look.tactical') },
        ]}
        onChange={(v) => useReplayStore.getState().setLook({ on: v === 'tactical' })}
      />
    </div>
  );
}

function LookColour() {
  const colour = useReplayStore((s) => s.look.colour);
  return (
    <div className="field">
      <div className="label">
        <span>{t('replay.look.colour')}</span>
      </div>
      <Segmented
        value={colour}
        options={LOOK_COLOURS.map((c) => ({
          value: c,
          label: t(`replay.look.c.${c}`),
        }))}
        onChange={(c) => useReplayStore.getState().setLook({ colour: c })}
      />
    </div>
  );
}

function LookTicks() {
  const look = useReplayStore((s) => s.look);
  return (
    <div className="ticks" role="group" aria-label={t('replay.look.title')} data-testid="look-everyday">
      {LOOK_TICKS.map((k) => (
        <label key={k} className="tick" title={t(`replay.look.part.${k}Title`)}>
          <input type="checkbox" checked={look[k] as boolean} onChange={(e) => useReplayStore.getState().setLook({ [k]: e.target.checked })} />
          {t(`replay.look.part.${k}`)}
        </label>
      ))}
    </div>
  );
}

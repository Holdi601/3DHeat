/**
 * The way from a mission to its debrief, for someone who has not read the
 * docs: open a mission (or set up the board), pick the side played and read
 * the briefing, plan, play the round in the game, load its replay, compare.
 * One line says what comes next, with the button that does it; the whole
 * list folds out with what is done ticked.
 */

import { useState } from 'react';
import { t } from '../../i18n';
import { usePlanStore } from '../../state/planStore';
import { useDebrief } from '../../state/debriefStore';
import { useStore } from '../../state/store';
import { showInHost } from '../shell/placement';
import { useShell } from '../shell/shellStore';
import { openData } from '../panels/OpenData';
import { useSeesAll } from './FogPanel';

type Stage = 'open' | 'side' | 'plan' | 'play' | 'replay' | 'debrief';

export function MissionFlow({ onOpenMission, onSaveMission }: { onOpenMission: () => void; onSaveMission: () => void }) {
  const plan = usePlanStore((s) => s.plan);
  const whole = usePlanStore((s) => s.full ?? s.plan);
  const side = usePlanStore((s) => s.view.side);
  const dataset = useStore((s) => s.dataset);
  const debOn = useDebrief((s) => s.on);
  const seesAll = useSeesAll();
  const [open, setOpen] = useState(false);
  const fog = !!whole.fog?.on;
  const planned = plan.arrows.some((a) => a.figure) || (plan.tasks ?? []).length > 0;
  const done: Record<Stage, boolean> = {
    open: !!plan.mission || plan.figures.length > 0,
    side: !fog || !!side || seesAll,
    plan: planned,
    play: !!dataset && planned,
    replay: !!dataset && planned,
    debrief: !!plan.debrief && debOn,
  };
  const stages: Stage[] = fog ? ['open', 'side', 'plan', 'play', 'replay', 'debrief'] : ['open', 'plan', 'play', 'replay', 'debrief'];
  const next = stages.find((s) => !done[s]) ?? null;
  const goPlan = () => showInHost('planDebrief.title') || useShell.getState().setTask('plan', 'plan');
  const action: Partial<Record<Stage, { label: string; run: () => void }>> = {
    open: { label: t('tactics.mission.open'), run: onOpenMission },
    play: plan.mission ? { label: t('tactics.mission.save'), run: onSaveMission } : undefined,
    replay: { label: t('planDebrief.loadReplay'), run: () => void openData(false) },
    debrief: {
      label: t('planDebrief.compare'),
      run: () => {
        goPlan();
        const deb = useDebrief.getState();
        if (plan.debrief && dataset && plan.debrief.replay === dataset.name) deb.open();
        else deb.start();
      },
    },
  };
  // After planning, the replay step is what the user does next even before the round: say both.
  const shown = next === 'play' && !dataset ? 'play' : next;
  const a = shown ? action[shown] : undefined;
  return (
    <div className="mission-flow">
      <div className="mission-flow-next">
        {shown ? (
          <>
            <b>{t('planDebrief.flow.next')}</b> {t(`planDebrief.flow.${shown}${shown === 'play' && plan.mission ? 'Mission' : ''}`)}
            {a && (
              <button className="primary" onClick={a.run}>
                {a.label}
              </button>
            )}
            {shown === 'play' && (
              <button onClick={action.replay!.run} title={t('planDebrief.flow.replay')}>
                {t('planDebrief.loadReplay')}
              </button>
            )}
          </>
        ) : (
          <span>{t('planDebrief.flow.allDone')}</span>
        )}
        <button className="link" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? t('planDebrief.flow.less') : t('planDebrief.flow.all')}
        </button>
      </div>
      {open && (
        <ol className="mission-flow-steps">
          {stages.map((s) => (
            <li key={s} className={done[s] ? 'done' : s === shown ? 'now' : ''}>
              {done[s] ? '✓ ' : ''}
              {t(`planDebrief.flow.${s}${s === 'play' && plan.mission ? 'Mission' : ''}`)}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

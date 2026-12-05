/**
 * The debrief: the round's replay laid over the plan (`tactics/debrief.ts`).
 * Which replay unit each plan unit is (the user can correct it), where the
 * plan's 0:00 falls in the replay, and then per step, per unit, per attack,
 * per objective, per formation and per expected contact what went as planned
 * and what did not - each finding said as "the plan did not survive contact",
 * "the plan was not followed" or "the data does not say why", with the
 * moment it happened one click away on the board.
 */

import { useMemo } from 'react';
import { Section } from '../controls';
import { NumberBox } from '../NumberBox';
import { confirmDialog } from '../shell/kit';
import { t } from '../../i18n';
import { usePlanStore } from '../../state/planStore';
import { useDebrief } from '../../state/debriefStore';
import { useStore } from '../../state/store';
import { clock } from '../../tactics/timing';
import { fogActive } from '../../tactics/fog';
import { isUnitFigure, replaySessions, sideWord, type Finding, type Verdict } from '../../tactics/debrief';
import { openData } from '../panels/OpenData';
import { useFogRights } from './FogPanel';
import { rankOf, useSessionStore } from '../../session/store';

/** A finding in plain words. */
export function findingText(f: Finding): string {
  const v = f.values;
  let s = t(`planDebrief.why.${f.code === 'noEnemyThere' && v.m === -1 ? 'noEnemyAnywhere' : f.code}`, v);
  if (f.code === 'lostBy' && v.tracks) s += ` ${t('planDebrief.why.byTracks')}`;
  if (f.code === 'lost') s += ` ${t('planDebrief.why.whoUnknown')}`;
  if (f.code === 'lost' || f.code === 'lostBy') s += ` ${t(v.exp ? 'planDebrief.why.inExpected' : 'planDebrief.why.notExpected')}`;
  return s;
}

const VERDICT_CLASS: Record<Verdict, string> = { ok: 'ok', plan: 'plan', exec: 'exec', unclear: 'unclear' };

function VerdictTag({ v }: { v: Verdict }) {
  return <span className={`debrief-verdict ${VERDICT_CLASS[v]}`}>{t(`planDebrief.verdict.${v}`)}</span>;
}

/** Jumps the board to a moment of the round (plan seconds). */
function seek(s: number | null) {
  if (s === null) return;
  usePlanStore.getState().setScrub(Math.max(0, s));
}

function At({ s }: { s: number | null }) {
  if (s === null) return null;
  return (
    <button className="link" onClick={() => seek(s)} title={t('planDebrief.jump')}>
      {clock(Math.max(0, s))}
    </button>
  );
}

function Findings({ list }: { list: Finding[] }) {
  if (!list.length) return null;
  return (
    <ul className="debrief-findings">
      {list.map((f, i) => (
        <li key={i} className={VERDICT_CLASS[f.kind]}>
          <At s={f.t} /> {findingText(f)}
        </li>
      ))}
    </ul>
  );
}

export function DebriefPanel() {
  const plan = usePlanStore((s) => s.plan);
  const whole = usePlanStore((s) => s.full ?? s.plan);
  const dataset = useStore((s) => s.dataset);
  const deb = useDebrief();
  const rights = useFogRights();
  // The debrief's settings are the plan's own: in a session the host's and elevated members' (the server refuses the rest).
  const role = useSessionStore((s) => s.role);
  const mayChange = !rights.session || rankOf(role) >= rankOf('elevated');
  const sessions = useMemo(() => (dataset ? replaySessions(dataset) : []), [dataset]);
  const settings = plan.debrief;
  const routed = plan.arrows.some((a) => a.figure) || (plan.tasks ?? []).length > 0;
  const fogged = fogActive(whole);
  if (!routed && !settings) return null;
  const r = deb.result;
  const counts = r ? r.units.filter((u) => u.unit).reduce((c, u) => ({ ...c, [u.verdict]: (c[u.verdict] ?? 0) + 1 }), {} as Partial<Record<Verdict, number>>) : {};
  const figs = plan.figures.filter((f) => isUnitFigure(plan, f));
  const teamName = (id: string) => plan.teams.find((x) => x.id === id)?.name ?? id;
  const unitName = (key: string) => {
    const u = deb.units.find((x) => x.key === key);
    return u ? `${u.pilot || u.key}${u.type ? ` (${u.type})` : ''}` : key;
  };
  return (
    <Section key={settings ? 'set' : 'unset'} title={t('planDebrief.title')} defaultOpen={!!settings}>
      <div className="hint">{t('planDebrief.intro')}</div>
      {!dataset && (
        <>
          <div className="hint">{t('planDebrief.needReplay')}</div>
          <div className="tactics-tools">
            <button className="primary" onClick={() => void openData(false)}>
              {t('planDebrief.loadReplay')}
            </button>
          </div>
        </>
      )}
      {dataset && settings && settings.replay !== dataset.name && <div className="hint warn">{t('planDebrief.otherReplay', { name: settings.replay })}</div>}
      {dataset && fogged && (
        <>
          <div className="hint warn">{t('planDebrief.afterAction')}</div>
          {rights.reveal ? (
            <div className="tactics-tools">
              <button onClick={() => void confirmDialog(t('planDebrief.reveal.ask'), t('planDebrief.reveal.button')).then((ok) => ok && usePlanStore.getState().setReveal(true))}>{t('planDebrief.reveal.button')}</button>
            </div>
          ) : (
            <div className="hint">{t('planDebrief.askHost')}</div>
          )}
        </>
      )}
      {dataset && !fogged && (
        <div className="tactics-tools">
          {sessions.length > 1 && (
            <label className="field">
              <span>{t('planDebrief.round')}</span>
              <select value={deb.session} disabled={!mayChange} onChange={(e) => deb.start(Number(e.target.value))}>
                {sessions.map((s) => (
                  <option key={s.index} value={s.index}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!settings || settings.replay !== dataset.name ? (
            mayChange ? (
              <button className="primary" onClick={() => deb.start()}>
                {t('planDebrief.compare')}
              </button>
            ) : (
              <div className="hint">{t('planDebrief.askCompare')}</div>
            )
          ) : deb.on ? (
            <button onClick={() => deb.close()}>{t('planDebrief.hide')}</button>
          ) : (
            <button className="primary" onClick={() => deb.open()}>
              {t('planDebrief.show')}
            </button>
          )}
        </div>
      )}
      {deb.on && r && settings && (
        <>
          <div className="debrief-after">{t('planDebrief.afterActionOn')}</div>
          <p className="debrief-sum">
            {t('planDebrief.sum', { units: r.units.filter((u) => u.unit).length, ok: counts.ok ?? 0, plan: counts.plan ?? 0, exec: counts.exec ?? 0, unclear: counts.unclear ?? 0 })}
          </p>
          <div className="hint">{t('planDebrief.legend')}</div>
          <label className="field">
            <span>{t('planDebrief.offset')}</span>
            <NumberBox value={Math.round((settings.offset - (dataset?.timeRange[0] ?? 0)) * 10) / 10} step={1} digits={1} disabled={!mayChange} onChange={(v) => deb.setOffset(v + (dataset?.timeRange[0] ?? 0))} />
          </label>
          <div className="hint">{t('planDebrief.offsetHint')}</div>
          {!mayChange && <div className="hint">{t('planDebrief.hostSettles')}</div>}

          <h4>{t('planDebrief.steps')}</h4>
          <table className="debrief-table">
            <thead>
              <tr>
                <th>{t('planDebrief.step')}</th>
                <th>{t('planDebrief.onTime')}</th>
                <th>{t('planDebrief.late')}</th>
                <th>{t('planDebrief.never')}</th>
                <th>{t('planDebrief.offRoute')}</th>
                <th>{t('planDebrief.lost')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {r.steps.map((s) => (
                <tr key={s.step} className={VERDICT_CLASS[s.verdict]}>
                  <td>
                    <button className="link" onClick={() => usePlanStore.getState().setStep(s.step)}>
                      {s.name || t('tactics.step', { n: s.step + 1 })}
                    </button>
                  </td>
                  <td>{s.onTime}</td>
                  <td>{s.late}</td>
                  <td>{s.never}</td>
                  <td>{s.offRoute}</td>
                  <td>{s.lost}</td>
                  <td>
                    <VerdictTag v={s.verdict} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <h4>{t('planDebrief.units')}</h4>
          {r.units
            .filter((u) => u.unit || u.findings.length)
            .map((u) => (
              <div key={u.figure} className="debrief-unit">
                <div className="debrief-unit-head">
                  <button className="link" onClick={() => usePlanStore.getState().select(u.figure)}>
                    {u.label || u.figure}
                  </button>{' '}
                  <VerdictTag v={u.verdict} />
                </div>
                {u.death && (
                  <div className="hint">
                    <At s={u.death.t} /> {u.death.killer ? t('planDebrief.lostBy', { who: u.death.killer, m: Math.round(u.death.off) }) : t('planDebrief.lostAt', { m: Math.round(u.death.off) })}
                  </div>
                )}
                {u.kills.length > 0 && <div className="hint">{t('planDebrief.kills', { n: u.kills.length, names: u.kills.map((k) => k.victim).filter(Boolean).join(', ') })}</div>}
                <Findings list={u.findings} />
              </div>
            ))}

          {r.engagements.length > 0 && <h4>{t('planDebrief.engagements')}</h4>}
          {r.engagements.map((e) => (
            <div key={e.task} className="debrief-unit">
              <div className="debrief-unit-head">
                <button className="link" onClick={() => usePlanStore.setState({ task: e.task })}>
                  {e.label}
                </button>{' '}
                <span className="hint">{e.attackers.join(', ')}</span> <VerdictTag v={e.verdict} />
              </div>
              <Findings list={e.findings} />
            </div>
          ))}

          {r.objectives.length > 0 && <h4>{t('planDebrief.objectives')}</h4>}
          {r.objectives.map((o) => (
            <div key={o.id} className={`debrief-line ${VERDICT_CLASS[o.verdict]}`}>
              {o.label} ({teamName(o.team)}): {o.reached === null ? t('planDebrief.objNever') : t('planDebrief.objReached', { t: clock(o.reached), who: o.by ?? '' })} {t(`planDebrief.objEnd.${o.end}`)}
            </div>
          ))}

          {r.formations.length > 0 && <h4>{t('planDebrief.formations')}</h4>}
          {r.formations.map((f) => (
            <div key={f.group} className={`debrief-line ${f.held ? 'ok' : 'exec'}`}>
              {f.label}: {f.held ? t('planDebrief.formHeld', { pct: Math.round(f.share * 100) }) : f.broken ? t('planDebrief.formBroken', { t: clock(f.broken.t), who: f.broken.member, m: Math.round(f.broken.off), pct: Math.round(f.share * 100) }) : t('planDebrief.formLoose', { pct: Math.round(f.share * 100) })}
            </div>
          ))}

          {(r.contacts.length > 0 || r.unexpected.length > 0) && <h4>{t('planDebrief.contacts')}</h4>}
          {r.contacts.map((c) => (
            <div key={c.area} className={`debrief-line ${c.enemy ? 'ok' : 'unclear'}`}>
              ? {c.label} ({teamName(c.team)}): {c.enemy ? t('planDebrief.contactYes', { t: clock(Math.max(0, c.enemy.t)), who: c.enemy.who }) : t('planDebrief.contactNo')}
              {c.routedThrough ? ` ${t('planDebrief.contactRouted')}` : ''}
              {c.losses ? ` ${t('planDebrief.contactLosses', { n: c.losses })}` : ''}
            </div>
          ))}
          {r.unexpected.map((x) => (
            <div key={x.figure} className="debrief-line plan">
              <At s={x.t} /> {t('planDebrief.unexpectedLoss', { who: x.label })}
            </div>
          ))}

          <h4>{t('planDebrief.match')}</h4>
          <div className="hint">{t('planDebrief.matchHint')}</div>
          <table className="debrief-table">
            <tbody>
              {figs.map((f) => {
                const key = settings.units[f.id] ?? '';
                const how = settings.how?.[f.id];
                const side = sideWord(teamName(f.team));
                const sorted = [...deb.units].sort((a, b) => Number(sideWord(b.team) === side) - Number(sideWord(a.team) === side) || (a.pilot || a.key).localeCompare(b.pilot || b.key));
                return (
                  <tr key={f.id}>
                    <td>{f.label || f.kind}</td>
                    <td>
                      <select value={key} disabled={!mayChange} onChange={(e) => deb.setMatch(f.id, e.target.value)}>
                        <option value="">{t('planDebrief.noUnit')}</option>
                        {sorted.map((u) => (
                          <option key={u.key} value={u.key}>
                            {unitName(u.key)}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="hint">{key && how ? t(`planDebrief.how.${how}`) : ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {r.unmatched > 0 && <div className="hint">{t('planDebrief.unmatched', { n: r.unmatched })}</div>}
          <div className="tactics-tools">
            <button onClick={() => deb.rematch()}>{t('planDebrief.rematch')}</button>
            <button onClick={() => void confirmDialog(t('planDebrief.removeAsk'), t('planDebrief.remove')).then((ok) => ok && (deb.close(), usePlanStore.getState().setDebrief(null)))}>{t('planDebrief.remove')}</button>
          </div>
        </>
      )}
      {deb.on && deb.problem === 'noMatch' && <div className="hint warn">{t('planDebrief.noMatch')}</div>}
    </Section>
  );
}

/**
 * The team debrief of a shooter's match or mission: what to look at, what went well and what happened, a plain
 * sentence each, and a click shows the moment with its marks. Measured by `src/teamwork` from what was recorded.
 */

import { useEffect, useMemo, useState } from 'react';
import { list as listWords, num, t, useLang } from '../../i18n';
import { roundsLeft } from '../../match/roundsWanted';
import { useReplayStore } from '../../state/replayStore';
import { useStore } from '../../state/store';
import { clearTeamwork, runTeamwork, useTeamwork, type TeamDone } from '../../teamwork/client';
import { teamDataThere } from '../../teamwork/read';
import type { Finding, Tone } from '../../teamwork/types';
import { Section } from '../controls';
import { useEngine } from '../EngineContext';
import { clock, useRowsDataset } from '../replay/hooks';
import { clearMarks, goTo, type TeamView } from './go';
import { FloorSwitch, RoomList } from './RoomList';
import { numbersOf, sayFinding, sideName } from './say';
import './teamwork.css';

const GROUPS: Tone[] = ['look', 'good', 'fact'];
/** Of a long list the weightiest first, the rest behind a button. */
const SHORT = 12;

export function TeamDebriefPanel() {
  useLang();
  const d = useRowsDataset();
  const level = useStore((s) => s.level);
  const there = useMemo(() => teamDataThere(d), [d]);
  const st = useTeamwork();
  const engine = useEngine();

  // Another recording: its own debrief.
  useEffect(() => {
    const done = useTeamwork.getState().done;
    if (done ? done.of !== d : useTeamwork.getState().state !== 'idle') {
      clearTeamwork();
      clearMarks(engine);
    }
  }, [d, engine]);
  // Following somebody, or the marks gone: the level whole again.
  const followed = useReplayStore((s) => s.follow !== null);
  useEffect(() => {
    if (followed && engine && useTeamwork.getState().picked) engine.subjectCut = null;
  }, [followed, engine]);

  if (!there) return null;
  return (
    <Section title={t('teamwork.title')}>
      <div className="tw" data-testid="teamwork">
        {st.state !== 'done' && (
          <>
            <p className="tw-dim">{t('teamwork.intro')}</p>
            {level?.kind !== 'model' && <p className="tw-dim">{t('teamwork.noLevel')}</p>}
          </>
        )}
        {st.state === 'running' ? (
          <div className="tw-run" role="status">
            <progress max={1} value={st.progress} aria-label={t('teamwork.running')} />
            <span>{t('teamwork.running')}</span>
            <button type="button" className="ghost" data-usage="teamwork:cancel" onClick={() => clearTeamwork()}>
              {t('teamwork.cancel')}
            </button>
          </div>
        ) : (
          st.state !== 'done' && (
            <button type="button" className="primary" data-testid="teamwork-run" data-usage="teamwork:run" onClick={() => void runTeamwork()}>
              {t('teamwork.run')}
            </button>
          )
        )}
        {st.state === 'failed' && <p className="tw-dim">{t('teamwork.failed')}</p>}
        {st.state === 'done' && st.done && <Report done={st.done} stale={st.done.level !== level} />}
      </div>
    </Section>
  );
}

function Report({ done, stale }: { done: TeamDone; stale: boolean }) {
  const engine = useEngine();
  const picked = useTeamwork((s) => s.picked);
  const session = useStore((s) => s.team.session);
  const [all, setAll] = useState(done.rounds.length < 2);
  const [round, setRound] = useState(() => Math.max(0, session < 0 ? 0 : done.sessions.indexOf(session)));
  const [who, setWho] = useState(-1);
  // Rounds that are sessions: the one played is the one shown.
  useEffect(() => {
    const r = session < 0 ? -1 : done.sessions.indexOf(session);
    if (r >= 0 && done.sessions.lastIndexOf(session) === r) setRound(r);
  }, [session, done]);
  // The filter on the round counts here too: "all rounds" are then the ones it leaves in, picked singly or from-to.
  const d = useRowsDataset();
  const filters = useStore((s) => s.filters);
  const wanted = useMemo(() => roundsLeft(d, filters, done.rounds), [d, filters, done]);
  const wantedKey = wanted ? [...wanted].join() : null;
  useEffect(() => {
    if (wantedKey !== null) setAll(true);
  }, [wantedKey]);
  const { findings } = done.report;
  const shown = useMemo(() => findings.filter((f) => (all ? !wanted || wanted.has(f.round) : f.round === round) && (who < 0 || f.people.some((p) => done.source[p] === who))), [findings, all, wanted, round, who, done]);
  const names = useMemo(() => [...new Map(done.report.people.map((p) => [done.source[p.person], done.people[p.person].name]))].sort((a, b) => a[1].localeCompare(b[1])), [done]);
  const go = (f: Finding, view: TeamView) => goTo(engine, done, f, view);

  return (
    <>
      {stale && (
        <p className="tw-dim">
          {t('teamwork.stale')}{' '}
          <button type="button" className="ghost" data-usage="teamwork:again" onClick={() => void runTeamwork()}>
            {t('teamwork.again')}
          </button>
        </p>
      )}
      <div className="tw-pick">
        {done.rounds.length > 1 && (
          <select aria-label={t('teamwork.round')} data-testid="teamwork-round" data-usage="teamwork:round" value={all ? -1 : round} onChange={(e) => (Number(e.target.value) < 0 ? setAll(true) : (setAll(false), setRound(Number(e.target.value))))}>
            <option value={-1}>{wanted ? t('teamwork.filterRounds', { n: roundLabels(done, wanted) }) : t('teamwork.allRounds')}</option>
            {done.rounds.map((r) => (
              <option key={r.id} value={r.id}>
                {t('teamwork.roundN', { n: r.label })}
              </option>
            ))}
          </select>
        )}
        <select aria-label={t('teamwork.person')} data-testid="teamwork-person" data-usage="teamwork:person" value={who} onChange={(e) => setWho(Number(e.target.value))}>
          <option value={-1}>{t('teamwork.everybody')}</option>
          {names.map(([i, n]) => (
            <option key={i} value={i}>
              {n}
            </option>
          ))}
        </select>
        {picked && (
          <button type="button" className="ghost" data-usage="teamwork:clear" onClick={() => clearMarks(engine)}>
            {t('teamwork.clear')}
          </button>
        )}
      </div>
      <FloorSwitch done={done} round={all ? -1 : round} />
      <RoomList done={done} round={all && done.rounds.length > 1 ? -1 : round} only={wanted} who={who} picked={picked} go={(f) => go(f, 'above')} />
      {GROUPS.map((tone) => (
        <Group key={tone} tone={tone} list={shown.filter((f) => f.tone === tone)} done={done} picked={picked} go={go} rounds={all && done.rounds.length > 1} />
      ))}
      <People done={done} whole={done.rounds.length > 1 && (!all || !!wanted)} />
      <About done={done} />
    </>
  );
}

/** The rounds the filter leaves in, by number; of many the first ones. */
function roundLabels(done: TeamDone, wanted: ReadonlySet<number>): string {
  const names = done.rounds.filter((r) => wanted.has(r.id)).map((r) => r.label);
  return names.length > 6 ? `${listWords(names.slice(0, 5), 'unit')} +${num(names.length - 5, 0)}` : names.length ? listWords(names, 'unit') : '–';
}

function Group({ tone, list, done, picked, go, rounds }: { tone: Tone; list: Finding[]; done: TeamDone; picked: string | null; go: (f: Finding, view: TeamView) => void; rounds: boolean }) {
  const [every, setEvery] = useState(false);
  const short = useMemo(() => (every || list.length <= SHORT ? list : [...list].sort((a, b) => b.weight - a.weight).slice(0, SHORT).sort((a, b) => a.t - b.t)), [list, every]);
  const body = (
    <>
      {!list.length && <p className="tw-dim">{t(`teamwork.none.${tone}`)}</p>}
      <ul className="tw-list">
        {short.map((f) => {
          const r = done.rounds[f.round];
          const time = clock(f.t - (r?.t0 ?? 0));
          return (
            <li key={f.id} className={`tw-item tw-${tone}${f.id === picked ? ' on' : ''}`}>
              <button type="button" className="tw-say" data-testid={`teamwork-${f.kind}`} data-usage="teamwork:moment" aria-pressed={f.id === picked} onClick={() => go(f, 'above')}>
                <span className="tw-time">{rounds ? t('teamwork.timeRound', { n: r?.label ?? '', time }) : time}</span>
                <span>{sayFinding(done, f)}</span>
              </button>
              {f.id === picked && (
                <div className="tw-more">
                  <button type="button" className="ghost" data-usage="teamwork:above" onClick={() => go(f, 'above')}>
                    {t('teamwork.above')}
                  </button>
                  <button type="button" className="ghost" data-testid="teamwork-eyes" data-usage="teamwork:eyes" onClick={() => go(f, 'eyes')}>
                    {t('teamwork.eyes', { name: done.people[f.people[0]]?.name ?? '' })}
                  </button>
                  {f.numbers.length > 0 && (
                    <details>
                      <summary>{t('teamwork.numbers')}</summary>
                      <dl>
                        {numbersOf(f).map(([k, v]) => (
                          <div key={k}>
                            <dt>{k}</dt>
                            <dd>{v}</dd>
                          </div>
                        ))}
                      </dl>
                    </details>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {list.length > short.length && (
        <button type="button" className="ghost" data-usage="teamwork:every" onClick={() => setEvery(true)}>
          {t('teamwork.showAll', { count: list.length })}
        </button>
      )}
    </>
  );
  // What only happened stands folded: the first two say enough.
  if (tone === 'fact')
    return (
      <details className="tw-group">
        <summary>{t('teamwork.group.fact', { count: list.length })}</summary>
        {body}
      </details>
    );
  return (
    <div className="tw-group">
      <h4>{t(`teamwork.group.${tone}`, { count: list.length })}</h4>
      {body}
    </div>
  );
}

function People({ done, whole }: { done: TeamDone; whole: boolean }) {
  const m = (x: number, unit: string) => (Number.isFinite(x) ? `${num(x, 1)} ${unit}` : '–');
  return (
    <details className="tw-group">
      <summary>{t('teamwork.people.title')}</summary>
      {whole && <p className="tw-dim">{t('teamwork.people.whole')}</p>}
      <div className="tw-wide">
        <table>
          <thead>
            <tr>
              <th>{t('teamwork.people.name')}</th>
              <th title={t('teamwork.people.entriesHint')}>{t('teamwork.people.entries')}</th>
              <th title={t('teamwork.people.nearestHint')}>{t('teamwork.people.nearest')}</th>
              <th title={t('teamwork.people.reactionHint')}>{t('teamwork.people.reaction')}</th>
            </tr>
          </thead>
          <tbody>
            {done.report.people.map((p) => (
              <tr key={p.person}>
                <td>
                  {done.people[p.person].name}
                  {done.versus && <span className="tw-dim"> {sideName(done, done.people[p.person].side)}</span>}
                </td>
                <td>{t('teamwork.people.first', { n: p.entries, first: p.first })}</td>
                <td>{m(p.nearest, 'm')}</td>
                <td>{p.reactions ? `${num(p.reaction, 2)} s (${p.reactions})` : '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/** How it was measured, with what this recording had and lacked. */
function About({ done }: { done: TeamDone }) {
  const b = done.report.basis;
  return (
    <details className="tw-group tw-about">
      <summary>{t('teamwork.about.title')}</summary>
      <p>{t('teamwork.about.how')}</p>
      <ul>
        <li>{b.level ? t('teamwork.about.level') : t('teamwork.about.noLevel')}</li>
        {b.level && <li>{t('teamwork.about.rooms')}</li>}
        {b.level && <li>{t('teamwork.about.body')}</li>}
        <li>{t('teamwork.about.doors', { level: b.levelDoors, shape: b.shapeDoors })}</li>
        {b.doorsUnrecorded > 0 && <li>{t('teamwork.about.unrecorded', { count: b.doorsUnrecorded })}</li>}
        <li>{t('teamwork.about.rate', { rate: num(b.rate, 0), ms: num(1000 / Math.max(1, b.rate), 0) })}</li>
        {!b.hold && <li>{t('teamwork.about.noHold')}</li>}
        <li>{b.states ? t('teamwork.about.wounds') : t('teamwork.about.noStates')}</li>
      </ul>
    </details>
  );
}

/**
 * The team debrief room by room: who went in after whom, how long until the room had been looked over, and a click
 * shows it. Above it the switch of the paint on the floor (`teamwork/paint.ts`) with what its colours mean.
 */

import { useEffect, useMemo, useState } from 'react';
import { list, num, t } from '../../i18n';
import type { TeamDone } from '../../teamwork/client';
import { useStore } from '../../state/store';
import { TOGETHER } from '../../teamwork/entries';
import { useTeamFloor } from '../../teamwork/floorNow';
import { beganIn, coloursOf, roomNumbers } from '../../teamwork/paint';
import { roomFinding, roomId } from '../../teamwork/roomShow';
import type { Finding, RoomLog } from '../../teamwork/types';
import { Check } from '../controls';
import { useEngine } from '../EngineContext';
import { clock } from '../replay/hooks';
import { sideName } from './say';

/** Of a long match the first ones, the rest behind a button. */
const SHORT = 16;
const css = (c: readonly number[]) => `rgb(${c.map((v) => Math.round(v * 255)).join(',')})`;
const secs = (x: number): string => num(x, x < 10 ? 1 : 0);

/** A room in words: who came in after whom, and how much of it was looked at when. */
export function sayRoom(done: Pick<TeamDone, 'people' | 'report'>, l: RoomLog): { who: string; looked: string } {
  const name = (p: number) => done.people[p]?.name || t('teamwork.someone');
  // Those close behind one another went in together; who came minutes later did not.
  let n = 1;
  while (n < l.people.length && l.came[n] - l.came[n - 1] <= TOGETHER) n++;
  const late = l.people.slice(n);
  const rest = l.people.slice(1, n);
  const who = [
    rest.length
      ? t('teamwork.rooms.order', { first: name(l.people[0]), rest: list(rest.map((p, i) => t('teamwork.rooms.after', { name: name(p), secs: secs(l.came[i + 1] - l.came[0]) })), 'unit') })
      : t('teamwork.rooms.alone', { name: name(l.people[0]) }),
    ...(late.length ? [t('teamwork.rooms.late', { names: list(late.map(name), 'unit') })] : []),
  ].join(' ');
  const looked = l.clear >= 0 && l.clear < 0.5 ? t('teamwork.rooms.before') : l.clear >= 0 ? t('teamwork.rooms.clear', { secs: secs(l.clear) }) : t('teamwork.rooms.part', { share: num(l.seen * 100, 0) });
  return { who, looked };
}

export function FloorSwitch({ done, round }: { done: TeamDone; round: number }) {
  const on = useTeamFloor((s) => s.on);
  const side = useTeamFloor((s) => s.side);
  const colours = useMemo(() => coloursOf(done.report), [done]);
  const whole = useStore((s) => s.timeline.mode === 'all');
  const engine = useEngine();
  useEffect(() => {
    engine?.invalidate(2);
    return () => engine?.invalidate(2);
  }, [engine, on, side, done]);
  const watch = done.report.watch.find((w) => w.round === round) ?? done.report.watch[0];
  if (!done.report.plan || !watch) return null;
  return (
    <div className="tw-floor" data-testid="teamwork-floor" data-usage="teamwork:floor">
      <Check label={t('teamwork.floor.show')} checked={on} onChange={(v) => useTeamFloor.setState({ on: v })} />
      {on && whole && <p className="tw-dim">{t('teamwork.floor.wait')}</p>}
      {on && (
        <>
          {watch.sides.length > 1 && (
            <select aria-label={t('teamwork.floor.side')} data-testid="teamwork-floor-side" data-usage="teamwork:floorSide" value={side} onChange={(e) => useTeamFloor.setState({ side: Number(e.target.value) })}>
              {watch.sides.map((s) => (
                <option key={s} value={s}>
                  {sideName(done, s)}
                </option>
              ))}
            </select>
          )}
          <ul className="tw-legend">
            {watch.people.map((p, q) =>
              watch.side[q] === side ? (
                <li key={p}>
                  <i style={{ background: css(colours.get(p) ?? [1, 1, 1]) }} />
                  {done.people[p]?.name || t('teamwork.someone')}
                </li>
              ) : null,
            )}
            <li>
              <i className="tw-open" />
              {t('teamwork.floor.open')}
            </li>
            <li>
              <i className="tw-bar" />
              {t('teamwork.floor.bar')}
            </li>
          </ul>
        </>
      )}
    </div>
  );
}

/** The rooms of the round (or, at -1, of all of them, or of `only` these) and of one person, in the order they were gone into. */
export function RoomList({ done, round, only = null, who, picked, go }: { done: TeamDone; round: number; only?: ReadonlySet<number> | null; who: number; picked: string | null; go: (f: Finding) => void }) {
  const [every, setEvery] = useState(false);
  const numbers = useMemo(() => roomNumbers(done.report), [done]);
  const rooms = useMemo(
    () =>
      done.report.rooms.filter((l) => {
        const w = done.report.watch.find((x) => x.round === l.round);
        return (round < 0 ? !only || only.has(l.round) : l.round === round) && (who < 0 || l.people.some((p) => done.source[p] === who)) && !(w && beganIn(l, w));
      }),
    [done, round, only, who],
  );
  if (!rooms.length) return null;
  const many = round < 0 && done.rounds.length > 1;
  const shown = every ? rooms : rooms.slice(0, SHORT);
  return (
    <details className="tw-group" open={!many} data-testid="teamwork-rooms">
      <summary>{t('teamwork.rooms.title', { count: rooms.length })}</summary>
      <ol className="tw-list">
        {shown.map((l) => {
          const r = done.rounds[l.round];
          const time = clock(l.t - (r?.t0 ?? 0));
          const { who: order, looked } = sayRoom(done, l);
          const open = l.findings.filter((id) => done.report.findings.some((f) => f.id === id && f.tone === 'look')).length;
          const id = roomId(l);
          return (
            <li key={id} className={`tw-item${open ? ' tw-look' : ''}${id === picked ? ' on' : ''}`}>
              <button type="button" className="tw-say" data-testid="teamwork-room" data-usage="teamwork:room" aria-pressed={id === picked} onClick={() => go(roomFinding(done.report, l))}>
                <span className="tw-time">{many ? t('teamwork.timeRound', { n: r?.label ?? '', time }) : time}</span>
                <span>
                  <b>{t('teamwork.room', { n: numbers.get(l.room) ?? '' })}</b> {done.versus && <span className="tw-dim">{sideName(done, l.side)}</span>} {order} {looked}
                  {open > 0 && <span className="tw-hint"> {t('teamwork.rooms.open', { count: open })}</span>}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      {rooms.length > shown.length && (
        <button type="button" className="ghost" data-usage="teamwork:everyRoom" onClick={() => setEvery(true)}>
          {t('teamwork.showAll', { count: rooms.length })}
        </button>
      )}
    </details>
  );
}

import { useState } from 'react';
import { t, useLang } from '../../i18n';
import { rowsOf } from '../../state/lineage';
import { useStore } from '../../state/store';
import type { Dataset } from '../../state/types';
import { aboardAt, rideAt, ridersSteps, vehicleKey, type Ride } from '../../data/riders';
import { matchOfSession } from '../../data/matchRows';
import { deadAt, deathsSoon } from '../../data/deaths';
import { useEngine } from '../EngineContext';
import { useSoon } from '../useSoon';
import { usePlayhead } from './hooks';
import { domainAt } from './kindFields';
import { selectAndFollow } from './ReplayOverlay';
import { personAt, vehicleOf, vehicleWords, type Unit, type UnitIndex } from './units';

/** Names shown before "more". */
const MOST = 6;

/**
 * On the card: who sits in the vehicle now, each with the seat where the file says it, or what the person sits in and
 * with whom. A name selects that unit. Nothing where the recording does not say who rides, and on a vehicle nobody
 * ever sat in.
 */
export function Aboard({ dataset, index, unit }: { dataset: Dataset; index: UnitIndex; unit: Unit }) {
  const engine = useEngine();
  const now = usePlayhead(250);
  const session = useStore((s) => s.team.session);
  const riders = useSoon(ridersSteps, rowsOf(dataset)) ?? null;
  const [all, setAll] = useState(false);
  useLang();
  if (!riders) return null;
  const person = personAt(unit, now);
  const ride = rideAt(riders, person, now, session);
  const key = ride ? ride.key : vehicleKey(riders, person, session);
  if (!ride && !key) return null;
  const others = key ? aboardAt(riders, key, now, dataset.personLabels).filter((r) => r.rider !== person) : [];
  const deaths = deathsSoon(dataset);
  const nameOf = (p: number) => index.units[index.personUnit[p]]?.name || dataset.personLabels[p] || '';
  const own = ride && ride.vehicle >= 0 ? index.units[index.personUnit[ride.vehicle]] : undefined;
  const vehicle = ride ? (own && vehicleOf(own, ride.vehicle)) || vehicleWords(ride.name) : '';
  const flies = domainAt(dataset, ride && ride.vehicle >= 0 ? ride.vehicle : ride && !ride.moves ? (others.find((r) => r.moves)?.rider ?? person) : person, now) === 'air';
  const seatText = (r: Ride) => (r.seat ? t(`replay.aboard.seat.${r.seat === 'driver' && flies ? 'pilot' : r.seat}`) : '');
  const head = ride
    ? ride.seat
      ? t('replay.aboard.sitsAs', { vehicle, seat: seatText(ride) })
      : t('replay.aboard.sits', { vehicle })
    : others.length
      ? t('replay.aboard.in', { n: others.length })
      : t('replay.aboard.empty');
  const shown = all ? others : others.slice(0, MOST);
  const show = (p: number) => {
    const u = index.units[index.personUnit[p]];
    if (u) selectAndFollow(u, personAt(u, engine?.live.playhead ?? now));
  };
  return (
    <div className="uc-aboard" data-testid="card-aboard">
      {own ? (
        <button type="button" className="link" title={t('replay.aboard.show')} onClick={() => show(ride!.vehicle)}>
          {head}
        </button>
      ) : (
        <span>{head}</span>
      )}
      {ride && key && <div>{others.length ? t('replay.aboard.with', { n: others.length }) : t('replay.aboard.alone')}</div>}
      {shown.length > 0 && (
        <ul>
          {shown.map((r) => (
            <li key={r.rider}>
              <button type="button" className="link" title={t('replay.aboard.show')} onClick={() => show(r.rider)}>
                {nameOf(r.rider)}
              </button>
              {((words) => (words ? <small> {words}</small> : null))([seatText(r), deaths && deadAt(deaths, r.rider, now, matchOfSession(dataset, session)) ? t('replay.aboard.dead') : ''].filter(Boolean).join(', '))}
            </li>
          ))}
          {others.length > shown.length && (
            <li>
              <button type="button" className="link" onClick={() => setAll(true)}>
                {t('replay.aboard.more', { n: others.length - shown.length })}
              </button>
            </li>
          )}
        </ul>
      )}
      {!riders.seats && others.length > 0 && <small>{t('replay.aboard.noSeats')}</small>}
    </div>
  );
}

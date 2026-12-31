import { useEffect, useState } from 'react';
import type { Dataset } from '../../state/types';
import { list, t, useLang } from '../../i18n';
import { firstInfluences, influencesOf, shotInfluences, type InfluenceSet } from '../../influence/store';
import type { InfluenceSpan } from '../../influence/types';
import { effectWord, influenceName, spanChanges } from '../../influence/words';
import '../../influence/rows';
import { influenceStatus } from '../../influence/sideFile';
import '../../influence/cs2States';
import '../../influence/stateColumns';
import { notInRecording } from '../../influence/notInRecording';
import '../../match/influenceFromStates';
import { unitInfluencesNow } from './influenceUnit';
import './influence.css';
import { useLoadPart } from '../../load/useLoadPart';

/** Seconds between two asks once every adapter has answered: a catalogue arriving later still shows. */
const SETTLED_MS = 1000;

/** The dataset's influences, asked while drawing: every frame while an adapter is still at work, then now and then. */
export function useInfluences(d: Dataset | null): InfluenceSet {
  // Before the first ask (the main thread may be busy for seconds after a load) the card waits, it does not say
  // "nothing held" for a match whose side file is still being read.
  const [set, setSet] = useState<InfluenceSet>(() => firstInfluences(d));
  useEffect(() => {
    setSet(firstInfluences(d));
    if (!d) return;
    let raf = 0;
    let timer = 0;
    let alive = true;
    const ask = () => {
      if (!alive) return;
      const s = influencesOf(d);
      setSet(s);
      if (s.partial) raf = requestAnimationFrame(ask);
      else timer = window.setTimeout(ask, SETTLED_MS);
    };
    raf = requestAnimationFrame(ask);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      clearTimeout(timer);
    };
  }, [d]);
  // While an adapter is still reading: a part of the load line.
  useLoadPart('influences', !!d && set.partial, { kind: 'influences' });
  return set;
}

/** The small sign beside an influence: up helps, down hinders, a diamond both, a dot where the recording does not say; never colour alone. */
export function InfluenceSign({ effect, mixed = false }: { effect: number; mixed?: boolean }) {
  return (
    <span className={`infl-sign ${effect > 0 ? 'up' : effect < 0 ? 'down' : mixed ? 'both' : 'unsaid'}`} aria-label={effectWord(effect, mixed)} title={effectWord(effect, mixed)}>
      {effect > 0 ? '▲' : effect < 0 ? '▼' : mixed ? '◆' : '●'}
    </span>
  );
}

/** One line per influence (a short one repeated is one line), what hinders first. */
export function grouped(spans: readonly InfluenceSpan[]): InfluenceSpan[] {
  const seen = new Map<string, InfluenceSpan>();
  for (const s of spans) if (!seen.has(`${s.id}|${s.by}`)) seen.set(`${s.id}|${s.by}`, s);
  return [...seen.values()].sort((a, b) => a.effect - b.effect);
}

export function InfluenceLine({ s }: { s: InfluenceSpan }) {
  const kind = s.kind ? t(`influence.kind.${s.kind}`) : '';
  return (
    <li className="infl-line" data-influence={s.id}>
      <InfluenceSign effect={s.effect} mixed={!!s.mixed} />
      <span className="infl-name">{influenceName(s)}</span>
      {kind && kind !== `influence.kind.${s.kind}` && <span className="infl-kind">{kind}</span>}
      <span className="infl-size">{spanChanges(s)}</span>
      {s.by && <span className="infl-by">{t('influence.byWhom', { name: s.by })}</span>}
    </li>
  );
}

/**
 * "What affected this shot": what the shooter had on at that moment, and what the target had against shots fired at
 * it. Nothing shows for a dataset without influences.
 */
export function ShotInfluences({ dataset, session, shooter, target, targetName, time }: {
  dataset: Dataset | null;
  session: number;
  shooter: number;
  target: number;
  targetName: string;
  time: number;
}) {
  useLang();
  const set = useInfluences(dataset);
  // A match converted without its influences says so, never "nothing affected it".
  const status = influenceStatus(dataset, session);
  const missing = status === 'missing' || status === 'newer' || status === 'unreadable';
  const notRecorded = (
    <div className="infl-card" data-influence-card="shot">
      <div className="infl-title">{t('influence.title')}</div>
      <div className="infl-none" data-influence-missing={status ?? ''}>
        {t(status === 'newer' ? 'influence.newerFormat' : status === 'unreadable' ? 'influence.unreadable' : 'influence.notForMatch')}
      </div>
    </div>
  );
  // What the game's recordings leave out, said under what is shown (influence/notInRecording.ts).
  const left = notInRecording(dataset);
  const leftOut = left.length > 0 && (
    <div className="infl-missing" data-influence-left={left.length}>
      {t('influence.notRecorded', { list: list(left.map((k) => t(k))) })}
    </div>
  );
  if (!set.spans.length) {
    if (set.partial) return <div className="infl-card infl-loading">{t('influence.loading')}</div>;
    if (missing) return notRecorded;
    // The match's side file was read and holds no row (written empty: nothing was on): nothing affected the shot.
    // Without one, a game whose recordings hold none of it: said plainly, with what they leave out.
    const checked = status === 'ok';
    return checked || left.length ? (
      <div className="infl-card" data-influence-card="shot">
        <div className="infl-title">{t('influence.title')}</div>
        <div className="infl-none">{t(checked ? 'influence.none' : 'influence.nothingHeld')}</div>
        {leftOut}
      </div>
    ) : null;
  }
  const { own, incoming } = shotInfluences(set, session, shooter, target, time);
  if (!own.length && !incoming.length && missing) return notRecorded;
  return (
    <div className="infl-card" data-influence-card="shot">
      <div className="infl-title">{t('influence.title')}</div>
      {!own.length && !incoming.length && <div className="infl-none">{t('influence.none')}</div>}
      {own.length > 0 && (
        <>
          <div className="infl-head">{t('influence.shooter')}</div>
          <ul>{grouped(own).map((s, i) => <InfluenceLine key={`${s.id}-${i}`} s={s} />)}</ul>
        </>
      )}
      {incoming.length > 0 && (
        <>
          <div className="infl-head">{t('influence.incomingNote', { name: targetName || t('influence.target') })}</div>
          <ul>{grouped(incoming).map((s, i) => <InfluenceLine key={`${s.id}-${i}`} s={s} />)}</ul>
        </>
      )}
      {leftOut}
    </div>
  );
}

/**
 * What is on a unit right now (the replay's playhead): its own influences and what acts on shots fired at it. Nothing
 * shows when nothing is on, or the recording holds no influences. Rounds and matches loaded together share the person
 * and one clock: only the spans of the session the unit's row is in now.
 */
export function UnitInfluences({ dataset, person, session, now }: { dataset: Dataset | null; person: number; session: number; now: number }) {
  useLang();
  const set = useInfluences(dataset);
  if (!set.spans.length || person < 0) return null;
  const on = dataset ? unitInfluencesNow(dataset, set, person, session, now) : [];
  if (!on.length) return null;
  const own = on.filter((s) => s.on === 'own');
  const incoming = on.filter((s) => s.on === 'incoming');
  return (
    <div className="infl-card infl-unit" data-influence-card="unit">
      <div className="infl-title">{t('influence.now')}</div>
      {own.length > 0 && <ul>{grouped(own).map((s, i) => <InfluenceLine key={`${s.id}-${i}`} s={s} />)}</ul>}
      {incoming.length > 0 && (
        <>
          <div className="infl-head">{t('influence.onShotsAt')}</div>
          <ul>{grouped(incoming).map((s, i) => <InfluenceLine key={`${s.id}-${i}`} s={s} />)}</ul>
        </>
      )}
    </div>
  );
}

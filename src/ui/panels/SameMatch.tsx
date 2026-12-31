/**
 * Several recordings of one match (docs/same-match.md): offered as one where the files show it, asked where they only
 * look like it, and, once shown as one, what they are and the way back. On the load card before the load, in the
 * window "Data, map, memory" after it.
 */

import { useState } from 'react';
import { int, list, num, t, useLang } from '../../i18n';
import { linkId } from '../../samematch/links';
import type { FoundGroup } from '../../samematch/find';
import { handPicked } from '../../session/dataRefs';
import { keepApart, showAsOne, useSameMatch, type Shown, type Trouble } from '../../state/sameMatch';
import { useStore } from '../../state/store';
import { NumberBox } from '../NumberBox';

/** Up to this many recordings, the user can say themselves that they are one match. */
const BY_HAND = 8;

/** Seconds as said of two clocks: hundredths while that says something. */
const seconds = (s: number) => num(s, s < 0.1 ? 2 : 1);

const namesOf = (keys: readonly string[]): string => {
  const { units } = useSameMatch.getState();
  return list(keys.map((k) => units.find((u) => u.key === k)?.title ?? k));
};

export function SameMatchLines({ loaded }: { loaded: boolean }) {
  useLang();
  const s = useSameMatch();
  const busy = useStore((x) => x.load.active);
  const data = useStore((x) => !!x.dataset);
  if (loaded && !data) return null;
  const again = () => handPicked(s.source, loaded);
  const join = (all: readonly string[][], hand?: Record<string, number>) => {
    for (const keys of all) showAsOne(keys, hand);
    again();
  };
  const apart = (keys: string[]) => {
    keepApart(keys);
    again();
  };
  const sure = s.offers.filter((g) => g.verdict === 'same' && !g.hindrance);
  const asked = s.offers.find((g) => g.verdict !== 'same');
  const blocked = s.offers.find((g) => g.verdict === 'same' && g.hindrance);
  const rest = s.open && s.units.length <= BY_HAND && !s.offers.length && !s.shown.length && !s.trouble.length && !s.apart.length && !s.fromHost;
  const apartNow = s.offers.length || s.trouble.length ? [] : s.apart;
  if (!s.shown.length && !s.offers.length && !s.trouble.length && !apartNow.length && !rest) return null;
  return (
    <div className="same-match" data-testid="same-match">
      {sure.length > 0 && (
        <div className="same-match-offer" data-testid="same-match-offer">
          <b>{t('sameMatch.same.title', { count: sure.length })}</b>
          <span>{sure.length === 1 ? t('sameMatch.same.text', { count: sure[0].keys.length, names: namesOf(sure[0].keys) }) : t('sameMatch.same.many', { count: sure.length })}</span>
          <div className="row wrap">
            <button type="button" className="primary" disabled={busy} data-testid="same-match-join" onClick={() => join(sure.map((g) => g.keys))}>
              {t('sameMatch.showAsOne')}
            </button>
            <button type="button" disabled={busy} data-testid="same-match-apart" onClick={() => sure.forEach((g) => keepApart(g.keys))}>
              {t('sameMatch.keepApart')}
            </button>
          </div>
        </div>
      )}
      {sure.length === 0 && asked && <Question group={asked} busy={busy} onYes={() => join([asked.keys])} />}
      {sure.length === 0 && !asked && blocked && <Blocked why={blocked.hindrance === null ? 'time' : blocked.hindrance} keys={blocked.keys} busy={busy} onHand={(hand) => join([blocked.keys], hand)} />}
      {s.trouble.map((x: Trouble) => (
        <Blocked key={linkId(x.link.keys)} why={x.why} keys={x.link.keys} busy={busy} onHand={(hand) => join([x.link.keys], hand)} />
      ))}
      {s.shown.length > 0 && <ShownAsOne shown={s.shown} busy={busy} fixed={s.fromHost} onApart={apart} />}
      {apartNow.length > 0 && (
        <button type="button" className="link" disabled={busy} data-testid="same-match-again" title={apartNow.map((g) => namesOf(g.keys)).slice(0, 5).join('\n')} onClick={() => join(apartNow.map((g) => g.keys))}>
          {t('sameMatch.again', { count: apartNow.length })}
        </button>
      )}
      {rest && (
        <button type="button" className="link" disabled={busy} data-testid="same-match-by-hand" title={t('sameMatch.byHandTitle')} onClick={() => join([s.units.map((u) => u.key)])}>
          {t('sameMatch.byHand', { count: s.units.length })}
        </button>
      )}
    </div>
  );
}

function Question({ group, busy, onYes }: { group: FoundGroup; busy: boolean; onYes: () => void }) {
  return (
    <div className="same-match-offer ask" data-testid="same-match-ask">
      <span>{t(group.verdict === 'likely' ? 'sameMatch.ask.likely' : 'sameMatch.ask.maybe', { count: group.keys.length, names: namesOf(group.keys) })}</span>
      <div className="row wrap">
        <button type="button" disabled={busy} data-testid="same-match-yes" onClick={onYes}>
          {t('sameMatch.ask.yes')}
        </button>
        <button type="button" disabled={busy} data-testid="same-match-no" onClick={() => keepApart(group.keys)}>
          {t('sameMatch.ask.no')}
        </button>
      </div>
    </div>
  );
}

/** One match, and yet not to be laid together: why, and where only the clocks are missing, the seconds to type. */
function Blocked({ why, keys, busy, onHand }: { why: Trouble['why']; keys: string[]; busy: boolean; onHand: (hand: Record<string, number>) => void }) {
  const { units } = useSameMatch.getState();
  const [off, setOff] = useState<Record<string, number>>({});
  const later = keys.slice(1);
  return (
    <div className="same-match-offer ask" data-testid={`same-match-cannot-${why}`}>
      <span>{t(`sameMatch.cannot.${why}`, { names: namesOf(keys) })}</span>
      {why === 'time' &&
        later.map((k) => (
          <label key={k} className="row">
            <span>{t('sameMatch.hand', { name: units.find((u) => u.key === k)?.title ?? k, first: units.find((u) => u.key === keys[0])?.title ?? keys[0] })}</span>
            <NumberBox className="narrow" value={off[k] ?? 0} step={0.1} onChange={(n) => setOff((o) => ({ ...o, [k]: n }))} data-testid="same-match-seconds" />
          </label>
        ))}
      <div className="row wrap">
        {why === 'time' && (
          <button type="button" disabled={busy} data-testid="same-match-hand" onClick={() => onHand({ [keys[0]]: 0, ...Object.fromEntries(later.map((k) => [k, off[k] ?? 0])) })}>
            {t('sameMatch.showAsOne')}
          </button>
        )}
        <button type="button" disabled={busy} onClick={() => keepApart(keys)}>
          {t('sameMatch.keepApart')}
        </button>
      </div>
    </div>
  );
}

function ShownAsOne({ shown, busy, fixed, onApart }: { shown: readonly Shown[]; busy: boolean; fixed: boolean; onApart: (keys: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const few = open ? shown : shown.slice(0, 3);
  return (
    <div className="same-match-shown" data-testid="same-match-shown">
      {few.map((s) => {
        const r = s.report;
        const off = Math.max(...r.recordings.map((x) => x.sure));
        const byHand = r.recordings.some((x) => x.by === 'hand');
        return (
          <div key={s.id} className="same-match-one">
            <b>{t('sameMatch.shown.title', { count: r.recordings.length })}</b>
            <span>{byHand ? t('sameMatch.shown.hand') : t('sameMatch.shown.sure', { seconds: seconds(Math.max(0.01, off)) })}</span>
            <ul>
              {r.recordings.map((x) => (
                <li key={x.key} title={x.file}>
                  {t('sameMatch.shown.from', { name: x.title, rows: int(x.rows), share: Math.round((100 * x.rows) / Math.max(1, r.rows)) })}
                  {x.alone > 0 && ` ${t('sameMatch.shown.alone', { count: x.alone })}`}
                </li>
              ))}
            </ul>
            <span>
              {t('sameMatch.shown.twice', { count: r.twice })}
              {r.differ > 0 && ` ${t('sameMatch.shown.differ', { count: r.differ })}`}
              {r.moved > 0 && ` ${t('sameMatch.shown.moved', { count: r.moved })}`}
            </span>
            {!fixed && (
              <button type="button" className="link" disabled={busy} data-testid="same-match-undo" title={t('sameMatch.undoTitle')} onClick={() => onApart(s.link.keys)}>
                {t('sameMatch.undo')}
              </button>
            )}
          </div>
        );
      })}
      {shown.length > 3 && (
        <button type="button" className="link" onClick={() => setOpen(!open)}>
          {open ? t('sameMatch.shown.fewer') : t('sameMatch.shown.more', { count: shown.length - 3 })}
        </button>
      )}
    </div>
  );
}

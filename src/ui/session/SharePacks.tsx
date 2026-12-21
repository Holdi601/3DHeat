/**
 * Unit models, cars and figures in a session's share panel. The host: each pack
 * the loaded data and laps are drawn with, where it is, how many of its models the data
 * needs and what sharing them sends (and how long members take to fetch
 * it), with a button for the needed ones (more after new data) and a list
 * to add any other of the pack's models. A member: which units are still
 * drawn as simple figures, and why.
 */

import { useEffect, useMemo, useState } from 'react';
import { int, t, useLang } from '../../i18n';
import type { CatalogEntry, PackListing } from '../../session/assets';
import { carNeedsOf, downloadSeconds, knownUnits, modelNeedsOf, packListingOf, unitsBytes, useNeedsStamp, usePackListings } from '../../session/neededModels';
import { gameName } from '../../data/pickIdentity';
import { useMemberRoom, useRoom, type PackPlan } from '../../session/room';
import { useSessionStore } from '../../session/store';
import { useRaceStore } from '../../state/raceStore';
import { useStore } from '../../state/store';
import { sizeText } from './shareFlow';

/** The upload speed the download time is told at, megabits a second. */
export const UPLOAD_MBIT = 20;

/** A download time, rounded: seconds under a minute, then minutes, then hours. */
export function timeText(bytes: number, mbit = UPLOAD_MBIT): string {
  const s = Math.max(1, Math.round(downloadSeconds(bytes, mbit)));
  if (s < 60) return t('session.share.pack.seconds', { n: s });
  const m = Math.round(s / 60);
  if (m < 120) return t('session.share.pack.minutes', { n: m });
  return t('session.share.pack.hours', { n: Math.round(m / 6) / 10 });
}

/** The pack's folder under the levels folder, as the host knows it (never shown to members). */
const folderOf = (path: string) => path.replace(/\/model-pack\.json$/i, '');

/** What a pack is called in the list: a game's models, its cars, the figure pack. */
function packTitle(pack: CatalogEntry): string {
  const game = gameName(pack.game) ?? pack.game;
  if (pack.kind === 'cars') return t('session.share.pack.titleCars', { game });
  return pack.kind === 'figure-pack' ? t('session.share.pack.titleFigures', { name: pack.name }) : t('session.share.pack.title', { game });
}

/** A unit's name for the lists: its name, else its id. */
const unitLabel = (u: PackListing['units'][number]) => (u.name && u.name.toLowerCase() !== u.id ? `${u.name} (${u.id})` : u.id);

/**
 * The host's list of a pack's models to add: search, tick, share. `base`: the units in the share already (the needed
 * ones and those shared); the share sends them with the ticked ones, as one item.
 */
export function PackChooser({ pack, base, busy, onShare }: { pack: CatalogEntry; base: string[]; busy: boolean; onShare: (e: CatalogEntry) => void }) {
  useLang();
  const listing = usePackListings((s) => s.by[pack.path]) ?? 'loading';
  useEffect(() => void packListingOf(pack.path), [pack.path]);
  const [filter, setFilter] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const inShare = useMemo(() => new Set(base), [base]);
  const shown = useMemo(() => {
    if (typeof listing !== 'object') return [];
    const f = filter.trim().toLowerCase();
    return listing.units.filter((u) => !inShare.has(u.id) && (!f || `${u.id} ${u.name ?? ''} ${(u.names ?? []).join(' ')} ${(u.aliases ?? []).join(' ')} ${u.type ?? ''}`.toLowerCase().includes(f)));
  }, [listing, filter, inShare]);
  if (listing === 'loading') return <p className="session-hint">{t('session.share.pack.reading')}</p>;
  if (listing === 'failed') return <p className="session-hint">{t('session.share.pack.noList')}</p>;
  const all = knownUnits(listing, [...base, ...picked]);
  const addBytes = unitsBytes(listing, all) - unitsBytes(listing, base) + (base.length ? 0 : listing.base);
  const toggle = (id: string) => {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPicked(next);
  };
  return (
    <div className="session-pack-chooser" data-testid="pack-chooser">
      <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t('session.share.pack.search')} aria-label={t('session.share.pack.search')} />
      <ul className="session-list">
        {shown.slice(0, 80).map((u) => (
          <li key={u.id} className="session-member-row">
            <label className="session-check session-pick">
              <input type="checkbox" checked={picked.has(u.id)} onChange={() => toggle(u.id)} />
              <span className="session-name">{unitLabel(u)}</span>
            </label>
            <span className="session-flag">{sizeText(u.size)}</span>
          </li>
        ))}
      </ul>
      {shown.length > 80 && <p className="session-hint">{t('session.share.pack.more', { n: shown.length - 80 })}</p>}
      <button
        type="button"
        className="small"
        disabled={busy || !picked.size}
        data-testid="pack-chooser-share"
        onClick={() => {
          onShare({ ...pack, units: all, total: unitsBytes(listing, all) });
          setPicked(new Set());
        }}
      >
        {t('session.share.pack.shareAdded', { n: picked.size, size: sizeText(Math.max(0, addBytes)) })}
      </button>
    </div>
  );
}

/** The host: one pack the loaded data is drawn with - where it is, what the data needs of it, what is shared. */
export function PackPlanRow({ plan, source, busy, onShare }: { plan: PackPlan; source: CatalogEntry | undefined; busy: boolean; onShare: (e: CatalogEntry) => void }) {
  useLang();
  const { listing, needed, shared, missing, pack } = plan;
  const neededBytes = unitsBytes(listing, needed);
  const missingBytes = missing.length ? unitsBytes(listing, missing) - (shared?.length ? listing.base : 0) : 0;
  const sendBytes = source ? (source.total ?? source.size) : neededBytes;
  return (
    <li className="session-pack" data-testid="pack-plan">
      <div className="session-name">{packTitle(pack)}</div>
      <p className="session-hint">{t('session.share.pack.where', { folder: folderOf(pack.path), n: int(listing.units.length), size: sizeText(listing.total) })}</p>
      {needed.length > 0 ? (
        <p className="session-hint" data-testid="pack-needed">
          {t('session.share.pack.needed', { n: needed.length, size: sizeText(neededBytes), all: sizeText(listing.total) })}
        </p>
      ) : (
        <p className="session-hint">{t('session.share.pack.noneNeeded')}</p>
      )}
      {shared && shared.length > 0 && <p className="session-hint">{t('session.share.pack.sharedNow', { n: shared.length })}</p>}
      {missing.length > 0 && source && (
        <>
          <p className="session-hint">{t('session.share.pack.time', { time: timeText(shared?.length ? missingBytes : sendBytes), mbit: UPLOAD_MBIT })}</p>
          <button type="button" className={shared?.length ? 'primary small' : 'small'} disabled={busy} data-testid="pack-share-needed" onClick={() => onShare(source)}>
            {shared?.length
              ? t('session.share.pack.shareMore', { n: missing.length, size: sizeText(missingBytes) })
              : t('session.share.pack.shareNeeded', { n: missing.length, size: sizeText(sendBytes) })}
          </button>
        </>
      )}
      {missing.length === 0 && needed.length > 0 && <p className="session-hint">{t('session.share.pack.allShared')}</p>}
      <details className="session-more">
        <summary>{t('session.share.pack.addMore')}</summary>
        <PackChooser pack={pack} base={knownUnits(listing, [...needed, ...(shared ?? [])])} busy={busy} onShare={onShare} />
      </details>
    </li>
  );
}

type Why = 'host' | 'withheld' | 'notShared' | 'notLoaded' | 'loading' | 'other';

/** A member: the units and cars still drawn as simple figures, grouped by why. */
export function MemberStandIns() {
  useLang();
  const dataset = useStore((s) => s.dataset);
  const doc = useRoom((s) => s.doc);
  const status = useMemberRoom((s) => s.status);
  const progress = useMemberRoom((s) => s.progress);
  const role = useSessionStore((s) => s.role);
  const joined = useSessionStore((s) => s.state === 'joined');
  const laps = useRaceStore((s) => s.laps);
  const carPacks = useRaceStore((s) => s.carPacks);
  useNeedsStamp((s) => s.n);
  if (role === 'host' || !joined) return null;
  // Worked out again when the packs change (the memo keys on the model pack stamp).
  const units = dataset ? modelNeedsOf(dataset).standIns : [];
  const cars = carNeedsOf(laps, carPacks).standIns;
  if (!units.length && !cars.length) return null;
  const hostStands = new Set(doc.standIns ?? []);
  const packWhy = (kinds: string[]): Why => {
    const packNeeds = doc.needs.filter((n) => kinds.includes(n.kind));
    if (!packNeeds.length) return 'notShared';
    if (packNeeds.some((n) => doc.notSharing?.includes(n.id))) return 'withheld';
    for (const n of packNeeds) {
      const offer = doc.offers.find((o) => o.need === n.id);
      if (!offer) return 'notShared';
      const st = status[n.id];
      if (st === 'loading' || (progress && progress.name === offer.name)) return 'loading';
      if (st === 'offered' || st === 'missing') return 'notLoaded';
      if (offer.units !== undefined && offer.units < (n.units ?? 0)) return 'notShared';
    }
    return 'other';
  };
  const groups = new Map<Why, string[]>();
  for (const [names, kinds] of [
    [units, ['model-pack', 'figure-pack']],
    [cars, ['cars']],
  ] as const) {
    const why = packWhy([...kinds]);
    for (const name of names) {
      const w: Why = hostStands.has(name) ? 'host' : why;
      groups.set(w, [...(groups.get(w) ?? []), name]);
    }
  }
  const order: Why[] = ['loading', 'notLoaded', 'withheld', 'notShared', 'other', 'host'];
  return (
    <section className="session-sec" data-testid="stand-ins">
      <h3>{t('session.share.standIns.title', { n: units.length + cars.length })}</h3>
      <ul className="session-note">
        {order
          .filter((w) => groups.has(w))
          .map((w) => {
            const names = groups.get(w)!;
            const list = names.slice(0, 8).join(', ') + (names.length > 8 ? ` ${t('session.share.standIns.andMore', { n: names.length - 8 })}` : '');
            return (
              <li key={w} data-why={w}>
                <strong>{list}</strong>: {t(`session.share.standIns.${w}`)}
              </li>
            );
          })}
      </ul>
    </section>
  );
}

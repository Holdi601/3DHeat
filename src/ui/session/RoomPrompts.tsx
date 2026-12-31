/**
 * The room over the view (`session/room.ts`): the host's question when
 * members lack the map, the catalogue, a pack or the data ("share them with
 * them?"), a member's question when the host shared what is not here yet
 * ("download?"), and a member told what the host has that it lacks. The
 * driver keeps the room up to date: the host's from what is loaded and
 * shared, a member's from the host's room and what is loaded here.
 */

import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { FRAME_MARK } from '../../data/frames';
import { gameName } from '../../data/pickIdentity';
import { t, useLang } from '../../i18n';
import { base, notAgreed, refreshShareIndex, useShareIndex } from '../../session/assets';
import { loadedData, useLoadedRefs } from '../../session/dataRefs';
import { forgetDataShare, shareRegrouped, usePublishProgress, type DataProgress } from '../../session/dataShare';
import { membersBehind, useFrameHold } from '../../session/frameHold';
import { forgetGoesOut, useGoesOut } from '../../session/goesOut';
import { useLacks } from '../../session/lacks';
import { connLabel, reconnectHint } from '../../session/connText';
import { leaveSession } from '../../session/endSession';
import { inAppSession } from '../../session/appHosting';
import { appInvoke } from '../../appHost';
import { JOIN_TODO } from './sessionUrl';
import { forgetLapShare, lapsTag } from '../../session/lapShare';
import {
  acceptMemberAsk,
  adoptHostPacks,
  checkHold,
  checkMemberRoom,
  dataNeedId,
  needName,
  declineHostAsk,
  declineMemberAsk,
  needSource,
  othersInRoom,
  publishRoom,
  registerRoomDoc,
  resetMemberRoom,
  updateHostAsk,
  useHostAsk,
  useMemberRoom,
  useRoom,
  type Need,
} from '../../session/room';
import { clearOldAssets } from '../../session/sessionFiles';
import { clearLeft, enterSession, leftSession } from '../../session/sessionCache';
import { rankOf, useSessionStore, type SessionState } from '../../session/store';
import { httpUrl, keptPlace, session } from '../../session/client';
import { subscribeCatalogSelection } from '../../state/catalogSelection';
import { useNeedsStamp } from '../../session/neededModels';
import { usePlanStore } from '../../state/planStore';
import { useRaceStore } from '../../state/raceStore';
import { useStore } from '../../state/store';
import { useShareRights } from './PublicSection';
import { ShareAgreementHost, ShareQuestion } from './ShareAgreement';
import { OutAsk } from './OutAsk';
import { dataOut, shareEntries, sizeText } from './shareFlow';
import { ShareStoppedToast } from './ShareState';

/** What the room says of a part; a member sees the map, the data and the laps without a name until the host shares them. */
const needLabel = (n: { kind: string; name: string; game: string; files?: number; units?: number }) =>
  !n.name && n.kind === 'level'
    ? t('session.room.kind.levelBare')
    : !n.name && (n.kind === 'data' || n.kind === 'laps')
    ? t(`session.room.kind.${n.kind}Bare`, { n: (n.kind === 'data' ? n.files : n.units) ?? 1 })
    : n.kind === 'laps'
    ? t('session.room.kind.laps', { name: n.name, n: n.units ?? 1 })
    : n.kind === 'data' && (n.files ?? 0) > 1 ? t('session.room.kind.dataMany', { name: n.name, n: n.files }) : t(`session.room.kind.${n.kind}`, { name: n.name || gameName(n.game) || n.game, game: n.game });

/** A bar for a share or a download that goes by bytes. */
function Bar({ p }: { p: DataProgress }) {
  return <progress className="session-room-bar" max={Math.max(1, p.total)} value={Math.min(p.bytes, p.total)} />;
}

/** The host: its data going up to the session server, file by file, before the members can fetch it. */
function HostPublishing() {
  const p = usePublishProgress((s) => s.progress);
  if (!p) return null;
  return (
    <div className="session-room-card" role="status" data-testid="room-host-publishing">
      {t('session.data.uploading', { done: p.done, all: p.all, got: sizeText(p.bytes), size: sizeText(p.total) })}
      <Bar p={p} />
    </div>
  );
}

/** Keeps the room: the host's published, a member's checked. Renders nothing. */
function RoomDriver() {
  const state = useSessionStore((s) => s.state);
  const role = useSessionStore((s) => s.role);
  const joined = state === 'joined';
  useEffect(() => {
    registerRoomDoc();
    // Hosts' maps and models an earlier version kept in this browser.
    void clearOldAssets();
    // And what sessions that ended without this page left of the host's recordings.
    const place = keptPlace();
    void clearLeft(place ? httpUrl(place.url) : undefined);
    // For the sharing smoke test (tools/smoke-session-share.mjs) and the console.
    const hook = (window as unknown as { __heat3dSession?: Record<string, unknown> }).__heat3dSession;
    if (hook)
      hook.room = {
        useRoom,
        useMemberRoom,
        useHostAsk,
        useShareIndex,
        // The data loaded here, as the room names it (the sharing probes compare it with the host's).
        loadedDataNeed: () => {
          const { picked, links } = loadedData();
          return picked.length ? dataNeedId(picked, links) : '';
        },
        // What the shared unit list calls a unit, and whether the shared model of a game's unit makes its figure.
        unitName: async (id: string) => (await import('../../figures/unitcatalog')).catalogName(id),
        unitModel: async (game: string, id: string) => {
          const fp = await import('../../figures/figurepack');
          const name = fp.ownGameModel(game, id);
          if (!name) return { name: null, loaded: false };
          await Promise.race([fp.loadPackFigures([name]), new Promise((r) => setTimeout(r, 20_000))]);
          return { name, loaded: fp.packFigureLoaded(name) };
        },
        // The unit models: the line the Figures settings show, the host's choice a member follows, and (the host) a choice.
        unitModels: async () => {
          const [ui, mc, cs] = await Promise.all([import('../panels/UnitModels'), import('../../figures/modelChoice'), import('../../state/catalogSelection')]);
          const game = cs.currentCatalogSelection().dataGame;
          return { status: ui.currentUnitModelsStatus()?.text ?? '', host: mc.useModelChoice.getState().host, choice: mc.modelChoiceOf(game), game };
        },
        setUnitModels: async (choice: string) => {
          const [mc, cs] = await Promise.all([import('../../figures/modelChoice'), import('../../state/catalogSelection')]);
          mc.useModelChoice.getState().set(cs.currentCatalogSelection().dataGame || mc.OTHER_DATA, choice);
        },
        // The loaded data's rows, the pack models its units are drawn with (game:unit) and its stand-ins (`neededModels.ts`).
        modelNeeds: async () => {
          const [st, nm] = await Promise.all([import('../../state/store'), import('../../session/neededModels')]);
          const d = st.useStore.getState().dataset;
          const n = nm.modelNeedsOf(d);
          return { rows: d?.count ?? 0, models: [...n.byGame].flatMap(([g, u]) => [...u].map((x) => `${g}:${x}`)).sort(), standIns: n.standIns, figures: [...n.figures].sort() };
        },
        // The loaded laps' cars: what each is drawn as here, and whether that is a car file's (`race/carMatch.ts`).
        carsDrawn: async () => {
          const [{ carBody }, { packCarName }] = await Promise.all([import('../../race/carMatch'), import('../../race/carPack')]);
          const s = useRaceStore.getState();
          return s.laps.map((l) => {
            const b = carBody(l, s.carPacks);
            return { lap: l.car.name ?? '', match: b.match.car ? packCarName(b.match.car) : '', kind: b.match.kind, model: b.model?.name ?? '', own: !b.model?.pack };
          });
        },
        // The laps and bodies of this page, to compare with another's (`tools/smoke-session-shareapp.mjs`).
        probe: () => import('../../session/shareProbe'),
        // How fine the models are drawn (Settings › Model detail), shared with the figures' view.
        modelDetail: async () => (await import('../../state/store')).useStore.getState().team.modelDetail,
        setModelDetail: async (v: 'auto' | 'high' | 'highest') => (await import('../../state/store')).useStore.getState().patchTeam({ modelDetail: v }),
      };
  }, []);
  // Members on an older 3DHeat and a game it draws in mirror image (`frameHold.ts`): as the members, the room and the scene change.
  useEffect(() => {
    if (!joined) return;
    const subs = [
      useSessionStore.subscribe((s, p) => (s.members !== p.members || s.role !== p.role) && checkHold()),
      useRoom.subscribe(checkHold),
      useStore.subscribe((s, p) => (s.dataset !== p.dataset || s.level !== p.level) && checkHold()),
      useRaceStore.subscribe((s, p) => s.laps !== p.laps && checkHold()),
      usePlanStore.subscribe((s, p) => s.plan !== p.plan && (role === 'host' ? publishRoom() : checkHold())),
    ];
    checkHold();
    return () => {
      for (const u of subs) u();
    };
  }, [joined, role]);
  // The host: the room follows the loaded map, the catalogue, what is shared and the data.
  useEffect(() => {
    if (!joined || role !== 'host') return;
    void refreshShareIndex().then(publishRoom);
    const subs = [
      // New data of the same game may need other unit models (`neededModels.ts`).
      useStore.subscribe((s, p) => (s.level !== p.level || s.dataset !== p.dataset) && publishRoom()),
      // The levels folder's level and the unit models chosen for the data (state/catalogSelection.ts).
      subscribeCatalogSelection(() => publishRoom()),
      useShareIndex.subscribe(() => publishRoom()),
      useLoadedRefs.subscribe(() => {
        publishRoom();
        // The same files with two recordings shown as one now: the members follow.
        void shareRegrouped();
      }),
      // Every row of large data looked at; laps loaded, and the car files they are drawn from.
      useNeedsStamp.subscribe(() => publishRoom()),
      useGoesOut.subscribe((s, p) => s.answers !== p.answers && publishRoom()),
      useRaceStore.subscribe((s, p) => (s.laps !== p.laps || s.carPacks !== p.carPacks) && publishRoom()),
      useSessionStore.subscribe((s, p) => s.info?.dataset !== p.info?.dataset && publishRoom()),
      // Asked again when a member joins, lacks something, or the map changes.
      useLacks.subscribe(() => {
        // Everyone has the same recordings now, or no longer.
        publishRoom();
        updateHostAsk();
      }),
      useRoom.subscribe(() => updateHostAsk()),
      // What the host shares it draws too (a model pack its own server does not hand out).
      useRoom.subscribe(() => void adoptHostPacks()),
      useSessionStore.subscribe((s, p) => s.members !== p.members && updateHostAsk()),
      // The first member in: every row's needs are worked out now (`modelNeedsOf`).
      useSessionStore.subscribe((s, p) => othersInRoom(s.members, s.me) !== othersInRoom(p.members, p.me) && publishRoom()),
    ];
    // The catalogue folder may change (a new extraction): read again now and then.
    const timer = window.setInterval(() => void refreshShareIndex(), 30_000);
    publishRoom();
    return () => {
      for (const u of subs) u();
      window.clearInterval(timer);
    };
  }, [joined, role]);
  // A member: the host's room against what is here.
  useEffect(() => {
    if (!joined || role === 'host' || !role) return;
    const check = () => void checkMemberRoom();
    const subs = [useRoom.subscribe(check), useStore.subscribe((s, p) => s.level !== p.level && check()), useLoadedRefs.subscribe(check), useRaceStore.subscribe((s, p) => (s.carPacks !== p.carPacks || s.laps !== p.laps) && check())];
    check();
    return () => {
      for (const u of subs) u();
    };
  }, [joined, role]);
  useEffect(() => {
    // The host's recordings are kept here as long as this browser is in the session.
    if (state === 'joined' && role !== 'host') enterSession(base());
    if (state !== 'off' && state !== 'closed') return;
    void leftSession();
    resetMemberRoom();
    forgetLapShare();
    forgetDataShare();
    forgetGoesOut();
    useFrameHold.setState({ held: false, game: null });
  }, [state, role]);
  return null;
}

/** Whether what is on screen is held back between members on different versions of 3DHeat, and who has to update; nothing otherwise. */
export function useHoldText(): string | null {
  useLang();
  const members = useSessionStore((s) => s.members);
  const me = useSessionStore((s) => s.me);
  const room = useRoom((s) => s.doc);
  const hold = useFrameHold();
  const host = members.find((m) => m.role === 'host');
  if (hold.held && host) return t('session.frame.hostBehind', { game: gameName(hold.game) ?? '', host: host.name });
  const who = membersBehind(members, me ?? 0, room);
  if (host?.frame !== FRAME_MARK || !who.length) return null;
  return t('session.frame.membersBehind', { game: gameName(room.turned) ?? '', who: who.join(', '), n: who.length });
}

/** Says so once over the view; the session panel says it as long as it is so. */
function HoldNote() {
  const text = useHoldText();
  const [read, setRead] = useState<string | null>(null);
  if (!text || text === read) return null;
  return (
    <div className="session-room-card" role="alert" aria-label={t('session.frame.title')} data-testid="frame-hold">
      <strong>{t('session.frame.title')}</strong>
      <p>{text}</p>
      <div className="session-actions">
        <button type="button" className="primary" onClick={() => setRead(text)}>
          {t('shell.confirm.ok')}
        </button>
      </div>
    </div>
  );
}

/**
 * The host: members lack what is on the host's screen. One press decides:
 * Allow all, Don't share, or Choose parts (a box per part, then one Share).
 * With maps or models among them the host has not agreed to share in this
 * session, it is the one question about those (`ShareAgreement.tsx`).
 */
function HostAsk() {
  const ask = useHostAsk((s) => s.ask);
  const [rights, setRights] = useShareRights();
  const [busy, setBusy] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [parts, setParts] = useState<Set<string> | null>(null);
  const index = useShareIndex((s) => s.index);
  const chosen = parts ?? new Set((ask?.needs ?? []).map((n) => n.id));
  const assets = notAgreed((ask?.needs ?? []).map((n) => needSource(n.id)).filter((x): x is NonNullable<typeof x> => !!x), index);
  if (!ask) return null;
  const share = async (ids: Set<string>) => {
    const needs = ask.needs.filter((n) => ids.has(n.id));
    const items = needs.map((n) => needSource(n.id)).filter((x): x is NonNullable<typeof x> => !!x);
    // Only what was asked about: other data loaded in the meantime is asked about anew.
    const of = loadedData();
    const data = needs.find((n) => n.kind === 'data' && n.id === dataNeedId(of.picked, of.links));
    const lapsNow = useRaceStore.getState().laps;
    const laps = needs.find((n) => n.kind === 'laps' && n.tag === lapsTag(lapsNow));
    setBusy(true);
    try {
      // "Allow all" and "Share" are the host's confirmation; the panel's tick says it for later shares too.
      await shareEntries(items, { rightsGiven: true, assetsAgreed: assets.map((i) => i.path).filter((x) => items.some((i) => i.path === x)), data: data ? { name: needName(data), size: data.size, of } : null, laps: laps ? { name: needName(laps), size: laps.size, of: lapsNow } : null });
      if (!rights) setRights(true);
    } finally {
      setBusy(false);
      setChoosing(false);
      setParts(null);
      // What the host left out is not asked about again until something new comes.
      const left = ask.needs.filter((n) => !ids.has(n.id));
      if (left.length) declineHostAsk(new Set(left.map((n) => n.id)));
      else useHostAsk.setState({ ask: null });
      updateHostAsk();
    }
  };
  const toggle = (id: string) => {
    const next = new Set(chosen);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setParts(next);
  };
  if (assets.length)
    return (
      <ShareQuestion
        key={ask.key}
        lines={ask.needs.map((n) => ({ id: n.id, source: needSource(n.id), kind: n.kind, name: needLabel({ ...n, name: needName(n), game: needSource(n.id)?.game || n.game }), size: n.size, files: n.files, units: n.units, game: n.game, who: ask.members.length > 1 ? ask.who[n.id] : undefined }))}
        guests={ask.members}
        testIds="room-host"
        busy={busy}
        onAnswer={(ids) => (ids ? void share(new Set(ids)) : declineHostAsk())}
      />
    );
  const total = ask.needs.filter((n) => chosen.has(n.id)).reduce((a, n) => a + n.size, 0);
  return (
    <div className="session-room-card" role="alertdialog" aria-label={t('session.room.hostTitle')} data-testid="room-host-ask">
      <strong>{t('session.room.hostTitle')}</strong>
      <p>{t('session.room.hostLacks', { who: ask.members.join(', '), n: ask.members.length })}</p>
      <ul className={`session-room-list${choosing ? ' choosing' : ''}`}>
        {ask.needs.map((n: Need) => {
          const label = (
            <>
              {needLabel({ ...n, name: needName(n), game: needSource(n.id)?.game || n.game })}
              {n.kind === 'level' && n.game ? ` · ${gameName(n.game) ?? n.game}` : ''}
              {n.size ? ` · ${sizeText(n.size)}` : ''}
              {needSource(n.id)?.confidential ? ` · ${t('session.share.confidential')}` : ''}
              {ask.members.length > 1 && ask.who[n.id] ? <span className="session-flag"> ({ask.who[n.id].join(', ')})</span> : null}
            </>
          );
          return (
            <li key={n.id}>
              {choosing ? (
                <label className="session-check">
                  <input type="checkbox" checked={chosen.has(n.id)} onChange={() => toggle(n.id)} data-testid={`room-part-${n.kind}`} />
                  <span>{label}</span>
                </label>
              ) : (
                label
              )}
            </li>
          );
        })}
      </ul>
      {ask.needs.some((n) => n.kind === 'data' && chosen.has(n.id)) && <p className="session-hint" data-testid="data-out">{dataOut()}</p>}
      <p className="session-hint">{t('session.room.hostDecide')}</p>
      {choosing ? (
        <div className="session-actions">
          <button type="button" className="primary" disabled={busy || chosen.size === 0} onClick={() => void share(chosen)} data-testid="room-host-share-parts">
            {busy ? t('session.share.sharing') : t('session.room.shareParts', { n: chosen.size, size: sizeText(total) })}
          </button>
          <button type="button" disabled={busy} onClick={() => setChoosing(false)}>
            {t('shell.confirm.cancel')}
          </button>
        </div>
      ) : (
        <div className="session-actions">
          <button type="button" className="primary" disabled={busy} onClick={() => void share(new Set(ask.needs.map((n) => n.id)))} data-testid="room-host-share">
            {busy ? t('session.share.sharing') : t('session.room.allowAll', { size: sizeText(total) })}
          </button>
          <button type="button" disabled={busy} onClick={() => declineHostAsk()} data-testid="room-host-decline">
            {t('session.room.dontShare')}
          </button>
          <button type="button" className="ghost" disabled={busy} onClick={() => setChoosing(true)} data-testid="room-host-choose">
            {t('session.room.chooseParts')}
          </button>
        </div>
      )}
    </div>
  );
}

/** A member: the host shared what is not here; download it? Then it loads by itself. */
function MemberAsk() {
  const ask = useMemberRoom((s) => s.ask);
  const progress = useMemberRoom((s) => s.progress);
  const error = useMemberRoom((s) => s.error);
  const needs = useRoom((s) => s.doc.needs);
  const status = useMemberRoom((s) => s.status);
  const notSharing = useRoom((s) => s.doc.notSharing);
  const stopped = useMemberRoom((s) => s.stopped);
  const [seen, setSeen] = useState('');
  // While the line is down there is nowhere to download from.
  const away = useSessionStore((s) => s.state !== 'joined');
  const missing = needs.filter((n) => status[n.id] === 'missing' && !notSharing?.includes(n.id));
  const withheld = needs.filter((n) => status[n.id] === 'missing' && notSharing?.includes(n.id));
  if (progress) {
    const bytes = progress.total !== undefined && progress.bytes !== undefined ? (progress as DataProgress & { name: string }) : null;
    return (
      <div className="session-room-card" role="status" data-testid="room-member-progress">
        {bytes
          ? t('session.room.downloadingData', { name: progress.name, done: progress.done, all: progress.all, got: sizeText(bytes.bytes), size: sizeText(bytes.total) })
          : t('session.room.downloading', { name: progress.name, done: progress.done, all: progress.all })}
        {bytes && <Bar p={bytes} />}
        {progress.retrying && (
          <p className="session-hint" data-testid="room-member-retrying">
            {t('session.room.retrying')}
          </p>
        )}
      </div>
    );
  }
  if (ask.length) {
    const total = ask.reduce((a, o) => a + o.size, 0);
    return (
      <div className="session-room-card" role="alertdialog" aria-label={t('session.room.memberTitle')} data-testid="room-member-ask">
        <strong>{t('session.room.memberTitle')}</strong>
        <ul className="session-room-list">
          {ask.map((o) => (
            <li key={o.manifest}>
              {needLabel({ kind: o.kind === 'level' || o.kind === 'course' ? 'level' : o.kind, name: o.kind === 'cars' ? (needs.find((n) => n.id === o.need)?.name ?? o.name) : o.name, game: o.game, files: o.files, units: o.units })} · {sizeText(o.size)}
              {o.confidential ? ` · ${t('session.share.confidential')}` : ''}
            </li>
          ))}
        </ul>
        {/* Said Yes to and it did not come: why it is asked again. */}
        {error && <p className="bad">{t('session.room.failed', { name: error })}</p>}
        <p className="session-hint">{t('session.room.memberQuestion', { size: sizeText(total) })}</p>
        <div className="session-actions">
          <button type="button" className="primary" disabled={away} onClick={() => void acceptMemberAsk()} data-testid="room-member-yes">
            {t('session.room.yes')}
          </button>
          <button type="button" onClick={declineMemberAsk} data-testid="room-member-no">
            {t('session.room.no')}
          </button>
        </div>
      </div>
    );
  }
  if (error) {
    return (
      <div className="session-room-card bad" role="alert">
        {t('session.room.failed', { name: error })}
        <button type="button" className="ghost small" onClick={() => useMemberRoom.setState({ error: null })}>
          {t('shell.close')}
        </button>
      </div>
    );
  }
  // The host said no to its game assets: said once, plainly; what is missing is drawn with stand-ins.
  // (Stopped after sharing them: the line over the view says it, `ShareState.tsx`.)
  const no = withheld.map((n) => n.id).join();
  if (withheld.length && no !== seen && !stopped) {
    return (
      <div className="session-room-card info" role="status" data-testid="room-member-not-sharing">
        {t(withheld.some((n) => n.kind === 'data' || n.kind === 'laps') ? 'session.room.notSharingData' : 'session.room.notSharing', { list: withheld.map(needLabel).join(', ') })}
        <button type="button" className="ghost small" onClick={() => setSeen(no)}>
          {t('shell.close')}
        </button>
      </div>
    );
  }
  if (missing.length) {
    return (
      <div className="session-room-card info" role="status" data-testid="room-member-missing">
        {t('session.room.missing', { list: missing.map(needLabel).join(', ') })}
      </div>
    );
  }
  return null;
}

type Conn = Pick<SessionState, 'state' | 'role' | 'panel' | 'tries' | 'waiting'>;

/** Who is said to knock: for those who may let in, while the panel (which lists them) is closed. */
export const knocking = (s: Conn) => (s.panel || rankOf(s.role) < rankOf('admin') ? undefined : s.waiting[0]);

/** Tries at getting back in before the view says so (a short drop is over by then). */
const SAY_AFTER = 3;

/** Whether the view says that the line is gone (the panel says it where that is open). */
export const lineGone = (s: Conn) => s.state === 'reconnecting' && s.tries >= SAY_AFTER && !s.panel;

/** Someone knocks while the panel is closed: said over the view, or they would wait and nobody would see it. One at a time. */
function KnockCard() {
  const waiting = useSessionStore((s) => s.waiting);
  const w = useSessionStore(knocking);
  if (!w) return null;
  return (
    <div className="session-room-card" role="alertdialog" aria-label={t('session.waiting.title', { n: waiting.length })} data-testid="room-knock">
      <strong>{t('session.knock', { name: w.name })}</strong>
      <div className="session-actions">
        <button type="button" className="primary" onClick={() => session.admin('admit', w.id, { role: 'viewer' })}>
          {t('session.waiting.admit')}
        </button>
        <button type="button" onClick={() => session.admin('deny', w.id)}>
          {t('session.waiting.deny')}
        </button>
        {waiting.length > 1 && (
          <button type="button" className="ghost" onClick={() => useSessionStore.getState().setPanel(true)}>
            {t('session.waiting.title', { n: waiting.length })}
          </button>
        )}
      </div>
    </div>
  );
}

/** Why the session this viewer was in is over, until it is read: also after the app's window went back to its own session. */
const useOver = create<{ why: string | null; was: boolean }>(() => ({ why: null, was: false }));
useSessionStore.subscribe((s, p) => {
  if (s.state === p.state) return;
  const was = p.state === 'joined' || p.state === 'reconnecting';
  // The app's window is back in its own session a second later: why it did not get into the friend's is said here.
  if (s.state === 'closed' && s.error && (was || (appInvoke() && !inAppSession()))) useOver.setState({ why: s.error, was });
  else if (s.state === 'joined' && s.role !== 'host') useOver.setState({ why: null });
});

/** The connection, said over the view where the panel is closed: getting back in, or that the session is over. */
function ConnectionNote() {
  const state = useSessionStore((s) => s.state);
  const role = useSessionStore((s) => s.role);
  const tries = useSessionStore((s) => s.tries);
  const gone = useSessionStore(lineGone);
  const { why, was } = useOver();
  if (gone)
    return (
      <div className="session-room-card info" role="status" data-testid="conn-lost">
        <strong>{connLabel(state, tries)}</strong>
        <p>{reconnectHint(state, role, tries)}</p>
        {role !== 'host' && (
          <div className="session-actions">
            <button type="button" onClick={() => leaveSession()}>
              {t('session.leave.short')}
            </button>
          </div>
        )}
      </div>
    );
  if (!why) return null;
  return (
    <div className="session-room-card info" role="alert" data-testid="conn-over">
      <strong>{t(`session.error.${why}`)}</strong>
      {(was || JOIN_TODO.has(why)) && <p>{t(was && why !== 'hostGone' ? 'session.over.yours' : `session.todo.${why}`)}</p>}
      <div className="session-actions">
        <button type="button" className="primary" onClick={() => useOver.setState({ why: null })}>
          {t('shell.confirm.ok')}
        </button>
      </div>
    </div>
  );
}

export function RoomPrompts() {
  useLang();
  const over = useOver((s) => s.why !== null);
  const role = useSessionStore((s) => s.role);
  const state = useSessionStore((s) => s.state);
  return (
    <>
      <RoomDriver />
      {/* While the line is down the cards stay: a download says it waits for the connection and goes on after. */}
      {(state === 'joined' || state === 'reconnecting' || over) && (
        <div className="session-room">
          <ConnectionNote />
          <KnockCard />
          <HoldNote />
          {role === 'host' ? (
            <>
              <HostPublishing />
              <HostAsk />
              <OutAsk />
              <ShareAgreementHost />
            </>
          ) : (
            <>
              <MemberAsk />
              <OutAsk />
              <ShareStoppedToast />
            </>
          )}
        </div>
      )}
    </>
  );
}

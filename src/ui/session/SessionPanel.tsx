/**
 * The session panel: joining (name, password, the server), and once in,
 * the members with their roles, the waiting room, view sync, follow,
 * "look here", marks, invites, bans, the host's settings, the host's data, and saving
 * and opening the session. Every button a role cannot use is left out; the
 * server checks again anyway.
 */

import { useHoldText } from './RoomPrompts';
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { int, t, useLang, dateTime, timeOnly } from '../../i18n';
import { httpUrl, session } from '../../session/client';
import { loadHostData, publishData } from '../../session/assets';
import { appInvoke } from '../../appHost';
import { appVersion } from '../../crash/capture';
import { useRoom, versionGap } from '../../session/room';
import { loadedData, handData, useLoadedRefs } from '../../session/dataRefs';
import { useLevelRequest } from '../../session/levelRequest';
import { useMarks, eraseAll, eraseMine, type MarkTool } from '../../session/marks';
import { downloadSession, readAutosave, readSessionBlob, SESSION_EXT } from '../../session/sessionFile';
import { useReopen } from '../../data/fileHandles';
import { reopenNow } from '../../session/workspaceKeep';
import { applyPending, closeOpenReport, findMissingData, restoreSession, useSessionOpen } from '../../session/sessionOpen';
import type { Engine } from '../../render/engine';
import { useStore } from '../../state/store';
import { usePlanStore } from '../../state/planStore';
import { rankOf, ROLES, useSessionStore, type SessionMember, type SessionRole } from '../../session/store';
import { useEngine } from '../EngineContext';
import { VideoSection, VideoUdpHint } from './VideoSection';
import { Icon } from '../shell/Icon';
import { confirmDialog, toast } from '../shell/kit';
import { showInHost } from '../shell/placement';
import { openSection } from '../shell/sections';
import { showLoadGroup } from '../panels/OpenData';
import { serverHint, defaultServer, isAddress, JOIN_TODO, readPasted, urlIntent } from './sessionUrl';
import { GoPublic, ShareAssets, SharedByHost } from './PublicSection';
import { MemberStandIns } from './SharePacks';
import { dataOut } from './shareFlow';
import { directFirewall, fingerprintText, goPublic, lanFingerprint, linkFingerprint, recheckPublic, refreshPublic, stopPublic, usePublic, type PublicStatus } from '../../session/public';
import { inAppSession, leaveOursFor, noteNetworkAsked, setAutostart, startHosting, useAppHosting } from '../../session/appHosting';
import { endSession, leaveSession } from '../../session/endSession';
import { connLabel, reconnectHint } from '../../session/connText';
import { CloseX } from '../shell/wayBack';
import { KeptSessionBlock } from './KeptSession';
import { useKeptSession } from '../../session/keptSession';

const roleLabel = (r: SessionRole) => t(`session.role.${r}`);

function RoleBadge({ role }: { role: SessionRole }) {
  return <span className={`session-role ${role}`}>{roleLabel(role)}</span>;
}

/** The state of the connection, in a word and a colour. */
export function ConnBadge() {
  useLang();
  const state = useSessionStore((s) => s.state);
  const pending = useSessionStore((s) => s.pending);
  const tries = useSessionStore((s) => s.tries);
  const role = useSessionStore((s) => s.role);
  return (
    <span className={`session-conn ${state}`} role="status" aria-live="polite" title={reconnectHint(state, role) ?? undefined} data-testid="session-conn">
      <span className="dot" aria-hidden="true" />
      {connLabel(state, tries)}
      {state === 'joined' && pending > 0 ? ` · ${t('session.pending', { n: pending })}` : ''}
    </span>
  );
}

/**
 * In the panel's head, always in sight while in a session: a member's Leave, the host's End the session (with the
 * question naming who is disconnected). Nothing outside a session.
 */
function LeaveOrEnd() {
  const state = useSessionStore((s) => s.state);
  const role = useSessionStore((s) => s.role);
  if (state !== 'joined' && state !== 'reconnecting' && state !== 'waiting' && state !== 'connecting') return null;
  if (role === 'host' && state !== 'waiting' && state !== 'connecting')
    return (
      <button type="button" className="danger small session-head-act" onClick={() => void endSession()} title={t('session.end.title')} data-testid="session-end">
        {t('session.end.short')}
      </button>
    );
  return (
    <button type="button" className="small session-head-act" onClick={() => leaveSession()} title={t('session.leave')} data-testid="session-leave">
      {t('session.leave.short')}
    </button>
  );
}

/** The session server's certificate as the app's bridge took it (`session_bridge`), for the person to compare. */
const useBridge = create<{ fingerprint: string | null; pinned: boolean }>(() => ({ fingerprint: null, pinned: false }));

/**
 * Joined through the app's bridge: checked against the invite link's fingerprint (said, nothing to
 * do), or the certificate's fingerprint to compare with the host's when the link named none.
 */
function BridgeFingerprint() {
  const fp = useBridge((s) => s.fingerprint);
  const pinned = useBridge((s) => s.pinned);
  if (!fp) return null;
  return (
    <p className="session-hint" data-testid="bridge-fingerprint" data-pinned={pinned ? '1' : '0'}>
      {pinned ? t('session.bridge.pinned') : t('session.bridge.fingerprint', { fp })}
    </p>
  );
}

/**
 * Joins the session at `text` (a link, an invite message, an address; blank: this page's own server). The desktop app
 * reaches another machine's session through its bridge (`session_bridge`), and leaves its own empty one for it.
 */
async function joinThere(text: string, name: string, password: string, invite: string): Promise<void> {
  const p = readPasted(text);
  let url = p.url || undefined;
  // The host's certificate as the internet invite link names it: the app lets only that one through.
  const fp = p.fp || urlIntent().fp;
  const invoke = appInvoke();
  let remote: { url: string; fp: string | null } | undefined;
  if (invoke && url && new URL(httpUrl(url)).origin !== location.origin) {
    try {
      const r = JSON.parse(String(await invoke('session_bridge', { url, fingerprint: fp || null }))) as { url: string; fingerprint: string | null; pinned?: boolean };
      useBridge.setState({ fingerprint: r.fingerprint, pinned: !!r.pinned });
      // Kept with the place: a restarted app makes the bridge again to the same certificate.
      remote = { url, fp: fp || r.fingerprint || null };
      url = r.url;
    } catch (e) {
      toast(t('session.bridge.failed', { why: String(e) }), 'bad', 8000);
      return;
    }
    leaveOursFor();
  } else useBridge.setState({ fingerprint: null, pinned: false });
  session.join({ url, name, password, invite: p.invite || invite, ...(remote ? { remote } : {}) });
}

/**
 * In the app, whose window is in its own session from the start: a friend's invite link is pasted right here, with
 * nothing to end or leave first. Only while nobody else is in this person's session.
 */
function FriendLink() {
  const alone = useSessionStore((s) => s.members.filter((m) => m.connected).length <= 1);
  const role = useSessionStore((s) => s.role);
  const [text, setText] = useState('');
  const [name, setName] = useState(keptName);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  if (!appInvoke() || role !== 'host' || !alone || !inAppSession()) return null;
  const go = async () => {
    setBusy(true);
    keepOwnName(name);
    await joinThere(text, name.trim(), password, '').finally(() => setBusy(false));
  };
  const { url, invite: link } = readPasted(text);
  // An address without a link goes in by the session's password.
  const address = !link && isAddress(url);
  return (
    <form
      className="session-sec session-join"
      aria-label={t('session.friend.title')}
      data-testid="friend-link"
      onSubmit={(e) => {
        e.preventDefault();
        void go();
      }}
    >
      <h3>{t('session.friend.title')}</h3>
      <label className="session-field">
        <span>{t('session.friend.paste')}</span>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="https://…#invite=…" spellCheck={false} autoComplete="off" />
      </label>
      {link || address ? (
        <>
          <label className="session-field">
            <span>{t('session.join.name')}</span>
            <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} autoComplete="nickname" />
          </label>
          {address && (
            <label className="session-field">
              <span>{t('session.join.password')}</span>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
            </label>
          )}
          <button type="submit" className="primary" disabled={busy || !name.trim()} data-testid="friend-join">
            {t('session.join.button')}
          </button>
        </>
      ) : (
        text.trim() !== '' && <p className="session-hint" role="alert">{t('session.friend.notLink')}</p>
      )}
    </form>
  );
}

function keptName(): string {
  try {
    return localStorage.getItem('heat3d.session.name') ?? '';
  } catch {
    return '';
  }
}

function keepOwnName(name: string): void {
  try {
    localStorage.setItem('heat3d.session.name', name);
  } catch {
    /* not kept */
  }
}

function JoinForm() {
  const [name, setName] = useState(keptName);
  const [password, setPassword] = useState('');
  const [server, setServer] = useState(defaultServer());
  const error = useSessionStore((s) => s.error);
  // A link that does not let in (any more) is given up: the password and another link are the ways in then.
  const [dead, setDead] = useState(false);
  useEffect(() => {
    if (error === 'inviteGone') setDead(true);
  }, [error]);
  const invite = dead ? '' : urlIntent().invite;
  // The app opens no links: the invite link pasted into the field below, its token and its certificate with it.
  const pastedInvite = readPasted(server).invite;
  const retryMs = useSessionStore((s) => s.retryMs);
  const state = useSessionStore((s) => s.state);
  const keepName = () => keepOwnName(name);
  const join = () => {
    keepName();
    return joinThere(server, name, password, invite);
  };
  const canHost = useLocalHost(server);
  const host = async () => {
    keepName();
    try {
      const res = await fetch(`${httpUrl(server || undefined)}/api/host-claim`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (!res.ok) throw new Error(String(res.status));
      const { token } = (await res.json()) as { token?: string };
      if (!token) throw new Error('token');
      session.join({ url: server || undefined, name: name.trim() || 'Host', hostToken: token });
    } catch {
      toast(t('session.host.claimFailed'), 'bad', 5000);
    }
  };
  return (
    <form
      className="session-join"
      onSubmit={(e) => {
        e.preventDefault();
        void join();
      }}
    >
      {/* Opened with an invite link: the link says where, only the name is left to type. */}
      {!invite && (
        <label className="session-field">
          <span>{t('session.join.serverOrLink')}</span>
          <input value={server} onChange={(e) => setServer(e.target.value)} placeholder="https://192.168.1.20:7878" spellCheck={false} autoComplete="off" />
        </label>
      )}
      <label className="session-field">
        <span>{t('session.join.name')}</span>
        <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} autoComplete="nickname" autoFocus={!!invite} />
      </label>
      {invite || pastedInvite ? (
        <p className="session-hint" data-testid="join-invited">{t('session.join.invited')}</p>
      ) : (
        <label className="session-field">
          <span>{t('session.join.password')}</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
        </label>
      )}
      {error && (
        <div className="session-error" role="alert">
          {t(`session.error.${error}`)}
          {retryMs > 0 && error === 'lockedOut' ? ` ${t('session.retryIn', { min: Math.ceil(retryMs / 60000) })}` : ''}
          {JOIN_TODO.has(error) && <div className="session-todo">{t(`session.todo.${error}`)}</div>}
        </div>
      )}
      <button type="submit" className="primary" disabled={state === 'connecting' || !name.trim()}>
        {t('session.join.button')}
      </button>
      {canHost && !invite && (
        <div className="session-host-here">
          <p className="session-hint">{t('session.host.hereHint')}</p>
          <button type="button" disabled={state === 'connecting'} onClick={() => void host()} data-testid="session-host-here">
            {t('session.host.here')}
          </button>
        </div>
      )}
      <CertificateCheck />
      {!invite && <p className="session-hint">{serverHint()}</p>}
    </form>
  );
}

/**
 * A link to a Direct session with the host's own certificate names that certificate's
 * fingerprint. The guest's browser warned once (Advanced, Continue): said to be normal here,
 * with the fingerprint to compare for whoever wants to (only a match means it is the host's).
 */
function CertificateCheck() {
  const fp = fingerprintText(urlIntent().fp);
  if (!fp || location.protocol !== 'https:') return null;
  return (
    <div className="session-note" role="note" data-testid="session-fingerprint">
      <strong>{t('session.join.fp.title')}</strong>
      <p className="session-hint">{t('session.join.fp.body')}</p>
      <details className="session-more">
        <summary>{t('session.join.fp.check')}</summary>
        <p className="session-hint">{t('session.join.fp.compare')}</p>
        <code className="session-fp">{fp}</code>
        <p className="session-hint">{t('session.join.fp.how')}</p>
      </details>
    </div>
  );
}

/**
 * The desktop app hosts a session by itself (session/appHosting.ts): here, out of it,
 * its state in words, Start hosting (or join it again), and whether it starts with the app.
 */
function HostFromApp() {
  const [busy, setBusy] = useState(false);
  const st = useAppHosting((s) => s.status);
  const joinError = useAppHosting((s) => s.joinError);
  const state = useSessionStore((s) => s.state);
  const invoke = appInvoke();
  if (!invoke) return null;
  const start = async () => {
    setBusy(true);
    try {
      await startHosting();
      toast(t('session.host.appStarted'), 'good', 6000);
    } catch (e) {
      toast(t('session.host.appFailed', { why: String(e) }), 'bad', 8000);
    } finally {
      setBusy(false);
    }
  };
  const phase = st?.phase ?? 'off';
  // The window on its way into its own session (over this PC's loopback, never the server field below).
  const joining = phase === 'on' && state === 'connecting' && inAppSession();
  return (
    <div className="session-host-here" data-testid="app-hosting" data-phase={phase}>
      {(phase === 'starting' || joining) && <p className="session-hint">{t(joining ? 'session.app.joining' : 'session.app.starting')}</p>}
      {phase === 'failed' && st?.error && (
        <div className="session-error" role="alert">
          {t('session.host.appFailed', { why: st.error })}
        </div>
      )}
      {phase === 'on' && joinError && !joining && (
        <div className="session-error" role="alert" data-testid="app-join-error">
          {t('session.app.joinFailed', { why: t(`session.error.${joinError}`) })}
        </div>
      )}
      {phase !== 'starting' && !joining && (
        <button type="button" className="primary" disabled={busy} onClick={() => void start()} data-testid="app-host-start">
          {phase === 'on' ? (joinError ? t('session.app.retry') : t('session.app.rejoin')) : t('session.app.start')}
        </button>
      )}
      <p className="session-hint">{t('session.host.appHint')}</p>
      {st?.note && <p className="session-hint">{st.note}</p>}
      <AutostartSetting />
    </div>
  );
}

/** "Host a session when the app starts" (the app keeps it, on by default). */
function AutostartSetting() {
  const st = useAppHosting((s) => s.status);
  if (!appInvoke() || !st) return null;
  return (
    <label className="session-check">
      <input type="checkbox" checked={st.autostart} onChange={(e) => void setAutostart(e.target.checked)} data-testid="app-host-autostart" />
      {t('session.app.autostart')}
    </label>
  );
}

/**
 * Whether this page is on the machine the session server runs on (its page,
 * or a dev server beside it, on loopback): the host may then take the host's
 * place without the host address ("Host this session").
 */
function useLocalHost(server: string): boolean {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    let stop = false;
    const loop = (h: string) => h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
    let target: URL;
    try {
      target = new URL(httpUrl(server || undefined));
    } catch {
      setOk(false);
      return;
    }
    if (!loop(location.hostname) || !loop(target.hostname)) {
      setOk(false);
      return;
    }
    fetch(`${target.origin}/session.json`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { app?: string } | null) => !stop && setOk(j?.app === '3dheat'))
      .catch(() => !stop && setOk(false));
    return () => {
      stop = true;
    };
  }, [server]);
  return ok;
}

const DURATIONS: { ms: number; key: string }[] = [
  { ms: 5 * 60_000, key: 'session.duration.5m' },
  { ms: 60 * 60_000, key: 'session.duration.1h' },
  { ms: 24 * 60 * 60_000, key: 'session.duration.1d' },
  { ms: 0, key: 'session.duration.forever' },
];

/** The side a member plays under fog of war, and whether they see the whole mission. */
function SeatTags({ m }: { m: SessionMember }) {
  const sideName = usePlanStore((s) => s.plan.teams.find((x) => x.id === m.side)?.name ?? m.side);
  return (
    <>
      {m.side && <span className="session-flag">{t('session.seat.side', { side: sideName })}</span>}
      {m.maker && (
        <span className="session-flag" title={t('session.seat.makerTitle')}>
          {t('session.seat.maker')}
        </span>
      )}
    </>
  );
}

function MemberRow({ m }: { m: SessionMember }) {
  const me = useSessionStore((s) => s.me);
  const myRole = useSessionStore((s) => s.role);
  const followPeer = useSessionStore((s) => s.followPeer);
  const peek = useSessionStore((s) => s.peek);
  const [open, setOpen] = useState(false);
  const canModerate = rankOf(myRole) >= rankOf('admin') && rankOf(myRole) > rankOf(m.role) && m.id !== me;
  const grantable = ROLES.filter((r) => r !== 'host' && (myRole === 'host' ? true : rankOf(r) < rankOf('admin')));
  const self = m.id === me;
  return (
    <li className={`session-member${m.connected ? '' : ' away'}`}>
      <div className="session-member-row">
        <span className="session-name" title={m.name}>
          {m.name}
          {self ? ` (${t('session.you')})` : ''}
        </span>
        <RoleBadge role={m.role} />
        <SeatTags m={m} />
        {m.muted && <span className="session-flag">{t('session.muted')}</span>}
        {!m.connected && <span className="session-flag">{t('session.away')}</span>}
        {!self && m.connected && (
          <>
            <button
              type="button"
              className={`ghost small icon-btn${peek === m.id ? ' on' : ''}`}
              title={peek === m.id ? t('session.peek.back') : t('session.peek.see', { name: m.name })}
              aria-label={peek === m.id ? t('session.peek.back') : t('session.peek.see', { name: m.name })}
              aria-pressed={peek === m.id}
              onClick={() => (peek === m.id ? session.endPeek() : session.peek(m.id))}
            >
              <Icon name="eye" size={14} />
            </button>
            <button type="button" className="ghost small icon-btn" title={t('session.sync.askOne', { name: m.name })} aria-label={t('session.sync.askOne', { name: m.name })} onClick={() => session.askSync([m.id])}>
              <Icon name="sync" size={14} />
            </button>
            <button
              type="button"
              className={`ghost small${followPeer === m.id && peek === null ? ' on' : ''}`}
              title={t('session.followThem')}
              aria-pressed={followPeer === m.id && peek === null}
              onClick={() => session.followMember(followPeer === m.id && peek === null ? null : m.id)}
            >
              {followPeer === m.id && peek === null ? t('session.stopFollow') : t('session.follow')}
            </button>
          </>
        )}
        {canModerate && (
          <button type="button" className="ghost small" aria-expanded={open} onClick={() => setOpen(!open)} aria-label={t('session.moderate', { name: m.name })}>
            <Icon name="more" size={14} />
          </button>
        )}
      </div>
      {open && canModerate && (
        <div className="session-mod">
          <label className="session-inline">
            <span>{t('session.roleLabel')}</span>
            <select value={m.role} onChange={(e) => session.admin('setRole', m.id, { role: e.target.value as SessionRole })}>
              {grantable.map((r) => (
                <option key={r} value={r}>
                  {roleLabel(r)}
                </option>
              ))}
            </select>
          </label>
          <div className="session-actions">
            {m.muted ? (
              <button type="button" onClick={() => session.admin('unmute', m.id)}>
                {t('session.unmute')}
              </button>
            ) : (
              <select
                aria-label={t('session.mute')}
                value=""
                onChange={(e) => e.target.value !== '' && session.admin('mute', m.id, { durationMs: Number(e.target.value) })}
              >
                <option value="">{t('session.mute')}</option>
                {DURATIONS.map((d) => (
                  <option key={d.key} value={d.ms}>
                    {t(d.key)}
                  </option>
                ))}
              </select>
            )}
            <button type="button" onClick={() => session.admin('kick', m.id)}>
              {t('session.kick')}
            </button>
            <select
              aria-label={t('session.ban')}
              value=""
              onChange={async (e) => {
                const ms = e.target.value;
                if (ms === '') return;
                if (await confirmDialog(t('session.banConfirm', { name: m.name }), t('session.ban'))) session.admin('ban', m.id, { durationMs: Number(ms) });
              }}
            >
              <option value="">{t('session.ban')}</option>
              {DURATIONS.map((d) => (
                <option key={d.key} value={d.ms}>
                  {t(d.key)}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
    </li>
  );
}

function WaitingRoom() {
  const waiting = useSessionStore((s) => s.waiting);
  const myRole = useSessionStore((s) => s.role);
  const [role, setRole] = useState<SessionRole>('viewer');
  if (!waiting.length) return null;
  const grantable = ROLES.filter((r) => r !== 'host' && (myRole === 'host' ? true : rankOf(r) < rankOf('admin')));
  return (
    <section className="session-sec" aria-label={t('session.waiting.title')}>
      <h3>{t('session.waiting.title', { n: waiting.length })}</h3>
      <label className="session-inline">
        <span>{t('session.waiting.as')}</span>
        <select value={role} onChange={(e) => setRole(e.target.value as SessionRole)}>
          {grantable.map((r) => (
            <option key={r} value={r}>
              {roleLabel(r)}
            </option>
          ))}
        </select>
      </label>
      <ul className="session-list">
        {waiting.map((w) => (
          <li key={w.id} className="session-member-row">
            <span className="session-name">{w.name}</span>
            <button type="button" className="primary small" onClick={() => session.admin('admit', w.id, { role })}>
              {t('session.waiting.admit')}
            </button>
            <button type="button" className="small" onClick={() => session.admin('deny', w.id)}>
              {t('session.waiting.deny')}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The parts of the view a member may keep to itself, in the order the panel lists them (`SLICE_WORDS` words). */
const SYNC_PARTS = ['play', 'tab', 'mode', 'heat', 'figures', 'lines', 'timeline', 'filters', 'layers', 'replay', 'follow', 'match', 'compare', 'slice', 'cut', 'race', 'vehicle', 'globe', 'board', 'insight', 'caster'];

/** View sync: everything in sync with everyone by default, parts kept to oneself, go back, ask others. */
function SyncSection() {
  const sync = useSessionStore((s) => s.sync);
  const back = useSessionStore((s) => s.syncBack);
  const role = useSessionStore((s) => s.role);
  const members = useSessionStore((s) => s.members);
  const host = members.find((m) => m.role === 'host' && m.connected);
  return (
    <section className="session-sec session-sync-sec">
      <h3>{t('session.sync.title')}</h3>
      <label className="session-check session-sync-main">
        <input type="checkbox" checked={sync.on} onChange={(e) => session.setSync({ on: e.target.checked })} />
        {t('session.sync.keep')}
      </label>
      <p className="session-hint">{t(sync.on ? 'session.sync.onHint' : 'session.sync.offHint')}</p>
      {role === 'viewer' && <p className="session-hint" data-testid="sync-viewer-hint">{t('session.sync.viewerHint')}</p>}
      {role !== 'host' && sync.on && (
        <label className="session-check">
          <input type="checkbox" checked={sync.camera} onChange={(e) => session.setSync({ camera: e.target.checked })} />
          {t('session.sync.camera')}
        </label>
      )}
      {sync.on && (
        <details className="session-sync-parts" open={sync.own.length > 0}>
          <summary>{t('session.sync.parts')}</summary>
          {SYNC_PARTS.map((w) => (
            <label key={w} className="session-check">
              <input
                type="checkbox"
                data-part={w}
                checked={!sync.own.includes(w)}
                onChange={(e) => session.setSync({ own: e.target.checked ? sync.own.filter((x) => x !== w) : [...sync.own, w] })}
              />
              {t(`session.sync.what.${w}`)}
            </label>
          ))}
          {sync.own.length > 0 && (
            <label className="session-check">
              <input type="checkbox" checked={sync.ask} onChange={(e) => session.setSync({ ask: e.target.checked })} />
              {t('session.sync.askOwn')}
            </label>
          )}
        </details>
      )}
      <div className="session-actions">
        <button type="button" className="small" disabled={!back} onClick={() => session.syncBack()}>
          {t('session.sync.back')}
        </button>
        <button type="button" className="small" onClick={() => session.askSync()}>
          {t('session.sync.askAll')}
        </button>
        {host && role !== 'host' && (
          <button type="button" className="small" onClick={() => session.askSync([host.id])}>
            {t('session.sync.askHostBtn')}
          </button>
        )}
      </div>
    </section>
  );
}

/** "Look where I look" and "follow me": requests each member takes or declines; and letting everyone go again. */
function LookHere() {
  const [note, setNote] = useState('');
  const role = useSessionStore((s) => s.role);
  const follow = useSessionStore((s) => s.follow);
  const me = useSessionStore((s) => s.me);
  const admin = rankOf(role) >= rankOf('admin');
  return (
    <section className="session-sec">
      <h3>{t('session.look.title')}</h3>
      <input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder={t('session.look.note')} aria-label={t('session.look.note')} />
      <div className="session-actions">
        <button type="button" className="primary" onClick={() => session.lookHere({ note })}>
          {t('session.look.send')}
        </button>
        <button type="button" onClick={() => (admin ? session.setFollow('follow', me ?? 0) : session.lookHere({ note, follow: true }))}>
          {t('session.look.followMe')}
        </button>
        <button type="button" onClick={() => session.releaseFollowers()}>
          {t('session.look.release')}
        </button>
      </div>
      {admin && follow.mode !== 'off' && follow.leader === me && <p className="session-hint">{t('session.look.askedAll')}</p>}
      <p className="session-hint">{t('session.look.limit')}</p>
    </section>
  );
}

export function MarkTools() {
  const tool = useMarks((s) => s.tool);
  const visible = useMarks((s) => s.visible);
  const role = useSessionStore((s) => s.role);
  const state = useSessionStore((s) => s.state);
  const canDraw = state !== 'joined' || rankOf(role) >= rankOf('draw');
  const canEraseAll = state !== 'joined' || rankOf(role) >= rankOf('elevated');
  const set = (x: MarkTool) => useMarks.getState().setTool(tool === x ? 'off' : x);
  return (
    <section className="session-sec">
      <h3>{t('session.marks.title')}</h3>
      {canDraw ? (
        <div className="seg">
          {(['pin', 'draw', 'erase'] as MarkTool[]).map((x) => (
            <button key={x} type="button" className={tool === x ? 'on' : ''} aria-pressed={tool === x} onClick={() => set(x)}>
              {t(`session.marks.${x}`)}
            </button>
          ))}
        </div>
      ) : (
        <p className="session-hint">{t('session.marks.viewerOnly')}</p>
      )}
      <div className="session-actions">
        <label className="session-check">
          <input type="checkbox" checked={visible} onChange={(e) => useMarks.getState().setVisible(e.target.checked)} />
          {t('session.marks.show')}
        </label>
        {canDraw && (
          <button type="button" className="small" onClick={eraseMine}>
            {t('session.marks.eraseMine')}
          </button>
        )}
        {canEraseAll && (
          <button
            type="button"
            className="small"
            onClick={async () => (await confirmDialog(t('session.marks.eraseAllConfirm'), t('session.marks.eraseAll'))) && eraseAll()}
          >
            {t('session.marks.eraseAll')}
          </button>
        )}
      </div>
      {tool !== 'off' && <p className="session-hint">{t(`session.marks.${tool}Hint`)}</p>}
    </section>
  );
}

/** The host's password for people without a link (at least 12 characters), and the waiting room. */
function PasswordSetting() {
  const role = useSessionStore((s) => s.role);
  const info = useSessionStore((s) => s.info);
  const [pw, setPw] = useState('');
  if (role !== 'host' || !info) return null;
  return (
    <div className="session-step-block">
      <div className="session-step">
        <span className="session-step-n" aria-hidden="true">1</span>
        {t('session.invite.stepPassword')}
      </div>
      <p className="session-hint">{info.passwordSet ? t('session.invite.passwordIsSet') : t('session.host.noPassword')}</p>
      <form
        className="session-link"
        onSubmit={(e) => {
          e.preventDefault();
          if (pw.length < 12) {
            toast(t('session.host.passwordShort'), 'bad');
            return;
          }
          session.settings({ password: pw });
          void openToNetwork();
          setPw('');
          toast(t('session.host.passwordSet'), 'good');
        }}
      >
        <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder={t('session.host.password')} aria-label={t('session.host.password')} autoComplete="new-password" data-testid="invite-password" />
        <button type="submit" className="small">
          {t('session.host.setPassword')}
        </button>
      </form>
      <label className="session-check">
        <input type="checkbox" checked={info.waitingRoom} disabled={!info.passwordSet} onChange={(e) => session.settings({ waitingRoom: e.target.checked })} />
        {t('session.host.waitingRoom')}
      </label>
    </div>
  );
}

/** "Invite people": the password, a time-limited invite link to copy, the network's join address and going public, in one place. */
function InvitePeople() {
  const role = useSessionStore((s) => s.role);
  const [open, setOpen] = useState(true);
  const st = useAppHosting((s) => s.status);
  const kept = useKeptSession((s) => !!s.kept);
  if (rankOf(role) < rankOf('admin')) return null;
  // The session from before is still there: gone on with or ended first, then people are invited.
  if (kept)
    return (
      <section className="session-sec session-invite-sec" data-testid="invite-people">
        <KeptSessionBlock />
      </section>
    );
  // The app's own session: said plainly that this person hosts it, the invite right below.
  const hosting = role === 'host' && st?.phase === 'on' && inAppSession();
  return (
    <section className="session-sec session-invite-sec" data-testid="invite-people">
      {hosting && (
        <p className="session-hosting" data-testid="app-hosting-now" data-running={st.running ? 'yes' : 'no'}>
          <strong>{t('session.app.hosting')}</strong> {st.running ? t('session.app.hostingRunning', { port: st.port ?? '' }) : ''}
        </p>
      )}
      <button type="button" className={`session-invite-toggle${open ? ' on' : ''}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        {t('session.invite.people')}
      </button>
      {open && (
        <>
          <ReachNote />
          <PasswordSetting />
          <Invites />
          <InternetInvite />
          <ServerCard />
          <details className="session-more">
            <summary>{t('session.invite.fromInternet')}</summary>
            <GoPublic />
          </details>
        </>
      )}
    </section>
  );
}

/**
 * The server's card (`/__heat3d/server`, the host's token): its join addresses on this network, and who can
 * reach it ("local": this PC only, until the host invites people; "network"); null before it is read or without one.
 */
interface Card {
  /** The join addresses that answer now: none while the server listens on this PC only. */
  joins: string[];
  /** The network's join addresses, once the host opens the session to it. */
  lanJoins: string[];
  fingerprint?: string;
  network: 'local' | 'network';
  firewall?: string;
}

/**
 * The server's card from its answer. A server listening on this PC only (the app's session before the host invites
 * people) lists no join address: the network's would not answer yet (an older server listed them, so they are held
 * back here too).
 */
export function cardOf(j: { joins?: unknown; lanJoins?: unknown; fingerprint?: unknown; network?: unknown; firewall?: unknown } | null): Card | null {
  if (!j || !Array.isArray(j.joins)) return null;
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const network = j.network === 'local' ? 'local' : 'network';
  const lanJoins = Array.isArray(j.lanJoins) ? strings(j.lanJoins) : strings(j.joins);
  return {
    joins: network === 'local' ? [] : strings(j.joins),
    lanJoins,
    ...(typeof j.fingerprint === 'string' ? { fingerprint: j.fingerprint } : {}),
    network,
    ...(typeof j.firewall === 'string' ? { firewall: j.firewall } : {}),
  };
}

/** The card once the session is open to the network: its addresses answer now. */
export function openedCard(card: Card): Card {
  return { ...card, network: 'network', joins: card.lanJoins.length ? card.lanJoins : card.joins };
}
const useServerCard = create<{ card: Card | null; token: string }>(() => ({ card: null, token: '' }));

function serverBase(): string {
  return session.serverUrl() ? new URL(session.serverUrl()!, location.href).origin : location.origin;
}

/**
 * Lets people on the network reach the session (a server that listens on this PC only until the host
 * invites people: the app's own). Windows may ask once then; the card explains it beforehand.
 */
export async function openToNetwork(): Promise<void> {
  const card = useServerCard.getState().card;
  if (!card || card.network !== 'local') return;
  try {
    const res = await fetch(`${serverBase()}/__heat3d/server/network`, { method: 'POST', headers: { Authorization: `Bearer ${session.hostToken()}` } });
    const j = (await res.json().catch(() => ({}))) as { network?: string; error?: string | null };
    if (j.network === 'network') {
      useServerCard.setState({ card: openedCard(card) });
      void noteNetworkAsked();
    } else toast(t('session.app.networkFailed', { why: j.error ?? String(res.status) }), 'bad', 10000);
  } catch (e) {
    toast(t('session.app.networkFailed', { why: String(e) }), 'bad', 10000);
  }
}

function useServerCardRead(): Card | null {
  const role = useSessionStore((s) => s.role);
  const card = useServerCard((s) => s.card);
  // Going on with the session from before opened it: read again.
  const answered = useKeptSession((s) => s.answered);
  useEffect(() => {
    const token = `${session.hostToken()} ${answered}`;
    if (role !== 'host' || useServerCard.getState().token === token) return;
    useServerCard.setState({ token });
    fetch(`${serverBase()}/__heat3d/server`, { headers: { Authorization: `Bearer ${session.hostToken()}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: Parameters<typeof cardOf>[0]) => useServerCard.setState({ card: cardOf(j) }))
      .catch(() => undefined);
  }, [role, answered]);
  return role === 'host' ? card : null;
}

function useServerJoins(): string[] {
  return useServerCardRead()?.joins ?? [];
}

/** Who can reach the session, in words: this PC only, or the network with a way in only. */
function ReachNote() {
  const card = useServerCardRead();
  const asked = useAppHosting((s) => s.status?.networkAsked ?? false);
  if (!card) return null;
  const local = card.network === 'local';
  return (
    <div className="session-note" role="note" data-testid="session-reach" data-network={card.network}>
      <p className="session-hint">{local ? t('session.app.onlyThisPc') : t('session.app.onNetwork')}</p>
      {card.firewall === 'windows' && <p className="session-hint">{local && !asked ? t('session.app.firewall') : t('session.app.firewallAfter')}</p>}
      {local && (
        <button type="button" className="small" onClick={() => void openToNetwork()} data-testid="open-network">
          {t('session.app.openNetwork')}
        </button>
      )}
    </div>
  );
}

/** The server's card (the host's): who can reach it, the join addresses on this network to copy, and stopping the server. */
function ServerCard() {
  const role = useSessionStore((s) => s.role);
  const card = useServerCardRead();
  const note = useAppHosting((s) => s.status?.note ?? null);
  const running = useAppHosting((s) => !!s.status?.running);
  if (role !== 'host' || !card) return null;
  // The app's own server (Stop hosting); the 3dheat.exe it joined is stopped as any server is.
  const app = inAppSession() && !running;
  // Ending the session, with the question naming who is disconnected (`session/endSession.ts`).
  const stopServer = () => void endSession();
  return (
    <div className="session-step-block" data-testid="server-card">
      <div className="session-step">
        <span className="session-step-n" aria-hidden="true">3</span>
        {t('session.server.lan')}
      </div>
      {app && note && <p className="session-hint">{note}</p>}
      {card.joins.length === 0 && <p className="session-hint">{t('session.server.noLan')}</p>}
      {card.fingerprint && (
        <p className="session-hint" data-testid="server-fingerprint">
          {t('session.server.fingerprint', { fp: card.fingerprint })}
        </p>
      )}
      {card.joins.map((j) => (
        <div key={j} className="session-link">
          <input readOnly value={j} aria-label={t('session.public.link')} onFocus={(e) => e.target.select()} />
          <button type="button" className="small" onClick={() => void navigator.clipboard?.writeText(j).then(() => toast(t('session.invite.copied'), 'good'))}>
            {t('session.invite.copy')}
          </button>
        </div>
      ))}
      <button type="button" className="danger small" onClick={stopServer} data-testid="server-stop">
        {t('session.end.button')}
      </button>
      {app && <AutostartSetting />}
    </div>
  );
}

function Invites() {
  const role = useSessionStore((s) => s.role);
  const invites = useSessionStore((s) => s.invites);
  const last = useSessionStore((s) => s.lastInvite);
  const joins = useServerJoins();
  const serverFp = useServerCard((s) => s.card?.fingerprint);
  const [give, setGive] = useState<SessionRole>('draw');
  const [uses, setUses] = useState(1);
  const [hours, setHours] = useState(24);
  const [label, setLabel] = useState('');
  // While the session is public, invite links point at its public address.
  const pub = usePublic((s) => (s.status?.phase === 'on' ? s.status.url : null));
  const bases = useLinkBases();
  useEffect(() => {
    if (last?.token && pub && !linkBases.getState()[last.token]) noteLinkBase(last.token, pub);
  }, [last?.token, pub]);
  if (rankOf(role) < rankOf('admin')) return null;
  const grantable = ROLES.filter((r) => r !== 'host' && (role === 'host' ? true : rankOf(r) < rankOf('admin')));
  // A host page on this PC's loopback (the page the server opened), or the app's window (its own page, which
  // nobody else can open), gives others the network address, which they can reach.
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) || !!appInvoke();
  const lan = local && joins[0] ? joins[0].replace(/#join$/, '') : '';
  // The network's link always; while the session is open to the internet, the internet's beside it.
  const lanBase = lan || (pub ? '' : `${location.origin}${location.pathname}`);
  const lanFp = lan ? lanFingerprint(lan, serverFp) : '';
  const link = last?.token && lanBase ? `${lanBase}#invite=${last.token}${lanFp}` : '';
  const netLink = last?.token && pub ? `${pub.replace(/\/+$/, '')}/#invite=${last.token}${linkFingerprint()}` : '';
  // Whom a browser warns about the server's own certificate: the friend is told beforehand, with the link.
  const warned = netLink ? (linkFingerprint() ? netLink : '') : lanFp ? link : '';
  // The internet address the link was made with: home addresses change, and a link sent before then misses.
  const madeWith = last?.token ? bases[last.token] : undefined;
  const moved = !!(netLink && madeWith && pub && madeWith !== pub);
  return (
    <div className="session-step-block">
      <div className="session-step">
        <span className="session-step-n" aria-hidden="true">2</span>
        {t('session.invite.stepLink')}
      </div>
      <div className="session-grid">
        <label className="session-field">
          <span>{t('session.invite.for')}</span>
          <input value={label} maxLength={200} onChange={(e) => setLabel(e.target.value)} />
        </label>
        <label className="session-field">
          <span>{t('session.roleLabel')}</span>
          <select value={give} onChange={(e) => setGive(e.target.value as SessionRole)}>
            {grantable.map((r) => (
              <option key={r} value={r}>
                {roleLabel(r)}
              </option>
            ))}
          </select>
        </label>
        <label className="session-field">
          <span>{t('session.invite.uses')}</span>
          <input type="number" min={1} max={1000} value={uses} onChange={(e) => setUses(Math.max(1, Math.min(1000, Number(e.target.value) || 1)))} />
        </label>
        <label className="session-field">
          <span>{t('session.invite.hours')}</span>
          <input type="number" min={1} max={168} value={hours} onChange={(e) => setHours(Math.max(1, Math.min(168, Number(e.target.value) || 24)))} />
        </label>
      </div>
      <button type="button" className="primary" onClick={() => void openToNetwork().then(() => session.invite(give, uses, hours * 3600_000, label))} data-testid="invite-make">
        {t('session.invite.make')}
      </button>
      {moved && (
        <div className="session-warn" role="alert" data-testid="net-address-changed">
          {t('session.net.changed', { old: hostOf(madeWith) })}{' '}
          <button
            type="button"
            className="primary small"
            onClick={() => {
              // Seen: the new link is the one in the box from now on (copied too, where the browser lets it).
              noteLinkBase(last!.token, pub!);
              void navigator.clipboard?.writeText(netLink).then(() => toast(t('session.invite.copied'), 'good'));
            }}
            data-testid="net-copy-new"
          >
            {t('session.net.copyNew')}
          </button>
        </div>
      )}
      {netLink && <CopyLink testId="invite-link-internet" label={t('session.net.linkInternet')} link={netLink} />}
      {link && <CopyLink testId="invite-link" label={netLink ? t('session.net.linkLan') : null} link={link} />}
      {warned && (
        <div className="session-row">
          <p className="session-hint" data-testid="net-browser-step">{t('session.net.browserStep')}</p>
          <button type="button" className="small" onClick={() => void navigator.clipboard?.writeText(t('session.net.inviteText', { link: warned })).then(() => toast(t('session.invite.copied'), 'good'))} data-testid="net-copy-text">
            {t('session.net.inviteCopy')}
          </button>
        </div>
      )}
      {link && last && last.expires > 0 && <p className="session-hint">{t('session.invite.until', { time: dateTime(last.expires) })}</p>}
      {invites.length > 0 && (
        <ul className="session-list">
          {invites.map((i) => (
            <li key={i.id} className="session-member-row">
              <span className="session-name">{i.label || t('session.invite.unnamed')}</span>
              <RoleBadge role={i.role} />
              <span className="session-flag">{t('session.invite.left', { n: i.uses })}</span>
              <button type="button" className="ghost small" onClick={() => session.admin('revokeInvite', 0, { ref: i.id })}>
                {t('session.invite.revoke')}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** One value to copy (a forward by hand: port, address). */
function CopyValue({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <div className="session-fwd-row" data-testid={testId}>
      <span>{label}</span>
      <input readOnly value={value} aria-label={label} onFocus={(e) => e.target.select()} />
      <button type="button" className="small" onClick={() => void navigator.clipboard?.writeText(value).then(() => toast(t('session.invite.copied'), 'good'))}>
        {t('session.invite.copy')}
      </button>
    </div>
  );
}

/**
 * The router does not forward by itself (UPnP off or refused): the forward to make once by hand,
 * each value to copy, the router's settings page, and Check again (green once guests get through;
 * the server remembers a working forward, so this does not come back at every start).
 */
function ManualForward({ d, lan, busy }: { d: NonNullable<PublicStatus['direct']>; lan: string; busy: boolean }) {
  const cut = lan.lastIndexOf(':');
  const ip = cut > 0 ? lan.slice(0, cut) : lan;
  const internal = cut > 0 ? lan.slice(cut + 1) : '';
  return (
    <div className="session-fwd" data-testid="net-forward-card">
      <strong>{t('session.net.fwd.title')}</strong>
      <CopyValue label={t('session.net.fwd.protocol')} value="TCP" testId="fwd-protocol" />
      <CopyValue label={t('session.net.fwd.external')} value={String(d.port)} testId="fwd-external" />
      <CopyValue label={t('session.net.fwd.lanIp')} value={ip} testId="fwd-lan" />
      {internal && <CopyValue label={t('session.net.fwd.internal')} value={internal} testId="fwd-internal" />}
      <p className="session-hint">{t('session.net.fwd.tcpOnly')}</p>
      {d.gateway && (
        <p className="session-hint">
          {t('session.net.fwd.router')}{' '}
          <a href={`http://${d.gateway}`} target="_blank" rel="noopener noreferrer" data-testid="fwd-router">
            http://{d.gateway}
          </a>
        </p>
      )}
      <p className="session-hint">{t('session.net.fwd.upnp')}</p>
      {d.routerError && (
        <details className="session-more">
          <summary>{t('session.net.fwd.why')}</summary>
          <p className="session-hint">{d.routerError}</p>
        </details>
      )}
      <button type="button" className="primary small" disabled={busy} onClick={() => void recheckPublic()} data-testid="fwd-check">
        {t('session.net.fwd.check')}
      </button>
    </div>
  );
}

/** One invite link to copy, with what it is for when there are two. */
function CopyLink({ link, label, testId }: { link: string; label: string | null; testId: string }) {
  return (
    <>
      {label && <p className="session-hint">{label}</p>}
      <div className="session-link" data-testid={testId}>
        <input readOnly value={link} aria-label={label ?? t('session.invite.link')} onFocus={(e) => e.target.select()} />
        <button type="button" className="small" onClick={() => void navigator.clipboard?.writeText(link).then(() => toast(t('session.invite.copied'), 'good'))}>
          {t('session.invite.copy')}
        </button>
      </div>
    </>
  );
}

const NET_NAME = 'heat3d.session.netName';
const NET_PORT = 'heat3d.session.netPort';
const NET_ADDRESS = 'heat3d.session.netAddress';
const LINK_BASES = 'heat3d.session.netLinkBases';

/** The internet address each invite link was made with (by its token; the last 20 kept on this PC). */
const linkBases = create<Record<string, string>>(() => {
  try {
    return JSON.parse(localStorage.getItem(LINK_BASES) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
});
const useLinkBases = () => linkBases();

function noteLinkBase(token: string, base: string): void {
  const next = Object.fromEntries([...Object.entries(linkBases.getState()).filter(([k]) => k !== token), [token, base]].slice(-20));
  linkBases.setState(next, true);
  try {
    localStorage.setItem(LINK_BASES, JSON.stringify(next));
  } catch {
    /* this window only */
  }
}

function hostOf(url: string | undefined): string {
  try {
    return url ? new URL(url).hostname.replace(/^\[|\]$/g, '') : '';
  } catch {
    return '';
  }
}

function kept(key: string): string {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

function keep(key: string, v: string): void {
  try {
    localStorage.setItem(key, v);
  } catch {
    /* not kept */
  }
}

/**
 * People outside the network, with nothing but the router: opening asks the router to forward the
 * port (UPnP / NAT-PMP / PCP, renewed while hosting, removed on stop or exit) and for the public
 * address; the server's own certificate (its fingerprint in the link: the app checks it, a browser
 * warns once) needs nothing else. When the router does not say the address, the host types it;
 * a DynDNS name (DuckDNS: its token, once) is the optional upgrade to a certificate browsers trust.
 * The way in is tested, and the invite link above gets an internet link beside the network's.
 */
function InternetInvite() {
  const role = useSessionStore((s) => s.role);
  const status = usePublic((s) => s.status);
  const busy = usePublic((s) => s.busy);
  const missing = usePublic((s) => s.missing);
  const app = useAppHosting((s) => s.status);
  const [name, setName] = useState(() => kept(NET_NAME));
  const [port, setPort] = useState(() => Number(kept(NET_PORT)) || 7878);
  const [address, setAddress] = useState(() => kept(NET_ADDRESS));
  const [token, setToken] = useState('');
  // Asked once (the router did not say the address): the field stays up top from then on.
  const [ask, setAsk] = useState(() => !!kept(NET_ADDRESS));
  // This panel made the last try: a failed start reports no mode, so its failure is shown here by this.
  const [tried, setTried] = useState(false);
  const on = status?.phase === 'on' && status.mode === 'direct';
  const failed = status?.phase === 'failed' && (status.mode === 'direct' || (tried && !status.mode));
  const routerSilent = !on && failed && !!status?.needsAddress;
  useEffect(() => {
    if (routerSilent) setAsk(true);
  }, [routerSilent]);
  useEffect(() => {
    if (role === 'host') void refreshPublic();
  }, [role]);
  // While open: the router's address is followed by the server; asked here now and then to show a change.
  useEffect(() => {
    if (role !== 'host' || !on) return;
    const timer = setInterval(() => void refreshPublic(), 20_000);
    return () => clearInterval(timer);
  }, [role, on]);
  if (role !== 'host' || missing || !status?.modes.direct) return null;
  const direct = status.modes.direct;
  const d = on ? status.direct : null;
  const clean = name.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/:].*$/, '');
  const typed = address.trim().replace(/^\[|\]$/g, '');
  const duck = clean.endsWith('.duckdns.org');
  const needsAddress = routerSilent;
  // The app's own session moved off 7878 (another program has it): a forward made by hand to 7878 misses it.
  const moved = inAppSession() && !app?.running && !!app?.port && app.port !== 7878 ? app.port : null;
  const open = async () => {
    keep(NET_NAME, clean);
    keep(NET_PORT, String(port));
    keep(NET_ADDRESS, typed);
    setName(clean);
    setTried(true);
    // A failure stays in the panel (below), with what to do.
    await goPublic('direct', {
      consent: true,
      publicPort: port,
      ...(clean ? { name: clean } : {}),
      ...(typed ? { address: typed } : {}),
      ...(token.trim() ? { duckdnsToken: token.trim() } : {}),
    }).catch((e) => {
      toast(t('session.net.failed', { why: String(e) }), 'bad', 10000);
      return null;
    });
    setToken('');
  };
  const checks = on ? status.checks : [];
  return (
    <div className="session-step-block" data-testid="internet-invite" data-phase={status.mode === 'direct' ? status.phase : failed ? 'failed' : 'off'}>
      <div className="session-step">{t('session.net.title')}</div>
      <p className="session-hint">{t('session.net.hint')}</p>
      {ask && !on && (
        <label className="session-field">
          <span>{t('session.net.address')}</span>
          <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="203.0.113.25" spellCheck={false} autoComplete="off" disabled={busy} data-testid="net-address" />
        </label>
      )}
      {needsAddress && <p className="session-hint" data-testid="net-needs-address">{t('session.net.addressHint')}</p>}
      {moved && <div className="session-warn" data-testid="net-port-moved">{t('session.net.portMoved', { port: moved })}</div>}
      {status.mode === 'direct' && status.phase === 'starting' && <p className="session-hint">{t('session.net.starting')}</p>}
      {failed && status.error && !needsAddress && (
        <div className="session-error" role="alert">
          {t('session.net.failed', { why: status.error })}
        </div>
      )}
      {d && (
        <ul className="session-note" role="note" data-testid="net-state">
          {d.address && <li data-testid="net-reach">{t('session.net.reach', { address: d.name ?? d.address, port: d.port })}</li>}
          {d.how ? (
            <li data-testid="net-mapped">{t('session.net.mapped', { port: d.port, how: d.how })}</li>
          ) : d.manualOk ? (
            <li className="session-fwd ok" data-testid="net-manual-ok">
              {t('session.net.manualOk', { port: d.port })}
            </li>
          ) : (
            <li data-testid="net-manual">
              <ManualForward d={d} lan={d.lan ?? (direct.lan ? `${direct.lan}:${direct.port}` : '')} busy={busy} />
            </li>
          )}
          {d.cert.trusted ? (
            <li>{t('session.net.certOk', { name: d.cert.subject ?? '' })}</li>
          ) : d.cert.error && d.name ? (
            <li className="session-warn">{t('session.net.certFailed', { why: d.cert.error })}</li>
          ) : (
            <li data-testid="net-cert-self">{t('session.net.certSelf')}</li>
          )}
          {checks
            .filter((c) => c.what !== 'router')
            .map((c) => (
              <li key={c.what} className={c.ok ? '' : 'session-warn'} data-testid={`net-check-${c.what}`}>
                {c.ok ? t('session.net.checkOk', { name: d.name ?? d.address ?? '' }) : t('session.net.checkFailed', { why: c.detail })}
              </li>
            ))}
          {d.firewall.platform === 'windows' &&
            (d.firewall.added ? (
              <li>{t('session.public.direct.firewall.added')}</li>
            ) : (
              <li>
                <button type="button" className="small" disabled={busy} onClick={() => void directFirewall({ add: true })} data-testid="net-firewall">
                  {t('session.public.direct.firewall.add')}
                </button>{' '}
                {t('session.public.direct.firewall.addHint')}
              </li>
            ))}
        </ul>
      )}
      <div className="session-row">
        {on ? (
          <>
            <button type="button" className="small" disabled={busy} onClick={() => void recheckPublic()} data-testid="net-test">
              {t('session.net.test')}
            </button>
            <button type="button" className="danger small" disabled={busy} onClick={() => void stopPublic()} data-testid="net-stop">
              {t('session.net.stop')}
            </button>
          </>
        ) : (
          <button type="button" className="primary" disabled={busy} onClick={() => void open()} data-testid="net-open">
            {t('session.net.open')}
          </button>
        )}
      </div>
      {!on && (
        <details className="session-more" data-testid="net-more">
          <summary>{t('session.net.more')}</summary>
          <div className="session-grid">
            <label className="session-field">
              <span>{t('session.net.port')}</span>
              <input type="number" min={1} max={65535} value={port} onChange={(e) => setPort(Math.max(1, Math.min(65535, Number(e.target.value) || 7878)))} disabled={busy} data-testid="net-port" />
            </label>
            {!ask && (
              <label className="session-field">
                <span>{t('session.net.addressOwn')}</span>
                <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="203.0.113.25" spellCheck={false} autoComplete="off" disabled={busy} data-testid="net-address-own" />
              </label>
            )}
          </div>
          <p className="session-hint">{t('session.net.trusted')}</p>
          <label className="session-field">
            <span>{t('session.net.name')}</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="yourname.duckdns.org" spellCheck={false} autoComplete="off" disabled={busy} data-testid="net-name" />
          </label>
          {duck && !direct.duckdnsToken && (
            <label className="session-field">
              <span>{t('session.net.token')}</span>
              <input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" spellCheck={false} data-testid="net-token" />
            </label>
          )}
        </details>
      )}
    </div>
  );
}

function Bans() {
  const role = useSessionStore((s) => s.role);
  const bans = useSessionStore((s) => s.bans);
  if (rankOf(role) < rankOf('admin') || !bans.length) return null;
  return (
    <section className="session-sec">
      <h3>{t('session.bans.title')}</h3>
      <ul className="session-list">
        {bans.map((b) => (
          <li key={b.id} className="session-member-row">
            <span className="session-name">{b.name}</span>
            <span className="session-flag">{b.until ? t('session.bans.until', { time: timeOnly(b.until) }) : t('session.duration.forever')}</span>
            <button type="button" className="ghost small" onClick={() => session.admin('unban', 0, { ref: b.id })}>
              {t('session.bans.unban')}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function HostSettings() {
  const role = useSessionStore((s) => s.role);
  const info = useSessionStore((s) => s.info);
  const [rights, setRights] = useState(false);
  const [busy, setBusy] = useState(false);
  const dataLoaded = useLoadedRefs((s) => (s.version, loadedData().picked.length > 0));
  if (role !== 'host' || !info) return null;
  const publish = async () => {
    const { files } = loadedData();
    if (!files.length) {
      toast(t('session.data.none'), 'bad');
      return;
    }
    setBusy(true);
    try {
      if (await publishData()) toast(t('session.data.published'), 'good');
    } catch {
      toast(t('session.data.publishFailed'), 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="session-sec">
      <h3>{t('session.data.title')}</h3>
      <label className="session-check">
        <input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} />
        {t('session.data.rights')}
      </label>
      <button type="button" disabled={!rights || busy} onClick={() => void publish()}>
        {busy ? t('session.data.publishing') : t('session.data.publish')}
      </button>
      {dataLoaded && <p className="session-hint" data-testid="data-out">{dataOut()}</p>}
      <p className="session-hint">{t('session.data.hint')}</p>
    </section>
  );
}

/** For a member: the host's data, to fetch when it is not loaded here. */
function HostData() {
  const info = useSessionStore((s) => s.info);
  const role = useSessionStore((s) => s.role);
  const [busy, setBusy] = useState(false);
  const d = info?.dataset;
  if (!d || role === 'host') return null;
  const fetchIt = async () => {
    setBusy(true);
    try {
      // Every file of the host's data, each checked by its hash, loaded as the host's pick (`session/dataShare.ts`).
      await loadHostData(d);
      toast(t('session.data.fetched'), 'good');
    } catch {
      toast(t('session.data.fetchFailed'), 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="session-sec">
      <h3>{t('session.data.hostTitle')}</h3>
      <p className="session-hint">
        {d.name} · {int(Math.round(d.size / 1024))} KiB
      </p>
      {d.published ? (
        <button type="button" disabled={busy} onClick={() => void fetchIt()}>
          {busy ? t('session.data.fetching') : t('session.data.fetch')}
        </button>
      ) : (
        <p className="session-hint">{t('session.data.notPublished')}</p>
      )}
    </section>
  );
}

/** Picks a `.3dheat-session` and opens it (`restoreSession`), saying what went wrong. */
export function chooseSessionFile(engine: Engine | null): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = `${SESSION_EXT},application/json,.json`;
  input.style.display = 'none';
  document.body.appendChild(input);
  input.onchange = () => {
    const f = input.files?.[0];
    input.remove();
    if (f) void openChosen(engine, f);
  };
  input.oncancel = () => input.remove();
  input.click();
}

/** Opens a session file somebody chose or dropped, saying what went wrong. */
export async function openChosen(engine: Engine | null, f: File): Promise<void> {
  try {
    const { file, packed } = await readSessionBlob(f);
    await restoreSession(engine, file, packed);
    toast(t('session.file.opened'), 'good');
    // The report is in the data panel too: where the missing data is loaded.
    if (!useSessionStore.getState().panel) showLoadGroup();
  } catch (e) {
    const k = e instanceof Error ? e.message : '';
    toast(t(['notSession', 'newer', 'notHost', 'loadFailed'].includes(k) ? `session.file.err.${k}` : 'session.file.err.notSession'), 'bad');
  }
}

/** Saving and opening a session file: alone or as the host. Its own thing: no server needed. */
export function SessionFiles() {
  const engine = useEngine();
  const state = useSessionStore((s) => s.state);
  const role = useSessionStore((s) => s.role);
  const [pack, setPack] = useState(false);
  const mayOpen = state !== 'joined' || role === 'host';
  const auto = state !== 'joined' ? readAutosave() : null;
  return (
    <section className="session-sec session-file-sec" aria-label={t('session.file.title')}>
      <h3>{t('session.file.title')}</h3>
      <p className="session-hint">{t('session.file.hint')}</p>
      <div className="session-actions">
        <button type="button" onClick={() => void downloadSession(engine, pack)}>
          {t('session.file.save')}
        </button>
        {mayOpen && (
          <button type="button" onClick={() => chooseSessionFile(engine)}>
            {t('session.file.open')}
          </button>
        )}
      </div>
      <label className="session-check">
        <input type="checkbox" checked={pack} onChange={(e) => setPack(e.target.checked)} />
        {t('session.file.pack')}
      </label>
      {auto && mayOpen && (
        <button type="button" className="small" onClick={() => void restoreSession(engine, auto, [])}>
          {t('session.file.restoreAuto', { time: dateTime(auto.savedAt) })}
        </button>
      )}
      <SessionOpenReport />
    </section>
  );
}

/** Shows the level panel, open, in the side panel. */
function toLevelPanel(): void {
  const id = 'heat.levelPanel.title';
  if (!showInHost(id)) showLoadGroup();
  openSection(id);
  window.setTimeout(() => document.querySelector(`[data-section="${id}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 80);
}

/** What an opened session file named and is not here yet, kept up to date, with the ways to get it. */
export function SessionOpenReport() {
  useLang();
  const role = useSessionStore((s) => s.role);
  const r = useSessionOpen((s) => s.report);
  const missing = useSessionOpen((s) => s.missing);
  const pendingView = useSessionOpen((s) => s.pendingView);
  const viewMissing = useSessionOpen((s) => s.viewMissing);
  const finding = useSessionOpen((s) => s.finding);
  const kept = useSessionOpen((s) => s.keptFolder);
  const reopen = useReopen();
  const lv = useLevelRequest((s) => s.status);
  const loading = useStore((s) => s.load.active);
  if (!r) return null;
  const levelGap = !!r.level && lv !== 'loaded';
  const ok = !missing.length && !levelGap && !pendingView && !viewMissing.length && !r.unknown.length;
  const busy = finding === 'busy';
  return (
    <div className="session-report" role="status" data-testid="session-report">
      <div className="session-member-row">
        <strong>{ok ? t('session.report.ok') : t('session.report.title')}</strong>
        <button type="button" className="ghost small" onClick={closeOpenReport} aria-label={t('shell.close')}>
          <Icon name="close" size={13} />
        </button>
      </div>
      {r.views > 0 && <div>{t('session.report.views', { n: r.views })}</div>}
      {r.data.length > 0 && !missing.length && <div data-testid="session-report-data-ok">{t('session.report.dataOk', { n: r.data.length })}</div>}
      {missing.length > 0 && (
        <div data-testid="session-report-missing">
          {/* One line and one button (DESIGN.md RA-12): what is missing, by name, and "Find it…"; the other ways under More. */}
          <div>{t('session.report.needs', { n: missing.length, name: missing[0].name })}</div>
          {(reopen.offer === 'ask' || reopen.offer === 'busy') && (
            <div className="session-actions">
              <button type="button" className="primary small" disabled={busy || loading || reopen.offer === 'busy'} onClick={() => void reopenNow()} title={t('session.report.reopenTitle')} data-testid="reopen-files">
                {t('session.report.reopen', { n: reopen.count })}
              </button>
            </div>
          )}
          {reopen.offer === 'ask' && reopen.refused > 0 && <div className="session-hint">{t('session.report.reopenRefused')}</div>}
          {reopen.offer === 'unsupported' && (
            <div className="session-hint" data-testid="reopen-unsupported">
              {t('session.report.reopenUnsupported')}
            </div>
          )}
          <div className="session-actions">
            <button type="button" className={reopen.offer === 'ask' ? 'small' : 'primary small'} disabled={busy || loading} onClick={() => void findMissingData('folder')} title={t('session.report.findFolderTitle')} data-testid="session-find-it">
              {t('session.report.findIt')}
            </button>
          </div>
          <details className="session-more">
            <summary>{t('shell.more.more')}</summary>
            {missing.length > 1 && (
              <ul>
                {missing.map((m) => (
                  <li key={m.fingerprint}>
                    {m.name} ({int(Math.round(m.size / 1024))} KiB)
                  </li>
                ))}
              </ul>
            )}
            <div className="session-actions">
              <button type="button" className="small" disabled={busy || loading} onClick={() => void findMissingData('files')}>
                {t('session.report.findFiles')}
              </button>
              {kept && (
                <button type="button" className="small" disabled={busy || loading} onClick={() => void findMissingData('kept')} title={t('session.report.findKeptTitle')}>
                  {t('session.report.findKept', { folder: kept })}
                </button>
              )}
            </div>
            <div className="session-hint">{t('session.report.whereData')}</div>
          </details>
        </div>
      )}
      {busy && <div>{t('session.report.finding')}</div>}
      {finding && finding !== 'busy' && missing.length > 0 && (
        <div data-testid="session-report-found">
          {t('session.report.found', { found: finding.found, total: finding.found + finding.still, looked: finding.looked })}
        </div>
      )}
      {missing.length > 0 && loading && <div>{t('session.report.dataLoading')}</div>}
      {r.packed.length > 0 && missing.length > 0 && (
        <button type="button" className="small" onClick={() => handData(r.packed, true)}>
          {t('session.report.loadPacked', { n: r.packed.length })}
        </button>
      )}
      {r.level && lv !== 'loaded' && (
        <div data-testid="session-report-level">
          {lv === 'pending' || lv === 'loading' ? t('session.report.levelLoading', { name: r.level }) : t('session.report.level', { name: r.level })}
          {lv !== 'pending' && lv !== 'loading' && (
            <div className="session-actions">
              <button type="button" className="small" onClick={toLevelPanel}>
                {t('session.report.toLevelPanel')}
              </button>
            </div>
          )}
        </div>
      )}
      {r.level && lv === 'loaded' && <div>{t('session.report.levelLoaded', { name: r.level })}</div>}
      {pendingView && (
        <div data-testid="session-report-view">
          {t('session.report.viewWaiting')}{' '}
          <button type="button" className="link" onClick={applyPending}>
            {t('session.report.viewNow')}
          </button>
        </div>
      )}
      {viewMissing.length > 0 && <div>{t('session.report.viewMissing', { list: viewMissing.join(', ') })}</div>}
      {r.unknown.length > 0 && <div>{t('session.report.unknown', { list: r.unknown.join(', ') })}</div>}
      {role === 'host' && r.invites.length > 0 && (
        <button
          type="button"
          className="small"
          onClick={() => {
            for (const i of r.invites) session.invite(i.role, 1, 24 * 3600_000, i.label);
          }}
        >
          {t('session.report.invites', { n: r.invites.length })}
        </button>
      )}
    </div>
  );
}

/** The panel itself: a card over the view's top right, beside the side panel. */
export function SessionPanel() {
  useLang();
  const panel = useSessionStore((s) => s.panel);
  const state = useSessionStore((s) => s.state);
  const info = useSessionStore((s) => s.info);
  const members = useSessionStore((s) => s.members);
  const role = useSessionStore((s) => s.role);
  const tries = useSessionStore((s) => s.tries);
  const hostVersion = useRoom((s) => versionGap(role, s.doc));
  const publicOn = usePublic((s) => s.status?.phase === 'on');
  // Listening on this PC only (the app's session before the host invites): no proxy or tunnel reaches it yet.
  const localOnly = useServerCard((s) => s.card?.network === 'local') && !publicOn;
  const hold = useHoldText();
  if (!panel) return null;
  const inside = state === 'joined' || state === 'reconnecting';
  const close = () => useSessionStore.getState().setPanel(false);
  return (
    <div className="session-panel" role="dialog" aria-label={t('session.title')}>
      <div className="session-head">
        <h2>{info && inside ? info.name : t('session.title')}</h2>
        <ConnBadge />
        <LeaveOrEnd />
        <CloseX way="session" beside onClose={close} />
      </div>
      <div className="session-body">
        {state === 'reconnecting' && (
          <p className="session-hint" role="status" data-testid="session-reconnect-hint">
            {reconnectHint(state, role, tries)}
          </p>
        )}
        {inside && hold && <div className="session-warn">{hold}</div>}
        {inside && info?.exposed && !localOnly && <div className="session-warn">{t('session.warn.exposed')}</div>}
        {inside && info && !info.tls && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1' && <div className="session-warn">{t('session.warn.noTls')}</div>}
        {inside && hostVersion && (
          <p className="session-hint" data-testid="version-gap">
            {t('session.version.differs', { mine: appVersion(), host: hostVersion })}
          </p>
        )}
        {(state === 'off' || state === 'closed' || state === 'connecting') && urlIntent().invite && !appInvoke() ? (
          // Opened with an invite link: joining is what this page was opened for, and nothing else is asked.
          <section className="session-sec" aria-label={t('session.join.invitedTitle')} data-testid="join-by-link">
            <h3>{t('session.join.invitedTitle')}</h3>
            <JoinForm />
          </section>
        ) : state === 'off' || state === 'closed' || state === 'connecting' ? (
          <>
            {/* The file first and on its own: it needs no server. Joining one is the other half. */}
            <SessionFiles />
            <section className="session-sec session-server-sec" aria-label={t('session.server.title')}>
              <h3>{t('session.server.title')}</h3>
              <p className="session-hint">{t('session.server.hint')}</p>
              <HostFromApp />
              {appInvoke() ? (
                // In the app the window hosts its own session; joining someone else's is the other way in.
                <details className="session-more" data-testid="join-other">
                  <summary>{t('session.join.other')}</summary>
                  <JoinForm />
                </details>
              ) : (
                <JoinForm />
              )}
            </section>
            <MarkTools />
          </>
        ) : state === 'waiting' ? (
          <section className="session-sec">
            <p>{t('session.waitingForHost')}</p>
          </section>
        ) : (
          <>
            <FriendLink />
            <InvitePeople />
            <BridgeFingerprint />
            <ShareAssets />
            <section className="session-sec">
              <h3>
                {t('session.members', { n: members.filter((m) => m.connected).length })} {role && <RoleBadge role={role} />}
              </h3>
              <ul className="session-list">
                {members.map((m) => (
                  <MemberRow key={m.id} m={m} />
                ))}
              </ul>
            </section>
            <WaitingRoom />
            <SyncSection />
            <VideoSection />
            <VideoUdpHint />
            <LookHere />
            <MarkTools />
            <HostData />
            <SharedByHost />
            <MemberStandIns />
            <Bans />
            <HostSettings />
            <SessionFiles />
          </>
        )}
        {state !== 'off' && (
          <button type="button" className="session-leave" onClick={() => (role === 'host' && inside ? void endSession() : leaveSession())} data-testid="session-leave-foot">
            {role === 'host' && inside ? t('session.end.button') : t('session.leave')}
          </button>
        )}
      </div>
    </div>
  );
}

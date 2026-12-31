/**
 * The session panel's parts for the internet: the host making the session
 * public (own domain through a reverse proxy, Cloudflare Tunnel, Direct
 * through the router, or a port forward), with what becomes reachable said
 * first and a self-test before the link is shown; the host sharing catalogue items (off until switched
 * on, rights confirmed per item, confidential items blocked by the server);
 * and a member loading what the host shares, every file checked by hash.
 */

import { useEffect, useMemo, useState } from 'react';
import { t, useLang } from '../../i18n';
import { session } from '../../session/client';
import { itemBytes, loadShared, refreshShareIndex, sharedItems, useShareIndex, type CatalogEntry, type SharedItem } from '../../session/assets';
import { loadedData, useLoadedRefs } from '../../session/dataRefs';
import { checkMemberRoom, isBodies, needName, needSource, packPlans, stopAsset, useRoom } from '../../session/room';
import { gameName } from '../../data/pickIdentity';
import { useCatalogSelection } from '../../state/catalogSelection';
import { GuestShareState, HostShareState } from './ShareState';
import { PackChooser, PackPlanRow } from './SharePacks';
import { dataOut, shareEntries, sizeText, type AskedData } from './shareFlow';
import { OutHeld } from './OutAsk';
import { directFirewall, goPublic, linkFingerprint, refreshPublic, stopPublic, usePublic, type CertKind, type DirectMode, type DirectStatus, type PublicMode, type PublicStatus } from '../../session/public';
import { useSessionStore } from '../../session/store';
import { toast } from '../shell/kit';

const MODES: PublicMode[] = ['own-domain', 'cloudflare', 'direct', 'port-forward'];

/** Time left until `ms` (since 1970), as hours and minutes or days. */
function left(ms: number | null): string {
  if (!ms) return t('session.public.direct.untilStop');
  const min = Math.max(0, Math.round((ms - Date.now()) / 60_000));
  return min >= 48 * 60 ? t('session.public.direct.days', { n: Math.floor(min / 1440) }) : t('session.public.direct.hm', { h: Math.floor(min / 60), m: min % 60 });
}

/** Direct, before it is on: what it opens, said plainly; the certificate. */
function DirectChoices({ mode, cert, setCert }: { mode: DirectMode; cert: CertKind; setCert: (c: CertKind) => void }) {
  return (
    <>
      <ul className="session-note" role="note" data-testid="direct-notes">
        <li>{t('session.public.direct.what', { port: mode.port })}</li>
        <li>{t('session.public.direct.noProxy')}</li>
        <li>{t('session.public.direct.encrypted')}</li>
        <li>{t('session.public.direct.tunnelTip')}</li>
      </ul>
      <div className="session-field">
        <span>{t('session.public.direct.cert.title')}</span>
        <div className="session-choices" role="radiogroup" aria-label={t('session.public.direct.cert.title')}>
          {mode.certChoices.map((c) => (
            <label key={c} className={`session-choice${cert === c ? ' on' : ''}`}>
              <input type="radio" name="direct-cert" checked={cert === c} onChange={() => setCert(c)} />
              <span className="session-choice-text">
                <span>{t(`session.public.direct.cert.${c}`)}</span>
              </span>
            </label>
          ))}
        </div>
        {cert !== 'self-signed' && <p className="session-hint">{t('session.public.direct.certNote')}</p>}
      </div>
    </>
  );
}

/** Direct, while on: which address and port are open, how and for how long, the certificate, this machine's firewall. */
function DirectOn({ d, status }: { d: DirectStatus; status: PublicStatus }) {
  const busy = usePublic((s) => s.busy);
  const fw = d.firewall;
  return (
    <div className="session-direct" data-testid="direct-on">
      <p className="session-live-detail">
        <strong>{t('session.public.direct.open', { address: d.address ?? '', port: d.port })}</strong>
      </p>
      <ul className="session-note" role="note">
        {d.how && <li>{d.until ? t('session.public.direct.how', { how: d.how, left: left(d.until) }) : t('session.public.direct.permanent', { how: d.how })}</li>}
        {d.typed && <li>{t('session.public.direct.typed')}</li>}
        {d.v4Shared && <li>{t('session.public.direct.shared')}</li>}
        {d.v6 && d.v6 !== 'none' && d.v6Address && <li>{t(`session.public.direct.v6.${d.v6}`, { address: d.v6Address, port: status.modes.direct?.port ?? d.port })}</li>}
        {d.cert.trusted ? (
          <li>{t('session.public.direct.cert.trustedOn', { subject: d.cert.subject ?? '', left: left(d.cert.until) })}</li>
        ) : (
          <li>
            {t('session.public.direct.cert.selfOn')}
            <code className="session-fp">{d.cert.fingerprint}</code>
            <span className="session-hint">{t('session.public.direct.cert.how')}</span>
          </li>
        )}
        {d.cert.error && <li className="session-warn">{t('session.public.direct.cert.failed', { error: d.cert.error })}</li>}
        {d.renewError && <li className="session-warn">{t('session.public.direct.renewError', { error: d.renewError })}</li>}
      </ul>
      {fw.platform === 'windows' &&
        (fw.added ? (
          <p className="session-hint">{t('session.public.direct.firewall.added')}</p>
        ) : (
          <div className="session-actions">
            <button type="button" className="small" disabled={busy} onClick={() => void directFirewall({ add: true }).then((s) => s?.firewallError && toast(t('session.public.direct.firewall.failed', { error: s.firewallError }), 'bad', 6000))}>
              {t('session.public.direct.firewall.add')}
            </button>
            <p className="session-hint">{t('session.public.direct.firewall.addHint')}</p>
          </div>
        ))}
      {fw.hint && <p className="session-hint">{t('session.public.direct.firewall.linux', { cmd: fw.hint })}</p>}
    </div>
  );
}


function hostOf(url: string | null | undefined): string {
  try {
    return url ? new URL(url).host : '';
  } catch {
    return '';
  }
}

/** The host: make the session reachable from the internet, and stop it. */
export function GoPublic() {
  const role = useSessionStore((s) => s.role);
  const info = useSessionStore((s) => s.info);
  const { status, busy, missing } = usePublic();
  const [mode, setMode] = useState<PublicMode | null>(null);
  const [understood, setUnderstood] = useState(false);
  const [cert, setCert] = useState<CertKind | null>(null);
  useEffect(() => {
    if (role === 'host') void refreshPublic();
  }, [role]);
  if (role !== 'host' || !info || missing || !status) return null;
  const modes = status.modes;
  // Direct is never picked by itself: the host chooses it.
  const pick = mode ?? MODES.find((m) => m !== 'direct' && modes[m]?.available) ?? 'cloudflare';
  const direct = modes.direct;
  const certPick = cert ?? direct?.certificate ?? 'self-signed';
  const on = status.phase === 'on';
  const label = (m: PublicMode) => (m === 'own-domain' && hostOf(modes[m]?.url) ? t('session.public.mode.own-domain-at', { host: hostOf(modes[m]?.url) }) : t(`session.public.mode.${m}`));
  const start = async () => {
    // Public links keep the waiting room: only invite links (with their role) skip it.
    if (info.passwordSet && !info.waitingRoom) session.settings({ waitingRoom: true });
    try {
      const s = await goPublic(pick, pick === 'direct' ? { consent: true, cert: certPick } : undefined);
      if (s?.phase === 'on') toast(t('session.public.started'), 'good');
      else toast(t('session.public.failed'), 'bad');
    } catch {
      toast(t('session.public.failed'), 'bad');
    }
  };
  const join = status.url ? `${status.url.replace(/\/+$/, '')}/#join${linkFingerprint()}` : '';
  const failed = status.phase === 'failed' && !!status.error;
  return (
    <section className="session-sec session-public">
      <h3>{t('session.public.title')}</h3>
      {!on && (
        <>
          <p className="session-hint">{t('session.public.lead')}</p>
          <div className="session-step">
            <span className="session-step-n" aria-hidden="true">1</span>
            {t('session.public.how')}
          </div>
          <div className="session-choices" role="radiogroup" aria-label={t('session.public.how')}>
            {MODES.map((m) => (
              <label key={m} className={`session-choice${pick === m ? ' on' : ''}${modes[m]?.available ? '' : ' off'}`}>
                <input type="radio" name="public-mode" checked={pick === m} disabled={!modes[m]?.available || busy} onChange={() => setMode(m)} />
                <span className="session-choice-text">
                  <span>{label(m)}</span>
                  {!modes[m]?.available && <span className="session-flag">{t(`session.public.unavailable.${m}`)}</span>}
                </span>
              </label>
            ))}
          </div>
          <div className="session-step">
            <span className="session-step-n" aria-hidden="true">2</span>
            {t('session.public.step.read')}
          </div>
          <ul className="session-note" role="note">
            <li>{t('session.public.reachable')}</li>
            <li>{modes[pick]?.showsAddress ? t('session.public.addressShown') : t('session.public.addressHidden')}</li>
            <li>{t('session.public.waitingRoom')}</li>
          </ul>
          {pick === 'direct' && direct && <DirectChoices mode={direct} cert={certPick} setCert={setCert} />}
          <div className="session-step">
            <span className="session-step-n" aria-hidden="true">3</span>
            {t('session.public.step.start')}
          </div>
          {failed && (
            <div className="session-error" role="alert">
              <div>{t('session.public.error', { error: status.error ?? '' })}</div>
              <div className="session-todo">{t('session.public.failedTodo')}</div>
            </div>
          )}
          <label className="session-check">
            <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
            {t('session.public.understood')}
          </label>
          {(direct?.firewallLeft.length ?? 0) > 0 && (
            <div className="session-actions">
              <p className="session-hint">{t('session.public.direct.firewall.left')}</p>
              <button type="button" className="small" disabled={busy} onClick={() => void directFirewall({ removeLeft: true })}>
                {t('session.public.direct.firewall.remove')}
              </button>
            </div>
          )}
          <button type="button" className="primary" disabled={!understood || busy || !modes[pick]?.available} onClick={() => void start()}>
            {busy ? t('session.public.starting') : failed ? t('session.public.retry') : t('session.public.start')}
          </button>
        </>
      )}
      {on && (
        <>
          <div className="session-live" role="status">
            <span className="dot" aria-hidden="true" />
            {t('session.public.on', { how: label(status.mode ?? pick) })}
          </div>
          <ul className="session-checks">
            {status.checks.map((c) => (
              <li key={c.what} className={c.ok ? 'ok' : 'bad'}>
                <span className="session-glyph">{c.ok ? '✓' : '✗'}</span>
                <span>
                  {t(`session.public.check.${c.what}`)}
                  {!c.ok && c.detail ? <span className="session-flag"> - {c.detail}</span> : ''}
                </span>
              </li>
            ))}
          </ul>
          {status.mode === 'direct' && status.direct && <DirectOn d={status.direct} status={status} />}
          {status.checks.some((c) => !c.ok) && <p className="session-hint">{t('session.public.checkHint')}</p>}
          {join ? (
            <div className="session-link">
              <input readOnly value={join} aria-label={t('session.public.link')} onFocus={(e) => e.target.select()} />
              <button type="button" className="primary small" onClick={() => void navigator.clipboard?.writeText(join).then(() => toast(t('session.public.copied'), 'good'))}>
                {t('session.invite.copy')}
              </button>
            </div>
          ) : (
            <p className="session-hint">{t('session.public.noUrl', { port: modes['port-forward']?.port ?? 7878 })}</p>
          )}
          <button type="button" className="danger" disabled={busy} onClick={() => void stopPublic().then(() => toast(t('session.public.stopped'), 'good'))}>
            {t('session.public.stop')}
          </button>
        </>
      )}
    </section>
  );
}

/** The rights tick, for this tab's session: "I may share what I pick here". */
const RIGHTS_KEY = 'heat3d.session.shareRights';
function readRights(): boolean {
  try {
    return sessionStorage.getItem(RIGHTS_KEY) === '1';
  } catch {
    return false;
  }
}
export function useShareRights(): [boolean, (v: boolean) => void] {
  const [v, set] = useState(readRights);
  return [
    v,
    (x: boolean) => {
      set(x);
      try {
        sessionStorage.setItem(RIGHTS_KEY, x ? '1' : '0');
      } catch {
        /* this time only */
      }
    },
  ];
}

/**
 * The host: share with the others. The loaded level (with its textures,
 * terrain and layouts), the data, or any items of the catalogue folder ticked
 * and shared with one press; what is shared moves to its own list.
 */
export function ShareAssets() {
  useLang();
  const role = useSessionStore((s) => s.role);
  const status = usePublic((s) => s.status);
  const index = useShareIndex((s) => s.index);
  const room = useRoom((s) => s.doc);
  useLoadedRefs((s) => s.version);
  const [filter, setFilter] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [consent, setConsent] = useState(false);
  const [rights, setRights] = useShareRights();
  const [allGames, setAllGames] = useState(false);
  const sel = useCatalogSelection();
  useEffect(() => {
    if (role === 'host') void refreshShareIndex();
  }, [role]);
  // A pack shared in part stays in the list: more of its models can be added.
  const sharedPaths = useMemo(() => new Set((index?.shared ?? []).filter((s) => !s.unitIds).map((s) => s.path ?? '')), [index]);
  const open = useMemo(() => (index?.items ?? []).filter((i) => !sharedPaths.has(i.path)), [index, sharedPaths]);
  // The games of what is loaded: the level's, the data's, those whose models or cars the data is drawn with.
  const games = useMemo(() => new Set([...room.needs.map((n) => (n.kind === 'cars' ? (needSource(n.id)?.game ?? n.game) : n.game)), sel.level?.game ?? '', sel.dataGame ?? '', ...sel.modelPackGames].filter(Boolean)), [room, sel]);
  const scoped = !allGames && games.size > 0;
  const inScope = useMemo(() => (scoped ? open.filter((i) => games.has(i.game)) : open), [open, games, scoped]);
  const matching = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return inScope.filter((i) => !f || `${i.game} ${gameName(i.game) ?? ''} ${i.name} ${i.kind}`.toLowerCase().includes(f));
  }, [inScope, filter]);
  const shown = matching.slice(0, 60);
  if (role !== 'host') return null;
  // Members fetch shared files from this server: through the own domain or a port forward they see its address.
  const publicMode = status?.phase === 'on' ? status.mode : null;
  const showsAddress = publicMode === 'own-domain' || publicMode === 'port-forward' || publicMode === 'direct';
  const levelNeed = room.needs.find((n) => n.id === room.level);
  const levelItem = levelNeed ? needSource(levelNeed.id) : undefined;
  const levelShared = !!levelNeed && room.offers.some((o) => o.need === levelNeed.id);
  const plans = packPlans();
  const gameItems = levelItem
    ? room.needs.filter((n) => (n.kind === 'catalog' || isBodies(n.kind)) && !room.offers.some((o) => o.need === n.id)).map((n) => needSource(n.id)).filter((x): x is CatalogEntry => !!x)
    : [];
  const dataNeed = room.needs.find((n) => n.kind === 'data');
  const dataShared = !!dataNeed && room.offers.some((o) => o.need === dataNeed.id);
  const lapNeed = room.needs.find((n) => n.kind === 'laps');
  const lapsShared = !!lapNeed && room.offers.some((o) => o.need === lapNeed.id);
  const go = async (items: CatalogEntry[], data: AskedData | null = null, laps: { name: string; size: number } | null = null) => {
    if (showsAddress && !consent) {
      toast(t('session.share.needConsent'), 'warn');
      return;
    }
    setBusy(true);
    try {
      await shareEntries(items, { rightsGiven: rights, data, laps });
      setPicked(new Set());
    } finally {
      setBusy(false);
    }
  };
  const pickedItems = open.filter((i) => picked.has(i.path));
  const pickedBytes = pickedItems.reduce((a, i) => a + itemBytes(i), 0);
  const toggle = (path: string) => {
    const next = new Set(picked);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setPicked(next);
  };
  return (
    <section className="session-sec" data-testid="share-assets">
      <h3>{t('session.share.title')}</h3>
      <HostShareState share={(items) => go(items)} busy={busy} />
      <OutHeld />
      <p className="session-hint">{t('session.share.lead')}</p>
      <label className="session-check">
        <input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} data-testid="share-rights" />
        {t('session.share.rightsTick')}
      </label>
      {showsAddress && (
        <label className="session-check">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          {t('session.share.addressConsent')}
        </label>
      )}
      <div className="session-actions">
        {levelItem && !levelShared && gameItems.some((i) => i.units && i.kind === 'model-pack') && (
          <p className="session-hint" data-testid="share-level-models">
            {gameItems
              .filter((i) => i.units && i.kind === 'model-pack')
              .map((i) => t('session.share.levelModels', { n: i.units!.length, game: gameName(i.game) ?? i.game, size: sizeText(itemBytes(i)) }))
              .join(' ')}
          </p>
        )}
        {levelNeed && !levelItem && <p className="session-hint">{t('session.share.levelNotInFolder', { name: levelNeed.name })}</p>}
        {levelShared && <p className="session-hint">{t('session.share.levelShared', { name: levelNeed!.name })}</p>}
        {dataNeed && !dataShared && (
          <button type="button" disabled={busy} data-testid="share-data" onClick={() => void go([], { name: needName(dataNeed), size: dataNeed.size, of: loadedData() })}>
            {(dataNeed.files ?? 0) > 1
              ? t('session.share.dataMany', { name: needName(dataNeed), n: dataNeed.files, size: sizeText(dataNeed.size) })
              : t('session.share.data', { name: needName(dataNeed), size: sizeText(dataNeed.size) })}
          </button>
        )}
        {dataNeed && !dataShared && <p className="session-hint" data-testid="share-data-out">{dataOut()}</p>}
        {lapNeed && !lapsShared && (
          <button type="button" disabled={busy} data-testid="share-laps" onClick={() => void go([], null, { name: needName(lapNeed), size: lapNeed.size })}>
            {t('session.share.laps', { name: needName(lapNeed), n: lapNeed.units ?? 1, size: sizeText(lapNeed.size) })}
          </button>
        )}
      </div>
      {index && !index.available && <p className="session-hint">{t('session.share.noCatalog')}</p>}
      {plans.length > 0 && (
        <>
          <h4>{t(plans.some((p) => p.pack.kind !== 'model-pack') ? 'session.share.pack.headingAll' : 'session.share.pack.heading')}</h4>
          <p className="session-hint">{t('session.share.pack.lead')}</p>
          <ul className="session-list" data-testid="pack-plans">
            {plans.map((p) => (
              <PackPlanRow key={p.need} plan={p} source={needSource(p.need)} busy={busy} onShare={(e) => void go([e])} />
            ))}
          </ul>
        </>
      )}
      {index?.available && (
        <details className="session-more" open={picked.size > 0 || undefined}>
          <summary data-testid="share-pick-title">
            {scoped
              ? t('session.share.pickTitleGames', { n: inScope.length, games: [...games].map((g) => gameName(g) ?? g).join(', ') })
              : t('session.share.pickTitle', { n: open.length })}
          </summary>
          {games.size > 0 && (
            <label className="session-check">
              <input type="checkbox" checked={allGames} onChange={(e) => setAllGames(e.target.checked)} data-testid="share-all-games" />
              {t('session.share.allGames', { n: open.length })}
            </label>
          )}
          {inScope.some((i) => i.confidential) && <p className="session-hint">{t('session.share.confidentialHint')}</p>}
          <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t('session.share.filter')} aria-label={t('session.share.filter')} />
          <ul className="session-list" data-testid="share-can">
            {shown.map((it) => (
              <li key={it.path} className={`session-member-row${isBodies(it.kind) ? ' session-pack-row' : ''}`}>
                <label className="session-check session-pick">
                  <input type="checkbox" checked={picked.has(it.path)} onChange={() => toggle(it.path)} />
                  <span className="session-name" title={`${it.game} · ${t(`session.share.kind.${it.kind}`)}`}>
                    {it.name}
                  </span>
                </label>
                <span className="session-flag">
                  {it.game ? `${gameName(it.game) ?? it.game} · ` : ''}
                  {t(`session.share.kind.${it.kind}`)} · {sizeText(itemBytes(it))}
                  {it.extracted ? ` · ${t('session.share.extracted')}` : ''}
                  {it.confidential ? ` · ${t('session.share.confidential')}` : ''}
                </span>
                {isBodies(it.kind) && (
                  <details className="session-more session-pack-pick">
                    <summary>{t('session.share.pack.pickModels')}</summary>
                    <PackChooser
                      pack={it}
                      base={index?.shared.find((s) => s.path === it.path)?.unitIds ?? []}
                      busy={busy}
                      onShare={(e) => void go([e])}
                    />
                  </details>
                )}
              </li>
            ))}
          </ul>
          {matching.length > shown.length && <p className="session-hint">{t('session.share.moreHidden', { n: matching.length - shown.length })}</p>}
          <button type="button" className="primary" disabled={busy || !picked.size} data-testid="share-picked" onClick={() => void go(pickedItems)}>
            {busy ? t('session.share.sharing') : t('session.share.sharePicked', { n: picked.size, size: sizeText(pickedBytes) })}
          </button>
        </details>
      )}
      {(index?.shared.length ?? 0) > 0 && (
        <>
          <h4>{t('session.share.sharedTitle')}</h4>
          <ul className="session-list" data-testid="share-done">
            {index!.shared.map((s) => (
              <li key={s.id} className="session-member-row">
                <span className="session-name">{s.name}</span>
                <span className="session-flag">
                  {t(`session.share.kind.${s.kind}`)} · {s.units ? `${t('session.share.unitsOf', { n: s.units, of: s.of ?? s.units })} · ` : ''}
                  {sizeText(s.size)}
                </span>
                <button type="button" className="ghost small" onClick={() => void stopAsset(s)}>
                  {t('session.share.stop')}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** A member: what the host shares, each loaded with every file checked by hash. */
export function SharedByHost() {
  useLang();
  const role = useSessionStore((s) => s.role);
  const state = useSessionStore((s) => s.state);
  const offers = useRoom((s) => s.doc.offers);
  const [items, setItems] = useState<SharedItem[]>([]);
  const [busy, setBusy] = useState<{ id: string; done: number; all: number } | null>(null);
  useEffect(() => {
    if (role === 'host' || state !== 'joined') return;
    let stop = false;
    // A line that drops between two asks: the list stays as it was until the next.
    const ask = () => void sharedItems().then((l) => !stop && setItems(l), () => undefined);
    ask();
    const timer = setInterval(ask, 15_000);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [role, state, offers.length]);
  if (role === 'host') return null;
  if (!items.length)
    return (
      <section className="session-sec">
        <GuestShareState />
      </section>
    );
  const load = async (it: SharedItem) => {
    setBusy({ id: it.id, done: 0, all: it.files });
    try {
      const where = await loadShared(it, (done, all) => setBusy({ id: it.id, done, all }));
      // Stopped while it came: let go of again.
      void checkMemberRoom();
      toast(t(where === 'level' ? 'session.share.loadedLevel' : where === 'pack' ? 'session.share.loadedPack' : 'session.share.kept', { name: it.name }), 'good');
    } catch (e) {
      // Why it did not come: into the log a problem report carries (the words said name only the file).
      console.warn(`session: shared ${it.kind} did not load: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`);
      toast(t('session.share.loadFailed', { name: it.name }), 'bad');
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="session-sec">
      <h3>{t('session.share.byHost')}</h3>
      <GuestShareState />
      <ul className="session-list">
        {items.map((it) => (
          <li key={it.id} className="session-member-row">
            <span className="session-name">{it.name}</span>
            <span className="session-flag">
              {t(`session.share.kind.${it.kind}`)} · {it.units ? `${t('session.share.unitsOf', { n: it.units, of: it.of ?? it.units })} · ` : ''}
              {sizeText(it.size)}
              {it.confidential ? ` · ${t('session.share.confidential')}` : ''}
            </span>
            <button type="button" className="ghost small" disabled={busy !== null} onClick={() => void load(it)}>
              {busy?.id === it.id ? t('session.share.loading', { done: busy.done, all: busy.all }) : t('session.share.load')}
            </button>
          </li>
        ))}
      </ul>
      {items.some((i) => i.confidential) && <p className="session-warn">{t('session.share.confidentialMember')}</p>}
      <p className="session-hint">{t('session.share.memberHint')}</p>
    </section>
  );
}

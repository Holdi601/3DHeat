/**
 * Whether the host's map and models are shared in this session, and the way
 * to change it: one line in the session panel and, in the new layout, in the
 * window's "Figures and vehicles". The host sees what it shares with how many
 * guests, with "Share…" (which asks first, `ShareAgreement.tsx`) and "Stop
 * sharing" (one press, no question); a guest sees whose map and models are on
 * its screen. `ShareStoppedLine` says it over the guest's view when the host
 * stopped: what came from the host is gone from the screen then
 * (`session/sessionFiles.ts`).
 */

import { useEffect, useState } from 'react';
import { openGames } from '../../plugins/gamesStore';
import { t, useLang } from '../../i18n';
import { useShareIndex, type CatalogEntry } from '../../session/assets';
import { unsharedOnScreen, useMemberRoom, useRoom, withdrawAssets } from '../../session/room';
import { useSessionStore } from '../../session/store';
import { useShell } from '../shell/shellStore';
import { Icon } from '../shell/Icon';
import { toast } from '../shell/kit';
import { useGuests } from './ShareAgreement';
import { shareEntries } from './shareFlow';

/** The host's line. `share`: how the panel shares (it asks about the public address first). */
export function HostShareState({ share, busy }: { share?: (items: CatalogEntry[]) => Promise<unknown>; busy?: boolean }) {
  useLang();
  const index = useShareIndex((s) => s.index);
  const room = useRoom((s) => s.doc);
  const guests = useGuests().length;
  const [working, setWorking] = useState(false);
  const open = unsharedOnScreen(room);
  const shares = !!(index?.shared.length || index?.agreed?.length);
  const off = busy || working;
  const run = async (what: () => Promise<unknown>) => {
    setWorking(true);
    try {
      await what();
    } finally {
      setWorking(false);
    }
  };
  const stop = () =>
    run(async () => {
      try {
        await withdrawAssets();
        toast(t('session.agree.withdrawn'), 'good');
      } catch (e) {
        toast(t('session.agree.withdrawFailed', { why: e instanceof Error ? e.message : String(e) }), 'bad', 8000);
      }
    });
  return (
    <div className="share-state" data-testid="share-state" data-shared={shares}>
      <span>{shares ? (guests ? t('session.shareState.on', { count: guests }) : t('session.shareState.onNobody')) : t('session.shareState.off')}</span>
      {open.length > 0 && (
        <button type="button" disabled={off} onClick={() => void run(() => (share ?? shareEntries)(open))} data-testid="share-level">
          {shares ? t('session.shareState.rest') : t('session.shareState.share')}
        </button>
      )}
      {shares && (
        <button type="button" disabled={off} onClick={() => void stop()} data-testid="agree-withdraw">
          {t('session.share.stop')}
        </button>
      )}
    </div>
  );
}

/** The guest's: what of the host's is here, or what it sees instead. */
export function GuestShareState() {
  useLang();
  const shares = useRoom((s) => s.doc.offers.some((o) => o.kind !== 'data' && o.kind !== 'laps'));
  return (
    <div className="share-state" data-testid="share-state" data-shared={shares}>
      <span>{t(shares ? 'session.shareState.guestOn' : 'session.shareState.guestOff')}</span>
      {!shares && (
        <button type="button" onClick={openGames} data-testid="share-find-maps">
          {t('session.shareState.findMaps')}
        </button>
      )}
    </div>
  );
}

/** The line for whoever this is, while a session runs; nothing outside one. */
export function ShareState() {
  const state = useSessionStore((s) => s.state);
  const role = useSessionStore((s) => s.role);
  if (state !== 'joined' && state !== 'reconnecting') return null;
  return role === 'host' ? <HostShareState /> : <GuestShareState />;
}

const stoppedText = () => t('session.shareState.stopped', { who: useSessionStore.getState().members.find((m) => m.role === 'host')?.name || t('session.shareState.host') });

/** Over the guest's view, in the new layout (`docks`): why its map or models changed. */
export function ShareStoppedLine() {
  useLang();
  const stopped = useMemberRoom((s) => s.stopped);
  if (!stopped) return null;
  return (
    <div className="purpose-line" role="status" data-testid="share-stopped">
      <span>{stoppedText()}</span>
      <button type="button" className="ghost" aria-label={t('shell.close')} title={t('shell.close')} onClick={() => useMemberRoom.setState({ stopped: false })}>
        <Icon name="close" size={13} />
      </button>
    </div>
  );
}

/** The same in the classic layout, which has no place over the view for a line. */
export function ShareStoppedToast() {
  const stopped = useMemberRoom((s) => s.stopped);
  const docks = useShell((s) => s.layout === 'docks');
  useEffect(() => {
    if (stopped && !docks) toast(stoppedText(), 'info', 9000);
  }, [stopped, docks]);
  return null;
}

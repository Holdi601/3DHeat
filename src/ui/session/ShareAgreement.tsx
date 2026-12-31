/**
 * The host's agreement to share maps and models - levels, models, cars,
 * figures and catalogues out of its levels folder - in this session. One
 * question before anything is sent: what it changes for the guests, what
 * would go to whom and how big it is, the notice that only someone who may
 * share it should, and two buttons of the same look, neither of them put
 * forward (nor focused: Enter alone answers nothing); Esc and a click beside
 * it mean "Don't share". The server keeps the answer (for these items, this
 * session only) and serves nothing without it
 * (native/crates/session/src/server.rs, `share_agree`).
 *
 * - `ShareQuestion`: the question, also where the room asks it by itself
 *   because a guest lacks something (`RoomPrompts.tsx`).
 * - `ShareAgreementHost`: the same for the panel's buttons (`shareFlow.ts`
 *   asks with `askAgreement`).
 *
 * What is shared now, and the way back, is in `ShareState.tsx`.
 */

import { useState } from 'react';
import { gameName } from '../../data/pickIdentity';
import { t, useLang } from '../../i18n';
import { itemBytes, type CatalogEntry } from '../../session/assets';
import { usePublic } from '../../session/public';
import { useSessionStore } from '../../session/store';
import { Icon, type IconName } from '../shell/Icon';
import { Dialog } from '../shell/kit';
import { answerAgreement, useAgreementAsk } from './agreement';
import { dataOut, sizeText } from './shareFlow';

/** One thing that would go out: a map, a pack's models, the host's own recording. */
export interface ShareLine {
  id: string;
  kind: string;
  name: string;
  size: number;
  game: string;
  files?: number;
  units?: number;
  /** The levels folder's item it is, when it is one. */
  source?: CatalogEntry;
  /** Who of several guests lacks it. */
  who?: string[];
}

const ICONS: Record<string, IconName> = { level: 'plan', course: 'plan', data: 'file', laps: 'race' };

/** What a line is, in one or two words before its name. */
const WHAT: Record<string, string> = { level: 'map', course: 'map', data: 'data', laps: 'laps', cars: 'cars', catalog: 'names' };

function Line({ l }: { l: ShareLine }) {
  const game = l.game ? (gameName(l.game) ?? l.game) : '';
  const models = l.units && !['data', 'laps'].includes(l.kind) ? t('session.agree.models', { n: l.units }) : '';
  const name = l.kind === 'level' || l.kind === 'course' ? (l.source?.name ?? l.name) : l.kind === 'data' || l.kind === 'laps' ? l.name : models || game || l.name;
  return (
    <>
      <Icon name={ICONS[l.kind] ?? 'vehicle'} size={14} />
      <span>
        {t(`session.agree.line.${WHAT[l.kind] ?? 'models'}`)} <strong>{name}</strong>
        {game && game !== name ? ` · ${game}` : ''}
        {l.size ? ` · ${sizeText(l.size)}` : ''}
        {l.source?.linked ? ` · ${t('session.agree.linked')}` : ''}
        {l.source?.confidential ? ` · ${t('session.share.confidential')}` : ''}
        {l.who?.length ? ` (${l.who.join(', ')})` : ''}
      </span>
    </>
  );
}

/** Guests' browsers fetch from this machine's own address: said in the question, as in the panel. */
export function useShowsAddress(): boolean {
  const status = usePublic((s) => s.status);
  return status?.phase === 'on' && (status.mode === 'own-domain' || status.mode === 'port-forward' || status.mode === 'direct');
}

/** The question; `onAnswer` gets what may go out, or null for "Don't share". */
export function ShareQuestion({ lines, guests, busy, testIds, onAnswer }: { lines: ShareLine[]; guests: string[]; busy?: boolean; testIds: 'agree' | 'room-host'; onAnswer: (ids: string[] | null) => void }) {
  useLang();
  const address = useShowsAddress();
  const [choosing, setChoosing] = useState(false);
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const go = lines.filter((l) => !left.has(l.id));
  const no = () => !busy && onAnswer(null);
  const room = testIds === 'room-host';
  const toggle = (id: string) => {
    const next = new Set(left);
    if (!next.delete(id)) next.add(id);
    setLeft(next);
  };
  return (
    <Dialog title={t('session.agree.title')} onClose={no} className="share-question">
      {/* The dialog itself takes the focus, so that no answer is a press of Enter away. */}
      <div className="share-body" tabIndex={-1} data-autofocus data-testid={room ? 'room-host-ask' : 'agree-dialog'}>
        <p>{t('session.agree.what')}</p>
        <div className="share-box">
          <ul data-testid="agree-items">
            {lines.map((l) => (
              <li key={l.id}>
                {choosing ? (
                  <label className="session-check">
                    <input type="checkbox" checked={!left.has(l.id)} onChange={() => toggle(l.id)} data-testid={room ? `room-part-${l.kind}` : undefined} />
                    <Line l={l} />
                  </label>
                ) : (
                  <Line l={l} />
                )}
              </li>
            ))}
          </ul>
          {lines.some((l) => l.kind === 'data' && !left.has(l.id)) && <p className="share-small" data-testid="data-out">{dataOut()}</p>}
          <p className="share-guests">
            <Icon name="people" size={14} />
            <span>
              {t('session.agree.goesTo')} <strong>{guests.length ? guests.join(', ') : t('session.agree.nobodyYet')}</strong>
              {guests.length ? ` ${t('session.agree.later')}` : ''}
            </span>
          </p>
        </div>
        <p className="share-notice" role="note">
          <Icon name="lock" size={14} />
          <span>
            <strong>{t('session.agree.notice')}</strong> {t('session.agree.noticeMore')}
          </span>
        </p>
        <div className="share-answers">
          <button type="button" disabled={busy} onClick={no} data-testid={room ? 'room-host-decline' : 'agree-no'}>
            {t('session.room.dontShare')}
          </button>
          <button type="button" disabled={busy || !go.length} onClick={() => onAnswer(go.map((l) => l.id))} data-testid={room ? (choosing ? 'room-host-share-parts' : 'room-host-share') : 'agree-yes'}>
            {busy ? t('session.share.sharing') : t('session.agree.share')}
          </button>
        </div>
        <p className="share-small">
          {t('session.agree.note')}
          {address ? ` ${t('session.agree.address')}` : ''}
          {!choosing && lines.length > 1 && (
            <>
              {' '}
              <button type="button" className="link" disabled={busy} onClick={() => setChoosing(true)} data-testid={room ? 'room-host-choose' : 'agree-choose'}>
                {t('session.agree.some')}
              </button>
            </>
          )}
        </p>
      </div>
    </Dialog>
  );
}

/** Who is here to get it: everyone in the session but the host. */
export const useGuests = (): string[] => {
  const members = useSessionStore((s) => s.members);
  return members.filter((m) => m.connected && m.role !== 'host').map((m) => m.name);
};

/** The question of the panel's buttons while it is asked. */
export function ShareAgreementHost() {
  useLang();
  const ask = useAgreementAsk((s) => s.ask);
  const guests = useGuests();
  if (!ask) return null;
  return (
    <ShareQuestion
      // Each question its own: nothing chosen is carried over.
      key={ask.items.map((i) => i.path).join('|')}
      lines={ask.items.map((i) => ({ id: i.path, kind: i.kind, name: i.name, size: itemBytes(i), game: i.game, units: i.units?.length, source: i }))}
      guests={guests}
      testIds="agree"
      onAnswer={(ids) => answerAgreement(ids ?? false)}
    />
  );
}

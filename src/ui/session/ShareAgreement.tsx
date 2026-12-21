/**
 * The host's agreement to share game assets - maps, models, cars, figures and
 * catalogues out of its levels folder - in this session. One question before
 * anything is sent: what would go out, by game and with its size, the notice
 * that only someone who holds the rights may share it, and a tick; Share stays
 * off until it is ticked, and it never comes ticked. The server keeps the
 * answer (for these items, this session only) and serves nothing without it
 * (native/crates/session/src/server.rs, `share_agree`).
 *
 * - `ShareAgreementHost`: the question as a dialog, for the panel's buttons
 *   (`shareFlow.ts` asks with `askAgreement`).
 * - `AssetTick`: the notice and the tick inside the room's own question
 *   (`RoomPrompts.tsx`), so the host is asked once.
 * - `AgreementStatus`: in the panel, what was agreed to and the way back.
 */

import { useState } from 'react';
import { gameName } from '../../data/pickIdentity';
import { t, useLang } from '../../i18n';
import { itemBytes, useShareIndex, type CatalogEntry } from '../../session/assets';
import { withdrawAssets } from '../../session/room';
import { Dialog, toast } from '../shell/kit';
import { answerAgreement, itemsByGame, useAgreementAsk } from './agreement';
import { sizeText } from './shareFlow';

export interface AssetTickState {
  /** Ticked for every item now in the question (or there is none that needs it). */
  given: boolean;
  set: (on: boolean) => void;
}

/** The tick for the items at `paths`: an item that comes into the question later takes it away again. */
export function useAssetTick(paths: string[]): AssetTickState {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  return { given: paths.every((p) => ticked.has(p)), set: (on) => setTicked(new Set(on ? paths : [])) };
}

/** The notice about the rights, and the tick. */
export function AssetTick({ tick, disabled }: { tick: AssetTickState; disabled?: boolean }) {
  useLang();
  return (
    <div className="session-agree">
      <p className="session-warn">{t('session.agree.notice')}</p>
      <label className="session-check">
        <input type="checkbox" checked={tick.given} disabled={disabled} onChange={(e) => tick.set(e.target.checked)} data-testid="agree-tick" />
        {t('session.agree.tick')}
      </label>
      <p className="session-hint">{t('session.agree.note')}</p>
    </div>
  );
}

function AssetList({ items }: { items: CatalogEntry[] }) {
  return (
    <ul className="session-room-list" data-testid="agree-items">
      {itemsByGame(items, itemBytes).map((g) => (
        <li key={g.game}>
          <strong>{g.game ? (gameName(g.game) ?? g.game) : t('session.agree.anyGame')}</strong> · {sizeText(g.size)}
          <ul>
            {g.items.map((i) => (
              <li key={i.path}>
                {i.name} · {t(`session.share.kind.${i.kind}`)}
                {i.units ? ` · ${t('session.agree.models', { n: i.units.length })}` : ''} · {sizeText(itemBytes(i))}
                {i.linked ? ` · ${t('session.agree.linked')}` : ''}
                {i.confidential ? ` · ${t('session.share.confidential')}` : ''}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

/** One question; it starts unticked. */
export function AgreementQuestion({ items }: { items: CatalogEntry[] }) {
  const tick = useAssetTick(items.map((i) => i.path));
  return (
    <Dialog title={t('session.agree.title')} onClose={() => answerAgreement(false)} className="confirm">
      <div data-testid="agree-dialog">
        <p>{t('session.agree.what')}</p>
        <AssetList items={items} />
        <AssetTick tick={tick} />
      </div>
      <div className="dialog-actions">
        <button type="button" data-autofocus onClick={() => answerAgreement(false)} data-testid="agree-no">
          {t('session.room.dontShare')}
        </button>
        <button type="button" className="primary" disabled={!tick.given} onClick={() => answerAgreement(true)} data-testid="agree-yes">
          {t('session.agree.share', { size: sizeText(items.reduce((a, i) => a + itemBytes(i), 0)) })}
        </button>
      </div>
    </Dialog>
  );
}

/** The question while it is asked. */
export function ShareAgreementHost() {
  useLang();
  const ask = useAgreementAsk((s) => s.ask);
  // Each question its own: a tick is never carried over.
  return ask ? <AgreementQuestion key={ask.items.map((i) => i.path).join('|')} items={ask.items} /> : null;
}

/** The panel's line while the host agreed to something: how much, and one press to end it. */
export function AgreementStatus() {
  useLang();
  const agreed = useShareIndex((s) => s.index?.agreed ?? null);
  const [busy, setBusy] = useState(false);
  if (!agreed?.length) return null;
  const withdraw = async () => {
    setBusy(true);
    try {
      await withdrawAssets();
      toast(t('session.agree.withdrawn'), 'good');
    } catch (e) {
      toast(t('session.agree.withdrawFailed', { why: e instanceof Error ? e.message : String(e) }), 'bad', 8000);
    } finally {
      setBusy(false);
    }
  };
  return (
    <p className="session-hint" data-testid="agree-status">
      {t('session.agree.active', { n: agreed.length })}{' '}
      <button type="button" className="small" disabled={busy} onClick={() => void withdraw()} data-testid="agree-withdraw">
        {t('session.agree.withdraw')}
      </button>
    </p>
  );
}

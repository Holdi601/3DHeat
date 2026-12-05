/**
 * A mission under fog of war on the board (`tactics/fog.ts`): which side this
 * viewer plays, the mission maker view, the after-action view, the side's
 * briefing with its pictures, and the areas where the side expects contact
 * (from the briefing, its pictures and markers, or the team's own).
 */

import { useMemo, useState } from 'react';
import { Section } from '../controls';
import { Dialog, confirmDialog } from '../shell/kit';
import { t } from '../../i18n';
import { usePlanStore } from '../../state/planStore';
import { fogActive, playableSides, type FogView } from '../../tactics/fog';
import type { Plan, PlanArea } from '../../tactics/plan';
import type { MissionState } from '../../tactics/missions';
import { useSessionStore } from '../../session/store';
import { makers, mySeat, setSeat } from '../../session/seat';

const inSession = (st: string) => st !== 'off' && st !== 'closed';

/** What this viewer may do with the fog: turn the mission maker view on, show everything after the round, change side. */
export function useFogRights(): { session: boolean; maker: boolean; reveal: boolean; changeSide: boolean } {
  const state = useSessionStore((s) => s.state);
  const role = useSessionStore((s) => s.role);
  useSessionStore((s) => s.members);
  const locked = usePlanStore((s) => !!(s.full ?? s.plan).fog?.locked);
  const session = inSession(state);
  const owner = session ? role === 'host' || !!mySeat()?.fogOwner : true;
  return { session, maker: owner, reveal: owner, changeSide: !session || !locked || role === 'host' || !mySeat()?.side };
}

/** Plays a side (and the mission maker view or not): the board shows its part, and a session is told. */
export function chooseView(view: FogView): void {
  usePlanStore.getState().setView(view);
  setSeat(view.side, view.maker);
}

/** Whether the board shows the whole mission to this viewer (no fog, revealed, or the mission maker view the session allows). */
export function useSeesAll(): boolean {
  const full = usePlanStore((s) => s.full);
  const maker = usePlanStore((s) => s.view.maker);
  const state = useSessionStore((s) => s.state);
  useSessionStore((s) => s.members);
  if (!full || !fogActive(full)) return true;
  return maker && (!inSession(state) || !!mySeat()?.maker);
}

/** "Which side do you play?", asked when a mission under fog of war is opened. */
export function SidePickDialog({ plan, onPick, onClose }: { plan: Plan; onPick: (v: FogView) => void; onClose: () => void }) {
  const rights = useFogRights();
  const sides = playableSides(plan);
  return (
    <Dialog title={t('planDebrief.side.ask')} onClose={onClose}>
      <p className="confirm-text">{t('planDebrief.side.why')}</p>
      <div className="tactics-teams">
        {sides.map((s) => (
          <button key={s.id} className="primary" onClick={() => onPick({ side: s.id, maker: false })}>
            <i style={{ background: `rgb(${s.color.map((c) => Math.round(c * 255)).join(',')})` }} /> {s.name}
          </button>
        ))}
      </div>
      {rights.maker && (
        <div className="tactics-tools">
          <button onClick={() => onPick({ side: sides[0]?.id ?? null, maker: true })}>{t('planDebrief.side.maker')}</button>
        </div>
      )}
      {rights.maker && <div className="hint">{t('planDebrief.side.makerHint')}</div>}
    </Dialog>
  );
}

/** Where an expected contact area comes from, in words. */
export function contactSource(a: PlanArea): string {
  const e = a.expected!;
  if (e.source === 'briefing') return t('planDebrief.contact.fromBriefing', { quote: e.quote ?? '' });
  if (e.source === 'image') return t('planDebrief.contact.fromImage', { n: (e.image ?? 0) + 1 });
  if (e.source === 'marker') return t('planDebrief.contact.fromMarker', { quote: e.quote ?? '' });
  return t('planDebrief.contact.fromTeam');
}

/** The mission's side, briefing and expected contact: the planning half of a mission under fog of war. */
export function MissionFogPanel() {
  const plan = usePlanStore((s) => s.plan);
  const whole = usePlanStore((s) => s.full ?? s.plan);
  const view = usePlanStore((s) => s.view);
  const contactNext = usePlanStore((s) => s.contactNext);
  const selected = usePlanStore((s) => s.selected);
  const members = useSessionStore((s) => s.members);
  const rights = useFogRights();
  const seesAll = useSeesAll();
  const store = usePlanStore.getState;
  const info = plan.mission?.info;
  const langs = useMemo(() => [...new Set((info?.briefings ?? []).map((b) => b.lang ?? ''))], [info]);
  const [lang, setLang] = useState('');
  const [zoom, setZoom] = useState<number | null>(null);
  if (!whole.fog?.on && !info?.briefings?.length && !plan.areas.some((a) => a.expected)) return null;
  const fog = !!whole.fog?.on;
  const revealed = !!whole.fog?.reveal;
  const sides = playableSides(plan);
  const shownLang = langs.includes(lang) ? lang : (langs[0] ?? '');
  const briefings = (info?.briefings ?? []).filter((b) => (b.lang ?? '') === shownLang);
  const pictures = info?.pictures ?? [];
  const contacts = plan.areas.filter((a) => a.expected);
  const who = makers(members);
  return (
    <Section title={t('planDebrief.mission.title')} defaultOpen>
      {fog && (
        <>
          <label className="field">
            <span>{t('planDebrief.side.play')}</span>
            <select value={view.side ?? ''} disabled={!rights.changeSide} onChange={(e) => chooseView({ side: e.target.value || null, maker: view.maker })}>
              {!view.side && <option value="">{t('planDebrief.side.none')}</option>}
              {sides.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          {!view.side && !seesAll && <div className="hint warn">{t('planDebrief.side.pick')}</div>}
          <label className="field" style={{ flexDirection: 'row', alignItems: 'center' }} title={t('planDebrief.side.makerHint')}>
            <input type="checkbox" checked={view.maker} disabled={!rights.maker} onChange={(e) => chooseView({ side: view.side, maker: e.target.checked })} />
            <span>{t('planDebrief.side.maker')}</span>
          </label>
          {view.maker && <div className="hint warn">{t('planDebrief.side.makerOn')}</div>}
          {rights.session && who.length > 0 && <div className="hint">{t('planDebrief.side.makers', { names: who.map((m) => m.name).join(', ') })}</div>}
          {revealed ? (
            <div className="hint">{t('planDebrief.reveal.on')}</div>
          ) : (
            <div className="hint">{seesAll ? t('planDebrief.side.seeAll') : t('planDebrief.side.seeOwn')}</div>
          )}
          {rights.reveal && (
            <div className="tactics-tools">
              <button
                onClick={() =>
                  revealed ? store().setReveal(false) : void confirmDialog(t('planDebrief.reveal.ask'), t('planDebrief.reveal.button')).then((ok) => ok && store().setReveal(true))
                }
              >
                {revealed ? t('planDebrief.reveal.hide') : t('planDebrief.reveal.button')}
              </button>
            </div>
          )}
          {(plan.mission?.visibility?.length ?? 0) > 0 && (
            <details>
              <summary className="hint">{t('planDebrief.rules.title')}</summary>
              <ul className="mission-warnings">
                {plan.mission!.visibility!.map((r) => (
                  <li key={r}>{t(`planDebrief.rule.${r.replace(/\./g, '-')}`)}</li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      {briefings.length > 0 && (
        <>
          <div className="tactics-group-name">{t('planDebrief.briefing.title')}</div>
          {langs.length > 1 && (
            <select value={shownLang} onChange={(e) => setLang(e.target.value)} aria-label={t('planDebrief.briefing.lang')}>
              {langs.map((l) => (
                <option key={l} value={l}>
                  {l ? l.toUpperCase() : t('planDebrief.briefing.default')}
                </option>
              ))}
            </select>
          )}
          {briefings.map((b, i) => (
            <div key={i} className="mission-briefing">
              <b>{b.title === 'Task' ? t('planDebrief.briefing.task') : t('planDebrief.briefing.situation')}</b>
              <div className="mission-briefing-text">{b.text}</div>
            </div>
          ))}
        </>
      )}
      {pictures.length > 0 && (
        <>
          <div className="tactics-group-name">{t('planDebrief.briefing.pictures')}</div>
          <div className="mission-pictures">
            {pictures.map((p, i) => (
              <figure key={i}>
                <img src={p.src} alt={p.name} onClick={() => setZoom(i)} />
                <button onClick={() => store().setContactNext({ source: 'image', image: i })} title={t('planDebrief.contact.pinHint')}>
                  {t('planDebrief.contact.pin')}
                </button>
              </figure>
            ))}
          </div>
          {zoom !== null && pictures[zoom] && (
            <Dialog title={pictures[zoom].name} onClose={() => setZoom(null)} wide>
              <img className="mission-picture-big" src={pictures[zoom].src} alt={pictures[zoom].name} />
              <div className="dialog-actions">
                <button
                  className="primary"
                  onClick={() => {
                    store().setContactNext({ source: 'image', image: zoom });
                    setZoom(null);
                  }}
                >
                  {t('planDebrief.contact.pin')}
                </button>
              </div>
            </Dialog>
          )}
        </>
      )}
      <div className="tactics-group-name">{t('planDebrief.contact.title')}</div>
      <div className="hint">{t('planDebrief.contact.hint')}</div>
      <div className="tactics-tools">
        <button className={contactNext ? 'on' : ''} onClick={() => store().setContactNext(contactNext ? null : { source: 'team' })}>
          {t('planDebrief.contact.add')}
        </button>
      </div>
      {contactNext && <div className="hint warn">{t('planDebrief.contact.drawNow')}</div>}
      {contacts.length > 0 && (
        <ul className="contact-list">
          {contacts.map((a) => (
            <li key={a.id} className={selected === a.id ? 'on' : ''}>
              <input
                type="text"
                value={a.expected!.threat ?? ''}
                placeholder={t('planDebrief.contact.what')}
                aria-label={t('planDebrief.contact.what')}
                onChange={(e) => store().setContactThreat(a.id, e.target.value)}
                onFocus={() => store().select(a.id)}
              />
              <button className="icon-btn" onClick={() => store().remove(a.id)} title={t('planDebrief.contact.remove')} aria-label={t('planDebrief.contact.remove')}>
                ✕
              </button>
              <div className="hint">{contactSource(a)}</div>
            </li>
          ))}
        </ul>
      )}
      <label className="field">
        <span>{t('planDebrief.contact.avoid')}</span>
        <select value={String(plan.avoidContact ?? 0)} onChange={(e) => store().setAvoidContact(Number(e.target.value))}>
          <option value="0">{t('planDebrief.contact.avoidOff')}</option>
          <option value="1">{t('planDebrief.contact.avoidLow')}</option>
          <option value="4">{t('planDebrief.contact.avoidMid')}</option>
          <option value="12">{t('planDebrief.contact.avoidHigh')}</option>
        </select>
      </label>
      <div className="hint">{t('planDebrief.contact.avoidHint')}</div>
    </Section>
  );
}

/** A briefing picture made small for the plan (a JPEG at most 1024 pixels across); null when the browser cannot read it. */
export async function smallPicture(bytes: Uint8Array, mime: string, max = 1024): Promise<string | null> {
  try {
    const bmp = await createImageBitmap(new Blob([bytes.slice()], { type: mime }));
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * k));
    c.height = Math.max(1, Math.round(bmp.height * k));
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    return c.toDataURL('image/jpeg', 0.8);
  } catch {
    return null;
  }
}

/** The mission's briefing pictures onto its info, made small, each for the sides that see it. */
export async function withPictures(m: MissionState): Promise<MissionState> {
  if (!m.pictureFiles?.length) return m;
  const pictures = [];
  for (const p of m.pictureFiles.slice(0, 24)) {
    const src = await smallPicture(p.bytes, p.mime);
    if (src) pictures.push({ name: p.name, src, ...(p.vis ? { vis: p.vis } : {}) });
  }
  return { ...m, info: { ...(m.info ?? {}), pictures } };
}

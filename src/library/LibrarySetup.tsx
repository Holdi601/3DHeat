/**
 * The first question: "Where should your library be?". Asked when the Library is first opened, and again from its
 * settings. Whoever has folders already keeps them unless they choose otherwise; nothing is moved by answering:
 * what the old folders hold is counted first, and moved only on its own button.
 */

import { useEffect, useRef, useState } from 'react';
import { t, useLang } from '../i18n';
import { toast } from '../ui/shell/kit';
import { CloseX } from '../ui/shell/wayBack';
import { lib, type MovePlan, type Moving, type SetupAnswer, type SetupCheck } from './api';
import { size } from './games';
import { askOlder } from './LibraryReplays';
import { canPickFolder, pickFolder } from './pickFolder';
import { refreshAll, useLibrary } from './store';

/** "Not now" is no question again a minute later, nor at the next start: Settings of the Library asks it any time. */
const LATER = 'heat3d.library.setupLater';
let asked = false;
export function saidLater(s: Storage | null = typeof localStorage === 'undefined' ? null : localStorage): boolean {
  try {
    return s?.getItem(LATER) === '1';
  } catch {
    return false;
  }
}
export function sayLater(s: Storage | null = typeof localStorage === 'undefined' ? null : localStorage): void {
  try {
    s?.setItem(LATER, '1');
  } catch {
    // Blocked storage: the next start asks again.
  }
}

/** What to know about a chosen folder before going on; `bad`: it cannot be used. */
export function checkWords(c: SetupCheck | null, suggested = false): Array<{ text: string; bad?: boolean; warn?: boolean }> {
  if (!c) return [];
  if (c.error) return [{ text: t(`library.setup.error.${c.error}`), bad: true }];
  const out: Array<{ text: string; bad?: boolean; warn?: boolean }> = [];
  if (c.free !== null && suggested && !c.little) out.push({ text: t('library.setup.mostRoom', { drive: c.path.slice(0, 2), size: size(c.free) }) });
  else if (c.free !== null) out.push({ text: t(c.little ? 'library.setup.little' : 'library.setup.free', { size: size(c.free) }), warn: c.little });
  if (c.system) out.push({ text: t('library.setup.system'), warn: true });
  if (c.network) out.push({ text: t('library.setup.network') });
  if (c.removable) out.push({ text: t('library.setup.removable'), warn: true });
  if (c.library) out.push({ text: t('library.setup.again') });
  else if (c.exists && !c.empty) out.push({ text: t('library.setup.notEmpty') });
  return out;
}

/** What is ticked at first: one's own folders, unless their drive is nearly full and another has room. */
export const firstChoice = (r: SetupAnswer): 'existing' | 'root' => (r.root || !r.here.length || r.better ? 'root' : 'existing');

function Tree({ root }: { root: string }) {
  const sep = root.includes('\\') ? '\\' : '/';
  return (
    <div className="lib-setup-tree" aria-label={t('library.setup.tree')}>
      <code>{root}</code>
      {(['Matches', 'Levels', 'Originals'] as const).map((d) => (
        <div key={d}>
          <code>
            {sep}
            {d}
          </code>
          <span>{t(`library.setup.is.${d}`)}</span>
        </div>
      ))}
    </div>
  );
}

function MoveStep({ onDone }: { onDone: () => void }) {
  const [plan, setPlan] = useState<MovePlan | null>(null);
  const [m, setM] = useState<Moving | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void lib.movePlan().then(setPlan).catch((e: Error) => setError(e.message));
  }, []);
  useEffect(() => {
    if (!m?.running) return;
    const id = window.setInterval(() => void lib.moving().then(setM).catch(() => {}), 700);
    return () => window.clearInterval(id);
  }, [m?.running]);
  const go = async () => {
    try {
      await lib.startMove(plan!.parts.map((p) => p.what));
      setM(await lib.moving());
    } catch (e) {
      setError((e as Error).message === 'diskFull' ? t('library.why.diskFull') : (e as Error).message);
    }
  };
  const files = plan?.parts.reduce((n, p) => n + p.files, 0) ?? 0;
  const bytes = plan?.parts.reduce((n, p) => n + p.bytes, 0) ?? 0;
  if (m) {
    return (
      <>
        <h2>{m.running ? t('library.setup.moving') : t('library.setup.moved')}</h2>
        <div className="lib-progress" role="progressbar" aria-valuenow={m.done} aria-valuemin={0} aria-valuemax={m.total}>
          <div style={{ width: `${m.total ? (m.done / m.total) * 100 : 0}%` }} />
        </div>
        <p>{t('library.setup.moveCount', { done: m.done, count: m.total, size: size(m.bytes) })}</p>
        {m.error && <p className="lib-bad">{m.error}</p>}
        {m.leftCount > 0 && <p className="lib-hint warn">{t('library.setup.left', { count: m.leftCount })}</p>}
        <div className="lib-modal-foot">
          {m.running ? (
            <button type="button" onClick={() => void lib.stopMove()}>
              {t('library.setup.stop')}
            </button>
          ) : (
            <button type="button" className="primary" onClick={onDone}>
              {t('library.setup.finish')}
            </button>
          )}
        </div>
      </>
    );
  }
  return (
    <>
      <h2>{t('library.setup.moveTitle')}</h2>
      {!plan && !error && <p>{t('library.loading')}</p>}
      {plan && (
        <>
          <p>{t('library.setup.moveText', { count: files, size: size(bytes) })}</p>
          {plan.parts.map((p) => (
            <div key={p.what} className="lib-setup-part">
              <strong>{t(`library.setup.part.${p.what}`)}</strong> {t('library.setup.moveCountShort', { count: p.files, size: size(p.bytes) })}
              <code>{p.from}</code>
              {p.taken > 0 && <span className="lib-hint">{t('library.setup.taken', { count: p.taken })}</span>}
            </div>
          ))}
          {!plan.fits && <p className="lib-hint warn">{t('library.why.diskFull')}</p>}
        </>
      )}
      {error && <p className="lib-bad">{error}</p>}
      <div className="lib-modal-foot">
        <button type="button" onClick={onDone} data-usage="cmd:lib.setupLeave">
          {t('library.setup.leave')}
        </button>
        <button type="button" className="primary" disabled={!files || !plan?.fits} onClick={() => void go()} data-usage="cmd:lib.setupMove">
          {t('library.setup.move')}
        </button>
      </div>
    </>
  );
}

export function LibrarySetup() {
  useLang();
  const open = useLibrary((s) => s.setupOpen);
  const available = useLibrary((s) => s.available);
  const shown = useLibrary((s) => s.open);
  const set = useLibrary((s) => s.set);
  const [s, setS] = useState<SetupAnswer | null>(null);
  const [mode, setMode] = useState<'existing' | 'root'>('root');
  const [path, setPath] = useState('');
  const [check, setCheck] = useState<SetupCheck | null>(null);
  const [convert, setConvert] = useState(true);
  const [step, setStep] = useState<'ask' | 'move'>('ask');
  const [busy, setBusy] = useState(false);
  /** Converting was chosen here: replays from before are offered when this window closes. */
  const switchedOn = useRef(false);
  // The first time the Library is shown: asked once, if it was never answered.
  useEffect(() => {
    if (!shown || !available || asked || saidLater()) return;
    asked = true;
    void lib
      .setup()
      .then((r) => {
        if (r.done === false) set({ setupOpen: true });
      })
      .catch(() => {});
  }, [shown, available, set]);
  useEffect(() => {
    if (!open) return;
    setStep('ask');
    void lib
      .setup()
      .then((r) => {
        setS(r);
        setPath(r.propose);
        setMode(firstChoice(r));
        setConvert(r.done ? r.convert : true);
      })
      .catch((e: Error) => {
        toast(e.message, 'bad');
        set({ setupOpen: false });
      });
  }, [open, set]);
  useEffect(() => {
    if (!open || mode !== 'root') return;
    const id = window.setTimeout(() => void lib.setupCheck(path).then(setCheck).catch(() => setCheck(null)), 200);
    return () => window.clearTimeout(id);
  }, [open, mode, path]);
  if (!open || !s) return null;
  const close = () => {
    set({ setupOpen: false });
    void refreshAll();
    if (switchedOn.current) void askOlder();
    switchedOn.current = false;
  };
  const go = async (root: string | null) => {
    setBusy(true);
    try {
      const r = await lib.choose({ root: root ?? undefined, convert });
      switchedOn.current = convert;
      if (root && (r.settings as { previous?: unknown }).previous) setStep('move');
      else {
        toast(t('library.setup.done'), 'good', 3000);
        close();
      }
    } catch (e) {
      const m = (e as Error).message;
      toast(/^[a-zA-Z]+$/.test(m) ? t(`library.setup.error.${m}`) : m.startsWith('notWritable') ? t('library.setup.error.notWritable') : m, 'bad', 6000);
    } finally {
      setBusy(false);
    }
  };
  const words = checkWords(check, s.mostRoom && check?.path === s.propose);
  return (
    <div className="lib-modal">
      <div className="lib-modal-box lib-setup" role="dialog" aria-modal="true" aria-label={t('library.setup.title')}>
        <CloseX way="library-setup" onClose={close} />
        {step === 'move' ? (
          <MoveStep onDone={close} />
        ) : (
          <>
            <h2>{t('library.setup.title')}</h2>
            <p>{t('library.setup.text')}</p>
            {(s.here.length > 0 || s.done) && !s.root && (
              <label className={`lib-setup-card${mode === 'existing' ? ' on' : ''}`}>
                <input type="radio" name="lib-setup" checked={mode === 'existing'} onChange={() => setMode('existing')} />
                <span>
                  <strong>{t('library.setup.existing')}</strong>
                  <small>{t('library.setup.existingHint')}</small>
                  {s.here.map((h) => (
                    <span key={h.what} className="lib-setup-here">
                      <code>{h.path}</code>
                      <span className="lib-hint">{t(h.more ? 'library.setup.countMore' : 'library.setup.moveCountShort', { count: h.files, size: size(h.bytes) })}</span>
                      {h.full && h.free !== null && <small className="warn">{t('library.setup.full', { size: size(h.free) })}</small>}
                    </span>
                  ))}
                </span>
              </label>
            )}
            <div className={`lib-setup-card${mode === 'root' ? ' on' : ''}`}>
              <input type="radio" name="lib-setup" id="lib-setup-root" checked={mode === 'root'} onChange={() => setMode('root')} />
              <span>
                <label htmlFor="lib-setup-root">
                  <strong>{t('library.setup.root')}</strong>
                </label>
                <small>{t('library.setup.rootHint')}</small>
                {mode === 'root' && (
                  <>
                    <span className="lib-add-row">
                      <input value={path} onChange={(e) => setPath(e.target.value)} aria-label={t('library.setup.root')} spellCheck={false} />
                      {canPickFolder() && (
                        <button type="button" onClick={() => void pickFolder(t('library.setup.title')).then((p) => p && setPath(p))}>
                          {t('library.add.browse')}
                        </button>
                      )}
                    </span>
                    {words.map((w) => (
                      <small key={w.text} className={w.bad ? 'lib-bad' : w.warn ? 'warn' : ''}>
                        {w.text}
                      </small>
                    ))}
                    {!check?.error && <Tree root={path} />}
                    {s.envLevels && <small className="warn">{t('library.setup.env', { path: s.envLevels })}</small>}
                  </>
                )}
              </span>
            </div>
            <label className="lib-check">
              <input type="checkbox" checked={convert} onChange={(e) => setConvert(e.target.checked)} />
              <span className="lib-check-label">{t('library.setup.convert')}</span>
            </label>
            <div className="lib-hint">{t('library.setup.later')}</div>
            <div className="lib-modal-foot">
              <button type="button" onClick={() => (sayLater(), close())}>
                {t('library.setup.notNow')}
              </button>
              <button type="button" className="primary" disabled={busy || (mode === 'root' && (!check || Boolean(check.error)))} onClick={() => void go(mode === 'root' ? path : null)} data-usage="cmd:lib.setupOk">
                {t('library.setup.ok')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Connecting an assistant (docs/assistant.md): three places to pick from - the
 * user's own computer or one of two services - with one field at most, what
 * goes there in plain words, and a button. Address, model, protocol and any
 * other service are under "Advanced". The key is a password field; it is kept
 * as `settings.ts` says and nowhere else: in the app by the system, which
 * never shows it again.
 */

import { useEffect, useId, useRef, useState } from 'react';
import { t, useLang } from '../../i18n';
import { connect, keyKept, placeOf, PLACES, type Place } from '../../insights/ai/connect';
import { AiError, ANTHROPIC_MODELS, inTheOpen, listModels, placeOfUrl, PRESETS } from '../../insights/ai/provider';
import { aiConfig, aiReady, forgetKey, keepKey, lookHere, useAi } from '../../insights/ai/settings';
import { Check } from '../controls';
import { CloseX } from '../shell/wayBack';

/** A failure in the user's words. */
export function aiErrorText(e: unknown): string {
  if (e instanceof AiError) return t(`insights.ai.err.${e.code}`, { detail: '', status: '', url: '', origin: '', ...e.values }).trim();
  if ((e as Error)?.name === 'AbortError') return t('insights.ai.cancelled');
  return String((e as Error)?.message ?? e);
}

export function AiSettingsButton() {
  useLang();
  const [open, setOpen] = useState(false);
  return (
    <span className="ins-ai-anchor">
      <button onClick={() => setOpen((o) => !o)} title={t('insights.ai.settingsTitle')} aria-expanded={open}>
        {t('insights.ai.settings')}
      </button>
      {open && <AiSettingsDialog onClose={() => setOpen(false)} />}
    </span>
  );
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** What to call the model server the computer's settings name, by where it is. */
const SET = { here: 'insights.ai.connect.setHere', near: 'insights.ai.connect.setNear', away: 'insights.ai.connect.setAway' } as const;

/** Said before anything is sent: the way there is not encrypted and leaves the user's own network. */
export function OpenLine({ url }: { url: string }) {
  if (!inTheOpen(url)) return null;
  return (
    <p className="ins-err" data-testid="ai-open">
      {t('insights.ai.connect.open', { host: hostOf(url) })}
    </p>
  );
}

/** Beside a button that sends something: which model, where, and whether the way there is open. */
export function GoesTo() {
  const { model, baseUrl } = useAi();
  return (
    <>
      <div className="hint">{t('assistant.service', { model, host: hostOf(baseUrl) })}</div>
      <OpenLine url={baseUrl} />
    </>
  );
}

/** `inline`: as a part of the page it is on, not over it. `question`: one that waits for the connection. */
export function AiSettingsDialog({ onClose, inline, question }: { onClose: () => void; inline?: boolean; question?: string }) {
  const s = useAi();
  const on = s.enabled && aiReady(s);
  useEffect(() => void lookHere(), []);
  const title = t(on ? 'insights.ai.settings' : 'insights.ai.connect.title');
  return (
    <div className={inline ? 'ins-ai-dialog inline' : 'units-popover ins-ai-dialog'} role="dialog" aria-label={title}>
      <div className="units-popover-title">
        {title}
        <CloseX way="ai" beside onClose={onClose} />
      </div>
      {question && <p className="ask-q">{question}</p>}
      {on && (
        <div className="ins-ai-on">
          <span>{t('insights.ai.connect.on', { model: s.model, host: hostOf(s.baseUrl) })}</span>
          <button type="button" onClick={() => s.set({ enabled: false })}>
            {t('insights.ai.connect.off')}
          </button>
        </div>
      )}
      <Connect now={on ? placeOf(s.preset) : null} onDone={onClose} />
      <details className="ins-ai-more">
        <summary>{t('insights.ai.advanced')}</summary>
        <Advanced />
        {!on && (
          <button type="button" data-testid="ai-use" disabled={!aiReady(s)} onClick={() => (s.set({ enabled: true }), onClose())}>
            {t('insights.ai.connect.use')}
          </button>
        )}
      </details>
    </div>
  );
}

/** Where the assistant runs, one field at most, what goes there, and the button that tries it. */
function Connect({ now, onDone }: { now: Place | null; onDone: () => void }) {
  const { local, names, vault } = useAi();
  const [place, setPlace] = useState<Place>(now ?? 'own');
  const [key, setKey] = useState('');
  const [kept, setKept] = useState(false);
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ctl = useRef<AbortController | null>(null);
  const group = useId();
  useEffect(() => () => ctl.current?.abort(), []);
  useEffect(() => {
    let here = true;
    setKept(false);
    void keyKept(place).then((k) => here && setKept(k));
    return () => void (here = false);
  }, [place]);

  const pick = (p: Place) => {
    ctl.current?.abort();
    setPlace(p);
    setKey('');
    setError(null);
  };
  const go = () => {
    const c = new AbortController();
    ctl.current = c;
    setBusy(true);
    setError(null);
    connect(place, key, remember, c.signal)
      .then(onDone)
      .catch((e) => !c.signal.aborted && setError(aiErrorText(e)))
      .finally(() => ctl.current === c && setBusy(false));
  };
  const service = place !== 'own';
  const to = t(`insights.ai.connect.${place}`);
  return (
    <form
      className="ins-ai-connect"
      onSubmit={(e) => {
        e.preventDefault();
        go();
      }}
    >
      <div role="radiogroup" aria-label={t('insights.ai.connect.where')}>
        {PLACES.map((p) => (
          <label key={p} className={p === place ? 'on' : ''} data-testid={`ai-${p}`}>
            <input type="radio" name={group} checked={p === place} onChange={() => pick(p)} />
            <span>
              <b>{t(`insights.ai.connect.${p}`)}</b>
              {p === place && <span className="hint">{p === 'own' && local ? t(SET[placeOfUrl(local[0])], { host: hostOf(local[0]) }) : t(`insights.ai.connect.${p}Hint`)}</span>}
            </span>
          </label>
        ))}
      </div>
      {service && (
        <>
          <label className="field">
            <span className="label">{t('insights.ai.connect.key', { name: to })}</span>
            <input type="password" value={key} autoComplete="off" spellCheck={false} placeholder={kept ? t('insights.ai.connect.keyThere') : ''} onChange={(e) => setKey(e.target.value)} />
          </label>
          <div className="hint">{t(vault ? 'insights.ai.connect.keyApp' : 'insights.ai.connect.keyPage')}</div>
          {!vault && <Check label={t('insights.ai.remember')} checked={remember} onChange={setRemember} />}
        </>
      )}
      <div className="ins-ai-goes">
        <p>{t('insights.ai.connect.goes', { service: service ? 'yes' : 'no', name: to })}</p>
        <p>{t(names ? 'insights.ai.connect.neverNames' : 'insights.ai.connect.never')}</p>
        <p>{t('insights.ai.connect.first')}</p>
        {!service && local && <OpenLine url={local[0]} />}
      </div>
      {error && (
        <p className="ins-err" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="primary" data-testid="ai-connect" disabled={busy || (service && !kept && !key.trim())}>
        {t(busy ? 'insights.ai.connect.trying' : 'insights.ai.connect.go')}
      </button>
    </form>
  );
}

/** The fields themselves, for any other service or server. */
function Advanced() {
  const s = useAi();
  const preset = PRESETS.find((p) => p.id === s.preset) ?? PRESETS[PRESETS.length - 1];
  const [listing, setListing] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const ctl = useRef<AbortController | null>(null);
  const own = s.local && s.preset === 'computer';
  const models = s.kind === 'anthropic' ? [...new Set([...ANTHROPIC_MODELS, ...s.models])] : s.models;

  const list = () => {
    ctl.current?.abort();
    const c = new AbortController();
    ctl.current = c;
    setListing(true);
    setNote(null);
    keepKey()
      .then(() => listModels(aiConfig(), c.signal))
      .then((m) => {
        useAi.getState().set({ models: m, ...(m.length && !s.model ? { model: m[0] } : {}) });
        setNote(t('insights.ai.modelsFound', { n: m.length }));
      })
      .catch((e) => setNote(aiErrorText(e)))
      .finally(() => setListing(false));
  };

  return (
    <div className="ins-ai-fields">
      <label className="field">
        <span className="label">{t('insights.ai.provider')}</span>
        <select
          value={s.preset}
          onChange={(e) => {
            if (e.target.value === 'computer' && s.local) {
              s.set({ preset: 'computer', kind: 'openai', baseUrl: s.local[0], model: s.local[1], models: [] });
              setNote(null);
              return;
            }
            const p = PRESETS.find((x) => x.id === e.target.value)!;
            s.set({ preset: p.id, kind: p.kind, baseUrl: p.baseUrl || s.baseUrl, model: p.model, models: [] });
            setNote(null);
          }}
        >
          {s.local && <option value="computer">{t('insights.ai.preset.fromSettings')}</option>}
          {PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {t(`insights.ai.preset.${p.id}`)}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="label">{t('insights.ai.baseUrl')}</span>
        <input type="url" value={s.baseUrl} spellCheck={false} onChange={(e) => s.set({ baseUrl: e.target.value })} />
      </label>
      <label className="field">
        <span className="label">{t('insights.ai.model')}</span>
        <span className="row" style={{ gap: 6 }}>
          <input list="ins-ai-models" value={s.model} spellCheck={false} onChange={(e) => s.set({ model: e.target.value })} style={{ flex: 1, minWidth: 0 }} />
          <button onClick={list} disabled={listing || !s.baseUrl.trim()}>
            {t('insights.ai.listModels')}
          </button>
        </span>
        <datalist id="ins-ai-models">
          {models.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </label>
      {note && <div className="hint">{note}</div>}
      {own ? (
        <div className="hint">{t('insights.ai.keyOwn')}</div>
      ) : s.kept ? (
        <div className="row" style={{ gap: 6 }}>
          <span className="hint" style={{ flex: 1 }}>
            {t('insights.ai.keyKept')}
          </span>
          <button onClick={() => void forgetKey()}>{t('insights.ai.keyForget')}</button>
        </div>
      ) : (
        <>
          <label className="field">
            <span className="label">{preset.key ? t('insights.ai.key') : t('insights.ai.keyLocal')}</span>
            <input
              type="password"
              value={s.key}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => s.set({ key: e.target.value })}
              onBlur={() => void keepKey()}
              onKeyDown={(e) => e.key === 'Enter' && void keepKey()}
            />
          </label>
          <div className="hint">{t(s.vault ? 'insights.ai.keyHintApp' : 'insights.ai.keyHint')}</div>
          {!s.vault && <Check label={t('insights.ai.remember')} checked={s.remember} onChange={(remember) => s.set({ remember })} />}
        </>
      )}
      <OpenLine url={s.baseUrl} />
      <Check label={t('insights.ai.names')} title={t('insights.ai.namesHint')} checked={s.names} onChange={(names) => s.set({ names })} />
    </div>
  );
}

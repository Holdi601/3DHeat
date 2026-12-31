/**
 * "Reports": tell the developer what is broken or missing, and read the answers. Two pages in one window; what goes
 * along is listed with its size and a tick each before anything is sent (`reports/kit.ts`). docs/crash-reports.md.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { num, t, useLang, shortWhen } from '../../i18n';
import { hello } from '../../reports/client';
import { gather, itemsOf, type Content, type ContentId } from '../../reports/kit';
import { addReply, addReport, markRead, openReports, pause, refresh, removeReport, sendReports, unread, unreadOf, useReports, useReportsWindow, type Mine, type Topic } from '../../reports/store';
import { MAX_ZIP, packZip } from '../../reports/zip';
import { useCrashReports } from '../../crash/reports';
import { formatBytes } from '../../data/memory';
import { downloadBlob } from '../../volumes/export';
import { useEngine } from '../EngineContext';
import { confirmDialog, Dialog } from '../shell/kit';
import './reports.css';

const TOPICS: Topic[] = ['bug', 'crash', 'wish'];
const NOTE: Partial<Record<ContentId, string>> = { picture: 'reports.item.pictureNote', windows: 'reports.item.windowsNote', dump: 'reports.item.dumpNote', matchFile: 'reports.item.matchFileNote' };

export function ReportsHost() {
  const open = useReportsWindow((s) => s.open);
  return open ? <ReportsWindow page={open} /> : null;
}

function ReportsWindow({ page }: { page: 'new' | 'mine' }) {
  useLang();
  const words = useRef('');
  const n = useReports((s) => unread(s.list));
  const tab = (id: 'new' | 'mine', label: ReactNode) => (
    <button type="button" role="tab" aria-selected={page === id} className={page === id ? 'on' : ''} data-testid={`reports-tab-${id}`} onClick={() => useReportsWindow.setState({ open: id })}>
      {label}
    </button>
  );
  return (
    <Dialog title={t('reports.title')} onClose={() => useReportsWindow.setState({ open: null })} wide className="reports-window" unsaved={() => page === 'new' && words.current.trim().length > 0}>
      <div className="reports-tabs" role="tablist">
        {tab('new', t('reports.tab.new'))}
        {tab(
          'mine',
          <>
            {t('reports.tab.mine')}
            {n > 0 && <span className="reports-count inline">{n}</span>}
          </>,
        )}
      </div>
      {/* Kept while the other page is looked at: what was typed stays. */}
      <div hidden={page !== 'new'}>
        <TellUs words={words} />
      </div>
      {page === 'mine' && <MyReports />}
    </Dialog>
  );
}

// ------------------------------------------------------------------ tell us

function TellUs({ words }: { words: { current: string } }) {
  useLang();
  const engine = useEngine();
  const start = useReportsWindow.getState();
  const hint = useReportsWindow((s) => s.hint);
  const [topic, setTopic] = useState<Topic>(start.topic ?? 'bug');
  const [text, setText] = useState('');
  const [along, setAlong] = useState(true);
  const [list, setList] = useState<Content[] | null>(null);
  const [saved, setSaved] = useState<File | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [max, setMax] = useState(MAX_ZIP);
  const file = useRef<HTMLInputElement>(null);
  words.current = text;
  useEffect(() => {
    let live = true;
    void gather(engine).then((l) => live && setList(l));
    void hello().then((h) => live && h?.maxBundle && setMax(Math.min(MAX_ZIP, h.maxBundle)));
    return () => {
      live = false;
    };
  }, [engine]);
  const size = saved ? saved.size : (list ?? []).filter((c) => c.on).reduce((n, c) => n + c.size, 0);
  const large = (along || !!saved) && size > max;
  const tick = (id: ContentId, on: boolean) => setList((l) => l?.map((c) => (c.id === id ? { ...c, on } : c)) ?? null);
  const said = (done: number, all: number) => setBusy(all ? done / all : 0);

  const zip = async (): Promise<Blob | null> => {
    if (saved) return saved;
    if (!along || !list) return null;
    return packZip(await itemsOf(list, topic, text), new Date(), (d, a) => said(d * 0.6, a));
  };
  const run = async (what: () => Promise<void>) => {
    setBusy(0);
    setError(null);
    try {
      await what();
    } catch (e) {
      setError(e instanceof RangeError ? t('reports.tooLarge', { max: formatBytes(max) }) : t('reports.failed', { reason: String((e as Error)?.message ?? e).slice(0, 200) }));
    } finally {
      setBusy(null);
    }
  };
  const send = () =>
    run(async () => {
      const id = await addReport({ topic, text: hint ? `${text}\n\n(${hint})` : text, about: useReportsWindow.getState().about, zip: await zip() }, (d, a) => said(0.6 * a + d * 0.4, a));
      setText('');
      words.current = '';
      setSaved(null);
      openReports('mine', { shown: id });
    });
  const save = () =>
    run(async () => {
      const z = await packZip(await itemsOf(list ?? [], topic, text), new Date(), said);
      downloadBlob(`3dheat-report-${new Date().toISOString().slice(0, 10)}.zip`, z);
    });
  const pick = async (f: File | undefined) => {
    if (!f) return;
    const head = new Uint8Array(await f.slice(0, 4).arrayBuffer());
    if (head[0] !== 0x50 || head[1] !== 0x4b || f.size < 22) return setError(t('reports.addZip.bad'));
    setError(null);
    setSaved(f);
  };

  return (
    <form
      className="reports-new"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim() && busy === null && !large && (list || !along || saved)) void send();
      }}
    >
      <div className="reports-topics" role="radiogroup" aria-label={t('reports.topic')}>
        {TOPICS.map((k) => (
          <label key={k} className={topic === k ? 'on' : ''}>
            <input type="radio" name="reports-topic" checked={topic === k} onChange={() => setTopic(k)} data-testid={`reports-topic-${k}`} />
            {t(`reports.topic.${k}`)}
          </label>
        ))}
      </div>
      {hint && <p className="reports-hint">{t('reports.hint', { text: hint })}</p>}
      <label className="reports-words">
        <b>{t(topic === 'wish' ? 'reports.words.wish' : 'reports.words')}</b>
        <textarea data-autofocus rows={5} maxLength={7500} value={text} placeholder={t('reports.words.placeholder')} onChange={(e) => setText(e.target.value)} data-testid="reports-words" />
      </label>
      {saved ? (
        <label className="check">
          <input type="checkbox" checked onChange={() => setSaved(null)} />
          {t('reports.item.saved', { name: saved.name })} <small>{formatBytes(saved.size)}</small>
        </label>
      ) : (
        <>
          <label className="check">
            <input type="checkbox" checked={along} onChange={(e) => setAlong(e.target.checked)} data-testid="reports-along" />
            {t('reports.zip.with')} {along && list && <small>{formatBytes(size)}</small>}
          </label>
          {along && !list && <p className="reports-dim">{t('reports.zip.looking')}</p>}
          {along && list && <ContentList list={list} tick={tick} />}
        </>
      )}
      <p className="reports-where">{t('reports.where')}</p>
      {large && <p className="reports-error">{t('reports.tooLarge', { max: formatBytes(max) })}</p>}
      {error && (
        <p className="reports-error" role="alert">
          {error}
        </p>
      )}
      <div className="dialog-actions">
        <input ref={file} type="file" accept=".zip,application/zip" hidden onChange={(e) => (void pick(e.target.files?.[0]), (e.target.value = ''))} data-testid="reports-file" />
        {/* DESIGN.md RA-28: Send is the one main button; the two ZIP buttons wait behind More. */}
        <details className="reports-more" data-testid="reports-more">
          <summary>{t('shell.more.more')}</summary>
          <button type="button" onClick={() => file.current?.click()} disabled={busy !== null}>
            {t('reports.addZip')}
          </button>
          <button type="button" onClick={() => void save()} disabled={busy !== null || !list || large} data-testid="reports-save">
            {t('reports.saveZip')}
          </button>
        </details>
        <button type="submit" className="primary" disabled={!text.trim() || busy !== null || large || (along && !list && !saved)} data-testid="reports-send">
          {busy === null ? t('reports.send') : t('reports.packing', { percent: `${num(Math.min(1, busy) * 100)} %` })}
        </button>
      </div>
    </form>
  );
}

function ContentList({ list, tick }: { list: Content[]; tick: (id: ContentId, on: boolean) => void }) {
  return (
    <div className="reports-list" data-testid="reports-list">
      <p>{t('reports.zip.list')}</p>
      <ul>
        {list.map((c) => (
          <li key={c.id}>
            <label className="check">
              <input type="checkbox" checked={c.on} onChange={(e) => tick(c.id, e.target.checked)} data-testid={`reports-item-${c.id}`} />
              <span>
                {t(`reports.item.${c.id}`, { name: c.name ?? '' })}
                {NOTE[c.id] && <em>{t(NOTE[c.id]!)}</em>}
              </span>
              <small>{formatBytes(c.size)}</small>
            </label>
            {c.on && c.preview && <img src={c.preview} alt={t('reports.item.picture')} />}
          </li>
        ))}
      </ul>
      <p className="reports-dim">{t('reports.scrubbed')}</p>
    </div>
  );
}

// ------------------------------------------------------------------ my reports

export function stateText(m: Mine, going: { id: string; sent: number; size: number } | null): string {
  if (m.deleting) return t('reports.state.deleting');
  if (m.refused) return t('reports.state.refused');
  if (m.cleaned) return m.fixedIn ? t('reports.state.fixed', { version: m.fixedIn }) : t('reports.state.closed');
  if (!m.issue) {
    if (m.paused) return t('reports.state.paused');
    return going?.id === m.localId ? t('reports.state.sending', { sent: formatBytes(going.sent), size: formatBytes(going.size) }) : t('reports.state.waiting');
  }
  return m.state === 'fixed' ? t('reports.state.fixed', { version: m.fixedIn ?? '' }) : t(`reports.state.${m.state ?? 'sent'}`);
}

const nameOf = (m: Mine) => m.text.split('\n')[0].slice(0, 90) || (m.auto ? t(`crash.kind.${m.auto}`) : t(`reports.topic.${m.topic}`));

function MyReports() {
  useLang();
  const list = useReports((s) => s.list);
  const going = useReports((s) => s.going);
  const shown = useReportsWindow((s) => s.shown);
  useEffect(() => void refresh(), []);
  const current = useMemo(() => list.find((m) => m.localId === shown) ?? list.find((m) => unreadOf(m)) ?? list[0], [list, shown]);
  return (
    <div className="reports-mine">
      <Waiting />
      {!list.length && <p>{t('reports.none')}</p>}
      {current && (
        <div className="reports-split">
          <ul data-testid="reports-mine">
            {list.map((m) => (
              <li key={m.localId}>
                <button type="button" className={m === current ? 'on' : ''} aria-current={m === current} onClick={() => useReportsWindow.setState({ shown: m.localId })}>
                  <b>{nameOf(m)}</b>
                  <small>
                    {shortWhen(m.at)} · {stateText(m, going)}
                  </small>
                  {unreadOf(m) > 0 && <span className="reports-count inline">{t('reports.new', { count: unreadOf(m) })}</span>}
                </button>
              </li>
            ))}
          </ul>
          <Thread key={current.localId} m={current} />
        </div>
      )}
      <div className="dialog-actions">
        <button type="button" className="link" onClick={() => (useReportsWindow.setState({ open: null }), useCrashReports.setState({ open: true, shown: null }))}>
          {t('reports.sentByItself')}
        </button>
      </div>
    </div>
  );
}

/** Why nothing goes at the moment. */
function Waiting() {
  const wait = useReports((s) => s.wait);
  if (!wait) return null;
  return (
    <p className="reports-wait" role="status" data-testid="reports-wait">
      <span>{t(`reports.wait.${wait.why}`)}</span>
      <button type="button" onClick={() => void sendReports(true)}>
        {t('reports.tryNow')}
      </button>
    </p>
  );
}

function Thread({ m }: { m: Mine }) {
  const [reply, setReply] = useState('');
  const going = useReports((s) => s.going);
  // Read once it was on the screen.
  useEffect(() => void markRead(m.localId), [m.localId, m.thread.length]);
  const over = m.deleting || m.cleaned || m.state === 'deleted' || !!m.refused;
  // The first words are the report itself: shown from here until the thread has them.
  const own = m.text && !m.thread.some((s) => s.who === 'you');
  const uploading = !m.issue && m.bundle && !m.deleting && !m.refused;
  const p = going?.id === m.localId ? going : null;
  return (
    <div className="reports-thread" data-testid="reports-thread">
      {m.auto && !over && <p className="reports-dim">{t('reports.auto', { kind: t(`crash.kind.${m.auto}`) })}</p>}
      {m.cleaned && <p className="reports-dim">{t('reports.state.cleaned')}</p>}
      {/* One state per report (DESIGN.md RA-26): the thank-you once it is sent, until the answer comes; while it waits the list says so. */}
      {!!m.issue && !m.refused && !m.deleting && !m.thread.some((s) => s.who !== 'you') && <p className="reports-dim">{t('reports.kept')}</p>}
      {own && <Words who="you" at={new Date(m.at)} text={m.text} />}
      {m.thread.map((s) => (
        <Words key={s.id} who={s.who} at={new Date(s.at)} text={s.text} />
      ))}
      {m.replies.map((r, i) => (
        <Words key={`r${i}`} who="you" at={null} text={r} />
      ))}
      {uploading && (
        <div className="reports-files">
          <span>{p ? stateText(m, p) : `${t('reports.files', { size: formatBytes(m.bundle!.size) })} · ${stateText(m, null)}`}</span>
          <progress max={m.bundle!.size} value={p?.sent ?? Math.min(m.bundle!.size, m.bundle!.sent.length * m.bundle!.part)} />
          <button type="button" onClick={() => void pause(m.localId, !m.paused)} data-testid="reports-pause">
            {t(m.paused ? 'reports.resume' : 'reports.pause')}
          </button>
        </div>
      )}
      {!over && !!m.issue && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!reply.trim()) return;
            void addReply(m.localId, reply);
            setReply('');
          }}
        >
          <textarea rows={3} maxLength={4000} value={reply} placeholder={t('reports.reply')} aria-label={t('reports.reply')} onChange={(e) => setReply(e.target.value)} data-testid="reports-reply" />
          <button type="submit" className="primary" disabled={!reply.trim()} data-testid="reports-reply-send">
            {t('reports.reply.send')}
          </button>
        </form>
      )}
      {!m.deleting && (
        <button type="button" className="reports-delete" onClick={() => void confirmDialog(t('reports.delete.ask'), t('reports.delete'), t('reports.delete.title')).then((yes) => (yes ? removeReport(m.localId) : undefined))} data-testid="reports-delete">
          {t('reports.delete')}
        </button>
      )}
    </div>
  );
}

/** As plain text, always: what the developer wrote is no page of ours. */
export function Words({ who, at, text }: { who: 'you' | 'developer'; at: Date | null; text: string }) {
  return (
    <div className={`reports-said ${who}`}>
      <small>
        {t(who === 'you' ? 'reports.you' : 'reports.developer')} · {at ? shortWhen(at) : t('reports.reply.waiting')}
      </small>
      <div>{text}</div>
    </div>
  );
}

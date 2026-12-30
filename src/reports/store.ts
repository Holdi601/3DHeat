/**
 * The reports the user wrote by hand (and the automatic ones the relay said are this PC's), their threads, and their
 * way to the developer. docs/crash-reports.md.
 *
 * Kept on this PC (`vault.ts`) before anything is sent: a lost connection, a restart or a relay that cannot take them
 * yet costs nothing. Sending is one step after the other, each fit to be repeated: the ZIP's parts (the relay says of
 * one it has already that it is there), the report, the replies, a deletion. One window at a time does it.
 *
 * Nothing here runs on the frame path; a large ZIP waits while a session is shared, whose line it would take.
 */

import { create } from 'zustand';
import { reportFacts } from '../crash/capture';
import type { CrashReport } from '../crash/report';
import { useSessionStore } from '../session/store';
import { hello, post, sendPart, type Remote, type RemoteState, type Said, type Ticket } from './client';
import { keepZips, putZip, readText, readZip, reporter, writeText } from './vault';
import { sums } from './zip';

export type Topic = 'bug' | 'crash' | 'wish';
export type Wait = 'offline' | 'old' | 'limit' | 'session' | 'busy';
export interface Bundle {
  size: number;
  part: number;
  sha256: string[];
  total: string;
  ticket?: Ticket;
  at?: number;
  sent: number[];
  /** All of it is there and its report took it. */
  done?: boolean;
}
export interface Mine {
  /** Made here; the relay tells by it a report sent twice. */
  localId: string;
  at: number;
  topic: Topic;
  /** `error`, `freeze`...: one 3DHeat sent by itself. */
  auto?: string;
  text: string;
  facts?: Omit<CrashReport, 'kind' | 'exception'>;
  about?: number;
  bundle?: Bundle;
  paused?: boolean;
  issue?: number;
  proof?: string;
  state?: RemoteState;
  fixedIn?: string;
  cleaned?: boolean;
  thread: Said[];
  /** The newest answer read. */
  read: number;
  /** Replies not sent yet. */
  replies: string[];
  deleting?: boolean;
  /** The relay will never take it: its answer. */
  refused?: number;
}

interface State {
  list: Mine[];
  loaded: boolean;
  /** Why nothing goes at the moment, and until when. */
  wait: { why: Wait; until: number } | null;
  /** The ZIP on its way: whose, and its bytes. */
  going: { id: string; sent: number; size: number } | null;
}

export const useReports = create<State>(() => ({ list: [], loaded: false, wait: null, going: null }));

/** The window: which page of it, and what the form starts with. */
export const useReportsWindow = create<{ open: null | 'new' | 'mine'; topic?: Topic; about?: number; hint?: string; shown?: string }>(() => ({ open: null }));
export function openReports(open: 'new' | 'mine', with_: { topic?: Topic; about?: number; hint?: string; shown?: string } = {}): void {
  useReportsWindow.setState({ topic: undefined, about: undefined, hint: undefined, shown: undefined, ...with_, open });
}

export const unreadOf = (m: Mine): number => m.thread.filter((s) => s.who === 'developer' && s.id > m.read).length;
export const unread = (list: Mine[]): number => list.reduce((n, m) => n + unreadOf(m), 0);

const MOST = 100;
const DAY = 86_400_000;
const TICKET_MS = 7 * DAY;
export const QUIET_MS = 30 * 60_000;
export const OPENED_MS = 60_000;
/** Threads the relay answers at once. */
const ASK = 30;

// ------------------------------------------------------------------ kept

/** One at a time among the windows of this PC; without the browser's locks, in this page. */
const chain = new Map<string, Promise<unknown>>();
function alone<T>(name: string, run: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (locks) return locks.request('heat3d-' + name, run) as Promise<T>;
  const next = (chain.get(name) ?? Promise.resolve()).then(run, run);
  chain.set(name, next);
  return next;
}

const others = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('heat3d-reports');
(others as unknown as { unref?: () => void } | null)?.unref?.();

function parse(text: string | null): Mine[] {
  try {
    const v = JSON.parse(text ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((m): m is Mine => !!m && typeof m.localId === 'string').map((m) => ({ ...m, thread: m.thread ?? [], replies: m.replies ?? [], read: m.read ?? 0 })) : [];
  } catch {
    return [];
  }
}

export async function loadMine(): Promise<Mine[]> {
  const list = parse(await readText('mine').catch(() => null));
  useReports.setState({ list, loaded: true });
  return list;
}

/** Changes the kept list as it is now (another window may have changed it). */
function change(by: (list: Mine[]) => Mine[]): Promise<Mine[]> {
  return alone('reports-list', async () => {
    const list = by(parse(await readText('mine'))).slice(0, MOST);
    await writeText('mine', JSON.stringify(list));
    useReports.setState({ list, loaded: true });
    others?.postMessage('changed');
    return list;
  });
}
const patch = (id: string, p: Partial<Mine>) => change((l) => l.map((m) => (m.localId === id ? { ...m, ...p } : m)));
const now = (id: string) => useReports.getState().list.find((m) => m.localId === id);

// ------------------------------------------------------------------ what the user does

/** Keeps the report (and its ZIP) here, then sends it. */
export async function addReport(r: { topic: Topic; text: string; about?: number; zip: Blob | null }, said: (done: number, all: number) => void = () => {}): Promise<string> {
  const localId = crypto.randomUUID();
  let bundle: Bundle | undefined;
  if (r.zip) {
    const part = 50 << 20;
    bundle = { size: r.zip.size, part, ...(await sums(r.zip, part)), sent: [] };
    await putZip(localId, r.zip, said);
  }
  const { ...facts } = reportFacts();
  await change((l) => [{ localId, at: Date.now(), topic: r.topic, text: r.text.trim().slice(0, 8000), facts, ...(r.about ? { about: r.about } : {}), ...(bundle ? { bundle } : {}), thread: [], read: 0, replies: [] }, ...l]);
  void sendReports(true);
  return localId;
}

/** An automatic report the relay took: in the list too, where the user can say more. */
export async function noteAutomatic(kind: string, issue: number, proof: string): Promise<void> {
  if (!issue || parse(await readText('mine').catch(() => null)).some((m) => m.issue === issue)) return;
  await change((l) => (l.some((m) => m.issue === issue) ? l : [{ localId: crypto.randomUUID(), at: Date.now(), topic: 'crash', auto: kind, text: '', issue, proof, state: 'sent', thread: [], read: 0, replies: [] }, ...l]));
}

export async function addReply(id: string, text: string): Promise<void> {
  await change((l) => l.map((m) => (m.localId === id ? { ...m, replies: [...m.replies, text.trim().slice(0, 4000)] } : m)));
  void sendReports(true);
}

export async function markRead(id: string): Promise<void> {
  const m = now(id);
  if (m && unreadOf(m)) await patch(id, { read: Math.max(...m.thread.map((s) => s.id)) });
}

let stopPart: AbortController | null = null;

/** The upload held, or let go on. */
export async function pause(id: string, paused: boolean): Promise<void> {
  await patch(id, { paused });
  if (paused && useReports.getState().going?.id === id) stopPart?.abort();
  if (!paused) void sendReports(true);
}

/** "Delete my report and files": here at once, at the developer's as soon as the relay is reached. */
export async function removeReport(id: string): Promise<void> {
  const m = now(id);
  if (useReports.getState().going?.id === id) stopPart?.abort();
  if (!m) return;
  // Not sent at all: gone. Its uploaded parts, if any, no report ever names: the relay takes them away itself.
  if (!m.issue && !m.refused && !m.bundle?.sent.length && !sending) await change((l) => l.filter((x) => x.localId !== id));
  else await patch(id, { deleting: true, text: '', thread: [], replies: [] });
  await tidy();
  void sendReports(true);
}

const tidy = () => keepZips(useReports.getState().list.filter((m) => m.bundle && !m.bundle.done && !m.deleting).map((m) => m.localId)).catch(() => {});

// ------------------------------------------------------------------ sending

let sending: Promise<void> | null = null;
let again = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let failures = 0;

class Later extends Error {
  constructor(
    readonly why: Wait,
    readonly ms: number | null = null,
  ) {
    super(why);
  }
}

const open_ = (m: Mine) => !m.refused || m.deleting;
const pending = (m: Mine) => open_(m) && !m.paused && (!m.issue || m.replies.length > 0 || !!m.deleting);

/** Sends what waits. `now`: the user asked, so a wait is not waited for. */
export function sendReports(soon = false): Promise<void> {
  if (sending) {
    again = true;
    return sending;
  }
  const w = useReports.getState().wait;
  if (!soon && w && w.until > Date.now()) return Promise.resolve();
  sending = alone('reports-send', async () => {
    if (timer) clearTimeout(timer);
    try {
      do {
        again = false;
        let held: Later | null = null;
        for (const m of (await loadMine()).filter(pending).reverse()) {
          try {
            await sendOne(m.localId);
          } catch (e) {
            // A report whose ZIP has to wait does not hold up the others; no connection does.
            held = e instanceof Later ? e : new Later('busy');
            if (held.why === 'offline' || held.why === 'old') break;
          }
        }
        if (held) throw held;
      } while (again);
      failures = 0;
      useReports.setState({ wait: null });
      await tidy();
    } catch (e) {
      const l = e as Later;
      const ms = l.ms ?? (l.why === 'old' ? 3_600_000 : l.why === 'session' ? 60_000 : Math.min(30, 2 ** failures) * 60_000);
      failures++;
      useReports.setState({ wait: { why: l.why, until: Date.now() + ms } });
      timer = setTimeout(() => void sendReports(true), ms);
    }
  })
    .catch(() => {})
    .finally(() => {
      sending = null;
      useReports.setState({ going: null });
    });
  return sending;
}

/** What went wrong, as a wait; never for what can only be wrong for good. */
function later(a: { status: number; retryMs: number | null }): Later {
  return a.status === 0 ? new Later('offline', a.retryMs) : a.status === 429 ? new Later('limit', a.retryMs ?? 3_600_000) : new Later('busy', a.retryMs);
}

async function sendOne(id: string): Promise<void> {
  const h = await hello();
  if (!h) throw new Later('offline');
  if (!h.threads) throw new Later('old');
  const secret = await reporter();
  let m = now(id);
  if (!m) return;
  if (m.deleting) {
    if (m.issue) {
      for (let i = 0; ; i++) {
        const a = await post('/delete', secret, { issue: m.issue, proof: m.proof });
        if (a.status === 200 || a.status === 403) break;
        if (a.status !== 202 || i > 50) throw later(a);
      }
    }
    await change((l) => l.filter((x) => x.localId !== id));
    return;
  }
  if (!m.issue) {
    if (m.bundle && !m.bundle.done && !(await sendZip(m, secret, h.part))) return;
    m = now(id);
    if (!m || m.deleting || m.paused || m.refused) return;
    const b = m.bundle;
    const a = await post<{ issue: number; proof: string }>('/report', secret, {
      ...m.facts,
      kind: 'user',
      topic: m.topic,
      description: m.text,
      localId: m.localId,
      ...(m.about ? { about: m.about } : {}),
      ...(b?.ticket ? { bundle: { id: b.ticket.id, size: b.size, parts: b.ticket.parts, sha256: b.sha256, total: b.total, ticket: b.ticket.ticket } } : {}),
    });
    if (a.status === 400 || a.status === 413) return void (await patch(id, { refused: a.status }));
    if (a.status !== 201 || !a.body?.issue) throw later(a);
    await patch(id, { issue: a.body.issue, proof: a.body.proof, state: 'sent', ...(b ? { bundle: { ...b, done: true } } : {}) });
    await tidy();
  }
  for (;;) {
    m = now(id);
    const text = m?.replies[0];
    if (!m || m.deleting || text === undefined) return;
    const a = await post<{ comment: Said }>('/reply', secret, { issue: m.issue, proof: m.proof, text, appVersion: m.facts?.appVersion ?? reportFacts().appVersion });
    // Gone there (deleted, or cleaned after its 30 days): the reply has nowhere to go.
    const gone = a.status === 410 || a.status === 403;
    if (!gone && (a.status !== 201 || !a.body)) throw later(a);
    await change((l) => l.map((x) => (x.localId !== id ? x : { ...x, replies: x.replies.slice(1), thread: gone ? x.thread : [...x.thread, a.body!.comment] })));
    if (gone) return void refresh(true);
  }
}

/** The parts not there yet. False: held by the user, or it can never go. */
async function sendZip(m: Mine, secret: string, part: number): Promise<boolean> {
  const id = m.localId;
  let b = m.bundle!;
  const set = async (p: Partial<Bundle>) => {
    b = { ...b, ...p };
    await patch(id, { bundle: b });
  };
  for (let round = 0; round < 3; round++) {
    if (part !== b.part) {
      // The relay's parts are another size now: the checksums anew.
      const zip = await readZip(id, 0, b.size);
      if (!zip) return refuse(id);
      await set({ part, ...(await sums(zip, part)), ticket: undefined, sent: [] });
    }
    if (!b.ticket || Date.now() - (b.at ?? 0) > TICKET_MS) {
      const a = await post<Ticket>('/upload-start', secret, { size: b.size });
      if (a.status === 413) return refuse(id, 413);
      if (a.status !== 201 || !a.body) throw later(a);
      const { id: zip, size, parts, part: bytes, ticket } = a.body;
      await set({ ticket: { id: zip, size, parts, part: bytes, ticket }, at: Date.now(), sent: [] });
    }
    let over = false;
    for (let n = 0; n < b.ticket!.parts && !over; n++) {
      if (b.sent.includes(n)) continue;
      const m2 = now(id);
      if (!m2 || m2.paused || m2.deleting) return false;
      if (b.size > 5 << 20 && useSessionStore.getState().state === 'joined' && useSessionStore.getState().members.length > 1) throw new Later('session');
      const data = await readZip(id, n * b.part, Math.min(b.part, b.size - n * b.part));
      if (!data) return refuse(id);
      stopPart = new AbortController();
      const before = b.sent.length * b.part;
      const at = (sent: number) => useReports.setState({ going: { id, sent: Math.min(b.size, before + sent), size: b.size } });
      at(0);
      const a = await sendPart(secret, b.ticket!, n, data, at, stopPart.signal);
      if (stopPart.signal.aborted) return false;
      if (a.status === 200 || a.status === 201) await set({ sent: [...b.sent, n] });
      else if (a.status === 410 || a.status === 403) over = true;
      else throw later(a);
    }
    if (!over) return true;
    await set({ ticket: undefined, sent: [] });
  }
  throw new Later('busy');
}

async function refuse(id: string, status = 410): Promise<false> {
  await patch(id, { refused: status });
  return false;
}

// ------------------------------------------------------------------ answers

let asked = 0;

/** The threads as they are now; quietly nothing when the relay does not answer. */
export async function refresh(soon = false): Promise<void> {
  if (!soon && Date.now() - asked < OPENED_MS) return;
  const list = (await loadMine()).filter((m) => m.issue && m.proof && !m.deleting && !m.cleaned && m.state !== 'deleted');
  if (!list.length) return;
  asked = Date.now();
  if (!(await hello())?.threads) return;
  const secret = await reporter();
  for (let i = 0; i < list.length; i += ASK) {
    const a = await post<{ reports: Remote[] }>('/my-reports', secret, { reports: list.slice(i, i + ASK).map((m) => ({ issue: m.issue, proof: m.proof })) });
    if (a.status !== 200 || !Array.isArray(a.body?.reports)) return;
    const by = new Map(a.body.reports.map((r) => [r.issue, r]));
    await change((l) => l.map((m) => (m.issue && by.has(m.issue) ? merged(m, by.get(m.issue)!) : m)));
  }
}

export function merged(m: Mine, r: Remote): Mine {
  const out: Mine = { ...m, state: r.state, fixedIn: r.fixedIn, thread: r.thread };
  // Long closed, or deleted at the developer's: the words and the PC's details go here too.
  if (r.cleaned || r.state === 'deleted') return { ...out, cleaned: r.cleaned, text: '', facts: undefined, thread: [], bundle: undefined, replies: [] };
  return out;
}

/** Whether an answer may still come: only then the relay is asked by itself. */
const awaited = (m: Mine) => !!m.issue && !m.cleaned && !m.deleting && (m.state === 'sent' || m.state === 'seen' || m.state === 'answered' || Date.now() - m.at < 30 * DAY);

/** From the app's start: what waits goes, and answers are looked for now and then. Returns the stop. */
export function startReports(): () => void {
  const look = async () => {
    const list = await loadMine();
    if (list.some(pending)) void sendReports();
    if (list.some(awaited)) await refresh();
  };
  const first = setTimeout(() => void look().catch(() => {}), 30_000);
  const every = setInterval(() => document.visibilityState === 'visible' && void look().catch(() => {}), QUIET_MS);
  void loadMine().then(tidy);
  const heard = () => void loadMine();
  others?.addEventListener('message', heard);
  const online = () => void sendReports(true);
  window.addEventListener('online', online);
  return () => {
    clearTimeout(first);
    clearInterval(every);
    others?.removeEventListener('message', heard);
    window.removeEventListener('online', online);
  };
}

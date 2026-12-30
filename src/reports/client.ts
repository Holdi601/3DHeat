/**
 * The report relay's side for reports by hand (its `src/threads.js`): what it can do, the report, the thread, the ZIP
 * in parts. The relay holds the only key to where reports are kept; this holds none.
 *
 * An older relay knows none of it (`/hello`: 404), and its answers to a browser do not allow our header: nothing with
 * the header is sent before `/hello` said so.
 */

import { RELAY_URL } from '../crash/relayUrl';

export interface Hello {
  threads: boolean;
  maxBundle: number;
  part: number;
}
export interface Ticket {
  id: string;
  size: number;
  parts: number;
  part: number;
  ticket: string;
}
export interface Said {
  id: number;
  at: string;
  who: 'you' | 'developer';
  text: string;
}
export type RemoteState = 'sent' | 'seen' | 'answered' | 'fixed' | 'closed' | 'deleted';
export interface Remote {
  issue: number;
  state: RemoteState;
  fixedIn?: string;
  /** Closed for long: its data is deleted there. */
  cleaned?: boolean;
  thread: Said[];
}
/** `status` 0: nothing answered (offline). */
export interface Answer<T> {
  status: number;
  body: T | null;
  retryMs: number | null;
}

/** Tests put their own here. */
export const wire = {
  fetch: (url: string, init: RequestInit): Promise<Response> => fetch(url, init),
  url: RELAY_URL,
};

let known: { at: number; hello: Hello } | null = null;
const KNOWN_MS = 30 * 60_000;

async function ask<T>(path: string, init: RequestInit): Promise<Answer<T>> {
  try {
    const r = await wire.fetch(wire.url + path, init);
    const after = Number(r.headers.get('retry-after'));
    return { status: r.status, body: (await r.json().catch(() => null)) as T | null, retryMs: after > 0 ? after * 1000 : null };
  } catch {
    return { status: 0, body: null, retryMs: null };
  }
}

/** What the relay can do; null: it did not answer. */
export async function hello(): Promise<Hello | null> {
  if (known && Date.now() - known.at < KNOWN_MS) return known.hello;
  const a = await ask<{ features?: string[]; maxBundle?: number; part?: number }>('/hello', { method: 'POST', headers: { 'x-heat3d-report': '1' } });
  if (a.status === 0 || a.status >= 500) return null;
  const threads = a.status === 200 && !!a.body?.features?.includes('threads');
  const h: Hello = { threads, maxBundle: a.body?.maxBundle ?? 0, part: a.body?.part ?? 0 };
  // One that cannot yet is asked again soon.
  known = { at: threads ? Date.now() : Date.now() - KNOWN_MS + 60_000, hello: h };
  return h;
}

export function forgetHello(): void {
  known = null;
}

export function post<T>(path: '/report' | '/my-reports' | '/reply' | '/delete' | '/upload-start', secret: string, body: unknown): Promise<Answer<T>> {
  return ask<T>(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-heat3d-report': '1', 'x-heat3d-reporter': secret }, body: JSON.stringify(body) });
}

/** One part of the ZIP; `said`: the bytes gone so far. A request that tells its progress where there is one (not in tests). */
export function sendPart(secret: string, t: Ticket, n: number, data: Blob, said: (bytes: number) => void, signal: AbortSignal): Promise<Answer<unknown>> {
  const headers = { 'content-type': 'application/octet-stream', 'x-heat3d-report': '1', 'x-heat3d-reporter': secret, 'x-heat3d-upload': [t.id, t.size, t.parts, n, t.ticket].join(';') };
  if (typeof XMLHttpRequest === 'undefined') return ask('/upload-part', { method: 'POST', headers, body: data, signal });
  return new Promise((ok) => {
    const x = new XMLHttpRequest();
    const end = (status: number) => {
      signal.removeEventListener('abort', stop);
      const after = status ? Number(x.getResponseHeader('retry-after')) : 0;
      ok({ status, body: null, retryMs: after > 0 ? after * 1000 : null });
    };
    const stop = () => x.abort();
    x.open('POST', wire.url + '/upload-part');
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
    x.upload.onprogress = (e) => said(e.loaded);
    x.onload = () => end(x.status);
    x.onerror = x.onabort = x.ontimeout = () => end(0);
    signal.addEventListener('abort', stop);
    if (signal.aborted) return end(0);
    x.send(data);
  });
}
